import { amountInputSchema } from '@fintrk/transactions'

export function mergeSimpleClarification(command: string, answer: string): string | null {
  const trimmed = answer.trim().replace(/[.!]$/, '')
  const amount = trimmed.match(/^(?:₹\s*|rs\.?\s*|inr\s*)?(\d+(?:\.\d{1,2})?)(?:\s+rupees)?$/i)
  if (amount && amountInputSchema.safeParse(amount[1]).success) {
    const missing = /(^|;\s*|\s+and\s+)((?:I\s+)?(?:(?:today|yesterday|tomorrow)\s+)?(?:spent|paid|received|earned))\s+(?=(?:on|for|from|as)\b)/ig
    if ([...command.matchAll(missing)].length === 1) return command.replace(missing, `$1$2 ${amount[1]} `)
    if (/^(?:I\s+)?(?:spent|paid|received|earned)$/i.test(command)) return `${command} ${amount[1]}`
    const ambiguous = command.match(/^((?:I\s+)?(?:spent|paid|received|earned))\s+(.+?)\s+(on|for|from|as)\s+(.+)$/i)
    if (ambiguous && /\b(about|around|between|or|maybe|roughly)\b/i.test(ambiguous[2])) return `${ambiguous[1]} ${amount[1]} ${ambiguous[3]} ${ambiguous[4]}`
  }
  const missingDescription = command.match(/^((?:I\s+)?(?:spent|paid|received|earned))\s+((?:₹\s*)?\d+(?:\.\d{1,2})?)(?:\s+(?:on|for|from|as))?$/i)
  if (missingDescription && /^[a-z][a-z\s&'-]{0,199}$/i.test(trimmed)) return `${missingDescription[1]} ${missingDescription[2]} ${/received|earned/i.test(missingDescription[1]) ? 'as' : 'on'} ${trimmed}`
  if (/^(?:I\s+)?(?:today\s+|yesterday\s+|tomorrow\s+)?(?:spent|paid|received|earned)\s+\d/i.test(trimmed) && !/;|\band\b/i.test(command)) return trimmed
  return null
}
