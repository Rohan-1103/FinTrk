import { DatabaseUnavailable, DatabaseInvalid, type Repository } from './repository.ts'
import { type ErrorRequestHandler } from 'express'
import { createGuestRouter } from './guestSession.ts'
import { z } from 'zod'
import { transactionSchema } from '@fintrk/transactions'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'

const recordsSchema = z.array(transactionSchema.strict()).min(1).max(500).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate IDs in batch.')
const batchSchema = z.object({ transactions: recordsSchema, importLocal: z.boolean().optional() }).strict()
const patchSchema = transactionSchema.omit({ id: true }).partial().strict().refine(item => Object.keys(item).length > 0, 'Provide at least one field.')
const uuid = z.string().uuid()

export function createTransactionRouter(database: Repository) {
  const router = createGuestRouter(database)
  router.get('/', async (_req, res) => { res.json(await (res.locals.repository as Repository ?? database).list(res.locals.guest)) })
  router.post('/', async (req, res) => {
    const parsed = transactionSchema.strict().safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Invalid transaction.' }); return }
    res.status(201).json(await (res.locals.repository as Repository ?? database).insertBatch(res.locals.guest, [parsed.data], `single:${parsed.data.id}`))
  })
  router.post('/batch', async (req, res) => {
    const parsed = batchSchema.safeParse(req.body)
    const key = uuid.safeParse(req.get('Idempotency-Key'))
    if (!parsed.success || !key.success) { res.status(400).json({ error: 'Provide 1–500 valid transactions with unique IDs and a UUID Idempotency-Key.' }); return }
    res.json(await (res.locals.repository as Repository ?? database).insertBatch(res.locals.guest, parsed.data.transactions, parsed.data.importLocal ? 'import:local-v1' : `batch:${key.data}`))
  })
  router.patch('/:id', async (req, res) => {
    const id = uuid.safeParse(req.params.id)
    const patch = patchSchema.safeParse(req.body)
    if (!id.success || !patch.success) { res.status(400).json({ error: 'Invalid transaction ID or update.' }); return }
    res.json(await (res.locals.repository as Repository ?? database).update(res.locals.guest, id.data, patch.data))
  })
  router.delete('/:id', async (req, res) => {
    const id = uuid.safeParse(req.params.id)
    if (!id.success) { res.status(400).json({ error: 'Invalid transaction ID.' }); return }
    res.json(await (res.locals.repository as Repository ?? database).remove(res.locals.guest, id.data))
  })
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof DatabaseUnavailable) { res.status(503).json({ error: error.message }); return }
    if (error instanceof DatabaseInvalid) { res.status(400).json({ error: error.message }); return }
    if (error instanceof DatabaseConflict) res.status(409).json({ error: error.message })
    else if (error instanceof DatabaseNotFound) res.status(404).json({ error: error.message })
    else if (error.type === 'entity.too.large') res.status(413).json({ error: 'Transaction request is too large.' })
    else if (error.type === 'entity.parse.failed') res.status(400).json({ error: 'Invalid JSON.' })
    else res.status(500).json({ error: 'Unable to access transactions. Please retry; creation retries use the same IDs to prevent duplicates.' })
  }
  router.use(errors)
  return router
}
