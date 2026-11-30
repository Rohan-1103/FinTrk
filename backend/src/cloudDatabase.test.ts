import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { randomUUID,createHash,createHmac } from 'node:crypto'
import { beforeAll, afterAll, expect, test } from 'vitest'
import request from 'supertest'
import { openCloudDatabase } from './cloudDatabase.ts'
import { readConfig } from './config.ts'
import { createApp } from './app.ts'
import { DatabaseConflict,DatabaseNotFound } from './database.ts'
import { DatabaseInvalid,DatabaseUnavailable } from './repository.ts'
import { AuthFailure,type AuthProvider } from './authentication.ts'

const config = readConfig({ SUPABASE_URL: 'https://sql-test.supabase.co',SUPABASE_ANON_KEY: 'sb_publishable_fintrk_sql_test',SUPABASE_JWT_SECRET: 'sql-test-secret-not-a-live-supabase-project-key' })
const pg = new PGlite()
const guestA = 'a'.repeat(64),guestB = 'b'.repeat(64)
beforeAll(async () => {
  await pg.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; grant usage on schema auth to authenticated;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now());
    create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $func$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $func$;
    grant execute on function auth.jwt() to authenticated;`)
  await pg.exec(readFileSync(new URL('../migrations/001_supabase.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/002_auth.sql',import.meta.url),'utf8'))
},30_000)
afterAll(async () => { await pg.close() })

// The actual JS SDK calls this transport. PostgreSQL executes the migration and
// the real invoker RPC under authenticated + signed claims. Only hosted gateway
// acceptance of the configured HS256 key needs the separate live procedure.
const transport: typeof fetch = async (_url,options) => {
  const token = new Headers(options?.headers).get('Authorization')!.replace('Bearer ','')
  const [head,body,signature] = token.split('.')
  expect(signature).toBe(createHmac('sha256',config.SUPABASE_JWT_SECRET!).update(`${head}.${body}`).digest('base64url'))
  const claims = JSON.parse(Buffer.from(body,'base64url').toString())
  expect(claims.role).toBe('authenticated')
  const payload = JSON.parse(String(options?.body))
  try {
    const result = await pg.transaction(async tx => {
      await tx.exec('set local role authenticated')
      await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify(claims)])
      return (await tx.query<{ result: unknown }>('select public.fintrk_execute($1,$2::jsonb) as result',[payload.p_operation,JSON.stringify(payload.p_payload)])).rows[0].result
    })
    return new Response(JSON.stringify(result),{ headers: { 'Content-Type': 'application/json' } })
  } catch (error) {
    return new Response(JSON.stringify({ code: (error as { code: string }).code,message: 'PostgreSQL operation rejected' }),{ status: 400,headers: { 'Content-Type': 'application/json' } })
  }
}
const repository = openCloudDatabase(config,transport)
const transaction = (overrides = {}) => ({ id: randomUUID(),type: 'expense' as const,amountPaise: 4001,description: "Chai '); drop table transactions; --",category: 'Food & Drink' as const,paymentMethod: 'UPI' as const,dateTime: '2026-11-29T12:00:00.000Z',source: 'voice' as const,...overrides })
const goal = (overrides = {}) => ({ id: randomUUID(),name: 'Emergency savings',type: 'savings' as const,targetPaise: 100000,period: 'monthly' as const,startDate: '2026-11-01',endDate: '2026-11-30',category: null,...overrides })

test('cloud sessions, CRUD, batches and SQL values preserve the API data model', async () => {
  expect(await repository.hasGuest(guestA)).toBe(false)
  await repository.createGuest(guestA); await repository.createGuest(guestB)
  expect(await repository.hasGuest(guestA)).toBe(true)
  const first = transaction(),second = transaction({ source: 'manual',type: 'income' })
  expect(await repository.insertBatch(guestA,[first,second],'batch:crud')).toEqual([first,second])
  expect(await repository.update(guestA,first.id,{ amountPaise: 5050 })).toEqual([{ ...first,amountPaise: 5050 },second])
  expect(await repository.remove(guestA,first.id)).toEqual([second])
  expect(await repository.list(guestB)).toEqual([])
  await repository.resetGuest(guestA)
})
test('batch validation and conflicts roll back all rows; retries do not overwrite edits or resurrect deleted records', async () => {
  const first = transaction(),second = transaction()
  await repository.insertBatch(guestA,[first,second],'batch:retry')
  await repository.update(guestA,first.id,{ description: 'Edited' }); await repository.remove(guestA,second.id)
  await repository.insertBatch(guestA,[first,second],'batch:retry')
  expect(await repository.list(guestA)).toEqual([{ ...first,description: 'Edited' }])
  await expect(repository.insertBatch(guestA,[transaction(),{ ...first,amountPaise: 5 }],'batch:conflict')).rejects.toBeInstanceOf(DatabaseConflict)
  expect(await repository.list(guestA)).toHaveLength(1)
  await expect(repository.insertBatch(guestA,[first],'batch:retry')).rejects.toBeInstanceOf(DatabaseConflict)
  // Bypass JS validation to prove PostgreSQL itself rejects and rolls back the batch.
  await expect(sqlAs(guestA,'insertBatch',{ records: [transaction(),transaction({ amountPaise: -1 })],key: 'batch:invalid' })).rejects.toMatchObject({ code: '23514' })
  expect(await repository.list(guestA)).toHaveLength(1)
  await repository.resetGuest(guestA)
})
test('cloud goals, contributions, progress constraints, profile and reset preserve behaviour', async () => {
  const savings = goal()
  await repository.createGoal(guestA,savings); await repository.createGoal(guestA,savings)
  expect(await repository.getGoal(guestA,savings.id)).toEqual(savings)
  const contribution = { id: randomUUID(),goalId: savings.id,amountPaise: 25001,date: '2026-11-29' }
  await repository.contribute(guestA,contribution); await repository.contribute(guestA,contribution)
  expect((await repository.goalState(guestA)).contributions).toEqual([contribution])
  await repository.updateGoal(guestA,savings.id,{ name: 'Holiday' })
  await expect(repository.updateGoal(guestA,savings.id,{ type: 'spending' })).rejects.toBeInstanceOf(DatabaseConflict)
  await expect(repository.contribute(guestA,{ ...contribution,id: randomUUID(),date: '2026-12-01' })).rejects.toBeInstanceOf(DatabaseConflict)
  await expect(repository.updateGoal(guestA,savings.id,{ startDate: '2026-11-02' })).rejects.toBeInstanceOf(DatabaseInvalid)
  expect(await repository.updateProfile(guestA,{ displayName: 'Rohan',voiceLanguage: 'Marathi' })).toEqual({ displayName: 'Rohan',voiceLanguage: 'Marathi' })
  expect(await repository.getProfile(guestB)).toEqual({ displayName: '',voiceLanguage: 'Automatic' })
  await repository.deleteGoal(guestA,savings.id)
  expect(await repository.goalState(guestA)).toEqual({ goals: [],contributions: [] })
  await repository.resetGuest(guestA)
  expect(await repository.getProfile(guestA)).toEqual({ displayName: '',voiceLanguage: 'Automatic' })
})
test('every cloud write and lookup uses the signed guest; payloads cannot select a different owner', async () => {
  const tx = transaction(),savings = goal()
  await repository.insertBatch(guestA,[tx],'batch:ownership'); await repository.createGoal(guestA,savings)
  await expect(repository.update(guestB,tx.id,{ description: 'Intruder' })).rejects.toBeInstanceOf(DatabaseNotFound)
  await expect(repository.remove(guestB,tx.id)).rejects.toBeInstanceOf(DatabaseNotFound)
  await expect(repository.getGoal(guestB,savings.id)).rejects.toBeInstanceOf(DatabaseNotFound)
  await expect(repository.updateGoal(guestB,savings.id,{ name: 'Intruder' })).rejects.toBeInstanceOf(DatabaseNotFound)
  await expect(repository.deleteGoal(guestB,savings.id)).rejects.toBeInstanceOf(DatabaseNotFound)
  await expect(repository.contribute(guestB,{ id: randomUUID(),goalId: savings.id,amountPaise: 1,date: '2026-11-29' })).rejects.toBeInstanceOf(DatabaseNotFound)
  await sqlAs(guestB,'resetGuest',{ guest_id: guestA })
  expect(await repository.list(guestA)).toEqual([tx])
  expect((await repository.goalState(guestA)).goals).toEqual([savings])
  // Matching UUIDs in a separate guest are independent, including retry keys.
  await repository.insertBatch(guestB,[tx],'batch:ownership')
  await repository.resetGuest(guestB)
  expect(await repository.list(guestA)).toEqual([tx])
  await repository.resetGuest(guestA)
})
test('RLS itself denies cross-owner direct reads/writes, and anonymous or ordinary Auth users cannot call the RPC', async () => {
  const tx = transaction()
  await repository.insertBatch(guestA,[tx],'batch:rls')
  await pg.transaction(async connection => {
    await connection.exec('set local role authenticated')
    await connection.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({ role: 'authenticated',fintrk_guest: guestB })])
    expect((await connection.query('select id from fintrk.transactions where guest_id=$1',[guestA])).rows).toEqual([])
  })
  await expect(pg.transaction(async connection => {
    await connection.exec('set local role authenticated')
    await connection.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({ role: 'authenticated',fintrk_guest: guestB })])
    await connection.query('insert into fintrk.profiles(guest_id,"displayName","voiceLanguage") values ($1,$2,$3)',[guestA,'Intruder','Hindi'])
  })).rejects.toMatchObject({ code: '42501' })
  await expect(pg.transaction(async connection => { await connection.exec('set local role anon'); await connection.query("select public.fintrk_execute('list','{}')") })).rejects.toMatchObject({ code: '42501' })
  await expect(pg.transaction(async connection => { await connection.exec('set local role authenticated'); await connection.query("select set_config('request.jwt.claims','{}',true)"); await connection.query("select public.fintrk_execute('list','{}')") })).rejects.toMatchObject({ code: '42501' })
  await repository.resetGuest(guestA)
})
test('the unchanged REST contract awaits cloud sessions, mutations, contributions and confirmed reset', async () => {
  const app = createApp(config,undefined,undefined,undefined,repository), agent = request.agent(app), other = request.agent(app)
  const tx = transaction(),savings = goal()
  await agent.post('/api/transactions').send(tx).expect(201)
  expect((await agent.get('/api/transactions')).body).toEqual([tx])
  await agent.post('/api/goals').send(savings).expect(201)
  await agent.post(`/api/goals/${savings.id}/contributions`).send({ id: randomUUID(),goalId: savings.id,amountPaise: 100,date: '2026-11-29' }).expect(201)
  expect((await agent.get(`/api/goals/${savings.id}/contributions`)).body).toHaveLength(1)
  await agent.patch('/api/profile').send({ displayName: 'Cloud guest' }).expect(200)
  expect((await other.get('/api/transactions')).body).toEqual([])
  await other.delete(`/api/goals/${savings.id}`).expect(404)
  await agent.post('/api/guest/reset').send({}).expect(400)
  expect((await agent.get('/api/profile')).body.displayName).toBe('Cloud guest')
  await agent.post('/api/guest/reset').send({ confirmation: 'RESET_GUEST_DATA' }).expect(200)
  expect((await agent.get('/api/transactions')).body).toEqual([])
  expect((await agent.get('/api/goals')).body).toEqual({ goals: [],contributions: [] })
})
test('switching storage modes preserves the pre-existing SQLite cookie and creates a separate cloud guest identity', async () => {
  const app = createApp(config,undefined,undefined,undefined,repository)
  const response = await request(app).get('/api/transactions').set('Cookie',`fintrk_guest=${'e'.repeat(64)}`).expect(200)
  expect(response.headers['set-cookie'][0]).toMatch(/^fintrk_guest_cloud=/)
  expect(response.headers['set-cookie'].some((value: string) => value.startsWith('fintrk_guest='))).toBe(false)
})
test('cloud outage returns 503, does not rotate an existing guest cookie, and never returns an empty SQLite fallback', async () => {
  const broken = openCloudDatabase(config,async () => { throw new Error('secret provider information') })
  const app = createApp(config,undefined,undefined,undefined,broken)
  for (const path of ['/api/transactions','/api/goals','/api/profile']) {
    const response = await request(app).get(path).set('Cookie',`fintrk_guest_cloud=${'c'.repeat(64)}`).expect(503)
    expect(response.body.error).toContain('SQLite has not been used')
    expect(response.body.error).not.toContain('secret provider')
    expect(response.headers['set-cookie']).toBeUndefined()
  }
  await expect(broken.hasGuest(createHash('sha256').update('test-cookie').digest('hex'))).rejects.toBeInstanceOf(DatabaseUnavailable)
})

async function accountFixture() {
  const users = [ { id: randomUUID(),email: 'first@example.test' },{ id: randomUUID(),email: 'second@example.test' } ]
  const sent: { email: string; create: boolean }[] = [],deleted: string[] = []
  const sessions = new Map<string,{ userId: string; refresh: string }>()
  const flags = { offline: false,deleteFails: false,wrongVerification: false,expired: false,offset: 0 }
  for (const user of users) await pg.query('insert into auth.users(id,email) values ($1,$2)',[user.id,user.email])
  const decode = (token: string) => JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString())
  function token(userId: string,sessionId: string) {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const body = `${encode({ alg: 'HS256',typ: 'JWT' })}.${encode({ sub: userId,session_id: sessionId,role: 'authenticated',exp: Math.floor(Date.now()/1000)+(flags.expired ? -10 : 3600) })}`
    return `${body}.${createHmac('sha256',config.SUPABASE_JWT_SECRET!).update(body).digest('base64url')}`
  }
  const provider: AuthProvider = {
    async sendCode(email,create) { if (flags.offline) throw new AuthFailure(503,'Provider unavailable'); sent.push({ email,create }) },
    async verifyCode(email,code) {
      if (code === '000000') throw new AuthFailure(401,'Invalid code')
      const user = flags.wrongVerification ? users[1] : users.find(user => user.email === email)!
      const id = randomUUID(),refresh = randomUUID()
      await pg.query('insert into auth.sessions(id,user_id) values ($1,$2)',[id,user.id]); sessions.set(id,{ userId: user.id,refresh })
      return { access_token: token(user.id,id),refresh_token: refresh }
    },
    async getUser(access) {
      if (flags.offline) throw new AuthFailure(503,'Provider unavailable')
      const claims = decode(access),user = users.find(user => user.id === claims.sub)
      if (!user || !(await pg.query('select id from auth.users where id=$1',[user.id])).rows.length) throw new AuthFailure(401,'User not found')
      return user
    },
    async refresh(refresh) {
      const entry = Array.from(sessions).find(([,session]) => session.refresh === refresh)
      if (!entry || !(await pg.query('select id from auth.sessions where id=$1',[entry[0]])).rows.length) throw new AuthFailure(401,'Refresh rejected')
      flags.expired = false
      return { access_token: token(entry[1].userId,entry[0]),refresh_token: refresh }
    },
    async active(access) {
      return pg.transaction(async connection => {
        await connection.exec('set local role authenticated')
        await connection.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify(decode(access))])
        return (await connection.query<{ active: boolean }>('select public.fintrk_auth_session() as active')).rows[0].active
      })
    },
    async signOut(access) { await pg.query('delete from auth.sessions where id=$1',[decode(access).session_id]) },
    async deleteUser(id) { if (flags.deleteFails) throw new AuthFailure(503,'Deletion unavailable'); await pg.query('delete from auth.users where id=$1',[id]); deleted.push(id) },
    async migrate(guest,userId) {
      await pg.transaction(async connection => {
        await connection.exec('set local role service_role')
        await connection.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({ role: 'service_role' })])
        try { await connection.query('select public.fintrk_migrate_guest($1,$2)',[guest,userId]) }
        catch { throw new AuthFailure(409,'Migration conflicts with existing records') }
      })
    },
  }
  const authConfig = readConfig({ SUPABASE_URL: config.SUPABASE_URL,SUPABASE_ANON_KEY: config.SUPABASE_ANON_KEY,SUPABASE_JWT_SECRET: config.SUPABASE_JWT_SECRET,SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_auth_test_fixture' })
  const app = createApp(authConfig,undefined,undefined,() => new Date(Date.now()+flags.offset),repository,provider)
  const first = request.agent(app),second = request.agent(app)
  async function login(agent: typeof first,email = users[0].email) {
    await agent.post('/api/auth/code').send({ email }).expect(200)
    return agent.post('/api/auth/verify').send({ email,code: '123456' }).expect(200)
  }
  return { app,first,second,users,sent,deleted,flags,login,sessions }
}
test('optional email authentication validates sessions, keeps guest access, isolates users and never sends tokens to the frontend', async () => {
  const fixture = await accountFixture(),{ first,second,users,login } = fixture
  const guest = transaction({ description: 'Separate guest record' })
  await first.post('/api/transactions').send(guest).expect(201)
  const verified = await login(first)
  expect(verified.body).toEqual({ user: users[0] })
  expect(verified.headers['set-cookie'][0]).toContain('HttpOnly')
  expect(verified.headers['set-cookie'][0]).not.toContain('access_token')
  const status = await first.get('/api/auth/session').expect(200)
  expect(status.body).toEqual({ enabled: true,user: users[0],canMigrateGuest: true })
  expect((await first.get('/api/transactions')).body).toEqual([])
  const accountRecord = transaction({ description: 'Private account transaction' })
  await first.post('/api/transactions').send(accountRecord).expect(201)
  await login(second,users[1].email)
  expect((await second.get('/api/transactions')).body).toEqual([])
  await second.delete(`/api/transactions/${accountRecord.id}`).expect(404)
  await first.post('/api/guest/reset').send({ confirmation: 'RESET_GUEST_DATA' }).expect(403)
  const authCookie = verified.headers['set-cookie'][0].split(';')[0]
  await first.post('/api/auth/sign-out').send({}).expect(200)
  expect((await first.get('/api/transactions')).body).toEqual([guest])
  // Supabase getUser alone may still identify the user after sign-out; the active
  // session check and RLS must both reject the old cookie/token.
  await request(fixture.app).get('/api/transactions').set('Cookie',authCookie).expect(401)
  const foreign = await first.post('/api/auth/verify').send({ email: users[0].email,code: '000000' }).expect(401)
  expect(foreign.body.error).not.toContain(config.SUPABASE_JWT_SECRET!)
})
test('tampered sessions and provider outages never fall back to guest data; expired access tokens refresh securely', async () => {
  const { app,first,flags,login } = await accountFixture()
  await request(app).get('/api/transactions').set('Cookie','fintrk_account=tampered').expect(401)
  flags.expired = true
  await login(first)
  expect((await first.get('/api/auth/session').expect(200)).headers['set-cookie']).toBeDefined()
  flags.offline = true
  await first.get('/api/transactions').expect(503)
  const response = await first.post('/api/auth/sign-out').send({}).expect(200)
  expect(response.body).toEqual({ signedOut: true,revoked: false })
  expect((await first.get('/api/auth/session')).body.user).toBeNull()
})
test('guest migration requires confirmation, moves all data atomically, is retry-safe and preserves account profiles', async () => {
  const { first,login,users,app } = await accountFixture()
  const tx = transaction(),savings = goal(),contribution = { id: randomUUID(),goalId: savings.id,amountPaise: 100,date: '2026-11-29' }
  const creation = await first.post('/api/transactions').send(tx).expect(201)
  const sourceCookie = creation.headers['set-cookie'][0].split(';')[0]
  await first.post('/api/goals').send(savings).expect(201)
  await first.post(`/api/goals/${savings.id}/contributions`).send(contribution).expect(201)
  await first.patch('/api/profile').send({ displayName: 'Guest name',voiceLanguage: 'Hindi' }).expect(200)
  const verified = await login(first),authCookie = verified.headers['set-cookie'][0].split(';')[0]
  await first.patch('/api/profile').send({ displayName: 'Account name' }).expect(200)
  await first.post('/api/auth/migrate-guest').send({}).expect(400)
  expect((await first.get('/api/transactions')).body).toEqual([])
  await first.post('/api/auth/migrate-guest').send({ confirmation: 'MIGRATE_GUEST_DATA' }).expect(200)
  expect((await first.get('/api/transactions')).body).toEqual([tx])
  expect((await first.get('/api/goals')).body).toEqual({ goals: [savings],contributions: [contribution] })
  expect((await first.get('/api/profile')).body.displayName).toBe('Account name')
  await request(app).post('/api/auth/migrate-guest').set('Cookie',`${authCookie}; ${sourceCookie}`).send({ confirmation: 'MIGRATE_GUEST_DATA' }).expect(200)
  expect((await first.get('/api/transactions')).body).toHaveLength(1)
  await first.post('/api/auth/sign-out').send({}).expect(200)
  expect((await first.get('/api/transactions')).body).toEqual([])
  expect((await pg.query('select user_id from fintrk.guest_migrations where user_id=$1',[users[0].id])).rows).toHaveLength(1)
})
test('migration conflicts roll back every change and authenticated users cannot invoke the privileged migration RPC', async () => {
  const { first,login,users,sessions } = await accountFixture()
  const tx = transaction(),extra = transaction()
  await first.post('/api/transactions').send(tx).expect(201); await first.post('/api/transactions').send(extra).expect(201)
  await login(first)
  await first.post('/api/transactions').send({ ...tx,amountPaise: 999 }).expect(201)
  await first.post('/api/auth/migrate-guest').send({ confirmation: 'MIGRATE_GUEST_DATA' }).expect(409)
  expect((await first.get('/api/transactions')).body).toEqual([{ ...tx,amountPaise: 999 }])
  await expect(pg.transaction(async connection => {
    await connection.exec('set local role authenticated')
    await connection.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({ sub: users[0].id,session_id: Array.from(sessions.keys())[0],role: 'authenticated' })])
    await connection.query('select public.fintrk_migrate_guest($1,$2)',[guestA,users[0].id])
  })).rejects.toMatchObject({ code: '42501' })
  await first.post('/api/auth/sign-out').send({}).expect(200)
  expect((await first.get('/api/transactions')).body).toEqual([tx,extra])
})
test('account deletion requires fresh same-user OTP and confirmation, cascades all account data and preserves other users and guests', async () => {
  const { first,second,users,login,flags,deleted,sent,app } = await accountFixture()
  const guestRecord = transaction()
  await first.post('/api/transactions').send(guestRecord).expect(201)
  await login(first); await login(second,users[1].email)
  const privateTx = transaction(),savings = goal()
  await first.post('/api/transactions').send(privateTx).expect(201)
  await first.post('/api/goals').send(savings).expect(201)
  await first.post(`/api/goals/${savings.id}/contributions`).send({ id: randomUUID(),goalId: savings.id,amountPaise: 1,date: '2026-11-29' }).expect(201)
  await first.patch('/api/profile').send({ displayName: 'Remove this profile' }).expect(200)
  const kept = transaction(); await second.post('/api/transactions').send(kept).expect(201)
  await first.delete('/api/auth/account').send({ confirmation: 'DELETE_ACCOUNT',code: '654321' }).expect(401)
  await first.post('/api/auth/delete-code').send({}).expect(200)
  expect(sent.at(-1)).toEqual({ email: users[0].email,create: false })
  await first.delete('/api/auth/account').send({ code: '654321' }).expect(400)
  flags.wrongVerification = true
  await first.delete('/api/auth/account').send({ confirmation: 'DELETE_ACCOUNT',code: '654321' }).expect(401)
  expect(deleted).toEqual([])
  flags.wrongVerification = false; flags.deleteFails = true
  await first.delete('/api/auth/account').send({ confirmation: 'DELETE_ACCOUNT',code: '654321' }).expect(503)
  expect((await first.get('/api/transactions')).body).toEqual([privateTx])
  flags.deleteFails = false
  const response = await first.delete('/api/auth/account').send({ confirmation: 'DELETE_ACCOUNT',code: '654321' }).expect(200)
  expect(response.body).toEqual({ deleted: true })
  expect(deleted).toEqual([users[0].id])
  const owner = createHash('sha256').update(`account:${users[0].id}`).digest('hex')
  for (const table of ['guest_sessions','transactions','goals','goal_contributions','profiles','transaction_requests']) {
    expect((await pg.query(`select * from fintrk.${table} where ${table === 'guest_sessions' ? 'id' : 'guest_id'}=$1`,[owner])).rows).toEqual([])
  }
  expect((await first.get('/api/transactions')).body).toEqual([guestRecord])
  expect((await second.get('/api/transactions')).body).toEqual([kept])
  await request(app).post('/api/auth/delete-code').send({}).expect(401)
  await first.post('/api/auth/code').set('Origin','https://attacker.invalid').send({ email: users[0].email }).expect(403)
})
test('deletion challenges expire and time-limited sessions are rejected even when a session row remains', async () => {
  const { first,login,flags,sessions } = await accountFixture()
  await login(first)
  await first.post('/api/auth/delete-code').send({}).expect(200)
  flags.offset = 6*60*1000
  await first.delete('/api/auth/account').send({ confirmation: 'DELETE_ACCOUNT',code: '654321' }).expect(401)
  flags.offset = 0
  const sessionId = Array.from(sessions.keys())[0]
  await pg.query("update auth.sessions set not_after=now()-interval '1 minute' where id=$1",[sessionId])
  await first.get('/api/transactions').expect(401)
})

async function sqlAs(guest: string,operation: string,payload: unknown) {
  return pg.transaction(async tx => {
    await tx.exec('set local role authenticated')
    await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({ role: 'authenticated',fintrk_guest: guest })])
    return (await tx.query<{ result: unknown }>('select public.fintrk_execute($1,$2::jsonb) as result',[operation,JSON.stringify(payload)])).rows[0].result
  })
}
