import request from 'supertest'
import { expect, test, vi } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { openDatabase } from './database.ts'
import type { FinancialQuery, Transaction } from '@fintrk/transactions'
const now = new Date('2026-12-04T10:00Z')
const query: FinancialQuery = { metric:'expenditure',category:null,paymentMethod:null,time:{period:'this_month',start:null,end:null},compare:false,comparison:null,goalName:null,language:'English' }
const expense: Transaction = {id:crypto.randomUUID(),type:'expense',amountPaise:12345,description:'Integration groceries',category:'Groceries',paymentMethod:'UPI',dateTime:'2026-12-04T10:00:00Z',source:'manual'}

test('reported English financial queries select exact metrics without depending on Groq',async()=>{
 const db=openDatabase(':memory:'),interpret=vi.fn().mockRejectedValue(new Error('Provider down'))
 try{
 const owner=request.agent(createApp(readConfig({GROQ_API_KEY:'test-only-key'}),undefined,interpret,()=>now,db))
 await owner.post('/api/transactions').send(expense).expect(201)
 await owner.post('/api/transactions').send({...expense,id:crypto.randomUUID(),type:'income',category:'Salary',amountPaise:500000}).expect(201)
 const goal={id:crypto.randomUUID(),name:'Laptop',type:'savings',targetPaise:100000,period:'monthly',startDate:'2026-12-01',endDate:'2026-12-31',category:null}
 await owner.post('/api/goals').send(goal).expect(201)
 await owner.post(`/api/goals/${goal.id}/contributions`).send({id:crypto.randomUUID(),goalId:goal.id,amountPaise:10000,date:'2026-12-04'}).expect(201)
 for(const [text,metric,value] of [['Net savings this month','net_savings',487655],['Total how many transactions occurred this month?','transaction_count',2],['Category-wise expenditure this month.','category_expenditure',12345],['Highest expense this month','highest_expense',12345],['Savings goal progress for this month','goal_progress',10000]] as const){
  const response=await owner.post('/api/assistant/interpret').send({text,source:'voice'}).expect(200)
  expect(response.body).toMatchObject({status:'financial',mode:'parser',answer:{query:{metric},current:{value}}})
  if(metric==='category_expenditure')expect(response.body.answer.current.breakdown).toEqual([{label:'Groceries',amountPaise:12345}])
  if(metric==='goal_progress')expect(response.body.answer.current.progress).toMatchObject({name:'Laptop',currentPaise:10000,targetPaise:100000,percentage:10})
 }
 expect(interpret).not.toHaveBeenCalled()
 expect((await owner.get('/api/transactions')).body).toHaveLength(2)
 }finally{db.close()}
})
test('retrieves real SQLite records, respects guest isolation, custom ranges and performs no writes',async () => {
  const db = openDatabase(':memory:')
  try {
    const app = createApp(readConfig({}),undefined,undefined,() => now,db)
    const owner = request.agent(app), other = request.agent(app)
    await owner.post('/api/transactions').send(expense).expect(201)
    const answer = await owner.post('/api/assistant/interpret').send({text:'Total expenditure this month'}).expect(200)
    expect(answer.body).toMatchObject({status:'financial',answer:{current:{value:12345,transactions:[expense]}}})
    const empty = await other.post('/api/assistant/interpret').send({text:'Total expenditure this month'}).expect(200)
    expect(empty.body.answer).toMatchObject({message:'empty',current:{value:0,transactions:[]}})
    const custom = await owner.post('/api/assistant/interpret').send({text:'Total expenditure from 2026-11-01 to 2026-11-30'}).expect(200)
    expect(custom.body.answer.current.value).toBe(0)
    expect((await owner.get('/api/transactions').expect(200)).body).toEqual([expense])
    await owner.post('/api/assistant/interpret').set('Sec-Fetch-Site','cross-site').send({text:'Total expenditure'}).expect(403)
    const invalid = await owner.post('/api/assistant/interpret').send({text:'Total expenditure from 2026-12-31 to 2026-12-01'}).expect(200)
    expect(invalid.body.status).toBe('clarification')
  } finally { db.close() }
})
test('LLM gets only the command and cannot provide figures or arbitrary SQL',async () => {
  const db = openDatabase(':memory:')
  const interpret = vi.fn().mockResolvedValue({clarification:null,transactions:[],query:{...query,language:'Hindi'}})
  try {
    const client = request.agent(createApp(readConfig({GROQ_API_KEY:'test-only-key'}),undefined,interpret,() => now,db))
    await client.post('/api/transactions').send(expense).expect(201)
    const result = await client.post('/api/assistant/interpret').send({text:'इस महीने मेरा खर्च कितना है?',source:'voice'}).expect(200)
    expect(result.body).toMatchObject({status:'financial',answer:{query:{language:'Hindi'},current:{value:12345}}})
    expect(interpret.mock.calls[0][0]).toBe('इस महीने मेरा खर्च कितना है?')
    expect(JSON.stringify(interpret.mock.calls)).not.toContain('Integration groceries')
    for (const extra of [{value:999999}, {sql:'SELECT * FROM transactions'}]) {
      interpret.mockResolvedValueOnce({clarification:null,transactions:[],query:{...query,...extra}})
      await client.post('/api/assistant/interpret').send({text:'इस महीने मेरा खर्च कितना है?'}).expect(502)
    }
    interpret.mockResolvedValueOnce({clarification:null,transactions:[{amountPaise:100}],query})
    await client.post('/api/assistant/interpret').send({text:'इस महीने मेरा खर्च कितना है?'}).expect(502)
  } finally { db.close() }
})
test('uses the account-scoped asynchronous repository supplied by authentication',async () => {
  // Exercise the same account owner + repository locals used by the auth guard.
  const express = (await import('express')).default
  const { createAssistantRouter } = await import('./assistantRoutes.ts')
  const db = openDatabase(':memory:')
  const scoped = {...db,hasGuest:vi.fn(async () => true),list:vi.fn(async () => [expense])}
  try {
    const app = express()
    app.use((_,res,next) => {res.locals.account={id:'account'};res.locals.accountOwner='account-owner';res.locals.repository=scoped;next()})
    app.use(createAssistantRouter(readConfig({}),vi.fn(),() => now,db))
    const result = await request(app).post('/interpret').send({text:'Total expenditure'}).expect(200)
    expect(result.body.answer.current.value).toBe(12345)
    expect(scoped.list).toHaveBeenCalledWith('account-owner')
  } finally { db.close() }
})
test('repository failure never yields a fabricated zero answer',async () => {
  const db = openDatabase(':memory:')
  try {
    const broken = {...db,list:vi.fn(async () => {throw new Error('private connection details')})}
    const client = request.agent(createApp(readConfig({}),undefined,undefined,() => now,broken))
    const response = await client.post('/api/assistant/interpret').send({text:'Total expenditure'}).expect(502)
    expect(response.body).not.toHaveProperty('answer')
    expect(JSON.stringify(response.body)).not.toContain('private connection details')
  } finally { db.close() }
})
