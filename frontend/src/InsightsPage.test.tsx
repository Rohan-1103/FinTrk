import {act,fireEvent,render,screen,within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test,vi} from 'vitest'
import {ApplicationRoutes} from './App'
import {saveTransaction,refreshTransactions} from './transactionStorage'
import {saveGoal} from './goalStorage'
import {transactionApi,guestDataApi} from './test/transactionApi'
import type {Transaction} from './transactionModel'
const record=(amountPaise:number,date='2026-12-01',patch:Partial<Transaction>={}):Transaction=>({id:crypto.randomUUID(),type:'expense',description:'Groceries',amountPaise,category:'Groceries',paymentMethod:'UPI',dateTime:`${date}T12:00:00.000Z`,source:'manual',...patch})
const show=(path='/insights')=>render(<MemoryRouter initialEntries={[path]}><ApplicationRoutes/></MemoryRouter>)
async function custom(user:ReturnType<typeof userEvent.setup>,start='2026-12-01',end='2026-12-03'){
 await user.click(screen.getByRole('button',{name:'Custom range'}))
 fireEvent.change(screen.getByLabelText('Insights start date'),{target:{value:start}})
 fireEvent.change(screen.getByLabelText('Insights end date'),{target:{value:end}})
}

test('Home links to Insights while the approved bottom navigation remains unchanged',async()=>{
 const user=userEvent.setup();show('/')
 await user.click(screen.getByRole('link',{name:'Explore insights'}))
 expect(screen.getByRole('heading',{level:1,name:'Insights'})).toBeInTheDocument()
 const nav=screen.getByRole('navigation',{name:'Main navigation'})
 expect(Array.from(nav.querySelectorAll('a,button')).map(item=>item.getAttribute('aria-label')??item.textContent)).toEqual(['Home','Transactions','Microphone: open assistant','Goals','Profile'])
 expect(screen.getByRole('region',{name:'Insight KPIs'})).toBeInTheDocument()
 expect(screen.getByRole('status')).toHaveTextContent('No transactions in the selected period')
})

test('global custom filters, comparisons and category drill-downs use active records and refund signs',async()=>{
 const original=record(10000),refund=record(4000,'2026-12-02',{description:'Partial refund',refundOf:original.id,paymentMethod:'Cash'})
 await saveTransaction(original);await saveTransaction(refund)
 await saveTransaction(record(100000,'2026-12-01',{type:'income',description:'Salary',category:'Salary'}))
 await saveTransaction(record(20000,'2026-11-30',{description:'Old transport',category:'Transport'}))
 const user=userEvent.setup();show();await custom(user)
 const kpis=screen.getByRole('region',{name:'Insight KPIs'})
 expect(within(kpis).getByRole('article',{name:'Net expenses'})).toHaveTextContent('₹60.00')
 expect(within(kpis).getByRole('article',{name:'Average daily expenditure'})).toHaveTextContent('₹20.00')
 expect(within(kpis).getByRole('article',{name:'Transaction count'})).toHaveTextContent('3')
 await user.click(screen.getByRole('checkbox',{name:'Compare with previous period'}))
 expect(screen.getByLabelText('Selected insight range')).toHaveTextContent('Previous: 2026-11-28 to 2026-11-30')
 expect(within(kpis).getByRole('article',{name:'Net expenses'})).toHaveTextContent('-70%')
 const category=screen.getByRole('region',{name:'Category-wise expenditure'})
 await user.click(within(category).getByRole('button',{name:'Groceries: selected transactions'}))
 const dialog=screen.getByRole('dialog',{name:'Contributing transactions'})
 expect(dialog).toHaveTextContent('2 matching transactions');expect(dialog).toHaveTextContent('Refund: Partial refund');expect(dialog).toHaveTextContent('−₹40.00');expect(dialog).not.toHaveTextContent('Salary')
 await user.click(within(dialog).getByRole('button',{name:'Close transaction details'}))
 await user.click(within(category).getByRole('button',{name:'Transport: previous transactions'}))
 expect(screen.getByRole('dialog')).toHaveTextContent('Old transport');expect(screen.getByRole('dialog')).toHaveTextContent('Previous period')
})

test('budget utilization, merchant counting and exact accessible chart data use selected-only transactions',async()=>{
 await saveTransaction(record(10000,'2026-12-02',{merchant:'Local market'}))
 await saveTransaction(record(90000,'2026-12-20',{merchant:'Outside range'}))
 await saveGoal({id:crypto.randomUUID(),name:'Groceries budget',type:'spending',period:'monthly',startDate:'2026-12-01',endDate:'2026-12-31',category:'Groceries',targetPaise:100000})
 const user=userEvent.setup();show();await custom(user)
 const budgets=screen.getByRole('region',{name:'Budget utilization comparison'})
 expect(budgets).toHaveTextContent('₹100.00 / ₹1,000.00')
 await user.click(within(budgets).getByText('View budget utilization comparison data'))
 expect(within(budgets).getByRole('table')).toHaveTextContent('10%')
 await user.click(within(budgets).getByRole('button',{name:'Selected period: Groceries budget; view transactions'}))
 expect(screen.getByRole('dialog')).toHaveTextContent('1 matching transactions');expect(screen.getByRole('dialog')).not.toHaveTextContent('Outside range')
})

test('invalid ranges, zero denominators and unavailable storage show explanations rather than invented answers',async()=>{
 const user=userEvent.setup();show();await custom(user)
 const rate=screen.getByRole('article',{name:'Savings rate'});expect(rate).toHaveTextContent('No income; savings rate is undefined.')
 await user.click(screen.getByRole('checkbox',{name:'Compare with previous period'}))
 expect(screen.getByRole('article',{name:'Net expenses'})).toHaveTextContent('percentage unavailable from a zero baseline')
 fireEvent.change(screen.getByLabelText('Insights start date'),{target:{value:'2026-12-10'}})
 expect(screen.getByRole('alert')).toHaveTextContent('Start date must be on or before end date')
 expect(screen.queryByRole('region',{name:'Insight KPIs'})).not.toBeInTheDocument()
 fireEvent.change(screen.getByLabelText('Insights start date'),{target:{value:'2026-12-01'}})
 await act(async()=>{transactionApi.failReads=true;await refreshTransactions().catch(()=>undefined)})
 expect(screen.getByRole('alert')).toHaveTextContent('Unable to load insight transactions')
 expect(screen.queryByRole('region',{name:'Insight KPIs'})).not.toBeInTheDocument()
 transactionApi.failReads=false;guestDataApi.failGoalReads=false;vi.restoreAllMocks()
})
