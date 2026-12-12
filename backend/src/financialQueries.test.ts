import { expect, test } from 'vitest'
import { calculateQuery, resolveQueryRange, previousQueryRange } from '@fintrk/transactions/financialQueries'
import { financialQuerySchema, type FinancialQuery, type Transaction, type GoalState } from '@fintrk/transactions'
import { parseFinancialQuery } from './financialQueryInterpretation.ts'
import {defaultBudgetConfig} from '@fintrk/transactions/budgetCalculations'
const now = new Date('2026-12-04T10:00:00Z')
const time = (period: FinancialQuery['time']['period']): FinancialQuery['time'] => ({ period, start: null, end: null })
const query = (metric: FinancialQuery['metric'], patch: Partial<FinancialQuery> = {}): FinancialQuery => ({ metric, time: time('this_month'), comparison: null, compare: false, category: null, paymentMethod: null, goalName: null, language: 'English', ...patch })
const record = (type: Transaction['type'], amountPaise: number, patch: Partial<Transaction> = {}): Transaction => ({ id: crypto.randomUUID(), type, amountPaise, description: 'Test record', category: type === 'income' ? 'Salary' : 'Food & Drink', paymentMethod: 'Cash', dateTime: '2026-12-02T00:00:00+05:30', source: 'manual', ...patch })
const records = [record('income', 100000), record('expense', 20000), record('expense', 10000, { category: 'Transport', paymentMethod: 'UPI' }), record('expense', 15000, { dateTime: '2026-11-02T00:00:00+05:30' })]
const empty: GoalState = { goals: [], contributions: [] }

test('remaining-budget queries use the matching historical period and current rollover-aware available limit',()=>{
 const goal={id:crypto.randomUUID(),name:'Groceries budget',type:'spending' as const,targetPaise:100000,period:'monthly' as const,startDate:'2026-11-01',endDate:'2026-11-30',category:null,budget:{...defaultBudgetConfig,repeat:true,rollover:true}}
 const state={goals:[goal],contributions:[]}
 const current=calculateQuery(query('remaining_budget'),records,state,now).current
 expect(current.value).toBe(155000)
 expect(current.progress?.targetPaise).toBe(185000)
 expect(current.transactions).toHaveLength(2)
 const old=calculateQuery(query('remaining_budget',{time:time('last_month')}),records,state,now).current
 expect(old.value).toBe(85000);expect(old.transactions).toHaveLength(1)
 expect(()=>calculateQuery(query('remaining_budget',{time:{period:'custom',start:'2026-10-01',end:'2026-11-30'}}),records,{goals:[{...goal,startDate:'2026-10-01',endDate:'2026-10-31'}],contributions:[]},now)).toThrow('one budget period')
})

test('linked refunds and soft deletion flow through query totals, breakdowns, counts and contributors',()=>{
 const original=record('expense',10000),refund=record('expense',4000,{refundOf:original.id,paymentMethod:'UPI'}),deleted=record('expense',90000,{deletedAt:now.toISOString()}),income=record('income',50000)
 const data=[original,refund,deleted,income]
 expect(calculateQuery(query('expenditure'),data,empty,now).current).toMatchObject({value:6000,transactions:[original,refund]})
 expect(calculateQuery(query('income'),data,empty,now).current.value).toBe(50000)
 expect(calculateQuery(query('net_savings'),data,empty,now).current.value).toBe(44000)
 expect(calculateQuery(query('transaction_count'),data,empty,now).current.value).toBe(3)
 expect(calculateQuery(query('payment_expenditure'),data,empty,now).current.breakdown).toEqual([{label:'Cash',amountPaise:10000},{label:'UPI',amountPaise:-4000}])
 expect(calculateQuery(query('highest_expense'),data,empty,now).current.transactions).toEqual([original])
})
test.each([
  ['income',100000], ['expenditure',30000], ['net_savings',70000], ['savings_rate',70], ['transaction_count',3],
  ['category_expenditure',30000], ['payment_expenditure',30000], ['highest_expense',20000], ['average_daily_expenditure',968],
] as const)('calculates %s from records', (metric, expected) => { expect(calculateQuery(query(metric), records, empty, now).current.value).toBe(expected) })
test('breakdowns, filters and contributing records agree', () => {
  const categories = calculateQuery(query('category_expenditure'), records, empty, now)
  expect(categories.current.breakdown).toEqual([{ label: 'Food & Drink', amountPaise: 20000 }, { label: 'Transport', amountPaise: 10000 }])
  const filtered = calculateQuery(query('expenditure', { category: 'Transport', paymentMethod: 'UPI' }), records, empty, now)
  expect(filtered.current.value).toBe(10000); expect(filtered.current.transactions).toHaveLength(1)
  expect(calculateQuery(query('payment_expenditure'), records, empty, now).current.breakdown).toEqual([{ label: 'Cash', amountPaise: 20000 }, { label: 'UPI', amountPaise: 10000 }])
  expect(calculateQuery(query('highest_expense'), records, empty, now).current.transactions).toEqual([records[1]])
})
test.each([
  ['today','2026-12-04','2026-12-04'], ['yesterday','2026-12-03','2026-12-03'], ['this_week','2026-11-30','2026-12-06'],
  ['last_week','2026-11-23','2026-11-29'], ['this_month','2026-12-01','2026-12-31'], ['last_month','2026-11-01','2026-11-30'],
  ['this_year','2026-01-01','2026-12-31'], ['last_year','2025-01-01','2025-12-31'],
] as const)('resolves %s using India calendar', (period,start,end) => expect(resolveQueryRange(time(period),now)).toEqual({ start,end }))
test('handles midnight, leap years, custom ranges and invalid dates', () => {
  expect(resolveQueryRange(time('today'),new Date('2026-12-03T18:30Z')).start).toBe('2026-12-04')
  expect(resolveQueryRange(time('last_month'),new Date('2024-03-01T12:00Z')).end).toBe('2024-02-29')
  expect(resolveQueryRange({ period: 'custom', start:'2024-02-29',end:'2024-03-01' },now)).toEqual({ start:'2024-02-29',end:'2024-03-01' })
  for (const [start,end] of [['2026-02-30','2026-03-01'],['2026-12-05','2026-12-01'],[null,null],['2000-01-01','2026-12-01']]) expect(() => resolveQueryRange({ period: 'custom',start,end },now)).toThrow(RangeError)
})
test('compares actual periods with zero and negative baselines handled', () => {
  const result = calculateQuery(query('expenditure',{ compare:true }),records,empty,now)
  expect(result.previous).toMatchObject({ range:{start:'2026-11-01',end:'2026-11-30'},difference:15000,changePercent:100 })
  expect(calculateQuery(query('income',{ compare:true }),records,empty,now).previous?.changePercent).toBeNull()
  expect(previousQueryRange(query('expenditure',{time:{period:'custom',start:'2026-12-02',end:'2026-12-04'}}), { start:'2026-12-02',end:'2026-12-04' },now)).toEqual({start:'2026-11-29',end:'2026-12-01'})
  expect(calculateQuery(query('expenditure',{compare:true,comparison:time('last_year')}),records,empty,now).previous?.range).toEqual({start:'2025-01-01',end:'2025-12-31'})
})
test('empty datasets, no income, negative savings, ties and overflow', () => {
  expect(calculateQuery(query('income'),[],empty,now)).toMatchObject({message:'empty',current:{value:0}})
  expect(calculateQuery(query('savings_rate'),[records[1]],empty,now).current.value).toBeNull()
  expect(calculateQuery(query('net_savings'),[records[1]],empty,now).current.value).toBe(-20000)
  expect(calculateQuery(query('highest_expense'),[records[1],record('expense',20000)],empty,now).current.transactions).toHaveLength(2)
  expect(() => calculateQuery(query('income'),[record('income',Number.MAX_SAFE_INTEGER),records[0]],empty,now)).toThrow(RangeError)
})
test('uses existing spending limits and savings contributions without inventing goals', () => {
  const saving = { id:crypto.randomUUID(),name:'Laptop',type:'savings' as const,targetPaise:100000,period:'monthly' as const,startDate:'2026-12-01',endDate:'2026-12-31',category:null }
  const budget = { ...saving,id:crypto.randomUUID(),name:'Food',type:'spending' as const,category:'Food & Drink' as const,targetPaise:15000 }
  const goals = { goals:[saving,budget],contributions:[{ id:crypto.randomUUID(),goalId:saving.id,date:'2026-12-02',amountPaise:25000 }] }
  expect(calculateQuery(query('goal_progress'),records,goals,now).current).toMatchObject({value:25000,progress:{percentage:25},transactions:[],contributions:[{amountPaise:25000}]})
  expect(calculateQuery(query('remaining_budget'),records,goals,now).current).toMatchObject({value:0,progress:{excessPaise:5000},transactions:[{amountPaise:20000}]})
  expect(calculateQuery(query('goal_progress'),records,empty,now).message).toBe('unavailable_goal')
  expect(calculateQuery(query('goal_progress'),records,{...goals,goals:[saving,{...saving,id:crypto.randomUUID(),name:'Car'}]},now).message).toBe('ambiguous_goal')
  expect(calculateQuery(query('goal_progress',{goalName:'Laptop'}),records,goals,now).current.value).toBe(25000)
})
test.each([
  ['What is my total income today?', 'income'], ['total expenditure yesterday', 'expenditure'], ['net savings this week', 'net_savings'], ['savings rate last week','savings_rate'],
  ['transaction count this month','transaction_count'], ['category-wise expenditure last month','category_expenditure'], ['payment method-wise expenditure this year','payment_expenditure'],
  ['highest expense last year','highest_expense'], ['average daily expenditure','average_daily_expenditure'], ['remaining budget','remaining_budget'], ['savings goal progress','goal_progress'],
] as const)('interprets %s as %s', (text,metric) => expect(parseFinancialQuery(text)).toMatchObject({query:{metric}}))
test('fallback separates logging, filters, named goals, comparisons and ambiguity', () => {
  expect(parseFinancialQuery('spent 40 on chai')).toBeNull()
  expect(parseFinancialQuery('How much did I spend on food via UPI this month?')).toMatchObject({query:{metric:'expenditure',category:'Food & Drink',paymentMethod:'UPI'}})
  expect(parseFinancialQuery('Compare expenditure this month vs last month')).toMatchObject({query:{compare:true,comparison:{period:'last_month'}}})
  expect(parseFinancialQuery('Savings goal progress for "Laptop"')).toMatchObject({query:{goalName:'Laptop'}})
  expect(parseFinancialQuery('expenditure from 2026-01-01 to 2026-01-31')).toMatchObject({query:{time:{period:'custom',start:'2026-01-01',end:'2026-01-31'}}})
  for (const text of ['expenditure on lifestyle','expenditure on Food & Drink and Transport','expenditure via cheque','predict expenses tomorrow','income and expenditure today']) expect(parseFinancialQuery(text)).toHaveProperty('clarification')
})
test('schema rejects model-generated figures, unknown categories and SQL', () => {
  for (const extra of [{value:123}, {sql:'SELECT * FROM transactions'}, {category:'Lifestyle'}]) expect(financialQuerySchema.safeParse({...query('income'),...extra}).success).toBe(false)
})

test('supports the last ISO calendar day and refuses an unsafe monetary comparison', () => {
  expect(calculateQuery(query('expenditure', {time:{period:'custom',start:'9999-12-31',end:'9999-12-31'}}),[],empty,now).current.value).toBe(0)
  const max = Number.MAX_SAFE_INTEGER
  expect(() => calculateQuery(query('net_savings',{compare:true}),[record('income',max),record('expense',max,{dateTime:'2026-11-01T12:00:00Z'})],empty,now)).toThrow(RangeError)
  expect(parseFinancialQuery('Savings goal progress for "Transport"')).toMatchObject({query:{goalName:'Transport',category:null}})
  expect(parseFinancialQuery('How much did I spend in restaurants this month?')).toHaveProperty('clarification')
})
