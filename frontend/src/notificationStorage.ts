import {notificationStateSchema,notificationPreferencesSchema,type NotificationPreferences} from '@fintrk/transactions/notifications'
import {z} from 'zod'
import {guestRequest} from './guestApi'
export const notificationsChanged='fintrk:notification-preferences-changed'
export const loadNotifications=async()=>notificationStateSchema.parse(await guestRequest('/notifications'))
export const evaluateNotifications=async()=>notificationStateSchema.parse(await guestRequest('/notifications/evaluate',{method:'POST',body:'{}'}))
export async function saveNotificationPreferences(expected:NotificationPreferences,preferences:NotificationPreferences){const result=notificationStateSchema.parse(await guestRequest('/notifications/preferences',{method:'POST',body:JSON.stringify({expected,preferences:notificationPreferencesSchema.parse(preferences)})}));window.dispatchEvent(new Event(notificationsChanged));return result}
export const changeNotification=async(key:string,action:'read'|'unread'|'dismiss'|'claim')=>z.object({state:notificationStateSchema,claimed:z.boolean()}).parse(await guestRequest('/notifications/state',{method:'POST',body:JSON.stringify({key,action})}))
