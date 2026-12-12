import { categories, paymentMethods, correctionIntentSchema, correctionProposalSchema, transactionSchema, type CorrectionIntent, type CorrectionProposal, type Transaction } from '@fintrk/transactions'
import { indiaDateTime, numericEvidence, resolveDateTime } from './interpretation.ts'

export const emptyReference: CorrectionIntent['reference'] = { description:null, merchant:null, amountPaise:null, amountEvidence:null, type:null, category:null, paymentMethod:null, date:null, time:null, timeOfDay:null }
export const emptyChanges: CorrectionIntent['changes'] = { amountPaise:null, amountEvidence:null, description:null, type:null, category:null, paymentMethod:null, date:null, time:null }
const folded = (value: string): string[] => value.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
const contains = (value: string, phrase: string) => {
  const words = folded(value)
  return folded(phrase).every(word => words.includes(word))
}
export function validateCorrection(output: unknown, text: string): CorrectionIntent {
  const intent = correctionIntentSchema.parse(output)
  const { reference, changes } = intent
  if (!Object.entries(reference).some(([key,value]) => !['type','amountEvidence'].includes(key) && value !== null)) throw new RangeError('Give a description, amount, category, payment method or date to identify the transaction.')
  for (const value of [reference, changes]) {
    if (value.amountPaise === null && value.amountEvidence === null) continue
    if (value.amountPaise === null || !value.amountEvidence || !text.normalize('NFKC').toLocaleLowerCase().includes(value.amountEvidence.normalize('NFKC').toLocaleLowerCase())) throw new RangeError('Please specify the exact old and new amounts in your command.')
    const amount = numericEvidence(value.amountEvidence)
    if (amount && (!amount.success || amount.data !== value.amountPaise)) throw new RangeError('The extracted amount does not match your command. Please rephrase it.')
  }
  for (const phrase of [reference.description, reference.merchant]) {
    if (phrase && (!folded(phrase).length || !contains(text,phrase))) throw new RangeError('Please give the identifying description or merchant explicitly.')
  }
  const hasChanges = Object.entries(changes).some(([key,value]) => key !== 'amountEvidence' && value !== null)
  if (intent.intent === 'DELETE_TRANSACTION' && hasChanges) throw new RangeError('Send deletion and correction requests separately.')
  if (intent.intent === 'UPDATE_TRANSACTION' && !hasChanges) throw new RangeError('What should be changed? Give the proposed new value.')
  return intent
}

export function matchCorrections(intent: CorrectionIntent, records: readonly Transaction[], now: Date): CorrectionProposal {
  const { reference, changes } = intent
  const referenceDate = reference.date ? resolveDateTime(reference.date, '12:00', now) : null
  if (reference.date && !referenceDate) throw new RangeError('Choose a valid transaction date.')
  const date = referenceDate ? indiaDateTime(new Date(referenceDate)).date : null
  const candidates = records.filter(record => {
    const local = indiaDateTime(new Date(record.dateTime))
    if (reference.description && !contains(record.description, reference.description)) return false
    // Merchant information lives in description in the existing transaction model.
    if (reference.merchant && !contains(record.merchant || record.description, reference.merchant)) return false
    if (reference.amountPaise !== null && record.amountPaise !== reference.amountPaise) return false
    if (reference.type && record.type !== reference.type) return false
    if (reference.category && record.category !== reference.category) return false
    if (reference.paymentMethod && record.paymentMethod !== reference.paymentMethod) return false
    if (date && local.date !== date) return false
    if (reference.time && (record.timePrecision || local.time.slice(0,5) !== reference.time)) return false
    if(reference.timeOfDay && record.timePrecision){if(record.timePrecision==='day'||record.timePrecision!==reference.timeOfDay)return false;return true}
    const hour = Number(local.time.slice(0,2))
    if (reference.timeOfDay === 'morning' && !(hour >= 5 && hour < 12)) return false
    if (reference.timeOfDay === 'afternoon' && !(hour >= 12 && hour < 17)) return false
    if (reference.timeOfDay === 'evening' && !(hour >= 17 && hour < 21)) return false
    if (reference.timeOfDay === 'night' && !(hour >= 21 || hour < 5)) return false
    return true
  }).map(before => {
    if (intent.intent === 'DELETE_TRANSACTION') return { before, after:null }
    const after = { ...before }
    for (const field of ['amountPaise','description','type','category','paymentMethod'] as const) {
      const value = changes[field]
      if (value !== null) Object.assign(after, { [field]:value })
    }
    if (changes.date || changes.time) {
      const local = indiaDateTime(new Date(before.dateTime))
      const instant = resolveDateTime(changes.date ?? local.date, changes.time ?? local.time, now)
      if (!instant) throw new RangeError('Choose a valid proposed date and time.')
      after.dateTime = instant
      if(changes.time)after.timePrecision=null
    }
    return { before, after:transactionSchema.parse(after) }
  })
  return correctionProposalSchema.parse({ intent:intent.intent, language:intent.language, candidates })
}

// Free fallback: narrow, fully consumed grammar; more complex language uses Groq.
export function parseCorrectionCommand(text: string) {
  if (!/^(?:change|update|correct|delete|remove)\b|^kal ka .+ nahi .+ tha[.!]?$/i.test(text.trim())) return null
  const clarify = (question: string) => ({ clarification:question, transactions:[] })
  const make = (intent: CorrectionIntent['intent'], descriptor: string, changes = { ...emptyChanges }, extra = {}) => {
    let description = descriptor.trim()
    const reference = { ...emptyReference, ...extra }
    const relative = description.match(/\b(today|yesterday)(?:'s)?\b/i)
    const explicitDate = description.match(/\b\d{4}-\d{2}-\d{2}\b/)
    if (relative && explicitDate) return clarify('Use a single reference date.')
    if (relative) { reference.date=relative[1].toLowerCase(); description=description.replace(relative[0],'') }
    if (explicitDate) { reference.date=explicitDate[0]; description=description.replace(explicitDate[0],'') }
    const dayPart = description.match(/\b(morning|afternoon|evening|night)\b/i)
    if (dayPart) { reference.timeOfDay=dayPart[1].toLowerCase() as NonNullable<CorrectionIntent['reference']['timeOfDay']>; description=description.replace(dayPart[0],'') }
    const time = description.match(/\bat (\d{2}:\d{2})\b/)
    if (time) { reference.time=time[1]; description=description.replace(time[0],'') }
    if (/\b(expense|income)\b/i.test(description)) reference.type=/\bincome\b/i.test(description) ? 'income' : 'expense'
    description=description.replace(/^(?:my|the)\s+/i,'').replace(/\b(?:expense|income|transaction)\b/gi,'').trim()
    const merchant = description.match(/\bat (.+)$/i)
    if (merchant) { reference.merchant=merchant[1].trim(); description=description.slice(0,merchant.index).trim() }
    const category = categories.find(value => value.toLowerCase() === description.toLowerCase()) ?? (/^grocer(?:y|ies)$/i.test(description) ? 'Groceries' : null)
    if (category) reference.category=category
    else reference.description=description || null
    // Do not turn compound/unsupported commands into one mutation.
    if (/\b(?:and|except|not|last|ago|before|after|all)\b|[;?]/i.test(description)) return clarify('Please give one correction or deletion with an exact description, amount and date.')
    return { correction:validateCorrection({ intent, reference, changes, language:'English' },text) }
  }
  try {
    const hindi = text.trim().match(/^kal ka (.+?) expense (\d+(?:\.\d{1,2})?) nahi (\d+(?:\.\d{1,2})?) tha[.!]?$/i)
    if (hindi) {
      const result=make('UPDATE_TRANSACTION',`yesterday ${hindi[1]} expense`,{...emptyChanges,amountPaise:numericEvidence(hindi[3])!.data!,amountEvidence:hindi[3]}, {amountPaise:numericEvidence(hindi[2])!.data!,amountEvidence:hindi[2]})
      if ('correction' in result) result.correction.language='Hinglish'
      return result
    }
    const payment=text.trim().match(/^(?:change|update|correct) (.+?) payment method from (.+?) to (.+?)[.!]?$/i)
    if (payment) {
      const oldMethod=paymentMethods.find(value => value.toLowerCase() === payment[2].toLowerCase())
      const newMethod=paymentMethods.find(value => value.toLowerCase() === payment[3].toLowerCase())
      if (!oldMethod || !newMethod) return clarify('Use an existing payment method name for both the old and new method.')
      return make('UPDATE_TRANSACTION',payment[1],{...emptyChanges,paymentMethod:newMethod},{paymentMethod:oldMethod})
    }
    const amount=text.trim().match(/^(?:change|update|correct) (.+?) from (\d+(?:\.\d{1,2})?) to (\d+(?:\.\d{1,2})?)(?: rupees)?[.!]?$/i)
    if (amount) return make('UPDATE_TRANSACTION',amount[1],{...emptyChanges,amountPaise:numericEvidence(amount[3])!.data!,amountEvidence:amount[3]},{amountPaise:numericEvidence(amount[2])!.data!,amountEvidence:amount[2]})
    const deletion=text.trim().match(/^(?:delete|remove) (.+?)[.!]?$/i)
    if (deletion) return make('DELETE_TRANSACTION',deletion[1])
    return clarify('Give one correction such as “Change my chai expense from 40 to 35 rupees”, or “Delete yesterday\'s auto expense”. More complex commands require the configured language provider.')
  } catch (error) {
    return clarify(error instanceof RangeError ? error.message : 'Please give valid positive amounts, a description and an unambiguous date.')
  }
}
