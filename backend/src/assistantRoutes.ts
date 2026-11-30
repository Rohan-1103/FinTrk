import express, { Router, type ErrorRequestHandler } from 'express'
import { interpretationRequestSchema, interpretationResponseSchema } from '@fintrk/transactions'
import type { ServerConfig } from './config.ts'
import { normalizeInterpretation, type InterpretText } from './interpretation.ts'
import { parseSimpleCommand } from './fallbackParser.ts'
import { mergeSimpleClarification } from './clarification.ts'

export function createAssistantRouter(config: ServerConfig, interpret: InterpretText, clock: () => Date = () => new Date()) {
  const router = Router()
  let active = 0
  router.post('/interpret', express.json({ limit: '32kb' }), async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const input = interpretationRequestSchema.safeParse(request.body)
    if (!input.success) { response.status(400).json({ error: 'Provide a text command of 1–2000 characters and a manual or voice source.' }); return }
    if (active >= 2) { response.status(503).json({ error: 'Interpretation is busy. Please try again shortly.' }); return }
    active++
    const controller = new AbortController()
    const disconnected = () => { if (!response.writableEnded) controller.abort() }
    response.on('close', disconnected)
    const timer = setTimeout(() => controller.abort(), 30_000)
    try {
      const now = clock()
      const mode = config.GROQ_API_KEY ? 'groq' : 'parser'
      const context = input.data.clarification
      const userText = context ? `${context.command}\n${input.data.text}` : input.data.text
      if (userText.length > 6000) { response.status(400).json({ error: 'This clarification is too long. Please start with a new complete command.' }); return }
      const merged = context ? mergeSimpleClarification(context.command, input.data.text) : input.data.text
      const modelText = context ? `Original command and prior user details:\n${context.command}\nClarification question (context only, not a transaction): ${context.question}\nAdditional user details:\n${input.data.text}\nUse these details together to interpret every transaction in the original command.` : input.data.text
      const raw = mode === 'groq' ? await interpret(modelText, now, controller.signal) : merged ? parseSimpleCommand(merged) : { clarification: 'Please give the complete revised English command with its exact amount, type, description and any date/payment details.', transactions: [] }
      if (controller.signal.aborted) {
        if (!response.destroyed) response.status(504).json({ error: 'Interpretation timed out. Please try again.' })
        return
      }
      const result = normalizeInterpretation(raw, mode === 'parser' && merged ? merged : userText, input.data.source, now, mode)
      if (result.status === 'clarification') result.contextText = mode === 'parser' && merged ? merged : userText
      response.json(interpretationResponseSchema.parse(result))
    } catch {
      if (!response.destroyed) response.status(controller.signal.aborted ? 504 : 502).json({ error: controller.signal.aborted ? 'Interpretation timed out. Please try again.' : 'The interpretation could not be validated. Please rephrase the command or try again; no transactions were saved.' })
    } finally {
      clearTimeout(timer)
      response.off('close', disconnected)
      active--
    }
  })
  const bodyError: ErrorRequestHandler = (error, _request, response, _next) => {
    response.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'Send a valid JSON text command of at most 2000 characters.' })
  }
  router.use(bodyError)
  return router
}
