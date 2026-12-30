import type {Transaction} from './index.ts'
import {reportingDate, validateRange} from './financialCalculations.ts'
import {instantReportingDate, legacyLedger} from './ledger.ts'

export const recoveryMilliseconds = 30 * 24 * 60 * 60 * 1000
export function recoverable(transaction: Transaction, now = Date.now()) {
  return Boolean(transaction.deletedAt && now < Date.parse(transaction.deletedAt) + recoveryMilliseconds)
}
// Refunds keep the expense category but carry the opposite cash-flow sign.
export function expenditurePaise(transaction: Transaction) {
  return transaction.deletedAt || transaction.type !== 'expense' ? 0 : transaction.amountPaise * (transaction.refundOf ? -1 : 1)
}
export function summarizeTransactions(records: readonly Transaction[]) {
  let income=0n, expense=0n
  for(const item of records){if(item.deletedAt)continue;if(item.type==='income'&&!item.refundOf)income+=BigInt(item.amountPaise);else expense+=BigInt(expenditurePaise(item))}
  if([income,expense,income-expense].some(value=>value>BigInt(Number.MAX_SAFE_INTEGER)||value< -BigInt(Number.MAX_SAFE_INTEGER)))throw new RangeError('Filtered totals exceed the supported amount range.')
  return {incomePaise:Number(income),expenditurePaise:Number(expense),netPaise:Number(income-expense)}
}
export type HistoryFilters = {
  search?: string; type?: string; category?: string; paymentMethod?: string; tags?: string[];
  start?: string; end?: string; sort?: 'date' | 'amount' | 'category'; direction?: 'asc' | 'desc';
}
export function selectTransactions(records: readonly Transaction[], filters: HistoryFilters = {}) {
  if (filters.start || filters.end) validateRange({start: filters.start || '0001-01-01', end: filters.end || '9999-12-31'})
  const query = filters.search?.trim().toLocaleLowerCase('en-IN') || ''
  const selected = records.filter(item => !item.deletedAt &&
    (!filters.type || filters.type === 'all' || (filters.type === 'refund' ? Boolean(item.refundOf) : filters.type === 'expense' ? item.type === 'expense' && !item.refundOf : item.type === filters.type)) &&
    (!filters.category || item.category === filters.category) && (!filters.paymentMethod || item.paymentMethod === filters.paymentMethod) &&
    (filters.tags || []).every(tag => item.tags?.includes(tag.trim().toLocaleLowerCase('en-IN'))) &&
    (!filters.start || reportingDate(item.dateTime) >= filters.start) && (!filters.end || reportingDate(item.dateTime) <= filters.end) &&
    `${item.description} ${item.category} ${item.paymentMethod} ${item.merchant || ''} ${item.notes || ''} ${(item.tags || []).join(' ')}`.toLocaleLowerCase('en-IN').includes(query))
  const direction = filters.direction === 'asc' ? 1 : -1
  return selected.reverse().sort((a,b) => direction * (filters.sort === 'amount' ? a.amountPaise - b.amountPaise : filters.sort === 'category' ? a.category.localeCompare(b.category, 'en-IN') : Date.parse(a.dateTime) - Date.parse(b.dateTime)))
}
export function historyPage(records: readonly Transaction[], filters: HistoryFilters, page = 1, pageSize = 25) {
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new RangeError('Invalid page.')
  const selected = selectTransactions(records, filters)
  return {items: selected.slice((page - 1) * pageSize, page * pageSize), total: selected.length, pages: Math.ceil(selected.length / pageSize)}
}

// Validate the entire owner-scoped prospective state within the repository's write transaction.
export function validateRefunds(records: readonly Transaction[], zone = legacyLedger.reportingTimeZone as string) {
  const totals = new Map<string,bigint>()
  const active = new Map(records.filter(item=>!item.deletedAt).map(item=>[item.id,item]))
  for (const item of records) {
    if (!item.refundOf || item.deletedAt) continue
    const original = active.get(item.refundOf)
    if (!original || original.refundOf || original.type !== 'expense' || item.type !== 'expense' || original.id === item.id) throw new Error('Refunds must link to an active original expense belonging to this user.')
    if (original.category !== item.category) throw new Error('Refund category must match the original expense.')
    if (instantReportingDate(item.dateTime, zone) < instantReportingDate(original.dateTime, zone)) throw new Error('A refund cannot precede its original expense reporting date.')
    const total = (totals.get(original.id) || 0n) + BigInt(item.amountPaise)
    if (total > BigInt(original.amountPaise)) throw new Error('Cumulative refunds cannot exceed the original expense.')
    totals.set(original.id,total)
  }
}
