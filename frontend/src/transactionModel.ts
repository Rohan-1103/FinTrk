import { z } from 'zod'
import { amountInputSchema, transactionSchema } from '@fintrk/transactions'
export { amountInputSchema, transactionSchema, categories, paymentMethods } from '@fintrk/transactions'
export type { Transaction } from '@fintrk/transactions'

export function localDateTime(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export const transactionInputSchema = transactionSchema.omit({ id: true, amountPaise: true, source: true, dateTime: true }).extend({
  amount: amountInputSchema,
  dateTime: z.string().refine(value => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false
    const date = new Date(value)
    return Number.isFinite(date.getTime()) && localDateTime(date) === value
  }, 'Choose a valid date and time.').transform(value => new Date(value).toISOString()),
}).transform(({ amount, ...values }) => ({ ...values, amountPaise: amount }))

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
export function formatINR(amountPaise: number) {
  const absolutePaise = Math.abs(amountPaise)
  return `${amountPaise < 0 ? '−' : ''}${inr.formatToParts(Math.floor(absolutePaise / 100)).map(part =>
    part.type === 'fraction' ? String(absolutePaise % 100).padStart(2, '0') : part.value,
  ).join('')}`
}

export function amountForInput(amountPaise: number) {
  return `${Math.floor(amountPaise / 100)}.${String(amountPaise % 100).padStart(2, '0')}`
}
