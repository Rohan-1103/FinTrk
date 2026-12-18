import {afterEach,expect,test} from 'vitest'
import request from 'supertest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {defaultPersonalization,personalizationSchema,type InterpretationResponse} from '@fintrk/transactions'
import {personalizeResponse} from './personalization.ts'
import {openDatabase} from './database.ts'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'
import {evaluateAlerts,defaultNotificationPreferences} from '@fintrk/transactions/notifications'
const databases:ReturnType<typeof openDatabase>[]=[]
afterEach(()=>{for(const db of databases.splice(0))db.close()})
const preferences=personalizationSchema.parse({...defaultPersonalization,interfaceLanguage:'mr',assistantLanguage:'Hindi',preferredPaymentMethod:'UPI',weekStart:0,aliases:[{phrase:'Office chai',description:'Tea at office',merchant:'Office canteen',category:'Food & Drink',paymentMethod:'Wallet'}]})
const response=(paymentMethod='Unspecified',description='Office chai'):InterpretationResponse=>({status:'proposals',mode:'parser',notice:'Review before saving.',proposals:[{type:'expense',amountPaise:4000,description,category:'Other',paymentMethod:paymentMethod as 'Cash',dateTime:'2026-12-18T12:00:00Z',source:'voice'}]})

test('only explicit whole-description aliases match, normalize Unicode/case, and never alter amounts or source',()=>{
 const original=response(),result=personalizeResponse(original,preferences,'Spent 40 on office chai')
 expect(result.status).toBe('proposals');if(result.status!=='proposals')throw Error('wrong response')
 expect(result.proposals[0]).toMatchObject({description:'Tea at office',merchant:'Office canteen',category:'Food & Drink',paymentMethod:'Wallet',amountPaise:4000,source:'voice'})
 expect((personalizeResponse(response('Unspecified','Ｏｆｆｉｃｅ chai'),preferences) as typeof original).status).toBe('proposals')
 const different=personalizeResponse(response('Unspecified','Not Office chai today'),preferences)
 if(different.status==='proposals')expect(different.proposals[0]).toMatchObject({description:'Not Office chai today',paymentMethod:'UPI'})
 expect(original).toEqual(response())
})
test.each(['Cash','UPI','Debit Card','Credit Card','Bank Transfer','Wallet'])('explicit %s payment wins over alias and account defaults',method=>{
 const result=personalizeResponse(response(method),preferences,`Spent 40 on Office chai via ${method}`)
 if(result.status!=='proposals')throw Error('wrong response')
 expect(result.proposals[0]).toMatchObject({amountPaise:4000,paymentMethod:method})
 const missing=personalizeResponse(response(),preferences,`Spent 40 on Office chai via ${method}`)
 if(missing.status==='proposals')expect(missing.proposals[0].paymentMethod).toBe('Unspecified')
})
test('duplicate aliases, arbitrary amounts, unsupported languages and unsafe settings are rejected',()=>{
 for(const patch of [{aliases:[...preferences.aliases,{...preferences.aliases[0],phrase:'OFFICE CHAI'}]},{aliases:[{phrase:'chai',description:'tea',amountPaise:1}]},{weekStart:3},{interfaceLanguage:'unknown'},{textSize:'tiny'}])expect(personalizationSchema.safeParse(patch).success).toBe(false)
 expect(personalizationSchema.safeParse({aliases:[...preferences.aliases,{...preferences.aliases[0],phrase:' OFFICE   CHAI! '}]}).success).toBe(false)
 expect(personalizationSchema.safeParse({aliases:[{phrase:'!!!',description:'tea'}]}).success).toBe(false)
})
test('SQLite preferences survive restart and partial updates without changing saved budgets or another owner',()=>{
 const directory=mkdtempSync(join(tmpdir(),'fintrk-spec34-')),file=join(directory,'profile.sqlite')
 let db=openDatabase(file)
 try{
  db.createGuest('one');db.createGuest('two');db.updateProfile('one',{personalization:preferences,displayName:'Rohan',voiceLanguage:'Marathi',appearance:'light'})
  db.close();db=openDatabase(file)
  db.updateProfile('one',{displayName:'Updated'})
  expect(db.getProfile('one')).toMatchObject({displayName:'Updated',voiceLanguage:'Marathi',appearance:'light',personalization:preferences})
  expect(db.getProfile('two').personalization).toBeUndefined()
 }finally{db.close();rmSync(directory,{recursive:true,force:true})}
})
test('authorized profile preferences personalize proposals and weekly financial answers without saving transactions',async()=>{
 const now=new Date('2026-12-18T12:00:00Z'),db=openDatabase(':memory:',()=>now.getTime());databases.push(db)
 const app=createApp(readConfig({}),undefined,undefined,()=>now,db),owner=request.agent(app),other=request.agent(app)
 await owner.patch('/api/profile').send({personalization:preferences}).expect(200)
 const result=(await owner.post('/api/assistant/interpret').send({text:'spent 40 on Office chai',source:'voice'}).expect(200)).body
 expect(result.proposals[0]).toMatchObject({description:'Tea at office',amountPaise:4000,paymentMethod:'Wallet'})
 expect((await owner.get('/api/transactions')).body).toEqual([])
 expect((await other.get('/api/profile')).body.personalization).toBeUndefined()
 const answer=(await owner.post('/api/assistant/interpret').send({text:'what are my total expenses this week'}).expect(200)).body
 expect(answer.status).toBe('financial');expect(answer.answer.query.language).toBe('Hindi')
 expect(answer.answer.range).toEqual({start:'2026-12-13',end:'2026-12-19'})
})
test('weekly summaries follow the configured start day without redefining budget schedules',()=>{
 const source={records:[{type:'expense' as const,id:crypto.randomUUID(),amountPaise:5000,description:'Last Sunday',category:'Other' as const,paymentMethod:'Cash' as const,source:'manual' as const,dateTime:'2026-12-06T12:00:00+05:30'}],goals:{goals:[],contributions:[]},recurring:{rules:[],occurrences:[],hasMore:false},preferences:defaultNotificationPreferences}
 expect(evaluateAlerts(source,new Date('2026-12-18T12:00Z'),0).find(item=>item.type==='weekly_summary')?.href).toBe('/insights?start=2026-12-06&end=2026-12-12')
 expect(evaluateAlerts(source,new Date('2026-12-18T12:00Z'),1).find(item=>item.type==='weekly_summary')).toBeUndefined()
})
