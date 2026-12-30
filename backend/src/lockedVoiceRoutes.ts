import { createHash, randomUUID } from 'node:crypto'
import { json, Router } from 'express'
import { isLegacyLedger } from '@fintrk/transactions/ledger'
import { transactionSchema, type Transaction } from '@fintrk/transactions'
import { z } from 'zod'
import type { ServerConfig } from './config.ts'
import { normalizeGroqLogging, type InterpretText } from './interpretation.ts'
import type { Repository } from './repository.ts'

type ArmedSession = {
  id: string
  account: string
  expiresAt: number
  busy: boolean
  saved: boolean
  record?: Transaction
  transcriptDigest?: string
}

const armInput = z.object({ action: z.literal('ENABLE_LOCKED_VOICE') }).strict()
const finalInput = z.object({ session: z.string().uuid(), text: z.string().trim().min(1).max(2_000) }).strict()
const sessionDuration = 8 * 60 * 60 * 1_000

export function createLockedVoiceRoutes(config: ServerConfig, interpret: InterpretText, clock: () => Date) {
  const router = Router()
  const armed = new Map<string, ArmedSession>()
  let active = 0
  const enabled = config.LOCKED_VOICE_ENABLED === '1' && Boolean(config.GROQ_API_KEY)
  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store')
    if (!enabled) {
      response.status(503).json({ error: 'Locked voice logging is not available.' })
      return
    }
    if (!response.locals.account || request.get('X-FinTrk-Account') !== response.locals.account.id) {
      response.status(401).json({ error: 'Sign in to the original ledger account.' })
      return
    }
    if (!request.is('application/json')) {
      response.status(415).json({ error: 'Use application/json.' })
      return
    }
    next()
  }, json({ limit: '12kb' }))

  router.post('/arm', async (request, response) => {
    if (!armInput.safeParse(request.body).success) {
      response.status(400).json({ error: 'Enable locked voice logging from FinTrk.' })
      return
    }
    const repository: Repository = response.locals.repository
    const owner: string = response.locals.accountOwner
    const settings = await repository.getLedgerSettings?.(owner)
    if (!settings || !isLegacyLedger(settings)) {
      response.status(409).json({ error: 'Locked voice logging requires a supported INR ledger.' })
      return
    }
    const now = clock().getTime()
    for (const [key, session] of armed) {
      if (session.expiresAt <= now) armed.delete(key)
    }
    if (armed.size >= 1_000 && !armed.has(owner)) {
      response.status(503).json({ error: 'Locked voice logging is busy.' })
      return
    }
    const id = randomUUID()
    armed.set(owner, { id, account: response.locals.account.id, expiresAt: now + sessionDuration, busy: false, saved: false })
    response.json({ session: id })
  })

  router.post('/save', async (request, response) => {
    const input = finalInput.safeParse(request.body)
    const owner: string = response.locals.accountOwner
    const session = armed.get(owner)
    if (!input.success) {
      response.status(400).json({ error: 'Provide a complete expense command.' })
      return
    }
    const valid = () => session && armed.get(owner) === session &&
      session.id === input.data.session && session.account === response.locals.account.id && session.expiresAt > clock().getTime()
    if (!session || !valid()) {
      response.status(409).json({ error: 'Enable locked voice logging again.' })
      return
    }
    const digest = createHash('sha256').update(input.data.text).digest('hex')
    if (session.transcriptDigest && session.transcriptDigest !== digest) {
      response.status(409).json({ error: 'Enable locked voice logging again.' })
      return
    }
    if (session.saved) {
      response.json({ saved: true })
      return
    }
    if (session.busy || active >= 2) {
      response.status(503).json({ error: 'Locked voice logging is busy.' })
      return
    }
    session.busy = true
    active++
    const repository: Repository = response.locals.repository
    const controller = new AbortController()
    const disconnect = () => { if (!response.writableEnded) controller.abort() }
    response.on('close', disconnect)
    const timeout = setTimeout(() => controller.abort(), 18_000)
    try {
      const settings = await repository.getLedgerSettings?.(owner)
      if (!settings || !isLegacyLedger(settings)) {
        response.status(409).json({ error: 'Enable locked voice logging again.' })
        return
      }
      if (!session.record) {
        const now = clock()
        const extracted = await interpret(input.data.text, now, controller.signal)
        const result = normalizeGroqLogging(extracted, input.data.text, now)
        const proposal = result?.status === 'proposals' && result.proposals.length === 1 ? result.proposals[0] : undefined
        if (!proposal || proposal.type !== 'expense' || proposal.splitGroupId || proposal.refundOf || proposal.deletedAt) {
          response.status(422).json({ error: 'Say one completed expense with a clear amount.' })
          return
        }
        session.record = transactionSchema.parse({ ...proposal, id: session.id })
        session.transcriptDigest = digest
      }
      controller.signal.throwIfAborted()
      if (!valid()) {
        response.status(409).json({ error: 'Enable locked voice logging again.' })
        return
      }
      await repository.insertBatch(owner, [session.record], `locked-voice:${session.id}`)
      session.saved = true
      delete session.record
      response.json({ saved: true })
    } catch {
      if (!response.destroyed) response.status(503).json({ error: 'Could not verify the expense save. Check the ledger.' })
    } finally {
      clearTimeout(timeout)
      response.off('close', disconnect)
      active--
      session.busy = false
    }
  })
  return { router, clearOwner: (owner: string) => armed.delete(owner) }
}
