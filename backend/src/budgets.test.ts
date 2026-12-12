import {expect,test,afterEach} from 'vitest'
import request from 'supertest'
import {goalSchema,type Goal,type Transaction} from '@fintrk/transactions'
import {calculateBudgetHistory,calculateCurrentBudget,materializeBudget,updateBudgetGoal,renewBudgetGoal,defaultBudgetConfig} from '@fintrk/transactions/budgetCalculations'
import {goalDateRange} from '@fintrk/transactions/goalCalculations'
import {openDatabase,type TransactionDatabase} from './database.ts'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'
import Database from 'better-sqlite3'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const now=new Date('2026-03-15T10:00:00Z')
const budget=(patch:Partial<Goal>={}):Goal=>({id:crypto.randomUUID(),name:'Overall budget',type:'spending',targetPaise:100000,period:'monthly',startDate:'2026-01-01',endDate:'2026-01-31',category:null,budget:{...defaultBudgetConfig,repeat:true,rollover:true},...patch})
const expense=(amountPaise:number,date:string,patch:Partial<Transaction>={}):Transaction=>({id:crypto.randomUUID(),type:'expense',amountPaise,description:'Expense',category:'Groceries',paymentMethod:'UPI',dateTime:`${date}T10:00:00.000Z`,source:'manual',...patch})
const databases:TransactionDatabase[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))

test('positive unused balances roll through distinct adjacent periods, overspending never carries debt',()=>{
 const goal=budget(),records=[expense(60000,'2026-01-10'),expense(150000,'2026-02-10')]
 const history=calculateBudgetHistory(goal,records,now)
 expect(history.map(period=>[period.availablePaise,period.currentPaise,period.rolloverOutPaise])).toEqual([[100000,60000,40000],[140000,150000,0],[100000,0,100000]])
 expect(history[1]).toMatchObject({excessPaise:10000,status:'exceeded-limit'})
 expect(new Set(history.map(period=>period.id)).size).toBe(3)
 const disabled=calculateBudgetHistory(budget({budget:{...defaultBudgetConfig,repeat:true}}),records,now)
 expect(disabled.map(period=>period.availablePaise)).toEqual([100000,100000,100000])
})

test('partial refunds, deleted records and historical amount/date corrections recompute the rollover chain',()=>{
 const goal=budget(),original=expense(60000,'2026-01-10'),february=expense(150000,'2026-02-10'),refund=expense(20000,'2026-01-20',{refundOf:original.id}),deleted=expense(100000,'2026-01-21',{deletedAt:now.toISOString()})
 expect(calculateBudgetHistory(goal,[original,february,refund,deleted],now).map(period=>period.availablePaise)).toEqual([100000,160000,110000])
 expect(calculateCurrentBudget(goal,[{...original,amountPaise:80000},february,refund],now).availablePaise).toBe(100000)
 expect(calculateBudgetHistory(goal,[{...original,dateTime:'2026-02-11T10:00:00.000Z'},february],now)[0].rolloverOutPaise).toBe(100000)
 const laterRefund={...refund,dateTime:'2026-02-12T10:00:00.000Z'}
 expect(calculateBudgetHistory(goal,[original,laterRefund],now)[1]).toMatchObject({currentPaise:-20000,remainingPaise:160000})
})

test('overall and category budgets include only eligible net expenses',()=>{
 const records=[expense(10000,'2026-03-01'),expense(20000,'2026-03-02',{category:'Transport'}),expense(90000,'2026-03-03',{type:'income'})]
 expect(calculateCurrentBudget(budget({budget:{...defaultBudgetConfig,repeat:true}}),records,now).currentPaise).toBe(30000)
 expect(calculateCurrentBudget(budget({category:'Groceries'}),records,now).currentPaise).toBe(10000)
})

test('weekly India periods start Monday and roll exactly at India midnight',()=>{
 expect(goalDateRange('weekly','2026-12-05','')).toEqual({start:'2026-11-30',end:'2026-12-06'})
 const goal=budget({period:'weekly',startDate:'2026-11-30',endDate:'2026-12-06'})
 expect(calculateCurrentBudget(goal,[],new Date('2026-12-06T18:29:59Z')).startDate).toBe('2026-11-30')
 expect(calculateCurrentBudget(goal,[],new Date('2026-12-06T18:30:00Z')).startDate).toBe('2026-12-07')
 expect(calculateCurrentBudget(goal,[],new Date('2026-12-05T10:00Z')).daysRemaining).toBe(2)
 expect(goalSchema.safeParse({...goal,startDate:'2026-12-01',endDate:'2026-12-07'}).success).toBe(false)
})

test('monthly, leap-year, yearly and fixed-duration custom boundaries remain distinct',()=>{
 expect(goalDateRange('monthly','2028-02-15','')).toEqual({start:'2028-02-01',end:'2028-02-29'})
 const yearly=budget({period:'yearly',startDate:'2025-01-01',endDate:'2025-12-31'})
 expect(materializeBudget(yearly,new Date('2026-01-01T00:00Z')).budgetPeriods?.map(period=>period.endDate)).toEqual(['2025-12-31','2026-12-31'])
 const custom=budget({period:'custom',startDate:'2026-01-01',endDate:'2026-01-03'})
 expect(materializeBudget(custom,new Date('2026-01-08T00:00Z')).budgetPeriods?.map(period=>[period.startDate,period.endDate])).toEqual([['2026-01-01','2026-01-03'],['2026-01-04','2026-01-06'],['2026-01-07','2026-01-09']])
})

test('edits preserve closed period settings but update current/future settings',()=>{
 const goal=materializeBudget(budget(),now),before=structuredClone(goal.budgetPeriods!)
 const edited=updateBudgetGoal(goal,{name:'Transport limit',targetPaise:200000,category:'Transport',budget:{...goal.budget!,rollover:false}},now)
 expect(edited.budgetPeriods?.slice(0,2)).toEqual(before.slice(0,2))
 expect(edited.budgetPeriods?.[2]).toMatchObject({name:'Transport limit',targetPaise:200000,category:'Transport',rollover:false})
 expect(()=>updateBudgetGoal(goal,{startDate:'2026-02-01',endDate:'2026-02-28'},now)).toThrow('retained for history')
 expect(()=>materializeBudget(budget({budget:{...defaultBudgetConfig,repeat:true,activeUntil:'2026-03-15'}}),now)).toThrow('complete period')
})

test('states distinguish active, approaching, exceeded, completed and archived/expired',()=>{
 const goal=budget({startDate:'2026-03-01',endDate:'2026-03-31',budget:{...defaultBudgetConfig}})
 expect(calculateCurrentBudget(goal,[],now).status).toBe('active')
 expect(calculateCurrentBudget(goal,[expense(80000,'2026-03-02')],now).status).toBe('approaching-limit')
 expect(calculateCurrentBudget(goal,[expense(100001,'2026-03-02')],now).status).toBe('exceeded-limit')
 expect(calculateCurrentBudget(goal,[],new Date('2026-04-01T00:00Z')).status).toBe('completed')
 expect(calculateCurrentBudget({...goal,budget:{...goal.budget!,archivedOn:'2026-03-10'}},[],now).status).toBe('expired')
})

test('end scheduling and archive stop automatic periods; renewal preserves history and resets rollover across gaps',()=>{
 const ended=budget({budget:{...defaultBudgetConfig,repeat:true,rollover:true,activeUntil:'2026-02-28'}})
 expect(materializeBudget(ended,now).budgetPeriods).toHaveLength(2)
 expect(calculateCurrentBudget(ended,[],now).status).toBe('expired')
 const archived=materializeBudget({...ended,budget:{...ended.budget!,activeUntil:null,archivedOn:'2026-01-15'}},now)
 expect(archived.budgetPeriods).toHaveLength(1)
 const renewed=renewBudgetGoal(archived,now)
 expect(renewed.budgetPeriods?.map(period=>period.startDate)).toEqual(['2026-01-01','2026-03-01'])
 expect(calculateCurrentBudget(renewed,[],now).rolloverInPaise).toBe(0)
 expect(renewed.budget?.archivedOn).toBeNull()
})

test('unsafe rollover totals are rejected rather than rounded',()=>{
 expect(()=>calculateBudgetHistory(budget({targetPaise:Number.MAX_SAFE_INTEGER}),[],now)).toThrow('supported amount range')
})

test('archiving cancels an unstarted renewal so it can be renewed again without losing historical periods',()=>{
 const planned=renewBudgetGoal(budget(),now)
 expect(planned.budgetPeriods).toHaveLength(4)
 const archived=updateBudgetGoal(planned,{budget:{...planned.budget!,archivedOn:'2026-03-15'}},now)
 expect(archived.budgetPeriods).toHaveLength(3)
 expect(renewBudgetGoal(archived,now).budgetPeriods).toHaveLength(4)
 const ended=updateBudgetGoal(planned,{budget:{...planned.budget!,activeUntil:'2026-03-31'}},now)
 expect(ended.budgetPeriods).toHaveLength(3)
 expect(calculateCurrentBudget(ended,[],new Date('2026-04-15T00:00Z'))).toMatchObject({startDate:'2026-03-01',status:'expired'})
})

test('additive SQLite budget migration preserves legacy spending limits and IDs across reopen',()=>{
 const directory=mkdtempSync(join(tmpdir(),'fintrk-budget-')),file=join(directory,'legacy.sqlite')
 const {budget:_config,...legacyGoal}=budget({startDate:'2026-03-01',endDate:'2026-03-31'})
 try{
  const legacy=new Database(file)
  legacy.exec('CREATE TABLE guest_sessions(id TEXT PRIMARY KEY) STRICT; CREATE TABLE goals(sequence INTEGER PRIMARY KEY AUTOINCREMENT,guest_id TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,type TEXT NOT NULL,targetPaise INTEGER NOT NULL,period TEXT NOT NULL,startDate TEXT NOT NULL,endDate TEXT NOT NULL,category TEXT,UNIQUE(guest_id,id)) STRICT;')
  legacy.prepare('INSERT INTO guest_sessions VALUES (?)').run('one')
  legacy.prepare('INSERT INTO goals(guest_id,id,name,type,targetPaise,period,startDate,endDate,category) VALUES (?,?,?,?,?,?,?,?,?)').run('one',legacyGoal.id,legacyGoal.name,legacyGoal.type,legacyGoal.targetPaise,legacyGoal.period,legacyGoal.startDate,legacyGoal.endDate,legacyGoal.category)
  legacy.close()
  const migrated=openDatabase(file,()=>now.getTime());expect(migrated.getGoal('one',legacyGoal.id)).toEqual(legacyGoal)
  migrated.updateGoal('one',legacyGoal.id,{budget:{...defaultBudgetConfig,repeat:true}});migrated.close()
  const reopened=openDatabase(file,()=>now.getTime());expect(reopened.getGoal('one',legacyGoal.id)).toMatchObject({...legacyGoal,budget:{repeat:true}});reopened.close()
 }finally{rmSync(directory,{recursive:true,force:true})}
})

test('SQLite persists periods, preserves old settings, isolates owners and makes renewal retries idempotent',()=>{
 let clock=Date.parse('2026-01-15T00:00Z')
 const db=openDatabase(':memory:',()=>clock);databases.push(db);db.createGuest('one');db.createGuest('two')
 const goal=budget()
 db.createGoal('one',goal);const first=db.goalState('one').goals[0].budgetPeriods![0]
 clock=now.getTime();db.goalState('one');expect(db.getGoal('one',goal.id).budgetPeriods).toHaveLength(3)
 db.updateGoal('one',goal.id,{targetPaise:200000})
 expect(db.getGoal('one',goal.id).budgetPeriods![0]).toEqual(first)
 expect(()=>db.deleteGoal('one',goal.id)).toThrow('Archive')
 const requestId=crypto.randomUUID();const renewed=db.renewBudget('one',goal.id,requestId)
 expect(renewed.goals[0].budgetPeriods).toHaveLength(4)
 expect(db.renewBudget('one',goal.id,requestId)).toEqual(renewed)
 expect(()=>db.renewBudget('one',goal.id,crypto.randomUUID())).toThrow('already planned')
 expect(db.goalState('two').goals).toEqual([])
 expect(()=>db.renewBudget('two',goal.id,crypto.randomUUID())).toThrow('not found')
})

test('budget HTTP controls preserve old records, archive explicitly and require confirmed renewal',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db)
 const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db)),other=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db)),goal=budget()
 await owner.post('/api/goals').send(goal).expect(201)
 const stored=(await owner.get('/api/goals')).body.goals[0]
 expect(stored.id).toBe(goal.id);expect(stored.budgetPeriods).toHaveLength(3)
 await owner.post(`/api/goals/${goal.id}/renew`).send({requestId:crypto.randomUUID()}).expect(400)
 const requestId=crypto.randomUUID()
 await owner.post(`/api/goals/${goal.id}/renew`).send({requestId,confirmation:'RENEW_BUDGET'}).expect(200)
 await owner.post(`/api/goals/${goal.id}/renew`).send({requestId,confirmation:'RENEW_BUDGET'}).expect(200)
 expect((await owner.get('/api/goals')).body.goals[0].budgetPeriods).toHaveLength(4)
 await other.patch(`/api/goals/${goal.id}`).send({targetPaise:1}).expect(404)
 await owner.patch(`/api/goals/${goal.id}`).send({budget:{...goal.budget!,archivedOn:'2026-03-15'}}).expect(200)
 expect((await owner.get('/api/goals')).body.goals[0].budget.archivedOn).toBe('2026-03-15')
})
