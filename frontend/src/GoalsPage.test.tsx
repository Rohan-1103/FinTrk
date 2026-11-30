import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { ApplicationRoutes } from './App'
import { addContribution, loadGoals, saveGoal, refreshGoals } from './goalStorage'
import { deleteTransaction, loadTransactions, saveTransaction, refreshTransactions } from './transactionStorage'
import { transactionApi, guestDataApi } from './test/transactionApi'
import { reportingDate } from './financialCalculations'
import { goalDateRange, type Goal } from './goalModel'
import type { Transaction } from './transactionModel'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())
function renderGoals() { return render(<MemoryRouter initialEntries={['/goals']}><ApplicationRoutes /></MemoryRouter>) }
function goal(overrides: Partial<Goal> = {}): Goal {
  const range = goalDateRange('monthly', reportingDate(new Date()), '')
  return { id: crypto.randomUUID(), name: 'Emergency fund', type: 'savings', targetPaise: 100000, period: 'monthly', startDate: range.start, endDate: range.end, category: null, ...overrides }
}
async function fillGoal(user: ReturnType<typeof userEvent.setup>, name = 'Emergency fund') {
  await user.type(screen.getByLabelText('Goal name'), name)
  await user.type(screen.getByLabelText('Target amount (₹)'), '1000.50')
}

test('Goals route starts empty, has active navigation and creates a persistent savings goal', async () => {
  const user = userEvent.setup()
  const view = renderGoals()
  expect(screen.getByRole('heading', { level: 1, name: 'Goals' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Goals' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByText('No goals yet')).toBeInTheDocument()
  expect(localStorage.length).toBe(0)
  await user.click(screen.getByRole('button', { name: 'Create goal' }))
  await fillGoal(user)
  await user.click(screen.getByRole('button', { name: 'Save goal' }))
  expect(loadGoals().goals[0]).toMatchObject({ name: 'Emergency fund', targetPaise: 100050, type: 'savings' })
  expect(screen.getByRole('region', { name: 'Emergency fund' })).toHaveTextContent('No contributions in this period yet.')
  view.unmount()
  renderGoals()
  expect(screen.getByRole('region', { name: 'Emergency fund' })).toBeInTheDocument()
})

test('validates missing names, invalid target amounts and custom date ordering', async () => {
  const user = userEvent.setup()
  renderGoals()
  await user.click(screen.getByRole('button', { name: 'Create goal' }))
  await user.click(screen.getByRole('button', { name: 'Save goal' }))
  expect(screen.getByRole('alert')).toBeInTheDocument()
  await fillGoal(user)
  await user.selectOptions(screen.getByLabelText('Period'), 'custom')
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-01' } })
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-11-01' } })
  await user.click(screen.getByRole('button', { name: 'Save goal' }))
  expect(screen.getByRole('alert')).toHaveTextContent('End date')
  expect(loadGoals().goals).toEqual([])
})

test('creates yearly and custom spending limits with an optional category', async () => {
  const user = userEvent.setup()
  renderGoals()
  for (const period of ['yearly', 'custom']) {
    await user.click(screen.getByRole('button', { name: 'Create goal' }))
    await fillGoal(user, `${period} limit`)
    await user.selectOptions(screen.getByLabelText('Goal type'), 'spending')
    await user.selectOptions(screen.getByLabelText('Period'), period)
    if (period === 'custom') {
      fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } })
      fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-11-20' } })
      await user.selectOptions(screen.getByLabelText('Expense category (optional)'), 'Transport')
    }
    await user.click(screen.getByRole('button', { name: 'Save goal' }))
  }
  expect(loadGoals().goals).toHaveLength(2)
  expect(loadGoals().goals[0]).toMatchObject({ period: 'yearly', category: null })
  expect(loadGoals().goals[1]).toMatchObject({ period: 'custom', category: 'Transport', startDate: '2026-11-10', endDate: '2026-11-20' })
})

test('adds savings contributions and refreshes progress without creating expense transactions', async () => {
  const user = userEvent.setup()
  await saveGoal(goal())
  renderGoals()
  const region = screen.getByRole('region', { name: 'Emergency fund' })
  await user.click(within(region).getByRole('button', { name: 'Add contribution' }))
  await user.type(screen.getByLabelText('Contribution amount (₹)'), '250.01')
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add contribution' }))
  expect(within(region).getByText('₹250.01')).toBeInTheDocument()
  expect(within(region).getByText('₹749.99')).toBeInTheDocument()
  expect(within(region).getByText('25%')).toBeInTheDocument()
  expect(loadGoals().contributions).toHaveLength(1)
  expect(loadTransactions()).toEqual([])
  expect(localStorage.getItem('fintrk.transactions')).toBeNull()
  await user.click(screen.getByRole('link', { name: 'Home' }))
  expect(within(screen.getByRole('region', { name: 'Financial overview' })).getAllByText('₹0.00')).toHaveLength(3)
})

test('spending-limit utilization responds immediately to matching transaction additions, edits and deletion', async () => {
  await saveGoal(goal({ type: 'spending', category: 'Food & Drink', name: 'Food budget' }))
  renderGoals()
  const region = screen.getByRole('region', { name: 'Food budget' })
  expect(region).toHaveTextContent('No matching expenses in this period yet.')
  const transaction: Transaction = { id: crypto.randomUUID(), type: 'expense', amountPaise: 25000, description: 'Lunch', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: new Date().toISOString(), source: 'manual' }
  await act(async () => { await saveTransaction(transaction) })
  expect(within(region).getByText('25%')).toBeInTheDocument()
  await act(async () => { await saveTransaction({ ...transaction, amountPaise: 120000 }) })
  expect(within(region).getByText('120%')).toBeInTheDocument()
  expect(region).toHaveTextContent('Over limit by ₹200.00')
  await act(async () => { await saveTransaction({ ...transaction, category: 'Transport' }) })
  expect(within(region).getByText('0%')).toBeInTheDocument()
  await act(async () => { await saveTransaction(transaction) })
  expect(within(region).getByText('25%')).toBeInTheDocument()
  await act(async () => { await deleteTransaction(transaction.id) })
  expect(within(region).getByText('0%')).toBeInTheDocument()
})

test('edits goal fields and confirms deletion of a goal and its contributions', async () => {
  const user = userEvent.setup()
  const saved = goal()
  await saveGoal(saved)
  await addContribution({ id: crypto.randomUUID(), goalId: saved.id, amountPaise: 10000, date: reportingDate(new Date()) })
  renderGoals()
  await user.click(screen.getByRole('button', { name: 'Edit Emergency fund' }))
  expect(screen.getByLabelText('Goal type')).toBeDisabled()
  await user.clear(screen.getByLabelText('Goal name'))
  await user.type(screen.getByLabelText('Goal name'), 'Holiday fund')
  await user.clear(screen.getByLabelText('Target amount (₹)'))
  await user.type(screen.getByLabelText('Target amount (₹)'), '2000')
  await user.click(screen.getByRole('button', { name: 'Save goal' }))
  expect(loadGoals().goals[0]).toMatchObject({ id: saved.id, name: 'Holiday fund', targetPaise: 200000 })
  await user.click(screen.getByRole('button', { name: 'Delete Holiday fund' }))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(loadGoals().goals).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Delete Holiday fund' }))
  await user.click(screen.getByRole('button', { name: /^Delete goal$/ }))
  expect(loadGoals()).toEqual({ goals: [], contributions: [] })
  expect(screen.getByText('No goals yet')).toBeInTheDocument()
})

test('failed saves and contributions preserve the form, while corrupt storage is not overwritten', async () => {
  const user = userEvent.setup()
  renderGoals()
  await user.click(screen.getByRole('button', { name: 'Create goal' }))
  await fillGoal(user)
  guestDataApi.failGoalWrites = true
  await user.click(screen.getByRole('button', { name: 'Save goal' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Your draft is preserved')
  expect(screen.getByLabelText('Goal name')).toHaveValue('Emergency fund')
  expect(loadGoals().goals).toEqual([])
  guestDataApi.failGoalWrites = false
  await user.click(screen.getByRole('button', { name: 'Save goal' }))
  await user.click(screen.getByRole('button', { name: 'Add contribution' }))
  await user.type(screen.getByLabelText('Contribution amount (₹)'), '100')
  guestDataApi.failGoalWrites = true
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add contribution' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Your draft is preserved')
  expect(screen.getByLabelText('Contribution amount (₹)')).toHaveValue('100')
  guestDataApi.failGoalWrites = false
})

test('corrupt local goals are preserved and unavailable transaction data never invents progress', async () => {
  localStorage.setItem('fintrk.goals', 'broken')
  const view = renderGoals()
  expect(screen.getByRole('alert')).toHaveTextContent('Earlier local goals could not be validated')
  expect(screen.getByRole('button', { name: 'Create goal' })).toBeEnabled()
  expect(localStorage.getItem('fintrk.goals')).toBe('broken')
  view.unmount()
  localStorage.removeItem('fintrk.goals')
  await saveGoal(goal({ type: 'spending', name: 'Food budget' }))
  transactionApi.failReads = true
  await refreshTransactions().catch(() => undefined)
  renderGoals()
  expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Unable to load transactions')
  expect(screen.getByRole('region', { name: 'Food budget' })).toHaveTextContent('Spending-limit progress is unavailable')
})

test('backend goal read failures hide empty analytics and a retry recovers', async () => {
  const user = userEvent.setup()
  guestDataApi.failGoalReads = true
  await refreshGoals().catch(() => undefined)
  renderGoals()
  expect(screen.getByRole('button', { name: 'Create goal' })).toBeDisabled()
  expect(screen.queryByText('No goals yet')).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Goal analytics' })).not.toBeInTheDocument()
  guestDataApi.failGoalReads = false
  await user.click(screen.getByRole('button', { name: 'Retry loading goals' }))
  expect(await screen.findByText('No goals yet')).toBeInTheDocument()
})

test('earlier local goals and contributions transfer only after confirmation and refresh analytics', async () => {
  const user = userEvent.setup(), savings = goal()
  const contribution = { id: crypto.randomUUID(),goalId: savings.id,amountPaise: 25001,date: reportingDate(new Date()) }
  localStorage.setItem('fintrk.goals',JSON.stringify({ goals: [savings],contributions: [contribution] }))
  renderGoals()
  expect(loadGoals().goals).toEqual([])
  await user.click(screen.getByRole('button', { name: 'Transfer local goals' }))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(loadGoals().goals).toEqual([])
  await user.click(screen.getByRole('button', { name: 'Transfer local goals' }))
  await user.click(screen.getByRole('button', { name: 'Confirm transfer' }))
  expect(await screen.findByRole('region', { name: savings.name })).toHaveTextContent('₹250.01')
  expect(loadGoals()).toEqual({ goals: [savings],contributions: [contribution] })
  expect(localStorage.getItem('fintrk.goals')).toBeNull()
})
