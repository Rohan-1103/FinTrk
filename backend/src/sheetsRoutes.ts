import {AuthFailure} from './authentication.ts'
import {Router,type RequestHandler,type ErrorRequestHandler} from 'express'
import {z} from 'zod'
import {createGuestRouter} from './guestSession.ts'
import type {Repository} from './repository.ts'
import type {ServerConfig} from './config.ts'
import {DatabaseConflict} from './database.ts'
import {createGoogleSheets,sheetsFlowSchema,SheetsError} from './googleSheets.ts'
const cookie='fintrk_sheets_flow'
export function createSheetsRouter(config:ServerConfig,database:Repository,guard:RequestHandler,clock:()=>Date,transport:typeof fetch=fetch){
 const router=Router(),google=createGoogleSheets(config,transport,clock)
 const read=(header:string|undefined)=>(header??'').split(';').map(part=>part.trim()).find(part=>part.startsWith(`${cookie}=`))?.slice(cookie.length+1)
 const options=(secure:boolean)=>({httpOnly:true,secure,sameSite:'lax' as const,path:'/api/sheets'})
 router.use((_req,res,next)=>{res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});next()})
 // Google redirects cross-site, where FinTrk's Strict login cookie is intentionally absent.
 // This callback only binds the authorization code to an encrypted short-lived flow cookie.
 // A subsequent same-origin POST must revalidate the original signed-in FinTrk account.
 router.get('/callback',(req,res)=>{
  try{
   if(!google.configured)throw new Error()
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
 router.use(createGuestRouter(database))
 const repo=(res:{locals:Record<string,any>})=>(res.locals.repository as Repository|undefined)??database
 router.post('/connect',async(req,res)=>{z.object({confirmation:z.literal('CONNECT_GOOGLE_SHEETS')}).strict().parse(req.body);const result=await google.connect(repo(res),res.locals.accountOwner,res.locals.account.id);res.cookie(cookie,google.vault.seal(result.flow,'oauth-flow'),{...options(req.secure),maxAge:600000});res.json({url:result.url})})
 router.post('/finish',async(req,res)=>{z.object({}).strict().parse(req.body);const value=read(req.get('Cookie'));if(!value)throw new SheetsError(401,'Google connection expired. Start again.');const result=await google.finish(repo(res),res.locals.accountOwner,res.locals.account.id,google.vault.open(value,'oauth-flow'));res.clearCookie(cookie,options(req.secure));res.json(result)})
 router.post('/update',async(req,res)=>{const value=z.object({confirmation:z.literal('UPDATE_GOOGLE_SHEET'),spreadsheetId:z.string().regex(/^[A-Za-z0-9_-]{1,200}$/)}).strict().parse(req.body);res.json(await google.update(repo(res),res.locals.accountOwner,value.spreadsheetId))})
 router.post('/recover',async(req,res)=>{z.object({confirmation:z.literal('RECOVER_GOOGLE_WORKBOOK')}).strict().parse(req.body);res.json(await google.recover(repo(res),res.locals.accountOwner))})
 router.post('/replace',async(req,res)=>{const value=z.object({confirmation:z.literal('CREATE_REPLACEMENT_GOOGLE_WORKBOOK'),spreadsheetId:z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).nullable()}).strict().parse(req.body);res.json(await google.replace(repo(res),res.locals.accountOwner,value.spreadsheetId))})
 router.post('/disconnect',async(req,res)=>{z.object({confirmation:z.literal('DISCONNECT_GOOGLE_SHEETS')}).strict().parse(req.body);const result=await google.disconnect(repo(res),res.locals.accountOwner);res.clearCookie(cookie,options(req.secure));res.json(result)})
 const errors:ErrorRequestHandler=(error,_req,res,_next)=>{const status=error instanceof SheetsError||error instanceof AuthFailure?error.status:error instanceof DatabaseConflict?409:error instanceof z.ZodError?400:503;if(error instanceof SheetsError&&error.retrySeconds)res.set('Retry-After',String(error.retrySeconds));res.status(status).json({error:error instanceof SheetsError||error instanceof AuthFailure||error instanceof DatabaseConflict?error.message:error instanceof z.ZodError?'Google Sheets settings or acknowledgement were invalid. Refresh status before retrying.':'Google Sheets is unavailable. No successful export was confirmed.'})}
 router.use(errors);return router
}
