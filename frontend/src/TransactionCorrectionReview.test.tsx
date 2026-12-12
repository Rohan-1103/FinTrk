import GoalsPage from './GoalsPage'
import { saveGoal } from './goalStorage'
import { act,fireEvent,render,screen,within,waitFor } from '@testing-library/react'
import { expect,test,vi } from 'vitest'
import type { CorrectionProposal,Transaction } from '@fintrk/transactions'
import TransactionCorrectionReview from './TransactionCorrectionReview'
import FinancialDashboard from './FinancialDashboard'
import { MemoryRouter } from 'react-router-dom'
import { transactionApi,transactionRequest,withTransactionApi } from './test/transactionApi'
import { refreshTransactions,loadTransactions } from './transactionStorage'
import { calculateGoalAnalytics } from './goalAnalytics'
import { reportingDate } from './financialCalculations'
const before:Transaction={id:'12345678-1234-4234-8234-123456789abc',type:'expense',amountPaise:4000,description:'Morning chai',category:'Food & Drink',paymentMethod:'Cash',dateTime:new Date().toISOString(),source:'voice'}
const proposal=(patch:Partial<CorrectionProposal>={}):CorrectionProposal => ({intent:'UPDATE_TRANSACTION',language:'English',candidates:[{before,after:{...before,amountPaise:3500}}],...patch})
async function seed(records:Transaction[]=[before]){transactionApi.records=records;await refreshTransactions();transactionRequest.mockClear()}
const writes=() => transactionRequest.mock.calls.filter(([,options])=>['PATCH','DELETE'].includes(options?.method??''))
function review(value=proposal()){const done=vi.fn(),cancel=vi.fn(),busy=vi.fn();const view=render(<TransactionCorrectionReview proposal={value} onDone={done} onCancel={cancel} onBusy={busy}/>);return {done,cancel,busy,...view}}
test('shows previous and proposed values, highlights changes and saves only after confirmation',async()=>{
 await seed();const {done}=review()
 const amount=screen.getByRole('rowheader',{name:'Amount Changed'}).closest('tr')!
 expect(within(amount).getByText('₹40.00')).toBeInTheDocument();expect(within(amount).getByText('₹35.00')).toBeInTheDocument()
 expect(amount).toHaveClass('bg-secondary');expect(writes()).toHaveLength(0)
 fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(done).toHaveBeenCalledOnce())
 expect(loadTransactions()[0]).toEqual({...before,amountPaise:3500})
 expect(writes()).toHaveLength(1)
 expect(JSON.parse(String(writes()[0][1]?.body))).toMatchObject({expected:before,confirmation:'UPDATE_TRANSACTION',patch:{amountPaise:3500}})
 expect(screen.getByRole('button',{name:'Change confirmed'})).toBeDisabled()
})
test('requires a deliberate choice for ambiguous matches and confirms only the selected record',async()=>{
 const second={...before,id:crypto.randomUUID(),description:'Evening chai'}
 await seed([before,second]);review(proposal({candidates:[{before,after:{...before,amountPaise:3500}},{before:second,after:{...second,amountPaise:3500}}]}))
 expect(screen.queryByRole('button',{name:'Confirm changes'})).not.toBeInTheDocument()
 expect(screen.getAllByRole('radio').every(radio=>!(radio as HTMLInputElement).checked)).toBe(true)
 fireEvent.click(screen.getAllByRole('radio')[1]);expect(writes()).toHaveLength(0)
 fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'Change confirmed'})).toBeDisabled())
 expect(loadTransactions()).toEqual([before,{...second,amountPaise:3500}])
})
test('no match asks for more details and cancellation never writes',async()=>{
 await seed();const first=review(proposal({candidates:[]}))
 expect(screen.getByRole('status')).toHaveTextContent('No transactions match these details. Add the description')
 expect(screen.queryByRole('button',{name:'Confirm changes'})).not.toBeInTheDocument()
 first.unmount();const {cancel}=review()
 fireEvent.click(screen.getByRole('button',{name:'Cancel correction'}))
 expect(cancel).toHaveBeenCalledOnce();expect(writes()).toHaveLength(0);expect(loadTransactions()).toEqual([before])
})
test('payment method correction keeps the amount, source and remaining values',async()=>{
 await seed();review(proposal({candidates:[{before,after:{...before,paymentMethod:'UPI'}}]}))
 const row=screen.getByRole('rowheader',{name:'Payment method Changed'}).closest('tr')!
 expect(row).toHaveTextContent('Cash');expect(row).toHaveTextContent('UPI')
 fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(loadTransactions()[0].paymentMethod).toBe('UPI'))
 expect(loadTransactions()[0]).toEqual({...before,paymentMethod:'UPI'})
})
test('deletion is explicit, repeated submissions are suppressed, and dashboards/limits recompute',async()=>{
 await seed();const done=vi.fn()
 render(<MemoryRouter><FinancialDashboard/><TransactionCorrectionReview proposal={proposal({intent:'DELETE_TRANSACTION',candidates:[{before,after:null}]})} onDone={done} onCancel={vi.fn()} onBusy={vi.fn()}/></MemoryRouter>)
 expect(within(screen.getByRole('region',{name:'Financial overview'})).getByText('₹40.00')).toBeInTheDocument()
 const button=screen.getByRole('button',{name:'Confirm deletion'})
 expect(loadTransactions()).toEqual([before])
 act(()=>{button.click();button.click()})
 await waitFor(()=>expect(done).toHaveBeenCalledOnce())
 expect(writes()).toHaveLength(1);expect(loadTransactions()).toEqual([])
 expect(screen.getByText(/Transaction deleted/)).toBeInTheDocument()
 expect(within(screen.getByRole('region',{name:'Financial overview'})).getAllByText('₹0.00').length).toBeGreaterThan(0)
 const date=reportingDate(new Date())
 const budget={id:crypto.randomUUID(),name:'Food limit',type:'spending' as const,targetPaise:10000,period:'custom' as const,startDate:date,endDate:date,category:'Food & Drink' as const}
 expect(calculateGoalAnalytics(budget,[],loadTransactions(),new Date()).remainingPaise).toBe(10000)
})
test.each(['modified','deleted'])('a %s record invalidates the proposal and requires a new review',async(kind)=>{
 await seed();review()
 transactionApi.records=kind==='deleted'?[]:[{...before,amountPaise:3000}]
 fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Ask again and review the latest record'))
 expect(screen.getByRole('button',{name:'Confirm changes'})).toBeDisabled()
 expect(transactionApi.records).toEqual(kind==='deleted'?[]:[{...before,amountPaise:3000}])
})
test('lost responses retry with the same request ID without overwriting a later edit',async()=>{
 await seed();let loseResponse=true
 vi.stubGlobal('fetch',withTransactionApi(async()=>new Response('{}')))
 const original=globalThis.fetch
 vi.stubGlobal('fetch',vi.fn(async(...args:Parameters<typeof fetch>)=>{
  const response=await original(...args)
  if(args[1]?.method==='PATCH' && loseResponse){loseResponse=false;throw new TypeError('Lost response after commit')}
  return response
 }))
 review();fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Retry this same confirmation'))
 transactionApi.records=[{...before,amountPaise:3000}]
 fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'Change confirmed'})).toBeDisabled())
 const attempts=writes().map(([,options])=>JSON.parse(String(options?.body)))
 expect(attempts).toHaveLength(2);expect(attempts[0].requestId).toBe(attempts[1].requestId)
 expect(loadTransactions()[0].amountPaise).toBe(3000)
})
test('an unchanged proposal cannot send a mutation',async()=>{
 await seed();review(proposal({candidates:[{before,after:before}]}))
 expect(screen.getByRole('button',{name:'Confirm changes'})).toBeDisabled()
 expect(screen.getByRole('status')).toHaveTextContent('No update is needed')
 expect(writes()).toHaveLength(0)
})

test('confirmed amount corrections immediately refresh mounted spending limits and insights',async()=>{
 await seed()
 const date=reportingDate(new Date())
 await saveGoal({id:crypto.randomUUID(),name:'Food limit',type:'spending',targetPaise:10000,period:'custom',startDate:date,endDate:date,category:'Food & Drink'})
 render(<MemoryRouter><GoalsPage/><TransactionCorrectionReview proposal={proposal()} onDone={vi.fn()} onCancel={vi.fn()} onBusy={vi.fn()}/></MemoryRouter>)
 expect(screen.getByRole('region',{name:'Food limit'})).toHaveTextContent('₹40.00')
 expect(screen.getByRole('region',{name:'Spending-limit analytics'})).toHaveTextContent('40% utilized')
 fireEvent.click(screen.getByRole('button',{name:'Confirm changes'}))
 await waitFor(()=>expect(screen.getByRole('region',{name:'Food limit'})).toHaveTextContent('₹35.00'))
 expect(screen.getByRole('region',{name:'Food limit'})).toHaveTextContent('₹65.00')
 expect(screen.getByRole('region',{name:'Spending-limit analytics'})).toHaveTextContent('35% utilized')
})
