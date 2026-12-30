import { isDeepStrictEqual } from 'node:util'
import { transactionSchema, type Transaction } from '@fintrk/transactions'
import { recoverable, validateRefunds } from '@fintrk/transactions/transactionManagement'
import { z } from 'zod'

const draft = transactionSchema.omit({ source: true, refundOf: true, splitGroupId: true, deletedAt: true }).strict()
const expected = transactionSchema.strict()
const requestId = z.string().uuid()

export const transactionActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('split'), requestId, total: transactionSchema.shape.amountPaise, components: z.array(draft).min(2).max(10) }).strict(),
  z.object({ kind: z.literal('refund'), requestId, expected, record: draft }).strict(),
  z.object({ kind: z.literal('edit'), requestId, expected, record: draft }).strict(),
  z.object({ kind: z.literal('delete'), requestId, expected, refunds: z.array(expected) }).strict(),
  z.object({ kind: z.literal('restore'), requestId, expected }).strict(),
])
export type TransactionAction = z.infer<typeof transactionActionSchema>
export const transactionActionState = z.object({ active: z.array(transactionSchema), deleted: z.array(transactionSchema) })
export type TransactionActionState = z.infer<typeof transactionActionState>

export function actionState(records: Transaction[], now: number): TransactionActionState {
  return { active: records.filter(record => !record.deletedAt), deleted: records.filter(record => recoverable(record, now)) }
}

function clean(record: Transaction) {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value != null))
}

export function planTransactionAction(records: Transaction[], input: TransactionAction, now: number, zone: string) {
  const byId = new Map(records.map(record => [record.id, record]))
  const active = records.filter(record => !record.deletedAt)
  let inserts: Transaction[] = []
  let updates: Transaction[] = []
  if (input.kind === 'split') {
    const first = input.components[0]
    if (input.components.some(record => record.type !== 'expense' || record.dateTime !== first.dateTime ||
      record.category !== first.category || record.description !== first.description ||
      record.timePrecision !== first.timePrecision) ||
      input.components.reduce((total, record) => total + BigInt(record.amountPaise), 0n) !== BigInt(input.total)) {
      throw new RangeError('Split expenses must match the reviewed purchase and add up to its total.')
    }
    if (records.some(record => record.splitGroupId === input.requestId)) throw new RangeError('This split group already exists.')
    inserts = input.components.map(record => ({ ...record, source: 'manual', splitGroupId: input.requestId }))
  } else {
    const target = byId.get(input.expected.id)
    if (!target || !isDeepStrictEqual(clean(target), clean(input.expected))) {
      throw new RangeError('The transaction changed. Review its latest details.')
    }
    if (input.kind === 'restore') {
      if (!recoverable(target, now)) throw new RangeError('The 30-day recovery period has expired or the transaction is already active.')
      const { deletedAt: _deleted, ...restored } = target
      updates = [restored]
    } else {
      if (target.deletedAt) throw new RangeError('The transaction is no longer active.')
      if (input.kind === 'delete') {
        const refunds = active.filter(record => record.refundOf === target.id)
        const reviewed = new Map(input.refunds.map(record => [record.id, record]))
        if (refunds.length !== input.refunds.length || refunds.some(record => {
          const check = reviewed.get(record.id)
          return !check || !isDeepStrictEqual(clean(record), clean(check))
        })) throw new RangeError('The linked refunds changed. Review the expense and its refunds again.')
        const deletedAt = new Date(now).toISOString()
        updates = [...refunds, target].map(record => ({ ...record, deletedAt }))
      } else if (input.kind === 'refund') {
        if (target.type !== 'expense' || target.refundOf || input.record.type !== 'expense' || input.record.category !== target.category) {
          throw new RangeError('Refunds must match an original expense and its category.')
        }
        inserts = [{ ...input.record, source: 'manual', refundOf: target.id }]
      } else {
        if (input.record.id !== target.id || (target.splitGroupId && input.record.type !== target.type)) {
          throw new RangeError('The edit must preserve the selected transaction and split component type.')
        }
        updates = [{ ...target, ...input.record, timePrecision: input.record.timePrecision }]
      }
    }
  }
  const newIds = new Set(inserts.map(record => record.id))
  if (newIds.size !== inserts.length || inserts.some(record => byId.has(record.id))) {
    throw new RangeError('One of the new transaction IDs already exists.')
  }
  for (const record of updates) byId.set(record.id, record)
  validateRefunds([...byId.values(), ...inserts], zone)
  return { inserts, updates }
}
