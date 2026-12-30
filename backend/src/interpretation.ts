import {ambiguousPayment,correctedAmount,hasPersonalShare,incompleteActivity,paymentExpression} from './loggingLanguage.ts'
import { parseIndianAmount } from './indianAmounts.ts'
import { z } from 'zod'
import { recurringIntentSchema, planningIntentSchema, contextualChangeSchema, correctionIntentSchema, financialQuerySchema, amountInputSchema, categories, paymentMethods, transactionProposalSchema, type InterpretationResponse, type TransactionProposal } from '@fintrk/transactions'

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
const advancedTransactionSchema=modelInterpretationSchema.shape.transactions.element.extend({
  statementEvidence:z.string().trim().min(1).max(1500),
  paymentEvidence:z.string().trim().min(1).max(200).nullable(),
  timeOfDay:z.enum(['morning','afternoon','evening','night']).nullable(),
  paymentSplit:z.object({totalPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),totalEvidence:z.string().trim().min(1).max(100),components:z.array(z.object({amountPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),amountEvidence:z.string().trim().min(1).max(100),paymentMethod:z.enum(paymentMethods),paymentEvidence:z.string().trim().min(1).max(100)}).strict()).min(2).max(10)}).strict().nullable(),
  personalShare:z.object({amountPaise:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),amountEvidence:z.string().trim().min(1).max(100)}).strict().nullable(),
}).strict()
export const advancedInterpretationSchema=modelInterpretationSchema.extend({transactions:z.array(advancedTransactionSchema).max(10)}).strict()
export type AdvancedInterpretation=z.infer<typeof advancedInterpretationSchema>
export const loggingOutputSchema=z.union([advancedInterpretationSchema,modelInterpretationSchema])
const queryAssistantSchema = modelInterpretationSchema.extend({ query: financialQuerySchema.nullable() }).strict()
const correctionAssistantSchema = queryAssistantSchema.extend({ correction: correctionIntentSchema.nullable() }).strict()
const contextAssistantSchema=correctionAssistantSchema.extend({followUp:contextualChangeSchema.nullable()}).strict()
const previousAssistantSchema=advancedInterpretationSchema.extend({planning:planningIntentSchema.nullable(),query:financialQuerySchema.nullable(),correction:correctionIntentSchema.nullable(),followUp:contextualChangeSchema.nullable()}).strict()
export const modelAssistantSchema=previousAssistantSchema.extend({recurring:recurringIntentSchema.nullable()}).strict()
export const assistantOutputSchema = z.union([modelAssistantSchema,previousAssistantSchema, advancedInterpretationSchema.extend({query:financialQuerySchema.nullable(),correction:correctionIntentSchema.nullable(),followUp:contextualChangeSchema.nullable()}).strict(), contextAssistantSchema, correctionAssistantSchema, queryAssistantSchema, modelInterpretationSchema])
export function normalizeGroqLogging(output: unknown, text: string, now: Date): InterpretationResponse | null {
  const logging = loggingOutputSchema.safeParse(output)
  if (logging.success) return normalizeInterpretation(logging.data, text, 'voice', now, 'groq')
  const parsed = assistantOutputSchema.parse(output)
  for (const key of ['query', 'correction', 'followUp', 'planning', 'recurring'] as const) {
    if ((parsed as Record<string, unknown>)[key]) return null
  }
  const { transactions, clarification } = parsed
  return normalizeInterpretation({ transactions, clarification }, text, 'voice', now, 'groq')
}
export type ModelInterpretation = z.infer<typeof modelInterpretationSchema>
export type InterpretText = (text: string, now: Date, signal: AbortSignal, context?: object) => Promise<unknown>
export const parserNotice = 'Limited deterministic parser: Supported exact Indian numeric/word amounts and explicit English/regional transaction patterns. Unknown wording needs clarification or the configured language provider. Review every proposal; nothing is saved automatically.'

export function indiaDateTime(now: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const value = (type: string) => parts.find(part => part.type === type)!.value
  return { date: `${value('year')}-${value('month')}-${value('day')}`, time: `${value('hour')}:${value('minute')}:${value('second')}` }
}

export function resolveDateTime(date: string | null, time: string | null, now: Date) {
  if (date === null && time === null) return now.toISOString()
  const current = indiaDateTime(now)
  let day = date ?? current.date
  const weekday=day.match(/^last (monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i)
  if(weekday){const target=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'].indexOf(weekday[1].toLowerCase());const currentDay=new Date(`${current.date}T00:00:00Z`).getUTCDay();day=new Date(Date.parse(`${current.date}T00:00:00Z`)-((currentDay-target+7)%7||7)*86_400_000).toISOString().slice(0,10)}
  const offset = day === 'day before yesterday' ? -2 : day === 'today' ? 0 : day === 'yesterday' ? -1 : day === 'tomorrow' ? 1 : /^\d{1,3} days ago$/.test(day) ? -Number(day.split(' ')[0]) : null
  if (offset !== null) day = new Date(Date.parse(`${current.date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
  const calendarDate = new Date(`${day}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== day) return null
  return new Date(`${day}T${time ?? current.time}+05:30`).toISOString()
}

export function numericEvidence(value:string){
  const parsed=parseIndianAmount(value)
  if(!parsed.success && /^\d+(?:\.\d+)?$/.test(value.trim()))return amountInputSchema.safeParse(value.trim())
  return parsed.success?amountInputSchema.safeParse(`${BigInt(parsed.data)/100n}.${String(BigInt(parsed.data)%100n).padStart(2,'0')}`):null
}

export function normalizeInterpretation(output: unknown, text: string, source: TransactionProposal['source'], now: Date, mode: 'groq' | 'parser'): InterpretationResponse {
  const raw = loggingOutputSchema.parse(output)
  const notice = (mode === 'parser' ? parserNotice : 'AI-generated proposals. Review the amounts, categories and dates. Nothing has been saved.')+' Split payments are separate component entries, never an additional total. Only an explicit personal share is recorded. A day or part-of-day label indicates that the clock time is not known; internal times are sorting anchors.'
  const clarify = (question: string): InterpretationResponse => ({ status: 'clarification', question, mode, notice })
  if (raw.clarification) {
    if (raw.transactions.length > 0) throw new Error('Conflicting interpretation response')
    return clarify(raw.clarification)
  }
  if (raw.transactions.length === 0) throw new Error('Empty interpretation response')
  if(raw.transactions.some(item=>item.type==='income' && /\brefund\b|रिफंड|परतावा|રિફંડ|রিফান্ড/i.test('statementEvidence' in item && typeof item.statementEvidence==='string'?item.statementEvidence:text)))return clarify('Received refunds must be linked to their original expense. Open that expense on Transactions and choose Refund so the amount reduces expenditure instead of being recorded as income.')
  const activity=incompleteActivity(text)
  if(activity)return clarify(activity)
  const proposals: TransactionProposal[] = []
  const spans:{start:number;end:number}[]=[]
  const grounded=(evidence:string,amount:number,statement:string)=>{
    const parsed=parseIndianAmount(evidence)
    return statement.normalize('NFC').toLocaleLowerCase().includes(evidence.normalize('NFC').toLocaleLowerCase())&&parsed.success&&parsed.data===amount
  }
  for (const transaction of raw.transactions) {
    const advanced='statementEvidence' in transaction
    const statement=advanced?transaction.statementEvidence:text
    if(advanced){
      let start=text.normalize('NFC').toLocaleLowerCase().indexOf(statement.normalize('NFC').toLocaleLowerCase())
      while(start>=0 && spans.some(span=>start<span.end && start+statement.length>span.start))start=text.normalize('NFC').toLocaleLowerCase().indexOf(statement.normalize('NFC').toLocaleLowerCase(),start+1)
      if(start<0)return clarify('Please separate each purchase from its payment components; overlapping or invented statements cannot be logged.')
      spans.push({start,end:start+statement.length})
    }
    if(!grounded(transaction.amountEvidence,transaction.amountPaise,statement))return clarify(`Please confirm the exact rupee amount for “${transaction.description}”. The amount expression could not be validated.`)
    if(advanced){
      const received=/\b(?:received|earned)\b|मिला|मिली|मिळाला|मिळाले|મળ્યો|পেয়েছি/i.test(statement)
      const paid=/\b(?:paid|spent)\b|खर्च|दिए|दिले|આપ્યા|ખર્ચ્યા|দিয়েছি|খরচ/i.test(statement)
      if((received&&!paid&&transaction.type!=='income') || (paid&&!received&&transaction.type!=='expense'))return clarify('Was this money received as income or paid out as an expense?')
      if(/\b(?:refund|reimbursement)\b/i.test(statement)&&!received&&!paid)return clarify('Was the refund or reimbursement received or paid out?')
    }
    const correction=correctedAmount(statement)
    if(correction && correction.amountPaise!==transaction.amountPaise)return clarify('Which final corrected amount should be recorded?')
    const dayPart=advanced?transaction.timeOfDay:null
    if(dayPart && transaction.time!==null)return clarify('Give either the stated part of day or an explicit clock time, rather than an inferred exact time.')
    const anchors={morning:'09:00',afternoon:'14:00',evening:'18:00',night:'22:00'}
    const dateTime=resolveDateTime(transaction.date,transaction.time??(dayPart?anchors[dayPart]:null),now)
    if(!dateTime)return clarify(`Which exact date should be used for “${transaction.description}”?`)
    if(indiaDateTime(new Date(dateTime)).date>indiaDateTime(now).date)return clarify('This date is in the future. Please confirm a completed transaction and its actual date.')
    const precision=advanced && !transaction.time ? dayPart??(transaction.date?'day':null):null
    const base={type:transaction.type,description:transaction.description,category:transaction.category,dateTime,source,...(precision?{timePrecision:precision}:{})}
    if(advanced && transaction.paymentSplit){
      const split=transaction.paymentSplit
      if(transaction.personalShare)return clarify('Please specify payment components for your personal share separately from the full bill.')
      if(split.totalPaise!==transaction.amountPaise || !grounded(split.totalEvidence,split.totalPaise,statement))return clarify('Confirm the total purchase amount before splitting its payment methods.')
      const sum=split.components.reduce((total,component)=>total+BigInt(component.amountPaise),0n)
      if(sum!==BigInt(split.totalPaise))return clarify('The payment components do not equal the total. Please correct the total or the components.')
      const splitGroupId=crypto.randomUUID()
      for(const component of split.components){
        if(!grounded(component.amountEvidence,component.amountPaise,statement) || !statement.toLocaleLowerCase().includes(component.paymentEvidence.toLocaleLowerCase()) || paymentExpression(component.paymentEvidence)!==component.paymentMethod)return clarify('Confirm each exact split amount and its actual payment method.')
        proposals.push(transactionProposalSchema.parse({...base,splitGroupId,amountPaise:component.amountPaise,paymentMethod:component.paymentMethod}))
      }
    }else{
      if(/[,;:]\s*\d+\s+(?:by|via)\s+UPI.*\band\b.*\d+\s+cash/i.test(statement))return clarify('Specify one total and its payment components so they are not double-counted.')
      if(advanced && hasPersonalShare(statement) && !transaction.personalShare)return clarify('What explicit personal share should be recorded?')
      if(/\bsplit between\b|\bsplit (?:among|with)\b/i.test(statement) && !(advanced&&transaction.personalShare))return clarify('Did you pay the full bill, or what exact personal share should be recorded?')
      let amountPaise=transaction.amountPaise
      if(advanced && transaction.personalShare){
        const share=transaction.personalShare
        if(!hasPersonalShare(statement) || !grounded(share.amountEvidence,share.amountPaise,statement) || share.amountPaise>transaction.amountPaise)return clarify('Please confirm your explicit personal share and the full bill amount.')
        amountPaise=share.amountPaise
      }
      let method=transaction.paymentMethod
      if(advanced){
        if(transaction.paymentEvidence && !statement.toLocaleLowerCase().includes(transaction.paymentEvidence.toLocaleLowerCase()))return clarify('Which actual payment method did you use?')
        const explicit=transaction.paymentEvidence?paymentExpression(transaction.paymentEvidence):null
        if(ambiguousPayment(statement) || (method && method!=='Unspecified' && (!transaction.paymentEvidence || explicit!==method)))return clarify('Please specify the actual payment method: UPI, Wallet, Cash, Debit Card or Credit Card. An app or card name alone may be ambiguous.')
        method=method??explicit
      }
      proposals.push(transactionProposalSchema.parse({...base,amountPaise,paymentMethod:method??'Unspecified'}))
    }
    if(proposals.length>10)return clarify('Please provide at most ten resulting transactions, including split-payment components.')
  }
  return { status: 'proposals', proposals, mode, notice }
}
