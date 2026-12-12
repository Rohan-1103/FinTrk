import { expect,test,vi } from 'vitest'
import request from 'supertest'
import { readConfig } from './config.ts'
import { createAuthProvider,AuthFailure } from './authentication.ts'
import { createApp } from './app.ts'

const environment = { SUPABASE_URL: 'https://auth-fixture.supabase.co',SUPABASE_ANON_KEY: 'sb_publishable_auth_fixture',SUPABASE_JWT_SECRET: 'auth-fixture-not-a-live-project-signing-key',SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_server_only_fixture' }
const user = { id: 'a11ce123-1234-4234-8234-123456789abc',email: 'person@example.test',email_confirmed_at: '2026-01-01T00:00:00Z',aud: 'authenticated',role: 'authenticated' }
const access = `e30.${Buffer.from(JSON.stringify({ sub: user.id,exp: Math.floor(Date.now()/1000)+3600,session_id: 'b11ce123-1234-4234-8234-123456789abc' })).toString('base64url')}.fixture`
const session = { access_token: access,refresh_token: 'fixture-refresh-token',expires_in: 3600,token_type: 'bearer',user }

test('local mode and cloud guest-only mode expose optional account status without mandatory registration', async () => {
  expect(readConfig({}).authEnabled).toBe(false)
  expect(readConfig({ ...environment,SUPABASE_SERVICE_ROLE_KEY: '' }).authEnabled).toBe(false)
  expect(() => readConfig({ SUPABASE_SERVICE_ROLE_KEY: environment.SUPABASE_SERVICE_ROLE_KEY })).toThrow()
  expect(() => readConfig({ ...environment,SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_wrong_role' })).toThrow()
  const app = createApp(readConfig({}))
  expect((await request(app).get('/api/auth/session')).body).toEqual({ enabled: false,user: null,canMigrateGuest: false })
  await request(app).post('/api/auth/code').send({ email: user.email }).expect(503)
  await request(app).get('/api/transactions').expect(200)
  await request(app).post('/api/auth/verify').send({ userId: user.id }).expect(400)
})

test('Supabase provider uses actual email OTP, token validation, refresh, scoped logout and backend-only admin endpoints', async () => {
  const transport = vi.fn(async (url: RequestInfo | URL,options?: RequestInit) => {
    const path = String(url),method = options?.method ?? 'GET'
    const json = (data: unknown) => new Response(JSON.stringify(data),{ headers: { 'Content-Type': 'application/json' } })
    if (path.includes('/otp')) return json({})
    if (path.includes('/verify') || path.includes('/token?grant_type=refresh_token')) return json(session)
    if (path.includes('/rest/v1/rpc/fintrk_auth_session')) return json(true)
    if (path.includes('/rest/v1/rpc/fintrk_migrate_guest')) return json(true)
    if (path.includes('/logout') || method === 'DELETE') return json({})
    return json(user)
  })
  const provider = createAuthProvider(readConfig(environment),transport)
  await provider.sendCode(user.email,true)
  expect(await provider.verifyCode(user.email,'123456')).toEqual({ access_token: access,refresh_token: session.refresh_token })
  expect(await provider.getUser(access)).toEqual({ id: user.id,email: user.email })
  expect(await provider.refresh(session.refresh_token)).toMatchObject({ access_token: access })
  expect(await provider.active(access)).toBe(true)
  await provider.signOut(access)
  await provider.migrate('a'.repeat(64),user.id)
  await provider.deleteUser(user.id)
  const calls = transport.mock.calls.map(([url,options]) => ({ url: String(url),method: options?.method,body: options?.body ? JSON.parse(String(options.body)) : null,key: new Headers(options?.headers).get('apikey') }))
  expect(calls.find(call => call.url.endsWith('/otp'))!.body.email).toBe(user.email)
  expect(calls.find(call => call.url.endsWith('/verify'))!.body).toMatchObject({ email: user.email,token: '123456',type: 'email' })
  expect(calls.find(call => call.url.includes('/logout?scope=local'))).toBeDefined()
  expect(calls.find(call => call.url.includes('/admin/users/') && call.method === 'DELETE')!.key).toBe(environment.SUPABASE_SERVICE_ROLE_KEY)
  expect(calls.find(call => call.url.endsWith('/fintrk_migrate_guest'))!.key).toBe(environment.SUPABASE_SERVICE_ROLE_KEY)
})

test('provider rejects invalid sessions, rate limits, unconfirmed email and network failures without leaking credentials', async () => {
  const invalid = createAuthProvider(readConfig(environment),async () => new Response(JSON.stringify({ message: environment.SUPABASE_SERVICE_ROLE_KEY }),{ status: 401 }))
  await expect(invalid.getUser('bad-token')).rejects.toMatchObject({ status: 401 })
  await expect(invalid.verifyCode(user.email,'000000')).rejects.toBeInstanceOf(AuthFailure)
  await expect(invalid.verifyCode(user.email,'000000')).rejects.toMatchObject({status:401,message:'Invalid or expired email code. Check the code or request a new one.'})
  const limited = createAuthProvider(readConfig(environment),async () => new Response('{}',{ status: 429 }))
  await expect(limited.sendCode(user.email,true)).rejects.toMatchObject({ status: 429 })
  const unconfirmed = createAuthProvider(readConfig(environment),async () => new Response(JSON.stringify({ ...user,email_confirmed_at: null })))
  await expect(unconfirmed.getUser(access)).rejects.toMatchObject({ status: 401 })
})
