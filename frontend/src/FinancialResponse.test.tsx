import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { calculateQuery } from '@fintrk/transactions/financialQueries'
import type { FinancialQuery, Transaction } from '@fintrk/transactions'
import FinancialResponse from './FinancialResponse'
const query: FinancialQuery = {metric:'expenditure',category:null,paymentMethod:null,time:{period:'this_month',start:null,end:null},compare:false,comparison:null,goalName:null,language:'English'}
const now = new Date('2026-12-04T10:00Z')
const expense: Transaction = {id:crypto.randomUUID(),type:'expense',amountPaise:12345,description:'Response groceries',category:'Groceries',paymentMethod:'UPI',dateTime:'2026-12-04T10:00:00Z',source:'manual'}
afterEach(cleanup)
test('shows an actual calculated answer, metric card, exact period and contributing records',() => {
  render(<FinancialResponse answer={calculateQuery(query,[expense],{goals:[],contributions:[]},now)} />)
  expect(screen.getByText(/For this period: Total expenditure/)).toHaveTextContent('₹123.45')
  expect(within(screen.getByRole('region',{name:'Total expenditure'})).getByText('₹123.45')).toBeInTheDocument()
  expect(screen.getByText(/2026-12-01 → 2026-12-31/)).toBeInTheDocument()
  fireEvent.click(screen.getByText('View contributing transactions (1)'))
  expect(screen.getByText(/Response groceries/)).toBeVisible()
  expect(screen.queryByRole('button',{name:/save|confirm/i})).not.toBeInTheDocument()
})
test.each([
  ['Hindi','कुल खर्च'],['Hinglish','Kul kharcha'],['Marathi','एकूण खर्च'],['Gujarati','કુલ ખર્ચ'],['Bengali','মোট ব্যয়'],
] as const)('renders deterministic answers in %s', (language,title) => {
  render(<FinancialResponse answer={calculateQuery({...query,language},[expense],{goals:[],contributions:[]},now)} />)
  expect(screen.getByRole('region',{name:title})).toBeInTheDocument()
  expect(screen.queryByText(/For this period/)).not.toBeInTheDocument()
})
test('renders empty records and unavailable savings rate without claiming a percentage',() => {
  render(<FinancialResponse answer={calculateQuery({...query,metric:'savings_rate'},[],{goals:[],contributions:[]},now)} />)
  expect(screen.getByText('No matching transactions in this period.')).toBeInTheDocument()
  expect(screen.getByText('No income; savings rate is undefined.')).toBeInTheDocument()
})
test('renders period comparison with contributing records for each side and zero baseline explanation',() => {
  render(<FinancialResponse answer={calculateQuery({...query,compare:true},[expense],{goals:[],contributions:[]},now)} />)
  expect(screen.getByRole('region',{name:'Previous period'})).toHaveTextContent('2026-11-01 → 2026-11-30')
  expect(screen.getByText('No percentage comparison is available from a zero baseline.')).toBeInTheDocument()
  expect(screen.getAllByText(/View contributing transactions/)).toHaveLength(2)
})
test('shows unavailable goals without a misleading zero progress bar',() => {
  render(<FinancialResponse answer={calculateQuery({...query,metric:'goal_progress'},[],{goals:[],contributions:[]},now)} />)
  expect(screen.getByText('No matching goal is available for this period.')).toBeInTheDocument()
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
})
test('shows goal contribution progress independently of transaction records',() => {
  const goal = {id:crypto.randomUUID(),name:'Laptop',type:'savings' as const,targetPaise:100000,period:'monthly' as const,startDate:'2026-12-01',endDate:'2026-12-31',category:null}
  const contribution = {id:crypto.randomUUID(),goalId:goal.id,date:'2026-12-02',amountPaise:25000}
  render(<FinancialResponse answer={calculateQuery({...query,metric:'goal_progress'},[],{goals:[goal],contributions:[contribution]},now)} />)
  expect(screen.getByRole('progressbar')).toHaveAttribute('value','25')
  fireEvent.click(screen.getByText('Goal contributions (1)'))
  expect(screen.getByText(/2026-12-02/)).toBeVisible()
  expect(screen.getByText('Progress uses the full configured goal period.')).toBeInTheDocument()
})
