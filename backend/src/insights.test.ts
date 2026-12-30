import {expect,test} from 'vitest'
import {readFileSync} from 'node:fs'
import request from 'supertest'
import {calculateInsights,insightsRange,previousInsightsRange,insightChange,insightTransactions,alignInsightSeries} from '@fintrk/transactions/insights'
import {transactionSchema,type Transaction,type Goal} from '@fintrk/transactions'
import {defaultBudgetConfig} from '@fintrk/transactions/budgetCalculations'
import {createApp} from './app.ts'
import {openDatabase} from './database.ts'
import {readConfig} from './config.ts'
const fixture=JSON.parse(readFileSync(new URL('../../shared/fixtures/insights.json',import.meta.url),'utf8'))
const now=new Date(fixture.now),range=fixture.range as {start:string;end:string}
const record=(amountPaise:number,date='2026-12-01',patch:Partial<Transaction>={}):Transaction=>({id:crypto.randomUUID(),type:'expense',amountPaise,description:'Purchase',category:'Groceries',paymentMethod:'UPI',dateTime:`${date}T12:00:00.000Z`,source:'manual',...patch})
const records=transactionSchema.array().parse(fixture.records)
const [,original,food,refund]=records

test('dense date buckets preserve exact weekday, monthly and refund totals without mutating input',()=>{
 const dense=Array.from({length:2000},()=>record(101))
 dense.push(record(51,'2026-12-01',{refundOf:dense[0].id}))
 const before=structuredClone(dense)
 const result=calculateInsights(dense,[],'custom',range,now).current
 expect(result.kpis.expenses).toBe(201949)
 expect(result.week.find(item=>item.label==='Tuesday')?.amountPaise).toBe(201949)
 expect(result.week.filter(item=>item.label!=='Tuesday').every(item=>item.amountPaise===0)).toBe(true)
 expect(result.flow.find(item=>item.label==='2026-12-01')?.expenditurePaise).toBe(201949)
 expect(result.savings).toEqual([{label:'2026-12',amountPaise:-201949}])
 expect(dense).toEqual(before)
})

test('all KPIs and descriptive insights use the exact same selected active transaction set',()=>{
 const report=calculateInsights(records,[],'custom',range,now,true),data=report.current
 expect(data.kpis).toEqual({income:1000000,expenses:35000,savings:965000,rate:96.5,average:11667,count:4})
 expect(data.daily.map(item=>[item.amountPaise,item.cumulativePaise])).toEqual([[10000,10000],[30000,40000],[-5000,35000]])
 expect(data.categories).toEqual([{label:'Food & Drink',amountPaise:30000},{label:'Groceries',amountPaise:5000}])
 expect(data.methods).toEqual([{label:'Cash',amountPaise:25000},{label:'UPI',amountPaise:10000}])
 expect(data.largestCategory).toMatchObject({category:'Food & Drink',amountPaise:30000})
 expect(data.highestDay).toMatchObject({date:'2026-12-02',amountPaise:30000})
 expect(data.highest.map(item=>item.id)).toEqual([food.id,original.id])
 expect(data.savings).toEqual([{label:'2026-12',amountPaise:965000}])
 expect(data.flow[0]).toEqual({label:'2026-12-01',incomePaise:1000000,expenditurePaise:10000})
 expect(data.week.map(item=>item.amountPaise)).toEqual([0,10000,30000,-5000,0,0,0])
 expect(report.previous?.range).toEqual({start:'2026-11-28',end:'2026-11-30'})
 expect(report.changes.expenses).toEqual({absolute:15000,percentage:75})
 expect(report.changes.rate).toEqual({absolute:.5,percentage:null})
 expect(report.categoryComparison.find(item=>item.label==='Transport')).toEqual({label:'Transport',current:0,previous:20000})
})

test.each([
 ['today','2026-12-09','2026-12-09','2026-12-08','2026-12-08'],
 ['week','2026-12-07','2026-12-13','2026-11-30','2026-12-06'],
 ['month','2026-12-01','2026-12-31','2026-11-01','2026-11-30'],
 ['quarter','2026-10-01','2026-12-31','2026-07-01','2026-09-30'],
 ['year','2026-01-01','2026-12-31','2025-01-01','2025-12-31'],
] as const)('%s uses India calendar boundaries and the preceding calendar period',(period,start,end,oldStart,oldEnd)=>{
 const selected=insightsRange(period,now);expect(selected).toEqual({start,end});expect(previousInsightsRange(period,selected)).toEqual({start:oldStart,end:oldEnd})
})

test('quarter rollover, leap dates and exact India midnight do not leak neighboring records',()=>{
 expect(insightsRange('quarter',new Date('2026-03-31T18:29:59Z'))).toEqual({start:'2026-01-01',end:'2026-03-31'})
 expect(insightsRange('quarter',new Date('2026-03-31T18:30:00Z'))).toEqual({start:'2026-04-01',end:'2026-06-30'})
 expect(previousInsightsRange('quarter',{start:'2026-01-01',end:'2026-03-31'})).toEqual({start:'2025-10-01',end:'2025-12-31'})
 expect(insightsRange('month',new Date('2028-02-29T10:00Z')).end).toBe('2028-02-29')
 const before=record(100,'2026-11-30',{dateTime:'2026-11-30T18:29:59Z'}),after=record(200,'2026-11-30',{dateTime:'2026-11-30T18:30:00Z'})
 expect(calculateInsights([before,after],[],'custom',range,now).current.records).toEqual([after])
})

test('empty ranges, zero baselines, negative refund baselines and rate changes are explicit',()=>{
 const empty=calculateInsights([],[],'custom',range,now,true)
 expect(empty.current.kpis).toEqual({income:0,expenses:0,savings:0,rate:null,average:0,count:0})
 expect(empty.changes.expenses).toEqual({absolute:0,percentage:null});expect(empty.changes.rate).toEqual({absolute:null,percentage:null})
 expect(insightChange(500,0)).toEqual({absolute:500,percentage:null})
 expect(insightChange(500,-1000)).toEqual({absolute:1500,percentage:150})
 expect(insightChange(-1000,1000)).toEqual({absolute:-2000,percentage:-200})
 const single=calculateInsights(records,[],'custom',range,now)
 expect(single.previous).toBeNull();expect(Object.values(single.changes).every(value=>value===null)).toBe(true)
 const refunds=calculateInsights([refund],[],'custom',range,now).current
 expect(refunds.kpis.expenses).toBe(-5000);expect(refunds.highest).toEqual([]);expect(refunds.largestCategory).toBeNull();expect(refunds.highestDay).toBeNull()
})

test('the Android parity fixture preserves signed cross-period refunds and contributor scope',()=>{
 const cross=transactionSchema.array().parse(fixture.crossPeriod)
 const report=calculateInsights([...records,...cross],[],'custom',range,now,true)
 expect(report.current.kpis).toMatchObject({income:1000000,expenses:27000,savings:973000,count:5})
 expect(report.current.categories.at(-1)).toEqual({label:'Shopping',amountPaise:-8000})
 expect(report.previous?.kpis.expenses).toBe(29000)
 expect(insightTransactions(report,{kind:'category',value:'Shopping'}).records).toEqual([cross[1]])
 expect(insightTransactions(report,{kind:'category',value:'Shopping',previous:true}).records).toEqual([cross[0]])
})

test('month portions and averages never pull in records outside a custom range',()=>{
 const selected={start:'2026-11-30',end:'2026-12-01'},result=calculateInsights(records,[],'custom',selected,now).current
 expect(result.savings).toEqual([{label:'2026-11',amountPaise:480000},{label:'2026-12',amountPaise:990000}])
 expect(result.kpis.count).toBe(4);expect(result.kpis.average).toBe(15000)
 const quarter=calculateInsights(records,[],'quarter',insightsRange('quarter',now),now).current
 expect(quarter.flow.map(row=>row.label)).toEqual(['2026-10','2026-11','2026-12'])
})

test('comparison alignment preserves every previous day without fabricating zeroes for missing current dates',()=>{
 const aligned=alignInsightSeries([{label:'2026-02-28',amount:100}],[{label:'2026-01-01',amount:20},{label:'2026-01-02',amount:30}])
 expect(aligned).toHaveLength(2);expect(aligned[1]).toMatchObject({current:null,previous:{label:'2026-01-02',amount:30}})
})

test('merchant frequency normalizes explicit names, excludes refunds and counts a split group only once',()=>{
 const group=crypto.randomUUID(),first=record(1000,'2026-12-02',{merchant:' corner   STORE ',splitGroupId:group}),second=record(2000,'2026-12-02',{merchant:'Corner Store',splitGroupId:group})
 const report=calculateInsights([original,first,second,{...refund,merchant:'Corner Store'},record(100)],[],'custom',range,now)
 expect(report.current.merchants).toHaveLength(1);expect(report.current.merchants[0]).toMatchObject({key:'corner store',count:2})
 expect(insightTransactions(report,{kind:'merchant',value:'corner store'}).records.map(item=>item.id)).toEqual([original.id,first.id,second.id])
})

test('budget utilization uses selected-only spending, whole overlapping limits, historical rollover and corrections',()=>{
 const goal:Goal={id:crypto.randomUUID(),name:'Food budget',type:'spending',period:'monthly',startDate:'2026-11-01',endDate:'2026-11-30',targetPaise:100000,category:'Food & Drink',budget:{...defaultBudgetConfig,repeat:true,rollover:true}}
 const old=record(60000,'2026-11-03',{category:'Food & Drink'}),late=record(40000,'2026-12-20',{category:'Food & Drink'})
 const report=calculateInsights([...records,old,late],[goal],'custom',range,now,true),row=report.current.budgets[0]
 expect(row).toMatchObject({availablePaise:140000,spentPaise:30000,periodCount:1,percentage:30000/140000*100})
 expect(insightTransactions(report,{kind:'budget',value:goal.id}).records).toEqual([food])
 const corrected=calculateInsights([...records,{...old,amountPaise:80000},late],[goal],'custom',range,now)
 expect(corrected.current.budgets[0].availablePaise).toBe(120000)
 const multiple=calculateInsights([old,food],[goal],'custom',{start:'2026-11-01',end:'2026-12-31'},now).current.budgets[0]
 expect(multiple).toMatchObject({periodCount:2,availablePaise:240000,spentPaise:90000,percentage:37.5})
})

test('chart drill-downs keep period/type/refund filters and never mutate records',()=>{
 const input=structuredClone(records),report=calculateInsights(input,[],'custom',range,now,true)
 expect(insightTransactions(report,{kind:'category',value:'Groceries'}).records).toEqual([original,refund])
 expect(insightTransactions(report,{kind:'payment',value:'Cash'}).records).toEqual([food,refund])
 expect(insightTransactions(report,{kind:'day',value:'2026-12-02'}).records).toEqual([food])
 expect(insightTransactions(report,{kind:'weekday',value:'Thursday'}).records).toEqual([refund])
 expect(insightTransactions(report,{kind:'category',value:'Transport',previous:true}).records).toHaveLength(1)
 expect(insightTransactions(report,{kind:'month',value:'2026-12'}).records).toHaveLength(4)
 expect(insightTransactions(report,{kind:'income',value:''}).records.every(item=>item.type==='income')).toBe(true)
 expect(insightTransactions(report,{kind:'record',value:food.id}).records).toEqual([food])
 expect(insightTransactions(report,{kind:'expenses',value:'2026-12-02'}).records).toEqual([food])
 expect(insightTransactions(report,{kind:'cumulative',value:'2026-12-02'}).records).toEqual([original,food])
 expect(input).toEqual(records)
})

test('invalid and excessive ranges and unsafe totals fail instead of producing misleading insights',()=>{
 expect(()=>calculateInsights([],[],'custom',{start:'2026-12-10',end:'2026-12-01'},now)).toThrow('before end')
 expect(()=>calculateInsights([],[],'custom',{start:'2026-02-30',end:'2026-03-01'},now)).toThrow('valid')
 expect(()=>calculateInsights([],[],'custom',{start:'2000-01-01',end:'2026-12-01'},now)).toThrow('ten years')
 expect(()=>calculateInsights([record(Number.MAX_SAFE_INTEGER),record(1)],[],'custom',range,now)).toThrow('supported amount')
 expect(()=>insightChange(Number.MAX_SAFE_INTEGER,-1)).toThrow('supported amount')
})

test('the mobile budget response uses overlapping periods and returns only the owner’s contributing records',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime())
 try{
  const app=createApp(readConfig({}),undefined,undefined,()=>now,db)
  const owner=request.agent(app),other=request.agent(app)
  const path='/api/transactions/insight-budgets'
  const query={...range,previousStart:'2026-11-28',previousEnd:'2026-11-30'}
  await owner.post('/api/transactions').send(food).expect(201)
  await owner.post('/api/transactions').send(original).expect(201)
  const id=crypto.randomUUID()
  await owner.post('/api/goals').send({
   id,name:'Food budget',type:'spending',period:'monthly',startDate:'2026-12-01',endDate:'2026-12-31',
   targetPaise:100000,category:'Food & Drink',
  }).expect(201)
  const summary=await owner.get(path).query(query).expect(200)
  expect(summary.body).toEqual({
   current:[{id,label:'Food budget',availablePaise:100000,spentPaise:30000,percentage:30,periodCount:1,transactions:[food.id]}],
   previous:[],records:[food],
  })
  expect((await other.get(path).query(query).expect(200)).body).toEqual({current:[],previous:[],records:[]})
  await owner.get(path).query({start:'2000-01-01',end:'2026-12-03'}).expect(400)
  await owner.get(path).query({...query,previousEnd:'2026-11-01'}).expect(400)
 }finally{db.close()}
})
