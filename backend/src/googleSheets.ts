import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID,randomInt} from 'node:crypto'
import {z} from 'zod'
import type {ServerConfig} from './config.ts'
import type {Repository} from './repository.ts'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {transactionExportHeaders,transactionExportRows} from '@fintrk/transactions/reports'
export const sheetsScope='https://www.googleapis.com/auth/drive.file'
export class SheetsError extends Error{constructor(readonly status:number,message:string,readonly uncertain=false,readonly retrySeconds=0){super(message)}}
const id=z.string().regex(/^[A-Za-z0-9_-]{1,200}$/)
const tokensSchema=z.object({access:z.string().min(1),refresh:z.string().min(1),expires:z.number()})
const stateSchema=z.object({spreadsheetId:id.nullable(),sheetId:z.number().int().nonnegative().nullable(),subject:z.string().nullable(),email:z.string().nullable(),tokens:tokensSchema.nullable(),oauthNonce:z.string().nullable(),oauthExpires:z.number(),lastOAuthNonce:z.string().nullable(),creation:z.object({id:z.string().uuid(),attempted:z.boolean()}).nullable(),missing:z.boolean(),needsReconnect:z.boolean(),uncertain:z.boolean(),lastExportAt:z.string().nullable(),lastExportCount:z.number().nullable(),retryAfter:z.number()})
type State=z.infer<typeof stateSchema>
const empty=():State=>({spreadsheetId:null,sheetId:null,subject:null,email:null,tokens:null,oauthNonce:null,oauthExpires:0,lastOAuthNonce:null,creation:null,missing:false,needsReconnect:false,uncertain:false,lastExportAt:null,lastExportCount:null,retryAfter:0})
export const sheetsFlowSchema=z.object({owner:z.string(),userId:z.string().uuid(),nonce:z.string().min(32),verifier:z.string().min(43),expires:z.number(),code:z.string().max(4096).optional()}).strict()
export function sheetsVault(config:ServerConfig){
 const readKey=(value?:string)=>{if(!value||!/^[A-Za-z0-9+/]{43}=$/.test(value))return null;const key=Buffer.from(value,'base64');return key.length===32?key:null}
 const current=readKey(config.GOOGLE_TOKEN_ENCRYPTION_KEY),previous=readKey(config.GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS)
 return {valid:!!current,seal(value:unknown,owner:string){if(!current)throw new SheetsError(503,'Google Sheets encryption is not configured.');const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',current,iv);cipher.setAAD(Buffer.from(`fintrk-sheets-v1:${owner}`));return 'v1.'+Buffer.concat([iv,cipher.update(JSON.stringify(value),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url')},open(value:string,owner:string):unknown{for(const key of [current,previous]){if(!key)continue;try{if(!value.startsWith('v1.'))throw new Error();if(value.length>2000000||!/^[A-Za-z0-9_-]+$/.test(value.slice(3)))throw new Error();const bytes=Buffer.from(value.slice(3),'base64url');if(bytes.length<29)throw new Error();const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16});decipher.setAAD(Buffer.from(`fintrk-sheets-v1:${owner}`));decipher.setAuthTag(bytes.subarray(-16));return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8'))}catch{/* Try only the configured rotation key, never plaintext. */}}throw new SheetsError(503,'Google Sheets encrypted settings could not be read. Restore the server encryption key before reconnecting.')}}
}
export function createGoogleSheets(config:ServerConfig,transport:typeof fetch=fetch,clock:()=>Date=()=>new Date()){
 const vault=sheetsVault(config)
 let configured=false
 try{const url=new URL(config.GOOGLE_REDIRECT_URI??'');configured=!!(config.authEnabled&&vault.valid&&config.GOOGLE_CLIENT_ID&&config.GOOGLE_CLIENT_SECRET&&url.pathname==='/api/sheets/callback'&&!url.search&&!url.hash&&!url.username&&!url.password&&(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))}catch{/* Optional integration remains disabled. */}
 const now=()=>clock().getTime(),hash=(value:string)=>createHash('sha256').update(value).digest('hex')
 function authorizationUrl(flow: z.infer<typeof sheetsFlowSchema>) {
  const query=new URLSearchParams({client_id:config.GOOGLE_CLIENT_ID!,redirect_uri:config.GOOGLE_REDIRECT_URI!,response_type:'code',scope:`openid email ${sheetsScope}`,access_type:'offline',prompt:'consent select_account',include_granted_scopes:'false',state:flow.nonce,code_challenge:createHash('sha256').update(flow.verifier).digest('base64url'),code_challenge_method:'S256'})
  return `https://accounts.google.com/o/oauth2/v2/auth?${query}`
 }
 const decode=(raw:string|null,owner:string)=>raw?stateSchema.parse(vault.open(raw,owner)):empty()
 const view=(state:State,authenticated=true)=>({configured,authenticated,connected:!!state.tokens&&!state.needsReconnect,googleEmail:state.email,spreadsheetId:state.spreadsheetId,missing:state.missing,creationPending:!!state.creation,creationUncertain:!!state.creation?.attempted,uncertain:state.uncertain,reconnectRequired:state.needsReconnect,lastExportAt:state.lastExportAt,lastExportCount:state.lastExportCount,retryAfter:state.retryAfter})
 async function locked<T>(repo:Repository,owner:string,action:(state:State,save:()=>Promise<void>)=>Promise<T>){
  if(!configured)throw new SheetsError(503,'Google Sheets is not configured. Other FinTrk features remain available.')
  const lease=randomUUID(),raw=await repo.acquireSheetsLease(owner,lease,now())
  try{const state=decode(raw,owner),save=async()=>{await repo.saveSheetsData(owner,lease,vault.seal(state,owner),now())};return await action(state,save)}finally{try{await repo.releaseSheetsLease(owner,lease)}catch{/* A failed release expires; never replace the original action result. */}}
 }
 async function raw(url:string,options:RequestInit,mutation=false){
  let response:Response
  try{response=await transport(url,{...options,signal:AbortSignal.timeout(url.endsWith(':batchUpdate')?185000:30000),redirect:'error'})}catch{throw new SheetsError(503,mutation?'Google did not acknowledge the operation. Its result is uncertain; recover or retry without creating another workbook.':'Google is unavailable. Please try again.',mutation)}
  const data:unknown=await response.json().catch(()=>null)
  if(!response.ok){if(response.status===429)throw new SheetsError(429,'Google rate limit reached. Wait before retrying.',false,Math.min(3600,Math.max(60,Number(response.headers.get('Retry-After'))||60)));throw new SheetsError(response.status===401?401:response.status===403?403:response.status===404?404:response.status>=500?503:400,response.status===401?'Google authorization expired or was revoked. Reconnect Google Sheets.':response.status===403?'Google denied access. Check API configuration and reconnect the same Google account.':response.status===404?'The workbook is missing or no longer accessible.':response.status>=500?'Google could not acknowledge the operation. Check its status before retrying.':'Google rejected the request. No successful export was confirmed.',mutation&&response.status>=500)}
  return data
 }
 const tokenBody=(values:Record<string,string>)=>new URLSearchParams({client_id:config.GOOGLE_CLIENT_ID!,client_secret:config.GOOGLE_CLIENT_SECRET!,...values})
 const tokenSchema=z.object({access_token:z.string().min(1),refresh_token:z.string().min(1).optional(),expires_in:z.number().positive(),scope:z.string().optional()})
 async function refresh(state:State,save:()=>Promise<void>){
  try{const token=tokenSchema.parse(await raw('https://oauth2.googleapis.com/token',{method:'POST',body:tokenBody({grant_type:'refresh_token',refresh_token:state.tokens!.refresh})}));if(token.scope&&!token.scope.split(' ').includes(sheetsScope))throw new SheetsError(403,'File access was not granted. Reconnect Google Sheets.');state.tokens={access:token.access_token,refresh:token.refresh_token??state.tokens!.refresh,expires:now()+token.expires_in*1000};await save()}catch(error){if(error instanceof SheetsError&&[400,401,403].includes(error.status)){state.tokens=null;state.needsReconnect=true;await save();throw new SheetsError(401,'Google authorization expired or was revoked. Reconnect Google Sheets.')}throw error}
 }
 async function api(state:State,save:()=>Promise<void>,url:string,body?:unknown){
  if(state.retryAfter>now())throw new SheetsError(429,'Google rate limit is still active. Wait before retrying.',false,Math.ceil((state.retryAfter-now())/1000))
  if(!state.tokens||state.needsReconnect)throw new SheetsError(401,'Connect or reconnect Google Sheets first.')
  if(state.tokens.expires<=now()+60000)await refresh(state,save)
  for(let attempt=0;attempt<2;attempt++)try{return await raw(url,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${state.tokens!.access}`,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})},body!==undefined)}catch(error){if(error instanceof SheetsError&&error.status===401&&attempt===0){await refresh(state,save);continue}if(error instanceof SheetsError){if([401,403].includes(error.status)){state.needsReconnect=true;await save()}if(error.status===429){state.retryAfter=now()+error.retrySeconds*1000;await save()}}throw error}
  throw new SheetsError(401,'Reconnect Google Sheets.')
 }
 const metadataSchema=z.object({spreadsheetId:id,sheets:z.array(z.object({properties:z.object({sheetId:z.number().int().nonnegative(),title:z.string()})}))})
 const metadata=async(state:State,save:()=>Promise<void>)=>{
  const file=z.object({id,trashed:z.boolean().default(false)}).parse(await api(state,save,`https://www.googleapis.com/drive/v3/files/${state.spreadsheetId}?fields=id,trashed`))
  if(file.id!==state.spreadsheetId||file.trashed)throw new SheetsError(404,'The workbook is missing or in Google Drive trash.')
  return metadataSchema.parse(await api(state,save,`https://sheets.googleapis.com/v4/spreadsheets/${state.spreadsheetId}?fields=spreadsheetId,sheets(properties(sheetId,title))`))
 }
 async function createBook(state:State,save:()=>Promise<void>){
  if(state.spreadsheetId)return
  if(!state.creation){state.creation={id:randomUUID(),attempted:false};await save()}
  const query=new URLSearchParams({q:`trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet' and appProperties has { key='fintrkCreation' and value='${state.creation.id}' }`,fields:'files(id),nextPageToken',pageSize:'100'})
  const found=z.object({files:z.array(z.object({id})),nextPageToken:z.string().optional()}).parse(await api(state,save,`https://www.googleapis.com/drive/v3/files?${query}`))
  if(found.nextPageToken||found.files.length>1)throw new SheetsError(409,'Workbook recovery is ambiguous. Resolve duplicate app files before retrying; no workbook was selected.')
  if(found.files.length===1)state.spreadsheetId=found.files[0].id
  else{
   if(state.creation.attempted)throw new SheetsError(409,'A previous workbook creation result is uncertain. Retry recovery later, or explicitly approve a replacement; FinTrk will not create another automatically.',true)
   state.creation.attempted=true;await save()
   try{const created=z.object({id}).parse(await api(state,save,'https://www.googleapis.com/drive/v3/files?fields=id',{name:'FinTrk - Transactions',mimeType:'application/vnd.google-apps.spreadsheet',appProperties:{fintrkCreation:state.creation.id}}));state.spreadsheetId=created.id}catch(error){if(error instanceof SheetsError&&!error.uncertain&&[400,401,403,429].includes(error.status)){state.creation.attempted=false;await save()}else{state.retryAfter=now()+185000;await save()}throw error}
  }
  state.creation=null;state.missing=false;state.sheetId=null;await save()
 }
 async function writeRows(state:State,save:()=>Promise<void>,rows:string[][],initial=false,exportCount?:number){
  let meta:z.infer<typeof metadataSchema>
  try{meta=await metadata(state,save)}catch(error){if(error instanceof SheetsError&&error.status===404){state.missing=true;await save();throw new SheetsError(409,'The workbook is missing or inaccessible. Reconnect if access was revoked, or explicitly approve a replacement.')}throw error}
  const selected=meta.sheets.find(item=>item.properties.sheetId===state.sheetId)??meta.sheets.find(item=>item.properties.title==='Transactions')??(initial||state.sheetId===null?meta.sheets[0]:undefined)
  if(selected&&selected.properties.title!=='Transactions'&&meta.sheets.some(item=>item.properties.title==='Transactions'))throw new SheetsError(409,'A manually renamed worksheet conflicts with Transactions. Resolve the worksheet names before retrying.')
  const sheetId=selected?.properties.sheetId??randomInt(1,2147480000),rowCount=Math.max(1000,rows.length)
  // Google Drive file limits (verified Dec 2026): https://support.google.com/drive/answer/37603
  if(rowCount*transactionExportHeaders.length>20000000)throw new SheetsError(422,'The lifetime export exceeds the spreadsheet cell limit. No partial export was attempted.')
  const properties={sheetId,title:'Transactions',gridProperties:{rowCount,columnCount:transactionExportHeaders.length,frozenRowCount:1}}
  const requests:unknown[]=[selected?{updateSheetProperties:{properties,fields:'title,gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount'}}:{addSheet:{properties}}]
  requests.push({updateCells:{range:{sheetId,startRowIndex:0,startColumnIndex:0},rows:rows.map(row=>({values:row.map(value=>({userEnteredValue:{stringValue:value}}))})),fields:'userEnteredValue'}})
  // Clear/rewrite/grid resize are one atomic Sheets batch, never clear-then-append.
  state.uncertain=true;await save()
  try{const response=z.object({spreadsheetId:id,replies:z.array(z.unknown())}).parse(await api(state,save,`https://sheets.googleapis.com/v4/spreadsheets/${state.spreadsheetId}:batchUpdate`,{requests}));if(response.spreadsheetId!==state.spreadsheetId||response.replies.length!==requests.length)throw new SheetsError(503,'Google returned an incomplete acknowledgement. Export success is unverified; a confirmed full refresh can be retried safely.',true)}catch(error){if(error instanceof SheetsError&&!error.uncertain){state.uncertain=false;await save()}else{state.retryAfter=now()+185000;await save()}throw error}
  state.sheetId=sheetId;state.missing=false;state.uncertain=false;if(exportCount!==undefined){state.lastExportAt=clock().toISOString();state.lastExportCount=exportCount}await save()
 }
 return {
  configured,vault,
  async prepareDeletion(repo:Repository,owner:string):Promise<()=>Promise<boolean>>{
   // Capture only the encrypted grant's refresh token before the database cascade.
   // Revocation happens after successful account deletion; no workbook is deleted.
   const stored=await repo.getSheetsData(owner)
   if(!stored)return async()=>true
   const token=decode(stored,owner).tokens?.refresh
   return async()=>{if(!token)return true;try{const response=await transport('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token}),redirect:'error',signal:AbortSignal.timeout(5000)});return response.ok}catch{return false}}
  },
  async status(repo:Repository,owner:string|null){return view(configured&&owner?decode(await repo.getSheetsData(owner),owner):empty(),!!owner)},
  authorizationUrl,
  connect:(repo:Repository,owner:string,userId:string)=>locked(repo,owner,async(state,save)=>{const flow={owner,userId,nonce:randomBytes(32).toString('base64url'),verifier:randomBytes(32).toString('base64url'),expires:now()+600000};state.oauthNonce=hash(flow.nonce);state.oauthExpires=flow.expires;await save();return {flow,url:authorizationUrl(flow)}}),
  finish:(repo:Repository,owner:string,userId:string,input:unknown)=>locked(repo,owner,async(state,save)=>{
   const flow=sheetsFlowSchema.parse(input),nonce=hash(flow.nonce)
   if(flow.owner!==owner||flow.userId!==userId||flow.expires<=now()||!flow.code)throw new SheetsError(401,'Google connection expired or belongs to a different FinTrk account. Start again.')
   if(state.lastOAuthNonce===nonce)return view(state)
   if(state.oauthNonce!==nonce||state.oauthExpires<=now())throw new SheetsError(409,'Google connection was already used or replaced. Start again.')
   state.oauthNonce=null;state.oauthExpires=0;await save()
   const token=tokenSchema.parse(await raw('https://oauth2.googleapis.com/token',{method:'POST',body:tokenBody({grant_type:'authorization_code',code:flow.code,redirect_uri:config.GOOGLE_REDIRECT_URI!,code_verifier:flow.verifier})}))
   if(!token.scope?.split(' ').includes(sheetsScope))throw new SheetsError(403,'Grant file-specific Google Sheets access before connecting.')
   const user=z.object({sub:z.string().min(1),email:z.string().email(),email_verified:z.literal(true)}).parse(await raw('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:`Bearer ${token.access_token}`}}))
   if(state.subject&&state.subject!==user.sub)throw new SheetsError(409,'Reconnect the same Google account previously used for this lifetime workbook. No new workbook was created.')
   const refreshToken=token.refresh_token??state.tokens?.refresh
   if(!refreshToken)throw new SheetsError(401,'Google did not provide offline authorization. Reconnect and grant consent.')
   state.subject=user.sub;state.email=user.email;state.tokens={access:token.access_token,refresh:refreshToken,expires:now()+token.expires_in*1000};state.needsReconnect=false;state.retryAfter=0;state.lastOAuthNonce=nonce;await save()
   if(!state.spreadsheetId){await createBook(state,save);await writeRows(state,save,[transactionExportHeaders],true)}
   return view(state)
  }),
  update:(repo:Repository,owner:string,expectedId:string)=>locked(repo,owner,async(state,save)=>{
   if(!state.spreadsheetId||state.spreadsheetId!==expectedId)throw new SheetsError(409,'The workbook changed. Refresh settings and confirm the update again.')
   const instant=clock(),today=reportingDate(instant),records=(await repo.list(owner)).filter(item=>!item.deletedAt&&(item.timePrecision?reportingDate(item.dateTime)<=today:Date.parse(item.dateTime)<=instant.getTime())).sort((a,b)=>Date.parse(a.dateTime)-Date.parse(b.dateTime)||a.id.localeCompare(b.id))
   await writeRows(state,save,[transactionExportHeaders,...transactionExportRows(records)],false,records.length);return view(state)
  }),
  recover:(repo:Repository,owner:string)=>locked(repo,owner,async(state,save)=>{if(state.spreadsheetId)throw new SheetsError(409,'An existing workbook is already linked. Use Update Google Sheet.');await createBook(state,save);await writeRows(state,save,[transactionExportHeaders],true);return view(state)}),
  replace:(repo:Repository,owner:string,expectedId:string|null)=>locked(repo,owner,async(state,save)=>{
   if(expectedId!==state.spreadsheetId)throw new SheetsError(409,'Workbook changed. Confirm replacement again.')
   if(state.spreadsheetId){try{await metadata(state,save);state.missing=false;await save();throw new SheetsError(409,'The workbook still exists. Update the existing workbook instead.')}catch(error){if(!(error instanceof SheetsError)||error.status!==404)throw error}}
   else if(!state.creation?.attempted)throw new SheetsError(409,'No missing or uncertain workbook requires replacement.')
   state.spreadsheetId=null;state.sheetId=null;state.creation={id:randomUUID(),attempted:false};state.missing=false;state.uncertain=false;await save();await createBook(state,save);await writeRows(state,save,[transactionExportHeaders],true);return view(state)
  }),
  disconnect:(repo:Repository,owner:string)=>locked(repo,owner,async(state,save)=>{const token=state.tokens?.refresh;state.tokens=null;state.needsReconnect=false;state.oauthNonce=null;state.oauthExpires=0;state.lastOAuthNonce=null;await save();let warning:string|undefined;if(token)try{await raw('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token})})}catch{warning='Disconnected locally. Google revocation could not be verified; remove FinTrk access in your Google Account security settings.'}return {...view(state),warning}}),
 }
}
export type GoogleSheets=ReturnType<typeof createGoogleSheets>
