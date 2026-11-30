import { createHmac,createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { transactionSchema, goalSchema, goalStateSchema, contributionSchema, profileSchema } from '@fintrk/transactions'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'
import { DatabaseInvalid, DatabaseUnavailable, type Repository } from './repository.ts'
import type { ServerConfig } from './config.ts'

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
export function openCloudDatabase(config: ServerConfig, transport: typeof fetch = fetch, identity?: { userId: string; accessToken: string }): Repository {
  if (config.storageMode !== 'supabase' || !config.SUPABASE_URL || !config.SUPABASE_ANON_KEY || !config.SUPABASE_JWT_SECRET) throw new Error('Complete Supabase configuration is required.')
  async function execute(guest: string, operation: string, payload: unknown = {}) {
    guestSchema.parse(guest)
    if (identity && guest !== accountOwner(identity.userId)) throw new DatabaseUnavailable()
    const client = createClient(config.SUPABASE_URL!,config.SUPABASE_ANON_KEY!, {
      accessToken: async () => identity ? identity.accessToken : guestAccessToken(guest,config.SUPABASE_JWT_SECRET!),
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: transport },
    })
    try {
      const { data,error } = await client.rpc('fintrk_execute',{ p_operation: operation,p_payload: payload }).abortSignal(AbortSignal.timeout(10_000))
      if (error) {
        // Never relay provider details, SQL, project keys or tokens to the caller.
        if (error.code === 'PT404') throw new DatabaseNotFound('Record not found.')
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
  return {
    storageMode: 'supabase',
    forAccount: (userId,accessToken) => openCloudDatabase(config,transport,{ userId,accessToken }),
    close: () => {},
    hasGuest: async guest => output(z.boolean(),await execute(guest,'hasGuest')),
    createGuest: async guest => { output(z.literal(true),await execute(guest,'createGuest')) },
    list: async guest => output(transactionsSchema,await execute(guest,'list')),
    insertBatch: async (guest,records,key) => {
      const valid = transactionsSchema.min(1).max(500).refine(items => new Set(items.map(item => item.id)).size === items.length).parse(records)
      z.string().min(1).max(100).parse(key)
      return output(transactionsSchema,await execute(guest,'insertBatch',{ records: valid,key }))
    },
    update: async (guest,id,patch) => output(transactionsSchema,await execute(guest,'update',{ id: uuid.parse(id),patch: transactionPatch.parse(patch) })),
    remove: async (guest,id) => output(transactionsSchema,await execute(guest,'remove',{ id: uuid.parse(id) })),
    goalState: async guest => output(goalStateSchema,await execute(guest,'goalState')),
    getGoal: async (guest,id) => output(goalSchema,await execute(guest,'getGoal',{ id: uuid.parse(id) })),
    createGoal: async (guest,goal) => output(goalStateSchema,await execute(guest,'createGoal',{ goal: goalSchema.parse(goal) })),
    updateGoal: async (guest,id,patch) => output(goalStateSchema,await execute(guest,'updateGoal',{ id: uuid.parse(id),patch: goalPatch.parse(patch) })),
    deleteGoal: async (guest,id) => output(goalStateSchema,await execute(guest,'deleteGoal',{ id: uuid.parse(id) })),
    contribute: async (guest,contribution) => output(goalStateSchema,await execute(guest,'contribute',{ contribution: contributionSchema.parse(contribution) })),
    getProfile: async guest => output(profileSchema,await execute(guest,'getProfile')),
    updateProfile: async (guest,patch) => output(profileSchema,await execute(guest,'updateProfile',{ patch: profileSchema.partial().parse(patch) })),
    resetGuest: async guest => { output(z.literal(true),await execute(guest,'resetGuest')) },
  }
}
