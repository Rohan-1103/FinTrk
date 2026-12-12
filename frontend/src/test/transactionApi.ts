import {createFinancialReport,reportPeriodSchema} from '@fintrk/transactions/reports'
import {defaultNotificationPreferences,notificationPreferencesSchema,evaluateAlerts,mergeAlerts,type NotificationState} from '@fintrk/transactions/notifications'
import {recurringChangeSchema,generateRecurring,changeRecurringDraft,prepareRecurringCreation,validateRecurringRule,type RecurringState} from '@fintrk/transactions/recurring'
import { vi } from 'vitest'
import type { Transaction } from '../transactionModel'
import { defaultProfile, type Profile, type GoalState } from '@fintrk/transactions'
import {createBudgetGoal,updateBudgetGoal,materializeBudget,renewBudgetGoal} from '@fintrk/transactions/budgetCalculations'

// Browser API boundary fixture. Real SQLite, cookies and atomicity are tested in backend integration tests.
export const notificationApi={state:{preferences:structuredClone(defaultNotificationPreferences),items:[]} as NotificationState}
export const recurringApi={state:{rules:[],occurrences:[],hasMore:false} as RecurringState}
export const transactionApi = { records: [] as Transaction[], failReads: false, failWrites: false, requests: new Map<string, string>() }
export const guestDataApi = { goals: { goals: [],contributions: [] } as GoalState, profile: { ...defaultProfile } as Profile, failGoalReads: false,failGoalWrites: false,failProfileReads: false,failProfileWrites: false,failReset: false }
type DataSnapshot = { transactions: Transaction[]; goals: GoalState; profile: Profile;recurring?:RecurringState;notifications?:NotificationState }
export const authenticationApi = { enabled: false,user: null as { id: string; email: string } | null,canMigrateGuest: false,fail: false,failDelete: false,guest: null as DataSnapshot | null,account: null as DataSnapshot | null }
function snapshot(): DataSnapshot { return structuredClone({ transactions: transactionApi.records,goals: guestDataApi.goals,profile: guestDataApi.profile,recurring:recurringApi.state,notifications:notificationApi.state }) }
function restore(value: DataSnapshot | null) { notificationApi.state=value?.notifications??{preferences:structuredClone(defaultNotificationPreferences),items:[]}; recurringApi.state=value?.recurring??{rules:[],occurrences:[],hasMore:false}; transactionApi.records = value?.transactions ?? []; guestDataApi.goals = value?.goals ?? { goals: [],contributions: [] }; guestDataApi.profile = value?.profile ?? { ...defaultProfile }; transactionApi.requests.clear() }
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
      if(source.recurring){for(const rule of source.recurring.rules)if(!recurringApi.state.rules.some(item=>item.id===rule.id))recurringApi.state.rules.push(rule);for(const occurrence of source.recurring.occurrences)if(!recurringApi.state.occurrences.some(item=>item.ruleId===occurrence.ruleId&&item.dueDate===occurrence.dueDate))recurringApi.state.occurrences.push(occurrence)}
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
    notificationApi.state={preferences:structuredClone(defaultNotificationPreferences),items:[]};recurringApi.state={rules:[],occurrences:[],hasMore:false}
    transactionApi.records = []; transactionApi.requests.clear()
    return response({ reset: true })
  }
  if (method === 'GET' ? guestDataApi.failGoalReads : guestDataApi.failGoalWrites) return response({ error: 'Test goal API unavailable' },503)
  const id = url.split('/')[3]
  if (method === 'POST' && url.endsWith('/renew')) {
    const key=`budget-renew:${body.requestId}`
    if(!transactionApi.requests.has(key)){
      const index=guestDataApi.goals.goals.findIndex(goal=>goal.id===id)
      if(index<0)return response({error:'Budget not found'},404)
      guestDataApi.goals.goals[index]=renewBudgetGoal(guestDataApi.goals.goals[index],new Date())
      transactionApi.requests.set(key,id)
    }
  } else if (method === 'POST' && url.endsWith('/contributions')) {
    const goal = guestDataApi.goals.goals.find(goal => goal.id === id)
    if (!goal || goal.type !== 'savings') return response({ error: 'Contributions can only be added to a savings goal.' },409)
    if (body.date < goal.startDate || body.date > goal.endDate) return response({ error: 'Choose a contribution date within the goal period.' },409)
    if (!guestDataApi.goals.contributions.some(item => item.id === body.id)) guestDataApi.goals.contributions.push(body)
  } else if (method === 'POST') {
    const existing = guestDataApi.goals.goals.find(item => item.id === body.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(body)) return response({ error: 'Goal conflict' },409)
    if (!existing) guestDataApi.goals.goals.push(createBudgetGoal(body,new Date()))
  }
  if (method === 'PATCH') {
    if (body.type === 'spending' && guestDataApi.goals.contributions.some(item => item.goalId === id)) return response({ error: 'A goal with contributions must remain a savings goal.' },409)
    guestDataApi.goals.goals = guestDataApi.goals.goals.map(item => item.id === id ? updateBudgetGoal(item,body,new Date()) : item)
  }
  if (method === 'DELETE') {
    guestDataApi.goals.goals = guestDataApi.goals.goals.filter(item => item.id !== id)
    guestDataApi.goals.contributions = guestDataApi.goals.contributions.filter(item => item.goalId !== id)
  }
  guestDataApi.goals.goals=guestDataApi.goals.goals.map(goal=>materializeBudget(goal,new Date()))
  return response(guestDataApi.goals)
})
export const transactionRequest = vi.fn(async (_url: string, options: RequestInit = {}) => {
  const method = options.method ?? 'GET'
  const respond = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
  if ((method === 'GET' && transactionApi.failReads) || (method !== 'GET' && transactionApi.failWrites)) return respond({ error: 'Test backend unavailable' }, 503)
  const body = options.body ? JSON.parse(String(options.body)) : null
  const id = _url.split('/')[3]
  const active=()=>transactionApi.records.filter(item=>!item.deletedAt)
  if(method==='GET' && id==='deleted')return respond(transactionApi.records.filter(item=>item.deletedAt&&Date.now()<Date.parse(item.deletedAt)+30*86400000))
  if(method==='POST' && _url.endsWith('/restore')){
    const item=transactionApi.records.find(item=>item.id===id)
    if(!item?.deletedAt)return respond({error:'Deleted transaction not found'},404)
    delete item.deletedAt
    return respond(active())
  }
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
  if ((method === 'PATCH' || method === 'DELETE') && body?.expected) {
    const key = `mutation:${body.requestId}`
    const hash = JSON.stringify({method,id,body})
    const previous = transactionApi.requests.get(key)
    if (previous && previous !== hash) return respond({error:'Conflicting confirmation'},409)
    if (previous) return respond(active())
    const existing = transactionApi.records.find(item => item.id === id)
    if (!existing) return respond({error:'Transaction was deleted'},404)
    if (Object.keys(body.expected).some(field => existing[field as keyof Transaction] !== body.expected[field])) return respond({error:'Transaction has changed'},409)
    transactionApi.requests.set(key,hash)
  }
  if (method === 'PATCH') transactionApi.records = transactionApi.records.map(item => item.id === id ? { ...item, ...(body?.patch ?? body) } : item)
  if (method === 'DELETE') transactionApi.records = transactionApi.records.map(item=>item.id===id||body?.resolveRefunds&&item.refundOf===id?{...item,deletedAt:new Date().toISOString()}:item)
  return respond(active())
})
export const recurringRequest=vi.fn(async(url:string,options:RequestInit={})=>{
 const canonical=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item)
 const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status})
 try{
 if(url.endsWith('/sync')){const generated=generateRecurring(recurringApi.state,new Date());for(const item of generated.changes)recurringApi.state.rules=recurringApi.state.rules.map(rule=>rule.id===item.rule.id?item.rule:rule);recurringApi.state.occurrences.push(...generated.occurrences);recurringApi.state.hasMore=generated.hasMore}
 else if(url.endsWith('/change')){
  const change=recurringChangeSchema.parse(JSON.parse(String(options.body))),key=`recurring:${change.requestId}`,hash=JSON.stringify(change),receipt=transactionApi.requests.get(key)
  if(receipt&&receipt!==hash)return response({error:'Conflicting recurring retry'},409)
  if(!receipt){
   if(change.operation==='rule'){const before=recurringApi.state.rules.find(rule=>rule.id===change.rule.id)??null;if(canonical(before)!==canonical(change.expected))return response({error:'Recurring rule changed'},409);const rule=validateRecurringRule(change.rule,before,recurringApi.state.occurrences.some(item=>item.ruleId===change.rule.id));const plan=change.history?prepareRecurringCreation(rule,change.history,new Date(),transactionApi.records.find(item=>item.id===rule.sourceTransactionId)):null;if(before)recurringApi.state.rules=recurringApi.state.rules.map(item=>item.id===rule.id?rule:item);else recurringApi.state.rules.push(plan?.rule??rule);if(plan){transactionApi.records.push(...plan.records);recurringApi.state.occurrences.push(...plan.occurrences)}}
   else{const index=recurringApi.state.occurrences.findIndex(item=>item.ruleId===change.expected.ruleId&&item.dueDate===change.expected.dueDate);if(index<0||canonical(recurringApi.state.occurrences[index])!==canonical(change.expected))return response({error:'Recurring draft changed'},409);const after=changeRecurringDraft(change,new Date());if(change.operation==='confirm')transactionApi.records.push(after.draft);recurringApi.state.occurrences[index]=after}
   transactionApi.requests.set(key,hash)
  }
 }
 return response(recurringApi.state)
 }catch(error){return response({error:error instanceof Error?error.message:'Invalid recurring input'},400)}
})
export const notificationRequest=vi.fn(async(url:string,options:RequestInit={})=>{
 const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status})
 const body=options.body?JSON.parse(String(options.body)):null
 if(url.endsWith('/preferences')){if(JSON.stringify(body.expected)!==JSON.stringify(notificationApi.state.preferences))return response({error:'Settings changed. Reload.'},409);notificationApi.state.preferences=notificationPreferencesSchema.parse(body.preferences)}
 if(url.endsWith('/evaluate')||url.endsWith('/preferences'))notificationApi.state.items=mergeAlerts(notificationApi.state.items,evaluateAlerts({records:transactionApi.records,goals:guestDataApi.goals,recurring:recurringApi.state,preferences:notificationApi.state.preferences},new Date()),new Date())
 if(url.endsWith('/state')){const item=notificationApi.state.items.find(item=>item.key===body.key);if(!item)return response({error:'Not found'},404);const claimed=body.action==='claim'&&!item.browserClaimed&&item.active&&item.state==='unread'&&notificationApi.state.preferences.browserDelivery;if(body.action==='claim'){if(claimed)item.browserClaimed=true}else item.state=body.action==='dismiss'?'dismissed':body.action;return response({state:notificationApi.state,claimed})}
 return response(notificationApi.state)
})
export const reportRequest=vi.fn(async(_url:string,options:RequestInit={})=>{
 if(transactionApi.failReads)return new Response(JSON.stringify({error:'Reports unavailable'}),{status:503})
 try{return new Response(JSON.stringify(createFinancialReport(transactionApi.records,reportPeriodSchema.parse(JSON.parse(String(options.body))),new Date())),{status:200})}catch{return new Response(JSON.stringify({error:'Choose a valid report period.'}),{status:400})}
})
export const defaultSheetsStatus={configured:false,authenticated:false,connected:false,googleEmail:null as string|null,spreadsheetId:null as string|null,missing:false,creationPending:false,creationUncertain:false,uncertain:false,reconnectRequired:false,lastExportAt:null as string|null,lastExportCount:null as number|null,retryAfter:0}
export const sheetsApi={configured:false,fail:false,records:new Map<string,typeof defaultSheetsStatus>()}
export const sheetsRequest=vi.fn(async(url:string,options:RequestInit={})=>{
 if(sheetsApi.fail)return new Response(JSON.stringify({error:'Google Sheets action failed.'}),{status:503})
 const user=authenticationApi.user,state=user?(sheetsApi.records.get(user.id)??{...defaultSheetsStatus,authenticated:true}):{...defaultSheetsStatus},body=options.body?JSON.parse(String(options.body)):null
 if(url.endsWith('/connect'))return new Response(JSON.stringify({url:'https://accounts.google.com/o/oauth2/v2/auth?client_id=local-fixture&scope=openid+email'}))
 if(url.endsWith('/finish'))Object.assign(state,{connected:true,googleEmail:'rohangoswami1134@gmail.com',spreadsheetId:'fixtureWorkbook'})
 if(url.endsWith('/update')){if(body?.confirmation!=='UPDATE_GOOGLE_SHEET')return new Response('{}',{status:400});state.lastExportAt=new Date().toISOString();state.lastExportCount=transactionApi.records.filter(item=>!item.deletedAt&&Date.parse(item.dateTime)<=Date.now()).length}
 if(url.endsWith('/disconnect')){state.connected=false;state.reconnectRequired=false}
 if(url.endsWith('/replace')){state.spreadsheetId='replacementWorkbook';state.missing=false;state.creationUncertain=false;state.creationPending=false}
 if(user)sheetsApi.records.set(user.id,state)
 return new Response(JSON.stringify({...state,configured:sheetsApi.configured}))
})
export function withTransactionApi(fallback: typeof fetch): typeof fetch {
  return ((url, options) => String(url).startsWith('/api/sheets')?sheetsRequest(String(url),options):String(url).startsWith('/api/reports')?reportRequest(String(url),options):String(url).startsWith('/api/recurring')?recurringRequest(String(url),options):String(url).startsWith('/api/auth/') ? authenticationRequest(String(url),options) : String(url).startsWith('/api/notifications')?notificationRequest(String(url),options):String(url).startsWith('/api/transactions') ? transactionRequest(String(url), options) : /^\/api\/(goals|profile|guest\/reset)(\/|$)/.test(String(url)) ? guestDataRequest(String(url),options) : fallback(url, options)) as typeof fetch
}
