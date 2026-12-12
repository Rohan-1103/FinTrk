import {z} from 'zod'
import type {ErrorRequestHandler} from 'express'
import {createFinancialReport,reportPeriodSchema} from '@fintrk/transactions/reports'
import {createGuestRouter} from './guestSession.ts'
import type {Repository} from './repository.ts'
export function createReportRouter(database:Repository,clock:()=>Date){
 const router=createGuestRouter(database)
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next()})
 router.post('/preview',async(req,res)=>{
  const period=reportPeriodSchema.parse(req.body),repository=(res.locals.repository as Repository|undefined)??database
  // list() returns this owner's complete active history, never the UI's current page.
  const records=await repository.list(res.locals.guest)
  res.json(createFinancialReport(records,period,clock()))
 })
 const errors:ErrorRequestHandler=(error,_req,res,_next)=>res.status(error instanceof z.ZodError||error instanceof RangeError?400:503).json({error:error instanceof RangeError?error.message:error instanceof z.ZodError?'Choose a valid report period.':'Report could not be generated. No export was downloaded.'})
 router.use(errors);return router
}
