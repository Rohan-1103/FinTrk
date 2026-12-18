import { offlineAccount, setOfflineAccount, restoreOfflineAccount, eraseOfflineAccount, lockOfflineAccount, synchronizeOffline } from './offlineStorage'
import { useSyncExternalStore } from 'react'
import { z } from 'zod'
import { guestRequest,GuestRequestError } from './guestApi'
import { invalidateTransactions } from './transactionStorage'
import { invalidateGoals } from './goalStorage'
import { invalidatePreferences, refreshPreferences, forgetAccountAppearance } from './preferences'

const userSchema = z.object({ id: z.string().uuid(),email: z.string().email() })
const sessionSchema = z.object({ enabled: z.boolean(),user: userSchema.nullable(),canMigrateGuest: z.boolean() })
let state = { initialized: false,enabled: false,user: null as z.infer<typeof userSchema> | null,canMigrateGuest: false,error: '',notice: '',epoch: 0 }
const listeners = new Set<() => void>()
let refreshing: Promise<void> | null = null
let identityGeneration=0
const emit = () => listeners.forEach(listener => listener())
function clearData() { invalidateTransactions(); invalidateGoals(); invalidatePreferences() }
export function useAuthentication() { return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } },() => state) }
export function refreshAuthentication() {
  if (refreshing) return refreshing
  if(navigator.onLine===false){
    const user=state.user??restoreOfflineAccount()
    if(user){
      const changed=state.user?.id!==user.id
      setOfflineAccount(user)
      if(changed)clearData()
      state={...state,user,enabled:true,initialized:true,error:'',notice:'Offline: using the local account copy. Sign-in will be verified before synchronization.',epoch:state.epoch+(changed?1:0)};emit()
      return Promise.resolve()
    }
  }
  const identity=identityGeneration
  refreshing = guestRequest('/auth/session').then(async data => {
    if(identity!==identityGeneration)return
    const next = sessionSchema.parse(data)
    const changed = state.user?.id !== next.user?.id || Boolean(state.error)
    if(next.user)await lockOfflineAccount(next.user.id,false).catch(()=>undefined)
    if(identity!==identityGeneration)return
    setOfflineAccount(next.user)
    if (changed) clearData()
    if(changed||!state.initialized)await refreshPreferences().catch(()=>undefined)
    if(identity!==identityGeneration)return
    state = { ...state,...next,initialized: true,notice: next.enabled !== state.enabled ? '' : state.notice,error: '',epoch: state.epoch+(changed ? 1 : 0) }; emit()
    if(next.user)void synchronizeOffline()
  }).catch(async error => {
    if(identity!==identityGeneration)return
    if(error instanceof GuestRequestError&&error.status===401){const owner=offlineAccount()?.id;identityGeneration++;setOfflineAccount(null);clearData();if(owner)await lockOfflineAccount(owner).catch(()=>undefined);state={...state,user:null,initialized:true,error:'Your session is no longer valid. Sign in online to reopen local records.',epoch:state.epoch+1};emit();return}
    if(navigator.onLine===false){
      const user=state.user??restoreOfflineAccount()
      if(user){setOfflineAccount(user);state={...state,user,enabled:true,initialized:true,error:'',notice:'Offline: using the local account copy. Sign-in will be verified before synchronization.'};emit();return}
    }

    if (!state.error) { clearData(); state = { ...state,epoch: state.epoch+1,error: 'Account session could not be verified. Retry, or sign out to continue as a guest.' }; emit() }
  }).finally(() => { refreshing = null })
  return refreshing
}
async function changedIdentity(notice: string,user: z.infer<typeof userSchema> | null = state.user,previousErased=false) {
  const previous=offlineAccount()?.id
  identityGeneration++;setOfflineAccount(user); clearData(); state = { ...state,user,initialized:false,error: '',notice,epoch: state.epoch+1 }; emit()
  if(!previousErased&&previous&&previous!==user?.id)try{await lockOfflineAccount(previous)}catch{state={...state,notice:notice+' Local cache isolation could not be confirmed; clear this site’s storage on shared devices.'};emit()}
  // Let an obsolete session check finish before starting the new owner's check.
  if(refreshing)await refreshing
  await refreshAuthentication()
}
export async function sendSignInCode(email: string) {
  z.object({ sent: z.literal(true) }).parse(await guestRequest('/auth/code',{ method: 'POST',body: JSON.stringify({ email }) }))
}
export async function verifySignInCode(email: string,code: string) {
  const result = z.object({ user: userSchema }).parse(await guestRequest('/auth/verify',{ method: 'POST',body: JSON.stringify({ email,code }) },45000))
  await changedIdentity('Signed in. Guest data stays separate until you explicitly migrate it.',result.user)
}
export async function signOut() {
  const result = z.object({ signedOut: z.literal(true),revoked: z.boolean() }).parse(await guestRequest('/auth/sign-out',{ method: 'POST',body: '{}' },45000))
  await changedIdentity(result.revoked ? 'Signed out. Guest access remains available.' : 'Signed out on this browser. Provider session revocation could not be confirmed.',null)
}
export async function migrateGuestData() {
  z.object({ migrated: z.literal(true) }).parse(await guestRequest('/auth/migrate-guest',{ method: 'POST',body: JSON.stringify({ confirmation: 'MIGRATE_GUEST_DATA' }) }))
  await changedIdentity('Guest data migrated to your account without duplicate records.')
}
export async function sendDeletionCode() {
  z.object({ sent: z.literal(true) }).parse(await guestRequest('/auth/delete-code',{ method: 'POST',body: '{}' },45000))
}
export async function deleteAccount(code: string) {
  const deletedUserId=offlineAccount()?.id
  const result=z.object({deleted:z.literal(true),warning:z.string().optional()}).parse(await guestRequest('/auth/account',{method:'DELETE',body:JSON.stringify({confirmation:'DELETE_ACCOUNT',code})},90000))
  let cleared=true,cacheErased=!deletedUserId
  if(deletedUserId){try{forgetAccountAppearance(deletedUserId)}catch{cleared=false}try{await eraseOfflineAccount(deletedUserId,true);cacheErased=true}catch{cleared=false}}
  await changedIdentity('Account deleted. Exported spreadsheets and downloaded files remain outside FinTrk.'+(result.warning?' '+result.warning:'')+(cleared?'':' Local cleanup could not be confirmed. Clear this site’s storage on this device.'),null,cacheErased)
}

// A logout/account switch in another tab must immediately hide the previous
// owner's memory snapshots, even when this tab cannot contact authentication.
window.addEventListener('storage',event=>{
  if(event.key!=='fintrk.offline-account'&&event.key!==null)return
  const selected=restoreOfflineAccount()
  if(selected?.id===state.user?.id)return
  identityGeneration++;setOfflineAccount(null,false);clearData()
  state={...state,user:null,initialized:false,error:'',notice:'Account changed in another tab. Verify your session to continue.',epoch:state.epoch+1};emit()
  if(navigator.onLine!==false){if(refreshing)void refreshing.finally(()=>refreshAuthentication());else void refreshAuthentication()}
})
