import { beforeEach, expect, test, vi } from 'vitest'
import { deleteTransaction, loadTransactions, saveTransaction, saveTransactions, refreshTransactions, readLocalTransactions, importLocalTransactions } from './transactionStorage'
import { transactionApi, transactionRequest } from './test/transactionApi'
import type { Transaction } from './transactionModel'

beforeEach(() => localStorage.clear())
const transaction: Transaction = { id: 'a9aa1944-718e-4664-9530-c05315ef97ce', type: 'expense', amountPaise: 12550, description: 'Test lunch', category: 'Food & Drink', paymentMethod: 'UPI', dateTime: '2026-11-29T12:00:00.000Z', source: 'manual' }

test('reads actual backend data and does not create local financial records', async () => {
  expect(loadTransactions()).toEqual([])
  await saveTransaction(transaction)
  expect(localStorage.length).toBe(0)
  expect(transactionApi.records).toEqual([transaction])
  await refreshTransactions()
  expect(loadTransactions()).toEqual([transaction])
})

test('creates, edits and deletes through the API with credentials and preserves integer paise', async () => {
  await saveTransaction(transaction)
  const updated = { ...transaction, amountPaise: 20001, description: 'Updated lunch' }
  await saveTransaction(updated)
  expect(loadTransactions()).toEqual([updated])
  expect(transactionRequest.mock.calls.some(([url, options]) => url.endsWith(transaction.id) && options?.method === 'PATCH')).toBe(true)
  expect(await deleteTransaction(transaction.id)).toEqual([])
  expect(transactionRequest.mock.calls.every(([, options]) => options?.credentials === 'same-origin')).toBe(true)
})

test('validates before sending and preserves existing records', async () => {
  await saveTransaction(transaction)
  expect(() => saveTransaction({ ...transaction, amountPaise: 1.25 })).toThrow()
  expect(() => saveTransactions([])).toThrow()
  expect(() => saveTransactions([transaction, transaction])).toThrow()
  expect(loadTransactions()).toEqual([transaction])
})

test('write failures preserve the last confirmed snapshot; reads report unavailable backend without fake zero balances', async () => {
  await saveTransaction(transaction)
  transactionApi.failWrites = true
  await expect(deleteTransaction(transaction.id)).rejects.toThrow()
  expect(loadTransactions()).toEqual([transaction])
  transactionApi.failReads = true
  await expect(refreshTransactions()).rejects.toThrow()
  expect(() => loadTransactions()).toThrow('backend')
  transactionApi.failReads = false
  await refreshTransactions()
  expect(loadTransactions()).toEqual([transaction])
})

test('stable batch IDs make retries idempotent and concurrent saves are serialized', async () => {
  const second = { ...transaction, id: crypto.randomUUID(), description: 'Voice income', source: 'voice' as const, type: 'income' as const }
  await Promise.all([saveTransactions([transaction, second]), saveTransactions([transaction, second])])
  expect(loadTransactions()).toEqual([transaction, second])
  const calls = transactionRequest.mock.calls.filter(([, options]) => options?.method === 'POST')
  expect(calls).toHaveLength(2)
  expect(calls[0][1]?.headers).toMatchObject({ 'Idempotency-Key': transaction.id })
})

test('a lost save response retries the same ID without duplicating a committed transaction', async () => {
  const actualRequest = transactionRequest.getMockImplementation()!
  transactionRequest.mockImplementationOnce(async (url, options) => {
    await actualRequest(url, options)
    throw new TypeError('Response lost after commit')
  })
  await expect(saveTransaction(transaction)).rejects.toThrow('Response lost')
  expect(loadTransactions()).toEqual([])
  expect(transactionApi.records).toEqual([transaction])
  await saveTransaction(transaction)
  expect(loadTransactions()).toEqual([transaction])
  expect(transactionApi.records).toHaveLength(1)
})

test('legacy local records require explicit import and retain IDs with no repeated duplication', async () => {
  localStorage.setItem('fintrk.transactions', JSON.stringify([transaction]))
  await refreshTransactions()
  expect(loadTransactions()).toEqual([])
  expect(readLocalTransactions()).toEqual([transaction])
  await importLocalTransactions()
  expect(loadTransactions()).toEqual([transaction])
  expect(localStorage.getItem('fintrk.transactions')).toBeNull()
  expect(JSON.parse(String(transactionRequest.mock.calls.find(([url]) => url.endsWith('/batch'))![1]!.body))).toMatchObject({ importLocal: true })
})

test('failed import retains original local records and safely retries a lost response after a committed import', async () => {
  localStorage.setItem('fintrk.transactions', JSON.stringify([transaction]))
  transactionApi.failWrites = true
  await expect(importLocalTransactions()).rejects.toThrow()
  expect(readLocalTransactions()).toEqual([transaction])
  transactionApi.failWrites = false
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
  await expect(importLocalTransactions()).rejects.toThrow()
  expect(transactionApi.records).toHaveLength(1)
  remove.mockRestore()
  await importLocalTransactions()
  expect(transactionApi.records).toHaveLength(1)
  expect(localStorage.getItem('fintrk.transactions')).toBeNull()
})

test.each(['{broken', '{}', '[{"amountPaise":100}]'])('corrupt legacy storage is preserved and cannot be imported: %s', async value => {
  localStorage.setItem('fintrk.transactions', value)
  expect(() => readLocalTransactions()).toThrow()
  await expect(importLocalTransactions()).rejects.toThrow()
  expect(localStorage.getItem('fintrk.transactions')).toBe(value)
  expect(loadTransactions()).toEqual([])
})

test('malformed API data is rejected rather than presented as transactions', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  await expect(refreshTransactions()).rejects.toThrow()
  expect(() => loadTransactions()).toThrow()
})
