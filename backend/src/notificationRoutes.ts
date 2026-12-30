import {z} from 'zod'
import type {ErrorRequestHandler} from 'express'
import {notificationActionSchema,notificationPreferencesSchema} from '@fintrk/transactions/notifications'
import {createGuestRouter} from './guestSession.ts'
import {DatabaseConflict,DatabaseNotFound} from './database.ts'
import {DatabaseInvalid,type Repository} from './repository.ts'
export function createNotificationRouter(database:Repository){
 const router=createGuestRouter(database)
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next()})
 router.get('/',async(_req,res)=>{res.set('Cache-Control','no-store').json(await (res.locals.repository as Repository??database).notificationState(res.locals.guest))})
 router.post('/evaluate',async(_req,res)=>{res.set('Cache-Control','no-store').json(await (res.locals.repository as Repository??database).evaluateNotifications(res.locals.guest))})
 router.post('/preferences',async(req,res)=>{const value=z.object({expected:notificationPreferencesSchema,preferences:notificationPreferencesSchema}).strict().parse(req.body);res.json(await (res.locals.repository as Repository??database).saveNotificationPreferences(res.locals.guest,value.expected,value.preferences))})
 router.post('/state',async(req,res)=>{const value=z.object({key:z.string().min(1).max(200),action:notificationActionSchema}).strict().parse(req.body);res.json(await (res.locals.repository as Repository??database).changeNotification(res.locals.guest,value.key,value.action))})
 const errors:ErrorRequestHandler=(error,_req,res,_next)=>{res.status(error instanceof DatabaseNotFound?404:error instanceof DatabaseConflict?409:error instanceof z.ZodError||error instanceof DatabaseInvalid||error instanceof RangeError?400:503).json({error:error instanceof DatabaseConflict||error instanceof DatabaseNotFound?error.message:error instanceof z.ZodError?'Check notification settings and action.':'Notifications are unavailable. Financial records have not been changed.'})}
 router.use(errors);return router
}
