import {recurringStateSchema,recurringChangeSchema,type RecurringChange} from '@fintrk/transactions/recurring'
import {guestRequest} from './guestApi'
import {refreshTransactions} from './transactionStorage'
export const recurringEvent='fintrk:recurring-changed'
export const readRecurring=async()=>recurringStateSchema.parse(await guestRequest('/recurring'))
export async function syncRecurring(){const state=recurringStateSchema.parse(await guestRequest('/recurring/sync',{method:'POST',body:'{}'}));window.dispatchEvent(new Event(recurringEvent));return state}
export async function saveRecurring(input:RecurringChange){
 const value=recurringChangeSchema.parse(input),state=recurringStateSchema.parse(await guestRequest('/recurring/change',{method:'POST',body:JSON.stringify(value)}))
 window.dispatchEvent(new Event(recurringEvent))
 if(value.operation==='confirm'||value.operation==='rule'&&value.history?.choice==='backfill')await refreshTransactions()
 return state
}
