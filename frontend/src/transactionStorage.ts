import {offlineAccount, enqueueOperation, cachedAccountValue} from './offlineStorage'
import { type ConversationConfirmation, type MutationCondition, mutationConditionSchema, confirmedUpdateSchema, confirmedDeleteSchema } from '@fintrk/transactions'
import { guestRequest } from './guestApi'
import { z } from 'zod'
import { transactionSchema, type Transaction } from './transactionModel'

const recordsSchema = z.array(transactionSchema).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate transaction IDs.')
export const transactionsChangedEvent = 'fintrk:transactions-changed'
let snapshot: Transaction[] = []
let ready = false
let readError = ''
let generation=0
let queue: Promise<unknown> = Promise.resolve()
let refreshing: Promise<Transaction[]> | null = null

export function loadTransactions(): Transaction[] {
  if (readError) throw new Error(readError)
  if (!ready) throw new Error('Loading transactions from the backend…')
  return snapshot.slice()
}
export function transactionsAreLoading() { return !ready && !readError }
export function clearTransactionSnapshot() { publish([]) }
export function invalidateTransactions() { generation++;refreshing=null;snapshot = []; ready = false; readError = ''; window.dispatchEvent(new Event(transactionsChangedEvent)) }
function publish(records: unknown) {
  snapshot = recordsSchema.parse(records)
  ready = true; readError = ''
  window.dispatchEvent(new Event(transactionsChangedEvent))
  return snapshot.slice()
}
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const scope=offlineAccount()?.id
  const run=()=>{if(scope!==offlineAccount()?.id)throw new Error('The active account changed.');return operation()}
  const result = queue.then(run, run)
  queue = result.catch(() => undefined)
  return result
}
async function request(path = '', init: RequestInit = {}) {
  return recordsSchema.parse(await guestRequest('/transactions'+path, init))
}
export function refreshTransactions() {
  if (refreshing) return refreshing
  const epoch=generation
  const current=serialize(async () => {
    try { const records=await request();if(epoch!==generation)throw new Error('The active account changed.');return publish(records) }
    catch (error) {
      if(epoch!==generation)throw error
      snapshot = []; ready = false
      readError = 'Unable to load transactions from the backend. Check the server and retry.'
      window.dispatchEvent(new Event(transactionsChangedEvent))
      throw error
    }
  }).finally(() => { if(refreshing===current)refreshing = null })
  refreshing=current
  return current
}
export function subscribeToTransactions(onChange: () => void) {
  const refresh = () => { void refreshTransactions().catch(() => undefined) }
  window.addEventListener(transactionsChangedEvent, onChange)
  const synchronized=()=>{const id=offlineAccount()?.id;if(id)void cachedAccountValue('transactions',id).then(records=>{if(offlineAccount()?.id===id && records)publish(records)}).catch(()=>undefined)}
  window.addEventListener('fintrk:offline-synchronized',synchronized)
  window.addEventListener('focus', refresh)
  refresh()
  return () => { window.removeEventListener(transactionsChangedEvent, onChange); window.removeEventListener('focus', refresh);window.removeEventListener('fintrk:offline-synchronized',synchronized) }
}
export function saveTransaction(transaction: Transaction, condition?: MutationCondition) {
  const validated = transactionSchema.parse(transaction)
  if(offlineAccount()&&!condition)return serialize(async()=>{
    if(!ready||readError)publish(await request())
    const existing=snapshot.find(item=>item.id===validated.id)
    const {id,...patch}=validated
    return publish(await enqueueOperation(existing?{operationId:crypto.randomUUID(),kind:'update',id,patch}:{operationId:crypto.randomUUID(),kind:'create',transaction:validated}))
  })
  if (condition) {
    const { id, source: _source, ...patch } = validated
    const body = confirmedUpdateSchema.parse({ ...mutationConditionSchema.parse(condition), patch, confirmation:'UPDATE_TRANSACTION' })
    if (body.expected.id !== id) throw new Error('The confirmation does not match this transaction.')
    return serialize(async () => publish(await request(`/${id}`, { method:'PATCH', body:JSON.stringify(body) })))
  }
  return serialize(async () => {
    if (!ready || readError) publish(await request())
    const existing = snapshot.some(item => item.id === validated.id)
    const { id, ...patch } = validated
    return publish(await request(existing ? `/${id}` : '', { method: existing ? 'PATCH' : 'POST', body: JSON.stringify(existing ? patch : validated) }))
  })
}
export function saveTransactions(batch: Transaction[], importLocal = false, conversation?:ConversationConfirmation) {
  const validated = recordsSchema.min(1).max(500).parse(batch)
  return serialize(async () => {
    if (!ready || readError) publish(await request())
    return publish(await request('/batch', { method: 'POST', headers: { 'Idempotency-Key': validated[0].id }, body: JSON.stringify({ transactions: validated, ...(importLocal ? { importLocal: true } : {}),...(conversation?{conversation}:{}) }) }))
  })
}
export function deleteTransaction(id: string, condition?: MutationCondition, resolveRefunds = false) {
  z.string().uuid().parse(id)
  if(offlineAccount()&&!condition)return serialize(async()=>{
    if(!ready||readError)publish(await request())
    const expected=snapshot.find(item=>item.id===id)
    if(!expected)throw new Error('This record no longer exists. Review your transactions.')
    return publish(await enqueueOperation({operationId:crypto.randomUUID(),kind:'delete',id,expected,resolveRefunds,...(resolveRefunds?{expectedRefunds:snapshot.filter(item=>item.refundOf===id)}:{})}))
  })
  const body = condition ? confirmedDeleteSchema.parse({ ...condition, confirmation:'DELETE_TRANSACTION' }) : undefined
  if (body && body.expected.id !== id) throw new Error('The confirmation does not match this transaction.')
  return serialize(async () => publish(await request(`/${id}`, { method:'DELETE', ...((body || resolveRefunds) ? {body:JSON.stringify({...body,...(resolveRefunds?{resolveRefunds:true}:{})})} : {}) })))
}
export function loadDeletedTransactions() {return request('/deleted')}
export function restoreTransaction(id:string) {
  z.string().uuid().parse(id)
  return serialize(async()=>publish(await request(`/${id}/restore`,{method:'POST',body:JSON.stringify({confirmation:'RESTORE_TRANSACTION'})})))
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
