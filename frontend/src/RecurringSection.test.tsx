import {render,screen,within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test} from 'vitest'
import {ApplicationRoutes} from './App'
import {recurringApi,transactionApi} from './test/transactionApi'
import {type RecurringRule,generateRecurring} from '@fintrk/transactions/recurring'
import {reportingDate} from './financialCalculations'
import {saveTransaction} from './transactionStorage'
import RecurringRuleDialog from './RecurringRuleDialog'
const today=()=>reportingDate(new Date())
const rule=(extra:Partial<RecurringRule>={}):RecurringRule=>({id:crypto.randomUUID(),description:'Internet',type:'expense',category:'Bills & Utilities',amountPaise:100000,paymentMethod:'UPI',frequency:'monthly',startDate:today(),nextDate:today(),endDate:null,status:'active',subscription:false,sourceTransactionId:null,...extra})
const show=(path='/goals')=>render(<MemoryRouter initialEntries={[path]}><ApplicationRoutes/></MemoryRouter>)

test.each(['daily','monthly','yearly'] as const)('%s backfill review shows the count and records only explicitly confirmed history',async frequency=>{
 const date=today(),year=Number(date.slice(0,4)),month=Number(date.slice(5,7))
 const startDate=frequency==='daily'?new Date(Date.parse(date+'T00:00Z')-2*86400000).toISOString().slice(0,10):frequency==='monthly'?`${year}-01-01`:`${year-2}-01-01`
 const count=frequency==='monthly'?month:3,user=userEvent.setup()
 render(<RecurringRuleDialog proposal={rule({frequency,startDate,nextDate:startDate})} onClose={()=>undefined}/> )
 await user.click(screen.getByRole('button',{name:'Review recurring rule'}))
 expect(screen.getByRole('radio',{name:'Only from now on'})).toBeChecked()
 expect(screen.getByText('0 transactions will be created.')).toBeInTheDocument()
 await user.click(screen.getByRole('radio',{name:'Add previous transactions too'}))
 expect(screen.getByText(`${count} transactions will be created.`)).toBeInTheDocument()
 expect(transactionApi.records).toEqual([])
 await user.click(screen.getByRole('button',{name:'Confirm recurring rule'}))
 expect(transactionApi.records).toHaveLength(count)
 expect(recurringApi.state.occurrences.every(item=>item.status==='confirmed')).toBe(true)
 expect(transactionApi.records.every(item=>reportingDate(item.dateTime)<=date)).toBe(true)
})

test('recurring rule review and subscription designation require explicit confirmation and remain outside transactions',async()=>{
 const user=userEvent.setup();show()
 await user.click(screen.getByRole('button',{name:'Create recurring rule'}))
 await user.type(screen.getByLabelText('Recurring description'),'Internet')
 await user.type(screen.getByLabelText('Recurring amount (₹)'),'1000')
 await user.click(screen.getByLabelText('I designate this expense as a subscription'))
 await user.click(screen.getByRole('button',{name:'Review recurring rule'}))
 expect(recurringApi.state.rules).toEqual([]);expect(transactionApi.records).toEqual([])
 await user.click(screen.getByRole('button',{name:'Confirm recurring rule'}))
 await within(screen.getByRole('region',{name:'Recurring transactions'})).findByRole('button',{name:'Confirm completed Internet'})
 expect(recurringApi.state.rules).toHaveLength(1);expect(recurringApi.state.rules[0].subscription).toBe(true)
 expect(transactionApi.records).toEqual([])
 expect(screen.getByRole('region',{name:'Subscription summary'})).toHaveTextContent('1 active designated subscriptions')
})
test('editing a generated draft requires a separate completion confirmation and updates actual records exactly once',async()=>{
 const value=rule(),generated=generateRecurring({rules:[value],occurrences:[],hasMore:false},new Date())
 recurringApi.state={rules:generated.changes.map(item=>item.rule),occurrences:generated.occurrences,hasMore:false}
 const user=userEvent.setup();show()
 await user.click(await screen.findByRole('button',{name:'Edit draft Internet'}))
 const dialog=screen.getByRole('dialog',{name:'Edit recurring draft'}),amount=within(dialog).getByLabelText('Amount (₹)')
 await user.clear(amount);await user.type(amount,'900')
 await user.click(within(dialog).getByRole('button',{name:'Save pending draft'}))
 expect(transactionApi.records).toEqual([]);expect(recurringApi.state.occurrences[0].draft.amountPaise).toBe(90000)
 await user.click(await within(screen.getByRole('region',{name:'Recurring transactions'})).findByRole('button',{name:'Confirm completed Internet'}))
 await user.click(screen.getByRole('button',{name:'Back without changes'}))
 expect(transactionApi.records).toEqual([])
 await user.click(screen.getByRole('button',{name:'Confirm completed Internet'}))
 await user.click(screen.getByRole('button',{name:'Confirm completed transaction'}))
 await screen.findByText('No pending recurring drafts.')
 expect(transactionApi.records).toHaveLength(1);expect(transactionApi.records[0].amountPaise).toBe(90000)
})
test('skip, pause/resume and archive require confirmations while preserving rule and occurrence history',async()=>{
 const value=rule();recurringApi.state={rules:[value],occurrences:[],hasMore:false}
 const user=userEvent.setup();show()
 await user.click(await screen.findByRole('button',{name:'Skip Internet'}))
 await user.click(screen.getByRole('button',{name:'Confirm recurring change'}))
 expect(transactionApi.records).toEqual([])
 await user.click(screen.getByRole('button',{name:'Pause Internet'}));await user.click(screen.getByRole('button',{name:'Confirm recurring change'}))
 await within(screen.getByRole('region',{name:'Recurring transactions'})).findByRole('button',{name:'Resume Internet'})
 await user.click(screen.getByRole('button',{name:'Resume Internet'}));await user.click(screen.getByRole('button',{name:'Confirm recurring change'}))
 await screen.findByRole('button',{name:'Pause Internet'})
 await user.click(screen.getByRole('button',{name:'Archive recurring Internet'}));await user.click(screen.getByRole('button',{name:'Confirm recurring change'}))
 await user.click(screen.getByRole('button',{name:'Show archived recurring rules'}))
 expect(recurringApi.state.rules[0].status).toBe('archived');expect(recurringApi.state.occurrences[0].status).toBe('skipped')
})
test('conversion copies a single saved transaction and defaults to a future occurrence without modifying the source',async()=>{
 const source={id:crypto.randomUUID(),description:'Rent',type:'expense' as const,category:'Bills & Utilities' as const,paymentMethod:'Cash' as const,amountPaise:100000,dateTime:new Date().toISOString(),source:'manual' as const}
 await saveTransaction(source)
 const user=userEvent.setup();show('/transactions')
 await user.click(screen.getByRole('button',{name:'Make Rent recurring'}))
 const next=screen.getByLabelText('Next expected occurrence') as HTMLInputElement
 expect(next.value>today()).toBe(true)
 await user.click(screen.getByRole('button',{name:'Review recurring rule'}));await user.click(screen.getByRole('button',{name:'Confirm recurring rule'}))
 expect(transactionApi.records).toEqual([source]);expect(recurringApi.state.rules[0].sourceTransactionId).toBe(source.id)
})
