import { vi } from 'vitest'
import type { Transaction } from '../transactionModel'
import { defaultProfile, type Profile, type GoalState } from '@fintrk/transactions'

// Browser API boundary fixture. Real SQLite, cookies and atomicity are tested in backend integration tests.
export const transactionApi = { records: [] as Transaction[], failReads: false, failWrites: false, requests: new Map<string, string>() }
export const guestDataApi = { goals: { goals: [],contributions: [] } as GoalState, profile: { ...defaultProfile } as Profile, failGoalReads: false,failGoalWrites: false,failProfileReads: false,failProfileWrites: false,failReset: false }
type DataSnapshot = { transactions: Transaction[]; goals: GoalState; profile: Profile }
export const authenticationApi = { enabled: false,user: null as { id: string; email: string } | null,canMigrateGuest: false,fail: false,failDelete: false,guest: null as DataSnapshot | null,account: null as DataSnapshot | null }
function snapshot(): DataSnapshot { return structuredClone({ transactions: transactionApi.records,goals: guestDataApi.goals,profile: guestDataApi.profile }) }
function restore(value: DataSnapshot | null) { transactionApi.records = value?.transactions ?? []; guestDataApi.goals = value?.goals ?? { goals: [],contributions: [] }; guestDataApi.profile = value?.profile ?? { ...defaultProfile }; transactionApi.requests.clear() }
export const authenticationRequest = vi.fn(async (url: string,options: RequestInit = {}) => {
  const response = (data: unknown,status = 200) => new Response(JSON.stringify(data),{ status })
  if (authenticationApi.fail) return response({ error: 'Account service unavailable' },503)
  const body = options.body ? JSON.parse(String(options.body)) : null
  if (url.endsWith('/session')) return response({ enabled: authenticationApi.enabled,user: authenticationApi.user,canMigrateGuest: authenticationApi.canMigrateGuest })
  if (url.endsWith('/code') || url.endsWith('/delete-code')) return response({ sent: true })
  if (url.endsWith('/verify')) {
    if (body.code === '000000') return response({ error: 'Invalid sign-in code' },401)
    authenticationApi.guest = snapshot(); restore(authenticationApi.account)
    authenticationApi.user = { id: 'a11ce123-1234-4234-8234-123456789abc',email: body.email }
    authenticationApi.canMigrateGuest = true
    return response({ user: authenticationApi.user })
  }
  if (url.endsWith('/sign-out')) { authenticationApi.account = snapshot(); restore(authenticationApi.guest); authenticationApi.user = null; authenticationApi.canMigrateGuest = false; return response({ signedOut: true,revoked: true }) }
  if (url.endsWith('/migrate-guest')) {
    const source = authenticationApi.guest
    if (source) {
      for (const item of source.transactions) if (!transactionApi.records.some(record => record.id === item.id)) transactionApi.records.push(item)
      for (const item of source.goals.goals) if (!guestDataApi.goals.goals.some(goal => goal.id === item.id)) guestDataApi.goals.goals.push(item)
      for (const item of source.goals.contributions) if (!guestDataApi.goals.contributions.some(contribution => contribution.id === item.id)) guestDataApi.goals.contributions.push(item)
      if (!guestDataApi.profile.displayName) guestDataApi.profile = source.profile
    }
    authenticationApi.guest = null; authenticationApi.canMigrateGuest = false
    return response({ migrated: true })
  }
  if (url.endsWith('/account') && options.method === 'DELETE') {
    if (authenticationApi.failDelete || body.code === '000000') return response({ error: 'Account deletion could not be verified' },401)
    authenticationApi.account = null; restore(authenticationApi.guest); authenticationApi.user = null; authenticationApi.canMigrateGuest = false
    return response({ deleted: true })
  }
  return response({ error: 'Unknown auth fixture route' },404)
})
export const guestDataRequest = vi.fn(async (url: string, options: RequestInit = {}) => {
  const method = options.method ?? 'GET'
  const response = (data: unknown,status = 200) => new Response(JSON.stringify(data),{ status })
  const body = options.body ? JSON.parse(String(options.body)) : null
  if (url === '/api/profile') {
    if (method === 'GET' ? guestDataApi.failProfileReads : guestDataApi.failProfileWrites) return response({ error: 'Test profile API unavailable' },503)
    if (method === 'PATCH') guestDataApi.profile = { ...guestDataApi.profile,...body }
    return response(guestDataApi.profile)
  }
  if (url === '/api/guest/reset') {
    if (guestDataApi.failReset) return response({ error: 'Test reset unavailable' },503)
    if (body?.confirmation !== 'RESET_GUEST_DATA') return response({ error: 'Confirmation required' },400)
    guestDataApi.goals = { goals: [],contributions: [] }; guestDataApi.profile = { ...defaultProfile }
    transactionApi.records = []; transactionApi.requests.clear()
    return response({ reset: true })
  }
  if (method === 'GET' ? guestDataApi.failGoalReads : guestDataApi.failGoalWrites) return response({ error: 'Test goal API unavailable' },503)
  const id = url.split('/')[3]
  if (method === 'POST' && url.endsWith('/contributions')) {
    const goal = guestDataApi.goals.goals.find(goal => goal.id === id)
    if (!goal || goal.type !== 'savings') return response({ error: 'Contributions can only be added to a savings goal.' },409)
    if (body.date < goal.startDate || body.date > goal.endDate) return response({ error: 'Choose a contribution date within the goal period.' },409)
    if (!guestDataApi.goals.contributions.some(item => item.id === body.id)) guestDataApi.goals.contributions.push(body)
  } else if (method === 'POST') {
    const existing = guestDataApi.goals.goals.find(item => item.id === body.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(body)) return response({ error: 'Goal conflict' },409)
    if (!existing) guestDataApi.goals.goals.push(body)
  }
  if (method === 'PATCH') {
    if (body.type === 'spending' && guestDataApi.goals.contributions.some(item => item.goalId === id)) return response({ error: 'A goal with contributions must remain a savings goal.' },409)
    guestDataApi.goals.goals = guestDataApi.goals.goals.map(item => item.id === id ? { ...item,...body } : item)
  }
  if (method === 'DELETE') {
    guestDataApi.goals.goals = guestDataApi.goals.goals.filter(item => item.id !== id)
    guestDataApi.goals.contributions = guestDataApi.goals.contributions.filter(item => item.goalId !== id)
  }
  return response(guestDataApi.goals)
})
export const transactionRequest = vi.fn(async (_url: string, options: RequestInit = {}) => {
  const method = options.method ?? 'GET'
  const respond = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
  if ((method === 'GET' && transactionApi.failReads) || (method !== 'GET' && transactionApi.failWrites)) return respond({ error: 'Test backend unavailable' }, 503)
  const body = options.body ? JSON.parse(String(options.body)) : null
  const id = _url.split('/')[3]
  if (method === 'POST') {
    const batch = id === 'batch' ? body.transactions : [body]
    const key = id === 'batch' ? body.importLocal ? 'import' : `batch:${new Headers(options.headers).get('Idempotency-Key')}` : `single:${body.id}`
    const hash = JSON.stringify(batch)
    const previous = transactionApi.requests.get(key)
    if (previous && previous !== hash) return respond({ error: 'Conflicting retry' }, 409)
    if (!previous) {
      for (const item of batch) {
        const existing = transactionApi.records.find(record => record.id === item.id)
        if (existing && JSON.stringify(existing) !== JSON.stringify(item)) return respond({ error: 'Conflicting ID' }, 409)
      }
      transactionApi.records.push(...batch.filter((item: Transaction) => !transactionApi.records.some(record => record.id === item.id)))
      transactionApi.requests.set(key, hash)
    }
  }
  if (method === 'PATCH') transactionApi.records = transactionApi.records.map(item => item.id === id ? { ...item, ...body } : item)
  if (method === 'DELETE') transactionApi.records = transactionApi.records.filter(item => item.id !== id)
  return respond(transactionApi.records)
})
export function withTransactionApi(fallback: typeof fetch): typeof fetch {
  return ((url, options) => String(url).startsWith('/api/auth/') ? authenticationRequest(String(url),options) : String(url).startsWith('/api/transactions') ? transactionRequest(String(url), options) : /^\/api\/(goals|profile|guest\/reset)(\/|$)/.test(String(url)) ? guestDataRequest(String(url),options) : fallback(url, options)) as typeof fetch
}
