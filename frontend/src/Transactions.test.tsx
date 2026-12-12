import { transactionApi } from './test/transactionApi'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ApplicationRoutes } from './App'
import { loadTransactions, saveTransaction, refreshTransactions } from './transactionStorage'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

function renderTransactions() {
  return render(<MemoryRouter initialEntries={['/transactions']}><ApplicationRoutes /></MemoryRouter>)
}

async function fillEntry(user: ReturnType<typeof userEvent.setup>, description: string, amount = '125.50') {
  await user.type(screen.getByLabelText('Amount (₹)'), amount)
  await user.type(screen.getByLabelText('Description'), description)
  await user.selectOptions(screen.getByLabelText('Category'), 'Food & Drink')
  await user.selectOptions(screen.getByLabelText('Payment method'), 'UPI')
  fireEvent.change(screen.getByLabelText('Date and time'), { target: { value: '2026-11-29T12:30' } })
}

test('amount input rejects text, signs and exponent characters while preserving decimal entry', async () => {
  const user = userEvent.setup()
  renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  const amount = screen.getByLabelText('Amount (₹)')
  await user.type(amount, 'abc eE+-₹ ')
  expect(amount).toHaveValue('')
  await user.type(amount, '40.25')
  expect(amount).toHaveValue('40.25')
  await user.type(amount, '6.xyz')
  expect(amount).toHaveValue('40.25')
  await user.keyboard('{Backspace}')
  expect(amount).toHaveValue('40.2')
  await user.keyboard('0')
  expect(amount).toHaveValue('40.20')
  await user.clear(amount)
  expect(amount).toHaveValue('')
})

test('manual income and expense categories differ and incompatible selections require reselection',async()=>{
 const user=userEvent.setup();renderTransactions()
 await user.click(screen.getByRole('button',{name:'Add transaction'}))
 const category=screen.getByLabelText('Category')
 expect(within(category).queryByRole('option',{name:'Salary'})).not.toBeInTheDocument()
 await user.selectOptions(category,'Groceries')
 await user.click(screen.getByRole('radio',{name:'Income'}))
 expect(category).toHaveValue('')
 expect(within(category).queryByRole('option',{name:'Groceries'})).not.toBeInTheDocument()
 expect(within(category).getByRole('option',{name:'Salary'})).toBeInTheDocument()
 await user.selectOptions(category,'Salary')
 await user.click(screen.getByRole('radio',{name:'Expense'}))
 expect(category).toHaveValue('')
 expect(within(category).getByRole('option',{name:'Groceries'})).toBeInTheDocument()
})

test('editing an older income record preserves its existing category and ID',async()=>{
 const record={id:crypto.randomUUID(),type:'income' as const,amountPaise:10000,description:'Earlier reimbursement',category:'Transport' as const,paymentMethod:'UPI' as const,dateTime:new Date().toISOString(),source:'manual' as const}
 await saveTransaction(record)
 const user=userEvent.setup();renderTransactions()
 await user.click(screen.getByRole('button',{name:'Edit Earlier reimbursement'}))
 expect(screen.getByLabelText('Category')).toHaveValue('Transport')
 await user.type(screen.getByLabelText('Notes (optional)'),'Preserved')
 await user.click(screen.getByRole('button',{name:'Save transaction'}))
 expect(loadTransactions()[0]).toMatchObject({...record,notes:'Preserved'})
})

test('amount input rejects invalid pasted values and accepts valid decimal paste', async () => {
  const user = userEvent.setup()
  renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  const amount = screen.getByLabelText('Amount (₹)')
  await user.click(amount)
  for (const invalid of ['abc', '12abc34', '1e3', '-40', '12.345', '1.2.3', '₹40']) {
    await user.paste(invalid)
    expect(amount).toHaveValue('')
  }
  await user.paste('125.50')
  expect(amount).toHaveValue('125.50')
  await user.paste('invalid')
  expect(amount).toHaveValue('125.50')
  await user.type(screen.getByLabelText('Description'), 'Lunch')
  await user.selectOptions(screen.getByLabelText('Category'), 'Food & Drink')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(loadTransactions()[0].amountPaise).toBe(12550)
  await user.click(screen.getByRole('button', { name: 'Edit Lunch' }))
  const editAmount = screen.getByLabelText('Amount (₹)')
  expect(editAmount).toHaveValue('125.50')
  await user.clear(editAmount)
  await user.paste('text')
  expect(editAmount).toHaveValue('')
  await user.paste('40.01')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(loadTransactions()[0].amountPaise).toBe(4001)
})

test('starts empty, cancels an entry and validates before saving', async () => {
  const user = userEvent.setup()
  renderTransactions()
  expect(screen.getByRole('heading', { name: 'Transactions' })).toBeInTheDocument()
  expect(screen.getByText('No transactions yet')).toBeInTheDocument()
  expect(localStorage.length).toBe(0)
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  expect(within(screen.getByLabelText('Payment method')).getAllByRole('option').map(option => option.textContent)).toEqual([
    'Cash', 'UPI', 'Debit Card', 'Credit Card', 'Bank Transfer', 'Wallet', 'Other', 'Unspecified',
  ])
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(screen.getByLabelText('Amount (₹)')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText('Description')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText('Category')).toHaveAttribute('aria-invalid', 'true')
  expect(loadTransactions()).toEqual([])
  await fillEntry(user, 'Cancelled expense', '0')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(screen.getByLabelText('Amount (₹)')).toHaveAttribute('aria-invalid', 'true')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(loadTransactions()).toEqual([])
})

test('creates income and expense, groups by date and persists after remount', async () => {
  const user = userEvent.setup()
  const view = renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await fillEntry(user, 'Lunch')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(screen.getByText('Lunch')).toBeInTheDocument()
  expect(screen.getByText('−₹125.50',{selector:'p'})).toBeInTheDocument()
  expect(screen.getByText('−₹125.50',{selector:'p'})).toHaveClass('text-error')
  expect(loadTransactions()[0]).toMatchObject({ amountPaise: 12550, type: 'expense', source: 'manual', paymentMethod: 'UPI' })
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await fillEntry(user, 'Salary payment', '10000.01')
  await user.click(screen.getByRole('radio', { name: 'Income' }))
  await user.selectOptions(screen.getByLabelText('Category'), 'Salary')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(screen.getByText('+₹10,000.01')).toBeInTheDocument()
  expect(screen.getByText('+₹10,000.01')).toHaveClass('text-success')
  expect(screen.getAllByRole('heading', { name: '29 November 2026' })).toHaveLength(1)
  expect(loadTransactions()).toHaveLength(2)
  view.unmount()
  renderTransactions()
  expect(screen.getByText('Lunch')).toBeInTheDocument()
  expect(screen.getByText('Salary payment')).toBeInTheDocument()
})

test('edits every transaction field while preserving UUID and manual source', async () => {
  const user = userEvent.setup()
  renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await fillEntry(user, 'Lunch')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  const original = loadTransactions()[0]
  await user.click(screen.getByRole('button', { name: 'Edit Lunch' }))
  expect(screen.getByLabelText('Amount (₹)')).toHaveValue('125.50')
  expect(screen.getByLabelText('Date and time')).toHaveValue('2026-11-29T12:30')
  await user.clear(screen.getByLabelText('Amount (₹)'))
  await user.type(screen.getByLabelText('Amount (₹)'), '500.01')
  await user.clear(screen.getByLabelText('Description'))
  await user.type(screen.getByLabelText('Description'), 'Gift received')
  await user.click(screen.getByRole('radio', { name: 'Income' }))
  await user.selectOptions(screen.getByLabelText('Category'), 'Gifts')
  await user.selectOptions(screen.getByLabelText('Payment method'), 'Cash')
  fireEvent.change(screen.getByLabelText('Date and time'), { target: { value: '2026-11-28T09:15' } })
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(loadTransactions()).toEqual([{ ...original, amountPaise: 50001, description: 'Gift received', type: 'income', category: 'Gifts', paymentMethod: 'Cash', dateTime: new Date('2026-11-28T09:15').toISOString() }])
  expect(screen.queryByText('Lunch')).not.toBeInTheDocument()
  expect(screen.getByText('+₹500.01')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '28 November 2026' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Edit Gift received' }))
  await user.clear(screen.getByLabelText('Description'))
  await user.type(screen.getByLabelText('Description'), 'Unsaved edit')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(loadTransactions()[0].description).toBe('Gift received')
})

test('requires confirmation before deletion and persists the deletion', async () => {
  const user = userEvent.setup()
  renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await fillEntry(user, 'Lunch')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  await user.click(screen.getByRole('button', { name: 'Delete Lunch' }))
  expect(screen.getByRole('dialog', { name: 'Delete transaction?' })).toBeInTheDocument()
  expect(loadTransactions()).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(loadTransactions()).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Delete Lunch' }))
  await user.click(screen.getByRole('button', { name: /^Delete transaction$/ }))
  expect(loadTransactions()).toEqual([])
  expect(screen.getByText('No transactions yet')).toBeInTheDocument()
})

test('combines case-insensitive search and income/expense filters without changing stored data', async () => {
  const user = userEvent.setup()
  renderTransactions()
  for (const [description, income] of [['Lunch', false], ['Reimbursement', true]] as const) {
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    await fillEntry(user, description)
    if (income) {await user.click(screen.getByRole('radio', { name: 'Income' }));await user.selectOptions(screen.getByLabelText('Category'),'Other')}
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  }
  await user.selectOptions(screen.getByLabelText('Filter by transaction type'), 'income')
  expect(screen.queryByText('Lunch')).not.toBeInTheDocument()
  expect(screen.getByText('Reimbursement')).toBeInTheDocument()
  await user.type(screen.getByRole('searchbox'), ' LUNCH ')
  expect(screen.getByText('No matching transactions')).toBeInTheDocument()
  await user.selectOptions(screen.getByLabelText('Filter by transaction type'), 'expense')
  expect(screen.getByText('Lunch')).toBeInTheDocument()
  await user.clear(screen.getByRole('searchbox'))
  await user.type(screen.getByRole('searchbox'), 'upi')
  expect(screen.getByText('Lunch')).toBeInTheDocument()
  await user.clear(screen.getByRole('searchbox'))
  await user.type(screen.getByRole('searchbox'), 'food')
  expect(screen.getByText('Lunch')).toBeInTheDocument()
  expect(loadTransactions()).toHaveLength(2)
})

test('entry dialog traps keyboard focus, closes with Escape and restores the trigger', async () => {
  const user = userEvent.setup()
  renderTransactions()
  const add = screen.getByRole('button', { name: 'Add transaction' })
  await user.click(add)
  const dialog = screen.getByRole('dialog', { name: 'Add transaction' })
  const close = within(dialog).getByRole('button', { name: 'Close add transaction' })
  expect(close).toHaveFocus()
  await user.tab({ shift: true })
  expect(within(dialog).getByRole('button', { name: 'Save transaction' })).toHaveFocus()
  await user.tab()
  expect(close).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(add).toHaveFocus()
})

test('keeps the form open and reports a failed save without showing a new transaction', async () => {
  const user = userEvent.setup()
  renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await fillEntry(user, 'Lunch')
  transactionApi.failWrites = true
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to save')
  expect(screen.getByLabelText('Description')).toHaveValue('Lunch')
  expect(loadTransactions()).toEqual([])
  transactionApi.failWrites = false
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(await screen.findByText('Lunch')).toBeInTheDocument()
  expect(loadTransactions()).toHaveLength(1)
})

test('preserves corrupt legacy data without blocking valid backend transactions', async () => {
  localStorage.setItem('fintrk.transactions', 'broken')
  renderTransactions()
  expect(screen.getByRole('alert')).toHaveTextContent('Existing local transactions could not be validated')
  expect(screen.getByRole('button', { name: 'Add transaction' })).toBeEnabled()
  expect(screen.getByText('No transactions yet')).toBeInTheDocument()
  expect(localStorage.getItem('fintrk.transactions')).toBe('broken')
})

test('backend loading failure hides the empty state and a retry recovers', async () => {
  const user = userEvent.setup()
  transactionApi.failReads = true
  await refreshTransactions().catch(() => undefined)
  renderTransactions()
  expect(screen.getByRole('button', { name: 'Add transaction' })).toBeDisabled()
  expect(screen.queryByText('No transactions yet')).not.toBeInTheDocument()
  transactionApi.failReads = false
  await user.click(screen.getByRole('button', { name: 'Retry loading transactions' }))
  expect(await screen.findByText('No transactions yet')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add transaction' })).toBeEnabled()
})

test('local import is explicit, cancellable, preserves IDs and survives reload without duplication', async () => {
  const user = userEvent.setup()
  const legacy = { id: crypto.randomUUID(), type: 'expense', amountPaise: 4000, description: 'Legacy chai', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: new Date().toISOString(), source: 'manual' } as const
  localStorage.setItem('fintrk.transactions', JSON.stringify([legacy]))
  const view = renderTransactions()
  expect(loadTransactions()).toEqual([])
  expect(screen.queryByText('Legacy chai')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Import local transactions' }))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(loadTransactions()).toEqual([])
  expect(localStorage.getItem('fintrk.transactions')).not.toBeNull()
  await user.click(screen.getByRole('button', { name: 'Import local transactions' }))
  transactionApi.failWrites = true
  await user.click(screen.getByRole('button', { name: 'Confirm import' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('Your local records are preserved')
  expect(localStorage.getItem('fintrk.transactions')).not.toBeNull()
  transactionApi.failWrites = false
  await user.click(screen.getByRole('button', { name: 'Confirm import' }))
  expect(await screen.findByText('Legacy chai')).toBeInTheDocument()
  expect(loadTransactions()).toEqual([legacy])
  expect(localStorage.getItem('fintrk.transactions')).toBeNull()
  view.unmount()
  await refreshTransactions()
  renderTransactions()
  expect(screen.queryByRole('button', { name: 'Import local transactions' })).not.toBeInTheDocument()
  expect(loadTransactions()).toEqual([legacy])
})

test('groups history by local date and sorts dates and times newest first', async () => {
  const base = { type: 'expense', amountPaise: 100, category: 'Other', paymentMethod: 'Unspecified', source: 'manual' } as const
  for (const [description, dateTime] of [
    ['Earlier day', '2026-11-27T20:00'], ['Morning', '2026-11-29T08:00'], ['Evening', '2026-11-29T19:00'],
  ]) await saveTransaction({ ...base, id: crypto.randomUUID(), description, dateTime: new Date(dateTime).toISOString() })
  renderTransactions()
  const sections = screen.getAllByRole('region').filter(section=>/\d{4}$/.test(section.getAttribute('aria-label') || ''))
  expect(sections.map(section => section.getAttribute('aria-label'))).toEqual(['29 November 2026', '27 November 2026'])
  expect(within(sections[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    expect.stringContaining('Evening'), expect.stringContaining('Morning'),
  ])
})

test('same-minute entries stay newest-added first after reload, editing and filtering', async () => {
  const user = userEvent.setup()
  const view = renderTransactions()
  const descriptions = () => screen.getAllByRole('listitem').map(item => item.querySelector('p')?.textContent)

  for (const description of ['Chai', 'Biscuits']) {
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    await fillEntry(user, description, '40')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  }
  expect(loadTransactions()[0].dateTime).toBe(loadTransactions()[1].dateTime)
  expect(descriptions()).toEqual(['Biscuits', 'Chai'])

  view.unmount()
  renderTransactions()
  expect(descriptions()).toEqual(['Biscuits', 'Chai'])
  await user.click(screen.getByRole('button', { name: 'Edit Chai' }))
  await user.clear(screen.getByLabelText('Description'))
  await user.type(screen.getByLabelText('Description'), 'Masala chai')
  await user.click(screen.getByRole('button', { name: 'Save transaction' }))
  expect(descriptions()).toEqual(['Biscuits', 'Masala chai'])

  await user.selectOptions(screen.getByLabelText('Filter by transaction type'), 'expense')
  await user.type(screen.getByRole('searchbox'), 'UPI')
  expect(descriptions()).toEqual(['Biscuits', 'Masala chai'])
  expect(loadTransactions().map(transaction => transaction.description)).toEqual(['Masala chai', 'Biscuits'])
})

test('a failed deletion keeps the stored transaction and confirmation open', async () => {
  const user = userEvent.setup()
  await saveTransaction({ id: crypto.randomUUID(), type: 'expense', amountPaise: 100, description: 'Stored expense', category: 'Other', paymentMethod: 'Cash', dateTime: new Date().toISOString(), source: 'manual' })
  renderTransactions()
  await user.click(screen.getByRole('button', { name: 'Delete Stored expense' }))
  transactionApi.failWrites = true
  await user.click(screen.getByRole('button', { name: /^Delete transaction$/ }))
  expect(screen.getByRole('dialog', { name: 'Delete transaction?' })).toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to delete')
  expect(loadTransactions()).toHaveLength(1)
})

test('description spaces remain editable and persist even with a surrounding Space shortcut', async () => {
  const user = userEvent.setup()
  const surroundingShortcut = (event: KeyboardEvent) => {
    if (event.key === ' ') event.preventDefault()
  }
  document.addEventListener('keydown', surroundingShortcut)
  try {
    renderTransactions()
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    await user.type(screen.getByLabelText('Amount (₹)'), '80')
    await user.selectOptions(screen.getByLabelText('Category'), 'Food & Drink')
    const description = screen.getByLabelText('Description')
    await user.click(description)
    await user.keyboard('Tea')
    await user.keyboard(' ')
    expect(description).toHaveValue('Tea ')
    await user.keyboard('with  friends')
    expect(description).toHaveValue('Tea with  friends')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    expect(loadTransactions()[0].description).toBe('Tea with  friends')

    await user.click(screen.getByRole('button', { name: 'Edit Tea with friends' }))
    const editDescription = screen.getByLabelText('Description')
    expect(editDescription).toHaveValue('Tea with  friends')
    await user.click(editDescription)
    await user.keyboard('{End} today')
    expect(editDescription).toHaveValue('Tea with  friends today')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    expect(loadTransactions()[0].description).toBe('Tea with  friends today')
  } finally {
    document.removeEventListener('keydown', surroundingShortcut)
  }
})
