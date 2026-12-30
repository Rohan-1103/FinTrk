import {defaultNotificationPreferences,unreadNotificationCount} from '@fintrk/transactions/notifications'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { randomUUID,createHash,createHmac,randomBytes } from 'node:crypto'
import { beforeAll, afterAll, expect, test } from 'vitest'
import request from 'supertest'
import { accountOwner, openCloudDatabase } from './cloudDatabase.ts'
import { readConfig } from './config.ts'
import { createApp } from './app.ts'
import { DatabaseConflict,DatabaseNotFound } from './database.ts'
import { DatabaseInvalid,DatabaseSessionChanged,DatabaseUnavailable } from './repository.ts'
import { AuthFailure,type AuthProvider } from './authentication.ts'
import {calculateCurrentBudget,defaultBudgetConfig} from '@fintrk/transactions/budgetCalculations'
import {planningProgress} from '@fintrk/transactions/planning'
import {type RecurringRule} from '@fintrk/transactions/recurring'
import {ledgerReportingDate,ledgerSetup,legacyLedger,legacyLedgerTime,parseMinorUnits} from '@fintrk/transactions/ledger'
import {calculateFinancials} from '@fintrk/transactions/financialCalculations'

const config = readConfig({ SUPABASE_URL: 'https://sql-test.supabase.co',SUPABASE_ANON_KEY: 'sb_publishable_fintrk_sql_test',SUPABASE_JWT_SECRET: 'sql-test-secret-not-a-live-supabase-project-key' })
const pg = new PGlite()
let legacyUsageAfterMigration:{events:{owner:string;requestId?:string;tokens:number}[]}
const guestA = 'a'.repeat(64),guestB = 'b'.repeat(64)
const migrationOwner='c'.repeat(64),migrationRecord={id:randomUUID(),type:'expense',amountPaise:4001,description:'Pre SPEC 24',category:'Food & Drink',paymentMethod:'Cash',dateTime:'2026-11-29T12:00:00.000Z',source:'manual'}
const legacyBudget={id:randomUUID(),name:'Legacy spending limit',type:'spending',targetPaise:100000,period:'monthly',startDate:'2026-01-01',endDate:'2026-01-31',category:null}
const stagedUser={id:randomUUID(),email:'ledger-history@example.test',session:randomUUID()}
const stagedRange={start:'2026-10-25',end:'2026-11-09'}
const stagedRecords=Array.from({length:120},(_,index)=>({
  id:randomUUID(),type:index%14===0?'income' as const:'expense' as const,
  amountPaise: index%14===0 ? 120000 : 1501+index*67,description:`Ledger migration fixture ${index+1}`,
  category:index%14===0?'Salary' as const:'Groceries' as const,paymentMethod:'UPI' as const,
  dateTime:new Date(Date.UTC(2026,9,25+index%14,(index*3)%24,45)).toISOString(),source:'manual' as const,
  ...(index%5===0?{timePrecision:'day' as const}:index%5===1?{timePrecision:'evening' as const}:{}),
}))
let stagedBefore:unknown[]
let existingAccountWithoutLedgerRows:string
beforeAll(async () => {
  await pg.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; grant usage on schema auth to authenticated;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now());
    create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $func$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $func$;
    grant execute on function auth.jwt() to authenticated;`)
  await pg.exec(readFileSync(new URL('../migrations/001_supabase.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/002_auth.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/003_transaction_corrections.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/004_transaction_time_precision.sql',import.meta.url),'utf8'))
  await sqlAs(migrationOwner,'createGuest')
  await sqlAs(migrationOwner,'insertBatch',{records:[migrationRecord],key:'migration-fixture'})
  await pg.exec(readFileSync(new URL('../migrations/005_transaction_management.sql',import.meta.url),'utf8'))
  await sqlAs(migrationOwner,'createGoal',{goal:legacyBudget})
  await pg.exec(readFileSync(new URL('../migrations/006_budget_management.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/007_voice_planning.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/008_recurring_transactions.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/009_notifications.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/010_google_sheets.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/011_offline_sync.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/012_preferences_and_recurring_backfill.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/013_personalization.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/014_ai_usage.sql',import.meta.url),'utf8'))
  await pg.query('update fintrk.ai_usage set state=$1::jsonb',[JSON.stringify({events:[{id:randomUUID(),requestId:randomUUID(),owner:'f'.repeat(64),kind:'llm',model:'qwen/qwen3.8-27b',at:Date.now(),tokens:25,seconds:0}]})])
  await pg.exec(readFileSync(new URL('../migrations/015_security_privacy.sql',import.meta.url),'utf8'))
  existingAccountWithoutLedgerRows=randomUUID()
  await pg.query('insert into auth.users(id,email) values ($1,$2),($3,$4)',
    [stagedUser.id,stagedUser.email,existingAccountWithoutLedgerRows,'empty-ledger-history@example.test'])
  await pg.query('insert into auth.sessions(id,user_id) values ($1,$2)',[stagedUser.session,stagedUser.id])
  await withStagedAccount(async tx=>{
    await tx.query("select public.fintrk_execute('createGuest')")
    await tx.query("select public.fintrk_execute('insertBatch',$1::jsonb)",[
      JSON.stringify({records:stagedRecords,key:'ledger-migration-fixture'}),
    ])
  })
  stagedBefore=await withStagedAccount(async tx=>(await tx.query<{result:unknown[]}>(
    "select public.fintrk_execute('list') as result")).rows[0].result)
  await pg.exec(readFileSync(new URL('../migrations/016_ledger_settings.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/017_manual_ledger_transactions.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/018_transaction_actions.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/019_native_offline.sql',import.meta.url),'utf8'))
  await pg.exec(readFileSync(new URL('../migrations/020_android_alert_delivery.sql',import.meta.url),'utf8'))
  legacyUsageAfterMigration=(await pg.query<{state:typeof legacyUsageAfterMigration}>('select state from fintrk.ai_usage')).rows[0].state
},30_000)
afterAll(async () => { await pg.close() })

// The actual JS SDK calls this transport. PostgreSQL executes the migration and
// the real invoker RPC under authenticated + signed claims. Only hosted gateway
// acceptance of the configured HS256 key needs the separate live procedure.
const transport: typeof fetch = async (_url,options) => {
  const path=String(_url)
  if(path.endsWith('/fintrk_configure_ledger') || path.endsWith('/fintrk_manual_ledger_transactions') ||
    path.endsWith('/fintrk_native_transaction_actions') || path.endsWith('/fintrk_native_offline')) {
    expect(new Headers(options?.headers).get('apikey')).toBe('sb_secret_auth_test_fixture')
    const input=JSON.parse(String(options?.body))
    try {
      const result=await pg.transaction(async tx=>{
        await tx.exec('set local role service_role')
        await tx.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true)")
        if(path.endsWith('/fintrk_manual_ledger_transactions')) {
          return (await tx.query<{result:unknown}>('select public.fintrk_manual_ledger_transactions($1,$2,$3) as result',
            [input.p_user,input.p_session,input.p_change === null ? null : JSON.stringify(input.p_change)])).rows[0].result
        }
        if(path.endsWith('/fintrk_native_transaction_actions')) {
          return (await tx.query<{result:unknown}>('select public.fintrk_native_transaction_actions($1,$2,$3) as result',
            [input.p_user,input.p_session,input.p_input === null ? null : JSON.stringify(input.p_input)])).rows[0].result
        }
        if(path.endsWith('/fintrk_native_offline')) {
          return (await tx.query<{result:unknown}>('select public.fintrk_native_offline($1,$2,$3) as result',
            [input.p_user,input.p_session,JSON.stringify(input.p_input)])).rows[0].result
        }
        return (await tx.query<{result:unknown}>('select public.fintrk_configure_ledger($1,$2,$3,$4) as result',
          [input.p_user,input.p_currency,input.p_digits,input.p_time_zone])).rows[0].result
      })
      return Response.json(result)
    } catch(error) { return Response.json({code:(error as {code:string}).code},{status:400}) }
  }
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
      const functions=['fintrk_get_ledger','fintrk_profile','fintrk_recurring_review','fintrk_offline','fintrk_transaction_actions',
        'fintrk_confirm_mutation','fintrk_sheets','fintrk_notifications','fintrk_claim_android_alert','fintrk_recurring','fintrk_plan','fintrk_budget']
      const rpc=functions.find(name=>path.endsWith('/'+name))??'fintrk_execute'
      return (await tx.query<{ result: unknown }>(`select public.${rpc}($1,$2::jsonb) as result`,
        [payload.p_operation,JSON.stringify(payload.p_payload)])).rows[0].result
    })
    return new Response(JSON.stringify(result),{ headers: { 'Content-Type': 'application/json' } })
  } catch (error) {
    return new Response(JSON.stringify({ code: (error as { code: string }).code,message: 'PostgreSQL operation rejected' }),{ status: 400,headers: { 'Content-Type': 'application/json' } })
  }
}
const repository = openCloudDatabase(config,transport)
function withStagedAccount<T>(operation:(tx:import('@electric-sql/pglite').Transaction)=>Promise<T>, database = pg) {
  return database.transaction(async tx=>{
    await tx.exec('set local role authenticated')
    await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({
      role:'authenticated',sub:stagedUser.id,session_id:stagedUser.session,
    })])
    return operation(tx)
  })
}

test('a staging database snapshot restores account ledger rows and balances', async () => {
  const readLedger = (database: PGlite) => withStagedAccount(async tx => {
    const { rows } = await tx.query<{ result: Array<{ id: string; type: string; amountPaise: number }> }>(
      "select public.fintrk_execute('list') as result",
    )
    return rows[0].result.sort((a, b) => a.id.localeCompare(b.id))
  }, database)
  const balance = (ledger: Awaited<ReturnType<typeof readLedger>>) => ledger.reduce(
    (total, row) => total + (row.type === 'income' ? row.amountPaise : -row.amountPaise), 0,
  )
  const before = await readLedger(pg)
  expect(before).toHaveLength(stagedRecords.length)

  const backup = await pg.dumpDataDir()
  const restored = await PGlite.create({ loadDataDir: backup })
  try {
    const after = await readLedger(restored)
    expect(after).toEqual(before)
    expect(balance(after)).toBe(balance(before))
  } finally {
    await restored.close()
  }
}, 30_000)

test('Android manual transactions use the existing owner and receipt tables without opening legacy access', async () => {
  const first = randomUUID(), second = randomUUID(), session = randomUUID(), secondSession = randomUUID()
  await pg.query('insert into auth.users(id,email) values ($1,$2),($3,$4)',
    [first,'sql-manual-first@example.test',second,'sql-manual-second@example.test'])
  await pg.query('insert into auth.sessions(id,user_id) values ($1,$2),($3,$4)',[session,first,secondSession,second])
  const nativeConfig = {...config, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_auth_test_fixture'}
  const firstOwner = accountOwner(first), secondOwner = accountOwner(second)
  const a = openCloudDatabase(nativeConfig,transport,{userId:first,sessionId:session,accessToken:'unused-by-service-rpc'})
  const b = openCloudDatabase(nativeConfig,transport,{userId:second,sessionId:secondSession,accessToken:'unused-by-service-rpc'})
  const amount = { ...migrationRecord, id: randomUUID(), amountPaise: 105, description: 'JPY expense', source: 'manual' as const,
    timePrecision: 'day' as const, merchant: 'Market', tags: ['weekly'] }
  await expect(a.manualLedgerTransactions!(firstOwner)).rejects.toBeInstanceOf(DatabaseConflict)
  await a.configureLedgerSettings!(firstOwner,ledgerSetup({currency:'JPY',reportingTimeZone:'America/New_York'}))
  await b.configureLedgerSettings!(secondOwner,ledgerSetup({currency:'KWD',reportingTimeZone:'Asia/Kolkata'}))
  await expect(a.manualLedgerTransactions!(firstOwner,{create:amount})).resolves.toEqual([amount])
  await expect(a.manualLedgerTransactions!(firstOwner,{create:amount})).resolves.toEqual([amount])
  await expect(a.manualLedgerTransactions!(firstOwner,{create:{...amount, amountPaise:106}})).rejects.toBeInstanceOf(DatabaseConflict)
  await expect(b.manualLedgerTransactions!(secondOwner)).resolves.toEqual([])
  await expect(b.manualLedgerTransactions!(secondOwner,{id:amount.id,patch:{description:'Wrong owner'}})).rejects.toBeInstanceOf(DatabaseNotFound)
  await expect(a.manualLedgerTransactions!(secondOwner)).rejects.toBeInstanceOf(DatabaseUnavailable)
  const edited = await a.manualLedgerTransactions!(firstOwner,{id:amount.id,patch:{merchant:'',timePrecision:null}})
  expect(edited).toEqual([{...amount,merchant:'',timePrecision:undefined}])
  await expect(pg.transaction(async tx=>{
    await tx.exec('set local role authenticated')
    await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({
      role:'authenticated',sub:first,session_id:session,
    })])
    return tx.query('select public.fintrk_manual_ledger_transactions($1,$2)',[first,session])
  })).rejects.toMatchObject({code:'42501'})
  await expect(pg.transaction(async tx=>{
    await tx.exec('set local role authenticated')
    await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({
      role:'authenticated',sub:first,session_id:session,
    })])
    return tx.query("select public.fintrk_execute('list')")
  })).rejects.toMatchObject({code:'PT412'})
  await pg.query('delete from auth.sessions where id=$1',[session])
  await expect(a.manualLedgerTransactions!(firstOwner)).rejects.toBeInstanceOf(DatabaseSessionChanged)
  await pg.query('delete from auth.users where id=$1',[first])
  expect((await pg.query('select id from fintrk.transactions where guest_id=$1',[firstOwner])).rows).toEqual([])
})

test('Android transaction management checks the ledger calendar and atomically replays reviewed cloud actions', async () => {
  const user = randomUUID(), session = randomUUID(), owner = accountOwner(user)
  await pg.query('insert into auth.users(id,email) values ($1,$2)',[user,'sql-actions@example.test'])
  await pg.query('insert into auth.sessions(id,user_id) values ($1,$2)',[session,user])
  const scoped = openCloudDatabase({...config,SUPABASE_SERVICE_ROLE_KEY:'sb_secret_auth_test_fixture'},transport,{
    userId:user,sessionId:session,accessToken:'unused-by-service-rpc',
  })
  const ledger = { reportingTimeZone:'America/Los_Angeles', nativeAccount:true }
  await scoped.configureLedgerSettings!(owner,ledgerSetup({currency:'USD',reportingTimeZone:ledger.reportingTimeZone}))
  const {source: _source, ...draft} = {...migrationRecord, dateTime:'2026-12-21T08:30:00Z'}
  const components = [{...draft,id:randomUUID(),amountPaise:600},{...draft,id:randomUUID(),amountPaise:400,paymentMethod:'UPI' as const}]
  const split = { kind:'split' as const, requestId:randomUUID(), total:1000, components }
  const state = await scoped.manageTransactions(owner,split,ledger)
  expect(state.active.map(record=>record.splitGroupId)).toEqual([split.requestId,split.requestId])
  expect(await scoped.manageTransactions(owner,split,ledger)).toEqual(state)
  const refund = (dateTime: string, amountPaise: number) => ({
    kind:'refund' as const, requestId:randomUUID(), expected:state.active[0],
    record:{...draft,id:randomUUID(),amountPaise,dateTime},
  })
  await expect(scoped.manageTransactions(owner,refund('2026-12-21T07:30:00Z',100),ledger)).rejects.toBeInstanceOf(DatabaseConflict)
  const results = await Promise.allSettled([100,550].map(amount=>scoped.manageTransactions(owner,refund('2026-12-21T09:30:00Z',amount),ledger)))
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1)
  const active = (await scoped.manageTransactions(owner,undefined,ledger)).active
  const linked = active.filter(record=>record.refundOf===active[0].id)
  const deletion = { kind:'delete' as const, requestId:randomUUID(), expected:active[0], refunds:linked }
  await expect(scoped.manageTransactions(owner,{...deletion,refunds:[]},ledger)).rejects.toBeInstanceOf(DatabaseConflict)
  const removed = await scoped.manageTransactions(owner,deletion,ledger)
  expect(removed.active).toEqual([active[1]])
  expect(await scoped.manageTransactions(owner,deletion,ledger)).toEqual(removed)
  const restore = (expected: typeof active[number]) => ({ kind:'restore' as const, requestId:randomUUID(), expected })
  await expect(scoped.manageTransactions(owner,restore(removed.deleted[1]),ledger)).rejects.toBeInstanceOf(DatabaseConflict)
  await scoped.manageTransactions(owner,restore(removed.deleted[0]),ledger)
  expect((await scoped.manageTransactions(owner,restore(removed.deleted[1]),ledger)).active).toEqual(active)
  const guest = randomBytes(32).toString('hex')
  await repository.createGuest(guest)
  const other = await repository.manageTransactions(guest,split)
  expect(other.active.map(record=>record.id)).toEqual(components.map(record=>record.id))
  expect((await scoped.manageTransactions(owner,undefined,ledger)).active).toEqual(active)
})

test('Android offline receipts for non-legacy ledgers isolate owners and require a fresh destructive review', async () => {
  const user = randomUUID(), session = randomUUID(), owner = accountOwner(user)
  await pg.query('insert into auth.users(id,email) values ($1,$2)',[user,'sql-android-offline@example.test'])
  await pg.query('insert into auth.sessions(id,user_id) values ($1,$2)',[session,user])
  const scoped = openCloudDatabase({...config,SUPABASE_SERVICE_ROLE_KEY:'sb_secret_auth_test_fixture'},transport,{
    userId:user,sessionId:session,accessToken:'unused-by-service-rpc',
  })
  const ledger = { reportingTimeZone:'America/New_York', nativeAccount:true }
  await scoped.configureLedgerSettings!(owner,ledgerSetup({currency:'JPY',reportingTimeZone:ledger.reportingTimeZone}))
  const transaction = {...migrationRecord,id:randomUUID(),amountPaise:300,source:'manual' as const}
  const create = { kind:'create' as const, operationId:randomUUID(), transaction }
  await scoped.syncOperation(owner,create,ledger)
  const edit = { kind:'update' as const, operationId:randomUUID(), id:transaction.id, patch:{amountPaise:400} }
  const [latest] = await scoped.syncOperation(owner,edit,ledger)
  expect((await scoped.syncOperation(owner,create,ledger))[0]).toEqual(latest)
  await expect(scoped.syncOperation(accountOwner(randomUUID()),edit,ledger)).rejects.toBeInstanceOf(DatabaseUnavailable)
  const remove = {kind:'delete' as const, operationId:randomUUID(), id:transaction.id, expected:transaction}
  await expect(scoped.syncOperation(owner,remove,ledger)).rejects.toBeInstanceOf(DatabaseConflict)
  const reviewed = {...remove, operationId:randomUUID(), expected:latest}
  expect(await scoped.syncOperation(owner,reviewed,ledger)).toEqual([])
  expect(await scoped.syncOperation(owner,reviewed,ledger)).toEqual([])
  await pg.query('delete from auth.sessions where id=$1',[session])
  await expect(scoped.syncOperation(owner,reviewed,ledger)).rejects.toBeInstanceOf(DatabaseSessionChanged)
})

test('the ledger migration preserves existing IDs, timestamps and INR totals, including an existing empty account',async()=>{
  const after=await withStagedAccount(async tx=>(await tx.query<{result:typeof stagedRecords}>(
    "select public.fintrk_execute('list') as result")).rows[0].result)
  expect(after).toEqual(stagedBefore)
  expect(new Set(after.map(record=>record.id))).toEqual(new Set(stagedRecords.map(record=>record.id)))
  const totals=calculateFinancials(after,stagedRange,new Date('2026-11-01T12:00:00Z'))
  expect(totals.totalIncomePaise).toBe(stagedRecords.filter(record=>record.type==='income')
    .reduce((sum,record)=>sum+record.amountPaise,0))
  expect(totals.totalExpensesPaise).toBe(stagedRecords.filter(record=>record.type==='expense')
    .reduce((sum,record)=>sum+record.amountPaise,0))
  for(const user of [stagedUser.id,existingAccountWithoutLedgerRows]) {
    const {rows}=await pg.query('select fintrk.ledger_settings_json($1) as settings',[user])
    expect(rows[0]).toEqual({settings:legacyLedger})
  }
})

test('minor-unit parsing uses ISO precision without rounding or unsafe integers',()=>{
  expect(parseMinorUnits('109.09',ledgerSetup({currency:'INR',reportingTimeZone:'Asia/Kolkata'}).minorUnitDigits)).toBe(10909)
  expect(parseMinorUnits('109',ledgerSetup({currency:'JPY',reportingTimeZone:'Asia/Tokyo'}).minorUnitDigits)).toBe(109)
  expect(parseMinorUnits('109.009',ledgerSetup({currency:'KWD',reportingTimeZone:'Asia/Kuwait'}).minorUnitDigits)).toBe(109009)
  expect(parseMinorUnits('90071992547409.91',2)).toBe(Number.MAX_SAFE_INTEGER)
  for(const [value,digits] of [['109.1',0],['109.001',2],['109.0001',3],['90071992547409.92',2]] as const) {
    expect(()=>parseMinorUnits(value,digits)).toThrow(RangeError)
  }
  expect(()=>ledgerSetup({currency:'ZZZ',reportingTimeZone:'UTC'})).toThrow(RangeError)
})

test('midnight and DST use the reporting zone while civil dates and approximate periods remain separate',()=>{
  const zone='America/New_York'
  const instant=(value:string)=>ledgerReportingDate({kind:'instant',instant:value},zone)
  expect(instant('2026-03-08T04:59:59Z')).toBe('2026-03-07')
  expect(instant('2026-03-08T05:00:00Z')).toBe('2026-03-08')
  expect(instant('2026-03-09T04:00:00Z')).toBe('2026-03-09')
  expect(instant('2026-11-01T01:30:00-04:00')).toBe('2026-11-01')
  expect(instant('2026-11-01T01:30:00-05:00')).toBe('2026-11-01')
  const dateTime='2026-03-08T00:30:00+05:30'
  const day=legacyLedgerTime({dateTime,timePrecision:'day'})
  const approximate=legacyLedgerTime({dateTime,timePrecision:'morning'})
  expect(day).toEqual({kind:'day',date:'2026-03-08'})
  expect(approximate).toEqual({kind:'approximate',date:'2026-03-08',period:'morning'})
  expect(ledgerReportingDate(day,zone)).toBe('2026-03-08')
  expect(ledgerReportingDate(approximate,zone)).toBe('2026-03-08')
  expect(instant(dateTime)).toBe('2026-03-07')
})
test('SPEC 24 migration preserves existing cloud records and IDs with no metadata defaults in API',async()=>{
 expect(await repository.list(migrationOwner)).toEqual([migrationRecord])
 await repository.update(migrationOwner,migrationRecord.id,{merchant:'Tea shop',notes:'Preserved',tags:['Home','home']})
 expect((await repository.list(migrationOwner))[0]).toMatchObject({...migrationRecord,merchant:'Tea shop',tags:['home']})
})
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

async function accountFixture(googleTransport?:typeof fetch) {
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
        catch (error) {
          if((error as {code?:string}).code==='PT412') throw new AuthFailure(409,'Guest transfer requires matching ledger settings.')
          throw new AuthFailure(409,'Migration conflicts with existing records')
        }
      })
    },
  }
  const authConfig = readConfig({ SUPABASE_URL: config.SUPABASE_URL,SUPABASE_ANON_KEY: config.SUPABASE_ANON_KEY,SUPABASE_JWT_SECRET: config.SUPABASE_JWT_SECRET,SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_auth_test_fixture',...(googleTransport?{GOOGLE_CLIENT_ID:'cloud-fixture-google-client',GOOGLE_CLIENT_SECRET:'cloud-fixture-google-secret',GOOGLE_REDIRECT_URI:'http://127.0.0.1/api/sheets/callback',GOOGLE_TOKEN_ENCRYPTION_KEY:randomBytes(32).toString('base64')}:{}) })
  const app = createApp(authConfig,undefined,undefined,() => new Date(Date.now()+flags.offset),
    openCloudDatabase(authConfig,transport),provider,undefined,googleTransport)
  const first = request.agent(app),second = request.agent(app)
  async function login(agent: typeof first,email = users[0].email) {
    await agent.post('/api/auth/code').send({ email }).expect(200)
    return agent.post('/api/auth/verify').send({ email,code: '123456' }).expect(200)
  }
  return { app,first,second,users,sent,deleted,flags,login,sessions }
}

test('ledger setup is owner-scoped and immutable, and an incompatible transfer preserves the guest',async()=>{
  const {first,second,users,login}=await accountFixture()
  const record=transaction({description:'Guest data retains its original currency'})
  expect((await first.get('/api/ledger').expect(200)).body)
    .toEqual({settings:legacyLedger,guest:true,setupRequired:false})
  await first.post('/api/transactions').send(record).expect(201)
  await login(first)
  const pending=(await first.get('/api/ledger').expect(200)).body
  expect(pending).toMatchObject({settings:null,guest:false,setupRequired:true})
  expect(pending.choices.currencies).toContainEqual({currency:'KWD',minorUnitDigits:3})
  expect(pending.choices.timeZones).toContain('Asia/Kolkata')
  const choice={currency:'JPY',reportingTimeZone:'America/New_York'}
  await first.put('/api/ledger').send(choice).expect(401)
  await first.put('/api/ledger').set('X-FinTrk-Account',users[1].id).send(choice).expect(401)
  await first.put('/api/ledger').set('X-FinTrk-Account',users[0].id).send({...choice,currency:'ZZZ'}).expect(400)
  await first.put('/api/ledger').set('X-FinTrk-Account',users[0].id).send({...choice,reportingTimeZone:'+05:30'}).expect(400)
  const saved={settings:{...choice,minorUnitDigits:0},guest:false,setupRequired:false}
  for(let attempt=0;attempt<2;attempt++) {
    expect((await first.put('/api/ledger').set('X-FinTrk-Account',users[0].id).send(choice).expect(200)).body).toEqual(saved)
  }
  expect((await first.get('/api/ledger').expect(200)).body).toEqual(saved)
  await first.put('/api/ledger').set('X-FinTrk-Account',users[0].id).send(legacyLedger).expect(400)
  await first.put('/api/ledger').set('X-FinTrk-Account',users[0].id)
    .send({currency:'INR',reportingTimeZone:'Asia/Kolkata'}).expect(409)
  await first.post('/api/transactions').send(record).expect(409)
  await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(409)
  await login(second,users[1].email)
  expect((await second.get('/api/ledger').expect(200)).body).toMatchObject({settings:null,setupRequired:true})
  await second.get('/api/profile').expect(200)
  expect((await second.get('/api/ledger').expect(200)).body).toEqual({settings:legacyLedger,guest:false,setupRequired:false})
  await second.put('/api/ledger').set('X-FinTrk-Account',users[1].id).send(choice).expect(409)
  await first.post('/api/auth/sign-out').send({}).expect(200)
  expect((await first.get('/api/transactions').expect(200)).body).toEqual([record])
})
test('public deletion page is served independently and uses an existing verified account with a bound deletion challenge', async () => {
  const { app,first,users,sent,deleted } = await accountFixture()
  const page = await first.get('/delete-account').expect(200).expect('Cache-Control','no-store')
  expect(page.text).toContain('Delete your FinTrk account')
  expect(page.text).toContain('/delete-account.js')
  await first.get('/delete-account.js').expect(200).expect('Cache-Control','no-store')
  await first.post('/api/auth/code').set('Origin','https://elsewhere.example.test').send({
    email:users[0].email,intent:'account-deletion',
  }).expect(403)
  await first.post('/api/auth/code').send({ email:users[0].email,intent:'account-deletion' }).expect(200)
  expect(sent.at(-1)).toEqual({email:users[0].email,create:false})
  await first.post('/api/auth/verify').send({ email:users[0].email,code:'123456' }).expect(200)
  await first.post('/api/auth/delete-code').set('X-FinTrk-Account',users[1].id).send({}).expect(401)
  await first.post('/api/auth/delete-code').set('X-FinTrk-Account',users[0].id).send({}).expect(200)
  await first.delete('/api/auth/account').set('X-FinTrk-Account',users[1].id)
    .send({confirmation:'DELETE_ACCOUNT',code:'123456'}).expect(401)
  expect(deleted).toEqual([])
  await first.delete('/api/auth/account').set('X-FinTrk-Account',users[0].id)
    .send({confirmation:'DELETE_ACCOUNT',code:'123456'}).expect(200)
  expect(deleted).toEqual([users[0].id])
})

test('optional email authentication validates sessions, keeps guest access, isolates users and never sends tokens to the frontend', async () => {
  const fixture = await accountFixture(),{ first,second,users,login } = fixture
  const guest = transaction({ description: 'Separate guest record' })
  await first.post('/api/transactions').send(guest).expect(201)
  await first.get('/api/auth/guest-transfer-preview').expect(401)
  const verified = await login(first)
  expect(verified.body).toEqual({ user: users[0] })
  expect(verified.headers['set-cookie'][0]).toContain('HttpOnly')
  expect(verified.headers['set-cookie'][0]).not.toContain('access_token')
  const status = await first.get('/api/auth/session').expect(200)
  expect(status.body).toEqual({ enabled: true,user: users[0],canMigrateGuest: true })
  await first.get('/api/auth/guest-transfer-preview').set('X-FinTrk-Account',users[1].id).expect(401)
  expect((await first.get('/api/auth/guest-transfer-preview').set('X-FinTrk-Account',users[0].id).expect(200)).body)
    .toEqual({ activeTransactions: 1 })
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

test('conditional cloud mutations check snapshots atomically, isolate owners and persist retry receipts',async () => {
  const first=transaction({description:'Cloud correction fixture'})
  await repository.insertBatch(guestA,[first],'batch:correction')
  const update={expected:first,requestId:randomUUID()}
  await expect(repository.update(guestB,first.id,{amountPaise:3500},update)).rejects.toBeInstanceOf(DatabaseNotFound)
  const changed=(await repository.update(guestA,first.id,{amountPaise:3500},update))[0]
  expect(changed.amountPaise).toBe(3500)
  await repository.update(guestA,first.id,{description:'Later edit'})
  expect((await repository.update(guestA,first.id,{amountPaise:3500},update))[0].description).toBe('Later edit')
  await expect(repository.update(guestA,first.id,{amountPaise:3000},update)).rejects.toBeInstanceOf(DatabaseConflict)
  await expect(repository.remove(guestA,first.id,{expected:changed,requestId:randomUUID()})).rejects.toBeInstanceOf(DatabaseConflict)
  const current=(await repository.list(guestA))[0]
  const deletion={expected:current,requestId:randomUUID()}
  expect(await repository.remove(guestA,first.id,deletion)).toEqual([])
  expect(await repository.remove(guestA,first.id,deletion)).toEqual([])
  await expect(repository.update(guestA,first.id,{amountPaise:3000},{expected:current,requestId:randomUUID()})).rejects.toBeInstanceOf(DatabaseNotFound)
  // Recovery preserves the ID and edits; an old receipt must not delete the restored record.
  await expect(repository.insertBatch(guestA,[first],'batch:correction-recreate')).rejects.toBeInstanceOf(DatabaseConflict)
  await repository.restore(guestA,first.id)
  expect(await openCloudDatabase(config,transport).remove(guestA,first.id,deletion)).toEqual([current])
  await expect(pg.transaction(async connection => {await connection.exec('set local role anon');await connection.query("select public.fintrk_confirm_mutation('remove','{}')")})).rejects.toMatchObject({code:'42501'})
  await repository.resetGuest(guestA)
})

test('signed-in correction matching and conditional changes cannot cross account or guest boundaries',async () => {
 const {first,second,users,login}=await accountFixture()
 const guestRecord=transaction({description:'chai',amountPaise:4000})
 await first.post('/api/transactions').send(guestRecord).expect(201)
 await login(first)
 const accountRecord=transaction({description:'chai',amountPaise:4000})
 await first.post('/api/transactions').send(accountRecord).expect(201)
 await login(second,users[1].email)
 const command={text:'Change chai from 40 to 35'}
 const own=await first.post('/api/assistant/interpret').send(command).expect(200)
 expect(own.body.proposal.candidates.map((item:{before:{id:string}})=>item.before.id)).toEqual([accountRecord.id])
 expect((await second.post('/api/assistant/interpret').send(command).expect(200)).body.proposal.candidates).toEqual([])
 const update={expected:accountRecord,requestId:randomUUID(),patch:{amountPaise:3500},confirmation:'UPDATE_TRANSACTION'}
 await second.patch(`/api/transactions/${accountRecord.id}`).send(update).expect(404)
 await first.patch(`/api/transactions/${accountRecord.id}`).send(update).expect(200)
 const changed={...accountRecord,amountPaise:3500}
 const deletion={expected:changed,requestId:randomUUID(),confirmation:'DELETE_TRANSACTION'}
 await second.delete(`/api/transactions/${accountRecord.id}`).send(deletion).expect(404)
 await first.delete(`/api/transactions/${accountRecord.id}`).send(deletion).expect(200)
 await first.delete(`/api/transactions/${accountRecord.id}`).send(deletion).expect(200)
 await first.post('/api/auth/sign-out').send({}).expect(200)
 expect((await first.get('/api/transactions')).body).toEqual([guestRecord])
})

test('conversation state is isolated across signed-in accounts and a later guest session',async()=>{
 const {first,second,users,login}=await accountFixture()
 await login(first)
 const id=randomUUID()
 const response=await first.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).send({text:'spent 40 on chai'}).expect(200)
 expect(response.body.status).toBe('proposals')
 await login(second,users[1].email)
 const foreign=await second.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).set('X-FinTrk-Conversation-Revision',String(response.body.conversation.revision)).send({text:'Change it to 35'}).expect(403)
 expect(JSON.stringify(foreign.body)).not.toContain('chai')
 await second.delete(`/api/assistant/conversation/${id}`).expect(403)
 await first.post('/api/auth/sign-out').send({}).expect(200)
 await first.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).set('X-FinTrk-Conversation-Revision',String(response.body.conversation.revision)).send({text:'Change it to 35'}).expect(410)
})

test('time precision survives cloud CRUD, retry receipts, account migration and explicit clearing',async()=>{
 const item=transaction({description:'Uncertain evening time',timePrecision:'evening',dateTime:'2026-12-03T12:30:00.000Z',merchant:'Shop',notes:'Guest metadata',tags:['home'],splitGroupId:randomUUID()})
 await repository.insertBatch(guestA,[item],'batch:precision')
 expect((await repository.list(guestA))[0]).toEqual(item)
 const changed=(await repository.update(guestA,item.id,{description:'Edited uncertain time'}))[0]
 expect(changed.timePrecision).toBe('evening')
 const cleared=(await repository.update(guestA,item.id,{timePrecision:null}))[0]
 expect(cleared.timePrecision).toBeUndefined()
 await repository.insertBatch(guestA,[item],'batch:precision')
 expect((await repository.list(guestA))[0].timePrecision).toBeUndefined()
 await repository.resetGuest(guestA)
 const {first,login}=await accountFixture()
 await first.post('/api/transactions').send(item).expect(201)
 await login(first)
 await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(200)
 expect((await first.get('/api/transactions').expect(200)).body[0]).toEqual(item)
})


test('SPEC 24 cloud refund caps, explicit related deletion, restoration and recovery expiry',async()=>{
 const owner='d'.repeat(64);await repository.createGuest(owner)
 const original=transaction({description:'Refund fixture',amountPaise:10000,merchant:'Market',tags:['home']})
 const refund=transaction({description:'Partial refund',amountPaise:6000,refundOf:original.id})
 // Refunds supplied before originals in a batch are ordered safely by the RPC.
 await repository.insertBatch(owner,[refund,original],'spec24-start')
 await expect(repository.insertBatch(owner,[transaction({refundOf:original.id,amountPaise:4001})],'spec24-over')).rejects.toBeInstanceOf(DatabaseConflict)
 await expect(repository.update(owner,original.id,{amountPaise:5000})).rejects.toBeInstanceOf(DatabaseConflict)
 await expect(repository.insertBatch(guestB,[transaction({refundOf:original.id})],'spec24-foreign')).rejects.toBeInstanceOf(DatabaseConflict)
 await expect(repository.remove(owner,original.id)).rejects.toBeInstanceOf(DatabaseConflict)
 expect(await repository.remove(owner,original.id,undefined,true)).toEqual([])
 expect(await repository.listDeleted(owner)).toHaveLength(2)
 await expect(repository.restore(owner,refund.id)).rejects.toBeInstanceOf(DatabaseConflict)
 await repository.restore(owner,original.id);await repository.restore(owner,refund.id)
 expect((await repository.list(owner)).map(item=>item.id).sort()).toEqual([original.id,refund.id].sort())
 await repository.remove(owner,refund.id)
 await repository.insertBatch(owner,[transaction({refundOf:original.id,amountPaise:5000})],'spec24-replacement')
 await expect(repository.restore(owner,refund.id)).rejects.toBeInstanceOf(DatabaseConflict)
 await pg.query("update fintrk.transactions set management=management || jsonb_build_object('deletedAt',(now()-interval '30 days')::text) where guest_id=$1 and id=$2",[owner,refund.id])
 expect(await repository.listDeleted(owner)).toEqual([])
 await expect(repository.restore(owner,refund.id)).rejects.toBeInstanceOf(DatabaseConflict)
 await repository.resetGuest(owner)
})

test('SPEC 24 cloud rejects invalid metadata, refund direction and unsafe direct relationship changes',async()=>{
 const owner='e'.repeat(64);await repository.createGuest(owner)
 const original=transaction({amountPaise:10000}),refund=transaction({amountPaise:1000,refundOf:original.id})
 await repository.insertBatch(owner,[original,refund],'spec24-guard')
 await expect(sqlAs(owner,'update',{id:original.id,patch:{deletedAt:new Date().toISOString()}})).rejects.toMatchObject({code:'PT409'})
 await expect(sqlAs(owner,'insertBatch',{records:[transaction({refundOf:original.id,type:'income'})],key:'bad-direction'})).rejects.toMatchObject({code:'23514'})
 await expect(sqlAs(owner,'insertBatch',{records:[transaction({tags:['']})],key:'bad-tags'})).rejects.toMatchObject({code:'23514'})
 await expect(repository.update(owner,refund.id,{refundOf:null})).rejects.toBeInstanceOf(DatabaseConflict)
 await expect(pg.query('delete from fintrk.transactions where guest_id=$1 and id=$2',[owner,original.id])).rejects.toMatchObject({code:'PT409'})
 expect(await repository.list(owner)).toHaveLength(2)
 await repository.resetGuest(owner)
})


test('SPEC 25 migration preserves a pre-existing spending limit without changing its ID or adding settings',async()=>{
 expect((await repository.goalState(migrationOwner)).goals).toEqual([legacyBudget])
})

test('SPEC 25 cloud periods persist, historical corrections and refunds recompute, and closed settings survive edits',async()=>{
 let clock=new Date('2026-03-15T10:00:00Z')
 const scoped=openCloudDatabase(config,transport,undefined,()=>clock),owner='f'.repeat(64)
 await scoped.createGuest(owner)
 const budget={...goal({type:'spending',startDate:'2026-01-01',endDate:'2026-01-31'}),budget:{...defaultBudgetConfig,repeat:true,rollover:true}}
 await scoped.createGoal(owner,budget)
 const original=transaction({amountPaise:60000,dateTime:'2026-01-10T10:00:00.000Z'}),refund=transaction({amountPaise:20000,dateTime:'2026-02-10T10:00:00.000Z',refundOf:undefined})
 await scoped.insertBatch(owner,[original,{...refund,refundOf:original.id}],'budget-records')
 let stored=await scoped.getGoal(owner,budget.id)
 expect(stored.budgetPeriods).toHaveLength(3)
 expect(calculateCurrentBudget(stored,await scoped.list(owner),clock).availablePaise).toBe(260000)
 await scoped.update(owner,original.id,{amountPaise:80000})
 expect(calculateCurrentBudget(stored,await scoped.list(owner),clock).availablePaise).toBe(240000)
 clock=new Date('2026-04-15T10:00:00Z')
 stored=await scoped.getGoal(owner,budget.id)
 expect(stored.budgetPeriods).toHaveLength(4)
 const historical=structuredClone(stored.budgetPeriods!.slice(0,3))
 await scoped.updateGoal(owner,budget.id,{targetPaise:200000,category:'Transport'})
 const edited=await scoped.getGoal(owner,budget.id)
 expect(edited.budgetPeriods!.slice(0,3)).toEqual(historical)
 expect(edited.budgetPeriods![3]).toMatchObject({targetPaise:200000,category:'Transport'})
 await expect(scoped.getGoal(guestB,budget.id)).rejects.toBeInstanceOf(DatabaseNotFound)
 await expect(scoped.deleteGoal(owner,budget.id)).rejects.toBeInstanceOf(DatabaseConflict)
 await scoped.resetGuest(owner)
})

test('SPEC 25 cloud renewal receipts prevent duplicate future periods during concurrent retries',async()=>{
 const scoped=openCloudDatabase(config,transport,undefined,()=>new Date('2026-03-15T10:00:00Z')),owner='1'.repeat(64)
 await scoped.createGuest(owner)
 const budget={...goal({type:'spending',startDate:'2026-03-01',endDate:'2026-03-31'}),budget:{...defaultBudgetConfig}}
 await scoped.createGoal(owner,budget)
 const requestId=randomUUID()
 const results=await Promise.all([scoped.renewBudget(owner,budget.id,requestId),scoped.renewBudget(owner,budget.id,requestId)])
 expect(results.every(state=>state.goals[0].budgetPeriods?.length===2)).toBe(true)
 await scoped.updateGoal(owner,budget.id,{name:'Renamed budget'})
 expect((await scoped.renewBudget(owner,budget.id,requestId)).goals[0].name).toBe('Renamed budget')
 await expect(scoped.renewBudget(owner,budget.id,randomUUID())).rejects.toBeInstanceOf(DatabaseConflict)
 await scoped.resetGuest(owner)
})

test('SPEC 25 guest migration retains budget period history and account ownership',async()=>{
 const {first,login}=await accountFixture()
 const budget={...goal({type:'spending',startDate:'2026-01-01',endDate:'2026-01-31'}),budget:{...defaultBudgetConfig,repeat:true,rollover:true}}
 await first.post('/api/goals').send(budget).expect(201)
 const before=(await first.get('/api/goals')).body.goals[0]
 expect(before.budgetPeriods.length).toBeGreaterThan(1)
 await login(first)
 await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(200)
 expect((await first.get('/api/goals')).body.goals).toEqual([before])
})

test('SPEC 26 cloud confirmations and withdrawals are atomic, scoped, signed and idempotent',async()=>{
 const owner='2'.repeat(64),scoped=openCloudDatabase(config,transport,undefined,()=>new Date('2026-12-05T10:00Z'))
 await scoped.createGuest(owner)
 const plan=goal({name:'Vacation',period:'custom',startDate:'2026-12-01',endDate:'2026-12-31'})
 const create={operation:'create' as const,before:null,after:plan,contribution:null,expectedContributions:[]}
 const key=randomUUID();await scoped.confirmPlan(owner,create,key);await scoped.confirmPlan(owner,create,key)
 expect((await scoped.goalState(owner)).goals).toEqual([plan])
 const add={id:randomUUID(),goalId:plan.id,amountPaise:60000,date:'2026-12-02'}
 await scoped.confirmPlan(owner,{operation:'allocate',before:plan,after:null,contribution:add,expectedContributions:[]},randomUUID())
 const withdrawal={id:randomUUID(),goalId:plan.id,amountPaise:20000,date:'2026-12-05',direction:'withdrawal' as const}
 const change={operation:'withdraw' as const,before:plan,after:null,contribution:withdrawal,expectedContributions:[add]}
 const requestId=randomUUID();await scoped.confirmPlan(owner,change,requestId);await scoped.confirmPlan(owner,change,requestId)
 let state=await scoped.goalState(owner)
 expect(state.contributions).toEqual([add,withdrawal]);expect(planningProgress(plan,state.contributions,[],new Date('2026-12-05T10:00Z')).currentPaise).toBe(40000)
 await expect(scoped.confirmPlan(guestB,change,randomUUID())).rejects.toBeInstanceOf(DatabaseConflict)
 await expect(scoped.confirmPlan(owner,{...change,contribution:{...withdrawal,id:randomUUID(),amountPaise:40001},expectedContributions:state.contributions},randomUUID())).rejects.toBeInstanceOf(DatabaseConflict)
 await expect(scoped.confirmPlan(owner,{operation:'update',before:plan,after:{...plan,targetPaise:90000},contribution:null,expectedContributions:[]},randomUUID())).rejects.toBeInstanceOf(DatabaseConflict)
 expect(await scoped.list(owner)).toEqual([])
 await scoped.confirmPlan(owner,{operation:'archive',before:plan,after:{...plan,archivedOn:'2026-12-05'},contribution:null,expectedContributions:state.contributions},randomUUID())
 state=await scoped.goalState(owner);expect(state.goals[0].archivedOn).toBe('2026-12-05')
 await expect(scoped.contribute(owner,{...add,id:randomUUID()})).rejects.toBeInstanceOf(DatabaseConflict)
 await scoped.resetGuest(owner)
})

test('SPEC 26 migration retains allocation reversals and archived goals during guest-to-account transfer',async()=>{
 const {first,login}=await accountFixture()
 const date=new Date().toISOString().slice(0,10),plan=goal({name:'Archived allocation',period:'custom',startDate:date,endDate:date})
 await first.post('/api/goals').send(plan).expect(201)
 const add={id:randomUUID(),goalId:plan.id,amountPaise:50000,date},withdrawal={id:randomUUID(),goalId:plan.id,amountPaise:10000,date,direction:'withdrawal'}
 await first.post(`/api/goals/${plan.id}/contributions`).send(add).expect(201)
 await first.post(`/api/goals/${plan.id}/contributions`).send(withdrawal).expect(201)
 await first.patch(`/api/goals/${plan.id}`).send({archivedOn:date}).expect(200)
 const before=(await first.get('/api/goals')).body
 await login(first);await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(200)
 expect((await first.get('/api/goals')).body).toEqual(before)
})

test('SPEC 28 concurrent synchronization and confirmation generate each rule/date only once and isolate owners',async()=>{
 let clock=new Date('2026-02-28T10:00:00Z')
 const scoped=openCloudDatabase(config,transport,undefined,()=>clock),owner='3'.repeat(64)
 await scoped.createGuest(owner)
 const rule:RecurringRule={id:randomUUID(),description:'Monthly rent',type:'expense',category:'Bills & Utilities',amountPaise:1000000,paymentMethod:'UPI',frequency:'monthly',startDate:'2026-01-31',nextDate:'2026-01-31',endDate:null,status:'active',subscription:false,sourceTransactionId:null}
 const save={operation:'rule' as const,confirmation:'SAVE_RECURRING_RULE' as const,requestId:randomUUID(),expected:null,rule}
 await scoped.changeRecurring(owner,save);await scoped.changeRecurring(owner,save)
 const responses=await Promise.all([scoped.syncRecurring(owner),scoped.syncRecurring(owner)])
 expect(responses.every(state=>state.occurrences.length===2)).toBe(true)
 const state=await scoped.recurringState(owner);expect(state.occurrences.map(item=>item.dueDate)).toEqual(['2026-01-31','2026-02-28']);expect(await scoped.list(owner)).toEqual([])
 const change={operation:'confirm' as const,requestId:randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT' as const,expected:state.occurrences[0]}
 await Promise.all([scoped.changeRecurring(owner,change),scoped.changeRecurring(owner,change)])
 expect(await scoped.list(owner)).toHaveLength(1)
 await expect(scoped.changeRecurring(guestB,change)).rejects.toBeInstanceOf(DatabaseNotFound)
 const latest=(await scoped.recurringState(owner)).rules[0]
 await scoped.changeRecurring(owner,{operation:'rule',confirmation:'SAVE_RECURRING_RULE',requestId:randomUUID(),expected:latest,rule:{...latest,status:'paused'}})
 clock=new Date('2026-04-30T10:00:00Z');expect((await scoped.syncRecurring(owner)).occurrences).toHaveLength(2)
 const paused=(await scoped.recurringState(owner)).rules[0]
 await scoped.changeRecurring(owner,{operation:'rule',confirmation:'SAVE_RECURRING_RULE',requestId:randomUUID(),expected:paused,rule:{...paused,status:'active',amountPaise:900000}})
 const resumed=await scoped.syncRecurring(owner)
 expect(resumed.occurrences).toHaveLength(4);expect(resumed.occurrences[2].draft.amountPaise).toBe(900000);expect(resumed.occurrences[1].draft.amountPaise).toBe(1000000)
 await scoped.resetGuest(owner);expect((await scoped.recurringState(owner)).rules).toEqual([])
})

test('SPEC 28 recurring rule migration retains pending and confirmed occurrence identity in the signed-in owner',async()=>{
 const {first,login}=await accountFixture(),date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())
 const rule:RecurringRule={id:randomUUID(),description:'Daily income',type:'income',category:'Salary',amountPaise:1000,paymentMethod:'Bank Transfer',frequency:'daily',startDate:date,nextDate:date,endDate:null,status:'active',subscription:false,sourceTransactionId:null}
 await first.post('/api/recurring/change').send({operation:'rule',requestId:randomUUID(),confirmation:'SAVE_RECURRING_RULE',expected:null,rule}).expect(200)
 const state=(await first.post('/api/recurring/sync').send({}).expect(200)).body
 await first.post('/api/recurring/change').send({operation:'confirm',requestId:randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT',expected:state.occurrences[0]}).expect(200)
 const before=(await first.get('/api/recurring')).body
 await login(first);await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(200)
 expect((await first.get('/api/recurring')).body).toEqual(before)
 expect((await first.get('/api/transactions')).body).toHaveLength(1)
 await first.post('/api/recurring/sync').send({}).expect(200)
 expect((await first.get('/api/transactions')).body).toHaveLength(1)
})


test('SPEC 29 cloud evaluation and delivery claims are atomic, persisted and isolated; corrections resolve without duplicate alerts',async()=>{
 const owner='4'.repeat(64),scoped=openCloudDatabase(config,transport,undefined,()=>new Date('2026-12-10T15:00:00Z'))
 await scoped.createGuest(owner)
 const plan=goal({type:'spending',name:'Food budget',category:'Food & Drink',startDate:'2026-12-01',endDate:'2026-12-31'}),record=transaction({amountPaise:81000,dateTime:'2026-12-10T10:00:00Z'})
 await scoped.createGoal(owner,plan);await scoped.insertBatch(owner,[record],'notification-fixture')
 const [a,b]=await Promise.all([scoped.evaluateNotifications(owner),scoped.evaluateNotifications(owner)])
 expect(a.items).toHaveLength(1);expect(b.items).toHaveLength(1);expect(unreadNotificationCount(a.items)).toBe(1)
 const key=a.items[0].key
 await scoped.changeNotification(owner,key,'read');expect(unreadNotificationCount((await scoped.evaluateNotifications(owner)).items)).toBe(0)
 await expect(scoped.changeNotification(guestB,key,'read')).rejects.toBeInstanceOf(DatabaseNotFound)
 await scoped.update(owner,record.id,{amountPaise:100});expect((await scoped.evaluateNotifications(owner)).items[0]).toMatchObject({active:false,state:'read'})
 await scoped.update(owner,record.id,{amountPaise:81000});expect((await scoped.evaluateNotifications(owner)).items[0]).toMatchObject({active:true,state:'read'})
 const prefs={...defaultNotificationPreferences,browserDelivery:true}
 await scoped.saveNotificationPreferences(owner,defaultNotificationPreferences,prefs)
 await expect(scoped.saveNotificationPreferences(owner,defaultNotificationPreferences,prefs)).rejects.toBeInstanceOf(DatabaseConflict)
 await scoped.changeNotification(owner,key,'unread')
 // Use the real clock for the SQL freshness check (not the historical evaluation fixture).
 await pg.query("update fintrk.notifications set data=jsonb_set(data,'{createdAt}',to_jsonb(to_char(now() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))) where guest_id=$1",[owner])
 const claims=await Promise.all([scoped.changeNotification(owner,key,'claim'),scoped.changeNotification(owner,key,'claimAndroid')]);expect(claims.filter(value=>value.claimed)).toHaveLength(1)
 expect((await scoped.changeNotification(owner,key,'claimAndroid')).claimed).toBe(false)
 await expect(scoped.changeNotification(guestB,key,'claimAndroid')).rejects.toBeInstanceOf(DatabaseNotFound)
 await scoped.resetGuest(owner);expect(await scoped.notificationState(owner)).toEqual({preferences:defaultNotificationPreferences,items:[]})
})

test('SPEC 29 migration moves notification preferences and read/dismiss history with their underlying records',async()=>{
 const {first,login}=await accountFixture()
 await first.get('/api/notifications').expect(200)
 const preferences={...defaultNotificationPreferences,dailyTime:'00:00',enabled:{...defaultNotificationPreferences.enabled,daily_logging:true}}
 const state=(await first.post('/api/notifications/preferences').send({expected:defaultNotificationPreferences,preferences}).expect(200)).body
 const key=state.items[0].key
 await first.post('/api/notifications/state').send({key,action:'dismiss'}).expect(200)
 const before=(await first.get('/api/notifications')).body
 await login(first);await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(200)
 expect((await first.get('/api/notifications')).body).toEqual(before)
})


test('SPEC 30 reports retrieve only the authenticated owner and never fall back to guest records on failed authorization',async()=>{
 const {app,first,second,login,users,flags}=await accountFixture(),period={type:'monthly',month:'2026-11'},guest=transaction({description:'Guest-only report record'})
 await first.post('/api/transactions').send(guest).expect(201);await login(first)
 const privateRecord=transaction({description:'Account-only report record',merchant:'Private merchant',notes:'Private notes'})
 await first.post('/api/transactions').send(privateRecord).expect(201)
 expect((await first.post('/api/reports/preview').send(period).expect(200)).body.records).toEqual([privateRecord])
 await login(second,users[1].email);expect((await second.post('/api/reports/preview').send(period).expect(200)).body.records).toEqual([])
 await request(app).post('/api/reports/preview').set('Cookie','fintrk_account=tampered').send(period).expect(401)
 flags.offline=true;await first.post('/api/reports/preview').send(period).expect(503)
 flags.offline=false;await first.post('/api/auth/sign-out').send({}).expect(200)
 expect((await first.post('/api/reports/preview').send(period).expect(200)).body.records).toEqual([guest])
})


test('SPEC 31 actual authenticated cloud routes persist encrypted grants, isolate users with RLS and enforce owner-scoped operation leases',async()=>{
 const googleCalls:{url:string;body:any}[]=[],json=(data:unknown)=>new Response(JSON.stringify(data)),google:typeof fetch=async(url,options={})=>{
  const target=String(url),body=options.body instanceof URLSearchParams?Object.fromEntries(options.body):options.body?JSON.parse(String(options.body)):null;googleCalls.push({url:target,body})
  if(target.endsWith('/token'))return json({access_token:'private-google-access',refresh_token:'private-google-refresh',expires_in:3600,scope:'openid email https://www.googleapis.com/auth/drive.file'})
  if(target.endsWith('/userinfo'))return json({sub:'google-cloud-fixture',email:'rohangoswami1134@gmail.com',email_verified:true})
  if(target.includes('/drive/v3/files?'))return json(options.method==='POST'?{id:'cloudWorkbook'}:{files:[]})
  if(target.includes('/drive/v3/files/'))return json({id:'cloudWorkbook',trashed:false})
  if(target.endsWith(':batchUpdate'))return json({spreadsheetId:'cloudWorkbook',replies:[{},{}]})
  return json({spreadsheetId:'cloudWorkbook',sheets:[{properties:{sheetId:0,title:'Transactions'}}]})
 }
 const {first,second,users,login,sessions,app}=await accountFixture(google)
 await first.post('/api/sheets/connect').send({confirmation:'CONNECT_GOOGLE_SHEETS'}).expect(401)
 await login(first);const start=await first.post('/api/sheets/connect').send({confirmation:'CONNECT_GOOGLE_SHEETS'}).expect(200),state=new URL(start.body.url).searchParams.get('state')
 await first.get(`/api/sheets/callback?state=${state}&code=cloud-code`).set('Sec-Fetch-Site','cross-site').expect('Location','/profile?sheets=complete')
 const connection=await first.post('/api/sheets/finish').send({}).expect(200);expect(connection.body.spreadsheetId).toBe('cloudWorkbook');expect(JSON.stringify(connection.body)).not.toContain('private-google')
 const owner=createHash('sha256').update(`account:${users[0].id}`).digest('hex'),row=(await pg.query<{data:string}>('select data from fintrk.google_sheets where guest_id=$1',[owner])).rows[0]
 expect(row.data.startsWith('v1.')).toBe(true);expect(row.data).not.toContain('private-google-refresh')
 await first.post('/api/transactions').send(transaction({dateTime:'2026-01-01T10:00:00Z'})).expect(201)
 await first.post('/api/sheets/update').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'cloudWorkbook'}).expect(200)
 await first.post('/api/sheets/update').send({spreadsheetId:'cloudWorkbook'}).expect(400)
 await login(second,users[1].email);expect((await second.get('/api/sheets/status').expect(200)).body.connected).toBe(false);await second.post('/api/sheets/update').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'cloudWorkbook'}).expect(409)
 const sessionFor=(user:string)=>Array.from(sessions).find(([,value])=>value.userId===user)![0]
 await pg.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role:'authenticated',sub:users[1].id,session_id:sessionFor(users[1].id)})]);expect((await tx.query('select data from fintrk.google_sheets where guest_id=$1',[owner])).rows).toEqual([])})
 await pg.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role:'authenticated',sub:users[0].id,session_id:sessionFor(users[0].id)})]);await tx.query("select public.fintrk_sheets('acquire',$1::jsonb)",[JSON.stringify({token:'lease-one'})])})
 await first.post('/api/sheets/update').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'cloudWorkbook'}).expect(409)
 await pg.query("update fintrk.google_sheets set lease_until=now()-interval '1 minute' where guest_id=$1",[owner]);await first.post('/api/sheets/update').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'cloudWorkbook'}).expect(200)
 await request(app).post('/api/sheets/update').set('Cookie','fintrk_account=tampered').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'cloudWorkbook'}).expect(401)
 expect(googleCalls.filter(call=>call.url.includes('/drive/v3/files?')&&call.body)).toHaveLength(1)
 await pg.query('delete from auth.users where id=$1',[users[0].id]);expect((await pg.query('select data from fintrk.google_sheets where guest_id=$1',[owner])).rows).toEqual([])
})


test('SPEC 32 account sync uses atomic receipts, commit ordering, owner authorization and destructive conflict checks',async()=>{
 const {first,second,users,login,app}=await accountFixture()
 await login(first);await login(second,users[1].email)
 const item=transaction(), create={operationId:randomUUID(),kind:'create',transaction:item}
 const apply=(agent:typeof first,op:unknown,owner=users[0].id)=>agent.post('/api/transactions/sync').set('X-FinTrk-Account',owner).send(op)
 await request(app).post('/api/transactions/sync').send(create).expect(401)
 await apply(second,create).expect(401)
 await apply(first,create).expect(200)
 await apply(first,create).expect(200)
 const edit={operationId:randomUUID(),kind:'update',id:item.id,patch:{description:'Offline change'}}
 await apply(first,edit).expect(200)
 await first.patch(`/api/transactions/${item.id}`).send({description:'Later server commit'}).expect(200)
 // Replaying a successful older operation cannot overwrite a newer commit.
 expect((await apply(first,edit).expect(200)).body[0].description).toBe('Later server commit')
 await apply(first,{...edit,patch:{description:'Reused operation'}}).expect(409)
 await apply(first,{operationId:randomUUID(),kind:'delete',id:item.id,expected:item}).expect(409)
 const latest={...item,description:'Later server commit'},remove={operationId:randomUUID(),kind:'delete',id:item.id,expected:latest}
 await apply(first,remove).expect(200);await apply(first,remove).expect(200)
 await apply(first,{...edit,operationId:randomUUID()}).expect(404)
 await apply(second,{...edit,operationId:randomUUID()},users[1].id).expect(404)
 expect((await first.get('/api/transactions')).body).toEqual([])
})


test('SPEC 32 offline cascade deletion rejects newly linked refunds before any destructive change',async()=>{
 const {first,users,login}=await accountFixture();await login(first)
 const item=transaction({amountPaise:10000}),refund=transaction({amountPaise:1000,refundOf:item.id})
 await first.post('/api/transactions').send(item).expect(201)
 const deletion={operationId:randomUUID(),kind:'delete',id:item.id,expected:item,resolveRefunds:true,expectedRefunds:[]}
 await first.post('/api/transactions').send(refund).expect(201)
 const apply=(op:unknown)=>first.post('/api/transactions/sync').set('X-FinTrk-Account',users[0].id).send(op)
 await apply(deletion).expect(409)
 expect((await first.get('/api/transactions')).body).toHaveLength(2)
 await apply({...deletion,expectedRefunds:[refund]}).expect(200)
 expect((await first.get('/api/transactions')).body).toEqual([])
})


test('profile appearance persists across independent authenticated sessions, partial updates and sign-out while remaining owner-isolated',async()=>{
 const {first,second,users,login}=await accountFixture();await login(first);await login(second,users[1].email)
 expect((await first.patch('/api/profile').send({appearance:'light'}).expect(200)).body.appearance).toBe('light')
 await first.patch('/api/profile').send({voiceLanguage:'Hindi'}).expect(200)
 expect((await first.get('/api/profile').expect(200)).body).toMatchObject({appearance:'light',voiceLanguage:'Hindi'})
 expect((await second.get('/api/profile').expect(200)).body.appearance).toBeUndefined()
 await first.patch('/api/profile').send({appearance:'invalid'}).expect(400)
 await first.post('/api/auth/sign-out').send({}).expect(200)
 await login(second,users[0].email)
 expect((await second.get('/api/profile').expect(200)).body.appearance).toBe('light')
})

test('SPEC 34 cloud personalization persists per authenticated user and rejects invalid aliases',async()=>{
 const {first,second,users,login}=await accountFixture();await login(first);await login(second,users[1].email)
 const personalization={interfaceLanguage:'hi',assistantLanguage:'Marathi',dashboardPeriod:'week',preferredPaymentMethod:'Cash',weekStart:0,textSize:'extra-large',reducedMotion:'reduce',highContrast:true,simplifiedDashboard:true,aliases:[{phrase:'Daily auto',description:'Office commute',merchant:'Local auto'}]}
 await first.patch('/api/profile').send({personalization}).expect(200)
 await first.patch('/api/profile').send({displayName:'Account A'}).expect(200)
 expect((await first.get('/api/profile')).body.personalization).toEqual(personalization)
 expect((await second.get('/api/profile')).body.personalization).toBeUndefined()
 await first.patch('/api/profile').send({personalization:{...personalization,aliases:[...personalization.aliases,...personalization.aliases]}}).expect(400)
 await first.post('/api/auth/sign-out').send({}).expect(200);await login(second,users[0].email)
 expect((await second.get('/api/profile')).body.personalization).toEqual(personalization)
})

test('SPEC 34 explicit guest migration transfers preferences only into an empty account profile',async()=>{
 const {first,login}=await accountFixture()
 const personalization={interfaceLanguage:'mr',assistantLanguage:'Hindi',aliases:[{phrase:'Daily auto',description:'Office commute'}]}
 const saved=(await first.patch('/api/profile').send({appearance:'dark',personalization}).expect(200)).body
 await login(first)
 await first.post('/api/auth/migrate-guest').send({confirmation:'MIGRATE_GUEST_DATA'}).expect(200)
 expect((await first.get('/api/profile')).body).toEqual(saved)
})

test('cloud recurring backfill atomically excludes its source, enforces reviewed counts and deduplicates retries',async()=>{
 const {first,second,users,login}=await accountFixture();await login(first);await login(second,users[1].email)
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),start=new Date(Date.parse(today+'T00:00Z')-2*86400000).toISOString().slice(0,10)
 const original=transaction({dateTime:start+'T12:00:00+05:30'})
 await first.post('/api/transactions').send(original).expect(201)
 const rule={id:randomUUID(),description:original.description,type:original.type,amountPaise:original.amountPaise,category:original.category,paymentMethod:original.paymentMethod,frequency:'daily',startDate:start,nextDate:start,endDate:null,status:'active',subscription:false,sourceTransactionId:original.id}
 const change={operation:'rule',requestId:randomUUID(),confirmation:'SAVE_RECURRING_RULE',expected:null,rule,history:{choice:'backfill',throughDate:today,count:2}}
 await first.post('/api/recurring/change').send({...change,history:{...change.history,count:3}}).expect(409)
 expect((await first.get('/api/recurring')).body.rules).toEqual([])
 await second.post('/api/recurring/change').send(change).expect(404)
 const applied=await first.post('/api/recurring/change').send(change).expect(200)
 expect(applied.body.occurrences).toHaveLength(3);expect(applied.body.occurrences.every((item:{status:string})=>item.status==='confirmed')).toBe(true)
 await first.post('/api/recurring/change').send(change).expect(200)
 const records=(await first.get('/api/transactions').expect(200)).body
 expect(records).toHaveLength(3);expect(records.filter((item:{id:string})=>item.id===original.id)).toHaveLength(1)
 expect(records.every((item:{dateTime:string})=>new Date(item.dateTime)<=new Date(today+'T23:59:59+05:30'))).toBe(true)
 expect((await second.get('/api/transactions')).body).toEqual([])
})

// Give the 501-record volume check room to finish in local PostgreSQL WebAssembly.
test('cloud backfill commits more than one transaction-service batch without truncating history',async()=>{
 const {first,login}=await accountFixture();await login(first)
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),start=new Date(Date.parse(today+'T00:00Z')-500*86400000).toISOString().slice(0,10)
 const rule={id:randomUUID(),description:'Daily history',type:'expense',amountPaise:10000,category:'Other',paymentMethod:'Cash',frequency:'daily',startDate:start,nextDate:start,endDate:today,status:'active',subscription:false,sourceTransactionId:null}
 const change={operation:'rule',requestId:randomUUID(),confirmation:'SAVE_RECURRING_RULE',expected:null,rule,history:{choice:'backfill',throughDate:today,count:501}}
 const state=(await first.post('/api/recurring/change').send(change).expect(200)).body
 expect(state.occurrences).toHaveLength(501);expect(state.rules[0].nextDate).toBeNull()
 await first.post('/api/recurring/change').send(change).expect(200)
 const records=(await first.get('/api/transactions').expect(200)).body
 expect(records).toHaveLength(501);expect(new Set(records.map((record:{id:string})=>record.id)).size).toBe(501)
},60_000)


test('SPEC 36 every financial mutation/export rejects a different authenticated account header',async()=>{
 const {first,second,users,login}=await accountFixture()
 await login(first);await login(second,users[1].email)
 const item=transaction(),plan=goal(),conversation=randomUUID(),operation=randomUUID()
 await first.post('/api/transactions').send(item).expect(201);await first.post('/api/goals').send(plan).expect(201)
 const endpoints:[string,string][]=[
 ['post','/api/transactions'],['post','/api/transactions/batch'],['post','/api/transactions/sync'],['patch',`/api/transactions/${item.id}`],['delete',`/api/transactions/${item.id}`],['post',`/api/transactions/${item.id}/restore`],
 ['post','/api/goals'],['patch',`/api/goals/${plan.id}`],['delete',`/api/goals/${plan.id}`],['post',`/api/goals/${plan.id}/renew`],['post',`/api/goals/${plan.id}/contributions`],
 ['post','/api/assistant/planning/select'],['post','/api/assistant/planning/confirm'],['delete',`/api/assistant/conversation/${conversation}`],
 ['post','/api/recurring/sync'],['post','/api/recurring/change'],['post','/api/notifications/evaluate'],['post','/api/notifications/preferences'],['post','/api/notifications/state'],
 ['post','/api/reports/preview'],['post','/api/sheets/connect'],['post','/api/sheets/finish'],['post','/api/sheets/update'],['post','/api/sheets/recover'],['post','/api/sheets/replace'],['post','/api/sheets/disconnect'],['patch','/api/profile'],['post','/api/guest/reset']]
 for(const [method,path] of endpoints){const response=await (second as any)[method](path).set('X-FinTrk-Account',users[0].id).send({requestId:operation}).expect(401);expect(JSON.stringify(response.body)).not.toContain(item.description)}
 // Without a forged header, real RLS/repository ownership must still reject foreign IDs.
 await second.patch(`/api/transactions/${item.id}`).send({amountPaise:999}).expect(404)
 await second.delete(`/api/transactions/${item.id}`).send({}).expect(404)
 await second.post(`/api/transactions/${item.id}/restore`).send({confirmation:'RESTORE_TRANSACTION'}).expect(404)
 await second.patch(`/api/goals/${plan.id}`).send({name:'Stolen'}).expect(404)
 await second.delete(`/api/goals/${plan.id}`).send({}).expect(404)
 await second.post(`/api/goals/${plan.id}/renew`).send({confirmation:'RENEW_BUDGET',requestId:randomUUID()}).expect(404)
 await second.post(`/api/goals/${plan.id}/contributions`).send({id:randomUUID(),goalId:plan.id,amountPaise:100,date:'2026-12-18'}).expect(404)
 const report=await second.post('/api/reports/preview').send({type:'yearly',year:2026}).expect(200)
 expect(report.body.records).toEqual([])
 expect((await first.get('/api/transactions')).body).toEqual([item]);expect((await first.get('/api/goals')).body.goals).toEqual([plan])
 await second.post('/api/transactions').send({...item,guest_id:'claimed-owner'}).expect(400)
 await second.post('/api/goals').send({...plan,user_id:users[0].id}).expect(400)
})

test('SPEC 36 deletion covers all managed rows, severs usage linkage, defeats stale quota replay and revokes old sessions',async()=>{
 const {first,second,users,login,app}=await accountFixture()
 const loginResult=await login(first);const oldCookie=loginResult.headers['set-cookie'][0].split(';')[0]
 await login(second,users[1].email)
 const item=transaction(),plan=goal(),ruleId=randomUUID(),owner=createHash('sha256').update(`account:${users[0].id}`).digest('hex'),otherOwner=createHash('sha256').update(`account:${users[1].id}`).digest('hex')
 await first.post('/api/transactions').send(item).expect(201);await first.post('/api/goals').send(plan).expect(201)
 await first.post(`/api/goals/${plan.id}/contributions`).send({id:randomUUID(),goalId:plan.id,amountPaise:100,date:'2026-11-29'}).expect(201)
 await first.patch('/api/profile').send({displayName:'Private account profile'}).expect(200)
 const kept=transaction({description:'Other account stays intact'});await second.post('/api/transactions').send(kept).expect(201)
 await pg.query('insert into fintrk.recurring_rules(guest_id,id,data) values($1,$2,$3::jsonb)',[owner,ruleId,JSON.stringify({id:ruleId})])
 await pg.query('insert into fintrk.recurring_occurrences(guest_id,rule_id,due_date,data) values($1,$2,$3,$4::jsonb)',[owner,ruleId,'2026-12-18',JSON.stringify({ruleId,dueDate:'2026-12-18'})])
 await pg.query('insert into fintrk.notification_preferences(guest_id,data) values($1,$2::jsonb)',[owner,'{}'])
 await pg.query('insert into fintrk.notifications(guest_id,key,data) values($1,$2,$3::jsonb)',[owner,'security-fixture',JSON.stringify({key:'security-fixture'})])
 await pg.query('insert into fintrk.google_sheets(guest_id,data) values($1,$2)',[owner,'encrypted-fixture-unreadable-without-the-original-key'])
 await pg.query('insert into fintrk.guest_migrations(guest_id,user_id) values($1,$2)',[randomBytes(32).toString('hex'),users[0].id])
 const ownedTables=['transactions','transaction_requests','goals','goal_contributions','profiles','recurring_rules','recurring_occurrences','notifications','notification_preferences','google_sheets']
 const sessionForOther=Array.from((await pg.query<{id:string}>('select id from auth.sessions where user_id=$1',[users[1].id])).rows)[0].id
 for(const table of ownedTables){
  const original=(await pg.query<{row:unknown}>(`select to_jsonb(t) as row from fintrk.${table} t where guest_id=$1 limit 1`,[owner])).rows[0].row
  await pg.transaction(async tx=>{
   await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role:'authenticated',sub:users[1].id,session_id:sessionForOther})])
   expect((await tx.query(`select 1 from fintrk.${table} where guest_id=$1`,[owner])).rows,table).toEqual([])
   expect((await tx.query(`update fintrk.${table} set guest_id=guest_id where guest_id=$1 returning guest_id`,[owner])).rows,table).toEqual([])
   expect((await tx.query(`delete from fintrk.${table} where guest_id=$1 returning guest_id`,[owner])).rows,table).toEqual([])
  })
  await expect(pg.transaction(async tx=>{
   await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role:'authenticated',sub:users[1].id,session_id:sessionForOther})])
   await tx.query(`insert into fintrk.${table} overriding system value select (jsonb_populate_record(null::fintrk.${table},$1::jsonb)).*`,[JSON.stringify(original)])
  }),table).rejects.toMatchObject({code:'42501'})
 }
 const events=[{id:randomUUID(),requestId:randomUUID(),owner,kind:'llm',model:'qwen/qwen3.8-27b',at:Date.now(),tokens:150,seconds:0},{id:randomUUID(),owner:otherOwner,kind:'llm',model:'qwen/qwen3.8-27b',at:Date.now(),tokens:200,seconds:0}]
 await pg.query('update fintrk.ai_usage set state=$1::jsonb,revision=revision+1',[JSON.stringify({events})])
 const before=(await pg.query<{revision:number}>('select revision from fintrk.ai_usage')).rows[0].revision
 await first.post('/api/auth/delete-code').send({}).expect(200)
 const deleted=await first.delete('/api/auth/account').send({confirmation:'DELETE_ACCOUNT',code:'654321'}).expect(200)
 expect(deleted.body.warning).toMatch(/Google access revocation could not be confirmed/)

 for(const table of ownedTables)expect((await pg.query(`select 1 from fintrk.${table} where guest_id=$1`,[owner])).rows,table).toEqual([])
 expect((await pg.query('select 1 from fintrk.guest_sessions where id=$1',[owner])).rows).toEqual([])
 expect((await pg.query('select 1 from fintrk.guest_migrations where user_id=$1',[users[0].id])).rows).toEqual([])
 const state=(await pg.query<{state:{events:any[]};revision:number}>('select state,revision from fintrk.ai_usage')).rows[0]
 expect(JSON.stringify(state.state)).not.toContain(owner);expect(JSON.stringify(state.state)).not.toContain(events[0].requestId)
 expect(state.state.events.reduce((sum,item)=>sum+item.tokens,0)).toBe(350);expect(state.state.events[1].owner).toBe(otherOwner)
 const save=async(revision:number)=>pg.transaction(async tx=>{await tx.exec('set local role service_role');await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role:'service_role'})]);return(await tx.query<{saved:boolean}>('select public.fintrk_ai_usage($1,$2,$3::jsonb) as saved',['save',revision,JSON.stringify({events})])).rows[0].saved})
 expect(await save(before)).toBe(false);expect(await save(state.revision)).toBe(true)
 expect(JSON.stringify((await pg.query('select state from fintrk.ai_usage')).rows)).not.toContain(owner)
 await request(app).get('/api/transactions').set('Cookie',oldCookie).expect(401)
 expect((await second.get('/api/transactions')).body).toEqual([kept])
 const policies=(await pg.query<{relname:string;relrowsecurity:boolean;relforcerowsecurity:boolean}>("select relname,relrowsecurity,relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='fintrk' and relname=any($1::text[])",[ownedTables])).rows
 expect(policies.every(row=>row.relrowsecurity&&row.relforcerowsecurity)).toBe(true)
 // Feedback is not implemented/stored: do not invent a new collection for this audit.
 expect((await pg.query("select tablename from pg_tables where schemaname='fintrk' and tablename like '%feedback%'")).rows).toEqual([])
})


test('SPEC 36 migration unlinks pre-existing orphaned usage without resetting aggregate quotas',()=>{
 expect(legacyUsageAfterMigration.events[0]).toMatchObject({owner:'deleted-account',tokens:25})
 expect(legacyUsageAfterMigration.events[0].requestId).toBeUndefined()
 expect(JSON.stringify(legacyUsageAfterMigration)).not.toContain('f'.repeat(64))
})
