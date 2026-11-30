import { afterEach, expect, test, vi } from 'vitest'
import { readConfig } from './config.ts'
import { createStorage, verifyStorage } from './storage.ts'
import { openCloudDatabase, guestAccessToken } from './cloudDatabase.ts'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'
import { DatabaseInvalid, DatabaseUnavailable } from './repository.ts'
import { createHmac } from 'node:crypto'
import { spawnSync } from 'node:child_process'

const cloud = { SUPABASE_URL: 'https://fintrk-test.supabase.co',SUPABASE_ANON_KEY: 'sb_publishable_fintrk_test',SUPABASE_JWT_SECRET: 'test-only-signing-secret-not-a-real-project-key' }
const guest = 'a'.repeat(64)
afterEach(() => vi.unstubAllGlobals())

test('real verification script refuses to create fixtures without explicit opt-in', () => {
  const result = spawnSync(process.execPath,['scripts/verify-supabase.ts'],{ cwd: new URL('..',import.meta.url),env: { ...process.env,FINTRK_VERIFY_SUPABASE: '' },encoding: 'utf8' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('Set FINTRK_VERIFY_SUPABASE=1 only for a disposable Supabase verification project')
})

test('missing and blank cloud credentials select SQLite and create no network requests', async () => {
  const transport = vi.fn(); vi.stubGlobal('fetch',transport)
  const config = readConfig({ SUPABASE_URL: '',SUPABASE_ANON_KEY: ' ',SUPABASE_JWT_SECRET: '' })
  expect(config.storageMode).toBe('sqlite')
  const repository = createStorage(config,':memory:')
  await verifyStorage(config,repository)
  await repository.createGuest(guest)
  expect(await repository.list(guest)).toEqual([])
  repository.close()
  expect(transport).not.toHaveBeenCalled()
})
test.each(['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_JWT_SECRET'])('partial configuration missing %s fails instead of selecting SQLite', missing => {
  expect(() => readConfig({ ...cloud,[missing]: '' })).toThrow('Cloud mode requires')
})
test.each([
  { SUPABASE_URL: 'http://project.supabase.co' },{ SUPABASE_URL: 'https://secret@project.supabase.co/path' },
  { SUPABASE_ANON_KEY: 'sb_secret_never-use-this' },{ SUPABASE_JWT_SECRET: 'short' },
  { SUPABASE_ANON_KEY: `x.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.x` },
])('invalid or privileged cloud configuration is rejected: %j', fields => {
  expect(() => readConfig({ ...cloud,...fields })).toThrow()
})
test('complete configuration selects cloud and outage validation fails without touching SQLite', async () => {
  vi.stubGlobal('fetch',vi.fn(async () => { throw new Error('offline') }))
  const config = readConfig({ ...cloud,DATABASE_PATH: 'Z:/path-that-must-not-be-opened/no.sqlite' })
  expect(config.storageMode).toBe('supabase')
  const repository = createStorage(config)
  await expect(verifyStorage(config,repository)).rejects.toBeInstanceOf(DatabaseUnavailable)
  await expect(repository.list(guest)).rejects.toBeInstanceOf(DatabaseUnavailable)
})
test('cloud implementation refuses absent credentials and invalid guest IDs', async () => {
  expect(() => openCloudDatabase(readConfig({}))).toThrow('Complete Supabase configuration')
  const transport = vi.fn()
  const repository = openCloudDatabase(readConfig(cloud),transport)
  await expect(repository.list('another-guest')).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
})
test('legacy anon project keys are accepted while malformed successful cloud responses fail closed', async () => {
  const anon = `x.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.x`
  expect(readConfig({ ...cloud,SUPABASE_ANON_KEY: anon }).storageMode).toBe('supabase')
  const repository = openCloudDatabase(readConfig(cloud),async () => new Response('{}'))
  await expect(repository.list(guest)).rejects.toBeInstanceOf(DatabaseUnavailable)
  await expect(repository.getProfile(guest)).rejects.toBeInstanceOf(DatabaseUnavailable)
  await expect(repository.hasGuest(guest)).rejects.toBeInstanceOf(DatabaseUnavailable)
})
test('SDK requests use short-lived guest JWTs and only signed ownership, without a guest parameter or privileged role', async () => {
  const transport = vi.fn(async () => new Response('[]',{ headers: { 'Content-Type': 'application/json' } }))
  const repository = openCloudDatabase(readConfig(cloud),transport)
  await repository.list(guest)
  const [url,options] = transport.mock.calls[0] as unknown as [string,RequestInit]
  expect(String(url)).toBe(`${cloud.SUPABASE_URL}/rest/v1/rpc/fintrk_execute`)
  const headers = new Headers(options.headers), token = headers.get('Authorization')!.replace('Bearer ','')
  const [head,body,signature] = token.split('.')
  const claims = JSON.parse(Buffer.from(body,'base64url').toString())
  expect(claims).toMatchObject({ role: 'authenticated',fintrk_guest: guest })
  expect(claims.exp-claims.iat).toBe(60)
  expect(signature).toBe(createHmac('sha256',cloud.SUPABASE_JWT_SECRET).update(`${head}.${body}`).digest('base64url'))
  expect(headers.get('apikey')).toBe(cloud.SUPABASE_ANON_KEY)
  expect(JSON.parse(String(options.body))).toEqual({ p_operation: 'list',p_payload: {} })
  expect(String(options.body)).not.toContain(guest)
  expect(token).not.toContain(cloud.SUPABASE_JWT_SECRET)
  expect(guestAccessToken('b'.repeat(64),cloud.SUPABASE_JWT_SECRET)).not.toBe(token)
})
test.each([
  ['PT404',DatabaseNotFound],['PT409',DatabaseConflict],['23505',DatabaseConflict],['23514',DatabaseInvalid],['22P02',DatabaseInvalid],['42501',DatabaseUnavailable],['PGRST202',DatabaseUnavailable],['',DatabaseUnavailable],
])('cloud errors %s map to safe domain errors', async (code,constructor) => {
  const repository = openCloudDatabase(readConfig(cloud),async () => new Response(JSON.stringify({ code,message: `private details ${cloud.SUPABASE_JWT_SECRET}`,details: 'private SQL details' }),{ status: 400 }))
  try { await repository.list(guest); throw new Error('expected failure') }
  catch (error) { expect(error).toBeInstanceOf(constructor); expect(String(error)).not.toContain(cloud.SUPABASE_JWT_SECRET); expect(String(error)).not.toContain('private SQL details') }
})
