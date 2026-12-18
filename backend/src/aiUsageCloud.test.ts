import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
import {beforeAll,afterAll,expect,test} from 'vitest'
import {readConfig} from './config.ts'
import {openCloudDatabase} from './cloudDatabase.ts'
import {AIUsage} from './aiUsage.ts'

const pg=new PGlite()
beforeAll(async()=>{
 await pg.exec(`create role anon;create role authenticated;create role service_role;create schema fintrk;create schema auth;
 create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;`)
 await pg.exec(readFileSync(new URL('../migrations/014_ai_usage.sql',import.meta.url),'utf8'))
},30000)
afterAll(async()=>{await pg.close()})
async function sql(role:string,operation:string,revision=0,state={events:[] as unknown[]}){
 return pg.transaction(async tx=>{
  await tx.exec(`set local role ${role}`)
  await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role})])
  return (await tx.query<{value:unknown}>('select public.fintrk_ai_usage($1,$2,$3::jsonb) as value',[operation,revision,JSON.stringify(state)])).rows[0].value
 })
}
test.each(['anon','authenticated'])('cloud quota and global usage cannot be accessed or rewritten by %s',async role=>{
 await expect(sql(role,'read')).rejects.toMatchObject({code:'42501'})
 await expect(sql(role,'save')).rejects.toMatchObject({code:'42501'})
 await expect(pg.transaction(async tx=>{await tx.exec(`set local role ${role}`);await tx.query('select * from fintrk.ai_usage')})).rejects.toMatchObject({code:'42501'})
})
test('actual cloud adapter uses service-only RPC and optimistic writes reject stale reservations',async()=>{
 const secret='sb_secret_fintrk_evaluation_only'
 const config=readConfig({SUPABASE_URL:'https://test.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_test',SUPABASE_JWT_SECRET:'test-signing-secret-at-least-32-characters',SUPABASE_SERVICE_ROLE_KEY:secret})
 const transport:typeof fetch=async(_url,options)=>{
  expect(String(_url)).toContain('/rpc/fintrk_ai_usage');expect(new Headers(options?.headers).get('apikey')).toBe(secret)
  const body=JSON.parse(String(options?.body))
  const value=await sql('service_role',body.p_operation,body.p_revision,body.p_state)
  return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}})
 }
 const repository=openCloudDatabase(config,transport),first=await repository.readAIUsage()
 expect(await repository.saveAIUsage(first.revision,{events:[]})).toBe(true)
 expect(await repository.saveAIUsage(first.revision,{events:[]})).toBe(false)
 const usage=new AIUsage(repository,config)
 await usage.reserve('account-owner','llm','qwen/qwen3.8-27b',100,0)
 expect((await new AIUsage(openCloudDatabase(config,transport),config).summary('account-owner')).user.llmRequests).toBe(1)
})
test('cloud mode without a service credential fails closed for AI quota, without SQLite fallback',async()=>{
 const repository=openCloudDatabase(readConfig({SUPABASE_URL:'https://test.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_test',SUPABASE_JWT_SECRET:'test-signing-secret-at-least-32-characters'}))
 await expect(repository.readAIUsage()).rejects.toThrow(/Cloud storage is unavailable/)
})
