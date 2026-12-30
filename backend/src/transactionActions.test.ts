import { randomUUID } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { afterEach, expect, test } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { openDatabase } from './database.ts'
import type { Transaction } from '@fintrk/transactions'

const databases: ReturnType<typeof openDatabase>[] = []
afterEach(() => { databases.splice(0).forEach(database => database.close()) })
const day = 24 * 60 * 60 * 1000
const endpoint = '/api/transactions/management'
const requestId = randomUUID

function fixture() {
  let now = Date.parse('2026-12-21T10:00:00Z')
  const database = openDatabase(':memory:', () => now)
  databases.push(database)
  const app = express()
  app.use((req, res, next) => {
    if (req.get('X-Fixture-Lose-Response') === '1') {
      const end = res.end.bind(res)
      res.end = function (...args: Parameters<typeof res.end>) {
        if (res.statusCode === 200) {
          res.socket?.destroy()
          return res
        }
        return end(...args)
      }
    }
    next()
  })
  app.use(createApp(readConfig({}), undefined, undefined, undefined, database))
  return { owner: request.agent(app), other: request.agent(app), advance: (ms: number) => { now += ms } }
}

function transaction(change: Partial<Transaction> = {}): Transaction {
  return {
    id: randomUUID(), type: 'expense', amountPaise: 1000, description: 'Management test expense',
    category: 'Groceries', dateTime: '2026-12-21T09:00:00Z', paymentMethod: 'UPI', source: 'manual', ...change,
  }
}

function draft({ source: _source, ...value }: Transaction) { return value }

test('competing partial refunds share one cap and deletion requires the exact linked snapshot', async () => {
  const { owner, other } = fixture()
  const original = transaction()
  await owner.post('/api/transactions').send(original).expect(201)
  const change = (amountPaise: number) => ({
    kind: 'refund', requestId: requestId(), expected: original,
    record: draft(transaction({ amountPaise })),
  })
  const results = await Promise.all([owner.post(endpoint).send(change(600)), owner.post(endpoint).send(change(700))])
  expect(results.map(result => result.status).sort()).toEqual([200,409])
  const { active } = (await owner.get(endpoint).expect(200)).body
  const refund = active.find((record: Transaction) => record.refundOf === original.id) as Transaction
  await owner.post(endpoint).send({
    kind: 'delete', requestId: requestId(), expected: original, refunds: [{ ...refund, amountPaise: 100 }],
  }).expect(409)
  await owner.post(endpoint).send(change(401)).expect(409)
  await owner.post(endpoint).send(change(1000 - refund.amountPaise)).expect(200)
  const reviewed = (await owner.get(endpoint).expect(200)).body.active.slice(1)
  const deletion = { kind: 'delete', requestId: requestId(), expected: original, refunds: reviewed }
  await other.post(endpoint).send(deletion).expect(409)
  await expect(owner.post(endpoint).set('X-Fixture-Lose-Response','1').send(deletion)).rejects.toMatchObject({ code: 'ECONNRESET' })
  const replay = await owner.post(endpoint).send(deletion).expect(200)
  expect(replay.body.active).toEqual([])
  expect(replay.body.deleted.map((record: Transaction) => record.id)).toEqual([original.id, ...reviewed.map((record: Transaction) => record.id)])
  await owner.post(endpoint).send({ ...deletion, refunds: [] }).expect(409)
  expect((await other.get(endpoint).expect(200)).body).toEqual({ active: [], deleted: [] })
})

test('restores the original first and enforces the exact 30-day cutoff and active refund cap', async () => {
  const { owner, advance } = fixture()
  const original = transaction()
  await owner.post('/api/transactions').send(original).expect(201)
  const refunded = await owner.post(endpoint).send({
    kind: 'refund', requestId: requestId(), expected: original, record: draft(transaction({ amountPaise: 800 })),
  }).expect(200)
  const refund = refunded.body.active[1]
  const moved = await owner.post(endpoint).send({
    kind: 'delete', requestId: requestId(), expected: original, refunds: [refund],
  }).expect(200)
  const [deletedOriginal, deletedRefund] = moved.body.deleted
  advance(30 * day - 1)
  const restore = (expected: Transaction) => ({ kind: 'restore', requestId: requestId(), expected })
  await owner.post(endpoint).send(restore(deletedRefund)).expect(409)
  const restoreOriginal = restore(deletedOriginal)
  await owner.post(endpoint).send(restoreOriginal).expect(200)
  await owner.post(endpoint).send({
    kind: 'refund', requestId: requestId(), expected: original, record: draft(transaction({ amountPaise: 300 })),
  }).expect(200)
  await owner.post(endpoint).send(restore(deletedRefund)).expect(409)
  advance(1)
  expect((await owner.get(endpoint).expect(200)).body.deleted).toEqual([])
  await owner.post(endpoint).send(restore(deletedRefund)).expect(409)
  await owner.post(endpoint).send(restoreOriginal).expect(200)
  expect((await owner.get(endpoint).expect(200)).body.active).toHaveLength(2)
})

test('commits only split components, retries once, and edits or deletes only the selected component', async () => {
  const { owner } = fixture()
  const components = [draft(transaction({ amountPaise: 650 })), draft(transaction({ amountPaise: 350, paymentMethod: 'Cash' }))]
  const split = { kind: 'split', requestId: requestId(), total: 1000, components }
  await owner.post(endpoint).send({ ...split, total: 1001 }).expect(409)
  expect((await owner.get(endpoint).expect(200)).body.active).toEqual([])
  await owner.post(endpoint).send(split).expect(200)
  const { active } = (await owner.post(endpoint).send(split).expect(200)).body
  expect(active.map((part: Transaction) => part.splitGroupId)).toEqual([split.requestId, split.requestId])
  expect(active.map((part: Transaction) => part.id)).toEqual(components.map(part => part.id))
  const edit = { kind: 'edit', requestId: requestId(), expected: active[1], record: { ...components[1], amountPaise: 400 } }
  const result = await owner.post(endpoint).send(edit).expect(200)
  expect(result.body.active).toEqual([active[0], { ...active[1], amountPaise: 400 }])
  await owner.post(endpoint).send({ kind: 'delete', requestId: requestId(), expected: active[1], refunds: [] }).expect(409)
  const deleted = await owner.post(endpoint).send({
    kind: 'delete', requestId: requestId(), expected: result.body.active[1], refunds: [],
  }).expect(200)
  expect(deleted.body.active).toEqual([active[0]])
  expect(deleted.body.deleted.map((record: Transaction) => record.id)).toEqual([active[1].id])
})
