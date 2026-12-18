import { z } from 'zod'

export const paymentMethods = ['Cash', 'UPI', 'Debit Card', 'Credit Card', 'Bank Transfer', 'Wallet', 'Other', 'Unspecified'] as const
export const categories = ['Food & Drink', 'Groceries', 'Transport', 'Shopping', 'Bills & Utilities', 'Health', 'Entertainment', 'Salary', 'Business', 'Gifts', 'Other'] as const
export const incomeCategories = ['Salary','Business','Gifts','Other'] as const
export const expenseCategories = categories.filter(category=>category!=='Salary')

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
  timePrecision:z.enum(['day','morning','afternoon','evening','night']).nullable().optional(),
  merchant: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(2000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).transform(tags => [...new Set(tags.map(tag => tag.toLocaleLowerCase('en-IN')))].sort()).optional(),
  refundOf: z.string().uuid().nullable().optional(),
  splitGroupId: z.string().uuid().nullable().optional(),
  deletedAt: z.string().datetime({ offset: true }).nullable().optional(),
})
export type Transaction = z.infer<typeof transactionSchema>
export const transactionProposalSchema = transactionSchema.omit({ id: true }).strict()
export type TransactionProposal = z.infer<typeof transactionProposalSchema>
export const clarificationContextSchema = z.object({ command: z.string().trim().min(1).max(6000), question: z.string().trim().min(1).max(300) }).strict()
export type ClarificationContext = z.infer<typeof clarificationContextSchema>
export const interpretationRequestSchema = z.object({ text: z.string().trim().min(1).max(2000), source: z.enum(['manual', 'voice']).default('manual'), clarification: clarificationContextSchema.optional(), pendingProposals:z.array(transactionProposalSchema).max(10).optional() }).strict()
export const conversationStampSchema = z.object({ id:z.string().uuid(), revision:z.number().int().nonnegative(), expiresAt:z.number().int(), ttlSeconds:z.number().int().positive() }).strict()
export const conversationConfirmationSchema = conversationStampSchema.pick({id:true,revision:true})
export type ConversationStamp = z.infer<typeof conversationStampSchema>
export type ConversationConfirmation = z.infer<typeof conversationConfirmationSchema>
const responseFields = { mode: z.enum(['groq', 'parser']), notice: z.string(), conversation:conversationStampSchema.optional() }
export const queryMetrics = ['income', 'expenditure', 'net_savings', 'savings_rate', 'transaction_count', 'category_expenditure', 'payment_expenditure', 'highest_expense', 'average_daily_expenditure', 'remaining_budget', 'goal_progress'] as const
export const queryPeriods = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year', 'last_year', 'custom'] as const
export const queryLanguages = ['English', 'Hindi', 'Hinglish', 'Marathi', 'Gujarati', 'Bengali'] as const
const queryPeriodSchema = z.object({ period: z.enum(queryPeriods), start: z.string().max(10).nullable(), end: z.string().max(10).nullable() }).strict()
// Model output contains extraction only: no figures, SQL, prose answers or record identifiers.
export const financialQuerySchema = z.object({
  metric: z.enum(queryMetrics), category: z.enum(categories).nullable(), paymentMethod: z.enum(paymentMethods).nullable(),
  time: queryPeriodSchema, compare: z.boolean(), comparison: queryPeriodSchema.nullable(),
  goalName: z.string().trim().min(1).max(80).nullable(), language: z.enum(queryLanguages),
}).strict()
export const contextualChangeSchema = z.object({
  metric:z.enum(queryMetrics).nullable(),category:z.enum(categories).nullable(),paymentMethod:z.enum(paymentMethods).nullable(),
  time:queryPeriodSchema.nullable(),amountPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),amountEvidence:z.string().trim().min(1).max(100).nullable(),addAnother:z.boolean(),
}).strict()
export type ContextualChange=z.infer<typeof contextualChangeSchema>
export type FinancialQuery = z.infer<typeof financialQuerySchema>
const queryRangeSchema = z.object({ start: z.string(), end: z.string() }).strict()
const queryValueSchema = z.object({ value: z.number().finite().nullable(), unit: z.enum(['paise', 'percent', 'count']),
  breakdown: z.array(z.object({ label: z.string(), amountPaise: z.number().int() }).strict()),
  progress: z.object({ name: z.string(), currentPaise: z.number().int(), targetPaise: z.number().int(), percentage: z.number(), excessPaise: z.number().int() }).strict().nullable(),
  transactions: z.array(transactionSchema),
  contributions: z.array(z.object({ id: z.string(), date: z.string(), amountPaise: z.number().int() }).strict()),
}).strict()
export const financialAnswerSchema = z.object({
  query: financialQuerySchema, range: queryRangeSchema, current: queryValueSchema,
  previous: z.object({ range: queryRangeSchema, result: queryValueSchema, difference: z.number().nullable(), changePercent: z.number().nullable() }).strict().nullable(),
  message: z.enum(['ok', 'empty', 'unavailable_goal', 'ambiguous_goal']),
}).strict()
export type FinancialAnswer = z.infer<typeof financialAnswerSchema>
// Extraction has no record IDs: only repository matching can produce candidates.
const correctionAmount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable()
const correctionText = z.string().trim().min(1).max(200).nullable()
export const correctionIntentSchema = z.object({
  intent: z.enum(['UPDATE_TRANSACTION', 'DELETE_TRANSACTION']), language: z.enum(queryLanguages),
  reference: z.object({ description: correctionText, merchant: correctionText, amountPaise: correctionAmount, amountEvidence: correctionText,
    type: z.enum(['income', 'expense']).nullable(), category: z.enum(categories).nullable(), paymentMethod: z.enum(paymentMethods).nullable(),
    date: z.string().max(40).nullable(), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable(),
    timeOfDay: z.enum(['morning', 'afternoon', 'evening', 'night']).nullable(),
  }).strict(),
  changes: z.object({ amountPaise: correctionAmount, amountEvidence: correctionText, description: correctionText,
    type: z.enum(['income', 'expense']).nullable(), category: z.enum(categories).nullable(), paymentMethod: z.enum(paymentMethods).nullable(),
    date: z.string().max(40).nullable(), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).nullable(),
  }).strict(),
}).strict()
export type CorrectionIntent = z.infer<typeof correctionIntentSchema>
export const correctionPatchSchema = transactionSchema.omit({ id: true, source: true }).partial().strict().refine(value => Object.keys(value).length > 0, 'Specify a change.')
export const mutationConditionSchema = z.object({ expected: transactionSchema.strict(), requestId: z.string().uuid(), conversation:conversationConfirmationSchema.optional() }).strict()
export type MutationCondition = z.infer<typeof mutationConditionSchema>
export const correctionProposalSchema = z.object({
  intent: z.enum(['UPDATE_TRANSACTION', 'DELETE_TRANSACTION']), language: z.enum(queryLanguages),
  candidates: z.array(z.object({ before: transactionSchema, after: transactionSchema.nullable() }).strict()),
}).strict().superRefine((proposal, context) => {
  if (new Set(proposal.candidates.map(item => item.before.id)).size !== proposal.candidates.length) context.addIssue({ code:'custom', message:'Duplicate correction candidates.' })
  for (const candidate of proposal.candidates) {
    if (proposal.intent === 'DELETE_TRANSACTION' ? candidate.after !== null : !candidate.after || candidate.after.id !== candidate.before.id || candidate.after.source !== candidate.before.source) context.addIssue({ code:'custom', message:'Invalid proposed transaction change.' })
  }
})
export type CorrectionProposal = z.infer<typeof correctionProposalSchema>
export const confirmedUpdateSchema = mutationConditionSchema.extend({ patch: correctionPatchSchema, confirmation: z.literal('UPDATE_TRANSACTION') }).strict()
export const confirmedDeleteSchema = mutationConditionSchema.extend({ confirmation: z.literal('DELETE_TRANSACTION') }).strict()

const goalDaySchema = z.string().refine(value => {
  const date = new Date(`${value}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}, 'Choose a valid date.')
export const budgetConfigSchema=z.object({repeat:z.boolean(),rollover:z.boolean(),activeUntil:goalDaySchema.nullable(),archivedOn:goalDaySchema.nullable()}).strict()
export const budgetPeriodSchema=z.object({id:z.string().min(1).max(80),name:z.string().min(1).max(80),startDate:goalDaySchema,endDate:goalDaySchema,targetPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),category:z.enum(categories).nullable(),rollover:z.boolean()}).strict().refine(value=>value.startDate<=value.endDate,'Invalid budget period.')
export type BudgetPeriod=z.infer<typeof budgetPeriodSchema>
export const goalSchema = z.object({
  id: z.string().uuid(), name: z.string().trim().min(1, 'Enter a goal name.').max(80, 'Use 80 characters or fewer.'),
  type: z.enum(['savings', 'spending']), targetPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  period: z.enum(['weekly','monthly', 'yearly', 'custom']), startDate: goalDaySchema, endDate: goalDaySchema,
  category: z.enum(categories).nullable(),
  archivedOn:goalDaySchema.optional(),
  budget:budgetConfigSchema.optional(),budgetPeriods:z.array(budgetPeriodSchema).min(1).max(1200).optional(),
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
  if(goal.type==='savings'&&(goal.budget||goal.budgetPeriods||goal.period==='weekly'))context.addIssue({code:'custom',message:'Budget settings and weekly periods apply only to spending limits.'})
  if(goal.period==='weekly'&&(new Date(`${goal.startDate}T00:00Z`).getUTCDay()!==1||Date.parse(goal.endDate)-Date.parse(goal.startDate)!==6*86400000))context.addIssue({code:'custom',path:['endDate'],message:'Weekly budgets run Monday through Sunday.'})
  if(goal.budget?.activeUntil && goal.budget.activeUntil<goal.endDate)context.addIssue({code:'custom',message:'The repeating end date must include the first budget period.'})
  if(goal.budgetPeriods && (new Set(goal.budgetPeriods.map(item=>item.id)).size!==goal.budgetPeriods.length || goal.budgetPeriods.some((item,index)=>index>0&&item.startDate<=goal.budgetPeriods![index-1].endDate)))context.addIssue({code:'custom',message:'Budget periods must be distinct and nonoverlapping.'})
})
export type Goal = z.infer<typeof goalSchema>
export const contributionSchema = z.object({ id: z.string().uuid(), goalId: z.string().uuid(), amountPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), date: goalDaySchema, direction:z.literal('withdrawal').optional() }).strict()
export type Contribution = z.infer<typeof contributionSchema>
export const goalStateSchema = z.object({ goals: z.array(goalSchema), contributions: z.array(contributionSchema) }).superRefine((state, context) => {
  if (new Set(state.goals.map(item => item.id)).size !== state.goals.length || new Set(state.contributions.map(item => item.id)).size !== state.contributions.length) context.addIssue({ code: 'custom', message: 'Duplicate goal or contribution IDs.' })
  if (state.contributions.some(item => !state.goals.some(goal => goal.id === item.goalId && goal.type === 'savings'))) context.addIssue({ code: 'custom', message: 'Contributions must belong to an existing savings goal.' })
})
export type GoalState = z.infer<typeof goalStateSchema>
export const recurringDay=goalDaySchema
export const recurringRuleSchema=z.object({id:z.string().uuid(),description:z.string().trim().min(1).max(200),type:z.enum(['income','expense']),category:z.enum(categories),amountPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),paymentMethod:z.enum(paymentMethods),frequency:z.enum(['daily','weekly','monthly','yearly']),startDate:recurringDay,endDate:recurringDay.nullable(),nextDate:recurringDay.nullable(),status:z.enum(['active','paused','archived']),subscription:z.boolean(),sourceTransactionId:z.string().uuid().nullable()}).strict().superRefine((rule,ctx)=>{
 if(rule.endDate&&rule.endDate<rule.startDate)ctx.addIssue({code:'custom',message:'End date must not precede start date.'})
 if(rule.nextDate&&(rule.nextDate<rule.startDate||rule.endDate&&rule.nextDate>rule.endDate))ctx.addIssue({code:'custom',message:'Next expected date must fall within the rule dates.'})
 if(rule.subscription&&rule.type!=='expense')ctx.addIssue({code:'custom',message:'Only recurring expenses can be designated subscriptions.'})
})
export type RecurringRule=z.infer<typeof recurringRuleSchema>
export const recurringOccurrenceSchema=z.object({ruleId:z.string().uuid(),dueDate:recurringDay,status:z.enum(['pending','confirmed','skipped','cancelled']),draft:transactionSchema.strict(),transactionId:z.string().uuid().nullable()}).strict()
export type RecurringOccurrence=z.infer<typeof recurringOccurrenceSchema>
export const recurringStateSchema=z.object({rules:z.array(recurringRuleSchema),occurrences:z.array(recurringOccurrenceSchema),hasMore:z.boolean()}).strict()
export type RecurringState=z.infer<typeof recurringStateSchema>
export const recurringHistorySchema=z.object({choice:z.enum(['backfill','future']),throughDate:recurringDay,count:z.number().int().min(0).max(5000)}).strict()
export type RecurringHistory=z.infer<typeof recurringHistorySchema>
export const recurringChangeSchema=z.discriminatedUnion('operation',[
 z.object({operation:z.literal('rule'),requestId:z.string().uuid(),confirmation:z.literal('SAVE_RECURRING_RULE'),expected:recurringRuleSchema.nullable(),rule:recurringRuleSchema,history:recurringHistorySchema.optional(),conversation:conversationConfirmationSchema.optional()}).strict(),
 z.object({operation:z.enum(['edit','confirm','skip','cancel']),requestId:z.string().uuid(),confirmation:z.literal('CHANGE_RECURRING_DRAFT'),expected:recurringOccurrenceSchema,draft:transactionSchema.strict().optional()}).strict(),
])
export type RecurringChange=z.infer<typeof recurringChangeSchema>
export const recurringIntentSchema=z.object({intent:z.enum(['CREATE_RECURRING_RULE','QUERY_RECURRING_RULES']),language:z.enum(queryLanguages),description:z.string().trim().min(1).max(200).nullable(),type:z.enum(['income','expense']).nullable(),category:z.enum(categories).nullable(),paymentMethod:z.enum(paymentMethods).nullable(),amountPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),amountEvidence:z.string().min(1).max(100).nullable(),frequency:z.enum(['daily','weekly','monthly','yearly']).nullable(),startDate:recurringDay.nullable(),endDate:recurringDay.nullable(),monthDay:z.number().int().min(1).max(31).nullable(),subscription:z.boolean()}).strict()
export type RecurringIntent=z.infer<typeof recurringIntentSchema>
export const recurringResponseSchema=z.object({intent:recurringIntentSchema,proposedRule:recurringRuleSchema.nullable(),rules:z.array(recurringRuleSchema)}).strict()
export type RecurringResponse=z.infer<typeof recurringResponseSchema>
export const planningIntents=['CREATE_BUDGET','UPDATE_BUDGET','ARCHIVE_BUDGET','QUERY_BUDGET','CREATE_GOAL','UPDATE_GOAL','ARCHIVE_GOAL','QUERY_GOAL','ALLOCATE_SAVINGS','WITHDRAW_SAVINGS'] as const
export const planningIntentSchema=z.object({intent:z.enum(planningIntents),language:z.enum(queryLanguages),name:z.string().trim().min(1).max(80).nullable(),category:z.enum(categories).nullable(),period:z.enum(['weekly','monthly','yearly','custom']).nullable(),startDate:goalDaySchema.nullable(),endDate:goalDaySchema.nullable(),amountPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),amountEvidence:z.string().min(1).max(100).nullable(),metric:z.enum(['progress','remaining','on_track'])}).strict()
export type PlanningIntent=z.infer<typeof planningIntentSchema>
export const planMutationSchema=z.object({operation:z.enum(['create','update','archive','allocate','withdraw']),before:goalSchema.nullable(),after:goalSchema.nullable(),contribution:contributionSchema.nullable(),expectedContributions:z.array(contributionSchema)}).strict()
export type PlanMutation=z.infer<typeof planMutationSchema>
export const planningAnswerSchema=z.object({name:z.string(),type:z.enum(['savings','spending']),currentPaise:z.number().int(),targetPaise:z.number().int(),remainingPaise:z.number().int(),percentage:z.number(),daysRemaining:z.number().int(),requiredDailyPaise:z.number().int().nullable(),trajectoryPaise:z.number().int().nullable(),trajectoryState:z.enum(['ahead','on_track','behind','not_started','expired','archived']).nullable()}).strict()
export const planningResponseSchema=z.object({request:planningIntentSchema,candidates:z.array(z.object({before:goalSchema.nullable(),after:goalSchema.nullable()}).strict()).max(100),contribution:contributionSchema.nullable(),expectedContributions:z.array(contributionSchema),answer:planningAnswerSchema.nullable()}).strict()
export type PlanningResponse=z.infer<typeof planningResponseSchema>
export const interpretationResponseSchema = z.discriminatedUnion('status', [
  z.object({...responseFields,status:z.literal('recurring'),recurring:recurringResponseSchema}).strict(),
  z.object({...responseFields,status:z.literal('planning'),plan:planningResponseSchema}).strict(),
  z.object({ ...responseFields, status: z.literal('correction'), proposal: correctionProposalSchema }).strict(),
  z.object({ ...responseFields, status: z.literal('financial'), answer: financialAnswerSchema }).strict(),
  z.object({ ...responseFields, status: z.literal('proposals'), proposals: z.array(transactionProposalSchema).min(1).max(10) }).strict(),
  z.object({ ...responseFields, status: z.literal('clarification'), question: z.string().trim().min(1).max(300), contextText: z.string().max(6000).optional() }).strict(),
])
export type InterpretationResponse = z.infer<typeof interpretationResponseSchema>

export const voiceLanguages = ['Automatic', 'English', 'Hindi', 'Hinglish', 'Marathi', 'Gujarati', 'Bengali'] as const
export const normalizeAliasPhrase=(value:string)=>value.normalize('NFKC').toLowerCase().trim().replace(/[.!?,।]+$/u,'').replace(/\s+/gu,' ').trim()
export const aliasSchema=z.object({phrase:z.string().trim().min(1).max(80).refine(value=>normalizeAliasPhrase(value).length>0,'Enter an alias phrase, not punctuation alone.'),description:z.string().trim().min(1).max(200),merchant:z.string().trim().max(120).optional(),category:z.enum(categories).optional(),paymentMethod:z.enum(paymentMethods).optional()}).strict()
export const personalizationSchema=z.object({
 interfaceLanguage:z.enum(['en','hi','mr']).default('en'),assistantLanguage:z.enum(voiceLanguages).default('Automatic'),
 dashboardPeriod:z.enum(['today','week','month','year']).default('month'),preferredPaymentMethod:z.enum(paymentMethods).default('Unspecified'),
 weekStart:z.union([z.literal(0),z.literal(1),z.literal(6)]).default(1),textSize:z.enum(['standard','large','extra-large']).default('standard'),
 reducedMotion:z.enum(['system','reduce']).default('system'),highContrast:z.boolean().default(false),simplifiedDashboard:z.boolean().default(false),
 aliases:z.array(aliasSchema).max(30).default([]),
}).strict().superRefine((value,ctx)=>{const seen=new Set<string>();for(const alias of value.aliases){const key=normalizeAliasPhrase(alias.phrase);if(seen.has(key))ctx.addIssue({code:'custom',message:'Alias phrases must be unique.',path:['aliases']});seen.add(key)}})
export type Personalization=z.infer<typeof personalizationSchema>
export const defaultPersonalization:Personalization=personalizationSchema.parse({})
export const profileSchema = z.object({ displayName: z.string().trim().max(80), voiceLanguage: z.enum(voiceLanguages), appearance:z.enum(['light','dark','system']).optional(),personalization:personalizationSchema.optional() }).strict()
export type Profile = z.infer<typeof profileSchema>
export const defaultProfile: Profile = { displayName: '', voiceLanguage: 'Automatic' }

export const offlineOperationSchema = z.discriminatedUnion('kind', [
 z.object({ operationId: z.string().uuid(), kind: z.literal('create'), transaction: transactionSchema }).strict(),
 z.object({ operationId: z.string().uuid(), kind: z.literal('update'), id: z.string().uuid(), patch: transactionSchema.omit({id:true}).partial().strict() }).strict(),
 z.object({ operationId: z.string().uuid(), kind: z.literal('delete'), id: z.string().uuid(), expected: transactionSchema, resolveRefunds: z.boolean().optional(), expectedRefunds: z.array(transactionSchema).optional() }).strict(),
])
export type OfflineOperation = z.infer<typeof offlineOperationSchema>
