import request from 'supertest'
import {expect,test} from 'vitest'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'
import {openDatabase} from './database.ts'
const now=new Date('2026-12-04T10:00Z')
test('split/share proposals remain unsaved and correct totals survive explicit confirmation',async()=>{
 const db=openDatabase(':memory:')
 try{
 const client=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db))
 const split=await client.post('/api/assistant/interpret').send({text:'Paid 500 for groceries, 300 by UPI and 200 cash.'}).expect(200)
 expect(split.body.proposals.map((item:{amountPaise:number})=>item.amountPaise)).toEqual([30000,20000])
 expect((await client.get('/api/transactions')).body).toEqual([])
 const records=split.body.proposals.map((item:object)=>({...item,id:crypto.randomUUID()}))
 await client.post('/api/transactions/batch').set('Idempotency-Key',records[0].id).send({transactions:records}).expect(200)
 const share=await client.post('/api/assistant/interpret').send({text:'Dinner was 1200, split between four people, my share was 300.'}).expect(200)
 expect(share.body.proposals).toHaveLength(1);expect(share.body.proposals[0].amountPaise).toBe(30000)
 expect((await client.get('/api/transactions')).body).toHaveLength(2)
 }finally{db.close()}
})
test('SQLite preserves day-part uncertainty, clears it only explicitly and retains retry protection',async()=>{
 const db=openDatabase(':memory:')
 try{
 db.createGuest('precision-owner')
 const item={id:crypto.randomUUID(),type:'expense' as const,amountPaise:30000,description:'Dinner',category:'Food & Drink' as const,paymentMethod:'Cash' as const,dateTime:'2026-12-03T12:30:00.000Z',source:'voice' as const,timePrecision:'evening' as const}
 db.insertBatch('precision-owner',[item],'test:precision')
 expect(db.list('precision-owner')).toEqual([item])
 const updated=db.update('precision-owner',item.id,{amountPaise:25000})[0]
 expect(updated.timePrecision).toBe('evening')
 const condition={expected:updated,requestId:crypto.randomUUID()}
 expect(db.update('precision-owner',item.id,{timePrecision:null},condition)[0].timePrecision).toBeUndefined()
 expect(db.update('precision-owner',item.id,{timePrecision:null},condition)[0].timePrecision).toBeUndefined()
 }finally{db.close()}
})
