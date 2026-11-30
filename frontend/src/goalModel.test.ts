import { expect, test } from 'vitest'
import { calculateGoalProgress, goalDateRange, goalSchema, contributionSchema, type Goal, type Contribution } from './goalModel'
import type { Transaction } from './transactionModel'

const goal: Goal = { id: crypto.randomUUID(), name: 'Emergency fund', type: 'savings', targetPaise: 100000, period: 'monthly', startDate: '2026-11-01', endDate: '2026-11-30', category: null }
const now = new Date('2026-11-29T10:00Z')
const contribution = (overrides: Partial<Contribution> = {}): Contribution => ({ id: crypto.randomUUID(), goalId: goal.id, amountPaise: 25000, date: '2026-11-29', ...overrides })
const transaction = (overrides: Partial<Transaction> = {}): Transaction => ({ id: crypto.randomUUID(), type: 'expense', amountPaise: 10000, category: 'Food & Drink', description: 'Test expense', paymentMethod: 'UPI', dateTime: '2026-11-29T10:00Z', source: 'manual', ...overrides })

test('validates savings/spending goals and monthly, yearly and custom calendar ranges', () => {
  expect(goalSchema.safeParse(goal).success).toBe(true)
  expect(goalSchema.safeParse({ ...goal, type: 'spending', category: 'Transport' }).success).toBe(true)
  expect(goalDateRange('monthly', '2024-02-20', '')).toEqual({ start: '2024-02-01', end: '2024-02-29' })
  expect(goalDateRange('yearly', '2026-11-29', '')).toEqual({ start: '2026-01-01', end: '2026-12-31' })
  expect(goalDateRange('custom', '2026-11-29', '2026-11-29')).toEqual({ start: '2026-11-29', end: '2026-11-29' })
  expect(goalSchema.safeParse({ ...goal, period: 'yearly', startDate: '2026-01-01', endDate: '2026-12-31' }).success).toBe(true)
  expect(goalSchema.safeParse({ ...goal, period: 'custom', startDate: '2026-11-15' }).success).toBe(true)
})

test.each([
  { name: ' ' }, { targetPaise: 0 }, { targetPaise: -1 }, { targetPaise: 1.5 }, { targetPaise: Number.MAX_SAFE_INTEGER + 1 },
  { startDate: '2026-02-30' }, { endDate: '2026-10-31' }, { startDate: '2026-11-02' },
  { period: 'yearly' }, { category: 'Transport' }, { type: 'other' }, { id: 'bad' },
])('rejects invalid goal fields %j', invalid => {
  expect(goalSchema.safeParse({ ...goal, ...invalid }).success).toBe(false)
})

test('contribution validation requires a UUID, positive safe integer paise and valid date', () => {
  expect(contributionSchema.safeParse(contribution()).success).toBe(true)
  for (const invalid of [{ goalId: 'bad' }, { amountPaise: 0 }, { amountPaise: 1.2 }, { date: '2026-02-30' }]) expect(contributionSchema.safeParse(contribution(invalid)).success).toBe(false)
})

test('savings progress counts only matching contributions within the goal dates, never transactions', () => {
  const result = calculateGoalProgress(goal, [contribution(), contribution({ amountPaise: 10001, date: '2026-11-01' }), contribution({ date: '2026-10-31' }), contribution({ goalId: crypto.randomUUID() })], [transaction({ type: 'income', amountPaise: 999999 }), transaction()], now)
  expect(result).toMatchObject({ currentPaise: 35001, remainingPaise: 64999, excessPaise: 0, matchingCount: 2, daysRemaining: 1, hasEnded: false, hasStarted: true })
  expect(result.percentage).toBeCloseTo(35.001)
})

test('spending limits count only matching expenses and use inclusive India date boundaries', () => {
  const spending: Goal = { ...goal, type: 'spending', category: 'Food & Drink', period: 'custom', startDate: '2026-11-29', endDate: '2026-11-29' }
  const result = calculateGoalProgress(spending, [contribution({ amountPaise: 999999 })], [
    transaction({ dateTime: '2026-11-28T18:30:00Z', amountPaise: 101 }),
    transaction({ dateTime: '2026-11-29T18:29:59.999Z', amountPaise: 202 }),
    transaction({ dateTime: '2026-11-28T18:29:59.999Z' }),
    transaction({ dateTime: '2026-11-29T18:30:00Z' }),
    transaction({ category: 'Transport' }), transaction({ type: 'income' }),
  ], now)
  expect(result.currentPaise).toBe(303)
  expect(result.matchingCount).toBe(2)
  expect(result.daysRemaining).toBe(0)
})

test('an uncategorized spending limit includes all expense categories and excludes income', () => {
  expect(calculateGoalProgress({ ...goal, type: 'spending' }, [], [transaction(), transaction({ category: 'Transport', amountPaise: 25001 }), transaction({ type: 'income' })], now).currentPaise).toBe(35001)
})

test('handles empty progress, target completion, overfunding and overspending without hiding excess', () => {
  expect(calculateGoalProgress(goal, [], [], now)).toMatchObject({ currentPaise: 0, remainingPaise: 100000, percentage: 0, matchingCount: 0 })
  expect(calculateGoalProgress(goal, [contribution({ amountPaise: 100000 })], [], now)).toMatchObject({ remainingPaise: 0, percentage: 100, excessPaise: 0 })
  expect(calculateGoalProgress(goal, [contribution({ amountPaise: 125000 })], [], now)).toMatchObject({ remainingPaise: 0, percentage: 125, excessPaise: 25000 })
  expect(calculateGoalProgress({ ...goal, type: 'spending' }, [], [transaction({ amountPaise: 125000 })], now)).toMatchObject({ remainingPaise: 0, percentage: 125, excessPaise: 25000 })
})

test('days remaining and start/end states follow India midnight', () => {
  expect(calculateGoalProgress(goal, [], [], new Date('2026-11-29T18:30Z'))).toMatchObject({ daysRemaining: 0, hasEnded: false })
  expect(calculateGoalProgress(goal, [], [], new Date('2026-11-30T18:30Z'))).toMatchObject({ daysRemaining: 0, hasEnded: true })
  expect(calculateGoalProgress(goal, [], [], new Date('2026-10-30T18:30Z'))).toMatchObject({ hasStarted: false, daysRemaining: 30 })
})

test('unsafe cumulative amounts are rejected instead of rounded', () => {
  expect(() => calculateGoalProgress(goal, [contribution({ amountPaise: Number.MAX_SAFE_INTEGER }), contribution()], [], now)).toThrow('supported amount range')
})
