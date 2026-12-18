import type { Transaction } from './index.ts'

export type DatePeriod = 'today' | 'week' | 'month' | 'year' | 'custom'
export type ReportingRange = { start: string; end: string }
const dayMilliseconds = 86_400_000
const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })

export function reportingDate(date: Date | string): string {
  const parts = indiaDate.formatToParts(new Date(date))
  const part = (type: string) => parts.find(item => item.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

function parseDay(value: string): Date {
  const date = new Date(`${value}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RangeError('Choose valid start and end dates.')
  }
  return date
}

function shiftDay(value: string, days: number): string {
  return new Date(parseDay(value).getTime() + days * dayMilliseconds).toISOString().slice(0, 10)
}

export function validateRange(range: ReportingRange): ReportingRange {
  parseDay(range.start)
  parseDay(range.end)
  if (range.start > range.end) throw new RangeError('Start date must be on or before end date.')
  return range
}

export function getReportingRange(period: DatePeriod, now: Date, custom?: ReportingRange,weekStart=1): ReportingRange {
  const today = reportingDate(now)
  switch (period) {
    case 'today': return { start: today, end: today }
    case 'week': {
      if(!Number.isInteger(weekStart)||weekStart<0||weekStart>6)throw new RangeError('Choose a valid week start.')
      const start = shiftDay(today, -((parseDay(today).getUTCDay() - weekStart + 7) % 7))
      return { start, end: shiftDay(start, 6) }
    }
    case 'month': {
      const start = `${today.slice(0, 7)}-01`
      const nextMonth = parseDay(start)
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
      return { start, end: shiftDay(nextMonth.toISOString().slice(0, 10), -1) }
    }
    case 'year': return { start: `${today.slice(0, 4)}-01-01`, end: `${today.slice(0, 4)}-12-31` }
    case 'custom':
      if (!custom) throw new RangeError('Choose a start and end date.')
      return validateRange(custom)
  }
}

export function filterTransactions(transactions: readonly Transaction[], range: ReportingRange): Transaction[] {
  validateRange(range)
  return transactions.filter(transaction => {
    const date = reportingDate(transaction.dateTime)
    return !transaction.deletedAt && date >= range.start && date <= range.end
  })
}

function addPaise(total: number, amount: number): number {
  const result = total + amount
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(result)) throw new RangeError('Transaction totals exceed the supported amount range.')
  return result
}

export function calculateFinancials(transactions: readonly Transaction[], range: ReportingRange, now: Date) {
  if(transactions.some(item=>!item.deletedAt && (!Number.isSafeInteger(item.amountPaise)||item.amountPaise<=0)))throw new RangeError('Invalid transaction amount.')
  const selected = filterTransactions(transactions, range)
  const today = reportingDate(now)
  let totalIncomePaise = 0
  let totalExpensesPaise = 0
  let todayExpensesPaise = 0
  const categoryTotals = new Map<string, number>()
  const dailyTotals = new Map<string, number>()
  for (const transaction of transactions) {
    if (!transaction.deletedAt && transaction.type === 'expense' && reportingDate(transaction.dateTime) === today) {
      todayExpensesPaise = addPaise(todayExpensesPaise, transaction.amountPaise * (transaction.refundOf ? -1 : 1))
    }
  }
  for (const transaction of selected) {
    if (transaction.type === 'income' && !transaction.refundOf) {
      totalIncomePaise = addPaise(totalIncomePaise, transaction.amountPaise)
    } else {
      const expense = transaction.amountPaise * (transaction.refundOf ? -1 : 1)
      totalExpensesPaise = addPaise(totalExpensesPaise, expense)
      categoryTotals.set(transaction.category, addPaise(categoryTotals.get(transaction.category) ?? 0, expense))
      const date = reportingDate(transaction.dateTime)
      dailyTotals.set(date, addPaise(dailyTotals.get(date) ?? 0, expense))
    }
  }
  const netSavingsPaise = totalIncomePaise - totalExpensesPaise
  if(!Number.isSafeInteger(netSavingsPaise))throw new RangeError('Transaction totals exceed the supported amount range.')
  const dailySpending: { date: string; amountPaise: number }[] = []
  for (let date = range.start; date <= range.end; date = shiftDay(date, 1)) {
    dailySpending.push({ date, amountPaise: dailyTotals.get(date) ?? 0 })
    if (date === range.end) break
  }
  return {
    totalIncomePaise, totalExpensesPaise, netSavingsPaise, todayExpensesPaise,
    savingsRate: totalIncomePaise === 0 ? null : (netSavingsPaise / totalIncomePaise) * 100,
    categoryExpenses: Array.from(categoryTotals, ([category, amountPaise]) => ({ category, amountPaise }))
      .sort((a, b) => b.amountPaise - a.amountPaise || a.category.localeCompare(b.category, 'en-IN')),
    dailySpending,
    recentTransactions: [...selected].reverse().sort((a, b) => Date.parse(b.dateTime) - Date.parse(a.dateTime)).slice(0, 5),
  }
}
