import { beforeEach, expect, test } from 'vitest'
import { addContribution, deleteGoal, loadGoals, saveGoal, refreshGoals, importLegacyGoals, readLegacyGoals } from './goalStorage'
import { loadTransactions } from './transactionStorage'
import { guestDataApi } from './test/transactionApi'
import type { Goal } from './goalModel'

const goal: Goal = { id: crypto.randomUUID(),name: 'Emergency fund',type: 'savings',targetPaise: 100000,period: 'monthly',startDate: '2026-11-01',endDate: '2026-11-30',category: null }
beforeEach(() => localStorage.clear())

test('empty backend creates no goals or local records automatically', () => {
  expect(loadGoals()).toEqual({ goals: [],contributions: [] })
  expect(localStorage.length).toBe(0)
})
test('creates, edits, refreshes and deletes backend goals and contributions independently of transactions', async () => {
  await saveGoal(goal)
  await saveGoal({ ...goal,name: 'Updated',targetPaise: 200000 })
  await addContribution({ id: crypto.randomUUID(),goalId: goal.id,amountPaise: 25001,date: '2026-11-20' })
  await refreshGoals()
  expect(loadGoals().goals).toEqual([{ ...goal,name: 'Updated',targetPaise: 200000 }])
  expect(loadGoals().contributions[0].amountPaise).toBe(25001)
  expect(loadTransactions()).toEqual([])
  expect(localStorage.length).toBe(0)
  const second = { ...goal,id: crypto.randomUUID(),name: 'Second' }
  await saveGoal(second); await deleteGoal(goal.id)
  expect(loadGoals()).toEqual({ goals: [second],contributions: [] })
})
test('invalid values are rejected before API calls and API validation failures preserve data', async () => {
  await saveGoal({ ...goal,type: 'spending' })
  const contribution = { id: crypto.randomUUID(),goalId: goal.id,amountPaise: 100,date: '2026-11-20' }
  await expect(addContribution(contribution)).rejects.toThrow('savings goal')
  await saveGoal(goal)
  await expect(addContribution({ ...contribution,date: '2026-10-31' })).rejects.toThrow('within the goal period')
  expect(() => addContribution({ ...contribution,amountPaise: -1 })).toThrow()
  expect(() => saveGoal({ ...goal,targetPaise: 0 })).toThrow()
  expect(loadGoals().contributions).toEqual([])
})
test('contribution retries are idempotent and savings with contributions cannot become spending limits', async () => {
  await saveGoal(goal)
  const contribution = { id: crypto.randomUUID(),goalId: goal.id,amountPaise: 100,date: '2026-11-20' }
  await addContribution(contribution); await addContribution(contribution)
  expect(loadGoals().contributions).toHaveLength(1)
  await expect(saveGoal({ ...goal,type: 'spending' })).rejects.toThrow('must remain a savings goal')
})
test('failed writes preserve confirmed data and failed reads do not display invented empty goals', async () => {
  await saveGoal(goal)
  guestDataApi.failGoalWrites = true
  await expect(deleteGoal(goal.id)).rejects.toThrow()
  expect(loadGoals().goals).toEqual([goal])
  guestDataApi.failGoalReads = true
  await expect(refreshGoals()).rejects.toThrow()
  expect(() => loadGoals()).toThrow('backend')
  guestDataApi.failGoalReads = false; await refreshGoals()
  expect(loadGoals().goals).toEqual([goal])
})
test('legacy goals are transferred only explicitly, preserving IDs and contribution retry safety', async () => {
  const contribution = { id: crypto.randomUUID(),goalId: goal.id,amountPaise: 100,date: '2026-11-20' }
  const old = { goals: [goal],contributions: [contribution] }
  localStorage.setItem('fintrk.goals',JSON.stringify(old))
  expect(loadGoals().goals).toEqual([])
  expect(readLegacyGoals()).toEqual(old)
  guestDataApi.failGoalWrites = true
  await expect(importLegacyGoals()).rejects.toThrow()
  expect(readLegacyGoals()).toEqual(old)
  guestDataApi.failGoalWrites = false
  await importLegacyGoals()
  expect(loadGoals()).toEqual(old)
  expect(localStorage.getItem('fintrk.goals')).toBeNull()
  localStorage.setItem('fintrk.goals',JSON.stringify(old))
  await importLegacyGoals()
  expect(loadGoals()).toEqual(old)
})
test('invalid legacy goals are left untouched', async () => {
  localStorage.setItem('fintrk.goals','broken')
  await expect(importLegacyGoals()).rejects.toThrow()
  expect(localStorage.getItem('fintrk.goals')).toBe('broken')
})
