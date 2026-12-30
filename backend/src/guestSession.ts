import { Router, json } from 'express'
import { randomBytes, createHash } from 'node:crypto'
import type { Repository } from './repository.ts'

export function createGuestRouter(database: Repository, audio=false) {
  const router = Router()
  // Mode-specific cookies keep a switch to an empty cloud database from replacing
  // the existing SQLite guest identity. Neither cookie contains a Supabase JWT.
  const cookieName = database.storageMode === 'supabase' ? 'fintrk_guest_cloud' : 'fintrk_guest'
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    // No cross-origin access or cross-site writes, including form submissions.
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (req.get('Origin') && req.get('Origin') !== `${req.protocol}://${req.get('host')}`)) {
      res.status(403).json({ error: 'Use FinTrk from the same site to access guest data.' }); return
    }
    if (!audio && ['POST', 'PATCH'].includes(req.method) && !req.is('application/json')) { res.status(415).json({ error: 'Use application/json.' }); return }
    next()
  })
  if(!audio)router.use(json({ limit: '512kb' }))
  router.use(async (req, res, next) => {
    if (res.locals.account) {
      const accountDatabase: Repository = res.locals.repository
      const owner: string = res.locals.accountOwner
      if (!(await accountDatabase.hasGuest(owner))) await accountDatabase.createGuest(owner)
      res.locals.guest = owner
      next(); return
    }
    const cookies = (req.get('Cookie') ?? '').split(';').map(value => value.trim())
    let token = cookies.find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length+1)
    let guest = token && /^[a-f0-9]{64}$/.test(token) ? createHash('sha256').update(token).digest('hex') : ''
    if (!guest || !(await database.hasGuest(guest))) {
      if (req.get('X-FinTrk-Existing-Guest') === '1') {
        res.status(401).json({ error: 'Reconnect the original guest session before continuing.' }); return
      }
      token = randomBytes(32).toString('hex')
      guest = createHash('sha256').update(token).digest('hex')
      await database.createGuest(guest)
      res.cookie(cookieName, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/api', maxAge: 365 * 24 * 60 * 60 * 1000 })
    }
    res.locals.guest = guest
    next()
  })
  return router
}
