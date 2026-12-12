import { expect, test } from 'vitest'
import { calculateGoalAnalytics, calculateGoalOverview } from './goalAnalytics'
import type { Contribution, Goal } from './goalModel'
import type { Transaction } from './transactionModel'

const now = new Date('2026-11-29T10:00:00Z')
const goal = (overrides: Partial<Goal> = {}): Goal => ({ id: crypto.randomUUID(), name: 'Savings', type: 'savings', targetPaise: 10001, period: 'custom', startDate: '2026-11-01', endDate: '2026-11-30', category: null, ...overrides })
const contribution = (goalId: string, amountPaise: number, date = '2026-11-29'): Contribution => ({ id: crypto.randomUUID(), goalId, amountPaise, date })
const expense = (amountPaise: number, overrides: Partial<Transaction> = {}): Transaction => ({ id: crypto.randomUUID(), type: 'expense', amountPaise, description: 'Test expense', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: now.toISOString(), source: 'manual', ...overrides })

test('empty goal data has zero summary values and empty chart series', () => {
  expect(calculateGoalOverview([], [], [], now)).toEqual({ activeSavingsCount: 0, totalAllocatedPaise: 0, completedCount: 0, allocations: [], contributionTrend: [], spendingLimits: [] })
})

test('active savings require the unfunded remainder over today through the inclusive deadline', () => {
  const savings = goal()
  const result = calculateGoalAnalytics(savings, [contribution(savings.id, 1000)], [], now)
  expect(result).toMatchObject({ status: 'active', currentPaise: 1000, remainingPaise: 9001, savingDays: 2, requiredDailyPaise: 4501 })
})

test('the deadline day has one saving day rather than a division by zero', () => {
  const result = calculateGoalAnalytics(goal({ endDate: '2026-11-29' }), [], [], now)
  expect(result).toMatchObject({ status: 'active', daysRemaining: 0, savingDays: 1, requiredDailyPaise: 10001 })
})

test('completed savings require zero daily savings, including after expiry and above target', () => {
  const savings = goal({ endDate: '2026-11-28' })
  for (const amount of [10001, 15000]) {
    expect(calculateGoalAnalytics(savings, [contribution(savings.id, amount, '2026-11-28')], [], now)).toMatchObject({ status: 'completed', remainingPaise: 0, requiredDailyPaise: 0, savingDays: 0 })
  }
})

test('expired unfinished savings retain their remainder and have no achievable daily rate', () => {
  const result = calculateGoalAnalytics(goal({ endDate: '2026-11-28' }), [], [], now)
  expect(result).toMatchObject({ status: 'expired', remainingPaise: 10001, requiredDailyPaise: null, savingDays: 0 })
})

test('future savings stay active and use only dates within their upcoming goal period', () => {
  expect(calculateGoalAnalytics(goal({ startDate: '2026-12-01', endDate: '2026-12-03' }), [], [], now)).toMatchObject({ status: 'active', savingDays: 3, requiredDailyPaise: 3334, hasStarted: false })
})

test('required daily savings follows India midnight and leap-day boundaries', () => {
  const savings = goal()
  expect(calculateGoalAnalytics(savings, [], [], new Date('2026-11-29T18:29:59Z')).savingDays).toBe(2)
  expect(calculateGoalAnalytics(savings, [], [], new Date('2026-11-29T18:30:00Z')).savingDays).toBe(1)
  expect(calculateGoalAnalytics(savings, [], [], new Date('2026-11-30T18:30:00Z')).status).toBe('expired')
  expect(calculateGoalAnalytics(goal({ startDate: '2024-02-28', endDate: '2024-03-01' }), [], [], new Date('2024-02-28T10:00Z'))).toMatchObject({ savingDays: 3, requiredDailyPaise: 3334 })
})

test('ceil division remains exact at the safe-integer paise limit', () => {
  const result = calculateGoalAnalytics(goal({ targetPaise: Number.MAX_SAFE_INTEGER, startDate: '2026-11-29', endDate: '2026-12-01' }), [], [], now)
  const rate = BigInt(result.requiredDailyPaise!)
  expect(rate * 3n).toBeGreaterThanOrEqual(BigInt(Number.MAX_SAFE_INTEGER))
  expect((rate - 1n) * 3n).toBeLessThan(BigInt(Number.MAX_SAFE_INTEGER))
})

test('spending states approach the limit at 80%, exceed only above target and complete at period end', () => {
  const limit = goal({ type: 'spending', targetPaise: 10000 })
  expect(calculateGoalAnalytics(limit, [], [], now)).toMatchObject({ status: 'active', requiredDailyPaise: null, remainingPaise: 10000 })
  expect(calculateGoalAnalytics(limit, [], [expense(8000)], now).status).toBe('approaching-limit')
  expect(calculateGoalAnalytics(limit, [], [expense(10000)], now)).toMatchObject({ status: 'approaching-limit', percentage: 100, remainingPaise: 0 })
  expect(calculateGoalAnalytics(limit, [], [expense(10001)], now)).toMatchObject({ status: 'exceeded-limit', percentage: 100.01, remainingPaise: 0, excessPaise: 1 })
  expect(calculateGoalAnalytics(limit, [], [expense(10000)], new Date('2026-12-01T10:00Z')).status).toBe('completed')
  expect(calculateGoalAnalytics(limit, [], [expense(10001)], new Date('2026-12-01T10:00Z')).status).toBe('exceeded-limit')
})

test('summary counts states and allocated contributions rather than targets or transaction income', () => {
  const active = goal({ name: 'Active savings' })
  const future = goal({ name: 'Future', startDate: '2026-12-01', endDate: '2026-12-31' })
  const completed = goal({ name: 'Completed' })
  const expired = goal({ name: 'Expired', endDate: '2026-11-28' })
  const limit = goal({ name: 'Past limit', type: 'spending', endDate: '2026-11-28' })
  const contributions = [contribution(active.id, 1000), contribution(completed.id, 10001), contribution(expired.id, 500, '2026-11-28')]
  const result = calculateGoalOverview([active, future, completed, expired, limit], contributions, [expense(999999, { type: 'income' })], now)
  expect(result.activeSavingsCount).toBe(2)
  expect(result.completedCount).toBe(2)
  expect(result.totalAllocatedPaise).toBe(11501)
  expect(result.allocations.map(item => item.name)).toEqual(['Completed', 'Active savings', 'Expired'])
})

test('allocation and contribution trends exclude orphan, spending-goal and out-of-period contributions', () => {
  const first = goal({ name: 'First' })
  const second = goal({ name: 'Second' })
  const spending = goal({ type: 'spending' })
  const contributions = [
    contribution(first.id, 101, '2026-11-29'), contribution(second.id, 202, '2026-11-29'),
    contribution(first.id, 303, '2026-11-01'), contribution(second.id, 1, '2026-11-30'),
    contribution(first.id, 99999, '2026-10-31'), contribution(spending.id, 99999), contribution(crypto.randomUUID(), 99999),
  ]
  const result = calculateGoalOverview([first, second, spending], contributions, [], now)
  expect(result.totalAllocatedPaise).toBe(607)
  expect(result.allocations).toEqual([{ id: first.id, name: 'First', amountPaise: 404 }, { id: second.id, name: 'Second', amountPaise: 203 }])
  expect(result.contributionTrend).toEqual([{ date: '2026-11-01', amountPaise: 303 }, { date: '2026-11-29', amountPaise: 303 }, { date: '2026-11-30', amountPaise: 1 }])
})

test('zero contributions produce no pie slices or fake trend points but keep savings active', () => {
  const result = calculateGoalOverview([goal()], [], [], now)
  expect(result).toMatchObject({ activeSavingsCount: 1, totalAllocatedPaise: 0, completedCount: 0, allocations: [], contributionTrend: [] })
})

test('spending bar data uses matching expenses and preserves utilization above 100%', () => {
  const limit = goal({ type: 'spending', name: 'Food limit', category: 'Food & Drink', targetPaise: 10000 })
  const result = calculateGoalOverview([limit], [], [expense(12500), expense(99999, { category: 'Transport' }), expense(99999, { type: 'income' })], now)
  expect(result.spendingLimits).toEqual([{ id: limit.id, name: 'Food limit', targetPaise: 10000, currentPaise: 12500, remainingPaise: 0, excessPaise: 2500, percentage: 125, status: 'exceeded-limit' }])
})

test('new analytics are deterministic and do not mutate input data', () => {
  const savings = goal()
  const goals = Object.freeze([savings])
  const contributions = Object.freeze([contribution(savings.id, 303), contribution(savings.id, 101, '2026-11-01')])
  const transactions = Object.freeze([expense(1000)])
  const before = JSON.stringify({ goals, contributions, transactions })
  const result = calculateGoalOverview(goals, contributions, transactions, now)
  expect(calculateGoalOverview(goals, contributions, transactions, now)).toEqual(result)
  expect(JSON.stringify({ goals, contributions, transactions })).toBe(before)
})

test('unsafe combined allocations fail instead of rounding totals', () => {
  const first = goal({ targetPaise: Number.MAX_SAFE_INTEGER })
  const second = goal({ targetPaise: Number.MAX_SAFE_INTEGER })
  expect(() => calculateGoalOverview([first, second], [contribution(first.id, Number.MAX_SAFE_INTEGER), contribution(second.id, 1)], [], now)).toThrow('Allocated savings')
})
