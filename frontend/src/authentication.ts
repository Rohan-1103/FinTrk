import { useSyncExternalStore } from 'react'
import { z } from 'zod'
import { guestRequest } from './guestApi'
import { invalidateTransactions } from './transactionStorage'
import { invalidateGoals } from './goalStorage'
import { invalidatePreferences } from './preferences'

const userSchema = z.object({ id: z.string().uuid(),email: z.string().email() })
const sessionSchema = z.object({ enabled: z.boolean(),user: userSchema.nullable(),canMigrateGuest: z.boolean() })
let state = { initialized: false,enabled: false,user: null as z.infer<typeof userSchema> | null,canMigrateGuest: false,error: '',notice: '',epoch: 0 }
const listeners = new Set<() => void>()
let refreshing: Promise<void> | null = null
const emit = () => listeners.forEach(listener => listener())
function clearData() { invalidateTransactions(); invalidateGoals(); invalidatePreferences() }
export function useAuthentication() { return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } },() => state) }
export function refreshAuthentication() {
  if (refreshing) return refreshing
  refreshing = guestRequest('/auth/session').then(data => {
    const next = sessionSchema.parse(data)
    const changed = state.user?.id !== next.user?.id || Boolean(state.error)
    if (changed) clearData()
    state = { ...state,...next,initialized: true,notice: next.enabled !== state.enabled ? '' : state.notice,error: '',epoch: state.epoch+(changed ? 1 : 0) }; emit()
  }).catch(() => {
    if (!state.error) { clearData(); state = { ...state,epoch: state.epoch+1,error: 'Account session could not be verified. Retry, or sign out to continue as a guest.' }; emit() }
  }).finally(() => { refreshing = null })
  return refreshing
}
async function changedIdentity(notice: string,user: z.infer<typeof userSchema> | null = state.user) {
  clearData(); state = { ...state,user,error: '',notice,epoch: state.epoch+1 }; emit()
  await refreshAuthentication()
}
export async function sendSignInCode(email: string) {
  z.object({ sent: z.literal(true) }).parse(await guestRequest('/auth/code',{ method: 'POST',body: JSON.stringify({ email }) }))
}
export async function verifySignInCode(email: string,code: string) {
  const result = z.object({ user: userSchema }).parse(await guestRequest('/auth/verify',{ method: 'POST',body: JSON.stringify({ email,code }) }))
  await changedIdentity('Signed in. Guest data stays separate until you explicitly migrate it.',result.user)
}
export async function signOut() {
  const result = z.object({ signedOut: z.literal(true),revoked: z.boolean() }).parse(await guestRequest('/auth/sign-out',{ method: 'POST',body: '{}' }))
  await changedIdentity(result.revoked ? 'Signed out. Guest access remains available.' : 'Signed out on this browser. Provider session revocation could not be confirmed.',null)
}
export async function migrateGuestData() {
  z.object({ migrated: z.literal(true) }).parse(await guestRequest('/auth/migrate-guest',{ method: 'POST',body: JSON.stringify({ confirmation: 'MIGRATE_GUEST_DATA' }) }))
  await changedIdentity('Guest data migrated to your account without duplicate records.')
}
export async function sendDeletionCode() {
  z.object({ sent: z.literal(true) }).parse(await guestRequest('/auth/delete-code',{ method: 'POST',body: '{}' }))
}
export async function deleteAccount(code: string) {
  z.object({ deleted: z.literal(true) }).parse(await guestRequest('/auth/account',{ method: 'DELETE',body: JSON.stringify({ confirmation: 'DELETE_ACCOUNT',code }) }))
  await changedIdentity('Account deleted. You can continue using FinTrk as a guest.',null)
}
