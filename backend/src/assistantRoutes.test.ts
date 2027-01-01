import request from 'supertest'
import { expect, test, vi } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import type { InterpretText } from './interpretation.ts'
import {openDatabase} from './database.ts'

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

test.each([
  ['English', 'Yesterday night I spent Rs. 230 on dinner and paid in cash.'],
  ['Hindi', 'कल रात मैंने खाने पर 230 रुपये खर्च किए और नकद भुगतान किया।'],
  ['Hinglish', 'Kal raat maine dinner pe 230 rupees kharch kiye aur cash mein pay kiya.'],
  ['Marathi', 'काल रात्री मी जेवणासाठी २३० रुपये खर्च केले आणि रोख पैसे दिले.'],
  ['Gujarati', 'ગઈકાલે રાત્રે મેં ભોજન માટે ૨૩૦ રૂપિયા ખર્ચ્યા અને રોકડ ચૂકવ્યા.'],
  ['Bengali', 'গতকাল রাতে আমি খাবারের জন্য ২৩০ টাকা খরচ করেছি এবং নগদ দিয়েছি।'],
  ['English with speech pauses', 'Yesterday night, I spent Rs. 230 on dinner, and paid in cash.'],
  ['English with a trailing payment phrase', 'I paid Rs. 230 for dinner last night, in cash.'],
  ['English with a spoken amount', 'Last night I spent two hundred and thirty rupees on dinner, paid in cash.'],
  ['Hindi with speech pauses', 'कल रात, मैंने खाने पर 230 रुपये खर्च किए, और नकद भुगतान किया।'],
  ['Hindi recorded on Samsung', 'कल रात मैंने खाने पर दो सो तीस रुपे खर्च किये और नकद भुगतान किया'],
  ['Hinglish with dinner transcribed in Devanagari', 'कल रात मैंने डिनर पे 230 रुपिस खर्च किये और कैश में पे किया।'],
  ['Hinglish with speech pauses', 'Kal raat, maine dinner pe 230 rupees kharch kiye, aur cash mein pay kiya.'],
  ['Marathi with speech pauses', 'काल रात्री, मी जेवणासाठी २३० रुपये खर्च केले, आणि रोख पैसे दिले.'],
  ['Marathi with night transcribed as रातरी', 'काल रातरी मी जेवणासाठी २३० रुपये खर्च केले आणि रोख पैसे दिले.'],
  ['Gujarati with speech pauses', 'ગઈકાલે રાત્રે, મેં ભોજન માટે ૨૩૦ રૂપિયા ખર્ચ્યા, અને રોકડ ચૂકવ્યા.'],
  ['Bengali with speech pauses', 'গতকাল রাতে, আমি খাবারের জন্য ২৩০ টাকা খরচ করেছি, এবং নগদ দিয়েছি।'],
] as const)('interprets the full dinner transcript in %s without asking again about cash', async (_,text) => {
  const interpret = vi.fn<InterpretText>().mockRejectedValue(new Error('The model should not be needed'))
  const app = createApp(config, undefined, interpret, () => new Date('2027-01-01T16:00:00Z'))
  const response = await request(app).post('/api/assistant/interpret').send({ text, source: 'voice' }).expect(200)
  expect(response.body.status).toBe('proposals')
  expect(response.body.proposals).toHaveLength(1)
  expect(response.body.proposals[0]).toMatchObject({
    type: 'expense', amountPaise: 23000, category: 'Food & Drink', paymentMethod: 'Cash',
    dateTime: '2026-12-31T16:30:00.000Z', timePrecision: 'night', source: 'voice',
  })
  expect(response.body.proposals[0]).not.toHaveProperty('id')
  expect(interpret).not.toHaveBeenCalled()
})

test.each([
  ['English', 'Yesterday night I spent Rs. 230 on dinner and paid the bill via UPI.', 23000, 'dinner', 'UPI'],
  ['Gujarati', 'ગઈકાલે રાત્રેમે ભોજન માટે ચાલીસ રૂપ્યા ખર્ચયા અને રોકળા ચુકવ્યા', 4000, 'ભોજન', 'Cash'],
  ['Bengali', 'গতকাল রাতে খাবারে বিস তাকা নগদ খরোছ করেছি', 2000, 'খাবারে', 'Cash'],
] as const)('interprets the exact Samsung microphone transcript in %s', async (_, text, amountPaise, description, paymentMethod) => {
  const interpret = vi.fn<InterpretText>().mockRejectedValue(new Error('The model should not be needed'))
  const app = createApp(config, undefined, interpret, () => new Date('2027-01-01T16:00:00Z'))
  const response = await request(app).post('/api/assistant/interpret').send({ text, source: 'voice' }).expect(200)
  expect(response.body.status).toBe('proposals')
  expect(response.body.proposals).toHaveLength(1)
  expect(response.body.proposals[0]).toMatchObject({
    type: 'expense', amountPaise, description, category: 'Food & Drink', paymentMethod,
    dateTime: '2026-12-31T16:30:00.000Z', timePrecision: 'night', source: 'voice',
  })
  expect(response.body.proposals[0]).not.toHaveProperty('id')
  expect(interpret).not.toHaveBeenCalled()
})

test('invalid model output and provider failures return errors without using fake fallback responses', async () => {
  const interpret = vi.fn<InterpretText>().mockResolvedValue({ ...result, transactions: [{ ...result.transactions[0], amountPaise: 'forty' }] })
  const app = createApp(config, undefined, interpret)
  await request(app).post('/api/assistant/interpret').send({ text: 'I bought chai for 40 yesterday' }).expect(502)
  interpret.mockRejectedValue(new Error('private provider info'))
  const response = await request(app).post('/api/assistant/interpret').send({ text: 'I bought chai for 40 yesterday' }).expect(502)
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

test.each([429,503])('provider availability failures report actionable status %s without leaking diagnostics',async(status)=>{
 const interpret=vi.fn<InterpretText>().mockRejectedValue(Object.assign(new Error('Private provider detail'),{status}))
 const response=await request(createApp(config,undefined,interpret)).post('/api/assistant/interpret').send({text:'I bought chai for 40 yesterday'}).expect(status)
 expect(response.body.error).toMatch(status===429?/request limit/:/temporarily unavailable/)
 expect(JSON.stringify(response.body)).not.toContain('Private provider detail')
 expect(response.body).not.toHaveProperty('proposals')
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

test.each([['One thousand','voice'],['1000','manual']] as const)('legacy thousand clarification resolves %s without a provider request or automatic save',async(answer,source)=>{
 const db=openDatabase(':memory:')
 try{
 const interpret=vi.fn<InterpretText>().mockRejectedValue(new Error('No model request needed'))
 const owner=request.agent(createApp(config,undefined,interpret,()=>now,db))
 const resolved=await owner.post('/api/assistant/interpret').send({text:answer,source,clarification:{command:'Today I spent rupees thousand on food.',question:'Please confirm the exact rupee amount for food.'}}).expect(200)
 expect(interpret).not.toHaveBeenCalled()
 expect(resolved.body.status).toBe('proposals')
 expect(resolved.body.mode).toBe('parser')
 expect(resolved.body.proposals).toHaveLength(1)
 expect(resolved.body.proposals[0]).toMatchObject({amountPaise:100000,description:'food',category:'Food & Drink',source,timePrecision:'day'})
 expect((await owner.get('/api/transactions')).body).toEqual([])
 const records=resolved.body.proposals.map((proposal:object)=>({...proposal,id:crypto.randomUUID()}))
 await owner.post('/api/transactions/batch').set('Idempotency-Key',records[0].id).send({transactions:records}).expect(200)
 expect((await owner.get('/api/transactions')).body).toMatchObject([{id:records[0].id,amountPaise:100000,source}])
 }finally{db.close()}
})

test('numeric clarification retains the original date and payment method without relying on the provider',async()=>{
 const interpret=vi.fn<InterpretText>().mockRejectedValue(new Error('No model call needed'))
 const response=await request(createApp(config,undefined,interpret,()=>now)).post('/api/assistant/interpret').send({text:'One thousand',source:'voice',clarification:{command:'I spent rupees thousand on food yesterday via UPI',question:'Please confirm the exact amount.'}}).expect(200)
 expect(response.body.proposals[0]).toMatchObject({amountPaise:100000,paymentMethod:'UPI',dateTime:'2026-11-28T18:40:00.000Z',source:'voice'})
 expect(interpret).not.toHaveBeenCalled()
})
