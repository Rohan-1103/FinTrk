import {notificationActionSchema,notificationPreferencesSchema,notificationStateSchema,evaluateAlerts,mergeAlerts,type NotificationState} from '@fintrk/transactions/notifications'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {ledgerSettingsSchema} from '@fintrk/transactions/ledger'
import {recurringStateSchema,recurringChangeSchema,prepareRecurringCreation,generateRecurring,validateRecurringRule,changeRecurringDraft} from '@fintrk/transactions/recurring'
import type {RecurringState} from '@fintrk/transactions/recurring'
import { createHmac,createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { offlineOperationSchema, mutationConditionSchema, transactionSchema, goalSchema, goalStateSchema, contributionSchema, profileSchema } from '@fintrk/transactions'
import {createBudgetGoal,materializeBudget,updateBudgetGoal,renewBudgetGoal} from '@fintrk/transactions/budgetCalculations'
import {validatePlanMutation,validateAllocations} from '@fintrk/transactions/planning'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'
import { DatabaseInvalid, DatabaseSessionChanged, DatabaseUnavailable, type Repository } from './repository.ts'
import type { ServerConfig } from './config.ts'
import type {AIState} from './aiUsage.ts'
import { transactionActionState } from './transactionActions.ts'

const guestSchema = z.string().regex(/^[a-f0-9]{64}$/)
const transactionsSchema = z.array(transactionSchema)
const transactionPatch = transactionSchema.omit({ id: true }).partial().strict()
const goalPatch = z.object(goalSchema.shape).omit({ id: true }).partial().strict()
const uuid = z.string().uuid()

export function guestAccessToken(guest: string, secret: string, now = Date.now()) {
  guestSchema.parse(guest)
  const subject = `${guest.slice(0,8)}-${guest.slice(8,12)}-${guest.slice(12,16)}-${guest.slice(16,20)}-${guest.slice(20,32)}`
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'authenticated', aud: 'authenticated', iss: 'supabase', sub: subject, fintrk_guest: guest, iat: Math.floor(now/1000), exp: Math.floor(now/1000)+60 })}`
  return `${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`
}

export function accountOwner(userId: string) { return createHash('sha256').update(`account:${uuid.parse(userId)}`).digest('hex') }
export class LegacyLedgerUnavailable extends DatabaseConflict {
  constructor() { super('This ledger uses a different currency or reporting time zone. Use FinTrk on Android.') }
}
export function openCloudDatabase(config: ServerConfig, transport: typeof fetch = fetch, identity?: { userId: string; accessToken: string; sessionId?: string },clock:()=>Date=()=>new Date()): Repository {
  if (config.storageMode !== 'supabase' || !config.SUPABASE_URL || !config.SUPABASE_ANON_KEY || !config.SUPABASE_JWT_SECRET) throw new Error('Complete Supabase configuration is required.')
  async function aiUsage(operation:'read'|'save',revision=0,state:AIState={events:[]}){
    if(!config.SUPABASE_SERVICE_ROLE_KEY)throw new DatabaseUnavailable()
    const client=createClient(config.SUPABASE_URL!,config.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:transport}})
    const {data,error}=await client.rpc('fintrk_ai_usage',{p_operation:operation,p_revision:revision,p_state:state}).abortSignal(AbortSignal.timeout(10000))
    if(error)throw new DatabaseUnavailable()
    return data
  }
  async function execute(guest: string, operation: string, payload: unknown = {}, rpc = 'fintrk_execute') {
    guestSchema.parse(guest)
    if (identity && guest !== accountOwner(identity.userId)) throw new DatabaseUnavailable()
    const client = createClient(config.SUPABASE_URL!,config.SUPABASE_ANON_KEY!, {
      accessToken: async () => identity ? identity.accessToken : guestAccessToken(guest,config.SUPABASE_JWT_SECRET!),
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: transport },
    })
    try {
      const { data,error } = await client.rpc(rpc,{ p_operation: operation,p_payload: payload }).abortSignal(AbortSignal.timeout(10_000))
      if (error) {
        // Never relay provider details, SQL, project keys or tokens to the caller.
        if (error.code === 'PT404') throw new DatabaseNotFound('Record not found.')
        if (error.code === 'PT412') throw new LegacyLedgerUnavailable()
        if (error.code === 'PT409' || error.code === '23505') throw new DatabaseConflict('The record or retry conflicts with existing guest data. Check the goal period, contribution or request details.')
        if (error.code === '23514' || error.code.startsWith('22')) throw new DatabaseInvalid('Invalid record or update.')
        throw new DatabaseUnavailable()
      }
      return data as unknown
    } catch (error) {
      if (error instanceof DatabaseConflict || error instanceof DatabaseNotFound || error instanceof DatabaseInvalid) throw error
      throw new DatabaseUnavailable()
    }
  }
  function output<T>(schema: z.ZodType<T>, data: unknown): T {
    const result = schema.safeParse(data)
    if (!result.success) throw new DatabaseUnavailable()
    return result.data
  }
  async function nativeTransactionRpc(owner: string, rpc: string, payload: Record<string, unknown>) {
    if (!identity?.sessionId || owner !== accountOwner(identity.userId) || !config.SUPABASE_SERVICE_ROLE_KEY) {
      throw new DatabaseUnavailable()
    }
    const client = createClient(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: transport },
    })
    const { data, error } = await client.rpc(rpc, {
      p_user: identity.userId, p_session: identity.sessionId, ...payload,
    }).abortSignal(AbortSignal.timeout(10_000))
    if (error?.code === 'PT401') throw new DatabaseSessionChanged('Sign in to the original ledger account.')
    if (error?.code === 'PT404') throw new DatabaseNotFound('Transaction not found.')
    if (error?.code === 'PT409' || error?.code === '23505') throw new DatabaseConflict('The ledger or transaction changed.')
    if (error?.code === '23514' || error?.code.startsWith('22')) throw new DatabaseInvalid('Invalid transaction.')
    if (error) throw new DatabaseUnavailable()
    return data
  }
  function compute<T>(action:()=>T):T{try{return action()}catch(error){if(error instanceof RangeError)throw new DatabaseConflict(error.message);if(error instanceof z.ZodError)throw new DatabaseInvalid('Invalid goal or budget settings.');throw error}}
  async function budgetState(guest:string):Promise<import('@fintrk/transactions').GoalState>{
    for(let attempt=0;attempt<3;attempt++){
      const state=output(goalStateSchema,await execute(guest,'goalState'))
      const changes=state.goals.flatMap(previous=>{const goal=compute(()=>materializeBudget(previous,clock()));return JSON.stringify(previous)===JSON.stringify(goal)?[]:[{expected:previous,goal}]})
      if(!changes.length)return state
      try{return output(goalStateSchema,await execute(guest,'syncBudgets',{changes},'fintrk_budget'))}catch(error){if(!(error instanceof DatabaseConflict)||attempt===2)throw error}
    }
    throw new DatabaseConflict('Budget periods changed. Reload and retry.')
  }
  async function changeBudget(guest:string,id:string,patch:unknown,requestId?:string){
    for(let attempt=0;attempt<3;attempt++){
      const state=await budgetState(guest),previous=state.goals.find(goal=>goal.id===id)
      if(!previous)throw new DatabaseNotFound('Goal not found.')
      let goal:import('@fintrk/transactions').Goal
      try{goal=compute(()=>requestId?renewBudgetGoal(previous,clock()):updateBudgetGoal(previous,goalPatch.parse(patch),clock()));if(goal.type==='savings')compute(()=>validateAllocations(goal,state.contributions))}
      catch(error){if(requestId){const replay=await execute(guest,'renewalReceipt',{id,requestId},'fintrk_budget');if(replay)return output(goalStateSchema,replay)}throw error}
      try{return output(goalStateSchema,await execute(guest,requestId?'renewBudget':'updateGoal',{id,expected:previous,goal,...(requestId?{requestId}:{})},'fintrk_budget'))}catch(error){if(!(error instanceof DatabaseConflict)||attempt===2)throw error}
    }
    throw new DatabaseConflict('Budget changed. Reload and retry.')
  }
  const recurringState=async(guest:string)=>{const state=output(recurringStateSchema,await execute(guest,'state',{},'fintrk_recurring')),today=reportingDate(clock());return {...state,hasMore:state.rules.some(rule=>rule.status==='active'&&!!rule.nextDate&&rule.nextDate<=today)}}
  const notificationState=async(guest:string)=>output(notificationStateSchema,await execute(guest,'state',{},'fintrk_notifications'))
  const evaluateNotifications=async(guest:string):Promise<NotificationState>=>{
    await budgetState(guest)
    for(let attempt=0;attempt<3;attempt++){
      const snapshot=output(z.object({records:transactionsSchema,goals:goalStateSchema,recurring:recurringStateSchema,preferences:notificationPreferencesSchema,items:notificationStateSchema.shape.items}),await execute(guest,'snapshot',{},'fintrk_notifications'))
      const profile=output(profileSchema,await execute(guest,'getProfile'))
      const candidates=compute(()=>evaluateAlerts(snapshot,clock(),profile.personalization?.weekStart??1))
      // CAS compares all source records and the ledger under the owner's SQL lock.
      const items=mergeAlerts(snapshot.items,candidates,clock())
      try{return output(notificationStateSchema,await execute(guest,'evaluate',{expected:snapshot,items},'fintrk_notifications'))}catch(error){if(!(error instanceof DatabaseConflict)||attempt===2)throw error}
    }
    throw new DatabaseConflict('Financial records changed. Refresh notifications.')
  }
  return {
    storageMode: 'supabase',
    getLedgerSettings: async owner => output(ledgerSettingsSchema.nullable(),await execute(owner,'read',{},'fintrk_get_ledger')),
    manualLedgerTransactions: async (owner, change) => output(transactionsSchema,
      await nativeTransactionRpc(owner, 'fintrk_manual_ledger_transactions', { p_change: change ?? null })),
    manageTransactions: async (owner, input, ledger) => output(transactionActionState, ledger?.nativeAccount
      ? await nativeTransactionRpc(owner, 'fintrk_native_transaction_actions', { p_input: input ?? null })
      : await execute(owner, input ? 'apply' : 'read', input ?? {}, 'fintrk_transaction_actions')),
    configureLedgerSettings: async (owner,settings) => {
      if (!identity || owner!==accountOwner(identity.userId) || !config.SUPABASE_SERVICE_ROLE_KEY) throw new DatabaseUnavailable()
      const client=createClient(config.SUPABASE_URL!,config.SUPABASE_SERVICE_ROLE_KEY,{
        auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:transport},
      })
      const {data,error}=await client.rpc('fintrk_configure_ledger',{
        p_user:identity.userId,p_currency:settings.currency,p_digits:settings.minorUnitDigits,
        p_time_zone:settings.reportingTimeZone,
      }).abortSignal(AbortSignal.timeout(10000))
      if (error?.code==='PT409') throw new DatabaseConflict('This account already has ledger settings.')
      if (error?.code==='23514') throw new DatabaseInvalid('The ledger settings are invalid.')
      if (error) throw new DatabaseUnavailable()
      return output(ledgerSettingsSchema,data)
    },
    readAIUsage:async()=>await aiUsage('read') as {revision:number;state:AIState},
    saveAIUsage:async(revision,state)=>await aiUsage('save',revision,state) as boolean,
    getSheetsData:async guest=>output(z.string().nullable(),await execute(guest,'read',{},'fintrk_sheets')),
    acquireSheetsLease:async(guest,token,_now)=>output(z.string().nullable(),await execute(guest,'acquire',{token},'fintrk_sheets')),
    saveSheetsData:async(guest,token,data,_now)=>{output(z.literal(true),await execute(guest,'save',{token,data},'fintrk_sheets'))},
    releaseSheetsLease:async(guest,token)=>{output(z.literal(true),await execute(guest,'release',{token},'fintrk_sheets'))},
    notificationState,evaluateNotifications,
    saveNotificationPreferences:async(guest,expected,preferences)=>{await execute(guest,'preferences',{expected:notificationPreferencesSchema.parse(expected),preferences:notificationPreferencesSchema.parse(preferences)},'fintrk_notifications');return evaluateNotifications(guest)},
    changeNotification:async(guest,key,action)=>{
      const payload={key:z.string().min(1).max(200).parse(key),action:notificationActionSchema.parse(action)}
      const android=payload.action==='claimAndroid'
      return output(z.object({state:notificationStateSchema,claimed:z.boolean()}),
        await execute(guest,android?'claimAndroid':'change',payload,android?'fintrk_claim_android_alert':'fintrk_notifications'))
    },

    recurringState,
    syncRecurring:async(guest)=>{
      for(let attempt=0;attempt<3;attempt++){
        const state=await recurringState(guest),generation=compute(()=>generateRecurring(state,clock()))
        if(!generation.changes.length&&!generation.occurrences.length)return {...state,hasMore:generation.hasMore}
        try{const result=output(recurringStateSchema,await execute(guest,'sync',generation,'fintrk_recurring'));return {...result,hasMore:generation.hasMore}}catch(error){if(!(error instanceof DatabaseConflict)||attempt===2)throw error}
      }
      throw new DatabaseConflict('Recurring rules changed. Refresh before synchronizing.')
    },
    changeRecurring:async(guest,input)=>{
      const value=recurringChangeSchema.parse(input)
      if(value.operation==='rule'&&value.history){
        const replay=await execute(guest,'receipt',{input:value},'fintrk_recurring_review')
        if(replay)return output(recurringStateSchema,replay)
        if(value.expected)throw new DatabaseInvalid('Backfill choices apply only to new recurring rules.')
        const rule=compute(()=>validateRecurringRule(value.rule,null,false,!!value.rule.endDate&&value.rule.endDate<reportingDate(clock()))),records=rule.sourceTransactionId?output(transactionsSchema,await execute(guest,'list')):[]
        const source=records.find(record=>record.id===rule.sourceTransactionId)
        if(rule.sourceTransactionId&&!source)throw new DatabaseNotFound('Source transaction not found.')
        const plan=compute(()=>prepareRecurringCreation(rule,value.history!,clock(),source))
        return output(recurringStateSchema,await execute(guest,'apply',{input:value,plan},'fintrk_recurring_review'))
      }
      const state=await recurringState(guest)
      const after=compute(()=>value.operation==='rule'?validateRecurringRule(value.rule,value.expected,state.occurrences.some(item=>item.ruleId===value.rule.id)):changeRecurringDraft(value,clock()))
      return output(recurringStateSchema,await execute(guest,'change',{input:value,after},'fintrk_recurring'))
    },
    confirmPlan:async(guest,input,requestId)=>{
      const value=compute(()=>validatePlanMutation(input))
      // Compute managed period snapshots with the same engine used by ordinary goal edits.
      const after=value.after?compute(()=>value.before?updateBudgetGoal(value.before,value.after!,clock()):createBudgetGoal(value.after!,clock())):null
      return output(goalStateSchema,await execute(guest,'confirm',{requestId:uuid.parse(requestId),reviewed:value,mutation:{...value,after}},'fintrk_plan'))
    },
    forAccount: (userId,accessToken,sessionId) => openCloudDatabase(config,transport,{ userId,accessToken,sessionId },clock),
    close: () => {},
    hasGuest: async guest => output(z.boolean(),await execute(guest,'hasGuest')),
    createGuest: async guest => { output(z.literal(true),await execute(guest,'createGuest')) },
    syncOperation: async (guest, input, ledger) => {
      const operation = offlineOperationSchema.parse(input)
      return output(transactionsSchema, ledger?.nativeAccount
        ? await nativeTransactionRpc(guest, 'fintrk_native_offline', { p_input: operation })
        : await execute(guest, 'apply', operation, 'fintrk_offline'))
    },
    list: async guest => output(transactionsSchema,await execute(guest,'list')),
    listDeleted: async guest => output(transactionsSchema,await execute(guest,'listDeleted')),
    restore: async (guest,id) => output(transactionsSchema,await execute(guest,'restore',{id:uuid.parse(id)})),
    insertBatch: async (guest,records,key) => {
      const valid = transactionsSchema.min(1).max(500).refine(items => new Set(items.map(item => item.id)).size === items.length).parse(records)
      z.string().min(1).max(100).parse(key)
      return output(transactionsSchema,await execute(guest,'insertBatch',{ records: valid,key }))
    },
    update: async (guest,id,patch,condition) => output(transactionsSchema,await execute(guest,'update',{ id: uuid.parse(id),patch: transactionPatch.parse(patch),...(condition ? mutationConditionSchema.parse(condition) : {}) },condition ? 'fintrk_confirm_mutation' : 'fintrk_execute')),
    remove: async (guest,id,condition,resolveRefunds=false) => output(transactionsSchema,await execute(guest,'remove',{ id: uuid.parse(id),...(resolveRefunds?{resolveRefunds:true}:{}),...(condition ? mutationConditionSchema.parse(condition) : {}) },condition ? 'fintrk_confirm_mutation' : 'fintrk_execute')),
    goalState:budgetState,
    getGoal: async (guest,id) => {const goal=(await budgetState(guest)).goals.find(goal=>goal.id===uuid.parse(id));if(!goal)throw new DatabaseNotFound('Goal not found.');return goal},
    createGoal: async (guest,goal) => output(goalStateSchema,await execute(guest,'createGoal',{ goal: compute(()=>createBudgetGoal(goalSchema.parse(goal),clock())) },'fintrk_budget')),
    updateGoal: async (guest,id,patch) => changeBudget(guest,uuid.parse(id),patch),
    renewBudget: async(guest,id,requestId)=>{
      // Receipts must be checked before computing another future period on a retry.
      const replay=await execute(guest,'renewalReceipt',{id:uuid.parse(id),requestId:uuid.parse(requestId)},'fintrk_budget')
      return replay?output(goalStateSchema,replay):changeBudget(guest,id,{},requestId)
    },
    deleteGoal: async (guest,id) => output(goalStateSchema,await execute(guest,'deleteGoal',{ id: uuid.parse(id) },'fintrk_budget')),
    contribute: async (guest,contribution) => output(goalStateSchema,await execute(guest,'contribute',{ contribution: contributionSchema.parse(contribution) },'fintrk_plan')),
    getProfile: async guest => output(profileSchema,await execute(guest,'getProfile')),
    updateProfile: async (guest,patch) => output(profileSchema,await execute(guest,'updateProfile',{ patch: profileSchema.partial().parse(patch) },patch.appearance!==undefined||patch.personalization!==undefined?'fintrk_profile':'fintrk_execute')),
    resetGuest: async guest => { output(z.literal(true),await execute(guest,'resetGuest',{},'fintrk_notifications')) },
  }
}
