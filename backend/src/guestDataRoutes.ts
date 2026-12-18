import { DatabaseUnavailable, DatabaseInvalid, type Repository } from './repository.ts'
import type { ErrorRequestHandler } from 'express'
import { z, ZodError } from 'zod'
import { contributionSchema, goalSchema, profileSchema } from '@fintrk/transactions'
import { createGuestRouter } from './guestSession.ts'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'

const idSchema = z.string().uuid()
const goalPatch = z.object(goalSchema.shape).omit({ id: true }).partial().strict().refine(value => Object.keys(value).length > 0, 'Provide an update.')
const profilePatch = profileSchema.partial().strict().refine(value => Object.keys(value).length > 0, 'Provide an update.')

export function createGuestDataRouter(database: Repository) {
  const router = createGuestRouter(database)
  router.get('/goals', async (_req,res) => { res.json(await (res.locals.repository as Repository ?? database).goalState(res.locals.guest)) })
  router.get('/goals/:id', async (req,res) => { res.json(await (res.locals.repository as Repository ?? database).getGoal(res.locals.guest,idSchema.parse(req.params.id))) })
  router.post('/goals', async (req,res) => { res.status(201).json(await (res.locals.repository as Repository ?? database).createGoal(res.locals.guest,goalSchema.strict().parse(req.body))) })
  router.patch('/goals/:id', async (req,res) => { res.json(await (res.locals.repository as Repository ?? database).updateGoal(res.locals.guest,idSchema.parse(req.params.id),goalPatch.parse(req.body))) })
  router.post('/goals/:id/renew',async(req,res)=>{
    const input=z.object({confirmation:z.literal('RENEW_BUDGET'),requestId:idSchema}).strict().parse(req.body)
    res.json(await (res.locals.repository as Repository??database).renewBudget(res.locals.guest,idSchema.parse(req.params.id),input.requestId))
  })
  router.delete('/goals/:id', async (req,res) => { res.json(await (res.locals.repository as Repository ?? database).deleteGoal(res.locals.guest,idSchema.parse(req.params.id))) })
  router.get('/goals/:id/contributions', async (req,res) => {
    const goal = await (res.locals.repository as Repository ?? database).getGoal(res.locals.guest,idSchema.parse(req.params.id))
    res.json((await (res.locals.repository as Repository ?? database).goalState(res.locals.guest)).contributions.filter(item => item.goalId === goal.id))
  })
  router.post('/goals/:id/contributions', async (req,res) => {
    const id = idSchema.parse(req.params.id)
    const contribution = contributionSchema.strict().parse(req.body)
    if (contribution.goalId !== id) { res.status(400).json({ error: 'Contribution goal ID must match the route.' }); return }
    res.status(201).json(await (res.locals.repository as Repository ?? database).contribute(res.locals.guest,contribution))
  })
  router.get('/profile', async (_req,res) => { res.json(await (res.locals.repository as Repository ?? database).getProfile(res.locals.guest)) })
  router.patch('/profile', async (req,res) => { res.json(await (res.locals.repository as Repository ?? database).updateProfile(res.locals.guest,profilePatch.parse(req.body))) })
  router.post('/guest/reset', async (req,res) => {
    if (res.locals.account) { res.status(403).json({ error: 'Guest reset is only available in guest mode. Account deletion requires fresh email verification.' }); return }
    const confirmation = z.object({ confirmation: z.literal('RESET_GUEST_DATA') }).strict().safeParse(req.body)
    if (!confirmation.success) { res.status(400).json({ error: 'Explicit confirmation is required to reset guest data.' }); return }
    await (res.locals.repository as Repository ?? database).resetGuest(res.locals.guest)
    res.json({ reset: true })
  })
  const errors: ErrorRequestHandler = (error,_req,res,_next) => {
    if (error instanceof DatabaseUnavailable) { res.status(503).json({ error: error.message }); return }
    if (error instanceof DatabaseInvalid) { res.status(400).json({ error: error.message }); return }
    if (error instanceof DatabaseNotFound) res.status(404).json({ error: error.message })
    else if (error instanceof DatabaseConflict) res.status(409).json({ error: error.message })
    else if (error instanceof ZodError || error?.name === 'ZodError' || error instanceof RangeError) res.status(400).json({ error: 'Invalid goal, contribution or profile data.' })
    else if (error.type === 'entity.parse.failed') res.status(400).json({ error: 'Invalid JSON.' })
    else if (error.type === 'entity.too.large') res.status(413).json({ error: 'Request is too large.' })
    else res.status(500).json({ error: 'Unable to access guest data. Please try again.' })
  }
  router.use(errors)
  return router
}
