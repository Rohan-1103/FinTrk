import {createHash,randomBytes} from 'node:crypto'
import type {RequestHandler} from 'express'

// No raw IPs, email addresses, cookies, commands or request bodies are logged.
// This ingress throttle is per process; durable Groq budgets remain in AIUsage.
export class RequestLimits {
 private entries=new Map<string,{count:number;until:number}>()
 private salt=randomBytes(32).toString('hex')
 private lastSweep=0
 constructor(private clock:()=>number=Date.now,private capacity=5000){}
 take(scope:string,identity:string,limit:number,windowMs:number){
  const now=this.clock(),key=createHash('sha256').update(`${this.salt}:${scope}:${identity}`).digest('hex')
  if(now-this.lastSweep>=60000||this.entries.size>=this.capacity){for(const [id,item] of this.entries)if(item.until<=now)this.entries.delete(id);this.lastSweep=now}
  let item=this.entries.get(key)
  if(!item||item.until<=now){if(!item&&this.entries.size>=this.capacity)return 60;item={count:0,until:now+windowMs};this.entries.set(key,item)}
  if(item.count>=limit)return Math.max(1,Math.ceil((item.until-now)/1000))
  item.count++;return 0
 }
 middleware(scope:string,limit:number,windowMs:number,identity:(request:Parameters<RequestHandler>[0])=>string=request=>request.ip??'unknown'):RequestHandler{
  return (request,response,next)=>{const retry=this.take(scope,identity(request),limit,windowMs);if(retry){response.set('Retry-After',String(retry)).status(429).json({error:'Too many requests. Wait before retrying. No financial changes were made.'});return}next()}
 }
}
export const securityHeaders:RequestHandler=(req,res,next)=>{
 res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), geolocation=(), payment=(), microphone=(self)','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"})
 if(req.secure)res.set('Strict-Transport-Security','max-age=31536000')
 if(req.path==='/api'||req.path.startsWith('/api/'))res.set('Cache-Control','no-store')
 next()
}
export const sameOriginAPI: RequestHandler = (req, res, next) => {
  // Google redirects the browser to the state-bound callback.
  if (req.method === 'GET' && req.path === '/sheets/callback') { next(); return }
  // Native mobile app opens this browser handoff URL directly (often cross-site).
  if (req.method === 'GET' && req.path === '/sheets/native/browser') { next(); return }

  const origin = req.get('Origin')
  const expectedOrigin = `${req.protocol}://${req.get('host')}`
  if (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && origin !== expectedOrigin)) {
    res.status(403).json({ error: 'Use FinTrk API actions from the same site.' })
    return
  }
  next()
}
