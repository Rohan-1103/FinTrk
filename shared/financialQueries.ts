import {contributionValue} from './planning.ts'
import type { FinancialQuery, FinancialAnswer, Transaction, GoalState } from './index.ts'
import { calculateFinancials, filterTransactions, getReportingRange, reportingDate, validateRange, type ReportingRange } from './financialCalculations.ts'
import { calculateGoalProgress } from './goalCalculations.ts'
import {calculateBudgetHistory,calculateCurrentBudget} from './budgetCalculations.ts'

const day = 86_400_000
function shift(date: string, days: number) { return new Date(Date.parse(`${date}T00:00:00Z`) + days * day).toISOString().slice(0, 10) }
export function resolveQueryRange(time: FinancialQuery['time'], now: Date,weekStart=1): ReportingRange {
  if (time.period === 'custom') {
    if (!time.start || !time.end) throw new RangeError('Choose valid start and end dates.')
    const range = validateRange({ start: time.start, end: time.end })
    if (Date.parse(range.end) - Date.parse(range.start) > 3660 * day) throw new RangeError('Choose a range of at most ten years.')
    return range
  }
  if (time.start !== null || time.end !== null) throw new RangeError('Use custom for explicit dates.')
  const today = reportingDate(now)
  if (time.period === 'yesterday') return { start: shift(today, -1), end: shift(today, -1) }
  const period = time.period === 'today' ? 'today' : time.period.endsWith('week') ? 'week' : time.period.endsWith('month') ? 'month' : 'year'
  const current = getReportingRange(period, now,undefined,weekStart)
  return time.period.startsWith('last_') ? getReportingRange(period, new Date(`${shift(current.start, -1)}T12:00:00Z`),undefined,weekStart) : current
}
export function previousQueryRange(query: FinancialQuery, range: ReportingRange, now: Date,weekStart=1) {
  if (query.comparison) return resolveQueryRange(query.comparison, now,weekStart)
  const period = query.time.period
  if (period.endsWith('month') || period.endsWith('year') || period.endsWith('week')) {
    return getReportingRange(period.endsWith('month') ? 'month' : period.endsWith('year') ? 'year' : 'week', new Date(`${shift(range.start, -1)}T12:00:00Z`),undefined,weekStart)
  }
  const length = Math.round((Date.parse(range.end) - Date.parse(range.start)) / day) + 1
  return { start: shift(range.start, -length), end: shift(range.start, -1) }
}
export function calculateQuery(query: FinancialQuery, records: readonly Transaction[], goals: GoalState, now: Date,weekStart=1): FinancialAnswer {
  const range = resolveQueryRange(query.time, now,weekStart)
  if (query.comparison && !query.compare) throw new RangeError('Request a comparison to use a second period.')
  let message: FinancialAnswer['message'] = 'ok'
  const evaluate = (selectedRange: ReportingRange): FinancialAnswer['current'] => {
    let transactions = filterTransactions(records, selectedRange).filter(item => (!query.category || item.category === query.category) && (!query.paymentMethod || item.paymentMethod === query.paymentMethod))
    const expenseOnly = ['expenditure', 'category_expenditure', 'payment_expenditure', 'highest_expense', 'average_daily_expenditure'].includes(query.metric)
    if (expenseOnly) transactions = transactions.filter(item => item.type === 'expense')
    if (query.metric === 'income') transactions = transactions.filter(item => item.type === 'income' && !item.refundOf)
    const result: FinancialAnswer['current'] = { value: null, unit: 'paise', transactions, contributions: [], breakdown: [], progress: null }
    if (query.metric === 'remaining_budget' || query.metric === 'goal_progress') {
      const candidates = goals.goals.filter(goal => goal.type === (query.metric === 'remaining_budget' ? 'spending' : 'savings') && (!query.goalName || goal.name.toLocaleLowerCase() === query.goalName.toLocaleLowerCase()) && (!query.category || goal.category === query.category) && (goal.budget?calculateBudgetHistory(goal,records,now).some(period=>period.startDate<=selectedRange.end&&period.endDate>=selectedRange.start):goal.startDate <= selectedRange.end && goal.endDate >= selectedRange.start))
      if (candidates.length !== 1) { message = candidates.length ? 'ambiguous_goal' : 'unavailable_goal'; return { ...result, transactions: [] } }
      // Goals represent their entire configured period, just as on the Goals dashboard.
      const goal = candidates[0]
      if (query.paymentMethod) throw new RangeError('Goal progress uses all payment methods.')
      const matches=goal.budget?calculateBudgetHistory(goal,records,now).filter(period=>period.startDate<=selectedRange.end&&period.endDate>=selectedRange.start):[]
      const currentBudget=goal.budget?calculateCurrentBudget(goal,records,now):null
      const selectedBudget=currentBudget&&reportingDate(now)>=selectedRange.start&&reportingDate(now)<=selectedRange.end?currentBudget:matches.length===1?matches[0]:null
      if(goal.budget&&!selectedBudget)throw new RangeError('Choose one budget period for a historical budget query.')
      const progress = selectedBudget??calculateGoalProgress(goal, goals.contributions, records, now)
      result.transactions = selectedBudget?selectedBudget.transactions:goal.type === 'spending' ? filterTransactions(records, { start: goal.startDate, end: goal.endDate }).filter(item => item.type === 'expense' && (!goal.category || goal.category === item.category)) : []
      result.contributions = goal.type === 'savings' ? goals.contributions.filter(item => item.goalId === goal.id && item.date >= goal.startDate && item.date <= goal.endDate).map(item => ({ id:item.id,date:item.date,amountPaise:contributionValue(item) })) : []
      result.progress = { name: goal.name, currentPaise: progress.currentPaise, targetPaise: selectedBudget?.availablePaise??goal.targetPaise, percentage: progress.percentage, excessPaise: progress.excessPaise }
      result.value = query.metric === 'remaining_budget' ? progress.remainingPaise : progress.currentPaise
      return result
    }
    const financials = calculateFinancials(transactions, selectedRange, now)
    switch (query.metric) {
      case 'income': result.value = financials.totalIncomePaise; break
      case 'expenditure': case 'category_expenditure': case 'payment_expenditure': result.value = financials.totalExpensesPaise; break
      case 'net_savings': result.value = financials.netSavingsPaise; break
      case 'savings_rate': result.value = financials.savingsRate; result.unit = 'percent'; break
      case 'transaction_count': result.value = transactions.length; result.unit = 'count'; break
      case 'highest_expense': {
        transactions = transactions.filter(item => !item.refundOf)
        result.value = transactions.length ? transactions.reduce((max, item) => Math.max(max, item.amountPaise), 0) : null
        result.transactions = transactions.filter(item => item.amountPaise === result.value)
        break
      }
      case 'average_daily_expenditure': {
        const days = Math.round((Date.parse(selectedRange.end) - Date.parse(selectedRange.start)) / day) + 1
        result.value = Math.round(financials.totalExpensesPaise / days); break
      }
    }
    if (query.metric === 'category_expenditure') result.breakdown = financials.categoryExpenses.map(item => ({ label: item.category, amountPaise: item.amountPaise }))
    if (query.metric === 'payment_expenditure') {
      const labels = [...new Set(transactions.map(item => item.paymentMethod))]
      result.breakdown = labels.map(label => ({ label, amountPaise: calculateFinancials(transactions.filter(item => item.paymentMethod === label), selectedRange, now).totalExpensesPaise })).sort((a,b) => b.amountPaise - a.amountPaise)
    }
    return result
  }
  const current = evaluate(range)
  const currentMessage = message
  let previous: FinancialAnswer['previous'] = null
  if (query.compare) {
    const previousRange = previousQueryRange(query, range, now,weekStart)
    const result = evaluate(previousRange)
    const difference = current.value === null || result.value === null ? null : current.value - result.value
    if (difference !== null && current.unit !== 'percent' && !Number.isSafeInteger(difference)) throw new RangeError('Comparison exceeds the supported amount range.')
    previous = { range: previousRange, result, difference, changePercent: difference === null || result.value === null || result.value === 0 ? null : difference / Math.abs(result.value) * 100 }
  }
  message = currentMessage
  if (message === 'ok' && !current.transactions.length && !current.progress) message = 'empty'
  return { query, range, current, previous, message }
}
