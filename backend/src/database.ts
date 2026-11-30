import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { transactionSchema, goalSchema, contributionSchema, profileSchema, defaultProfile, type Transaction, type Goal, type Contribution, type Profile } from '@fintrk/transactions'

export class DatabaseConflict extends Error {}
export class DatabaseNotFound extends Error {}
export function openDatabase(filename: string) {
  const db = new Database(filename)
  db.pragma('foreign_keys = ON')
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  db.exec(`
    CREATE TABLE IF NOT EXISTS guest_sessions (id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS transactions (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_id TEXT NOT NULL REFERENCES guest_sessions(id),
      id TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('income','expense')),
      amountPaise INTEGER NOT NULL CHECK(amountPaise > 0 AND amountPaise <= 9007199254740991),
      description TEXT NOT NULL, category TEXT NOT NULL, paymentMethod TEXT NOT NULL,
      dateTime TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('manual','voice')),
      UNIQUE(guest_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS transactions_guest ON transactions(guest_id, sequence);
    CREATE TABLE IF NOT EXISTS transaction_requests (
      guest_id TEXT NOT NULL REFERENCES guest_sessions(id), key TEXT NOT NULL, hash TEXT NOT NULL,
      PRIMARY KEY(guest_id, key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS goals (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, guest_id TEXT NOT NULL REFERENCES guest_sessions(id), id TEXT NOT NULL,
      name TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('savings','spending')),
      targetPaise INTEGER NOT NULL CHECK(targetPaise > 0 AND targetPaise <= 9007199254740991),
      period TEXT NOT NULL, startDate TEXT NOT NULL, endDate TEXT NOT NULL, category TEXT,
      UNIQUE(guest_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS goal_contributions (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, guest_id TEXT NOT NULL, id TEXT NOT NULL, goalId TEXT NOT NULL,
      amountPaise INTEGER NOT NULL CHECK(amountPaise > 0 AND amountPaise <= 9007199254740991), date TEXT NOT NULL,
      UNIQUE(guest_id, id), FOREIGN KEY(guest_id, goalId) REFERENCES goals(guest_id, id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS profiles (
      guest_id TEXT PRIMARY KEY REFERENCES guest_sessions(id), displayName TEXT NOT NULL, voiceLanguage TEXT NOT NULL
    ) STRICT;
  `)
  const fields = 'id, type, amountPaise, description, category, paymentMethod, dateTime, source'
  const list = (guest: string): Transaction[] => db.prepare(`SELECT ${fields} FROM transactions WHERE guest_id = ? ORDER BY sequence`).all(guest).map(row => transactionSchema.parse(row))
  const get = (guest: string, id: string) => db.prepare(`SELECT ${fields} FROM transactions WHERE guest_id = ? AND id = ?`).get(guest, id)
  const insert = db.prepare('INSERT INTO transactions (guest_id, id, type, amountPaise, description, category, paymentMethod, dateTime, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const encode = (item: Transaction) => JSON.stringify(transactionSchema.parse(item))
  const goalFields = 'id, name, type, targetPaise, period, startDate, endDate, category'
  const findGoal = (guest: string, id: string) => db.prepare(`SELECT ${goalFields} FROM goals WHERE guest_id=? AND id=?`).get(guest, id)
  const goalState = (guest: string) => ({
    goals: db.prepare(`SELECT ${goalFields} FROM goals WHERE guest_id=? ORDER BY sequence`).all(guest).map(row => goalSchema.parse(row)),
    contributions: db.prepare('SELECT id, goalId, amountPaise, date FROM goal_contributions WHERE guest_id=? ORDER BY sequence').all(guest).map(row => contributionSchema.parse(row)),
  })
  const getProfile = (guest: string): Profile => {
    const row = db.prepare('SELECT displayName, voiceLanguage FROM profiles WHERE guest_id=?').get(guest)
    return row ? profileSchema.parse(row) : { ...defaultProfile }
  }
  const ensureSavings = (guest: string, goal: Goal) => {
    if (goal.type !== 'savings' && db.prepare('SELECT id FROM goal_contributions WHERE guest_id=? AND goalId=? LIMIT 1').get(guest, goal.id)) throw new DatabaseConflict('A goal with contributions must remain a savings goal.')
  }
  return {
    close: () => { db.close() },
    hasGuest: (guest: string) => Boolean(db.prepare('SELECT id FROM guest_sessions WHERE id = ?').get(guest)),
    createGuest: (guest: string) => { db.prepare('INSERT INTO guest_sessions (id) VALUES (?)').run(guest) },
    list,
    goalState,
    getGoal: (guest: string, id: string) => {
      const row = findGoal(guest, id)
      if (!row) throw new DatabaseNotFound('Goal not found.')
      return goalSchema.parse(row)
    },
    createGoal: db.transaction((guest: string, goal: Goal) => {
      const item = goalSchema.parse(goal)
      const existing = findGoal(guest, item.id)
      if (existing) {
        if (JSON.stringify(goalSchema.parse(existing)) !== JSON.stringify(item)) throw new DatabaseConflict('A goal with this ID already exists with different details.')
        return goalState(guest)
      }
      db.prepare('INSERT INTO goals (guest_id,id,name,type,targetPaise,period,startDate,endDate,category) VALUES (?,?,?,?,?,?,?,?,?)').run(guest,item.id,item.name,item.type,item.targetPaise,item.period,item.startDate,item.endDate,item.category)
      return goalState(guest)
    }),
    updateGoal: db.transaction((guest: string, id: string, patch: Partial<Omit<Goal, 'id'>>) => {
      const existing = findGoal(guest, id)
      if (!existing) throw new DatabaseNotFound('Goal not found.')
      const item = goalSchema.parse({ ...existing, ...patch, id })
      ensureSavings(guest, item)
      db.prepare('UPDATE goals SET name=?,type=?,targetPaise=?,period=?,startDate=?,endDate=?,category=? WHERE guest_id=? AND id=?').run(item.name,item.type,item.targetPaise,item.period,item.startDate,item.endDate,item.category,guest,id)
      return goalState(guest)
    }),
    deleteGoal: db.transaction((guest: string, id: string) => {
      if (!db.prepare('DELETE FROM goals WHERE guest_id=? AND id=?').run(guest,id).changes) throw new DatabaseNotFound('Goal not found.')
      return goalState(guest)
    }),
    contribute: db.transaction((guest: string, contribution: Contribution) => {
      const item = contributionSchema.parse(contribution)
      const row = findGoal(guest, item.goalId)
      if (!row) throw new DatabaseNotFound('Goal not found.')
      const goal = goalSchema.parse(row)
      if (goal.type !== 'savings') throw new DatabaseConflict('Contributions can only be added to a savings goal.')
      const existing = db.prepare('SELECT id,goalId,amountPaise,date FROM goal_contributions WHERE guest_id=? AND id=?').get(guest,item.id)
      if (existing) {
        if (JSON.stringify(contributionSchema.parse(existing)) !== JSON.stringify(item)) throw new DatabaseConflict('This contribution ID was already used for different details.')
        return goalState(guest)
      }
      if (item.date < goal.startDate || item.date > goal.endDate) throw new DatabaseConflict('Choose a contribution date within the goal period.')
      const total = goalState(guest).contributions.filter(value => value.goalId === item.goalId).reduce((sum,value) => sum+BigInt(value.amountPaise),BigInt(item.amountPaise))
      if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new DatabaseConflict('Contributions exceed the supported amount range.')
      db.prepare('INSERT INTO goal_contributions (guest_id,id,goalId,amountPaise,date) VALUES (?,?,?,?,?)').run(guest,item.id,item.goalId,item.amountPaise,item.date)
      return goalState(guest)
    }),
    getProfile,
    updateProfile: (guest: string, patch: Partial<Profile>) => {
      const item = profileSchema.parse({ ...getProfile(guest), ...patch })
      db.prepare('INSERT INTO profiles (guest_id,displayName,voiceLanguage) VALUES (?,?,?) ON CONFLICT(guest_id) DO UPDATE SET displayName=excluded.displayName,voiceLanguage=excluded.voiceLanguage').run(guest,item.displayName,item.voiceLanguage)
      return item
    },
    resetGuest: db.transaction((guest: string) => {
      // Keep the session identity; delete only this guest's application data in one commit.
      for (const table of ['goal_contributions','goals','profiles','transactions','transaction_requests']) db.prepare(`DELETE FROM ${table} WHERE guest_id=?`).run(guest)
    }),
    insertBatch: db.transaction((guest: string, records: Transaction[], key: string) => {
      const validated = records.map(item => transactionSchema.parse(item))
      const hash = createHash('sha256').update(JSON.stringify(validated)).digest('hex')
      const previous = db.prepare('SELECT hash FROM transaction_requests WHERE guest_id = ? AND key = ?').get(guest, key) as { hash: string } | undefined
      if (previous) {
        if (previous.hash !== hash) throw new DatabaseConflict('This request key was already used for different transactions.')
        return list(guest)
      }
      for (const item of validated) {
        const existing = get(guest, item.id)
        if (existing) {
          if (encode(transactionSchema.parse(existing)) !== encode(item)) throw new DatabaseConflict('A transaction ID already exists with different details.')
        } else insert.run(guest, item.id, item.type, item.amountPaise, item.description, item.category, item.paymentMethod, item.dateTime, item.source)
      }
      db.prepare('INSERT INTO transaction_requests (guest_id, key, hash) VALUES (?, ?, ?)').run(guest, key, hash)
      return list(guest)
    }),
    update: db.transaction((guest: string, id: string, patch: Partial<Omit<Transaction, 'id'>>) => {
      const existing = get(guest, id)
      if (!existing) throw new DatabaseNotFound('Transaction not found.')
      const item = transactionSchema.parse({ ...existing, ...patch, id })
      db.prepare('UPDATE transactions SET type=?, amountPaise=?, description=?, category=?, paymentMethod=?, dateTime=?, source=? WHERE guest_id=? AND id=?').run(item.type, item.amountPaise, item.description, item.category, item.paymentMethod, item.dateTime, item.source, guest, id)
      return list(guest)
    }),
    remove: (guest: string, id: string) => {
      const result = db.prepare('DELETE FROM transactions WHERE guest_id=? AND id=?').run(guest, id)
      if (!result.changes) throw new DatabaseNotFound('Transaction not found.')
      return list(guest)
    },
  }
}
export type TransactionDatabase = ReturnType<typeof openDatabase>
