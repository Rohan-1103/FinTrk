import {offlineAccount} from './offlineStorage'
import { contributionSchema, goalSchema, goalStateSchema, type Contribution, type Goal, type GoalState } from '@fintrk/transactions'
import { guestRequest } from './guestApi'
export type { GoalState } from '@fintrk/transactions'
const changedEvent = 'fintrk:goals-changed'
let state: GoalState | null = null
let error = ''
let generation=0
let refreshing: Promise<GoalState> | null = null
let queue: Promise<unknown> = Promise.resolve()
function serialize<T>(operation: () => Promise<T>) {
  const scope=offlineAccount()?.id
  const run=()=>{if(scope!==offlineAccount()?.id)throw new Error('The active account changed.');return operation()}
  const result = queue.then(run,run)
  queue = result.catch(() => undefined)
  return result
}
function publish(data: unknown) {
  state = goalStateSchema.parse(data); error = ''
  window.dispatchEvent(new Event(changedEvent))
  return loadGoals()
}
export function loadGoals(): GoalState {
  if (!state || error) throw new Error(error || 'Loading goals…')
  return goalStateSchema.parse(state)
}
export function goalsAreLoading() { return !state && !error }
export function clearGoalSnapshot() { publish({ goals: [], contributions: [] }) }
export function invalidateGoals() { generation++;refreshing=null;state = null; error = ''; window.dispatchEvent(new Event(changedEvent)) }
export function refreshGoals() {
  if (refreshing) return refreshing
  const epoch=generation
  const current = serialize(async () => {
    try {const data=await guestRequest('/goals');if(epoch!==generation)throw new Error('The active account changed.');return publish(data) }
    catch (failure) { if(epoch!==generation)throw failure;state = null; error = 'Unable to load goals from the backend.'; window.dispatchEvent(new Event(changedEvent)); throw failure }
  }).finally(() => { if(refreshing===current)refreshing = null })
  refreshing=current
  return current
}
export function saveGoal(goal: Goal) {
  const item = goalSchema.parse(goal)
  return serialize(async () => {
    if (!state || error) publish(await guestRequest('/goals'))
    const existing = state!.goals.some(value => value.id === item.id)
    const { id,budgetPeriods:_history, ...patch } = item
    return publish(await guestRequest(existing ? `/goals/${id}` : '/goals', { method: existing ? 'PATCH' : 'POST', body: JSON.stringify(existing ? patch : {id,...patch}) }))
  })
}
export function deleteGoal(id: string) {
  return serialize(async () => publish(await guestRequest(`/goals/${id}`, { method: 'DELETE' })))
}
export function renewBudget(id:string,requestId:string){return serialize(async()=>publish(await guestRequest(`/goals/${id}/renew`,{method:'POST',body:JSON.stringify({confirmation:'RENEW_BUDGET',requestId})})))}
export function addContribution(contribution: Contribution) {
  const item = contributionSchema.parse(contribution)
  return serialize(async () => publish(await guestRequest(`/goals/${item.goalId}/contributions`, { method: 'POST', body: JSON.stringify(item) })))
}
export function subscribeToGoals(refresh: () => void) {
  const fetch = () => { void refreshGoals().catch(() => undefined) }
  window.addEventListener(changedEvent,refresh); window.addEventListener('focus',fetch)
  fetch()
  return () => { window.removeEventListener(changedEvent,refresh); window.removeEventListener('focus',fetch) }
}

export function readLegacyGoals(): GoalState | null {
  const value = localStorage.getItem('fintrk.goals')
  return value === null ? null : goalStateSchema.parse(JSON.parse(value))
}
export async function importLegacyGoals() {
  const legacy = readLegacyGoals()
  if (!legacy) throw new Error('No local goals to import.')
  // Stable IDs make a partially completed transfer safe to retry. Never silently
  // overwrite an existing backend goal while importing older data.
  for (const goal of legacy.goals) publish(await guestRequest('/goals',{ method: 'POST',body: JSON.stringify(goal) }))
  for (const contribution of legacy.contributions) await addContribution(contribution)
  localStorage.removeItem('fintrk.goals')
}
