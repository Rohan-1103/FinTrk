import {contributionValue} from '@fintrk/transactions/planning'
import type { Transaction } from './transactionModel'
import { reportingDate } from './financialCalculations'
import { calculateGoalProgress, type Contribution, type Goal } from './goalModel'

export type GoalStatus = 'active' | 'approaching-limit' | 'completed' | 'expired' | 'exceeded-limit'
export const goalStatusLabels: Record<GoalStatus, string> = { active: 'Active','approaching-limit':'Approaching limit', completed: 'Completed', expired: 'Expired', 'exceeded-limit': 'Exceeded limit' }

export function calculateGoalAnalytics(goal: Goal, contributions: readonly Contribution[], transactions: readonly Transaction[], now: Date) {
  const progress = calculateGoalProgress(goal, contributions, transactions, now)
  let status: GoalStatus
  if(goal.archivedOn)status='expired'
  else if (goal.type === 'savings') status = progress.remainingPaise === 0 ? 'completed' : progress.hasEnded ? 'expired' : 'active'
  else status = 'budgetPeriod' in progress ? progress.budgetPeriod.status : progress.excessPaise > 0 ? 'exceeded-limit' : progress.hasEnded ? 'completed' : progress.percentage>=80?'approaching-limit':'active'

  let requiredDailyPaise: number | null = null
  let savingDays = 0
  if (goal.type === 'savings') {
    if (progress.remainingPaise === 0) requiredDailyPaise = 0
    else if (!progress.hasEnded) {
      const today = reportingDate(now)
      const firstDay = today < goal.startDate ? goal.startDate : today
      savingDays = Math.round((Date.parse(`${goal.endDate}T00:00Z`) - Date.parse(`${firstDay}T00:00Z`)) / 86_400_000) + 1
      const days = BigInt(savingDays)
      requiredDailyPaise = Number((BigInt(progress.remainingPaise) + days - 1n) / days)
    }
  }
  return { ...progress, status, requiredDailyPaise, savingDays }
}

function sumPaise(amounts: readonly number[]) {
  const total = amounts.reduce((sum, amount) => sum + BigInt(amount), 0n)
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Allocated savings exceed the supported amount range.')
  return Number(total)
}

export function calculateGoalOverview(goals: readonly Goal[], contributions: readonly Contribution[], transactions: readonly Transaction[], now: Date) {
  const items = goals.filter(goal=>!goal.budget?.archivedOn&&!goal.archivedOn).map(goal => ({ goal, ...calculateGoalAnalytics(goal, contributions, transactions, now) }))
  const savings = items.filter(item => item.goal.type === 'savings')
  const allocations = savings.filter(item => item.currentPaise > 0).map(item => ({ id: item.goal.id, name: item.goal.name, amountPaise: item.currentPaise }))
    .sort((a, b) => b.amountPaise - a.amountPaise || a.name.localeCompare(b.name, 'en-IN') || a.id.localeCompare(b.id))
  const savingsById = new Map(savings.map(item => [item.goal.id, item.goal]))
  const daily = new Map<string, number[]>()
  for (const contribution of contributions) {
    const goal = savingsById.get(contribution.goalId)
    if (goal && contribution.date >= goal.startDate && contribution.date <= goal.endDate) {
      daily.set(contribution.date, [...(daily.get(contribution.date) ?? []), contributionValue(contribution)])
    }
  }
  return {
    activeSavingsCount: savings.filter(item => item.status === 'active').length,
    totalAllocatedPaise: sumPaise(savings.map(item => item.currentPaise)),
    completedCount: items.filter(item => item.status === 'completed').length,
    allocations,
    contributionTrend: Array.from(daily, ([date, amounts]) => ({ date, amountPaise: sumPaise(amounts) })).sort((a, b) => a.date.localeCompare(b.date)),
    spendingLimits: items.filter(item => item.goal.type === 'spending').map(item => ({ id: item.goal.id, name: item.goal.name, targetPaise: 'budgetPeriod' in item ? item.budgetPeriod.availablePaise : item.goal.targetPaise, currentPaise: item.currentPaise, remainingPaise: item.remainingPaise, excessPaise: item.excessPaise, percentage: item.percentage, status: item.status })),
  }
}
