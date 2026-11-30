import { expect, test } from 'vitest'
import { normalizeInterpretation, type ModelInterpretation } from './interpretation.ts'
import { parseSimpleCommand } from './fallbackParser.ts'

const now = new Date('2026-11-29T18:40:12.123Z') // 30 November, 00:10 in India.
const item = (overrides: Partial<ModelInterpretation['transactions'][number]> = {}): ModelInterpretation['transactions'][number] => ({ type: 'expense', amountPaise: 4000, amountEvidence: '40', description: 'Chai', category: 'Food & Drink', paymentMethod: null, date: null, time: null, ...overrides })
const raw = (transaction = item()): ModelInterpretation => ({ clarification: null, transactions: [transaction] })
function proposals(output: ModelInterpretation, text = 'spent 40 on chai', source: 'manual' | 'voice' = 'manual') {
  const response = normalizeInterpretation(output, text, source, now, 'groq')
  if (response.status !== 'proposals') throw new Error(response.question)
  return response.proposals
}
function parse(text: string) { return normalizeInterpretation(parseSimpleCommand(text), text, 'manual', now, 'parser') }

test('default date is the exact current instant, missing payment is Unspecified and source is server-controlled', () => {
  expect(proposals(raw(), undefined, 'voice')).toEqual([{ type: 'expense', amountPaise: 4000, description: 'Chai', category: 'Food & Drink', paymentMethod: 'Unspecified', dateTime: now.toISOString(), source: 'voice' }])
})

test.each([
  ['today', null, '2026-11-29T18:40:12.000Z'],
  ['yesterday', null, '2026-11-28T18:40:12.000Z'],
  ['tomorrow', null, '2026-11-30T18:40:12.000Z'],
  ['2 days ago', '14:30', '2026-11-28T09:00:00.000Z'],
  ['2026-01-01', '00:00', '2025-12-31T18:30:00.000Z'],
  [null, '14:30:15', '2026-11-30T09:00:15.000Z'],
] as const)('resolves date %s and time %s using Asia/Kolkata', (date, time, expected) => {
  expect(proposals(raw(item({ date, time })))[0].dateTime).toBe(expected)
})

test('relative dates cross month, year and leap-day boundaries correctly', () => {
  for (const [instant, date, expected] of [
    ['2026-12-31T18:40Z', 'yesterday', '2026-12-30T18:40:00.000Z'],
    ['2024-02-29T18:40Z', 'yesterday', '2024-02-28T18:40:00.000Z'],
  ]) {
    const response = normalizeInterpretation(raw(item({ date })), 'spent 40 on chai', 'manual', new Date(instant), 'groq')
    expect(response.status === 'proposals' && response.proposals[0].dateTime).toBe(expected)
  }
})

test('multiple validated proposals preserve income/expense, integer paise and payment methods', () => {
  const result = proposals({ clarification: null, transactions: [item(), item({ type: 'income', amountPaise: 5000000, amountEvidence: '50000', description: 'Salary', category: 'Salary', paymentMethod: 'Bank Transfer' })] }, 'spent 40 on chai and received 50000 as salary via Bank Transfer')
  expect(result).toHaveLength(2)
  expect(result[1]).toMatchObject({ type: 'income', amountPaise: 5000000, paymentMethod: 'Bank Transfer' })
})

test.each([
  ['मैंने चाय पर ४० रुपये खर्च किए', '४०', 'चाय'],
  ['Aaj chai pe forty rupees spend kiye', 'forty', 'Chai'],
  ['चहावर ४० रुपये खर्च केले', '४०', 'चहा'],
  ['ચા માટે ૪૦ રૂપિયા ખર્ચ્યા', '૪૦', 'ચા'],
  ['চায়ের জন্য ৪০ টাকা খরচ করেছি', '৪০', 'চা'],
])('validates multilingual model output grounded in %s', (text, amountEvidence, description) => {
  expect(proposals(raw(item({ amountEvidence, description })), text)[0]).toMatchObject({ amountPaise: 4000, description })
})

test('ambiguous essentials return clarification without partial proposals', () => {
  const response = normalizeInterpretation({ clarification: 'How much did you spend on chai?', transactions: [] }, 'spent on chai', 'manual', now, 'groq')
  expect(response).toMatchObject({ status: 'clarification', question: 'How much did you spend on chai?' })
  expect(response).not.toHaveProperty('proposals')
  expect(normalizeInterpretation(raw(item({ amountEvidence: '99' })), 'spent 40 on chai', 'manual', now, 'groq').status).toBe('clarification')
  expect(normalizeInterpretation(raw(item({ amountPaise: 9999 })), 'spent 40 on chai', 'manual', now, 'groq').status).toBe('clarification')
  expect(normalizeInterpretation(raw(item({ date: '2026-02-30' })), 'spent 40 on chai', 'manual', now, 'groq').status).toBe('clarification')
})

test('rejects invalid AI schemas instead of repairing or inventing values', () => {
  for (const invalid of [{ amountPaise: 40.5 }, { amountPaise: -1 }, { category: 'Invented' }, { type: 'transfer' }, { description: '' }, { source: 'voice' }, { time: '25:00' }]) {
    expect(() => normalizeInterpretation(raw({ ...item(), ...invalid } as never), 'spent 40 on chai', 'manual', now, 'groq')).toThrow()
  }
  expect(() => normalizeInterpretation({ clarification: null, transactions: [] }, '', 'manual', now, 'groq')).toThrow()
  expect(() => normalizeInterpretation({ clarification: 'How much?', transactions: [item()] }, '', 'manual', now, 'groq')).toThrow()
  expect(() => normalizeInterpretation({ transactions: [item()] }, '', 'manual', now, 'groq')).toThrow()
})

test('limited parser supports exact decimal amounts, income, multiple commands and relative dates', () => {
  const response = parse('spent 40.25 on chai via UPI yesterday at 14:30; received 50000 as salary via Bank Transfer')
  expect(response.status).toBe('proposals')
  expect(response.mode).toBe('parser')
  expect(response.notice).toMatch(/English commands with numeric INR amounts only/)
  if (response.status !== 'proposals') return
  expect(response.proposals[0]).toMatchObject({ type: 'expense', amountPaise: 4025, paymentMethod: 'UPI', dateTime: '2026-11-29T09:00:00.000Z' })
  expect(response.proposals[1]).toMatchObject({ type: 'income', amountPaise: 5000000, category: 'Salary', paymentMethod: 'Bank Transfer', dateTime: now.toISOString() })
  expect(parse('today paid ₹40 for tea and earned 100 as gift').status).toBe('proposals')
  expect(parse('I spent ₹40 on tea and I received 100 as gift').status).toBe('proposals')
})

test.each([
  'spent on chai', 'spent forty on chai', 'spent 40', 'spent about 40 on chai', 'spent 40 or 50 on chai',
  'spent 0 on chai', 'spent 40.999 on chai', 'spent 40 on tea via magic', 'spent 40 on tea next week',
  'spent 40 on chai on Monday', 'spent 40 on chai by UPI', 'spent 40 on chai and 50 on bus',
  'चाय पर चालीस रुपये खर्च किए', 'spent 40 on tea at 25:00', 'yesterday spent 40 on chai tomorrow',
])('limited parser asks for clarification for unsupported or ambiguous command: %s', text => {
  expect(parse(text).status).toBe('clarification')
})
