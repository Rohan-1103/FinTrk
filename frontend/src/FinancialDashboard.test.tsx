import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, test } from 'vitest'
import { ApplicationRoutes } from './App'
import { deleteTransaction, saveTransaction, refreshTransactions } from './transactionStorage'
import { transactionApi } from './test/transactionApi'
import type { Transaction } from './transactionModel'

beforeEach(() => localStorage.clear())
const entry = (overrides: Partial<Transaction> = {}): Transaction => ({ id: crypto.randomUUID(), type: 'expense', amountPaise: 4000, description: 'Chai', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: '2026-11-29T10:00:00Z', source: 'manual', ...overrides })
function renderHome() { return render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>) }
async function customPeriod(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Custom Range' }))
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-01' } })
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-11-30' } })
}

test('empty dashboard shows actual zeros, unavailable savings rate and chart empty states', async () => {
  renderHome()
  const overview = screen.getByRole('region', { name: 'Financial overview' })
  expect(within(overview).getAllByText('₹0.00')).toHaveLength(3)
  expect(screen.getByText('No income in this period. A savings rate cannot be calculated.')).toBeInTheDocument()
  expect(screen.getByText('No expenses in this period.')).toBeInTheDocument()
  expect(screen.getByText('No expenses to break down yet.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'This Month' })).toHaveAttribute('aria-pressed', 'true')
  expect(localStorage.length).toBe(0)
})

test('renders real metrics, charts and five recent entries, and View All opens Transactions', async () => {
  const user = userEvent.setup()
  await saveTransaction(entry({ type: 'income', amountPaise: 100000, description: 'Salary' }))
  for (let index = 0; index < 6; index++) await saveTransaction(entry({ description: `Expense ${index}` }))
  renderHome()
  await customPeriod(user)
  const overview = screen.getByRole('region', { name: 'Financial overview' })
  expect(within(overview).getByText('₹760.00')).toBeInTheDocument()
  expect(within(overview).getByText('₹1,000.00')).toBeInTheDocument()
  expect(within(overview).getByText('₹240.00')).toHaveClass('text-error')
  expect(within(screen.getByRole('region', { name: 'Savings rate' })).getByText('76%')).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Line chart of daily spending in the selected period' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Donut chart of expenses by category' })).toBeInTheDocument()
  const recent = screen.getByRole('region', { name: 'Recent transactions' })
  expect(within(recent).getAllByRole('listitem')).toHaveLength(5)
  expect(within(recent).queryByText('Expense 0')).not.toBeInTheDocument()
  expect(within(recent).getAllByRole('listitem')[0]).toHaveTextContent('Expense 5')
  await user.click(screen.getByRole('link', { name: 'View All' }))
  expect(screen.getByRole('heading', { level: 1, name: 'Transactions' })).toBeInTheDocument()
})

test('updates immediately after stored additions, edits and deletions', async () => {
  const user = userEvent.setup()
  renderHome()
  await customPeriod(user)
  const transaction = entry()
  await act(async () => { await saveTransaction(transaction) })
  expect(within(screen.getByRole('region', { name: 'Financial overview' })).getByText('−₹40.00')).toHaveClass('text-error')
  await act(async () => { await saveTransaction({ ...transaction, amountPaise: 5050 }) })
  expect(within(screen.getByRole('region', { name: 'Financial overview' })).getByText('−₹50.50')).toBeInTheDocument()
  await act(async () => { await deleteTransaction(transaction.id) })
  expect(screen.getByText('No expenses in this period.')).toBeInTheDocument()
  expect(within(screen.getByRole('region', { name: 'Recent transactions' })).queryByText('Chai')).not.toBeInTheDocument()
})

test('refreshes after navigation back from adding, editing and deleting transactions', async () => {
  const user = userEvent.setup()
  renderHome()
  await user.click(screen.getByRole('link', { name: 'Transactions' }))
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await user.type(screen.getByLabelText('Amount (₹)'), '40')
  await user.type(screen.getByLabelText('Description'), 'Chai')
  await user.selectOptions(screen.getByLabelText('Category'), 'Food & Drink')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  await user.click(screen.getByRole('link', { name: 'Home' }))
  expect(within(screen.getByRole('region', { name: 'Financial overview' })).getByText('−₹40.00')).toBeInTheDocument()
  await user.click(screen.getByRole('link', { name: 'Transactions' }))
  await user.click(screen.getByRole('button', { name: 'Edit Chai' }))
  await user.clear(screen.getByLabelText('Amount (₹)'))
  await user.type(screen.getByLabelText('Amount (₹)'), '50')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  await user.click(screen.getByRole('link', { name: 'Home' }))
  expect(within(screen.getByRole('region', { name: 'Financial overview' })).getByText('−₹50.00')).toBeInTheDocument()
  await user.click(screen.getByRole('link', { name: 'Transactions' }))
  await user.click(screen.getByRole('button', { name: 'Delete Chai' }))
  await user.click(screen.getByRole('button', { name: /^Delete transaction$/ }))
  await user.click(screen.getByRole('link', { name: 'Home' }))
  expect(screen.getByText('No expenses in this period.')).toBeInTheDocument()
})

test('custom ranges show validation and filters retain accessible selected states', async () => {
  const user = userEvent.setup()
  renderHome()
  await customPeriod(user)
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-01' } })
  expect(screen.getByRole('alert')).toHaveTextContent('Start date must be on or before end date')
  for (const label of ['Today', 'This Week', 'This Month', 'This Year']) {
    await user.click(screen.getByRole('button', { name: label }))
    expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  }
})

test('focus refreshes backend changes from other tabs and unavailable data shows an error', async () => {
  const user = userEvent.setup()
  renderHome()
  await customPeriod(user)
  await act(async () => {
    transactionApi.records = [entry()]
    window.dispatchEvent(new Event('focus'))
    await refreshTransactions()
  })
  expect(within(screen.getByRole('region', { name: 'Recent transactions' })).getByText('Chai')).toBeInTheDocument()
  await act(async () => {
    transactionApi.failReads = true
    await refreshTransactions().catch(() => undefined)
  })
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to load dashboard transactions')
  expect(screen.queryByRole('region', { name: 'Financial overview' })).not.toBeInTheDocument()
})
