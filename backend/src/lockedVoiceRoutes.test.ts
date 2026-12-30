import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { readConfig } from './config.ts'
import { createLockedVoiceRoutes } from './lockedVoiceRoutes.ts'
import { legacyLedger } from '@fintrk/transactions/ledger'
import { parseSimpleCommand } from './fallbackParser.ts'
import type { Repository } from './repository.ts'

const text = 'Spent 17 rupees on tea'
const proposal = {
  type: 'expense', amountPaise: 1_700, amountEvidence: '17 rupees', description: 'tea',
  category: 'Food & Drink', paymentMethod: null, date: null, time: null,
}
const a = 'account-a'
const b = 'account-b'

function setup(enabled = true) {
  const interpret = vi.fn().mockResolvedValue({
    query: null, correction: null, followUp: null, planning: null, recurring: null,
    clarification: null,
    transactions: [{ ...proposal, statementEvidence: text, paymentEvidence: null, timeOfDay: null, paymentSplit: null, personalShare: null }],
  })
  const insertBatch = vi.fn().mockResolvedValue([])
  const repository = {
    insertBatch,
    getLedgerSettings: async () => legacyLedger,
  } as unknown as Repository
  let instant = Date.parse('2026-12-18T09:00:00Z')
  const routes = createLockedVoiceRoutes(readConfig({
    GROQ_API_KEY: 'test', LOCKED_VOICE_ENABLED: enabled ? '1' : '0',
  }), interpret, () => new Date(instant))
  const app = express()
  app.use((req, res, next) => {
    const account = req.get('X-Test-Authenticated')
    if (account) {
      res.locals.account = { id: account }
      res.locals.accountOwner = account
      res.locals.repository = repository
    }
    next()
  }, routes.router)
  const send = (path: string, body: object, account?: string) => {
    const call = request(app).post(path)
    if (account) call.set('X-Test-Authenticated', account).set('X-FinTrk-Account', account)
    return call.send(body)
  }
  const arm = async (account = a) => (await send('/arm', { action: 'ENABLE_LOCKED_VOICE' }, account).expect(200)).body.session as string
  return { send, arm, interpret, insertBatch, clearOwner: routes.clearOwner, expire: () => { instant += 8 * 60 * 60 * 1_000 } }
}

describe('locked voice saves', () => {
  it('requires deployment enablement and an explicitly armed account', async () => {
    await setup(false).send('/arm', { action: 'ENABLE_LOCKED_VOICE' }, a).expect(503)
    const test = setup()
    await test.send('/arm', { action: 'ENABLE_LOCKED_VOICE' }).expect(401)
    await test.send('/arm', {}, a).expect(400)
    expect(test.insertBatch).not.toHaveBeenCalled()
  })

  it('writes one grounded expense and replays its acknowledgement without another write', async () => {
    const test = setup()
    const session = await test.arm()
    const result = await test.send('/save', { session, text }, a).expect(200)
    expect(result.body).toEqual({ saved: true })
    await test.send('/save', { session, text }, a).expect(200)
    await test.send('/save', { session, text: 'Spent 170 on tea' }, a).expect(409)
    expect(test.insertBatch).toHaveBeenCalledTimes(1)
    expect(test.insertBatch).toHaveBeenCalledWith(a, [expect.objectContaining({
      id: session, amountPaise: 1_700, type: 'expense', source: 'voice',
    })], `locked-voice:${session}`)
  })

  it('rejects wrong-owner, expired and revoked sessions before interpretation', async () => {
    const test = setup()
    const session = await test.arm()
    await test.send('/save', { session, text }, b).expect(409)
    test.expire()
    await test.send('/save', { session, text }, a).expect(409)
    const next = await test.arm()
    test.clearOwner(a)
    await test.send('/save', { session: next, text }, a).expect(409)
    expect(test.interpret).not.toHaveBeenCalled()
  })

  it('normalizes the advanced logging-only output used by the Samsung fixture', async () => {
    const test = setup()
    const command = 'I spent seventeen rupees on tea in cash today'
    test.interpret.mockResolvedValue(parseSimpleCommand(command))
    const session = await test.arm()
    await test.send('/save', { session, text: command }, a).expect(200)
    expect(test.insertBatch).toHaveBeenCalledWith(a, [expect.objectContaining({
      amountPaise: 1_700, paymentMethod: 'Cash',
    })], `locked-voice:${session}`)
  })

  it('rejects clarification, multiple entries and unsupported amount evidence', async () => {
    const test = setup()
    const session = await test.arm()
    test.interpret.mockResolvedValueOnce({ clarification: 'How much?', transactions: [] })
    test.interpret.mockResolvedValueOnce({ clarification: null, transactions: [proposal, proposal] })
    test.interpret.mockResolvedValueOnce({ clarification: null, transactions: [{ ...proposal, amountPaise: 2_000 }] })
    for (let i = 0; i < 3; i++) await test.send('/save', { session, text }, a).expect(422)
    expect(test.insertBatch).not.toHaveBeenCalled()
  })
})
