import {AuthFailure} from './authentication.ts'
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {Router,urlencoded,type RequestHandler,type ErrorRequestHandler} from 'express'
import {z} from 'zod'
import {createGuestRouter} from './guestSession.ts'
import type {Repository} from './repository.ts'
import type {ServerConfig} from './config.ts'
import {DatabaseConflict} from './database.ts'
import {createGoogleSheets,sheetsFlowSchema,SheetsError} from './googleSheets.ts'
import {isLegacyLedger} from '@fintrk/transactions/ledger'
const cookie='fintrk_sheets_flow'
const nativeCookie='fintrk_sheets_android'
const androidPackage=z.enum(['com.fintrk.app','com.fintrk.app.debug','com.fintrk.app.debug.sheets'])
const proof=z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const ticketShape=/^v1\.[A-Za-z0-9_-]+$/
const ticket=z.string().regex(ticketShape).max(3800)
const nativeFlow=z.object({flow:sheetsFlowSchema,app:androidPackage,proofHash:z.string().regex(/^[a-f0-9]{64}$/),denied:z.boolean().optional()}).strict()
const digest=(value:string)=>createHash('sha256').update(value).digest()
const expired=()=>new SheetsError(401,'Google connection expired or belongs to a different FinTrk account. Start again.')
export function createSheetsRouter(config:ServerConfig,database:Repository,guard:RequestHandler,clock:()=>Date,transport:typeof fetch=fetch){
 const router=Router(),google=createGoogleSheets(config,transport,clock)
 const read=(header:string|undefined,name=cookie)=>(header??'').split(';').map(part=>part.trim()).find(part=>part.startsWith(`${name}=`))?.slice(name.length+1)
 const options=(secure:boolean)=>({httpOnly:true,secure,sameSite:'lax' as const,path:'/api/sheets'})
 const readNative=(value:string,purpose:string)=>nativeFlow.parse(google.vault.open(ticket.parse(value),purpose))
 router.use((_req,res,next)=>{res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});next()})
 // The browser receives a short-lived launch ticket, never the FinTrk cookie or app proof.
 // Move it out of the fragment before submitting it so it stays out of request URLs.
 router.get('/native/browser',(_req,res)=>{
  const nonce=randomBytes(18).toString('base64url')
  // Preserve the same-origin form's Origin header while omitting referrers to Google.
  res.set('Referrer-Policy','same-origin')
  res.set('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'`)
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect FinTrk to Google Sheets</title><p>Return to FinTrk to restart Google Sheets authorization if this page does not continue.</p><form method="post" action="/api/sheets/native/browser"><input type="hidden" name="ticket"></form><script nonce="${nonce}">const ticket=location.hash.slice(1);history.replaceState(null,'',location.pathname);if(${ticketShape}.test(ticket)&&ticket.length<=3800){document.forms[0].elements.ticket.value=ticket;document.forms[0].submit()}</script></html>`)
 })
 router.post('/native/browser',urlencoded({extended:false,limit:'5kb'}),(req,res)=>{
  try{
   if(!google.configured)throw expired()
   const raw=ticket.parse(req.body?.ticket),value=readNative(raw,'android-sheets-launch')
   if(value.flow.expires<=clock().getTime())throw expired()
   res.cookie(nativeCookie,raw,{...options(req.secure),maxAge:value.flow.expires-clock().getTime()})
   res.redirect(303,google.authorizationUrl(value.flow))
  }catch{res.status(400).type('text').send('Google connection expired. Return to FinTrk and start again.')}
 })
 // Google redirects cross-site, where FinTrk's Strict login cookie is intentionally absent.
 // This callback only binds the authorization code to an encrypted short-lived flow cookie.
 // A subsequent same-origin POST must revalidate the original signed-in FinTrk account.
 router.get('/callback',(req,res)=>{
  try{
   if(!google.configured)throw new Error()
   const nativeRaw=read(req.get('Cookie'),nativeCookie)
   let android:z.infer<typeof nativeFlow>|undefined
   if(nativeRaw)try{android=readNative(nativeRaw,'android-sheets-launch')}catch{/* Web callbacks use a separate cookie. */}
   if(android&&req.query.state===android.flow.nonce){
    res.clearCookie(nativeCookie,options(req.secure))
    if(android.flow.expires<=clock().getTime()){res.status(400).type('text').send('Google connection expired. Return to FinTrk and start again.');return}
    const denied=typeof req.query.error==='string'
    const code=denied?undefined:z.string().min(1).max(2000).parse(req.query.code)
    const result=ticket.parse(google.vault.seal({...android,flow:{...android.flow,code},denied},'android-sheets-result'))
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Return to FinTrk</title><p>${denied?'Google authorization was declined.':'Return to FinTrk to complete Google Sheets authorization.'}</p><a href="intent://sheets/complete/${result}#Intent;scheme=${android.app};package=${android.app};end">Return to FinTrk</a></html>`)
    return
   }
   const raw=read(req.get('Cookie'));if(!raw)throw new Error()
   const flow=sheetsFlowSchema.parse(google.vault.open(raw,'oauth-flow'))
   if(flow.expires<=clock().getTime()||req.query.state!==flow.nonce||flow.code)throw new Error()
   if(req.query.error){res.clearCookie(cookie,options(req.secure));res.redirect(303,'/profile?sheets=denied');return}
   const code=z.string().min(1).max(2000).parse(req.query.code),sealed=google.vault.seal({...flow,code},'oauth-flow');if(sealed.length>3800)throw new Error()
   res.cookie(cookie,sealed,{...options(req.secure),maxAge:Math.max(0,flow.expires-clock().getTime())});res.redirect(303,'/profile?sheets=complete')
  }catch{res.clearCookie(cookie,options(req.secure));res.redirect(303,'/profile?sheets=expired')}
 })
 router.use(guard)
 router.get('/status',async(_req,res)=>{
  const owner=res.locals.accountOwner as string|undefined,repo=(res.locals.repository as Repository|undefined)??database
  // Do not create guest connector rows or expose another owner's metadata.
  if(google.configured&&owner&&!(await repo.hasGuest(owner)))await repo.createGuest(owner)
  res.json(await google.status(repo,owner??null))
 })
 router.use((_req,res,next)=>{if(!res.locals.account){res.status(401).json({error:'Sign in to FinTrk before connecting Google Sheets. Google access is separate from FinTrk authentication.'});return}next()})
 const repo=(res:{locals:Record<string,any>})=>(res.locals.repository as Repository|undefined)??database
 router.use('/native',async(_req,res,next)=>{
  const repository=repo(res)
  if(repository.getLedgerSettings){
   const settings=await repository.getLedgerSettings(res.locals.accountOwner)
   if(!settings||!isLegacyLedger(settings))throw new SheetsError(409,'Google Sheets export requires an INR ledger with the Asia/Kolkata reporting time zone.')
  }
  next()
 })
 router.use(createGuestRouter(database))
 router.post('/native/connect',async(req,res)=>{
  const {app}=z.object({confirmation:z.literal('CONNECT_GOOGLE_SHEETS'),app:androidPackage}).strict().parse(req.body)
  if(app==='com.fintrk.app.debug.sheets'&&config.GOOGLE_REDIRECT_URI!=='https://127.0.0.1:39456/api/sheets/callback')throw expired()
  const {flow}=await google.connect(repo(res),res.locals.accountOwner,res.locals.account.id)
  const secret=randomBytes(32).toString('base64url')
  const url=new URL('/api/sheets/native/browser',config.GOOGLE_REDIRECT_URI)
  url.hash=google.vault.seal({flow,app,proofHash:digest(secret).toString('hex')},'android-sheets-launch')
  res.json({url:url.href,proof:secret,expires:flow.expires})
 })
 router.post('/native/finish',async(req,res)=>{
  const data=z.object({result:ticket,proof}).strict().parse(req.body)
  let value:z.infer<typeof nativeFlow>
  try{value=readNative(data.result,'android-sheets-result')}catch{throw expired()}
  const {flow,proofHash,denied}=value
  if(flow.owner!==res.locals.accountOwner||flow.userId!==res.locals.account.id||flow.expires<=clock().getTime()||!timingSafeEqual(digest(data.proof),Buffer.from(proofHash,'hex')))throw expired()
  if(denied)throw new SheetsError(400,'Google authorization was declined. Connect again when ready.')
  res.json(await google.finish(repo(res),res.locals.accountOwner,res.locals.account.id,flow))
 })
 router.post('/connect',async(req,res)=>{z.object({confirmation:z.literal('CONNECT_GOOGLE_SHEETS')}).strict().parse(req.body);const result=await google.connect(repo(res),res.locals.accountOwner,res.locals.account.id);res.cookie(cookie,google.vault.seal(result.flow,'oauth-flow'),{...options(req.secure),maxAge:600000});res.json({url:result.url})})
 router.post('/finish',async(req,res)=>{z.object({}).strict().parse(req.body);const value=read(req.get('Cookie'));if(!value)throw new SheetsError(401,'Google connection expired. Start again.');const result=await google.finish(repo(res),res.locals.accountOwner,res.locals.account.id,google.vault.open(value,'oauth-flow'));res.clearCookie(cookie,options(req.secure));res.json(result)})
 router.post('/update',async(req,res)=>{const value=z.object({confirmation:z.literal('UPDATE_GOOGLE_SHEET'),spreadsheetId:z.string().regex(/^[A-Za-z0-9_-]{1,200}$/)}).strict().parse(req.body);res.json(await google.update(repo(res),res.locals.accountOwner,value.spreadsheetId))})
 router.post('/recover',async(req,res)=>{z.object({confirmation:z.literal('RECOVER_GOOGLE_WORKBOOK')}).strict().parse(req.body);res.json(await google.recover(repo(res),res.locals.accountOwner))})
 router.post('/replace',async(req,res)=>{const value=z.object({confirmation:z.literal('CREATE_REPLACEMENT_GOOGLE_WORKBOOK'),spreadsheetId:z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).nullable()}).strict().parse(req.body);res.json(await google.replace(repo(res),res.locals.accountOwner,value.spreadsheetId))})
 router.post('/disconnect',async(req,res)=>{z.object({confirmation:z.literal('DISCONNECT_GOOGLE_SHEETS')}).strict().parse(req.body);const result=await google.disconnect(repo(res),res.locals.accountOwner);res.clearCookie(cookie,options(req.secure));res.json(result)})
 const errors:ErrorRequestHandler=(error,_req,res,_next)=>{const status=error instanceof SheetsError||error instanceof AuthFailure?error.status:error instanceof DatabaseConflict?409:error instanceof z.ZodError?400:503;if(error instanceof SheetsError&&error.retrySeconds)res.set('Retry-After',String(error.retrySeconds));res.status(status).json({error:error instanceof SheetsError||error instanceof AuthFailure||error instanceof DatabaseConflict?error.message:error instanceof z.ZodError?'Google Sheets settings or acknowledgement were invalid. Refresh status before retrying.':'Google Sheets is unavailable. No successful export was confirmed.'})}
 router.use(errors);return router
}
