import {offlineAccount,restoreOfflineAccount} from './offlineStorage'
import { z } from 'zod'
import {useSyncExternalStore} from 'react'
import { defaultProfile, defaultPersonalization, profileSchema, voiceLanguages, type Profile } from '@fintrk/transactions'
import { guestRequest } from './guestApi'
import { clearGoalSnapshot } from './goalStorage'
import { clearTransactionSnapshot } from './transactionStorage'
export { voiceLanguages }
const appearanceSchema = z.enum(['light','dark','system'])
export const preferencesSchema = profileSchema.extend({ appearance: appearanceSchema })
export type Preferences = z.infer<typeof preferencesSchema>
export const defaultPreferences: Preferences = { ...defaultProfile, appearance: 'system' }
const appearanceKey = 'fintrk.appearance'
const eventName = 'fintrk:preferences-changed'
let profile: Profile | null = null
let error = ''
let refreshing: Promise<Preferences> | null = null
let generation=0
let appearanceRevision=0
const appearanceOwner=()=>offlineAccount()?.id??restoreOfflineAccount()?.id
const accountAppearanceKey=(id:string)=>`fintrk.appearance.account.${id}`
export function forgetAccountAppearance(id:string){localStorage.removeItem(accountAppearanceKey(id))}

export function loadAppearance(): Preferences['appearance'] {
  const owner=appearanceOwner()
  const value = (owner?localStorage.getItem(accountAppearanceKey(owner)):null)??localStorage.getItem(appearanceKey)
  if (value !== null) return appearanceSchema.parse(JSON.parse(value))
  const legacy = localStorage.getItem('fintrk.preferences')
  return legacy === null ? 'system' : preferencesSchema.parse(JSON.parse(legacy)).appearance
}
export function saveAppearance(appearance: Preferences['appearance']) {
  const serialized=JSON.stringify(appearanceSchema.parse(appearance)),owner=appearanceOwner()
  localStorage.setItem(appearanceKey,serialized)
  if(owner)localStorage.setItem(accountAppearanceKey(owner),serialized)
  window.dispatchEvent(new Event(eventName))
}
export function loadPreferences(): Preferences {
  if (!profile || error) throw new Error(error || 'Loading profile…')
  const legacy = localStorage.getItem('fintrk.preferences')
  // Offer an earlier local profile as an editable draft; Save is the explicit transfer.
  const value = legacy && profile.displayName === '' && profile.voiceLanguage === 'Automatic' ? (() => { const old = preferencesSchema.parse(JSON.parse(legacy)); return { ...profile,displayName: old.displayName, voiceLanguage: old.voiceLanguage } })() : profile
  return { ...value, appearance: loadAppearance() }
}
export function profileIsLoading() { return !profile && !error }
export function getPersonalization(){return profile?.personalization??defaultPersonalization}
export function usePersonalization(){return useSyncExternalStore(subscribeToAppearance,getPersonalization,getPersonalization)}
export function invalidatePreferences() { generation++;refreshing=null;profile = null; error = ''; window.dispatchEvent(new Event(eventName)) }
export function refreshPreferences() {
  if (refreshing) return refreshing
  const requestGeneration=generation
  const revision=appearanceRevision
  const pending = guestRequest('/profile').then(data => {
    if(requestGeneration!==generation)throw new Error('The active profile changed.')
    const loaded=profileSchema.parse(data)
    // A profile GET started before an appearance edit must not undo its PATCH.
    if(revision===appearanceRevision||!profile)profile=loaded
    error = ''
    if(revision===appearanceRevision&&loaded.appearance!==undefined)saveAppearance(loaded.appearance)
    window.dispatchEvent(new Event(eventName))
    return loadPreferences()
  }).catch(failure => {
    if(requestGeneration===generation){profile = null; error = 'Unable to read preferences from the backend.';window.dispatchEvent(new Event(eventName))}throw failure
  }).finally(() => { if(refreshing===pending)refreshing = null })
  refreshing=pending
  return pending
}
export function savePreferences(preferences: Preferences) {
  const value = preferencesSchema.parse(preferences)
  const requestGeneration=generation
  const revision=++appearanceRevision
  return guestRequest('/profile',{ method: 'PATCH',body: JSON.stringify(value) }).then(data => {
    if(requestGeneration!==generation)throw new Error('The active profile changed. Reload preferences before saving.')
    profile = profileSchema.parse(data); error = ''
    if(revision===appearanceRevision)saveAppearance(value.appearance)
    localStorage.removeItem('fintrk.preferences')
    window.dispatchEvent(new Event(eventName))
    return loadPreferences()
  })
}
export async function saveAppearancePreference(appearance:Preferences['appearance']){
  const value=appearanceSchema.parse(appearance),requestGeneration=generation,revision=++appearanceRevision
  saveAppearance(value)
  const data=await guestRequest('/profile',{method:'PATCH',body:JSON.stringify({appearance:value})})
  if(requestGeneration!==generation)throw new Error('The active profile changed. Reload before saving.')
  if(revision===appearanceRevision){profile=profileSchema.parse(data);error='';saveAppearance(profile.appearance??value)}
  return loadPreferences()
}
export function subscribeToAppearance(refresh: () => void) {
  const onStorage = (event: StorageEvent) => { if ([appearanceKey,'fintrk.preferences',null].includes(event.key)||event.key?.startsWith('fintrk.appearance.account.')) refresh() }
  window.addEventListener(eventName,refresh); window.addEventListener('storage',onStorage)
  return () => { window.removeEventListener(eventName,refresh); window.removeEventListener('storage',onStorage) }
}
export function subscribeToPreferences(refresh: () => void) {
  const stop = subscribeToAppearance(refresh)
  const fetch = () => { void refreshPreferences().catch(() => undefined) }
  window.addEventListener('focus',fetch); fetch()
  return () => { stop(); window.removeEventListener('focus',fetch) }
}
export async function resetGuestData(confirmed: boolean) {
  if (!confirmed) throw new Error('Explicit confirmation is required.')
  const result = z.object({ reset: z.literal(true) }).parse(await guestRequest('/guest/reset',{ method: 'POST',body: JSON.stringify({ confirmation: 'RESET_GUEST_DATA' }) }))
  profile = { ...defaultProfile }; error = ''
  clearTransactionSnapshot(); clearGoalSnapshot()
  try { for (const key of ['fintrk.transactions','fintrk.goals','fintrk.preferences',appearanceKey]) localStorage.removeItem(key) }
  finally { window.dispatchEvent(new Event(eventName)) }
  return result
}
