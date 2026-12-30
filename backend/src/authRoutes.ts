import { Router,json,type ErrorRequestHandler } from 'express'
import { z } from 'zod'
import { AuthFailure,type Authentication } from './authentication.ts'
import type { Repository } from './repository.ts'
import {RequestLimits} from './security.ts'

const email = z.string().trim().email().max(254)
const code = z.string().regex(/^\d{6,10}$/)
export function createAuthRouter(auth: Authentication,database: Repository,limits=new RequestLimits()) {
  const router = Router()
  router.use((req,res,next) => {
    res.set('Cache-Control','no-store')
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (req.get('Origin') && req.get('Origin') !== `${req.protocol}://${req.get('host')}`)) { res.status(403).json({ error: 'Use account actions from the same site.' }); return }
    if (req.method !== 'GET' && !req.is('application/json')) { res.status(415).json({ error: 'Use application/json.' }); return }
    next()
  })
  router.use(json({ limit: '4kb' }))
  router.use((req,res,next)=>{
    if(req.method==='GET'||req.path==='/sign-out'||req.path==='/migrate-guest'){next();return}
    const sending=req.path==='/code'||req.path==='/delete-code'
    const action=sending?'send-code':'verify-code',maximum=sending?5:10
    let retry=limits.take(`${action}-ip`,req.ip??'unknown',sending?15:30,600000)
    // Account-wide counters also bound attempts made through different IPs.
    if(!retry&&typeof req.body?.email==='string')retry=limits.take(action,req.body.email.trim().toLowerCase(),maximum,600000)
    if(retry){res.set('Retry-After',String(retry)).status(429).json({error:'Too many account attempts. Wait before requesting or verifying another code.'});return}
    next()
  })
  router.get('/session',async (req,res) => {
    const current = await auth.session(req,res),source = auth.enabled ? auth.guest(req) : null
    res.json({ enabled: auth.enabled,user: current?.user ?? null,canMigrateGuest: Boolean(current && source && await database.hasGuest(source)) })
  })
  router.get('/guest-transfer-preview', async (req,res) => {
    const current = await auth.session(req,res)
    if (!current) throw new AuthFailure(401,'Sign in before reviewing a guest transfer.')
    const source = auth.guest(req)
    const activeTransactions = source
      ? (await database.list(source)).filter(record => !record.deletedAt).length
      : 0
    res.json({ activeTransactions })
  })
  router.post('/code',async (req,res) => {
    const body = z.object({ email,intent:z.literal('account-deletion').optional() }).strict().parse(req.body)
    await auth.sendCode(body.email,body.intent !== 'account-deletion')
    res.json({ sent: true })
  })
  router.post('/verify',async (req,res) => { const body = z.object({ email,code }).strict().parse(req.body); res.json({ user: await auth.verify(req,res,body.email,body.code) }) })
  router.post('/sign-out',async (req,res) => { z.object({}).strict().parse(req.body); res.json({ signedOut: true,revoked: await auth.signOut(req,res) }) })
  router.post('/migrate-guest',async (req,res) => { z.object({ confirmation: z.literal('MIGRATE_GUEST_DATA') }).strict().parse(req.body); await auth.migrate(req,res); res.json({ migrated: true }) })
  router.post('/delete-code',async (req,res) => { z.object({}).strict().parse(req.body); await auth.deletionCode(req,res); res.json({ sent: true }) })
  router.delete('/account',async (req,res) => { const body = z.object({ confirmation: z.literal('DELETE_ACCOUNT'),code }).strict().parse(req.body); const warning=await auth.deleteAccount(req,res,body.code); res.json({ deleted: true,...(warning?{warning}:{}) }) })
  const errors: ErrorRequestHandler = (error,_req,res,_next) => {
    if (error instanceof AuthFailure) res.status(error.status).json({ error: error.message })
    else if (error?.name === 'ZodError' || error?.type === 'entity.parse.failed') res.status(400).json({ error: 'Check the email, code and explicit confirmation.' })
    else if (error?.type === 'entity.too.large') res.status(413).json({ error: 'Request is too large.' })
    else res.status(503).json({ error: 'Account services are unavailable. Please try again.' })
  }
  router.use(errors)
  return router
}
