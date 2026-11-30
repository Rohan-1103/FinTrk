import { act, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, test } from 'vitest'
import { ApplicationRoutes } from './App'
import { addContribution, saveGoal } from './goalStorage'
import { deleteTransaction, saveTransaction } from './transactionStorage'
import { goalDateRange, type Goal } from './goalModel'
import { reportingDate } from './financialCalculations'
import type { Transaction } from './transactionModel'
import GoalAnalyticsPanel from './GoalAnalyticsPanel'

beforeEach(() => localStorage.clear())
function goal(overrides: Partial<Goal> = {}): Goal {
  const range = goalDateRange('monthly', reportingDate(new Date()), '')
  return { id: crypto.randomUUID(), name: 'Emergency fund', type: 'savings', targetPaise: 100000, period: 'monthly', startDate: range.start, endDate: range.end, category: null, ...overrides }
}
function renderGoals() { return render(<MemoryRouter initialEntries={['/goals']}><ApplicationRoutes /></MemoryRouter>) }
function metric(label: string) { return within(screen.getByText(label).parentElement!).getByRole('definition') }

test('empty analytics show zero counts and useful chart empty states without writing data', async () => {
  renderGoals()
  expect(metric('Active savings goals')).toHaveTextContent('0')
  expect(metric('Total allocated savings')).toHaveTextContent('₹0.00')
  expect(metric('Completed goals')).toHaveTextContent('0')
  expect(screen.getByText('No savings contributions to plot yet.')).toBeInTheDocument()
  expect(screen.getByText('No allocated savings yet.')).toBeInTheDocument()
  expect(screen.getByText('No spending limits yet. Create one to track utilization.')).toBeInTheDocument()
  expect(localStorage.length).toBe(0)
})

test('contributions immediately update allocated totals, charts, completion and required daily savings', async () => {
  const savings = goal()
  await saveGoal(savings)
  renderGoals()
  const card = screen.getByRole('region', { name: savings.name })
  expect(card).toHaveTextContent('Status: Active')
  expect(card).toHaveTextContent('Required daily savings')
  await act(async () => { await addContribution({ id: crypto.randomUUID(), goalId: savings.id, amountPaise: 100000, date: reportingDate(new Date()) }) })
  expect(metric('Active savings goals')).toHaveTextContent('0')
  expect(metric('Total allocated savings')).toHaveTextContent('₹1,000.00')
  expect(metric('Completed goals')).toHaveTextContent('1')
  expect(card).toHaveTextContent('Status: Completed')
  expect(card).toHaveTextContent('₹0.00 / day')
  expect(screen.getByRole('img', { name: 'Line chart of savings contributions by date' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Pie chart of savings allocated by goal' })).toBeInTheDocument()
})

test('transaction changes update real spending bars, remaining amounts and exceeded status', async () => {
  const spending = goal({ name: 'Food limit', type: 'spending', category: 'Food & Drink' })
  await saveGoal(spending)
  renderGoals()
  const card = screen.getByRole('region', { name: spending.name })
  const bars = screen.getByRole('region', { name: 'Spending-limit analytics' })
  expect(screen.getByRole('img', { name: 'Bar chart of spending-limit utilization' })).toBeInTheDocument()
  const expense: Transaction = { id: crypto.randomUUID(), type: 'expense', amountPaise: 125000, description: 'Test lunch', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: new Date().toISOString(), source: 'manual' }
  await act(async () => { await saveTransaction(expense) })
  expect(card).toHaveTextContent('Status: Exceeded limit')
  expect(bars).toHaveTextContent('125% utilized · ₹0.00 remaining · ₹250.00 over limit')
  await act(async () => { await saveTransaction({ ...expense, amountPaise: 25000 }) })
  expect(card).toHaveTextContent('Status: Active')
  expect(bars).toHaveTextContent('25% utilized · ₹750.00 remaining')
  await act(async () => { await deleteTransaction(expense.id) })
  expect(bars).toHaveTextContent('0% utilized · ₹1,000.00 remaining')
})

test('expired savings and completed past spending limits show accurate states', async () => {
  const past: Goal = { ...goal(), period: 'custom', startDate: '2020-01-01', endDate: '2020-01-31' }
  await saveGoal(past)
  await saveGoal({ ...past, id: crypto.randomUUID(), type: 'spending', name: 'Past budget' })
  renderGoals()
  const savings = screen.getByRole('region', { name: past.name })
  expect(savings).toHaveTextContent('Status: Expired')
  expect(savings).toHaveTextContent('Deadline passed')
  expect(screen.getByRole('region', { name: 'Past budget' })).toHaveTextContent('Status: Completed')
  expect(metric('Completed goals')).toHaveTextContent('1')
})

test('unreadable transactions and unsafe amounts show errors rather than misleading analytics', async () => {
  const props = { goals: [], contributions: [], transactions: [], now: new Date() }
  const view = render(<GoalAnalyticsPanel {...props} transactionsError="Unreadable transactions" />)
  expect(screen.getByRole('alert')).toHaveTextContent('unavailable until transaction data can be read')
  const first = goal({ targetPaise: Number.MAX_SAFE_INTEGER })
  const second = goal({ targetPaise: Number.MAX_SAFE_INTEGER })
  view.rerender(<GoalAnalyticsPanel {...props} goals={[first, second]} contributions={[
    { id: crypto.randomUUID(), goalId: first.id, amountPaise: Number.MAX_SAFE_INTEGER, date: first.startDate },
    { id: crypto.randomUUID(), goalId: second.id, amountPaise: 1, date: second.startDate },
  ]} transactionsError="" />)
  expect(screen.getByRole('alert')).toHaveTextContent('cannot be calculated accurately')
})
