import { guestRequest } from './guestApi'
import { z } from 'zod'
import { transactionSchema, type Transaction } from './transactionModel'

const recordsSchema = z.array(transactionSchema).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate transaction IDs.')
export const transactionsChangedEvent = 'fintrk:transactions-changed'
let snapshot: Transaction[] = []
let ready = false
let readError = ''
let queue: Promise<unknown> = Promise.resolve()
let refreshing: Promise<Transaction[]> | null = null

export function loadTransactions(): Transaction[] {
  if (readError) throw new Error(readError)
  if (!ready) throw new Error('Loading transactions from the backend…')
  return snapshot.slice()
}
export function transactionsAreLoading() { return !ready && !readError }
export function clearTransactionSnapshot() { publish([]) }
export function invalidateTransactions() { snapshot = []; ready = false; readError = ''; window.dispatchEvent(new Event(transactionsChangedEvent)) }
function publish(records: unknown) {
  snapshot = recordsSchema.parse(records)
  ready = true; readError = ''
  window.dispatchEvent(new Event(transactionsChangedEvent))
  return snapshot.slice()
}
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = queue.then(operation, operation)
  queue = result.catch(() => undefined)
  return result
}
async function request(path = '', init: RequestInit = {}) {
  return recordsSchema.parse(await guestRequest('/transactions'+path, init))
}
export function refreshTransactions() {
  if (refreshing) return refreshing
  refreshing = serialize(async () => {
    try { return publish(await request()) }
    catch (error) {
      snapshot = []; ready = false
      readError = 'Unable to load transactions from the backend. Check the server and retry.'
      window.dispatchEvent(new Event(transactionsChangedEvent))
      throw error
    }
  }).finally(() => { refreshing = null })
  return refreshing
}
export function subscribeToTransactions(onChange: () => void) {
  const refresh = () => { void refreshTransactions().catch(() => undefined) }
  window.addEventListener(transactionsChangedEvent, onChange)
  window.addEventListener('focus', refresh)
  refresh()
  return () => { window.removeEventListener(transactionsChangedEvent, onChange); window.removeEventListener('focus', refresh) }
}
export function saveTransaction(transaction: Transaction) {
  const validated = transactionSchema.parse(transaction)
  return serialize(async () => {
    if (!ready || readError) publish(await request())
    const existing = snapshot.some(item => item.id === validated.id)
    const { id, ...patch } = validated
    return publish(await request(existing ? `/${id}` : '', { method: existing ? 'PATCH' : 'POST', body: JSON.stringify(existing ? patch : validated) }))
  })
}
export function saveTransactions(batch: Transaction[], importLocal = false) {
  const validated = recordsSchema.min(1).max(500).parse(batch)
  return serialize(async () => {
    if (!ready || readError) publish(await request())
    return publish(await request('/batch', { method: 'POST', headers: { 'Idempotency-Key': validated[0].id }, body: JSON.stringify({ transactions: validated, ...(importLocal ? { importLocal: true } : {}) }) }))
  })
}
export function deleteTransaction(id: string) {
  z.string().uuid().parse(id)
  return serialize(async () => publish(await request(`/${id}`, { method: 'DELETE' })))
}
export function readLocalTransactions(): Transaction[] {
  const value = localStorage.getItem('fintrk.transactions')
  return value === null ? [] : recordsSchema.parse(JSON.parse(value))
}
export async function importLocalTransactions() {
  const local = readLocalTransactions()
  if (!local.length) throw new Error('No local transactions to import.')
  await saveTransactions(local, true)
  localStorage.removeItem('fintrk.transactions')
  window.dispatchEvent(new Event(transactionsChangedEvent))
}
