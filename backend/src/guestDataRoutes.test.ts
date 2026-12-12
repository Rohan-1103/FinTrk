import request from 'supertest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { createApp } from './app.ts'
import { openDatabase, type TransactionDatabase } from './database.ts'
import { readConfig } from './config.ts'

const databases: TransactionDatabase[] = []
const directories: string[] = []
afterEach(() => { databases.splice(0).forEach(db => db.close()); directories.splice(0).forEach(path => rmSync(path,{ recursive: true,force: true })) })
function setup(path = ':memory:') {
  const db = openDatabase(path); databases.push(db)
  const app = createApp(readConfig({}),undefined,undefined,undefined,db)
  return { db,app,guest: request.agent(app) }
}
const goal = (overrides = {}) => ({ id: randomUUID(),name: "Savings '); DROP TABLE goals; --",type: 'savings',targetPaise: 100000,period: 'monthly',startDate: '2026-11-01',endDate: '2026-11-30',category: null,...overrides })
const contribution = (goalId: string, overrides = {}) => ({ id: randomUUID(),goalId,amountPaise: 25001,date: '2026-11-29',...overrides })
const transaction = () => ({ id: randomUUID(),description: 'Test transaction',type: 'expense',amountPaise: 4000,category: 'Other',paymentMethod: 'Cash',dateTime: '2026-11-29T12:00:00Z',source: 'manual' })

test('goals CRUD, contribution persistence, stable retries and cascade deletion preserve other data', async () => {
  const { guest } = setup()
  const first = goal(), second = goal({ name: 'Second' })
  expect((await guest.get('/api/goals').expect(200)).body).toEqual({ goals: [],contributions: [] })
  await guest.post('/api/goals').send(first).expect(201)
  await guest.post('/api/goals').send(first).expect(201)
  await guest.post('/api/goals').send(second).expect(201)
  expect((await guest.get(`/api/goals/${first.id}`)).body).toEqual(first)
  const payment = contribution(first.id)
  await guest.post(`/api/goals/${first.id}/contributions`).send(payment).expect(201)
  await guest.post(`/api/goals/${first.id}/contributions`).send(payment).expect(201)
  expect((await guest.get(`/api/goals/${first.id}/contributions`).expect(200)).body).toEqual([payment])
  const updated = await guest.patch(`/api/goals/${first.id}`).send({ name: 'Holiday',targetPaise: 200000 }).expect(200)
  expect(updated.body.goals[0]).toEqual({ ...first,name: 'Holiday',targetPaise: 200000 })
  expect(updated.body.contributions).toEqual([payment])
  await guest.post('/api/goals').send({ ...first,name: 'Conflicting retry' }).expect(409)
  await guest.post(`/api/goals/${first.id}/contributions`).send({ ...payment,amountPaise: 1 }).expect(409)
  await guest.patch(`/api/goals/${first.id}`).send({ type: 'spending' }).expect(409)
  expect((await guest.get('/api/transactions')).body).toEqual([])
  const deleted = await guest.delete(`/api/goals/${first.id}`).expect(200)
  expect(deleted.body).toEqual({ goals: [second],contributions: [] })
})

test.each([
  { targetPaise: 0 },{ targetPaise: 1.5 },{ targetPaise: Number.MAX_SAFE_INTEGER+1 },{ category: 'Food & Drink' },
  { startDate: '2026-11-02' },{ endDate: '2026-11-31' },{ period: 'custom',startDate: '2026-12-01' },{ name: '' },{ guest_id: 'other' },
])('invalid goals are rejected without saving: %j', async fields => {
  const { guest } = setup()
  await guest.post('/api/goals').send(goal(fields)).expect(400)
  expect((await guest.get('/api/goals')).body).toEqual({ goals: [],contributions: [] })
})

test('validates partial edits, contribution dates, types, amounts, goal IDs and integer overflow', async () => {
  const { guest } = setup()
  const savings = goal(), spending = goal({ type: 'spending',category: 'Food & Drink' })
  await guest.post('/api/goals').send(savings).expect(201)
  await guest.post('/api/goals').send(spending).expect(201)
  await guest.post(`/api/goals/${spending.id}/contributions`).send(contribution(spending.id)).expect(409)
  await guest.post(`/api/goals/${savings.id}/contributions`).send(contribution(spending.id)).expect(400)
  for (const fields of [{ amountPaise: 0 },{ amountPaise: 1.2 },{ date: 'invalid' },{ date: '2026-02-30' }]) await guest.post(`/api/goals/${savings.id}/contributions`).send(contribution(savings.id,fields)).expect(400)
  await guest.post(`/api/goals/${savings.id}/contributions`).send(contribution(savings.id,{ date: '2026-12-01' })).expect(409)
  for (const patch of [{},{ id: randomUUID() },{ startDate: '2026-11-02' },{ guest_id: 'other' }]) await guest.patch(`/api/goals/${savings.id}`).send(patch).expect(400)
  await guest.get('/api/goals/not-a-uuid').expect(400)
  await guest.post(`/api/goals/${randomUUID()}/contributions`).send(contribution(randomUUID())).expect(400)
  const huge = contribution(savings.id,{ amountPaise: Number.MAX_SAFE_INTEGER })
  await guest.post(`/api/goals/${savings.id}/contributions`).send(huge).expect(201)
  await guest.post(`/api/goals/${savings.id}/contributions`).send(contribution(savings.id,{ amountPaise: 1 })).expect(409)
  expect((await guest.get(`/api/goals/${savings.id}/contributions`)).body).toEqual([huge])
})

test('profiles retrieve defaults, update validated fields and reject guest selection and invalid appearance fields', async () => {
  const { guest } = setup()
  expect((await guest.get('/api/profile')).body).toEqual({ displayName: '',voiceLanguage: 'Automatic' })
  expect((await guest.patch('/api/profile').send({ displayName: ' Rohan Sharma ',voiceLanguage: 'Marathi' }).expect(200)).body).toEqual({ displayName: 'Rohan Sharma',voiceLanguage: 'Marathi' })
  expect((await guest.patch('/api/profile').send({ voiceLanguage: 'Bengali' }).expect(200)).body.displayName).toBe('Rohan Sharma')
  for (const value of [{},{ displayName: 'x'.repeat(81) },{ voiceLanguage: 'unknown' },{ appearance: 'invalid' },{ guest_id: 'other' }]) await guest.patch('/api/profile').send(value).expect(400)
})

test('all endpoints share the same guest cookie and prevent cross-session reads, writes, contributions and resets', async () => {
  const { app,guest } = setup(), other = request.agent(app)
  const first = goal()
  await guest.post('/api/goals').send(first).expect(201)
  await guest.patch('/api/profile').send({ displayName: 'Private name' }).expect(200)
  await guest.post('/api/transactions').send(transaction()).expect(201)
  expect((await other.get('/api/goals')).body).toEqual({ goals: [],contributions: [] })
  expect((await other.get('/api/profile')).body.displayName).toBe('')
  expect((await other.get('/api/transactions')).body).toEqual([])
  await other.get(`/api/goals/${first.id}`).expect(404)
  await other.get(`/api/goals/${first.id}/contributions`).expect(404)
  await other.patch(`/api/goals/${first.id}`).send({ name: 'Intruder' }).expect(404)
  await other.delete(`/api/goals/${first.id}`).expect(404)
  await other.post(`/api/goals/${first.id}/contributions`).send(contribution(first.id)).expect(404)
  await other.post('/api/guest/reset').send({ confirmation: 'RESET_GUEST_DATA',guest_id: 'other' }).expect(400)
  await other.post('/api/guest/reset').send({ confirmation: 'RESET_GUEST_DATA' }).expect(200)
  expect((await guest.get('/api/goals')).body.goals).toEqual([first])
  expect((await guest.get('/api/profile')).body.displayName).toBe('Private name')
  expect((await guest.get('/api/transactions')).body).toHaveLength(1)
  await other.get('/api/profile').set('Sec-Fetch-Site','cross-site').expect(403)
  await other.post('/api/guest/reset').set('Origin','https://example.invalid').send({ confirmation: 'RESET_GUEST_DATA' }).expect(403)
})

test('confirmed guest reset deletes all associated data atomically, preserves other guests, and allows a fresh start', async () => {
  const { guest,app } = setup(), other = request.agent(app)
  const savings = goal(), expense = transaction(), key = randomUUID()
  await guest.post('/api/goals').send(savings).expect(201)
  await guest.post(`/api/goals/${savings.id}/contributions`).send(contribution(savings.id)).expect(201)
  await guest.patch('/api/profile').send({ displayName: 'Reset me' }).expect(200)
  await guest.post('/api/transactions/batch').set('Idempotency-Key',key).send({ transactions: [expense] }).expect(200)
  await other.post('/api/goals').send(savings).expect(201)
  await other.patch('/api/profile').send({ displayName: 'Keep me' }).expect(200)
  for (const body of [{},{ confirm: true },{ confirmation: 'no' }]) await guest.post('/api/guest/reset').send(body).expect(400)
  expect((await guest.get('/api/goals')).body.contributions).toHaveLength(1)
  await guest.post('/api/guest/reset').send({ confirmation: 'RESET_GUEST_DATA' }).expect(200)
  expect((await guest.get('/api/goals')).body).toEqual({ goals: [],contributions: [] })
  expect((await guest.get('/api/profile')).body).toEqual({ displayName: '',voiceLanguage: 'Automatic' })
  expect((await guest.get('/api/transactions')).body).toEqual([])
  expect((await other.get('/api/goals')).body.goals).toEqual([savings])
  expect((await other.get('/api/profile')).body.displayName).toBe('Keep me')
  // Reset removed retry records too: a genuinely new save may reuse an earlier UUID.
  await guest.post('/api/transactions/batch').set('Idempotency-Key',key).send({ transactions: [expense] }).expect(200)
  expect((await guest.get('/api/transactions')).body).toEqual([expense])
})

test('goals, contributions and profile persist across SQLite restarts and reset survives reopening', async () => {
  const directory = mkdtempSync(join(tmpdir(),'fintrk-goals-')); directories.push(directory)
  const path = join(directory,'test.sqlite'), first = setup(path), savings = goal(), payment = contribution(savings.id)
  const response = await first.guest.post('/api/goals').send(savings).expect(201)
  const cookie = response.headers['set-cookie'][0].split(';')[0]
  await first.guest.post(`/api/goals/${savings.id}/contributions`).send(payment).expect(201)
  await first.guest.patch('/api/profile').send({ displayName: 'Persistent',voiceLanguage: 'Hindi' }).expect(200)
  first.db.close(); databases.splice(databases.indexOf(first.db),1)
  const second = setup(path)
  expect((await request(second.app).get('/api/goals').set('Cookie',cookie)).body).toEqual({ goals: [savings],contributions: [payment] })
  expect((await request(second.app).get('/api/profile').set('Cookie',cookie)).body).toEqual({ displayName: 'Persistent',voiceLanguage: 'Hindi' })
  await request(second.app).post('/api/guest/reset').set('Cookie',cookie).send({ confirmation: 'RESET_GUEST_DATA' }).expect(200)
  second.db.close(); databases.splice(databases.indexOf(second.db),1)
  const third = setup(path)
  expect((await request(third.app).get('/api/goals').set('Cookie',cookie)).body).toEqual({ goals: [],contributions: [] })
  expect((await request(third.app).get('/api/profile').set('Cookie',cookie)).body.displayName).toBe('')
})
