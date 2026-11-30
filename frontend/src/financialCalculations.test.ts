import { expect, test } from 'vitest'
import { calculateFinancials, filterTransactions, getReportingRange, reportingDate, validateRange } from './financialCalculations'
import type { Transaction } from './transactionModel'

const now = new Date('2026-11-29T10:00:00Z')
const month = { start: '2026-11-01', end: '2026-11-30' }
const entry = (overrides: Partial<Transaction> = {}): Transaction => ({ id: crypto.randomUUID(), type: 'expense', amountPaise: 100, description: 'Test entry', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: '2026-11-29T10:00:00Z', source: 'manual', ...overrides })

test('reporting dates use India midnight rather than UTC or the host timezone', () => {
  expect(reportingDate('2026-11-28T18:29:59.999Z')).toBe('2026-11-28')
  expect(reportingDate('2026-11-28T18:30:00Z')).toBe('2026-11-29')
  expect(reportingDate(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01')
})

test('resolves today and full calendar periods, including Monday-based weeks', () => {
  expect(getReportingRange('today', now)).toEqual({ start: '2026-11-29', end: '2026-11-29' })
  expect(getReportingRange('week', now)).toEqual({ start: '2026-11-23', end: '2026-11-29' })
  expect(getReportingRange('week', new Date('2026-11-29T18:30Z'))).toEqual({ start: '2026-11-30', end: '2026-12-06' })
  expect(getReportingRange('month', now)).toEqual(month)
  expect(getReportingRange('month', new Date('2024-02-15T00:00Z'))).toEqual({ start: '2024-02-01', end: '2024-02-29' })
  expect(getReportingRange('month', new Date('2026-12-31T10:00Z'))).toEqual({ start: '2026-12-01', end: '2026-12-31' })
  expect(getReportingRange('year', now)).toEqual({ start: '2026-01-01', end: '2026-12-31' })
  expect(getReportingRange('custom', now, month)).toEqual(month)
})

test('validates custom ranges and rejects missing, malformed, impossible or reversed dates', () => {
  expect(() => getReportingRange('custom', now)).toThrow('Choose a start and end date')
  for (const start of ['', 'invalid', '2026-2-01', '2026-02-30', '2026-13-01']) {
    expect(() => validateRange({ start, end: '2026-12-31' })).toThrow('Choose valid')
  }
  expect(() => validateRange({ start: '2026-11-30', end: '2026-11-01' })).toThrow('Start date')
  expect(() => validateRange({ start: '2026-11-01', end: '' })).toThrow()
  expect(() => getReportingRange('today', new Date('invalid'))).toThrow()
})

test('filters inclusively at both India day boundaries', () => {
  const transactions = [
    entry({ description: 'before', dateTime: '2026-11-28T18:29:59.999Z' }),
    entry({ description: 'start', dateTime: '2026-11-28T18:30:00Z' }),
    entry({ description: 'end', dateTime: '2026-11-29T18:29:59.999Z' }),
    entry({ description: 'after', dateTime: '2026-11-29T18:30:00Z' }),
  ]
  expect(filterTransactions(transactions, getReportingRange('today', now)).map(item => item.description)).toEqual(['start', 'end'])
})

test.each(['today', 'week', 'month', 'year', 'custom'] as const)('filters the %s period using India dates', period => {
  const range = getReportingRange(period, now, { start: '2026-11-28', end: '2026-11-29' })
  const transactions = [
    entry({ dateTime: `${range.start}T00:00:00+05:30` }),
    entry({ dateTime: `${range.end}T23:59:59+05:30` }),
    entry({ dateTime: '2025-01-01T00:00:00Z' }),
    entry({ dateTime: '2028-01-01T00:00:00Z' }),
  ]
  expect(filterTransactions(transactions, range)).toEqual(transactions.slice(0, 2))
})

test('empty data returns zero money, an undefined savings rate and zero-filled daily spending', () => {
  const result = calculateFinancials([], month, now)
  expect(result).toMatchObject({ totalIncomePaise: 0, totalExpensesPaise: 0, netSavingsPaise: 0, todayExpensesPaise: 0, savingsRate: null, categoryExpenses: [], recentTransactions: [] })
  expect(result.dailySpending).toHaveLength(30)
  expect(result.dailySpending[0]).toEqual({ date: '2026-11-01', amountPaise: 0 })
  expect(result.dailySpending[29]).toEqual({ date: '2026-11-30', amountPaise: 0 })
  expect(result.dailySpending.every(day => day.amountPaise === 0)).toBe(true)
})

test('calculates income, expenses, savings, rate, categories and daily totals in integer paise', () => {
  const transactions = [
    entry({ type: 'income', amountPaise: 10000 }),
    entry({ amountPaise: 101 }), entry({ amountPaise: 202 }),
    entry({ amountPaise: 303, category: 'Transport', dateTime: '2026-11-28T10:00Z' }),
    entry({ amountPaise: 400, category: 'Groceries', dateTime: '2026-11-28T10:00Z' }),
    entry({ amountPaise: 99999, dateTime: '2026-10-01T00:00Z' }),
  ]
  const untouched = JSON.stringify(transactions)
  const result = calculateFinancials(transactions, month, now)
  expect(result.totalIncomePaise).toBe(10000)
  expect(result.totalExpensesPaise).toBe(1006)
  expect(result.netSavingsPaise).toBe(8994)
  expect(result.savingsRate).toBeCloseTo(89.94)
  expect(result.todayExpensesPaise).toBe(303)
  expect(result.categoryExpenses).toEqual([{ category: 'Groceries', amountPaise: 400 }, { category: 'Food & Drink', amountPaise: 303 }, { category: 'Transport', amountPaise: 303 }])
  expect(result.dailySpending.find(day => day.date === '2026-11-28')?.amountPaise).toBe(703)
  expect(result.dailySpending.find(day => day.date === '2026-11-29')?.amountPaise).toBe(303)
  expect(JSON.stringify(transactions)).toBe(untouched)
  expect(calculateFinancials(transactions, month, now)).toEqual(result)
})

test('handles zero income, income-only data, break-even and negative savings without clamping', () => {
  const expense = entry({ amountPaise: 200 })
  const income = entry({ type: 'income', amountPaise: 100 })
  expect(calculateFinancials([expense], month, now)).toMatchObject({ netSavingsPaise: -200, savingsRate: null })
  expect(calculateFinancials([income], month, now)).toMatchObject({ netSavingsPaise: 100, savingsRate: 100 })
  expect(calculateFinancials([income, expense], month, now)).toMatchObject({ netSavingsPaise: -100, savingsRate: -100 })
  expect(calculateFinancials([income, { ...expense, amountPaise: 100 }], month, now)).toMatchObject({ netSavingsPaise: 0, savingsRate: 0 })
})

test('today expenses are independent of the report period and exclude income', () => {
  const result = calculateFinancials([entry({ amountPaise: 101 }), entry({ type: 'income', amountPaise: 500 }), entry({ amountPaise: 999, dateTime: '2026-11-28T18:29:59Z' })], { start: '2026-10-01', end: '2026-10-31' }, now)
  expect(result.totalExpensesPaise).toBe(0)
  expect(result.todayExpensesPaise).toBe(101)
})

test('daily trend includes leap days and sorts across month boundaries', () => {
  expect(calculateFinancials([], { start: '2024-02-28', end: '2024-03-01' }, now).dailySpending.map(day => day.date)).toEqual(['2024-02-28', '2024-02-29', '2024-03-01'])
})

test('recent transactions are limited to five, sorted by timestamp with latest additions first for ties', () => {
  const transactions = Array.from({ length: 7 }, (_, index) => entry({ description: String(index) }))
  const later = entry({ description: 'Later', dateTime: '2026-11-30T00:00Z' })
  expect(calculateFinancials([...transactions, later], month, now).recentTransactions.map(item => item.description)).toEqual(['Later', '6', '5', '4', '3'])
})

test('rejects unsafe sums and invalid monetary inputs rather than rounding them', () => {
  expect(() => calculateFinancials([entry({ amountPaise: Number.MAX_SAFE_INTEGER }), entry()], month, now)).toThrow('supported amount range')
  for (const amountPaise of [-1, 1.5]) expect(() => calculateFinancials([entry({ amountPaise })], month, now)).toThrow()
})
