import {defaultNotificationPreferences,notificationPreferencesSchema,financialNotificationSchema,evaluateAlerts,mergeAlerts,type NotificationAction,type NotificationState,type NotificationPreferences} from '@fintrk/transactions/notifications'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {isDeepStrictEqual} from 'node:util'
import {recurringStateSchema,recurringRuleSchema,recurringOccurrenceSchema,recurringChangeSchema,prepareRecurringCreation,generateRecurring,validateRecurringRule,changeRecurringDraft,type RecurringState,type RecurringChange} from '@fintrk/transactions/recurring'
import {checkPlanSnapshot,validatePlanMutation,validateAllocations,contributionValue} from '@fintrk/transactions/planning'
import type {PlanMutation,GoalState} from '@fintrk/transactions'
import Database from 'better-sqlite3'
import type {AIState} from './aiUsage.ts'
import {recoverable, validateRefunds} from '@fintrk/transactions/transactionManagement'
import { actionState, planTransactionAction, type TransactionAction } from './transactionActions.ts'
import {createBudgetGoal,materializeBudget,updateBudgetGoal,renewBudgetGoal,sameGoalSettings} from '@fintrk/transactions/budgetCalculations'
import { createHash } from 'node:crypto'
import { offlineOperationSchema, type OfflineOperation, mutationConditionSchema, type MutationCondition, transactionSchema, goalSchema, contributionSchema, profileSchema, defaultProfile, type Transaction, type Goal, type Contribution, type Profile } from '@fintrk/transactions'

export class DatabaseConflict extends Error {}
export class DatabaseNotFound extends Error {}
export function openDatabase(filename: string, clock: () => number = Date.now) {
  const db = new Database(filename)
  db.pragma('foreign_keys = ON')
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  db.exec(`CREATE TABLE IF NOT EXISTS ai_usage (singleton INTEGER PRIMARY KEY CHECK(singleton=1),revision INTEGER NOT NULL,state TEXT NOT NULL); INSERT OR IGNORE INTO ai_usage VALUES(1,0,'{"events":[]}');`)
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
  db.exec(`
    CREATE TABLE IF NOT EXISTS recurring_rules(guest_id TEXT NOT NULL REFERENCES guest_sessions(id),id TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),PRIMARY KEY(guest_id,id)) STRICT;
    CREATE TABLE IF NOT EXISTS recurring_occurrences(guest_id TEXT NOT NULL,rule_id TEXT NOT NULL,due_date TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),PRIMARY KEY(guest_id,rule_id,due_date),FOREIGN KEY(guest_id,rule_id) REFERENCES recurring_rules(guest_id,id) ON DELETE CASCADE) STRICT;
  `)
  const recurringState=(guest:string):RecurringState=>{
    const rules=db.prepare('SELECT data FROM recurring_rules WHERE guest_id=? ORDER BY rowid').all(guest).map(row=>recurringRuleSchema.parse(JSON.parse((row as {data:string}).data)))
    const occurrences=db.prepare('SELECT data FROM recurring_occurrences WHERE guest_id=? ORDER BY due_date,rule_id').all(guest).map(row=>recurringOccurrenceSchema.parse(JSON.parse((row as {data:string}).data)))
    const today=reportingDate(new Date(clock()))
    return {rules,occurrences,hasMore:rules.some(rule=>rule.status==='active'&&!!rule.nextDate&&rule.nextDate<=today)}
  }
  if(!(db.pragma('table_info(transactions)') as {name:string}[]).some(column=>column.name==='timePrecision'))db.exec("ALTER TABLE transactions ADD COLUMN timePrecision TEXT CHECK(timePrecision IN ('day','morning','afternoon','evening','night'))")
  if(!(db.pragma('table_info(transactions)') as {name:string}[]).some(column=>column.name==='management'))db.exec("ALTER TABLE transactions ADD COLUMN management TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(management))")
  const metadata = (item:Transaction) => JSON.stringify(Object.fromEntries(['merchant','notes','tags','refundOf','splitGroupId','deletedAt'].filter(key => item[key as keyof Transaction] != null).map(key => [key,item[key as keyof Transaction]])))
  const rowTransaction=(row:unknown)=>{const {timePrecision,management,...rest}=row as Record<string,unknown>;return transactionSchema.parse({...rest,...(timePrecision==null?{}:{timePrecision}),...JSON.parse(String(management || '{}'))})}
  const fields = 'id, type, amountPaise, description, category, paymentMethod, dateTime, source, timePrecision, management'
  const all = (guest:string):Transaction[] => db.prepare(`SELECT ${fields} FROM transactions WHERE guest_id=? ORDER BY sequence`).all(guest).map(rowTransaction)
  const list = (guest: string): Transaction[] => all(guest).filter(item => !item.deletedAt)
  const get = (guest: string, id: string, includeDeleted = false) => {const row=db.prepare(`SELECT ${fields} FROM transactions WHERE guest_id = ? AND id = ?`).get(guest,id);const item=row?rowTransaction(row):undefined;return item && (includeDeleted || !item.deletedAt)?item:undefined}
  const insert = db.prepare('INSERT INTO transactions (guest_id, id, type, amountPaise, description, category, paymentMethod, dateTime, source, timePrecision, management) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  function validateState(records:Transaction[], zone?:string) {try {validateRefunds(records,zone)} catch(error) {throw new DatabaseConflict((error as Error).message)}}
  const encode = (item: Transaction) => JSON.stringify(transactionSchema.parse(item))
  function mutationGuard(guest: string, id: string, patch: unknown, condition?: MutationCondition) {
    if (!condition) return { replay:false, remember:() => {} }
    const validated = mutationConditionSchema.parse(condition)
    if (validated.expected.id !== id) throw new DatabaseConflict('The confirmation does not match this transaction.')
    const key = `mutation:${validated.requestId}`
    const hash = createHash('sha256').update(JSON.stringify({ id, patch, expected:validated.expected,...(validated.conversation?{conversation:validated.conversation}:{}) })).digest('hex')
    const previous = db.prepare('SELECT hash FROM transaction_requests WHERE guest_id=? AND key=?').get(guest,key) as { hash:string } | undefined
    if (previous) {
      if (previous.hash !== hash) throw new DatabaseConflict('This confirmation request was already used for different changes.')
      return { replay:true, remember:() => {} }
    }
    const existing = get(guest,id)
    if (!existing) throw new DatabaseNotFound('This transaction was deleted. Ask again before confirming.')
    if (encode(transactionSchema.parse(existing)) !== encode(validated.expected)) throw new DatabaseConflict('This transaction has changed. Ask again and review its latest details.')
    return { replay:false, remember:() => { db.prepare('INSERT INTO transaction_requests (guest_id,key,hash) VALUES (?,?,?)').run(guest,key,hash) } }
  }
  if(!(db.pragma('table_info(goals)') as {name:string}[]).some(column=>column.name==='management'))db.exec("ALTER TABLE goals ADD COLUMN management TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(management))")
  if(!(db.pragma('table_info(goal_contributions)') as {name:string}[]).some(column=>column.name==='direction'))db.exec("ALTER TABLE goal_contributions ADD COLUMN direction TEXT CHECK(direction='withdrawal')")
  const readContribution=(row:unknown)=>{const {direction,...rest}=row as Record<string,unknown>;return contributionSchema.parse({...rest,...(direction?{direction}:{})})}
  const goalFields = 'id, name, type, targetPaise, period, startDate, endDate, category, management'
  const goalMetadata=(goal:Goal)=>JSON.stringify({...goal.archivedOn?{archivedOn:goal.archivedOn}:{},...goal.budget?{budget:goal.budget}:{},...goal.budgetPeriods?{budgetPeriods:goal.budgetPeriods}:{}})
  const readGoal=(row:unknown)=>{const {management,...base}=row as Record<string,unknown>;return goalSchema.parse({...base,...JSON.parse(String(management||'{}'))})}
  function budgetAction<T>(action:()=>T):T{try{return action()}catch(error){if(error instanceof RangeError)throw new DatabaseConflict(error.message);throw error}}
  const findGoal = (guest: string, id: string) => db.prepare(`SELECT ${goalFields} FROM goals WHERE guest_id=? AND id=?`).get(guest, id)
  const goalState = db.transaction((guest: string) => ({
    goals: db.prepare(`SELECT ${goalFields} FROM goals WHERE guest_id=? ORDER BY sequence`).all(guest).map(row => {
      const previous=readGoal(row),goal=budgetAction(()=>materializeBudget(previous,new Date(clock())))
      if(JSON.stringify(previous)!==JSON.stringify(goal))db.prepare('UPDATE goals SET management=? WHERE guest_id=? AND id=?').run(goalMetadata(goal),guest,goal.id)
      return goal
    }),
    contributions: db.prepare('SELECT id, goalId, amountPaise, date, direction FROM goal_contributions WHERE guest_id=? ORDER BY sequence').all(guest).map(readContribution),
  }))
  if(!(db.pragma('table_info(profiles)') as {name:string}[]).some(column=>column.name==='appearance'))db.exec("ALTER TABLE profiles ADD COLUMN appearance TEXT CHECK(appearance IN ('light','dark','system'))")
  if(!(db.pragma('table_info(profiles)') as {name:string}[]).some(column=>column.name==='personalization'))db.exec("ALTER TABLE profiles ADD COLUMN personalization TEXT CHECK(personalization IS NULL OR json_valid(personalization))")
  const getProfile = (guest: string): Profile => {
    const row = db.prepare('SELECT displayName, voiceLanguage, appearance, personalization FROM profiles WHERE guest_id=?').get(guest) as {displayName:string;voiceLanguage:string;appearance:string|null;personalization:string|null}|undefined
    return row ? profileSchema.parse({...row,appearance:row.appearance??undefined,personalization:row.personalization?JSON.parse(row.personalization):undefined}) : { ...defaultProfile }
  }
  const ensureSavings = (guest: string, goal: Goal) => {
    if (goal.type !== 'savings' && db.prepare('SELECT id FROM goal_contributions WHERE guest_id=? AND goalId=? LIMIT 1').get(guest, goal.id)) throw new DatabaseConflict('A goal with contributions must remain a savings goal.')
  }
  db.exec(`CREATE TABLE IF NOT EXISTS notification_preferences(guest_id TEXT PRIMARY KEY REFERENCES guest_sessions(id) ON DELETE CASCADE,data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
    CREATE TABLE IF NOT EXISTS notifications(guest_id TEXT NOT NULL REFERENCES guest_sessions(id) ON DELETE CASCADE,key TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),PRIMARY KEY(guest_id,key)) STRICT;`)
  const notificationState=(guest:string):NotificationState=>{
    const row=db.prepare('SELECT data FROM notification_preferences WHERE guest_id=?').get(guest) as {data:string}|undefined
    const preferences=notificationPreferencesSchema.parse(row?JSON.parse(row.data):defaultNotificationPreferences)
    const items=db.prepare('SELECT data FROM notifications WHERE guest_id=? ORDER BY key').all(guest).map(row=>financialNotificationSchema.parse(JSON.parse((row as {data:string}).data)))
    return {preferences,items}
  }
  db.exec(`CREATE TABLE IF NOT EXISTS google_sheets(guest_id TEXT PRIMARY KEY REFERENCES guest_sessions(id) ON DELETE CASCADE,data TEXT,lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0) STRICT;`)
  const service = {
    readAIUsage:():{revision:number;state:AIState}=>{const row=db.prepare('SELECT revision,state FROM ai_usage WHERE singleton=1').get() as {revision:number;state:string};return {revision:row.revision,state:JSON.parse(row.state)}},
    saveAIUsage:(revision:number,state:AIState)=>db.prepare('UPDATE ai_usage SET revision=revision+1,state=? WHERE singleton=1 AND revision=?').run(JSON.stringify(state),revision).changes===1,
    close: () => { db.close() },
    getSheetsData:(guest:string):string|null=>{const row=db.prepare('SELECT data FROM google_sheets WHERE guest_id=?').get(guest) as {data:string|null}|undefined;return row?.data??null},
    acquireSheetsLease:db.transaction((guest:string,token:string,now:number):string|null=>{
      db.prepare('INSERT INTO google_sheets(guest_id) VALUES(?) ON CONFLICT DO NOTHING').run(guest)
      if(!db.prepare('UPDATE google_sheets SET lease_token=?,lease_until=? WHERE guest_id=? AND lease_until<=?').run(token,now+300000,guest,now).changes)throw new DatabaseConflict('Another Google Sheets action is running. Try again shortly.')
      const row=db.prepare('SELECT data FROM google_sheets WHERE guest_id=?').get(guest) as {data:string|null};return row.data
    }),
    saveSheetsData:(guest:string,token:string,data:string,now:number)=>{if(!db.prepare('UPDATE google_sheets SET data=?,lease_until=? WHERE guest_id=? AND lease_token=? AND lease_until>?').run(data,now+300000,guest,token,now).changes)throw new DatabaseConflict('Google Sheets action expired. Refresh its status before retrying.')},
    releaseSheetsLease:(guest:string,token:string)=>{db.prepare('UPDATE google_sheets SET lease_token=NULL,lease_until=0 WHERE guest_id=? AND lease_token=?').run(guest,token)},
    hasGuest: (guest: string) => Boolean(db.prepare('SELECT id FROM guest_sessions WHERE id = ?').get(guest)),
    createGuest: (guest: string) => { db.prepare('INSERT INTO guest_sessions (id) VALUES (?)').run(guest) },
    list,
    listDeleted: (guest:string) => all(guest).filter(item => recoverable(item,clock())),
    manageTransactions: db.transaction((guest: string, input?: TransactionAction, ledger?: { reportingTimeZone: string; nativeAccount: boolean }) => {
      const now = clock()
      const records = all(guest)
      if (!input) return actionState(records, now)
      const key = `management:${input.requestId}`
      const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
      const previous = db.prepare('SELECT hash FROM transaction_requests WHERE guest_id=? AND key=?').get(guest, key) as { hash: string } | undefined
      if (previous) {
        if (previous.hash !== hash) throw new DatabaseConflict('This request ID was already used for another change.')
        return actionState(records, now)
      }
      let plan: ReturnType<typeof planTransactionAction>
      try {
        plan = planTransactionAction(records, input, now, ledger?.reportingTimeZone ?? 'Asia/Kolkata')
      } catch (failure) {
        throw new DatabaseConflict((failure as Error).message)
      }
      for (const item of plan.inserts) {
        insert.run(guest, item.id, item.type, item.amountPaise, item.description, item.category, item.paymentMethod,
          item.dateTime, item.source, item.timePrecision ?? null, metadata(item))
      }
      const update = db.prepare('UPDATE transactions SET type=?, amountPaise=?, description=?, category=?, paymentMethod=?, dateTime=?, timePrecision=?, management=? WHERE guest_id=? AND id=?')
      for (const item of plan.updates) {
        update.run(item.type, item.amountPaise, item.description, item.category, item.paymentMethod, item.dateTime,
          item.timePrecision ?? null, metadata(item), guest, item.id)
      }
      db.prepare('INSERT INTO transaction_requests (guest_id,key,hash) VALUES (?,?,?)').run(guest, key, hash)
      return actionState(all(guest), now)
    }),
    restore: db.transaction((guest:string,id:string) => {
      const existing=get(guest,id,true)
      if(!existing || !existing.deletedAt) throw new DatabaseNotFound('Deleted transaction not found.')
      if(!recoverable(existing,clock())) throw new DatabaseConflict('The 30-day recovery period has expired.')
      const {deletedAt:_deleted,...restored}=existing
      validateState(all(guest).map(item=>item.id===id?restored:item))
      db.prepare('UPDATE transactions SET management=? WHERE guest_id=? AND id=?').run(metadata(restored),guest,id)
      return list(guest)
    }),
    goalState,
    getGoal: (guest: string, id: string) => {
      const row = findGoal(guest, id)
      if (!row) throw new DatabaseNotFound('Goal not found.')
      return goalState(guest).goals.find(goal=>goal.id===id)!
    },
    createGoal: db.transaction((guest: string, goal: Goal) => {
      const item = budgetAction(()=>createBudgetGoal(goalSchema.parse(goal),new Date(clock())))
      const existing = findGoal(guest, item.id)
      if (existing) {
        if (!sameGoalSettings(readGoal(existing),item)) throw new DatabaseConflict('A goal with this ID already exists with different details.')
        return goalState(guest)
      }
      db.prepare('INSERT INTO goals (guest_id,id,name,type,targetPaise,period,startDate,endDate,category,management) VALUES (?,?,?,?,?,?,?,?,?,?)').run(guest,item.id,item.name,item.type,item.targetPaise,item.period,item.startDate,item.endDate,item.category,goalMetadata(item))
      return goalState(guest)
    }),
    updateGoal: db.transaction((guest: string, id: string, patch: Partial<Omit<Goal, 'id'>>) => {
      const existing = findGoal(guest, id)
      if (!existing) throw new DatabaseNotFound('Goal not found.')
      const item = budgetAction(()=>updateBudgetGoal(readGoal(existing),patch,new Date(clock())))
      ensureSavings(guest, item)
      if(item.type==='savings')budgetAction(()=>validateAllocations(item,goalState(guest).contributions))
      db.prepare('UPDATE goals SET name=?,type=?,targetPaise=?,period=?,startDate=?,endDate=?,category=?,management=? WHERE guest_id=? AND id=?').run(item.name,item.type,item.targetPaise,item.period,item.startDate,item.endDate,item.category,goalMetadata(item),guest,id)
      return goalState(guest)
    }),
    deleteGoal: db.transaction((guest: string, id: string) => {
      const existing=findGoal(guest,id)
      if(existing&&readGoal(existing).budget)throw new DatabaseConflict('Archive a budget to preserve its period history.')
      if (!db.prepare('DELETE FROM goals WHERE guest_id=? AND id=?').run(guest,id).changes) throw new DatabaseNotFound('Goal not found.')
      return goalState(guest)
    }),
    renewBudget: db.transaction((guest:string,id:string,requestId:string)=>{
      const key=`budget-renew:${requestId}`,hash=createHash('sha256').update(id).digest('hex')
      const receipt=db.prepare('SELECT hash FROM transaction_requests WHERE guest_id=? AND key=?').get(guest,key) as {hash:string}|undefined
      if(receipt){if(receipt.hash!==hash)throw new DatabaseConflict('This renewal request was already used for another budget.');return goalState(guest)}
      const row=findGoal(guest,id);if(!row)throw new DatabaseNotFound('Budget not found.')
      const goal=budgetAction(()=>renewBudgetGoal(readGoal(row),new Date(clock())))
      db.prepare('UPDATE goals SET management=? WHERE guest_id=? AND id=?').run(goalMetadata(goal),guest,id)
      db.prepare('INSERT INTO transaction_requests(guest_id,key,hash) VALUES(?,?,?)').run(guest,key,hash)
      return goalState(guest)
    }),
    contribute: db.transaction((guest: string, contribution: Contribution) => {
      const item = contributionSchema.parse(contribution)
      const row = findGoal(guest, item.goalId)
      if (!row) throw new DatabaseNotFound('Goal not found.')
      const goal = readGoal(row)
      if (goal.type !== 'savings') throw new DatabaseConflict('Contributions can only be added to a savings goal.')
      const existing = db.prepare('SELECT id,goalId,amountPaise,date,direction FROM goal_contributions WHERE guest_id=? AND id=?').get(guest,item.id)
      if (existing) {
        if (JSON.stringify(readContribution(existing)) !== JSON.stringify(item)) throw new DatabaseConflict('This contribution ID was already used for different details.')
        return goalState(guest)
      }
      if (item.date < goal.startDate || item.date > goal.endDate) throw new DatabaseConflict('Choose a contribution date within the goal period.')
      if(goal.archivedOn)throw new DatabaseConflict('Archived goals cannot receive allocations.')
      const allContributions=[...goalState(guest).contributions,item]
      budgetAction(()=>validateAllocations(goal,allContributions))
      const total = allContributions.filter(value=>value.goalId===goal.id).reduce((sum,value)=>sum+BigInt(contributionValue(value)),0n)
      if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new DatabaseConflict('Contributions exceed the supported amount range.')
      db.prepare('INSERT INTO goal_contributions (guest_id,id,goalId,amountPaise,date,direction) VALUES (?,?,?,?,?,?)').run(guest,item.id,item.goalId,item.amountPaise,item.date,item.direction??null)
      return goalState(guest)
    }),
    notificationState,
    evaluateNotifications:db.transaction((guest:string):NotificationState=>{
      const state=notificationState(guest),now=new Date(clock())
      const candidates=budgetAction(()=>evaluateAlerts({records:list(guest),goals:goalState(guest),recurring:recurringState(guest),preferences:state.preferences},now,getProfile(guest).personalization?.weekStart??1))
      const items=mergeAlerts(state.items,candidates,now)
      const write=db.prepare('INSERT INTO notifications(guest_id,key,data) VALUES(?,?,?) ON CONFLICT(guest_id,key) DO UPDATE SET data=excluded.data')
      for(const item of items)write.run(guest,item.key,JSON.stringify(item))
      return {preferences:state.preferences,items}
    }),
    saveNotificationPreferences:db.transaction((guest:string,expected:NotificationPreferences,preferences:NotificationPreferences):NotificationState=>{
      const state=notificationState(guest)
      if(!isDeepStrictEqual(state.preferences,notificationPreferencesSchema.parse(expected)))throw new DatabaseConflict('Alert preferences changed. Reload before saving.')
      const value=notificationPreferencesSchema.parse(preferences)
      db.prepare('INSERT INTO notification_preferences(guest_id,data) VALUES(?,?) ON CONFLICT(guest_id) DO UPDATE SET data=excluded.data').run(guest,JSON.stringify(value))
      return service.evaluateNotifications(guest)
    }),
    changeNotification:db.transaction((guest:string,key:string,action:NotificationAction):{state:NotificationState;claimed:boolean}=>{
      const state=notificationState(guest),item=state.items.find(item=>item.key===key)
      if(!item)throw new DatabaseNotFound('Notification not found.')
      let claimed=false
      if(action==='claim'||action==='claimAndroid'){
        if(item.active&&item.state==='unread'&&!item.browserClaimed&&(action==='claimAndroid'||state.preferences.browserDelivery)&&state.preferences.enabled[item.type]&&clock()>=Date.parse(item.createdAt)&&clock()-Date.parse(item.createdAt)<=300000){item.browserClaimed=true;claimed=true}
      }else item.state=action==='dismiss'?'dismissed':action
      db.prepare('UPDATE notifications SET data=? WHERE guest_id=? AND key=?').run(JSON.stringify(item),guest,key)
      return {state,claimed}
    }),
    recurringState,
    syncRecurring:db.transaction((guest:string):RecurringState=>{
      const generated=budgetAction(()=>generateRecurring(recurringState(guest),new Date(clock())))
      for(const item of generated.changes)db.prepare('UPDATE recurring_rules SET data=? WHERE guest_id=? AND id=?').run(JSON.stringify(item.rule),guest,item.rule.id)
      for(const item of generated.occurrences)db.prepare('INSERT INTO recurring_occurrences(guest_id,rule_id,due_date,data) VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(guest,item.ruleId,item.dueDate,JSON.stringify(item))
      return recurringState(guest)
    }),
    changeRecurring:db.transaction((guest:string,input:RecurringChange):RecurringState=>{
      const value=recurringChangeSchema.parse(input),key=`recurring:${value.requestId}`,hash=createHash('sha256').update(JSON.stringify(value)).digest('hex')
      const receipt=db.prepare('SELECT hash FROM transaction_requests WHERE guest_id=? AND key=?').get(guest,key) as {hash:string}|undefined
      if(receipt){if(receipt.hash!==hash)throw new DatabaseConflict('Conflicting recurring confirmation retry.');return recurringState(guest)}
      const state=recurringState(guest)
      if(value.operation==='rule'){
        const before=state.rules.find(rule=>rule.id===value.rule.id)??null
        if(!isDeepStrictEqual(before,value.expected))throw new DatabaseConflict('This recurring rule changed. Refresh and review the latest settings.')
        const rule=budgetAction(()=>validateRecurringRule(value.rule,before,state.occurrences.some(item=>item.ruleId===value.rule.id),!!value.history&&!!value.rule.endDate&&value.rule.endDate<reportingDate(new Date(clock()))))
        if(!before&&rule.sourceTransactionId){const source=get(guest,rule.sourceTransactionId);if(!source)throw new DatabaseNotFound('Source transaction not found.');if(source.refundOf)throw new DatabaseConflict('A linked refund cannot become a recurring rule.')}
        if(value.history&&before)throw new DatabaseConflict('Backfill choices apply only to a new recurring rule.')
        const plan=value.history?budgetAction(()=>prepareRecurringCreation(rule,value.history!,new Date(clock()),rule.sourceTransactionId?get(guest,rule.sourceTransactionId):undefined)):null
        db.prepare('INSERT INTO recurring_rules(guest_id,id,data) VALUES(?,?,?) ON CONFLICT(guest_id,id) DO UPDATE SET data=excluded.data').run(guest,rule.id,JSON.stringify(plan?.rule??rule))
        if(plan){
          if(plan.records.length)service.insertBatch(guest,plan.records,`recurring-backfill:${rule.id}`)
          for(const item of plan.occurrences)db.prepare('INSERT INTO recurring_occurrences(guest_id,rule_id,due_date,data) VALUES(?,?,?,?)').run(guest,item.ruleId,item.dueDate,JSON.stringify(item))
        }
      }else{
        const before=state.occurrences.find(item=>item.ruleId===value.expected.ruleId&&item.dueDate===value.expected.dueDate)
        if(!before)throw new DatabaseNotFound('Recurring occurrence not found.')
        if(!isDeepStrictEqual(before,value.expected))throw new DatabaseConflict('This recurring draft changed or was resolved. Refresh before confirming.')
        const after=budgetAction(()=>changeRecurringDraft(value,new Date(clock())))
        if(value.operation==='confirm')service.insertBatch(guest,[after.draft],`recurring-occur:${after.ruleId}:${after.dueDate}`)
        db.prepare('UPDATE recurring_occurrences SET data=? WHERE guest_id=? AND rule_id=? AND due_date=?').run(JSON.stringify(after),guest,after.ruleId,after.dueDate)
      }
      db.prepare('INSERT INTO transaction_requests(guest_id,key,hash) VALUES(?,?,?)').run(guest,key,hash)
      return recurringState(guest)
    }),
    confirmPlan:db.transaction((guest:string,input:PlanMutation,requestId:string):GoalState=>{
      const value=budgetAction(()=>validatePlanMutation(input)),key=`plan:${requestId}`,hash=createHash('sha256').update(JSON.stringify(value)).digest('hex')
      const receipt=db.prepare('SELECT hash FROM transaction_requests WHERE guest_id=? AND key=?').get(guest,key) as {hash:string}|undefined
      if(receipt){if(receipt.hash!==hash)throw new DatabaseConflict('Conflicting plan confirmation retry.');return goalState(guest)}
      budgetAction(()=>checkPlanSnapshot(value,goalState(guest)))
      if(value.operation==='create')service.createGoal(guest,value.after!)
      else if(value.operation==='allocate'||value.operation==='withdraw')service.contribute(guest,value.contribution!)
      else {const {id:_id,...patch}=value.after!;service.updateGoal(guest,value.before!.id,patch)}
      db.prepare('INSERT INTO transaction_requests(guest_id,key,hash) VALUES(?,?,?)').run(guest,key,hash)
      return goalState(guest)
    }),
    getProfile,
    updateProfile: (guest: string, patch: Partial<Profile>) => {
      const item = profileSchema.parse({ ...getProfile(guest), ...patch })
      db.prepare('INSERT INTO profiles (guest_id,displayName,voiceLanguage,appearance,personalization) VALUES (?,?,?,?,?) ON CONFLICT(guest_id) DO UPDATE SET displayName=excluded.displayName,voiceLanguage=excluded.voiceLanguage,appearance=excluded.appearance,personalization=excluded.personalization').run(guest,item.displayName,item.voiceLanguage,item.appearance??null,item.personalization?JSON.stringify(item.personalization):null)
      return item
    },
    resetGuest: db.transaction((guest: string) => {
      // Keep the session identity; delete only this guest's application data in one commit.
      for (const table of ['google_sheets','notifications','notification_preferences','recurring_occurrences','recurring_rules','goal_contributions','goals','profiles','transactions','transaction_requests']) db.prepare(`DELETE FROM ${table} WHERE guest_id=?`).run(guest)
    }),
    syncOperation: db.transaction((guest:string, input:OfflineOperation, ledger?: { reportingTimeZone: string; nativeAccount: boolean }):Transaction[] => {
      const op=offlineOperationSchema.parse(input), key=`offline:${op.operationId}`
      const hash=createHash('sha256').update(JSON.stringify(op)).digest('hex')
      const previous=db.prepare('SELECT hash FROM transaction_requests WHERE guest_id=? AND key=?').get(guest,key) as {hash:string}|undefined
      if(previous){if(previous.hash!==hash)throw new DatabaseConflict('Operation ID already used.');return list(guest)}
      if(op.kind==='create')service.insertBatch(guest,[op.transaction],`single:${op.transaction.id}`,ledger?.reportingTimeZone)
      else if(op.kind==='update')service.update(guest,op.id,op.patch,undefined,ledger?.reportingTimeZone)
      else if (ledger?.nativeAccount) {
        service.manageTransactions(guest, {
          kind: 'delete', requestId: op.operationId, expected: op.expected, refunds: op.resolveRefunds ? op.expectedRefunds ?? [] : [],
        }, ledger)
      }
      else {
        if(op.resolveRefunds && !isDeepStrictEqual(list(guest).filter(item=>item.refundOf===op.id).sort((a,b)=>a.id.localeCompare(b.id)),(op.expectedRefunds??[]).slice().sort((a,b)=>a.id.localeCompare(b.id))))throw new DatabaseConflict('Linked refunds changed. Review them before deleting.')
        service.remove(guest,op.id,{expected:op.expected,requestId:op.operationId},op.resolveRefunds)
      }
      db.prepare('INSERT INTO transaction_requests(guest_id,key,hash) VALUES(?,?,?)').run(guest,key,hash)
      return list(guest)
    }),
    insertBatch: db.transaction((guest: string, records: Transaction[], key: string, zone?: string) => {
      const validated = records.map(item => transactionSchema.parse(item))
      if(validated.some(item=>item.deletedAt)) throw new DatabaseConflict('Deleted records can only be recovered through restoration.')
      const hash = createHash('sha256').update(JSON.stringify(validated)).digest('hex')
      const previous = db.prepare('SELECT hash FROM transaction_requests WHERE guest_id = ? AND key = ?').get(guest, key) as { hash: string } | undefined
      if (previous) {
        if (previous.hash !== hash) throw new DatabaseConflict('This request key was already used for different transactions.')
        return list(guest)
      }
      for (const item of validated) {
        const existing = get(guest, item.id, true)
        if (existing) {
          if (encode(transactionSchema.parse(existing)) !== encode(item)) throw new DatabaseConflict('A transaction ID already exists with different details.')
        } else insert.run(guest, item.id, item.type, item.amountPaise, item.description, item.category, item.paymentMethod, item.dateTime, item.source,item.timePrecision??null,metadata(item))
      }
      validateState(all(guest), zone)
      db.prepare('INSERT INTO transaction_requests (guest_id, key, hash) VALUES (?, ?, ?)').run(guest, key, hash)
      return list(guest)
    }),
    update: db.transaction((guest: string, id: string, patch: Partial<Omit<Transaction, 'id'>>, condition?: MutationCondition, zone?: string) => {
      const guard = mutationGuard(guest,id,patch,condition)
      if (guard.replay) return list(guest)
      const existing = get(guest, id)
      if (!existing) throw new DatabaseNotFound('Transaction not found.')
      if('deletedAt' in patch) throw new DatabaseConflict('Use deletion or restoration to change recovery state.')
      if('refundOf' in patch && patch.refundOf !== existing.refundOf && !(patch.refundOf==null && existing.refundOf==null)) throw new DatabaseConflict('A refund link cannot be reassigned. Delete the refund and create the correct linked refund explicitly.')
      const item = transactionSchema.parse({ ...existing, ...patch, id })
      validateState(all(guest).map(record=>record.id===id?item:record), zone)
      db.prepare('UPDATE transactions SET type=?, amountPaise=?, description=?, category=?, paymentMethod=?, dateTime=?, source=?, timePrecision=?, management=? WHERE guest_id=? AND id=?').run(item.type, item.amountPaise, item.description, item.category, item.paymentMethod, item.dateTime, item.source,item.timePrecision??null,metadata(item), guest, id)
      guard.remember()
      return list(guest)
    }),
    remove: db.transaction((guest: string, id: string, condition?: MutationCondition, resolveRefunds = false) => {
      const guard = mutationGuard(guest,id,resolveRefunds?{resolveRefunds}:null,condition)
      if (guard.replay) return list(guest)
      const existing=get(guest,id)
      if(!existing) throw new DatabaseNotFound('Transaction not found.')
      const refunds=list(guest).filter(item=>item.refundOf===id)
      if(refunds.length && !resolveRefunds) throw new DatabaseConflict('This expense has linked refunds. Explicitly delete the expense and its refunds together, or resolve the refunds first.')
      const deletedAt=new Date(clock()).toISOString()
      for(const item of [existing,...refunds])db.prepare('UPDATE transactions SET management=? WHERE guest_id=? AND id=?').run(metadata({...item,deletedAt}),guest,item.id)
      guard.remember()
      return list(guest)
    }),
  }
  return service
}
export type TransactionDatabase = ReturnType<typeof openDatabase>
