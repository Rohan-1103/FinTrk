import { z } from 'zod'
import { amountInputSchema, categories, paymentMethods, transactionProposalSchema, type InterpretationResponse, type TransactionProposal } from '@fintrk/transactions'

export const modelInterpretationSchema = z.object({
  clarification: z.string().trim().min(1).max(300).nullable(),
  transactions: z.array(z.object({
    type: z.enum(['income', 'expense']),
    amountPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    amountEvidence: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(200),
    category: z.enum(categories),
    paymentMethod: z.enum(paymentMethods).nullable(),
    date: z.string().max(40).nullable(),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).nullable(),
  }).strict()).max(10),
}).strict()
export type ModelInterpretation = z.infer<typeof modelInterpretationSchema>
export type InterpretText = (text: string, now: Date, signal: AbortSignal) => Promise<unknown>
export const parserNotice = 'Limited deterministic parser (no API key): English commands with numeric INR amounts only. Use spent/paid/received/earned, a description, optional via payment method, and today/yesterday/tomorrow or YYYY-MM-DD. Separate full commands with ; or and. Word amounts, multilingual and complex or ambiguous commands need clarification or Groq.'

export function indiaDateTime(now: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const value = (type: string) => parts.find(part => part.type === type)!.value
  return { date: `${value('year')}-${value('month')}-${value('day')}`, time: `${value('hour')}:${value('minute')}:${value('second')}` }
}

function resolveDateTime(date: string | null, time: string | null, now: Date) {
  if (date === null && time === null) return now.toISOString()
  const current = indiaDateTime(now)
  let day = date ?? current.date
  const offset = day === 'today' ? 0 : day === 'yesterday' ? -1 : day === 'tomorrow' ? 1 : /^\d{1,3} days ago$/.test(day) ? -Number(day.split(' ')[0]) : null
  if (offset !== null) day = new Date(Date.parse(`${current.date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
  const calendarDate = new Date(`${day}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== day) return null
  return new Date(`${day}T${time ?? current.time}+05:30`).toISOString()
}

function numericEvidence(value: string) {
  const normalized = value.replace(/[०-९૦-૯০-৯]/g, char => String('०१२३४५६७८९'.includes(char) ? '०१२३४५६७८९'.indexOf(char) : '૦૧૨૩૪૫૬૭૮૯'.includes(char) ? '૦૧૨૩૪૫૬૭૮૯'.indexOf(char) : '০১২৩৪৫৬৭৮৯'.indexOf(char)))
    .replace(/[₹,\s]/g, '').replace(/^(?:rs\.?|inr)/i, '').replace(/(?:rupees|रुपये|रुपए|રૂપિયા|টাকা)$/i, '')
  return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? amountInputSchema.safeParse(normalized) : null
}

export function normalizeInterpretation(output: unknown, text: string, source: TransactionProposal['source'], now: Date, mode: 'groq' | 'parser'): InterpretationResponse {
  const raw = modelInterpretationSchema.parse(output)
  const notice = mode === 'parser' ? parserNotice : 'AI-generated proposals. Review the amounts, categories and dates. Nothing has been saved.'
  const clarify = (question: string): InterpretationResponse => ({ status: 'clarification', question, mode, notice })
  if (raw.clarification) {
    if (raw.transactions.length > 0) throw new Error('Conflicting interpretation response')
    return clarify(raw.clarification)
  }
  if (raw.transactions.length === 0) throw new Error('Empty interpretation response')
  const proposals: TransactionProposal[] = []
  for (const transaction of raw.transactions) {
    if (!text.normalize('NFC').toLocaleLowerCase().includes(transaction.amountEvidence.normalize('NFC').toLocaleLowerCase())) {
      return clarify('What exact amount should be used for each transaction? Please include it in your command.')
    }
    const numeric = numericEvidence(transaction.amountEvidence)
    if (numeric && (!numeric.success || numeric.data !== transaction.amountPaise)) {
      return clarify(`Please confirm the exact rupee amount for “${transaction.description}”.`)
    }
    const dateTime = resolveDateTime(transaction.date, transaction.time, now)
    if (!dateTime) return clarify(`Which exact date should be used for “${transaction.description}”?`)
    proposals.push(transactionProposalSchema.parse({ type: transaction.type, amountPaise: transaction.amountPaise, description: transaction.description, category: transaction.category, paymentMethod: transaction.paymentMethod ?? 'Unspecified', dateTime, source }))
  }
  return { status: 'proposals', proposals, mode, notice }
}
