import {AssistantContexts,ContextFailure,type ConversationEntry} from './assistantContext.ts'
import {isDeepStrictEqual} from 'node:util'
import {type ErrorRequestHandler} from 'express'
import {z} from 'zod'
import {recurringChangeSchema} from '@fintrk/transactions/recurring'
import {createGuestRouter} from './guestSession.ts'
import type {Repository} from './repository.ts'
import {DatabaseConflict,DatabaseNotFound} from './database.ts'
import {DatabaseInvalid,DatabaseUnavailable} from './repository.ts'
export function createRecurringRouter(database:Repository,contexts:AssistantContexts){
 const router=createGuestRouter(database)
 router.get('/',async(_req,res)=>res.set('Cache-Control','no-store').json(await (res.locals.repository as Repository??database).recurringState(res.locals.guest)))
 router.post('/sync',async(_req,res)=>res.set('Cache-Control','no-store').json(await (res.locals.repository as Repository??database).syncRecurring(res.locals.guest)))
 router.post('/change',async(req,res)=>{
  const input=recurringChangeSchema.parse(req.body);let entry:ConversationEntry|undefined,reserved=false
  try{
   if(input.operation==='rule'&&input.conversation){
    entry=contexts.get(input.conversation.id,res.locals.guest)
    if(entry.busy||entry.revision!==input.conversation.revision)throw new ContextFailure(409,'Review the latest recurring proposal before confirming.')
    if(entry.confirmed?.requestId===input.requestId){if(entry.confirmed.operation!=='recurring'||!isDeepStrictEqual(entry.confirmed.value,input))throw new ContextFailure(409,'Conflicting recurring retry.')}
    else if(!entry.state.recurringRule||entry.state.recurringRule.id!==input.rule.id||input.expected)throw new ContextFailure(409,'There is no current recurring proposal to confirm.')
    entry.busy=true;reserved=true
   }
   const state=await (res.locals.repository as Repository??database).changeRecurring(res.locals.guest,input)
   if(entry){entry.confirmed={requestId:input.requestId,operation:'recurring',value:structuredClone(input)};entry.state.recurringRule=null;contexts.touch(entry)}
   res.set('Cache-Control','no-store').json(state)
  }finally{if(entry&&reserved)entry.busy=false}
 })
 const error:ErrorRequestHandler=(failure,_req,res,_next)=>{const status=failure instanceof ContextFailure?failure.status:failure instanceof DatabaseNotFound?404:failure instanceof DatabaseConflict?409:failure instanceof z.ZodError||failure instanceof RangeError||failure instanceof DatabaseInvalid?400:503;res.status(status).json({error:status===503?'Recurring data is unavailable. No completed transaction has been assumed.':failure instanceof z.ZodError?'Check recurring dates, amounts and explicit confirmation.':failure.message})}
 router.use(error);return router
}
