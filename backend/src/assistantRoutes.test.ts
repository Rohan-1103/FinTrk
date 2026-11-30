import request from 'supertest'
import { expect, test, vi } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import type { InterpretText } from './interpretation.ts'

const now = new Date('2026-11-29T18:40:00Z')
const config = readConfig({ GROQ_API_KEY: 'test-only-key' })
const result = { clarification: null, transactions: [{ type: 'expense', amountPaise: 4000, amountEvidence: '40', description: 'Chai', category: 'Food & Drink', paymentMethod: null, date: 'yesterday', time: null }] }

test('interpret endpoint validates proposals and controls source and date resolution', async () => {
  const interpret = vi.fn<InterpretText>().mockResolvedValue(result)
  const response = await request(createApp(config, undefined, interpret, () => now)).post('/api/assistant/interpret').send({ text: 'spent 40 on chai yesterday', source: 'voice' }).expect(200)
  expect(response.body.status).toBe('proposals')
  expect(response.body.proposals[0]).toMatchObject({ source: 'voice', dateTime: '2026-11-28T18:40:00.000Z', paymentMethod: 'Unspecified', amountPaise: 4000 })
  expect(response.body.proposals[0]).not.toHaveProperty('id')
  expect(response.headers['cache-control']).toBe('no-store')
})

test('without credentials the endpoint uses the labeled deterministic parser and makes no model calls', async () => {
  const interpret = vi.fn<InterpretText>()
  const app = createApp(readConfig({}), undefined, interpret, () => now)
  const response = await request(app).post('/api/assistant/interpret').send({ text: 'spent 40 on chai and received 100 as gift' }).expect(200)
  expect(response.body.mode).toBe('parser')
  expect(response.body.proposals).toHaveLength(2)
  expect(response.body.notice).toMatch(/Limited deterministic parser/)
  const clarification = await request(app).post('/api/assistant/interpret').send({ text: 'spent on chai' }).expect(200)
  expect(clarification.body.status).toBe('clarification')
  expect(interpret).not.toHaveBeenCalled()
})

test('invalid model output and provider failures return errors without using fake fallback responses', async () => {
  const interpret = vi.fn<InterpretText>().mockResolvedValue({ ...result, transactions: [{ ...result.transactions[0], amountPaise: 'forty' }] })
  const app = createApp(config, undefined, interpret)
  await request(app).post('/api/assistant/interpret').send({ text: 'spent 40 on chai' }).expect(502)
  interpret.mockRejectedValue(new Error('private provider info'))
  const response = await request(app).post('/api/assistant/interpret').send({ text: 'spent 40 on chai' }).expect(502)
  expect(JSON.stringify(response.body)).not.toContain('private provider info')
  expect(response.body).not.toHaveProperty('proposals')
})

test('rejects invalid request bodies, excessive text and malformed JSON', async () => {
  const app = createApp(readConfig({}))
  for (const body of [{}, { text: '' }, { text: 'x'.repeat(2001) }, { text: 'spent 40 on tea', source: 'untrusted' }, { text: 'spent 40 on tea', extra: true }]) {
    await request(app).post('/api/assistant/interpret').send(body).expect(400)
  }
  await request(app).post('/api/assistant/interpret').set('Content-Type', 'application/json').send('{broken').expect(400)
  await request(app).post('/api/assistant/interpret').send({ text: 'x'.repeat(40000) }).expect(413)
})

test('additional text fills a missing amount and preserves the original command', async () => {
  const app = createApp(readConfig({}), undefined, undefined, () => now)
  const first = await request(app).post('/api/assistant/interpret').send({ text: 'spent on chai' }).expect(200)
  expect(first.body.question).toMatch(/exact rupee amount/)
  const response = await request(app).post('/api/assistant/interpret').send({ text: '40', clarification: { command: first.body.contextText, question: first.body.question } }).expect(200)
  expect(response.body.status).toBe('proposals')
  expect(response.body.proposals[0]).toMatchObject({ amountPaise: 4000, description: 'chai' })
})

test('successive targeted clarification replies resolve amount and description without inventing either', async () => {
  const app = createApp(readConfig({}), undefined, undefined, () => now)
  const first = await request(app).post('/api/assistant/interpret').send({ text: 'spent' }).expect(200)
  const second = await request(app).post('/api/assistant/interpret').send({ text: '40', clarification: { command: first.body.contextText, question: first.body.question } }).expect(200)
  expect(second.body.status).toBe('clarification')
  expect(second.body.question).toMatch(/description/)
  const third = await request(app).post('/api/assistant/interpret').send({ text: 'chai', clarification: { command: second.body.contextText, question: second.body.question } }).expect(200)
  expect(third.body.proposals[0]).toMatchObject({ amountPaise: 4000, description: 'chai' })
})

test('voice clarification preserves multiple transactions and a voice source', async () => {
  const app = createApp(readConfig({}), undefined, undefined, () => now)
  const first = await request(app).post('/api/assistant/interpret').send({ text: 'spent 40 on chai and spent on bus' }).expect(200)
  const second = await request(app).post('/api/assistant/interpret').send({ text: '50', source: 'voice', clarification: { command: first.body.contextText, question: first.body.question } }).expect(200)
  expect(second.body.proposals).toHaveLength(2)
  expect(second.body.proposals.map((item: { amountPaise: number }) => item.amountPaise)).toEqual([4000, 5000])
  expect(second.body.proposals.every((item: { source: string }) => item.source === 'voice')).toBe(true)
})

test('Groq receives clarification context while amounts are grounded only in user text', async () => {
  const interpret = vi.fn<InterpretText>().mockResolvedValue(result)
  const response = await request(createApp(config, undefined, interpret, () => now)).post('/api/assistant/interpret').send({ text: 'yes', clarification: { command: 'spent on chai', question: 'Did you spend 40 rupees?' } }).expect(200)
  expect(interpret.mock.calls[0][0]).toContain('Additional user details:\nyes')
  expect(response.body.status).toBe('clarification')
  expect(response.body).not.toHaveProperty('proposals')
})
