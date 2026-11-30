import { Router,json,type ErrorRequestHandler } from 'express'
import { z } from 'zod'
import { AuthFailure,type Authentication } from './authentication.ts'
import type { Repository } from './repository.ts'

const email = z.string().trim().email().max(254)
const code = z.string().regex(/^\d{6,10}$/)
export function createAuthRouter(auth: Authentication,database: Repository) {
  const router = Router()
  router.use((req,res,next) => {
    res.set('Cache-Control','no-store')
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (req.get('Origin') && req.get('Origin') !== `${req.protocol}://${req.get('host')}`)) { res.status(403).json({ error: 'Use account actions from the same site.' }); return }
    if (req.method !== 'GET' && !req.is('application/json')) { res.status(415).json({ error: 'Use application/json.' }); return }
    next()
  })
  router.use(json({ limit: '4kb' }))
  router.get('/session',async (req,res) => {
    const current = await auth.session(req,res),source = auth.enabled ? auth.guest(req) : null
    res.json({ enabled: auth.enabled,user: current?.user ?? null,canMigrateGuest: Boolean(current && source && await database.hasGuest(source)) })
  })
  router.post('/code',async (req,res) => { const body = z.object({ email }).strict().parse(req.body); await auth.sendCode(body.email); res.json({ sent: true }) })
  router.post('/verify',async (req,res) => { const body = z.object({ email,code }).strict().parse(req.body); res.json({ user: await auth.verify(req,res,body.email,body.code) }) })
  router.post('/sign-out',async (req,res) => { z.object({}).strict().parse(req.body); res.json({ signedOut: true,revoked: await auth.signOut(req,res) }) })
  router.post('/migrate-guest',async (req,res) => { z.object({ confirmation: z.literal('MIGRATE_GUEST_DATA') }).strict().parse(req.body); await auth.migrate(req,res); res.json({ migrated: true }) })
  router.post('/delete-code',async (req,res) => { z.object({}).strict().parse(req.body); await auth.deletionCode(req,res); res.json({ sent: true }) })
  router.delete('/account',async (req,res) => { const body = z.object({ confirmation: z.literal('DELETE_ACCOUNT'),code }).strict().parse(req.body); await auth.deleteAccount(req,res,body.code); res.json({ deleted: true }) })
  const errors: ErrorRequestHandler = (error,_req,res,_next) => {
    if (error instanceof AuthFailure) res.status(error.status).json({ error: error.message })
    else if (error?.name === 'ZodError' || error?.type === 'entity.parse.failed') res.status(400).json({ error: 'Check the email, code and explicit confirmation.' })
    else if (error?.type === 'entity.too.large') res.status(413).json({ error: 'Request is too large.' })
    else res.status(503).json({ error: 'Account services are unavailable. Please try again.' })
  }
  router.use(errors)
  return router
}
