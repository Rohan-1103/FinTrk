// Opt-in integration verification against a disposable Supabase project only.
import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { readConfig } from '../src/config.ts'
import { openCloudDatabase,guestAccessToken } from '../src/cloudDatabase.ts'
import { DatabaseConflict,DatabaseNotFound } from '../src/database.ts'
import { verifyStorage } from '../src/storage.ts'

if (process.env.FINTRK_VERIFY_SUPABASE !== '1') throw new Error('Set FINTRK_VERIFY_SUPABASE=1 only for a disposable Supabase verification project. This creates and removes labelled test records.')
const config = readConfig()
if (config.storageMode !== 'supabase') throw new Error('Real Supabase verification requires complete cloud configuration.')
const repository = openCloudDatabase(config)
const a = randomBytes(32).toString('hex'),b = randomBytes(32).toString('hex'),created: string[] = []
const record = () => ({ id: randomUUID(),type: 'expense' as const,amountPaise: 101,description: 'SUPABASE VERIFICATION FIXTURE',category: 'Other' as const,paymentMethod: 'Unspecified' as const,dateTime: new Date().toISOString(),source: 'voice' as const })
try {
  await verifyStorage(config,repository)
  for (const guest of [a,b]) { await repository.createGuest(guest); created.push(guest) }
  const first = record(),second = record()
  await repository.insertBatch(a,[first,second],'verify:batch')
  await repository.insertBatch(a,[first,second],'verify:batch')
  assert.deepEqual(await repository.list(a),[first,second])
  assert.deepEqual(await repository.list(b),[])
  await assert.rejects(async () => await repository.update(b,first.id,{ description: 'Intruder' }),DatabaseNotFound)
  const third = record()
  await assert.rejects(async () => await repository.insertBatch(a,[third,{ ...first,amountPaise: 2 }],'verify:rollback'),DatabaseConflict)
  assert.deepEqual(await repository.list(a),[first,second])
  await repository.update(a,first.id,{ amountPaise: 202 })
  await repository.remove(a,second.id)
  await repository.insertBatch(a,[first,second],'verify:batch')
  assert.deepEqual(await repository.list(a),[{ ...first,amountPaise: 202 }])
  const goal = { id: randomUUID(),name: 'SUPABASE VERIFICATION GOAL',type: 'savings' as const,targetPaise: 10000,period: 'custom' as const,startDate: '2026-01-01',endDate: '2026-12-31',category: null }
  await repository.createGoal(a,goal)
  const contribution = { id: randomUUID(),goalId: goal.id,amountPaise: 100,date: '2026-11-29' }
  await repository.contribute(a,contribution); await repository.contribute(a,contribution)
  assert.deepEqual((await repository.goalState(a)).contributions,[contribution])
  await repository.updateProfile(a,{ displayName: 'SUPABASE VERIFICATION PROFILE',voiceLanguage: 'Hindi' })
  assert.equal((await repository.getProfile(a)).voiceLanguage,'Hindi')
  assert.equal((await repository.getProfile(b)).displayName,'')
  // Reopening the repository uses the hosted store, not process memory.
  const reopened = openCloudDatabase(config)
  assert.deepEqual(await reopened.list(a),[{ ...first,amountPaise: 202 }])
  const unscoped = createClient(config.SUPABASE_URL!,config.SUPABASE_ANON_KEY!,{ auth: { persistSession: false } })
  assert.ok((await unscoped.rpc('fintrk_execute',{ p_operation: 'list' }).abortSignal(AbortSignal.timeout(10_000))).error)
  const scoped = createClient(config.SUPABASE_URL!,config.SUPABASE_ANON_KEY!,{ accessToken: async () => guestAccessToken(b,config.SUPABASE_JWT_SECRET!),auth: { persistSession: false } })
  const probe = await scoped.rpc('fintrk_execute',{ p_operation: 'resetGuest',p_payload: { guest_id: a } }).abortSignal(AbortSignal.timeout(10_000))
  assert.equal(probe.error,null)
  assert.equal((await repository.list(a)).length,1)
  await repository.deleteGoal(a,goal.id)
  assert.deepEqual(await repository.goalState(a),{ goals: [],contributions: [] })
  console.log('Real Supabase integration checks passed: SDK/JWT gateway, CRUD, persistence, RLS isolation, atomic rollback, idempotency, goals, contributions, profile and scoped reset.')
} catch {
  console.error('Supabase verification failed. Check project keys, accepted HS256 signing secret and migration. SQLite was not used. Provider errors and credentials are intentionally omitted.')
  process.exitCode = 1
} finally {
  for (const guest of created) {
    try { await repository.resetGuest(guest) }
    catch { console.error('Verification fixture cleanup failed. Remove the labelled SUPABASE VERIFICATION records in the disposable project after connectivity is restored.'); process.exitCode = 1 }
  }
}
