import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Appearance from './Appearance'
import { defaultPreferences, loadPreferences, resetGuestData, savePreferences, saveAppearance, subscribeToAppearance, refreshPreferences, invalidatePreferences } from './preferences'
import { guestDataApi } from './test/transactionApi'

beforeEach(() => localStorage.clear())
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('profile and appearance persist through backend refresh with a local appearance cache', async () => {
  expect(loadPreferences()).toEqual(defaultPreferences)
  expect(localStorage.length).toBe(0)
  await savePreferences({ displayName: ' Rohan Sharma ',voiceLanguage: 'Hindi',appearance: 'dark' })
  await refreshPreferences()
  expect(loadPreferences()).toEqual({ displayName: 'Rohan Sharma',voiceLanguage: 'Hindi',appearance: 'dark' })
  expect(guestDataApi.profile).toEqual({ displayName: 'Rohan Sharma',voiceLanguage: 'Hindi',appearance:'dark' })
  expect(localStorage.length).toBe(1)
  expect(localStorage.getItem('fintrk.appearance')).toBe('"dark"')
  expect(() => savePreferences({ ...defaultPreferences,displayName: 'x'.repeat(81) })).toThrow()
})
test('backend failures preserve drafts and last confirmed profile and unavailable reads are reported', async () => {
  guestDataApi.failProfileWrites = true
  await expect(savePreferences({ ...defaultPreferences,displayName: 'Unsaved' })).rejects.toThrow()
  expect(loadPreferences()).toEqual(defaultPreferences)
  guestDataApi.failProfileReads = true
  await expect(refreshPreferences()).rejects.toThrow()
  expect(() => loadPreferences()).toThrow('backend')
})
test('earlier local profile remains an editable draft until an explicit save transfers it', async () => {
  localStorage.setItem('fintrk.preferences',JSON.stringify({ ...defaultPreferences,displayName: 'Earlier name',voiceLanguage: 'Gujarati' }))
  expect(loadPreferences().displayName).toBe('Earlier name')
  expect(guestDataApi.profile.displayName).toBe('')
  await savePreferences(loadPreferences())
  expect(guestDataApi.profile.displayName).toBe('Earlier name')
  expect(localStorage.getItem('fintrk.preferences')).toBeNull()
})
test('confirmed reset removes guest data and exact FinTrk local keys, preserving other browser storage', async () => {
  for (const key of ['fintrk.transactions','fintrk.goals','fintrk.preferences','fintrk.appearance','other.app','fintrk.unrelated']) localStorage.setItem(key,'test')
  await expect(resetGuestData(false)).rejects.toThrow('confirmation')
  expect(localStorage.length).toBe(6)
  await resetGuestData(true)
  expect(localStorage.length).toBe(2)
  expect(localStorage.getItem('other.app')).toBe('test')
  expect(localStorage.getItem('fintrk.unrelated')).toBe('test')
  expect(loadPreferences()).toEqual(defaultPreferences)
})
test('failed reset retains local data and appearance', async () => {
  saveAppearance('dark'); guestDataApi.failReset = true
  await expect(resetGuestData(true)).rejects.toThrow()
  expect(localStorage.getItem('fintrk.appearance')).toBe('"dark"')
})

test('an old account profile response cannot replace the current identity after invalidation',async()=>{
 let finish!:(value:Response)=>void
 const previous=new Promise<Response>(resolve=>{finish=resolve})
 vi.stubGlobal('fetch',vi.fn().mockReturnValueOnce(previous).mockResolvedValue(new Response(JSON.stringify({displayName:'Current account',voiceLanguage:'Hindi'}))))
 const stale=refreshPreferences().catch(()=>undefined)
 invalidatePreferences();saveAppearance('light')
 const current=refreshPreferences()
 finish(new Response(JSON.stringify({displayName:'Previous account',voiceLanguage:'English'})))
 await stale;await current
 expect(loadPreferences()).toEqual({displayName:'Current account',voiceLanguage:'Hindi',appearance:'light'})
})
test('appearance subscribers receive only matching storage changes and can unsubscribe', () => {
  const listener = vi.fn(), stop = subscribeToAppearance(listener)
  saveAppearance('dark')
  window.dispatchEvent(new StorageEvent('storage',{ key: 'other' }))
  window.dispatchEvent(new StorageEvent('storage',{ key: 'fintrk.appearance' }))
  expect(listener).toHaveBeenCalledTimes(2)
  stop(); saveAppearance('light')
  expect(listener).toHaveBeenCalledTimes(2)
})
test('global appearance follows system changes only in system mode and cleans up listeners', async () => {
  let dark = true
  const events = new EventTarget()
  const media = { get matches() { return dark },addEventListener: vi.fn(events.addEventListener.bind(events)),removeEventListener: vi.fn(events.removeEventListener.bind(events)) }
  vi.stubGlobal('matchMedia',vi.fn(() => media))
  saveAppearance('light')
  const view = render(<Appearance />)
  expect(document.documentElement.dataset.theme).toBe('light')
  act(() => { saveAppearance('dark') })
  dark = false; act(() => { events.dispatchEvent(new Event('change')) })
  expect(document.documentElement.style.colorScheme).toBe('dark')
  act(() => { saveAppearance('system') })
  expect(document.documentElement.dataset.theme).toBe('light')
  dark = true; act(() => { events.dispatchEvent(new Event('change')) })
  expect(document.documentElement.dataset.theme).toBe('dark')
  await act(async () => { await resetGuestData(true) })
  expect(document.documentElement.dataset.theme).toBe('dark')
  view.unmount()
  expect(media.removeEventListener).toHaveBeenCalledWith('change',expect.any(Function))
})
test('blocked local storage and unavailable matchMedia use safe appearance fallback', () => {
  vi.spyOn(Storage.prototype,'getItem').mockImplementation(() => { throw new Error('blocked') })
  vi.stubGlobal('matchMedia',undefined)
  render(<Appearance />)
  expect(document.documentElement.dataset.theme).toBe('light')
})
