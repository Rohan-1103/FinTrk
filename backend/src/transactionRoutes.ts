import { AssistantContexts, ContextFailure } from './assistantContext.ts'
import { DatabaseUnavailable, DatabaseInvalid, type Repository } from './repository.ts'
import { type ErrorRequestHandler } from 'express'
import { createGuestRouter } from './guestSession.ts'
import { z } from 'zod'
import { offlineOperationSchema, conversationConfirmationSchema, confirmedUpdateSchema, confirmedDeleteSchema, transactionSchema } from '@fintrk/transactions'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'

const recordsSchema = z.array(transactionSchema.strict()).min(1).max(500).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate IDs in batch.')
const batchSchema = z.object({ transactions: recordsSchema, importLocal: z.boolean().optional(), conversation:conversationConfirmationSchema.optional() }).strict()
const patchSchema = transactionSchema.omit({ id: true }).partial().strict().refine(item => Object.keys(item).length > 0, 'Provide at least one field.')
const uuid = z.string().uuid()

export function createTransactionRouter(database: Repository, contexts?:AssistantContexts) {
  const router = createGuestRouter(database)
  router.get('/', async (_req, res) => { res.json(await (res.locals.repository as Repository ?? database).list(res.locals.guest)) })
  router.post('/sync',async(req,res)=>{
    if(!res.locals.account || req.get('X-FinTrk-Account')!==res.locals.account.id){res.status(401).json({error:'Sign in to the same account before synchronizing. Pending changes are preserved.'});return}
    const input=offlineOperationSchema.safeParse(req.body)
    if(!input.success){res.status(400).json({error:'Invalid offline operation.'});return}
    res.json(await (res.locals.repository as Repository).syncOperation(res.locals.guest,input.data))
  })
  router.get('/deleted', async (_req,res) => {res.json(await (res.locals.repository as Repository ?? database).listDeleted(res.locals.guest))})
  router.post('/:id/restore', async (req,res) => {
    const id=uuid.safeParse(req.params.id)
    if(!id.success || !z.object({confirmation:z.literal('RESTORE_TRANSACTION')}).strict().safeParse(req.body).success){res.status(400).json({error:'Confirm restoration of a valid transaction.'});return}
    res.json(await (res.locals.repository as Repository ?? database).restore(res.locals.guest,id.data))
  })
  router.post('/', async (req, res) => {
    const parsed = transactionSchema.strict().safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Invalid transaction.' }); return }
    res.status(201).json(await (res.locals.repository as Repository ?? database).insertBatch(res.locals.guest, [parsed.data], `single:${parsed.data.id}`))
  })
  router.post('/batch', async (req, res) => {
    const parsed = batchSchema.safeParse(req.body)
    const key = uuid.safeParse(req.get('Idempotency-Key'))
    if (!parsed.success || !key.success) { res.status(400).json({ error: 'Provide 1–500 valid transactions with unique IDs and a UUID Idempotency-Key.' }); return }
    const execute=async()=> await (res.locals.repository as Repository ?? database).insertBatch(res.locals.guest,parsed.data.transactions,parsed.data.importLocal?'import:local-v1':`batch:${key.data}`)
    if(parsed.data.conversation){
      if(!contexts || parsed.data.importLocal){res.status(400).json({error:'Invalid assistant confirmation.'});return}
      res.json(await contexts.confirm(res.locals.guest,parsed.data.conversation,key.data,'logging',parsed.data.transactions,execute));return
    }
    res.json(await execute())
  })
  router.patch('/:id', async (req, res) => {
    const id = uuid.safeParse(req.params.id)
    if (req.body && ('expected' in req.body || 'confirmation' in req.body || 'patch' in req.body)) {
      const input = confirmedUpdateSchema.safeParse(req.body)
      if (!id.success || !input.success) { res.status(400).json({ error:'Review and explicitly confirm valid transaction changes.' }); return }
      const { expected, requestId, patch, conversation } = input.data
      const execute=async()=> await (res.locals.repository as Repository ?? database).update(res.locals.guest,id.data,patch,{expected,requestId,...(conversation?{conversation}:{})})
      if(conversation){if(!contexts){res.status(400).json({error:'Invalid assistant confirmation.'});return};res.json(await contexts.confirm(res.locals.guest,conversation,requestId,'update',{expected,patch},execute));return}
      res.json(await execute())
      return
    }
    const patch = patchSchema.safeParse(req.body)
    if (!id.success || !patch.success) { res.status(400).json({ error: 'Invalid transaction ID or update.' }); return }
    res.json(await (res.locals.repository as Repository ?? database).update(res.locals.guest, id.data, patch.data))
  })
  router.delete('/:id', async (req, res) => {
    const id = uuid.safeParse(req.params.id)
    if (!id.success) { res.status(400).json({ error: 'Invalid transaction ID.' }); return }
    const resolveRefunds=req.body?.resolveRefunds===true
    if (req.body && Object.keys(req.body).some(key=>key!=='resolveRefunds')) {
      const input = confirmedDeleteSchema.extend({resolveRefunds:z.boolean().optional()}).safeParse(req.body)
      if (!input.success) { res.status(400).json({ error:'Review and explicitly confirm a valid deletion.' }); return }
      const {expected,requestId,conversation}=input.data
      const execute=async()=> await (res.locals.repository as Repository ?? database).remove(res.locals.guest,id.data,{expected,requestId,...(conversation?{conversation}:{})},resolveRefunds)
      if(conversation){if(!contexts){res.status(400).json({error:'Invalid assistant confirmation.'});return};res.json(await contexts.confirm(res.locals.guest,conversation,requestId,'remove',{expected},execute));return}
      res.json(await execute())
      return
    }
    if(req.body && !z.object({resolveRefunds:z.boolean().optional()}).strict().safeParse(req.body).success){res.status(400).json({error:'Invalid deletion options.'});return}
    res.json(await (res.locals.repository as Repository ?? database).remove(res.locals.guest, id.data,undefined,resolveRefunds))
  })
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if(error instanceof ContextFailure){res.status(error.status).json({error:error.message});return}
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
