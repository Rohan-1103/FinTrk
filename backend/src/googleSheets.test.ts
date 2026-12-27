import {afterEach,expect,test} from 'vitest'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import express from 'express'
import request from 'supertest'
import {createGoogleSheets,sheetsScope,sheetsVault,SheetsError} from './googleSheets.ts'
import {createSheetsRouter} from './sheetsRoutes.ts'
import {readConfig} from './config.ts'
import {openDatabase,DatabaseConflict,type TransactionDatabase} from './database.ts'
import type {Transaction} from '@fintrk/transactions'
const config=()=>readConfig({SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_sheets_fixture',SUPABASE_JWT_SECRET:'local-test-signing-secret-not-used-on-any-live-project',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_sheets_fixture',GOOGLE_CLIENT_ID:'local-test-client',GOOGLE_CLIENT_SECRET:'local-test-client-secret',GOOGLE_REDIRECT_URI:'http://127.0.0.1/api/sheets/callback',GOOGLE_TOKEN_ENCRYPTION_KEY:randomBytes(32).toString('base64')})
const databases:TransactionDatabase[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))
const account=randomUUID(),owner=createHash('sha256').update(`account:${account}`).digest('hex'),otherAccount=randomUUID(),other=createHash('sha256').update(`account:${otherAccount}`).digest('hex')
const record=(patch:Partial<Transaction>={}):Transaction=>({id:randomUUID(),description:'=SUM(1,2)',type:'expense',amountPaise:4001,category:'Food & Drink',paymentMethod:'UPI',dateTime:'2026-12-09T12:00:00Z',source:'manual',merchant:'Shop',notes:'Private notes',...patch})
function fixture(){
 const cfg=config(),db=openDatabase(':memory:');databases.push(db);db.createGuest(owner);db.createGuest(other)
 let instant=new Date('2026-12-10T06:00:00Z'),createdCount=0
 const files=new Map<string,{id:string;creation:string;title:string;sheetId:number;rows:string[][]}>(),calls:{url:string;body:any;authorization:string|null}[]=[],flags={trashed:false,expired:false,invalidGrant:false,denied:false,missing:false,rate:false,writeFail:false,partial:false,loseCreate:false,loseUpdate:false,googleSub:'google-one'}
 const json=(data:unknown,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers})
 const transport:typeof fetch=async(url,options={})=>{
  const target=String(url),headers=new Headers(options.headers),form=options.body instanceof URLSearchParams?Object.fromEntries(options.body):null,body=form??(options.body?JSON.parse(String(options.body)):null)
  calls.push({url:target,body,authorization:headers.get('Authorization')})
  if(target==='https://oauth2.googleapis.com/token'){
   if(body.grant_type==='refresh_token'&&flags.invalidGrant)return json({error:'invalid_grant',refresh_token:'DO_NOT_EXPOSE'},400)
   return json({access_token:body.grant_type==='refresh_token'?'access-refreshed':'access-initial',refresh_token:body.grant_type==='authorization_code'?'refresh-private-token':undefined,expires_in:3600,scope:`openid email ${sheetsScope}`})
  }
  if(target==='https://openidconnect.googleapis.com/v1/userinfo')return json({sub:flags.googleSub,email:'rohangoswami1134@gmail.com',email_verified:true})
  if(target==='https://oauth2.googleapis.com/revoke')return json({})
  if(headers.get('Authorization')==='Bearer access-initial'&&flags.expired){flags.expired=false;return json({error:'expired'},401)}
  if(flags.denied)return json({error:{message:'Private provider diagnostic'}},403)
  if(flags.rate)return json({error:'quota'},429,{'Retry-After':'60'})
  if(target.startsWith('https://www.googleapis.com/drive/v3/files?')){
   if(options.method==='POST'){
    const id=`workbook_${++createdCount}`;files.set(id,{id,creation:body.appProperties.fintrkCreation,title:'Sheet1',sheetId:0,rows:[]})
    if(flags.loseCreate){flags.loseCreate=false;throw new Error('connection lost after creation')}
    return json({id})
   }
   const query=new URL(target).searchParams.get('q')!;return json({files:[...files.values()].filter(file=>query.includes(file.creation)).map(file=>({id:file.id}))})
  }
  if(target.startsWith('https://www.googleapis.com/drive/v3/files/')){const file=files.get(new URL(target).pathname.split('/').at(-1)!);return file&&!flags.missing?json({id:file.id,trashed:flags.trashed}):json({error:'missing'},404)}
  const match=/spreadsheets\/([^?:]+)/.exec(target),file=match?files.get(match[1]):undefined
  if(!file||flags.missing)return json({error:'missing'},404)
  if(target.includes(':batchUpdate')){
   if(flags.writeFail)return json({error:'invalid range'},400)
   const property=body.requests[0].updateSheetProperties?.properties??body.requests[0].addSheet.properties;file.title=property.title;file.sheetId=property.sheetId
   file.rows=body.requests[1].updateCells.rows.map((row:any)=>row.values.map((cell:any)=>cell.userEnteredValue.stringValue))
   if(flags.loseUpdate){flags.loseUpdate=false;throw new Error('lost update response')}
   return json(flags.partial?{spreadsheetId:file.id}:{spreadsheetId:file.id,replies:[{},{}]})
  }
  return json({spreadsheetId:file.id,sheets:[{properties:{sheetId:file.sheetId,title:file.title}}]})
 }
 const service=createGoogleSheets(cfg,transport,()=>instant)
 const authorize=async(who=owner,user=account)=>{const start=await service.connect(db,who,user);return {start,result:await service.finish(db,who,user,{...start.flow,code:'fixture-code'})}}
 const advance=(milliseconds:number)=>{instant=new Date(instant.getTime()+milliseconds)}
 return {cfg,db,service,transport,files,calls,flags,authorize,advance,now:()=>instant,json}
}

test('file-specific OAuth uses state and PKCE, creates exactly one empty workbook, encrypts tokens and reuses it after reconnect',async()=>{
 const f=fixture(),{start,result}=await f.authorize(),url=new URL(start.url)
 expect(url.searchParams.get('scope')).toBe(`openid email ${sheetsScope}`);expect(url.searchParams.get('scope')).not.toContain('/auth/spreadsheets');expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(start.flow.verifier).digest('base64url'));expect(url.searchParams.get('access_type')).toBe('offline')
 expect(result.spreadsheetId).toBe('workbook_1');expect(result.connected).toBe(true);expect(f.files.get('workbook_1')).toMatchObject({title:'Transactions',rows:[expect.arrayContaining(['Transaction ID','Notes'])]})
 expect(f.calls.find(call=>call.url.includes('/drive/v3/files?')&&call.body)?.body).toMatchObject({name:'FinTrk - Transactions',mimeType:'application/vnd.google-apps.spreadsheet'})
 const stored=f.db.getSheetsData(owner)!;expect(stored.startsWith('v1.')).toBe(true);expect(stored).not.toContain('refresh-private-token');expect(stored).not.toContain('access-initial');expect(JSON.stringify(result)).not.toContain('token');expect(JSON.stringify(result)).not.toContain('local-test-client-secret')
 await f.service.disconnect(f.db,owner);expect((await f.service.status(f.db,owner)).spreadsheetId).toBe('workbook_1');await f.authorize();expect(f.files.size).toBe(1)
 expect(f.calls.filter(call=>call.url.includes('/drive/v3/files?')&&call.body)).toHaveLength(1)
})

test('full atomic refresh includes all historical confirmed records, corrections and refunds, removes deleted rows and excludes future records',async()=>{
 const f=fixture();await f.authorize();const original=record(),refund=record({amountPaise:1001,refundOf:original.id}),day=record({timePrecision:'day',dateTime:'2026-12-10T12:00:00Z'})
 const records=[original,refund,day,record({dateTime:'2026-12-11T00:00:00Z'}),record({dateTime:'2026-12-10T12:00:00Z'})]
 f.db.insertBatch(owner,records,'lifetime')
 const result=await f.service.update(f.db,owner,'workbook_1');expect(result.lastExportCount).toBe(3)
 const file=f.files.get('workbook_1')!;expect(file.rows).toHaveLength(4);expect(file.rows.some(row=>row[4]==='Refund'&&row[5]==='10.01')).toBe(true);expect(file.rows.some(row=>row[3]==='=SUM(1,2)')).toBe(true)
 const batch=f.calls.filter(call=>call.url.includes(':batchUpdate')).at(-1)!.body;expect(batch.requests).toHaveLength(2);expect(batch.requests[0].updateSheetProperties.fields).toBe('title,gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount');expect(batch.requests[1].updateCells.fields).toBe('userEnteredValue');expect(batch.requests[1].updateCells.range).not.toHaveProperty('endRowIndex');expect(JSON.stringify(batch)).not.toContain('formulaValue')
 f.db.update(owner,original.id,{amountPaise:3501});await f.service.update(f.db,owner,'workbook_1');expect(file.rows.find(row=>row[0]===original.id)![5]).toBe('35.01')
 f.db.remove(owner,day.id);await f.service.update(f.db,owner,'workbook_1');expect(file.rows).toHaveLength(3);expect(f.files.size).toBe(1)
})

test('expired access tokens refresh server-side, and provider 401 triggers at most one refresh before a repeated update',async()=>{
 const f=fixture();await f.authorize();f.advance(3600000);await f.service.update(f.db,owner,'workbook_1');expect(f.calls.filter(call=>call.body?.grant_type==='refresh_token')).toHaveLength(1)
 const g=fixture();await g.authorize();g.flags.expired=true;await g.service.update(g.db,owner,'workbook_1');expect(g.calls.filter(call=>call.body?.grant_type==='refresh_token')).toHaveLength(1);expect(g.files.size).toBe(1)
})

test('revoked refresh tokens and denied Google permissions require reconnection without revealing provider secrets',async()=>{
 const f=fixture();await f.authorize();f.advance(3600000);f.flags.invalidGrant=true;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:401,message:expect.stringContaining('Reconnect')});expect(await f.service.status(f.db,owner)).toMatchObject({connected:false,reconnectRequired:true,spreadsheetId:'workbook_1'})
 const g=fixture();await g.authorize();g.flags.denied=true;await expect(g.service.update(g.db,owner,'workbook_1')).rejects.toMatchObject({status:403,message:expect.not.stringContaining('Private provider')});expect((await g.service.status(g.db,owner)).reconnectRequired).toBe(true)
})

test('missing workbooks do not cause implicit creation; explicit replacement creates one new empty workbook',async()=>{
 const f=fixture();await f.authorize();f.files.delete('workbook_1');await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:409});expect((await f.service.status(f.db,owner)).missing).toBe(true);expect(f.files.size).toBe(0)
 const result=await f.service.replace(f.db,owner,'workbook_1');expect(result.missing).toBe(false);expect(f.files.size).toBe(1);expect(f.files.get(result.spreadsheetId!)!.rows).toHaveLength(1)
 await expect(f.service.replace(f.db,owner,result.spreadsheetId)).rejects.toMatchObject({status:409,message:expect.stringContaining('still exists')})
})

test('lost workbook creation acknowledgements recover the same tagged file without a second creation',async()=>{
 const f=fixture();f.flags.loseCreate=true;await expect(f.authorize()).rejects.toMatchObject({uncertain:true});expect(f.files.size).toBe(1);expect((await f.service.status(f.db,owner)).creationUncertain).toBe(true)
 f.advance(186000);const result=await f.service.recover(f.db,owner);expect(result.spreadsheetId).toBe('workbook_1');expect(f.files.size).toBe(1);expect(f.calls.filter(call=>call.url.includes('/drive/v3/files?')&&call.body)).toHaveLength(1)
})

test('rate limits respect a persisted cooldown and explicit retries never create another workbook',async()=>{
 const f=fixture();await f.authorize();f.flags.rate=true;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:429,retrySeconds:60});const count=f.calls.length
 f.flags.rate=false;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:429});expect(f.calls).toHaveLength(count);f.advance(61000);await f.service.update(f.db,owner,'workbook_1');expect(f.files.size).toBe(1)
})

test('rejected batches preserve prior rows, partial acknowledgements do not claim success and safe refreshes recover unknown outcomes',async()=>{
 const f=fixture();await f.authorize();const item=record();f.db.insertBatch(owner,[item],'initial');await f.service.update(f.db,owner,'workbook_1');const prior=structuredClone(f.files.get('workbook_1')!.rows),timestamp=(await f.service.status(f.db,owner)).lastExportAt
 f.db.update(owner,item.id,{description:'Corrected'});f.flags.writeFail=true;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:400});expect(f.files.get('workbook_1')!.rows).toEqual(prior);expect((await f.service.status(f.db,owner)).uncertain).toBe(false)
 f.flags.writeFail=false;f.flags.partial=true;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toThrow();expect(await f.service.status(f.db,owner)).toMatchObject({uncertain:true,lastExportAt:timestamp})
 f.flags.partial=false;f.advance(186000);await f.service.update(f.db,owner,'workbook_1');expect(await f.service.status(f.db,owner)).toMatchObject({uncertain:false,lastExportCount:1})
})

test('session-bound flows reject reuse, different owners and different Google accounts; ciphertext cannot cross owners',async()=>{
 const f=fixture(),start=await f.service.connect(f.db,owner,account)
 await expect(f.service.finish(f.db,other,otherAccount,{...start.flow,code:'code'})).rejects.toMatchObject({status:401});expect((await f.service.status(f.db,other)).connected).toBe(false)
 await f.service.finish(f.db,owner,account,{...start.flow,code:'code'});await f.service.finish(f.db,owner,account,{...start.flow,code:'code'});expect(f.files.size).toBe(1)
 f.flags.googleSub='different-google';await expect(f.authorize()).rejects.toMatchObject({status:409});expect(f.files.size).toBe(1)
 const lease=randomUUID();f.db.acquireSheetsLease(other,lease,f.now().getTime());f.db.saveSheetsData(other,lease,f.db.getSheetsData(owner)!,f.now().getTime());f.db.releaseSheetsLease(other,lease);await expect(f.service.status(f.db,other)).rejects.toMatchObject({status:503})
})

test('encrypted settings survive key rotation and reject tampering; concurrent actions use owner-scoped persistent leases',async()=>{
 const f=fixture();await f.authorize();const encrypted=f.db.getSheetsData(owner)!,rotated={...f.cfg,GOOGLE_TOKEN_ENCRYPTION_KEY:randomBytes(32).toString('base64'),GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS:f.cfg.GOOGLE_TOKEN_ENCRYPTION_KEY}
 expect(sheetsVault(rotated).open(encrypted,owner)).toMatchObject({spreadsheetId:'workbook_1'});expect(()=>sheetsVault(rotated).open(encrypted.slice(0,-10)+'corrupt',owner)).toThrow(SheetsError)
 const lease=randomUUID();f.db.acquireSheetsLease(owner,lease,f.now().getTime());await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toBeInstanceOf(DatabaseConflict);expect(await f.service.status(f.db,other)).toMatchObject({connected:false});f.db.releaseSheetsLease(owner,lease)
})

test('absent or incomplete Google credentials disable only the optional integration',async()=>{
 const f=fixture(),unconfigured=createGoogleSheets(readConfig({}),async()=>{throw new Error('must not call Google')});expect(unconfigured.configured).toBe(false);expect(await unconfigured.status(f.db,null)).toMatchObject({configured:false,authenticated:false,connected:false})
 expect(createGoogleSheets({...f.cfg,GOOGLE_CLIENT_SECRET:undefined}).configured).toBe(false);expect(createGoogleSheets({...f.cfg,GOOGLE_TOKEN_ENCRYPTION_KEY:'bad-key'}).configured).toBe(false)
})

function sheetsApp(f:ReturnType<typeof fixture>) {
 const app=express(),guard:express.RequestHandler=(req,res,next)=>{if(req.get('X-Test-Account')==='owner'){res.locals.account={id:account,email:'rohangoswami1134@gmail.com'};res.locals.accountOwner=owner;res.locals.repository=f.db}else if(req.get('X-Test-Account')==='other'){res.locals.account={id:otherAccount,email:'thefragrancetake@gmail.com'};res.locals.accountOwner=other;res.locals.repository=f.db}next()}
 app.use('/api/sheets',createSheetsRouter(f.cfg,f.db,guard,f.now,f.transport))
 return app
}

test('HTTP OAuth callback needs its bound cookie and same authenticated owner, and every export/replacement requires explicit confirmation',async()=>{
 const f=fixture(),app=sheetsApp(f),user=request.agent(app)
 await user.post('/api/sheets/connect').send({confirmation:'CONNECT_GOOGLE_SHEETS'}).expect(401)
 const start=await user.post('/api/sheets/connect').set('X-Test-Account','owner').send({confirmation:'CONNECT_GOOGLE_SHEETS'}).expect(200),url=new URL(start.body.url)
 expect(start.headers['set-cookie'][0]).toContain('HttpOnly');expect(start.headers['set-cookie'][0]).toContain('SameSite=Lax');expect(start.body).not.toHaveProperty('flow')
 await request(app).get(`/api/sheets/callback?state=${url.searchParams.get('state')}&code=code`).expect('Location','/profile?sheets=expired')
 await user.get(`/api/sheets/callback?state=${url.searchParams.get('state')}&code=code`).set('Sec-Fetch-Site','cross-site').expect('Location','/profile?sheets=complete')
 await user.post('/api/sheets/finish').set('X-Test-Account','other').send({}).expect(401)
 const finished=await user.post('/api/sheets/finish').set('X-Test-Account','owner').send({}).expect(200);expect(finished.body.connected).toBe(true);expect(JSON.stringify(finished.body)).not.toContain('refresh-private-token')
 await user.post('/api/sheets/update').set('X-Test-Account','owner').send({spreadsheetId:'workbook_1'}).expect(400)
 await user.post('/api/sheets/update').set('X-Test-Account','owner').set('Origin','https://attacker.test').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'workbook_1'}).expect(403)
 await user.post('/api/sheets/update').set('X-Test-Account','other').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'workbook_1'}).expect(409)
 await user.post('/api/sheets/update').set('X-Test-Account','owner').send({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'workbook_1'}).expect(200)
 await user.post('/api/sheets/replace').set('X-Test-Account','owner').send({spreadsheetId:'workbook_1'}).expect(400)
 await user.post('/api/sheets/disconnect').set('X-Test-Account','owner').send({confirmation:'DISCONNECT_GOOGLE_SHEETS'}).expect(200)
 expect((await user.get('/api/sheets/status').set('X-Test-Account','owner')).body).toMatchObject({connected:false,spreadsheetId:'workbook_1'})
})

test('Android browser consent requires the browser cookie and app proof, and only the initiating owner can finish',async()=>{
 const f=fixture(), app=sheetsApp(f), native=request(app), browser=request.agent(app)
 f.db.insertBatch(owner,[record()],'native-export-fixture')
 const connect={app:'com.fintrk.app.debug',confirmation:'CONNECT_GOOGLE_SHEETS'}
 await native.post('/api/sheets/native/connect').send(connect).expect(401)
 const start=await native.post('/api/sheets/native/connect').set('X-Test-Account','owner').send(connect).expect(200)
 expect(start.headers['set-cookie']).toBeUndefined()
 const launch=new URL(start.body.url), launchTicket=launch.hash.slice(1)
 expect(launch.pathname).toBe('/api/sheets/native/browser')
 expect(launch.search).toBe('')
 expect(launch.href).not.toContain(start.body.proof)
 await browser.get(launch.pathname).expect(200).expect('Referrer-Policy','same-origin')
 const redirect=await browser.post(launch.pathname).type('form').send({ticket:launchTicket}).expect(303)
 expect(redirect.headers['set-cookie'][0]).toContain('HttpOnly')
 const google=new URL(redirect.headers.location)
 expect(google.origin).toBe('https://accounts.google.com')
 expect(google.searchParams.get('scope')).toBe(`openid email ${sheetsScope}`)
 const callback=`/api/sheets/callback?state=${google.searchParams.get('state')}&code=private-code`
 await native.get(callback).expect(303)
 const returned=await browser.get(callback).expect(200).expect('Referrer-Policy','no-referrer')
 expect(returned.text).not.toContain('private-code')
 expect(returned.text).not.toContain(start.body.proof)
 const result=returned.text.match(/intent:\/\/sheets\/complete\/(v1\.[A-Za-z0-9_-]+)#Intent;scheme=com\.fintrk\.app\.debug;/)?.[1]
 expect(result).toBeTruthy()
 const finish={result,proof:start.body.proof}
 await native.post('/api/sheets/native/finish').send(finish).expect(401)
 await native.post('/api/sheets/native/finish').set('X-Test-Account','other').send(finish).expect(401)
 await native.post('/api/sheets/native/finish').set('X-Test-Account','owner').send({...finish,proof:'a'.repeat(43)}).expect(401)
 await native.post('/api/sheets/native/finish').set('X-Test-Account','owner').send({...finish,result:launchTicket}).expect(401)
 expect(f.calls).toHaveLength(0)
 const completed=await native.post('/api/sheets/native/finish').set('X-Test-Account','owner').send(finish).expect(200)
 expect(completed.body).toMatchObject({connected:true,lastExportAt:null,spreadsheetId:'workbook_1'})
 expect(completed.text).not.toContain('refresh-private-token')
 expect(f.files.get('workbook_1')?.rows).toHaveLength(1)
 await native.post('/api/sheets/native/finish').set('X-Test-Account','owner').send(finish).expect(200)
 expect(f.calls.filter(call=>call.url==='https://oauth2.googleapis.com/token')).toHaveLength(1)
 f.advance(600_000)
 await native.post('/api/sheets/native/finish').set('X-Test-Account','owner').send(finish).expect(401)
})


test('restored workbooks resume updates on the original ID and expired connection flows never call Google',async()=>{
 const f=fixture();await f.authorize();f.flags.missing=true;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:409});f.flags.missing=false;await f.service.update(f.db,owner,'workbook_1');expect(await f.service.status(f.db,owner)).toMatchObject({missing:false,spreadsheetId:'workbook_1'});expect(f.files.size).toBe(1)
 const g=fixture(),start=await g.service.connect(g.db,owner,account);g.advance(600001);await expect(g.service.finish(g.db,owner,account,{...start.flow,code:'expired'})).rejects.toMatchObject({status:401});expect(g.calls).toEqual([])
})


test('a database failure after Google acknowledgement keeps an uncertain marker rather than a false last-export status',async()=>{
 const f=fixture();await f.authorize();f.db.insertBatch(owner,[record()],'save-failure')
 const repository={...f.db,saveSheetsData:(guest:string,lease:string,data:string,now:number)=>{const value=f.service.vault.open(data,guest) as {lastExportAt:string|null};if(value.lastExportAt)throw new Error('Storage failed after Google committed');f.db.saveSheetsData(guest,lease,data,now)}}
 await expect(f.service.update(repository,owner,'workbook_1')).rejects.toThrow('Storage failed');expect(await f.service.status(f.db,owner)).toMatchObject({uncertain:true,lastExportAt:null,lastExportCount:null});expect(f.files.get('workbook_1')!.rows).toHaveLength(2)
 await f.service.update(f.db,owner,'workbook_1');expect(await f.service.status(f.db,owner)).toMatchObject({uncertain:false,lastExportCount:1})
})


test('interrupted first worksheet setup reuses the initial tab instead of adding a second managed worksheet',async()=>{
 const f=fixture();f.flags.missing=true;await expect(f.authorize()).rejects.toMatchObject({status:409});expect((await f.service.status(f.db,owner)).spreadsheetId).toBe('workbook_1');f.flags.missing=false;await f.service.update(f.db,owner,'workbook_1')
 const batch=f.calls.filter(call=>call.url.includes(':batchUpdate')).at(-1)!.body;expect(batch.requests[0].updateSheetProperties.properties).toMatchObject({sheetId:0,title:'Transactions'});expect(batch.requests[0]).not.toHaveProperty('addSheet');expect(f.files.size).toBe(1)
})


test('trashed workbooks block exports until restored or a replacement is explicitly approved',async()=>{
 const f=fixture();await f.authorize();const batches=()=>f.calls.filter(call=>call.url.includes(':batchUpdate')).length,before=batches();f.flags.trashed=true;await expect(f.service.update(f.db,owner,'workbook_1')).rejects.toMatchObject({status:409});expect(batches()).toBe(before);expect((await f.service.status(f.db,owner)).missing).toBe(true)
 f.flags.trashed=false;await f.service.update(f.db,owner,'workbook_1');expect((await f.service.status(f.db,owner)).missing).toBe(false);expect(f.files.size).toBe(1)
})


test('SPEC 36 account deletion captures revocation separately and never deletes the exported workbook',async()=>{
 const f=fixture();await f.authorize()
 const count=f.calls.length,cleanup=await f.service.prepareDeletion(f.db,owner)
 expect(f.calls).toHaveLength(count)
 expect(await cleanup()).toBe(true)
 expect(f.calls.at(-1)?.url).toBe('https://oauth2.googleapis.com/revoke')
 expect(f.files.size).toBe(1)
 expect(f.calls.some(call=>call.body?.requests?.some((value:any)=>value.deleteSheet))).toBe(false)
 const failing=createGoogleSheets(f.cfg,async()=>{throw new Error('provider is unavailable')},f.now)
 const uncertain=await failing.prepareDeletion(f.db,owner)
 expect(await uncertain()).toBe(false)
 expect(f.files.size).toBe(1)
})
