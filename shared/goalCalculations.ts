import { goalSchema, type Contribution, type Goal } from './index.ts'
export { goalSchema, contributionSchema, type Contribution, type Goal } from './index.ts'
import { type Transaction } from './index.ts'
import { filterTransactions, getReportingRange, reportingDate, validateRange } from './financialCalculations.ts'
import {contributionValue} from './planning.ts'
import {calculateCurrentBudget} from './budgetCalculations.ts'

export function goalDateRange(period: Goal['period'], startDate: string, endDate: string) {
  validateRange({ start: startDate, end: startDate })
  if (period === 'custom') return validateRange({ start: startDate, end: endDate })
  return getReportingRange(period==='weekly'?'week':period === 'monthly' ? 'month' : 'year', new Date(`${startDate}T12:00:00Z`))
}

export function calculateGoalProgress(goal: Goal, contributions: readonly Contribution[], transactions: readonly Transaction[], now: Date) {
  goalSchema.parse(goal)
  if(goal.type==='spending'&&goal.budget){const budgetPeriod=calculateCurrentBudget(goal,transactions,now);return {...budgetPeriod,budgetPeriod}}
  const matchingContributions = contributions.filter(item => item.goalId === goal.id && item.date >= goal.startDate && item.date <= goal.endDate)
  const matchingExpenses = goal.type === 'spending' ? filterTransactions(transactions, { start: goal.startDate, end: goal.endDate }).filter(item => item.type === 'expense' && (goal.category === null || item.category === goal.category)) : []
  const amounts = goal.type === 'savings' ? matchingContributions.map(contributionValue) : matchingExpenses.map(item => item.amountPaise * (item.refundOf ? -1 : 1))
  let total = 0n
  amounts.forEach(amount => {
    if (!Number.isSafeInteger(amount)) throw new RangeError('Invalid progress amount.')
    total += BigInt(amount)
  })
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < -BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Goal progress exceeds the supported amount range.')
  const currentPaise = Number(total)
  if(!Number.isSafeInteger(goal.targetPaise-currentPaise))throw new RangeError('Goal remaining amount exceeds the supported amount range.')
  const today = reportingDate(now)
  const daysRemaining = Math.max(0, Math.round((Date.parse(`${goal.endDate}T00:00Z`) - Date.parse(`${today}T00:00Z`)) / 86_400_000))
  return {
    currentPaise,
    remainingPaise: Math.max(0, goal.targetPaise - currentPaise),
    excessPaise: Math.max(0, currentPaise - goal.targetPaise),
    percentage: (currentPaise / goal.targetPaise) * 100,
    daysRemaining,
    hasEnded: today > goal.endDate,
    hasStarted: today >= goal.startDate,
    matchingCount: goal.type === 'savings' ? matchingContributions.length : matchingExpenses.length,
  }
}
