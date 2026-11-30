import { z } from 'zod'

export const paymentMethods = ['Cash', 'UPI', 'Debit Card', 'Credit Card', 'Bank Transfer', 'Wallet', 'Other', 'Unspecified'] as const
export const categories = ['Food & Drink', 'Groceries', 'Transport', 'Shopping', 'Bills & Utilities', 'Health', 'Entertainment', 'Salary', 'Business', 'Gifts', 'Other'] as const

const amountMessage = 'Enter a positive amount with at most two decimal places.'
export const amountInputSchema = z.string().trim().regex(/^\d+(\.\d{1,2})?$/, amountMessage).transform((value, context) => {
  const [rupees, fraction = ''] = value.split('.')
  const paise = BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (paise <= 0n || paise > BigInt(Number.MAX_SAFE_INTEGER)) {
    context.addIssue({ code: 'custom', message: 'Amount must be positive and within the supported range.' })
    return z.NEVER
  }
  return Number(paise)
})

export const transactionSchema = z.object({
  id: z.string().uuid(),
  type: z.enum(['income', 'expense']),
  amountPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  description: z.string().trim().min(1, 'Enter a description.').max(200, 'Use 200 characters or fewer.'),
  category: z.enum(categories),
  paymentMethod: z.enum(paymentMethods),
  dateTime: z.string().datetime({ offset: true }),
  source: z.enum(['manual', 'voice']),
})
export type Transaction = z.infer<typeof transactionSchema>
export const transactionProposalSchema = transactionSchema.omit({ id: true }).strict()
export type TransactionProposal = z.infer<typeof transactionProposalSchema>
export const clarificationContextSchema = z.object({ command: z.string().trim().min(1).max(6000), question: z.string().trim().min(1).max(300) }).strict()
export type ClarificationContext = z.infer<typeof clarificationContextSchema>
export const interpretationRequestSchema = z.object({ text: z.string().trim().min(1).max(2000), source: z.enum(['manual', 'voice']).default('manual'), clarification: clarificationContextSchema.optional() }).strict()
const responseFields = { mode: z.enum(['groq', 'parser']), notice: z.string() }
export const interpretationResponseSchema = z.discriminatedUnion('status', [
  z.object({ ...responseFields, status: z.literal('proposals'), proposals: z.array(transactionProposalSchema).min(1).max(10) }).strict(),
  z.object({ ...responseFields, status: z.literal('clarification'), question: z.string().trim().min(1).max(300), contextText: z.string().max(6000).optional() }).strict(),
])
export type InterpretationResponse = z.infer<typeof interpretationResponseSchema>

const goalDaySchema = z.string().refine(value => {
  const date = new Date(`${value}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}, 'Choose a valid date.')
export const goalSchema = z.object({
  id: z.string().uuid(), name: z.string().trim().min(1, 'Enter a goal name.').max(80, 'Use 80 characters or fewer.'),
  type: z.enum(['savings', 'spending']), targetPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  period: z.enum(['monthly', 'yearly', 'custom']), startDate: goalDaySchema, endDate: goalDaySchema,
  category: z.enum(categories).nullable(),
}).strict().superRefine((goal, context) => {
  if (goal.startDate > goal.endDate) context.addIssue({ code: 'custom', path: ['endDate'], message: 'End date must be on or after a valid start date.' })
  if (goal.period === 'monthly') {
    const start = `${goal.startDate.slice(0, 7)}-01`
    const next = new Date(`${start}T00:00:00Z`)
    if (Number.isFinite(next.getTime())) {
      next.setUTCMonth(next.getUTCMonth() + 1); next.setUTCDate(0)
      if (start !== goal.startDate || next.toISOString().slice(0, 10) !== goal.endDate) context.addIssue({ code: 'custom', path: ['endDate'], message: 'Monthly and yearly goals must cover a full calendar period.' })
    }
  }
  if (goal.period === 'yearly' && (goal.startDate !== `${goal.startDate.slice(0, 4)}-01-01` || goal.endDate !== `${goal.startDate.slice(0, 4)}-12-31`)) context.addIssue({ code: 'custom', path: ['endDate'], message: 'Monthly and yearly goals must cover a full calendar period.' })
  if (goal.type === 'savings' && goal.category !== null) context.addIssue({ code: 'custom', path: ['category'], message: 'Expense categories apply only to spending limits.' })
})
export type Goal = z.infer<typeof goalSchema>
export const contributionSchema = z.object({ id: z.string().uuid(), goalId: z.string().uuid(), amountPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), date: goalDaySchema }).strict()
export type Contribution = z.infer<typeof contributionSchema>
export const goalStateSchema = z.object({ goals: z.array(goalSchema), contributions: z.array(contributionSchema) }).superRefine((state, context) => {
  if (new Set(state.goals.map(item => item.id)).size !== state.goals.length || new Set(state.contributions.map(item => item.id)).size !== state.contributions.length) context.addIssue({ code: 'custom', message: 'Duplicate goal or contribution IDs.' })
  if (state.contributions.some(item => !state.goals.some(goal => goal.id === item.goalId && goal.type === 'savings'))) context.addIssue({ code: 'custom', message: 'Contributions must belong to an existing savings goal.' })
})
export type GoalState = z.infer<typeof goalStateSchema>
export const voiceLanguages = ['Automatic', 'English', 'Hindi', 'Hinglish', 'Marathi', 'Gujarati', 'Bengali'] as const
export const profileSchema = z.object({ displayName: z.string().trim().max(80), voiceLanguage: z.enum(voiceLanguages) }).strict()
export type Profile = z.infer<typeof profileSchema>
export const defaultProfile: Profile = { displayName: '', voiceLanguage: 'Automatic' }
