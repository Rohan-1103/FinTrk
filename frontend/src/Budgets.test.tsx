import {act,fireEvent,render,screen,within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test} from 'vitest'
import {ApplicationRoutes} from './App'
import {saveGoal,loadGoals} from './goalStorage'
import {saveTransaction} from './transactionStorage'
import {defaultBudgetConfig,budgetRange} from '@fintrk/transactions/budgetCalculations'
import {reportingDate} from './financialCalculations'
import type {Goal,Transaction} from '@fintrk/transactions'
import {calculateGoalOverview} from './goalAnalytics'

const now=()=>new Date()
function budget():Goal{
 const current=budgetRange('monthly',reportingDate(now()))
 const previous=new Date(`${current.start}T00:00Z`);previous.setUTCDate(0)
 const range=budgetRange('monthly',previous.toISOString().slice(0,10))
 return {id:crypto.randomUUID(),name:'Household budget',type:'spending',period:'monthly',startDate:range.start,endDate:range.end,targetPaise:100000,category:null,budget:{...defaultBudgetConfig,repeat:true,rollover:true}}
}
const show=()=>render(<MemoryRouter initialEntries={['/goals']}><ApplicationRoutes/></MemoryRouter>)

test('creates a weekly category budget with positive-only rollover and repetition settings',async()=>{
 const user=userEvent.setup();show()
 await user.click(screen.getByRole('button',{name:'Create goal'}))
 await user.type(screen.getByLabelText('Goal name'),'Weekly groceries')
 await user.type(screen.getByLabelText('Target amount (₹)'),'1500')
 await user.selectOptions(screen.getByLabelText('Goal type'),'spending')
 await user.selectOptions(screen.getByLabelText('Period'),'weekly')
 await user.selectOptions(screen.getByLabelText('Expense category (optional)'),'Groceries')
 await user.click(screen.getByLabelText('Repeat automatically each period'))
 await user.click(screen.getByLabelText('Roll over positive unused budget'))
 await user.click(screen.getByRole('button',{name:'Save goal'}))
 expect(loadGoals().goals[0]).toMatchObject({period:'weekly',category:'Groceries',targetPaise:150000,budget:{repeat:true,rollover:true}})
 expect(loadGoals().goals[0].budgetPeriods?.length).toBeGreaterThan(0)
 expect(loadGoals().goals[0].budgetPeriods?.every(period=>period.targetPaise===150000)).toBe(true)
 expect(screen.getByRole('progressbar',{name:'Weekly groceries budget utilization'})).toHaveAttribute('value','0')
})

test('history, dashboard denominator and rollover recompute after historical corrections and refunds',async()=>{
 const goal=budget();await saveGoal(goal)
 const expense:Transaction={id:crypto.randomUUID(),type:'expense',amountPaise:60000,description:'Old groceries',category:'Groceries',paymentMethod:'UPI',dateTime:`${goal.startDate}T12:00:00Z`,source:'manual'}
 await saveTransaction(expense)
 show();const card=screen.getByRole('region',{name:goal.name})
 expect(card).toHaveTextContent('₹1,400.00')
 const user=userEvent.setup();await user.click(within(card).getByText('Budget history (1)'))
 expect(within(card).getByRole('table')).toHaveTextContent('₹600.00')
 await act(async()=>{await saveTransaction({...expense,amountPaise:80000})})
 expect(card).toHaveTextContent('₹1,200.00')
 await act(async()=>{await saveTransaction({...expense,id:crypto.randomUUID(),amountPaise:20000,refundOf:expense.id})})
 expect(card).toHaveTextContent('₹1,400.00')
 expect(calculateGoalOverview(loadGoals().goals,[],[expense],now()).spendingLimits[0].targetPaise).toBe(140000)
 await user.click(within(card).getByRole('button',{name:`Edit ${goal.name}`}))
 expect(screen.getByLabelText('Period')).toBeDisabled()
 const amount=screen.getByLabelText('Target amount (₹)');await user.clear(amount);await user.type(amount,'2000')
 await user.click(screen.getByRole('button',{name:'Save goal'}))
 expect(loadGoals().goals[0].budgetPeriods?.[0].targetPaise).toBe(100000)
 expect(card).toHaveTextContent('₹2,400.00')
})

test('archive and renewal require confirmation, preserve history and hide archived budgets by default',async()=>{
 const goal=budget();await saveGoal(goal);show();const user=userEvent.setup()
 const card=screen.getByRole('region',{name:goal.name})
 await user.click(within(card).getByRole('button',{name:'Archive budget'}))
 await user.click(screen.getByRole('button',{name:'Cancel'}))
 expect(loadGoals().goals[0].budget?.archivedOn).toBeNull()
 await user.click(within(card).getByRole('button',{name:'Archive budget'}))
 await user.click(screen.getByRole('button',{name:'Confirm archive'}))
 expect(screen.queryByRole('region',{name:goal.name})).not.toBeInTheDocument()
 await user.click(screen.getByLabelText('Show archived budgets and goals'))
 const archived=screen.getByRole('region',{name:goal.name});expect(archived).toHaveTextContent('Expired')
 await user.click(within(archived).getByRole('button',{name:'Renew budget'}))
 await user.click(screen.getByRole('button',{name:'Cancel'}))
 expect(loadGoals().goals[0].budgetPeriods).toHaveLength(2)
 await user.click(within(archived).getByRole('button',{name:'Renew budget'}))
 const confirm=screen.getByRole('button',{name:'Confirm renewal'});fireEvent.click(confirm);fireEvent.click(confirm)
 await screen.findByRole('button',{name:'Archive budget'})
 expect(loadGoals().goals[0].budgetPeriods).toHaveLength(3)
 expect(loadGoals().goals[0].budget?.archivedOn).toBeNull()
 expect(within(archived).getByRole('button',{name:'Renew budget'})).toBeDisabled()
})
