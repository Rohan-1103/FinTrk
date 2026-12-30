import request from 'supertest'
import { afterEach, expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { openDatabase, type TransactionDatabase } from './database.ts'

const databases: TransactionDatabase[] = []
const temporary: string[] = []
afterEach(() => { databases.splice(0).forEach(db => db.close()); temporary.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })) })
function setup(filename = ':memory:') {
  const db = openDatabase(filename); databases.push(db)
  const app = createApp(readConfig({}), undefined, undefined, undefined, db)
  return { db, app, guest: request.agent(app) }
}
const record = (overrides = {}) => ({ id: randomUUID(), type: 'expense', amountPaise: 4001, description: "Chai '); DROP TABLE transactions; --", category: 'Food & Drink', paymentMethod: 'UPI', dateTime: '2026-11-29T12:00:00Z', source: 'manual', ...overrides })

test('a manual Android request cannot write into a replacement guest session', async () => {
  const { app, guest } = setup()
  const rejected = await request(app).post('/api/transactions').set('X-FinTrk-Existing-Guest','1').send(record()).expect(401)
  expect(rejected.headers['set-cookie']).toBeUndefined()
  await request(app).get('/api/transactions/manual-ledger').expect(401)
  await guest.get('/api/transactions').expect(200)
  const entry = record()
  await guest.post('/api/transactions').set('X-FinTrk-Existing-Guest','1').send(entry).expect(201,[entry])
})

test('guest CRUD uses integer paise, parameterized values, stable insertion order and does not mutate another guest', async () => {
  const { app, guest } = setup()
  const first = record(), second = record({ source: 'voice', type: 'income' })
  const initial = await guest.get('/api/transactions').expect(200)
  expect(initial.body).toEqual([])
  expect(initial.headers['set-cookie'][0]).toMatch(/HttpOnly/)
  expect(initial.headers['set-cookie'][0]).toMatch(/SameSite=Strict/)
  await guest.post('/api/transactions').send(first).expect(201)
  await guest.post('/api/transactions').send(second).expect(201)
  const patched = await guest.patch(`/api/transactions/${first.id}`).send({ amountPaise: 5050, description: 'Updated chai' }).expect(200)
  expect(patched.body).toEqual([{ ...first, amountPaise: 5050, description: 'Updated chai' }, second])
  const other = request.agent(app)
  expect((await other.get('/api/transactions')).body).toEqual([])
  await other.patch(`/api/transactions/${first.id}`).send({ amountPaise: 1 }).expect(404)
  await other.delete(`/api/transactions/${first.id}`).expect(404)
  // The same UUID is valid for a different guest and never accesses the first guest's row.
  await other.post('/api/transactions').send(first).expect(201)
  await guest.delete(`/api/transactions/${first.id}`).expect(200)
  expect((await guest.get('/api/transactions')).body).toEqual([second])
  expect((await other.get('/api/transactions')).body).toEqual([first])
})

test('batch insertion is atomic and idempotent, including after edits and deletion', async () => {
  const { guest } = setup()
  const first = record(), second = record({ source: 'voice' }), key = randomUUID()
  const batch = () => guest.post('/api/transactions/batch').set('Idempotency-Key', key).send({ transactions: [first, second] })
  await batch().expect(200); await batch().expect(200)
  expect((await guest.get('/api/transactions')).body).toEqual([first, second])
  await guest.patch(`/api/transactions/${first.id}`).send({ description: 'Edited' }).expect(200)
  await guest.delete(`/api/transactions/${second.id}`).expect(200)
  await batch().expect(200)
  expect((await guest.get('/api/transactions')).body).toEqual([{ ...first, description: 'Edited' }])
  await guest.post('/api/transactions/batch').set('Idempotency-Key', key).send({ transactions: [first] }).expect(409)
  const third = record()
  await guest.post('/api/transactions/batch').set('Idempotency-Key', randomUUID()).send({ transactions: [third, { ...first, amountPaise: 2 }] }).expect(409)
  expect((await guest.get('/api/transactions')).body).toHaveLength(1)
})

test('single creation retries never duplicate, overwrite edited records, or recreate deleted records', async () => {
  const { guest } = setup()
  const first = record()
  await guest.post('/api/transactions').send(first).expect(201)
  await guest.post('/api/transactions').send(first).expect(201)
  await guest.post('/api/transactions').send({ ...first, amountPaise: 2 }).expect(409)
  await guest.delete(`/api/transactions/${first.id}`).expect(200)
  await guest.post('/api/transactions').send(first).expect(201)
  expect((await guest.get('/api/transactions')).body).toEqual([])
})

test.each([
  { amountPaise: 1.2 }, { amountPaise: 0 }, { amountPaise: -1 }, { amountPaise: Number.MAX_SAFE_INTEGER + 1 },
  { amountPaise: '40' }, { type: 'other' }, { id: 'invalid' }, { source: 'ai' }, { category: 'fake' }, { dateTime: 'tomorrow' }, { description: '' }, { guest_id: 'someone-else' },
])('rejects invalid transaction fields %j without saving', async invalid => {
  const { guest } = setup()
  await guest.post('/api/transactions').send(record(invalid)).expect(400)
  expect((await guest.get('/api/transactions')).body).toEqual([])
})

test('rejects invalid updates, batches, IDs, JSON, content types, large uploads and cross-site access', async () => {
  const { guest } = setup()
  const first = record()
  await guest.post('/api/transactions').send(first).expect(201)
  for (const patch of [{}, { id: randomUUID() }, { amountPaise: 1.1 }, { guest_id: 'another' }]) await guest.patch(`/api/transactions/${first.id}`).send(patch).expect(400)
  await guest.patch(`/api/transactions/${randomUUID()}`).send({ description: 'Missing' }).expect(404)
  await guest.delete('/api/transactions/not-a-uuid').expect(400)
  for (const transactions of [[], [first, first], [record(), record({ amountPaise: -1 })], Array.from({ length: 501 }, () => record())]) {
    await guest.post('/api/transactions/batch').set('Idempotency-Key', randomUUID()).send({ transactions }).expect(400)
  }
  await guest.post('/api/transactions/batch').send({ transactions: [first] }).expect(400)
  await guest.post('/api/transactions').set('Content-Type', 'application/json').send('{bad').expect(400)
  await guest.post('/api/transactions').type('form').send({ amountPaise: 5 }).expect(415)
  await guest.post('/api/transactions').send({ data: 'x'.repeat(530000) }).expect(413)
  await guest.get('/api/transactions').set('Sec-Fetch-Site', 'cross-site').expect(403)
  await guest.post('/api/transactions').set('Origin', 'https://attacker.example').send(record()).expect(403)
  expect((await guest.get('/api/transactions')).body).toEqual([first])
})

test('explicit legacy import runs once per guest, including safe replay after deletion', async () => {
  const { guest } = setup()
  const first = record()
  const imported = () => guest.post('/api/transactions/batch').set('Idempotency-Key', randomUUID()).send({ transactions: [first], importLocal: true })
  await imported().expect(200)
  await guest.delete(`/api/transactions/${first.id}`).expect(200)
  await imported().expect(200)
  expect((await guest.get('/api/transactions')).body).toEqual([])
  await guest.post('/api/transactions/batch').set('Idempotency-Key', randomUUID()).send({ transactions: [record()], importLocal: true }).expect(409)
})

test('database and guest identity survive closing and reopening a file', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'fintrk-db-')); temporary.push(directory)
  const filename = join(directory, 'test.sqlite')
  const first = setup(filename), item = record()
  const created = await first.guest.post('/api/transactions').send(item).expect(201)
  const cookie = created.headers['set-cookie'][0].split(';')[0]
  first.db.close(); databases.splice(databases.indexOf(first.db), 1)
  const second = setup(filename)
  const response = await request(second.app).get('/api/transactions').set('Cookie', cookie).expect(200)
  expect(response.body).toEqual([item])
  expect(response.headers['set-cookie']).toBeUndefined()
  await request(second.app).post('/api/transactions').set('Cookie', cookie).send(item).expect(201)
  expect((await request(second.app).get('/api/transactions').set('Cookie', cookie)).body).toHaveLength(1)
  const forged = await request(second.app).get('/api/transactions').set('Cookie', `fintrk_guest=${'a'.repeat(64)}`).expect(200)
  expect(forged.body).toEqual([])
  expect(forged.headers['set-cookie']).toBeDefined()
})
