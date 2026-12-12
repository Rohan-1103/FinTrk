import {afterEach, expect, test} from 'vitest'
import request from 'supertest'
import Database from 'better-sqlite3'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {transactionSchema,type Transaction} from '@fintrk/transactions'
import {historyPage,selectTransactions,summarizeTransactions,recoveryMilliseconds} from '@fintrk/transactions/transactionManagement'
import {calculateFinancials} from '@fintrk/transactions/financialCalculations'
import {calculateGoalProgress} from '@fintrk/transactions/goalCalculations'
import {openDatabase, type TransactionDatabase} from './database.ts'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'

const now=new Date('2026-12-04T10:00Z'),range={start:'2026-12-01',end:'2026-12-31'}
const item=(overrides:Partial<Transaction>={}):Transaction=>({id:randomUUID(),type:'expense',amountPaise:10000,description:'Groceries',category:'Groceries',paymentMethod:'UPI',dateTime:'2026-12-03T18:30:00.000Z',source:'manual',...overrides})
const databases:TransactionDatabase[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))
function database(clock=()=>now.getTime()){const db=openDatabase(':memory:',clock);databases.push(db);db.createGuest('one');db.createGuest('two');return db}

test('combined filters use all tags, type, method, category, text and India date boundaries',()=>{
 const first=transactionSchema.parse(item({merchant:'Local store',notes:'Weekly',tags:['Home','home',' WEEKLY ']}))
 expect(first.tags).toEqual(['home','weekly'])
 const records=[first,item({paymentMethod:'Cash'}),item({type:'income'}),item({tags:['home']}),item({category:'Transport'}),item({deletedAt:now.toISOString()})]
 const filters={type:'expense',category:'Groceries',paymentMethod:'UPI',tags:['HOME','weekly'],search:'local',start:'2026-12-04',end:'2026-12-04'}
 expect(selectTransactions(records,filters)).toEqual([first])
 expect(()=>selectTransactions([first],{...filters,end:'2026-12-03'})).toThrow()
 expect(()=>selectTransactions(records,{start:'2026-02-30'})).toThrow()
})

test('sorting is stable, supports every direction and pagination never changes filtered totals',()=>{
 const records=Array.from({length:61},(_,index)=>item({description:String(index),amountPaise:index+1,category:index%2?'Transport':'Groceries'}))
 expect(historyPage(records,{sort:'amount',direction:'asc'},2).items.map(item=>item.amountPaise)).toEqual(Array.from({length:25},(_,i)=>i+26))
 expect(historyPage(records,{},3)).toMatchObject({total:61,pages:3,items:expect.any(Array)})
 expect(historyPage(records,{},3).items).toHaveLength(11)
 expect(historyPage(records,{},4).items).toEqual([])
 expect(selectTransactions(records,{sort:'amount'})[0].amountPaise).toBe(61)
 expect(selectTransactions(records,{sort:'category',direction:'asc'})[0].category).toBe('Groceries')
 expect(selectTransactions(records,{sort:'category',direction:'desc'})[0].category).toBe('Transport')
 expect(summarizeTransactions(records).expenditurePaise).toBe(1891)
 expect(()=>historyPage(records,{},0)).toThrow()
})

test('full and partial refunds reduce expenditure, category totals, limits and savings without income',()=>{
 const original=item(),refund=item({amountPaise:4000,refundOf:original.id}),income=item({type:'income',amountPaise:50000}),deleted=item({deletedAt:now.toISOString()})
 const records=[original,refund,income,deleted]
 expect(summarizeTransactions(records)).toEqual({incomePaise:50000,expenditurePaise:6000,netPaise:44000})
 const calculated=calculateFinancials(records,range,now)
 expect(calculated).toMatchObject({totalIncomePaise:50000,totalExpensesPaise:6000,netSavingsPaise:44000,todayExpensesPaise:6000,categoryExpenses:[{category:'Groceries',amountPaise:6000}]})
 expect(calculateGoalProgress({id:randomUUID(),name:'Groceries',type:'spending',targetPaise:10000,category:'Groceries',period:'monthly',startDate:range.start,endDate:range.end},[],records,now).currentPaise).toBe(6000)
 expect(calculateFinancials([original,{...refund,amountPaise:10000}],range,now).totalExpensesPaise).toBe(0)
 const later={...refund,dateTime:'2027-01-01T10:00Z'}
 expect(calculateFinancials([original,later],{start:'2027-01-01',end:'2027-01-31'},now).totalExpensesPaise).toBe(-4000)
})

test('refund caps, edits, ownership, dates and batch rollback are deterministic and atomic',()=>{
 const db=database(),original=item(),refund=item({refundOf:original.id,amountPaise:6000})
 db.insertBatch('one',[original,refund],'start')
 expect(()=>db.insertBatch('one',[item({refundOf:original.id,amountPaise:4001})],'over')).toThrow('Cumulative')
 expect(()=>db.update('one',original.id,{amountPaise:5000})).toThrow('Cumulative')
 expect(()=>db.update('one',original.id,{type:'income'})).toThrow('active original')
 expect(()=>db.update('one',original.id,{category:'Transport'})).toThrow('category')
 expect(()=>db.insertBatch('two',[item({refundOf:original.id})],'foreign')).toThrow('this user')
 expect(()=>db.update('one',refund.id,{refundOf:randomUUID()})).toThrow('reassigned')
 expect(()=>db.update('one',refund.id,{dateTime:'2026-12-01T10:00:00Z'})).toThrow('precede')
 expect(()=>db.insertBatch('one',[item(),item({refundOf:original.id})],'rollback')).toThrow()
 expect(db.list('one')).toHaveLength(2)
 db.insertBatch('one',[item({refundOf:original.id,amountPaise:4000})],'remainder')
 expect(db.list('one')).toHaveLength(3)
})

test('deleting linked records requires explicit resolution; restoration rechecks limits and original state',()=>{
 const db=database(),original=item(),refund=item({refundOf:original.id,amountPaise:5000})
 db.insertBatch('one',[original,refund],'start')
 expect(()=>db.remove('one',original.id)).toThrow('linked refunds')
 expect(db.remove('one',original.id,undefined,true)).toEqual([])
 expect(db.listDeleted('one')).toHaveLength(2)
 expect(()=>db.restore('one',refund.id)).toThrow('active original')
 expect(db.restore('one',original.id)).toEqual([original])
 db.insertBatch('one',[item({refundOf:original.id,amountPaise:6000})],'replacement')
 expect(()=>db.restore('one',refund.id)).toThrow('Cumulative')
 expect(()=>db.restore('two',original.id)).toThrow('not found')
 expect(()=>db.update('one',original.id,{deletedAt:null})).toThrow('recovery state')
})

test('refund chronology uses India reporting dates rather than an uncertain sorting-anchor clock',()=>{
 const db=database(),original=item({timePrecision:'evening',dateTime:'2026-12-04T12:30:00.000Z'}),refund=item({refundOf:original.id,dateTime:'2026-12-04T09:00:00.000Z'})
 expect(db.insertBatch('one',[original,refund],'same-reporting-date')).toEqual([original,refund])
})

test('refund-only goal periods reject unsafe remaining totals rather than rounding',()=>{
 const original=item({dateTime:'2026-11-01T00:00:00.000Z',amountPaise:Number.MAX_SAFE_INTEGER}),refund=item({refundOf:original.id,amountPaise:Number.MAX_SAFE_INTEGER})
 expect(()=>calculateGoalProgress({id:randomUUID(),name:'Limit',type:'spending',targetPaise:10000,category:null,period:'monthly',startDate:range.start,endDate:range.end},[],[original,refund],now)).toThrow('supported amount range')
})

test('recovery expires exactly 30 days after deletion and insertion retries cannot resurrect records',()=>{
 let clock=now.getTime();const db=database(()=>clock),original=item()
 db.insertBatch('one',[original],'start');db.remove('one',original.id)
 expect(db.insertBatch('one',[original],'start')).toEqual([])
 expect(()=>db.insertBatch('one',[original],'new-key')).toThrow('different details')
 clock+=recoveryMilliseconds-1;expect(db.listDeleted('one')).toHaveLength(1)
 clock++;expect(db.listDeleted('one')).toEqual([])
 expect(()=>db.restore('one',original.id)).toThrow('expired')
})

test('SQLite non-destructive migration preserves pre-precision records and IDs across reopen',()=>{
 const directory=mkdtempSync(join(tmpdir(),'fintrk-spec24-')),file=join(directory,'legacy.sqlite'),original=item()
 try{
 const legacy=new Database(file)
 legacy.exec("CREATE TABLE guest_sessions(id TEXT PRIMARY KEY) STRICT; CREATE TABLE transactions(sequence INTEGER PRIMARY KEY AUTOINCREMENT,guest_id TEXT NOT NULL,id TEXT NOT NULL,type TEXT NOT NULL,amountPaise INTEGER NOT NULL,description TEXT NOT NULL,category TEXT NOT NULL,paymentMethod TEXT NOT NULL,dateTime TEXT NOT NULL,source TEXT NOT NULL,UNIQUE(guest_id,id)) STRICT;")
 legacy.prepare('INSERT INTO guest_sessions VALUES (?)').run('one')
 legacy.prepare('INSERT INTO transactions(guest_id,id,type,amountPaise,description,category,paymentMethod,dateTime,source) VALUES (?,?,?,?,?,?,?,?,?)').run('one',...Object.values(original))
 legacy.close()
 const migrated=openDatabase(file);expect(migrated.list('one')).toEqual([original]);migrated.update('one',original.id,{merchant:'Store',tags:['home']});migrated.close()
 const reopened=openDatabase(file);expect(reopened.list('one')[0]).toMatchObject({...original,merchant:'Store',tags:['home']});reopened.close()
 }finally{rmSync(directory,{recursive:true,force:true})}
})

test('HTTP recovery and refund mutations isolate users and require restoration confirmation',async()=>{
 const db=database(),app=createApp(readConfig({}),undefined,undefined,()=>now,db),first=request.agent(app),other=request.agent(app),original=item()
 await first.post('/api/transactions').send(original).expect(201)
 const refund=item({refundOf:original.id,amountPaise:5000})
 await other.post('/api/transactions').send(refund).expect(409)
 await first.post('/api/transactions').send(refund).expect(201)
 await first.delete(`/api/transactions/${original.id}`).expect(409)
 await first.delete(`/api/transactions/${original.id}`).send({resolveRefunds:true}).expect(200)
 expect((await first.get('/api/transactions/deleted')).body).toHaveLength(2)
 expect((await other.get('/api/transactions/deleted')).body).toEqual([])
 await first.post(`/api/transactions/${original.id}/restore`).send({}).expect(400)
 await other.post(`/api/transactions/${original.id}/restore`).send({confirmation:'RESTORE_TRANSACTION'}).expect(404)
 await first.post(`/api/transactions/${original.id}/restore`).send({confirmation:'RESTORE_TRANSACTION'}).expect(200)
 await first.post(`/api/transactions/${refund.id}/restore`).send({confirmation:'RESTORE_TRANSACTION'}).expect(200)
 expect((await first.get('/api/transactions')).body.map((item:Transaction)=>item.id)).toEqual([original.id,refund.id])
})
