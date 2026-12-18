import {createSheetsRouter} from './sheetsRoutes.ts'
import {createReportRouter} from './reportRoutes.ts'
import {createNotificationRouter} from './notificationRoutes.ts'
import {createRecurringRouter} from './recurringRoutes.ts'
import express, { type ErrorRequestHandler } from 'express'
import { fileURLToPath } from 'node:url'
import { extname } from 'node:path'
import { readConfig, type ServerConfig } from './config.ts'
import { createGroqTranscriber, type TranscribeAudio } from './transcription.ts'
import { createVoiceRouter } from './voiceRoutes.ts'
import { createAssistantRouter } from './assistantRoutes.ts'
import { createGroqInterpreter } from './groqInterpretation.ts'
import type { InterpretText } from './interpretation.ts'
import { createStorage } from './storage.ts'
import type { Repository } from './repository.ts'
import { createTransactionRouter } from './transactionRoutes.ts'
import { createGuestDataRouter } from './guestDataRoutes.ts'
import { createAuthentication,AuthFailure,type AuthProvider } from './authentication.ts'
import { AssistantContexts } from './assistantContext.ts'
import { createAuthRouter } from './authRoutes.ts'
import {AIUsage} from './aiUsage.ts'
import {createGuestRouter} from './guestSession.ts'

export function createApp(config: ServerConfig = readConfig(), transcribe: TranscribeAudio = createGroqTranscriber(config), interpret: InterpretText = createGroqInterpreter(config), clock: () => Date = () => new Date(), database: Repository = createStorage(config, ':memory:'), authProvider?: AuthProvider, frontendDirectory = fileURLToPath(new URL('../../frontend/dist/', import.meta.url)),googleTransport:typeof fetch=fetch) {
  const application = express()
  const contexts = new AssistantContexts(config.ASSISTANT_CONTEXT_TTL_SECONDS, () => clock().getTime())
  const usage=new AIUsage(database,config)
  application.disable('x-powered-by')
  if (config.TRUST_PROXY === '1') application.set('trust proxy', 1)

  application.get('/api/health', (_request, response) => {
    response.json({ status: 'ok' })
  })
  application.get('/api/assistant/status', (_request, response) => {
    response.set('Cache-Control', 'no-store').json({ configured: Boolean(config.GROQ_API_KEY) })
  })
  const authentication = createAuthentication(config,database,authProvider,() => clock().getTime())
  application.use('/api/voice',authentication.guard,createGuestRouter(database,true),(_req,res,next)=>usage.run(res.locals.guest,next),createVoiceRouter(config, transcribe))
  application.use('/api/assistant', authentication.guard, createAssistantRouter(config, interpret, clock, database, contexts,usage))
  application.use('/api/auth',createAuthRouter(authentication,database))
  application.use('/api/sheets',createSheetsRouter(config,database,authentication.guard,clock,googleTransport))
  application.use('/api/transactions',authentication.guard,createTransactionRouter(database, contexts))
  application.use('/api/reports',authentication.guard,createReportRouter(database,clock))
  application.use('/api/notifications',authentication.guard,createNotificationRouter(database))
  application.use('/api/recurring',authentication.guard,createRecurringRouter(database,contexts))
  application.use('/api',authentication.guard,createGuestDataRouter(database))
  const errors: ErrorRequestHandler = (error,_req,res,_next) => {
    res.status(error instanceof AuthFailure ? error.status : 503).json({ error: error instanceof AuthFailure ? error.message : 'Session validation is unavailable. No guest fallback was used.' })
  }
  application.use(errors)
  // API misses must never return the SPA document.
  application.use('/api', (_request, response) => { response.status(404).json({ error: 'API endpoint not found.' }) })
  application.use(express.static(frontendDirectory, { index: false, setHeaders(response,path){if(/(?:offline-worker\.js|manifest\.webmanifest|offline\.html)$/.test(path))response.setHeader('Cache-Control','no-cache')} }))
  application.get('/{*splat}', (request, response, next) => {
    if (!request.accepts('html') || extname(request.path) || request.path.split('/').some(segment => segment.startsWith('.'))) { next(); return }
    response.sendFile('index.html', { root: frontendDirectory }, error => { if (error) next(error) })
  })
  return application
}

export const app = createApp()
