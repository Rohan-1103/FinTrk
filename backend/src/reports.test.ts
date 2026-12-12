import {afterEach,expect,test} from 'vitest'
import request from 'supertest'
import {randomUUID} from 'node:crypto'
import {createFinancialReport,reportCsv,reportRange,reportFilename,csvCell,inrDecimal,type ReportPeriod} from '@fintrk/transactions/reports'
import type {Transaction} from '@fintrk/transactions'
import {openDatabase,type TransactionDatabase} from './database.ts'
import {readConfig} from './config.ts'
import {createApp} from './app.ts'
const now=new Date('2026-12-10T12:00:00Z'),period:ReportPeriod={type:'monthly',month:'2026-11'}
const record=(patch:Partial<Transaction>={}):Transaction=>({id:randomUUID(),description:'Tea',type:'expense',amountPaise:4001,category:'Food & Drink',paymentMethod:'UPI',dateTime:'2026-11-15T10:00:00Z',source:'manual',...patch})
const databases:TransactionDatabase[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))

test('monthly, yearly, leap year and custom ranges use inclusive India dates and meaningful filenames',()=>{
 expect(reportRange({type:'monthly',month:'2024-02'})).toEqual({start:'2024-02-01',end:'2024-02-29'})
 expect(reportRange({type:'yearly',year:2026})).toEqual({start:'2026-01-01',end:'2026-12-31'})
 expect(reportFilename(period)).toBe('FinTrk_Transactions_2026-11.csv')
 expect(reportFilename({type:'yearly',year:2026})).toBe('FinTrk_Transactions_2026.csv')
 expect(reportFilename({type:'custom',start:'2026-11-02',end:'2026-11-04'})).toBe('FinTrk_Transactions_2026-11-02_to_2026-11-04.csv')
 const input=[record({dateTime:'2026-10-31T18:29:59Z'}),record({dateTime:'2026-10-31T18:30:00Z'}),record({dateTime:'2026-11-30T18:29:59Z'}),record({dateTime:'2026-11-30T18:30:00Z'})]
 expect(createFinancialReport(input,period,now).records.map(item=>item.id)).toEqual([input[1].id,input[2].id])
 expect(createFinancialReport(input,{type:'custom',start:'2026-11-01',end:'2026-11-01'},now).records).toEqual([input[1]])
})

test('invalid or reversed dates and extra owner parameters cannot select a report',()=>{
 for(const value of [{type:'monthly',month:'2026-13'},{type:'monthly',month:'0000-01'},{type:'yearly',year:0},{type:'custom',start:'2026-02-29',end:'2026-03-01'},{type:'custom',start:'2026-12-10',end:'2026-11-10'},{type:'monthly',month:'2026-11',owner:'other'}])expect(()=>reportRange(value as ReportPeriod)).toThrow()
})

test('summaries and category counts distinguish gross expenses, refunds and net savings; deleted and outside records are excluded',()=>{
 const original=record({amountPaise:10001}),refund=record({amountPaise:2001,refundOf:original.id}),income=record({type:'income',category:'Salary',amountPaise:50000})
 const report=createFinancialReport([original,refund,income,record({deletedAt:now.toISOString()}),record({dateTime:'2026-12-01T00:00Z'})],period,now)
 expect(report.totals).toEqual({incomePaise:50000,grossExpenditurePaise:10001,refundsPaise:2001,netExpenditurePaise:8000,netSavingsPaise:42000,transactionCount:3,incomeCount:1,expenseCount:1,refundCount:1})
 expect(report.categories.find(item=>item.category==='Food & Drink')?.totals).toMatchObject({grossExpenditurePaise:10001,refundsPaise:2001,netExpenditurePaise:8000,transactionCount:2})
 expect(report.categories.find(item=>item.category==='Salary')?.totals).toMatchObject({incomePaise:50000,transactionCount:1})
 const onlyRefund=createFinancialReport([refund],period,now);expect(onlyRefund.totals).toMatchObject({incomePaise:0,grossExpenditurePaise:0,refundsPaise:2001,netExpenditurePaise:-2001,netSavingsPaise:2001})
})

test('CSV uses UTF-8 BOM, CRLF, escaped quotes/commas/newlines and real India times while preserving multilingual text',()=>{
 const input=record({description:'चाय, "special"',merchant:'দোকান',notes:'First line\nSecond line',dateTime:'2026-11-15T18:29:59Z'})
 const csv=reportCsv(createFinancialReport([input],period,now))
 expect(csv.charCodeAt(0)).toBe(0xfeff);expect(Buffer.from(csv,'utf8').subarray(0,3)).toEqual(Buffer.from([0xef,0xbb,0xbf]))
 expect(csv).toContain('"चाय, ""special"""');expect(csv).toContain('"দোকান"');expect(csv).toContain('"2026-11-15","23:59:59"');expect(csv).toContain('"40.01"');expect(csv.endsWith('\r\n')).toBe(true)
 expect(csvCell('a,b"c\nd')).toBe('"a,b""c\nd"')
})

test('CSV formula protection covers every dangerous prefix, invisible whitespace and control characters',()=>{
 for(const value of ['=SUM(1,2)','+cmd','-1+1','@SUM(A1)','  =cmd','\t=cmd','\r=cmd','\n=cmd','\ufeff=cmd','\u0000=cmd','\u200b=cmd']){
  const text=value
  expect(csvCell(text).startsWith('"\'')).toBe(true)
 }
 expect(csvCell('normal text')).toBe('"normal text"')
 const report=createFinancialReport([record({description:'=cmd',merchant:'+cmd',notes:'@cmd'})],period,now)
 expect(reportCsv(report)).toContain('"\'=cmd"');expect(reportCsv(report)).toContain('"\'+cmd"');expect(reportCsv(report)).toContain('"\'@cmd"')
})

test('monetary formatting is exact in integer paise, including large and fractional amounts',()=>{
 expect(inrDecimal(1)).toBe('0.01');expect(inrDecimal(101)).toBe('1.01');expect(inrDecimal(-101)).toBe('-1.01');expect(inrDecimal(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91')
 expect(()=>inrDecimal(1.2)).toThrow();expect(()=>createFinancialReport([record({amountPaise:Number.MAX_SAFE_INTEGER}),record()],period,now)).toThrow()
})

test('empty CSV has only column headings, refunds stay labelled and unspecified times are never fabricated',()=>{
 const empty=createFinancialReport([],period,now);expect(empty.totals.transactionCount).toBe(0);expect(empty.categories).toEqual([]);expect(empty.totals.refundsPaise).toBe(0)
 expect(reportCsv(empty).split('\r\n').filter(Boolean)).toHaveLength(1)
 const original=record({timePrecision:'morning'}),refund=record({refundOf:original.id})
 const csv=reportCsv(createFinancialReport([original,refund],period,now))
 expect(csv).toContain('"2026-11-15","","Tea"');expect(csv).toContain('"morning"');expect(csv).toContain('"Refund","40.01"');expect(csv).toContain(original.id)
})

test('report API retrieves all owner records beyond pagination, excludes deleted records and denies cross-site requests',async()=>{
 const db=openDatabase(':memory:');databases.push(db);const app=createApp(readConfig({}),undefined,undefined,()=>now,db),owner=request.agent(app),other=request.agent(app)
 const records=Array.from({length:60},(_,index)=>record({description:`Expense ${index}`}))
 await owner.post('/api/transactions/batch').set('Idempotency-Key',randomUUID()).send({transactions:records}).expect(200)
 const response=await owner.post('/api/reports/preview').send(period).expect(200)
 expect(response.headers['cache-control']).toBe('no-store');expect(response.headers['content-disposition']).toBeUndefined();expect(response.body.records).toHaveLength(60);expect(response.body.totals.transactionCount).toBe(60)
 expect((await other.post('/api/reports/preview').send(period).expect(200)).body.records).toEqual([])
 await owner.delete(`/api/transactions/${records[0].id}`).expect(200);expect((await owner.post('/api/reports/preview').send(period)).body.records).toHaveLength(59)
 await owner.post('/api/reports/preview').set('Origin','https://attacker.test').send(period).expect(403)
 await owner.post('/api/reports/preview').send({...period,guest:'other'}).expect(400)
 await owner.post('/api/reports/preview').send({type:'custom',start:'2026-12-10',end:'2026-01-01'}).expect(400)
})
