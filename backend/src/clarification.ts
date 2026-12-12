import { parseIndianAmount } from './indianAmounts.ts'

function clarifiedAmount(answer:string){
  const parsed=parseIndianAmount(answer.trim().replace(/[.!।]+$/,''))
  if(!parsed.success)return null
  const paise=BigInt(parsed.data),fraction=paise%100n
  return {amountPaise:parsed.data,text:`${paise/100n}${fraction?'.'+String(fraction).padStart(2,'0'):''}`}
}

export function mergeSimpleClarification(command: string, answer: string): string | null {
  const payment=command.match(/^(.*?)\s+via\s+(Cash|UPI|Debit Card|Credit Card|Bank Transfer|Wallet|Other|Unspecified)$/i)
  if(payment){const merged=mergeSimpleClarification(payment[1],answer);return merged?`${merged} via ${payment[2]}`:null}
  const trimmed = answer.trim().replace(/[.!।]+$/, '')
  const amount = clarifiedAmount(trimmed)
  if (amount) {
    const missing = /(^|;\s*|\s+and\s+)((?:I\s+)?(?:(?:today|yesterday|tomorrow)\s+)?(?:spent|paid|received|earned))\s+(?=(?:on|for|from|as)\b)/ig
    if ([...command.matchAll(missing)].length === 1) return command.replace(missing, `$1$2 ${amount.text} `)
    if (/^(?:I\s+)?(?:spent|paid|received|earned)$/i.test(command)) return `${command} ${amount.text}`
    const ambiguous = command.match(/^((?:I\s+)?(?:spent|paid|received|earned))\s+(.+?)\s+(on|for|from|as)\s+(.+)$/i)
    if (ambiguous && /\b(about|around|between|or|maybe|roughly)\b/i.test(ambiguous[2])) return `${ambiguous[1]} ${amount.text} ${ambiguous[3]} ${ambiguous[4]}`
  }
  const missingDescription = command.match(/^((?:I\s+)?(?:spent|paid|received|earned))\s+((?:₹\s*)?\d+(?:\.\d{1,2})?)(?:\s+(?:on|for|from|as))?$/i)
  if (missingDescription && /^[a-z][a-z\s&'-]{0,199}$/i.test(trimmed)) return `${missingDescription[1]} ${missingDescription[2]} ${/received|earned/i.test(missingDescription[1]) ? 'as' : 'on'} ${trimmed}`
  if (/^(?:I\s+)?(?:today\s+|yesterday\s+|tomorrow\s+)?(?:spent|paid|received|earned)\s+\d/i.test(trimmed) && !/;|\band\b/i.test(command)) return trimmed
  return null
}

// Resolve one explicitly requested amount. Never choose a purchase/share/component
// from a batch, or reinterpret a reply to a payment/date clarification as an amount.
export function resolveAmountClarification(command:string,answer:string,question:string){
  const amount=clarifiedAmount(answer)
  if(!amount || !/\bamount\b|\bhow much\b/i.test(question))return null
  if(/;|\b(?:split|share|between|among)\b|\band\s+(?:i\s+)?(?:spent|paid|received|earned)\b/i.test(command))return null
  const transaction=command.trim().match(/^((?:(?:today|yesterday|day before yesterday)\s+)?(?:i\s+)?(?:(?:today|yesterday|day before yesterday)\s+)?(?:spent|paid|received|earned))\s+(?:(.*?)\s+)?(on|for|from|as)\s+(.+)$/i)
  if(!transaction)return null
  const previous=transaction[2]?.trim()
  if(previous && !parseIndianAmount(previous).success)return null
  return {command:`${transaction[1]} ${amount.text} ${transaction[3]} ${transaction[4]}`,amountPaise:amount.amountPaise}
}
