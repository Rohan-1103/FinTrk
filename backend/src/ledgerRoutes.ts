import { Router,json,type ErrorRequestHandler } from 'express'
import { z,ZodError } from 'zod'
import { ledgerCurrencies,ledgerSetup,ledgerTimeZones,legacyLedger } from '@fintrk/transactions/ledger'
import { DatabaseConflict } from './database.ts'
import { DatabaseInvalid,DatabaseUnavailable,type Repository } from './repository.ts'

const choiceSchema=z.object({
  currency:z.string().regex(/^[A-Z]{3}$/),
  reportingTimeZone:z.string().min(1).max(96),
}).strict()
const choices={currencies:ledgerCurrencies,timeZones:ledgerTimeZones()}

export function createLedgerRouter() {
  const router=Router()
  router.get('/',async (_req,res)=>{
    if(!res.locals.account) {
      res.json({settings:legacyLedger,setupRequired:false,guest:true})
      return
    }
    const repo=res.locals.repository as Repository
    if(!repo.getLedgerSettings) throw new DatabaseUnavailable()
    const settings=await repo.getLedgerSettings(res.locals.accountOwner)
    res.json(settings ? {settings,setupRequired:false,guest:false}
      : {settings:null,setupRequired:true,guest:false,choices})
  })
  router.put('/',json({limit:'2kb'}),async(req,res)=>{
    if(!res.locals.account || req.get('X-FinTrk-Account')!==res.locals.account.id) {
      res.status(401).json({error:'Verify the account before choosing ledger settings.'})
      return
    }
    if(!req.is('application/json')) {
      res.status(415).json({error:'Use application/json.'})
      return
    }
    const proposed=ledgerSetup(choiceSchema.parse(req.body))
    const repo=res.locals.repository as Repository
    if(!repo.configureLedgerSettings) throw new DatabaseUnavailable()
    const settings=await repo.configureLedgerSettings(res.locals.accountOwner,proposed)
    res.json({settings,setupRequired:false,guest:false})
  })
  const errors:ErrorRequestHandler=(error,_req,res,_next)=>{
    if(error instanceof DatabaseConflict) res.status(409).json({error:error.message})
    else if(error instanceof RangeError||error instanceof ZodError||error instanceof DatabaseInvalid||error.type==='entity.parse.failed') {
      res.status(400).json({error:'Choose a supported currency and IANA reporting time zone.'})
    } else if(error.type==='entity.too.large') res.status(413).json({error:'Request is too large.'})
    else res.status(503).json({error:'Ledger settings are temporarily unavailable.'})
  }
  router.use(errors)
  return router
}
