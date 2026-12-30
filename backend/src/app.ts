import {createSheetsRouter} from './sheetsRoutes.ts'
import {createReportRouter} from './reportRoutes.ts'
import {createNotificationRouter} from './notificationRoutes.ts'
import {createRecurringRouter} from './recurringRoutes.ts'
import express, { type ErrorRequestHandler } from 'express'
import { fileURLToPath } from 'node:url'
import { extname } from 'node:path'
import { readConfig, type ServerConfig } from './config.ts'
import type { TranscribeAudio } from './transcription.ts'
import { createVoiceTranscriber } from './indicTranscription.ts'
import { createVoiceRouter } from './voiceRoutes.ts'
import { createLockedVoiceRoutes } from './lockedVoiceRoutes.ts'
import { createAssistantRouter } from './assistantRoutes.ts'
import { createGroqInterpreter } from './groqInterpretation.ts'
import type { InterpretText } from './interpretation.ts'
import { createStorage } from './storage.ts'
import type { Repository } from './repository.ts'
import { createManualLedgerRouter, createTransactionRouter } from './transactionRoutes.ts'
import { createGuestDataRouter } from './guestDataRoutes.ts'
import { createAuthentication,AuthFailure,type AuthProvider } from './authentication.ts'
import { AssistantContexts } from './assistantContext.ts'
import { createAuthRouter } from './authRoutes.ts'
import {AIUsage} from './aiUsage.ts'
import {createGuestRouter} from './guestSession.ts'
import {securityHeaders,sameOriginAPI,RequestLimits} from './security.ts'
import {createGoogleSheets} from './googleSheets.ts'
import {createLedgerRouter} from './ledgerRoutes.ts'
import {LegacyLedgerUnavailable} from './cloudDatabase.ts'

export function createApp(config: ServerConfig = readConfig(), transcribe: TranscribeAudio = createVoiceTranscriber(config), interpret: InterpretText = createGroqInterpreter(config), clock: () => Date = () => new Date(), database: Repository = createStorage(config, ':memory:'), authProvider?: AuthProvider, frontendDirectory = fileURLToPath(new URL('../../frontend/dist/', import.meta.url)),googleTransport:typeof fetch=fetch) {
  const application = express()
  const contexts = new AssistantContexts(config.ASSISTANT_CONTEXT_TTL_SECONDS, () => clock().getTime())
  const usage=new AIUsage(database,config)
  const lockedVoice = createLockedVoiceRoutes(config, interpret, clock)
  application.disable('x-powered-by')
  if (config.TRUST_PROXY === '1') application.set('trust proxy', 1)
  const limits=new RequestLimits(()=>clock().getTime())
  application.use(securityHeaders)
  application.use('/api',sameOriginAPI)
  application.use('/api/assistant/interpret',limits.middleware('interpret-ip',120,60000))
  application.use('/api/voice/transcribe',limits.middleware('speech-ip',30,60000))
  application.use('/api/voice/locked',limits.middleware('locked-speech-ip',30,60000))
  const accountActionLimit=limits.middleware('auth-ip',120,600000)
  application.use('/api/auth',(req,res,next)=>req.method==='GET'?next():accountActionLimit(req,res,next))

  application.get('/api/health', (_request, response) => {
    response.json({ status: 'ok' })
  })
  application.get('/api/assistant/status', (_request, response) => {
    response.set('Cache-Control', 'no-store').json({ configured: Boolean(config.GROQ_API_KEY) })
  })
  const google=createGoogleSheets(config,googleTransport,clock)
  const authentication = createAuthentication(config,database,authProvider,() => clock().getTime(),{
    clearOwner:owner=>{contexts.clearOwner(owner);lockedVoice.clearOwner(owner)},
    prepareDeletion:async(owner,repo)=>{
      try { return await google.prepareDeletion(repo,owner) }
      catch(error) {
        // A ledger isolated from the legacy Sheets API cannot have a Sheets grant.
        if(error instanceof LegacyLedgerUnavailable) return async()=>true
        throw error
      }
    },
  })
  application.use('/api/ledger',authentication.guard,createLedgerRouter())
  application.use('/api/voice/locked',authentication.guard,createGuestRouter(database, true),(_req,res,next)=>usage.run(res.locals.guest,next),lockedVoice.router)
  application.use('/api/voice',authentication.guard,createGuestRouter(database,true),(_req,res,next)=>usage.run(res.locals.guest,next),createVoiceRouter(config, transcribe))
  application.use('/api/assistant', authentication.guard, createAssistantRouter(config, interpret, clock, database, contexts,usage))
  application.use('/api/auth',createAuthRouter(authentication,database,limits))
  application.use('/api/sheets',createSheetsRouter(config,database,authentication.guard,clock,googleTransport))
  application.use('/api/transactions/manual-ledger',authentication.guard,createManualLedgerRouter())
  application.use('/api/transactions',authentication.guard,createTransactionRouter(database, contexts, clock))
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
  for (const [route,file] of [['/delete-account','index.html'],['/delete-account.js','delete-account.js']]) {
    application.get(route,(_request,response,next) => {
      response.set('Cache-Control','no-store')
      response.sendFile(file,{ root:fileURLToPath(new URL('../account-deletion/',import.meta.url)) },error=>{if(error)next(error)})
    })
  }
  application.use(express.static(frontendDirectory, { index: false, setHeaders(response,path){if(/(?:offline-worker\.js|manifest\.webmanifest|offline\.html)$/.test(path))response.setHeader('Cache-Control','no-cache')} }))
  application.get('/{*splat}', (request, response, next) => {
    if (!request.accepts('html') || extname(request.path) || request.path.split('/').some(segment => segment.startsWith('.'))) { next(); return }
    response.sendFile('index.html', { root: frontendDirectory }, error => { if (error) next(error) })
  })
  // Suppress Express's default stack/body logging for unhandled/static failures.
  application.use(((error,_req,res,_next)=>{if(res.headersSent){res.end();return}res.status(503).json({error:'The requested resource is unavailable.'})}) as ErrorRequestHandler)
  return application
}

export const app = createApp()
