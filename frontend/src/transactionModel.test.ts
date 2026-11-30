import { expect, test } from 'vitest'
import { amountForInput, amountInputSchema, formatINR, transactionInputSchema, transactionSchema } from './transactionModel'

test.each([
  ['1', 100], ['0.01', 1], ['123.45', 12345], [' 80.5 ', 8050], ['0002.10', 210], ['90071992547409.91', Number.MAX_SAFE_INTEGER],
])('converts INR input %s to exact integer paise', (input, expected) => {
  expect(amountInputSchema.parse(input)).toBe(expected)
})

test.each(['', ' ', '0', '0.00', '-1', '1.001', 'abc', 'NaN', 'Infinity', '1e3', '1,000', '90071992547409.92'])('rejects invalid amount %s', value => {
  expect(amountInputSchema.safeParse(value).success).toBe(false)
})

test('formats INR and edit input values without losing paise', () => {
  expect(formatINR(12345678)).toBe('₹1,23,456.78')
  expect(amountForInput(10001)).toBe('100.01')
  expect(formatINR(Number.MAX_SAFE_INTEGER)).toBe('₹9,00,71,99,25,47,409.91')
  expect(formatINR(-101)).toBe('−₹1.01')
  expect(formatINR(-1)).toBe('−₹0.01')
})

test('validates required fields and date/time before creating a transaction', () => {
  const input = { type: 'expense', amount: '10.25', description: ' Lunch ', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: '2026-11-29T12:30' }
  const result = transactionInputSchema.parse(input)
  expect(result.amountPaise).toBe(1025)
  expect(result.description).toBe('Lunch')
  expect(new Date(result.dateTime)).toEqual(new Date(input.dateTime))
  for (const invalid of [{ description: ' ' }, { category: '' }, { paymentMethod: 'Bitcoin' }, { dateTime: '' }, { dateTime: '2026-02-30T12:30' }]) {
    expect(transactionInputSchema.safeParse({ ...input, ...invalid }).success).toBe(false)
  }
  const transaction = { ...result, id: crypto.randomUUID(), source: 'manual' }
  expect(transactionSchema.safeParse(transaction).success).toBe(true)
  expect(transactionSchema.safeParse({ ...transaction, source: 'voice' }).success).toBe(true)
  for (const invalid of [{ id: 'bad-id' }, { amountPaise: 0.5 }, { amountPaise: -1 }, { source: 'unknown' }]) {
    expect(transactionSchema.safeParse({ ...transaction, ...invalid }).success).toBe(false)
  }
})
