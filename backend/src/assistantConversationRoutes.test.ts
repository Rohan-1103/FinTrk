import request from 'supertest'
import { expect,test,vi } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { openDatabase } from './database.ts'
import type { ConversationStamp } from '@fintrk/transactions'
const initial=new Date('2026-12-04T10:00Z')
const record=(patch={})=>({id:crypto.randomUUID(),type:'expense',amountPaise:4000,description:'chai',category:'Food & Drink',paymentMethod:'Cash',dateTime:'2026-12-04T03:00:00.000Z',source:'voice',...patch})
function chat(client:ReturnType<typeof request.agent>,id:string,text:string,stamp?:ConversationStamp){let call=client.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id);if(stamp)call=call.set('X-FinTrk-Conversation-Revision',String(stamp.revision));return call.send({text})}
test('financial follow-ups inherit the query while retrieving actual records and isolating sessions',async()=>{
 const db=openDatabase(':memory:')
 try{
 const app=createApp(readConfig({}),undefined,undefined,()=>initial,db),owner=request.agent(app),other=request.agent(app),id=crypto.randomUUID()
 for(const item of [record(),record({category:'Groceries',amountPaise:5000,dateTime:'2026-12-03T10:00:00Z'}),record({amountPaise:1000,dateTime:'2026-11-04T10:00:00Z'})])await owner.post('/api/transactions').send(item).expect(201)
 const first=await chat(owner,id,'Total expenditure this month').expect(200)
 expect(first.body.answer.current.value).toBe(9000)
 const second=await chat(owner,id,'What about yesterday?',first.body.conversation).expect(200)
 expect(second.body.answer.current.value).toBe(5000)
 const third=await chat(owner,id,'Only groceries.',second.body.conversation).expect(200)
 expect(third.body.answer.query).toMatchObject({metric:'expenditure',category:'Groceries',time:{period:'yesterday'}})
 const fourth=await chat(owner,id,'And last month?',third.body.conversation).expect(200)
 expect(fourth.body.answer.current.value).toBe(0)
 await chat(other,id,'What about yesterday?',fourth.body.conversation).expect(403)
 await other.delete(`/api/assistant/conversation/${id}`).expect(403)
 const independent=await chat(owner,crypto.randomUUID(),'What about yesterday?').expect(200)
 expect(independent.body.status).toBe('clarification')
 }finally{db.close()}
})
test('pending logging revisions, clarification, explicit confirmation and another transaction never auto-save',async()=>{
 const db=openDatabase(':memory:')
 try{
 const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>initial,db)),id=crypto.randomUUID()
 let result=await chat(owner,id,'spent on chai').expect(200)
 expect(result.body.status).toBe('clarification')
 result=await chat(owner,id,'No, I paid through UPI.',result.body.conversation).expect(200)
 expect(result.body.status).toBe('clarification')
 result=await chat(owner,id,'40',result.body.conversation).expect(200)
 expect(result.body.proposals[0]).toMatchObject({amountPaise:4000,paymentMethod:'UPI'})
 const old=result.body,oldRecords=old.proposals.map((proposal:object)=>({...proposal,id:crypto.randomUUID()}))
 result=await chat(owner,id,'Change it to 35.',result.body.conversation).expect(200)
 expect(result.body.proposals[0]).toMatchObject({amountPaise:3500,paymentMethod:'UPI'})
 await owner.post('/api/transactions/batch').set('Idempotency-Key',oldRecords[0].id).send({transactions:oldRecords,conversation:{id,revision:old.conversation.revision}}).expect(409)
 result=await chat(owner,id,'Add another 50 for transport.',result.body.conversation).expect(200)
 expect(result.body.proposals).toHaveLength(2)
 result=await chat(owner,id,'The second one.',result.body.conversation).expect(200)
 result=await chat(owner,id,'No, I paid through Cash.',result.body.conversation).expect(200)
 expect(result.body.proposals.map((item:{paymentMethod:string})=>item.paymentMethod)).toEqual(['UPI','Cash'])
 expect((await owner.get('/api/transactions')).body).toEqual([])
 const records=result.body.proposals.map((proposal:object)=>({...proposal,id:crypto.randomUUID()})),body={transactions:records,conversation:{id,revision:result.body.conversation.revision}}
 await owner.post('/api/transactions/batch').set('Idempotency-Key',records[0].id).send(body).expect(200)
 await owner.post('/api/transactions/batch').set('Idempotency-Key',records[0].id).send(body).expect(200)
 expect((await owner.get('/api/transactions')).body).toHaveLength(2)
 result=await chat(owner,id,'Add another 50 for transport.',result.body.conversation).expect(200)
 expect(result.body.proposals).toHaveLength(1)
 expect((await owner.get('/api/transactions')).body).toHaveLength(2)
 }finally{db.close()}
})
test('selected existing records and changed corrections require a new confirmation',async()=>{
 const db=openDatabase(':memory:')
 try{
 const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>initial,db)),id=crypto.randomUUID(),first=record(),second=record({description:'chai second'})
 for(const item of [first,second])await owner.post('/api/transactions').send(item).expect(201)
 let result=await chat(owner,id,'Change chai from 40 to 35').expect(200)
 const old=result.body
 result=await chat(owner,id,'The second one.',result.body.conversation).expect(200)
 expect(result.body.proposal.candidates).toHaveLength(1)
 expect(result.body.proposal.candidates[0].before.id).toBe(second.id)
 result=await chat(owner,id,'Change it to 30.',result.body.conversation).expect(200)
 const candidate=result.body.proposal.candidates[0]
 expect(candidate.after.amountPaise).toBe(3000)
 await owner.patch(`/api/transactions/${second.id}`).send({expected:second,requestId:crypto.randomUUID(),patch:{amountPaise:3500},confirmation:'UPDATE_TRANSACTION',conversation:{id,revision:old.conversation.revision}}).expect(409)
 const {id:_id,source:_source,...patch}=candidate.after
 const body={expected:second,requestId:crypto.randomUUID(),patch,confirmation:'UPDATE_TRANSACTION',conversation:{id,revision:result.body.conversation.revision}}
 await owner.patch(`/api/transactions/${second.id}`).send(body).expect(200)
 await owner.patch(`/api/transactions/${second.id}`).send(body).expect(200)
 expect((await owner.get('/api/transactions')).body).toEqual([first,{...second,amountPaise:3000}])
 result=await chat(owner,id,'No, I paid through UPI.',result.body.conversation).expect(200)
 expect(result.body.proposal.candidates[0]).toMatchObject({before:{amountPaise:3000},after:{amountPaise:3000,paymentMethod:'UPI'}})
 }finally{db.close()}
})
test('expiration, clear and provider failures do not resurrect old context or confirmations',async()=>{
 let current=initial
 const db=openDatabase(':memory:')
 try{
 const owner=request.agent(createApp(readConfig({ASSISTANT_CONTEXT_TTL_SECONDS:'30'}),undefined,undefined,()=>current,db)),id=crypto.randomUUID()
 const first=await chat(owner,id,'spent 40 on chai').expect(200)
 current=new Date(current.getTime()+30001)
 await chat(owner,id,'Change it to 35',first.body.conversation).expect(410)
 const records=first.body.proposals.map((proposal:object)=>({...proposal,id:crypto.randomUUID()}))
 await owner.post('/api/transactions/batch').set('Idempotency-Key',records[0].id).send({transactions:records,conversation:{id,revision:first.body.conversation.revision}}).expect(410)
 const fresh=await chat(owner,crypto.randomUUID(),'Total expenditure').expect(200)
 await owner.delete(`/api/assistant/conversation/${fresh.body.conversation.id}`).expect(200)
 await chat(owner,fresh.body.conversation.id,'And last month?',fresh.body.conversation).expect(410)
 expect((await owner.get('/api/transactions')).body).toEqual([])
 }finally{db.close()}
})
test('LLM receives only bounded structured context and not selected repository records',async()=>{
 const db=openDatabase(':memory:'),interpret=vi.fn().mockResolvedValue({clarification:null,transactions:[{type:'expense',amountPaise:4000,amountEvidence:'40',description:'chai',category:'Food & Drink',paymentMethod:null,date:null,time:null}],query:null,correction:null})
 try{
 const owner=request.agent(createApp(readConfig({GROQ_API_KEY:'test-only-key'}),undefined,interpret,()=>initial,db)),id=crypto.randomUUID(),privateRecord=record({description:'Private financial history'})
 await owner.post('/api/transactions').send(privateRecord).expect(201)
 const first=await chat(owner,id,'spent 40 on chai').expect(200)
 interpret.mockResolvedValueOnce({clarification:'Which change do you mean?',transactions:[],query:null,correction:null})
 await chat(owner,id,'Could you revise that?',first.body.conversation).expect(200)
 const args=interpret.mock.lastCall!
 expect(args[0]).toBe('Could you revise that?')
 expect(args[3]).toMatchObject({previousIntent:'LOG_TRANSACTION',pendingCount:1})
 expect(JSON.stringify(args[3]).length).toBeLessThan(2000)
 expect(JSON.stringify(interpret.mock.calls)).not.toContain(privateRecord.description)
 }finally{db.close()}
})

test('LLM follow-up extraction applies only explicit fields to the selected proposal',async()=>{
 const db=openDatabase(':memory:')
 const transaction={type:'expense',amountPaise:4000,amountEvidence:'40',description:'chai',category:'Food & Drink',paymentMethod:'Cash',date:null,time:null}
 const interpret=vi.fn().mockResolvedValue({clarification:null,transactions:[transaction,{...transaction,amountPaise:5000,amountEvidence:'50',description:'bus',category:'Transport'}],query:null,correction:null,followUp:null})
 try{
 const owner=request.agent(createApp(readConfig({GROQ_API_KEY:'test-only-key'}),undefined,interpret,()=>initial,db)),id=crypto.randomUUID()
 let result=await chat(owner,id,'spent 40 on chai via Cash and spent 50 on bus via Cash').expect(200)
 result=await chat(owner,id,'The second one.',result.body.conversation).expect(200)
 interpret.mockResolvedValueOnce({clarification:null,transactions:[],query:null,correction:null,followUp:{metric:null,category:null,paymentMethod:'UPI',time:null,amountPaise:3500,amountEvidence:'35',addAnother:false}})
 result=await chat(owner,id,'Actually 35, UPI.',result.body.conversation).expect(200)
 expect(result.body.proposals).toMatchObject([{description:'chai',amountPaise:4000,paymentMethod:'Cash'},{description:'bus',amountPaise:3500,paymentMethod:'UPI'}])
 expect((await owner.get('/api/transactions')).body).toEqual([])
 }finally{db.close()}
})

test('date follow-ups retarget deletion without converting it into an update',async()=>{
 const db=openDatabase(':memory:')
 try{
 const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>initial,db)),id=crypto.randomUUID()
 const today=record(),yesterday=record({dateTime:'2026-12-03T03:00:00.000Z'})
 for(const item of [today,yesterday])await owner.post('/api/transactions').send(item).expect(201)
 const first=await chat(owner,id,"Delete today's chai expense.").expect(200)
 expect(first.body.proposal.candidates[0].before.id).toBe(today.id)
 const next=await chat(owner,id,'What about yesterday?',first.body.conversation).expect(200)
 expect(next.body.proposal).toMatchObject({intent:'DELETE_TRANSACTION',candidates:[{before:yesterday,after:null}]})
 expect((await owner.get('/api/transactions')).body).toEqual([today,yesterday])
 }finally{db.close()}
})

test('retargeting a revised correction retains the latest proposed amount',async()=>{
 const db=openDatabase(':memory:')
 try{
 const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>initial,db)),id=crypto.randomUUID()
 const today=record(),yesterday=record({dateTime:'2026-12-03T03:00:00.000Z'})
 for(const item of [today,yesterday])await owner.post('/api/transactions').send(item).expect(201)
 let result=await chat(owner,id,'Change today chai expense from 40 to 35').expect(200)
 result=await chat(owner,id,'Change it to 30.',result.body.conversation).expect(200)
 result=await chat(owner,id,'What about yesterday?',result.body.conversation).expect(200)
 expect(result.body.proposal).toMatchObject({intent:'UPDATE_TRANSACTION',candidates:[{before:yesterday,after:{...yesterday,amountPaise:3000}}]})
 expect((await owner.get('/api/transactions')).body).toEqual([today,yesterday])
 }finally{db.close()}
})
