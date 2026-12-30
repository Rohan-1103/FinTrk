import { AssistantContexts, ContextFailure } from './assistantContext.ts'
import { DatabaseUnavailable, DatabaseInvalid, DatabaseSessionChanged, type Repository } from './repository.ts'
import { Router, json, type ErrorRequestHandler, type Response } from 'express'
import { createGuestRouter } from './guestSession.ts'
import { z } from 'zod'
import { offlineOperationSchema, conversationConfirmationSchema, confirmedUpdateSchema, confirmedDeleteSchema, transactionSchema } from '@fintrk/transactions'
import { DatabaseConflict, DatabaseNotFound } from './database.ts'
import { transactionActionSchema } from './transactionActions.ts'
import { isLegacyLedger } from '@fintrk/transactions/ledger'
import { insightBudgetRows } from '@fintrk/transactions/insights'
import { validateRange } from '@fintrk/transactions/financialCalculations'

const recordsSchema = z.array(transactionSchema.strict()).min(1).max(500).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate IDs in batch.')
const batchSchema = z.object({ transactions: recordsSchema, importLocal: z.boolean().optional(), conversation:conversationConfirmationSchema.optional() }).strict()
const patchSchema = transactionSchema.omit({ id: true }).partial().strict().refine(item => Object.keys(item).length > 0, 'Provide at least one field.')
const uuid = z.string().uuid()
const manualRecord = transactionSchema.omit({ refundOf: true, splitGroupId: true, deletedAt: true })
  .extend({ source: z.literal('manual') }).strict()
const manualPatch = transactionSchema.omit({
  id: true, source: true, refundOf: true, splitGroupId: true, deletedAt: true,
}).partial().strict().refine(item => Object.keys(item).length > 0)

function managementRoutes(database?: Repository) {
  const router = Router()
  async function getOwner(res: Response) {
    const repo = (res.locals.repository as Repository | undefined) ?? database!
    if (database) return { repo, owner: res.locals.guest as string }
    const owner = res.locals.accountOwner as string
    const settings = await repo.getLedgerSettings?.(owner)
    if (!settings || isLegacyLedger(settings)) throw new DatabaseConflict('This path requires a configured non-legacy ledger.')
    return { repo, owner, ledger: { reportingTimeZone: settings.reportingTimeZone, nativeAccount: true } }
  }
  router.get('/', async (_req, res) => {
    const { repo, owner, ledger } = await getOwner(res)
    res.json(await repo.manageTransactions(owner, undefined, ledger))
  })
  router.post('/', async (req, res) => {
    const input = transactionActionSchema.safeParse(req.body)
    if (!input.success) {
      res.status(400).json({ error: 'Review and confirm a valid transaction action.' })
      return
    }
    const { repo, owner, ledger } = await getOwner(res)
    res.json(await repo.manageTransactions(owner, input.data, ledger))
  })
  return router
}

// Migration 016 restricts the browser's transactions API to the legacy reporting ledger.
export function createManualLedgerRouter() {
  const router = Router()
  router.use((req, res, next) => {
    if (!res.locals.account || req.get('X-FinTrk-Account') !== res.locals.account.id) {
      res.status(401).json({ error: 'Sign in to the original ledger account.' }); return
    }
    if (req.method !== 'GET' && !req.is('application/json')) {
      res.status(415).json({ error: 'Use application/json.' }); return
    }
    next()
  }, json({ limit: '512kb' }))
  function repository(res: Response) {
    const repo = res.locals.repository as Repository
    if (!repo.manualLedgerTransactions) throw new DatabaseUnavailable()
    return { readOrWrite: repo.manualLedgerTransactions, owner: res.locals.accountOwner as string }
  }
  router.use('/management', managementRoutes())
  router.post('/sync', async (req, res) => {
    const input = offlineOperationSchema.safeParse(req.body)
    if (!input.success || (input.data.kind === 'create' && !manualRecord.safeParse(input.data.transaction).success) ||
      (input.data.kind === 'update' && !manualPatch.safeParse(input.data.patch).success) ||
      (input.data.kind === 'delete' && input.data.id !== input.data.expected.id)) {
      res.status(400).json({ error: 'Invalid offline operation.' })
      return
    }
    const repo = res.locals.repository as Repository
    const owner = res.locals.accountOwner as string
    const settings = await repo.getLedgerSettings?.(owner)
    if (!settings || isLegacyLedger(settings)) throw new DatabaseConflict('This path requires a configured non-legacy ledger.')
    res.json(await repo.syncOperation(owner, input.data, { reportingTimeZone: settings.reportingTimeZone, nativeAccount: true }))
  })
  router.get('/', async (_req, res) => {
    const { readOrWrite, owner } = repository(res)
    res.json(await readOrWrite(owner))
  })
  router.post('/', async (req, res) => {
    const record = manualRecord.safeParse(req.body)
    if (!record.success) { res.status(400).json({ error: 'Invalid manual transaction.' }); return }
    const { readOrWrite, owner } = repository(res)
    res.status(201).json(await readOrWrite(owner, { create: record.data }))
  })
  router.patch('/:id', async (req, res) => {
    const id = uuid.safeParse(req.params.id)
    const patch = manualPatch.safeParse(req.body)
    if (!id.success || !patch.success) { res.status(400).json({ error: 'Invalid transaction update.' }); return }
    const { readOrWrite, owner } = repository(res)
    res.json(await readOrWrite(owner, { id: id.data, patch: patch.data }))
  })
  router.use((_req, res) => { res.status(404).json({ error: 'Manual ledger endpoint not found.' }) })
  router.use(transactionErrors)
  return router
}

const budgetRanges = z.object({
  start: z.iso.date(), end: z.iso.date(), previousStart: z.iso.date().optional(), previousEnd: z.iso.date().optional(),
}).strict().refine(value => !!value.previousStart === !!value.previousEnd)

export function createTransactionRouter(database: Repository, contexts?:AssistantContexts, clock: () => Date = () => new Date()) {
  const router = createGuestRouter(database)
  router.use('/management', managementRoutes(database))
  router.get('/insight-budgets', async (req, res) => {
    const parsed = budgetRanges.safeParse(req.query)
    if (!parsed.success) throw new DatabaseInvalid('Choose valid Insights budget ranges.')
    const { start, end, previousStart, previousEnd } = parsed.data
    const range = { start, end }
    const comparison = previousStart && previousEnd ? { start:previousStart, end:previousEnd } : null
    for (const value of comparison ? [range, comparison] : [range]) {
      try { validateRange(value) } catch { throw new DatabaseInvalid('Choose valid Insights budget ranges.') }
      if (Date.parse(value.end)-Date.parse(value.start)>3660*86_400_000) throw new DatabaseInvalid('Choose an Insights range of at most ten years.')
    }
    const repo = (res.locals.repository as Repository | undefined) ?? database
    const owner = res.locals.guest as string
    const { goals } = await repo.goalState(owner)
    const budgets = goals.filter(goal => goal.type === 'spending')
    const records = budgets.length ? await repo.list(owner) : []
    const now = clock()
    const calculate = (period: typeof range) => {
      try { return insightBudgetRows(records, budgets, period, now) }
      catch (error) {
        if (error instanceof RangeError) throw new DatabaseInvalid(error.message)
        throw error
      }
    }
    const current = calculate(range)
    const previous = comparison ? calculate(comparison) : null
    const contributors = new Set([...current, ...(previous ?? [])].flatMap(row => row.transactions))
    res.json({ current, previous, records: records.filter(record => contributors.has(record.id)) })
  })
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
  router.use(transactionErrors)
  return router
}

const transactionErrors: ErrorRequestHandler = (error, _req, res, _next) => {
    if(error instanceof ContextFailure){res.status(error.status).json({error:error.message});return}
    if (error instanceof DatabaseSessionChanged) { res.status(401).json({ error: error.message }); return }
    if (error instanceof DatabaseUnavailable) { res.status(503).json({ error: error.message }); return }
    if (error instanceof DatabaseInvalid) { res.status(400).json({ error: error.message }); return }
    if (error instanceof DatabaseConflict) res.status(409).json({ error: error.message })
    else if (error instanceof DatabaseNotFound) res.status(404).json({ error: error.message })
    else if (error.type === 'entity.too.large') res.status(413).json({ error: 'Transaction request is too large.' })
    else if (error.type === 'entity.parse.failed') res.status(400).json({ error: 'Invalid JSON.' })
    else res.status(500).json({ error: 'Unable to access transactions. Please retry; creation retries use the same IDs to prevent duplicates.' })
}
