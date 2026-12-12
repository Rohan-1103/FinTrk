import { categories, paymentMethods, financialQuerySchema, type FinancialQuery } from '@fintrk/transactions'

// A deliberately limited free fallback. Unrecognized qualifiers need clarification.
export function parseFinancialQuery(text: string): { query: FinancialQuery } | { clarification: string; transactions: [] } | null {
  const lower = text.replace(/["“][^"”]+["”]/g, '').toLowerCase().trim()
  if (/^(?:i\s+)?(?:spent|paid|received|earned)\b/.test(lower)) return null
  if(/^daily (?:expenses|summary)\s*:/i.test(lower) || (!/^(?:what|how|show|compare|total|average|net|savings|transaction|category|payment|highest|remaining)\b/i.test(lower)&&/\b(?:spent|paid|spend kiye|earned|received)\b|खर्च|खर्च्या|ખર્ચ્યા|खরচ/i.test(lower)))return null
  const metrics: [RegExp, FinancialQuery['metric']][] = [
    [/remaining.*budget|budget.*remaining|budget.*left/, 'remaining_budget'], [/goal.*progress|progress.*goal/, 'goal_progress'],
    [/savings? rate/, 'savings_rate'], [/net savings|how much.*sav(?:ed|ings)|total savings/, 'net_savings'],
    [/transaction.*count|how many transactions|number of transactions/, 'transaction_count'],
    [/highest|largest|biggest/, 'highest_expense'], [/average.*(?:daily|day)|daily average/, 'average_daily_expenditure'],
    [/category|categories/, 'category_expenditure'], [/payment method|payment-wise|method-wise/, 'payment_expenditure'],
    [/income|earned|received/, 'income'], [/expenditure|expenses?|spen(?:t|ding|d)/, 'expenditure'],
  ]
  const metric = metrics.find(([pattern]) => pattern.test(lower))?.[1]
  if (!metric) return null
  const clarify = (clarification: string) => ({ clarification, transactions: [] as [] })
  if (/\b(?:forecast|predict|invest|sql|delete|update|log|add|save|median|merchant|cashback|refund|excluding|except)\b/.test(lower)) return clarify('Please ask one supported financial question with an exact period, category or payment method.')
  const metricMatches = metrics.filter(([pattern]) => pattern.test(lower)).map(([, metric]) => metric)
  if (metricMatches.includes('income') && /(?:expenses?|expenditure|net savings|savings rate)/.test(lower) && !/savings rate|net savings/.test(lower)) return clarify('Please ask for one metric at a time.')
  const matchedCategories = categories.filter(value => lower.includes(value.toLowerCase()))
  const aliases: [RegExp, typeof categories[number]][] = [[/\bfood\b|\bchai\b|\bdining\b/, 'Food & Drink'], [/\btravel\b/, 'Transport'], [/\bbills\b/, 'Bills & Utilities']]
  for (const [pattern, category] of aliases) if (pattern.test(lower) && !matchedCategories.includes(category)) matchedCategories.push(category)
  const methods = paymentMethods.filter(value => lower.includes(value.toLowerCase()))
  if (matchedCategories.length > 1 || methods.length > 1) return clarify('Which single category or payment method should I use?')
  const category = matchedCategories[0] ?? null
  const paymentMethod = methods[0] ?? null
  if (/\b(?:on|for|category)\s+[a-z]/.test(lower) && !category && !/for (?:today|yesterday|this|last|the|my)|category.?wise|by category/.test(lower) && !/goal/.test(lower)) return clarify('Which category do you mean? Use an existing category name.')
  if (/\b(?:via|using|with)\s+/.test(lower) && !paymentMethod) return clarify('Which payment method do you mean? Use an existing payment method.')
  // Reject unconsumed qualifiers instead of answering a different, broader question.
  let remainder = lower.replace(/["“][^"”]+["”]/g, '').replace(/\d{4}-\d{2}-\d{2}/g, '')
  for (const value of [...categories, ...paymentMethods].sort((a,b) => b.length-a.length)) remainder = remainder.replaceAll(value.toLowerCase(), '')
  remainder = remainder.replace(/food|chai|dining|travel|bills/g, '')
  const allowed = new Set('what whats is are was were my our the a an how much many did do does i we have has been occurred happened made total income earned received spend spent spending expenditure expense expenses net savings saving saved rate transaction transactions count number category categories wise by payment method methods highest largest biggest average daily day per remaining budget left goal progress for on in via using with from to between and this last today yesterday week month year compare compared comparison versus vs me show tell please of during all'.split(' '))
  if (remainder.replace(/[-?.,!:'’]/g, ' ').split(/\s+/).some(word => word && !allowed.has(word))) return clarify('Please use a supported metric, an existing category/payment method and a supported period. Put an exact goal name in quotes.')
  const periods = [...lower.matchAll(/today|yesterday|this week|last week|this month|last month|this year|last year/g)].map(match => match[0].replace(' ', '_') as FinancialQuery['time']['period'])
  const dates = lower.match(/\d{4}-\d{2}-\d{2}/g) ?? []
  if (dates.length && dates.length !== 2) return clarify('Give a custom range as YYYY-MM-DD to YYYY-MM-DD.')
  if (/\b(?:january|february|march|april|may|june|july|august|september|october|november|december|ago|fortnight|quarter|since|until)\b/.test(lower)) return clarify('Use today, yesterday, this/last week, month or year, or two YYYY-MM-DD dates.')
  const compare = /compar|versus|\bvs\b/.test(lower)
  if (periods.length > (compare ? 2 : 1) || (dates.length && periods.length)) return clarify('Please specify one period, or two periods for a comparison.')
  return { query: financialQuerySchema.parse({ metric, category, paymentMethod,
    time: dates.length ? { period: 'custom', start: dates[0], end: dates[1] } : { period: periods[0] ?? 'this_month', start: null, end: null },
    compare, comparison: periods[1] ? { period: periods[1], start: null, end: null } : null, goalName: /goal|budget/.test(metric) ? text.match(/["“]([^"”]+)["”]/)?.[1] ?? null : null, language: 'English' }) }
}
