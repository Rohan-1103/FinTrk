import request from 'supertest'
import { expect,test,vi } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { openDatabase } from './database.ts'
import { emptyReference,emptyChanges } from './transactionCorrections.ts'
const now=new Date('2026-12-04T10:00Z')
const record=(patch={}) => ({id:crypto.randomUUID(),type:'expense',amountPaise:4000,description:'chai',category:'Food & Drink',paymentMethod:'Cash',dateTime:'2026-12-04T03:00:00.000Z',source:'voice',...patch})
test('matching, selection and cancellation are read-only; explicit update confirmation is isolated and retry-safe',async () => {
 const db=openDatabase(':memory:')
 try {
  const app=createApp(readConfig({}),undefined,undefined,()=>now,db), owner=request.agent(app), other=request.agent(app)
  const first=record(),second=record({description:'chai second'})
  await owner.post('/api/transactions/batch').set('Idempotency-Key',crypto.randomUUID()).send({transactions:[first,second]}).expect(200)
  const result=await owner.post('/api/assistant/interpret').send({text:'Change my morning chai expense from 40 to 35 rupees.'}).expect(200)
  expect(result.body).toMatchObject({status:'correction',proposal:{candidates:[{before:first,after:{...first,amountPaise:3500}},{before:second}]}})
  expect((await owner.get('/api/transactions')).body).toEqual([first,second])
  const foreign=await other.post('/api/assistant/interpret').send({text:'Change chai from 40 to 35'}).expect(200)
  expect(foreign.body.proposal.candidates).toEqual([])
  const body={expected:first,requestId:crypto.randomUUID(),patch:{amountPaise:3500},confirmation:'UPDATE_TRANSACTION'}
  await other.patch(`/api/transactions/${first.id}`).send(body).expect(404)
  await owner.patch(`/api/transactions/${first.id}`).send({...body,confirmation:'yes'}).expect(400)
  await Promise.all([owner.patch(`/api/transactions/${first.id}`).send(body).expect(200),owner.patch(`/api/transactions/${first.id}`).send(body).expect(200)])
  await owner.patch(`/api/transactions/${first.id}`).send({amountPaise:3000}).expect(200)
  const replay=await owner.patch(`/api/transactions/${first.id}`).send(body).expect(200)
  expect(replay.body[0].amountPaise).toBe(3000)
  await owner.patch(`/api/transactions/${first.id}`).send({...body,patch:{amountPaise:2500}}).expect(409)
 }finally{db.close()}
})
test('exact payment update, deletion confirmation, replay and stale snapshot handling reuse transaction endpoints',async () => {
 const db=openDatabase(':memory:')
 try {
  const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db))
  const first=record({description:'grocery',category:'Groceries'}),second=record({description:'auto',dateTime:'2026-12-03T03:00:00.000Z'})
  for(const item of [first,second])await owner.post('/api/transactions').send(item).expect(201)
  const proposed=await owner.post('/api/assistant/interpret').send({text:'Change my grocery payment method from Cash to UPI.'}).expect(200)
  expect(proposed.body.proposal.candidates).toEqual([{before:first,after:{...first,paymentMethod:'UPI'}}])
  await owner.patch(`/api/transactions/${first.id}`).send({expected:first,requestId:crypto.randomUUID(),patch:{paymentMethod:'UPI'},confirmation:'UPDATE_TRANSACTION'}).expect(200)
  await owner.patch(`/api/transactions/${first.id}`).send({expected:first,requestId:crypto.randomUUID(),patch:{amountPaise:3500},confirmation:'UPDATE_TRANSACTION'}).expect(409)
  const deletion=await owner.post('/api/assistant/interpret').send({text:"Delete yesterday's auto expense."}).expect(200)
  expect(deletion.body.proposal.candidates).toEqual([{before:second,after:null}])
  expect((await owner.get('/api/transactions')).body).toHaveLength(2)
  const body={expected:second,requestId:crypto.randomUUID(),confirmation:'DELETE_TRANSACTION'}
  const removal=await owner.delete(`/api/transactions/${second.id}`).send(body).expect(200)
  expect(removal.body).toHaveLength(1)
  await owner.delete(`/api/transactions/${second.id}`).send(body).expect(200)
  await owner.delete(`/api/transactions/${second.id}`).send({...body,requestId:crypto.randomUUID()}).expect(404)
  await owner.patch(`/api/transactions/${second.id}`).send({expected:second,requestId:crypto.randomUUID(),patch:{amountPaise:3500},confirmation:'UPDATE_TRANSACTION'}).expect(404)
  await owner.delete(`/api/transactions/${first.id}`).send({expected:first,requestId:crypto.randomUUID(),confirmation:'DELETE_TRANSACTION'}).expect(409)
  const query=await owner.post('/api/assistant/interpret').send({text:'Total expenditure this month'}).expect(200)
  expect(query.body.answer.current.value).toBe(4000)
 }finally{db.close()}
})
test('model extracts references only, cannot select IDs, mix intents or directly mutate a record',async () => {
 const db=openDatabase(':memory:')
 const correction={intent:'UPDATE_TRANSACTION',language:'Hindi',reference:{...emptyReference,description:'chai',amountPaise:4000,amountEvidence:'40'},changes:{...emptyChanges,amountPaise:3500,amountEvidence:'35'}}
 const interpret=vi.fn().mockResolvedValue({clarification:null,transactions:[],query:null,correction})
 try {
  const owner=request.agent(createApp(readConfig({GROQ_API_KEY:'test-only-key'}),undefined,interpret,()=>now,db)),first=record()
  await owner.post('/api/transactions').send(first).expect(201)
  const proposed=await owner.post('/api/assistant/interpret').send({text:'chai 40 नहीं 35 था',source:'voice'}).expect(200)
  expect(proposed.body.status).toBe('correction')
  expect(interpret.mock.calls[0][0]).toBe('chai 40 नहीं 35 था')
  expect(JSON.stringify(interpret.mock.calls)).not.toContain(first.id)
  expect((await owner.get('/api/transactions')).body).toEqual([first])
  interpret.mockResolvedValueOnce({clarification:null,transactions:[],query:null,correction:{...correction,selectedId:first.id}})
  await owner.post('/api/assistant/interpret').send({text:'chai 40 to 35'}).expect(502)
  interpret.mockResolvedValueOnce({clarification:null,transactions:[{type:'expense'}],query:null,correction})
  await owner.post('/api/assistant/interpret').send({text:'chai 40 to 35'}).expect(502)
 }finally{db.close()}
})
