import {parseAdvancedCommand} from './advancedLoggingParser.ts'
import { amountInputSchema, paymentMethods, type Transaction } from '@fintrk/transactions'
import type { ModelInterpretation } from './interpretation.ts'

function classify(description: string): Transaction['category'] {
  for (const [category, words] of [
    ['Food & Drink', /\b(tea|chai|coffee|lunch|dinner|breakfast|snacks|food)\b/i],
    ['Groceries', /\b(groceries|vegetables|milk)\b/i], ['Transport', /\b(auto|taxi|bus|train|metro|transport)\b/i],
    ['Salary', /\bsalary\b/i], ['Bills & Utilities', /\b(rent|electricity|internet|bill)\b/i],
    ['Health', /\b(medicine|doctor|hospital)\b/i], ['Gifts', /\bgift\b/i],
  ] as const) if (words.test(description)) return category
  return 'Other'
}

function parseLegacyCommand(text: string): ModelInterpretation {
  const clarify = (clarification: string): ModelInterpretation => ({ clarification, transactions: [] })
  if (/[^\x00-\x7F₹]/.test(text)) return clarify('The limited parser handles English numeric commands only. Could you restate each transaction in English with an exact rupee amount, or configure Groq for multilingual interpretation?')
  if (/\b(about|around|maybe|approximately|between|or|roughly)\b/i.test(text)) return clarify('What exact amount and description should be used for each transaction?')
  const clauses = text.trim().replace(/[.!]$/, '').split(/\s*;\s*|\s+and\s+(?=(?:I\s+)?(?:(?:today|yesterday|tomorrow)\s+)?(?:spent|paid|received|earned)\b)/i)
  if (clauses.length > 10) return clarify('Please provide at most ten transactions in one command.')
  const transactions: ModelInterpretation['transactions'] = []
  for (let clause of clauses) {
    clause = clause.replace(/^I\s+/i, '')
    let date: string | null = null
    let time: string | null = null
    const prefix = clause.match(/^(today|yesterday|tomorrow)\s+/i)
    if (prefix) { date = prefix[1].toLowerCase(); clause = clause.slice(prefix[0].length) }
    const match = clause.match(/^(spent|paid|received|earned)\s+(?:(?:₹|rs\.?|inr)\s*)?(\d+(?:\.\d{1,2})?)(?:\s+rupees)?\s+(?:on|for|from|as)\s+(.+)$/i)
    if (/^(spent|paid|received|earned)(?:\s+(?:on|for|from|as)\s+.+)?$/i.test(clause)) return clarify('What exact rupee amount was spent or received?')
    if (/^(spent|paid|received|earned)\s+(?:₹\s*)?\d+(?:\.\d{1,2})?(?:\s+(?:on|for|from|as))?$/i.test(clause)) return clarify('What was this transaction for? Please provide its description.')
    if (!match) return clarify('Please state the type, exact numeric rupee amount and description, for example: spent 40 on tea. Repeat the complete command for each transaction.')
    const amount = amountInputSchema.safeParse(match[2])
    if (!amount.success) return clarify('What positive rupee amount, with at most two decimal places, should be used?')
    let description = match[3].trim()
    const timeSuffix = description.match(/\s+at\s+(\d{2}:\d{2}(?::\d{2})?)$/i)
    if (timeSuffix) { time = timeSuffix[1]; description = description.slice(0, -timeSuffix[0].length) }
    const dateSuffix = description.match(/\s+(?:on\s+)?(today|yesterday|tomorrow|\d{4}-\d{2}-\d{2})$/i)
    if (dateSuffix) {
      if (date && date !== dateSuffix[1].toLowerCase()) return clarify('Which one date should be used for this transaction?')
      date = dateSuffix[1].toLowerCase()
      description = description.slice(0, -dateSuffix[0].length)
    }
    let paymentMethod: Transaction['paymentMethod'] | null = null
    const payment = description.match(/\s+via\s+(.+)$/i)
    if (payment) {
      paymentMethod = paymentMethods.find(method => method.toLowerCase() === payment[1].trim().toLowerCase()) ?? null
      if (!paymentMethod) return clarify('Which payment method was used: Cash, UPI, Debit Card, Credit Card, Bank Transfer, Wallet, Other or Unspecified?')
      description = description.slice(0, -payment[0].length)
    }
    if (!description || description.length > 200 || /\d|\b(yesterday|tomorrow|today|last|next|ago|at|via|and|rupees|inr|cash|upi|card|bank|wallet|using|by|through|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(description)) return clarify('Please use a simple description and an explicit supported date/payment method. For multiple transactions, repeat spent/paid/received/earned and the amount in each clause.')
    if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) return clarify('What is the time in 24-hour HH:mm format?')
    transactions.push({ type: /^(received|earned)$/i.test(match[1]) ? 'income' : 'expense', amountPaise: amount.data, amountEvidence: match[2], description, category: classify(description), paymentMethod, date, time })
  }
  return { clarification: null, transactions }
}

export function parseSimpleCommand(text:string):ModelInterpretation { return parseAdvancedCommand(text)??parseLegacyCommand(text) }
