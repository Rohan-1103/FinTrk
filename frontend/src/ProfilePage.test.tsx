import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ApplicationRoutes } from './App'
import { loadPreferences, savePreferences, defaultPreferences, invalidatePreferences } from './preferences'
import { withTransactionApi, guestDataApi } from './test/transactionApi'
import { saveGoal, addContribution, loadGoals } from './goalStorage'
import { saveTransaction, loadTransactions } from './transactionStorage'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(withTransactionApi(vi.fn(async () => new Response(JSON.stringify({ configured: false }))))))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const profile = () => render(<MemoryRouter initialEntries={['/profile']}><ApplicationRoutes /></MemoryRouter>)

test('edits and persists name, language and appearance across mounts', async () => {
  const user = userEvent.setup()
  const view = profile()
  await user.type(screen.getByLabelText('Display name'), 'Rohan Sharma')
  await user.selectOptions(screen.getByLabelText('Preferred voice language'), 'Marathi')
  await user.selectOptions(screen.getByLabelText('Appearance'), 'dark')
  await user.click(screen.getByRole('button', { name: 'Save preferences' }))
  expect(screen.getByRole('status')).toHaveTextContent('Preferences saved.')
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(loadPreferences()).toEqual({ displayName: 'Rohan Sharma', voiceLanguage: 'Marathi', appearance: 'dark' })
  view.unmount(); profile()
  expect(screen.getByLabelText('Display name')).toHaveValue('Rohan Sharma')
  expect(screen.getByLabelText('Preferred voice language')).toHaveValue('Marathi')
  expect(screen.getByLabelText('Appearance')).toHaveValue('dark')
})

test('loading a profile retains saved appearance and merges only fields the user actually edited',async()=>{
 const user=userEvent.setup()
 await savePreferences({displayName:'Saved name',voiceLanguage:'Hindi',appearance:'light'})
 invalidatePreferences()
 let finish!:(response:Response)=>void
 const pending=new Promise<Response>(resolve=>{finish=resolve})
 const original=vi.mocked(fetch).getMockImplementation()!
 vi.mocked(fetch).mockImplementation((url,options)=>String(url)==='/api/profile'&&(!options?.method||options.method==='GET')?pending:original(url,options))
 profile()
 expect(screen.getByLabelText('Appearance')).toHaveValue('light')
 await user.selectOptions(screen.getByLabelText('Appearance'),'dark')
 await act(async()=>{finish(new Response(JSON.stringify({displayName:'Saved name',voiceLanguage:'Hindi'})));await pending})
 await waitFor(()=>expect(screen.getByLabelText('Display name')).toHaveValue('Saved name'))
 expect(screen.getByLabelText('Preferred voice language')).toHaveValue('Hindi')
 expect(screen.getByLabelText('Appearance')).toHaveValue('dark')
 await user.click(screen.getByRole('button',{name:'Save preferences'}))
 expect(loadPreferences()).toEqual({displayName:'Saved name',voiceLanguage:'Hindi',appearance:'dark'})
})

test('reset requires acknowledgement and explicit confirmation; cancel preserves everything', async () => {
  const user = userEvent.setup()
  await savePreferences({ ...defaultPreferences, displayName: 'Keep me', appearance: 'dark' })
  const savings = { id: crypto.randomUUID(),name: 'Reset savings',type: 'savings',targetPaise: 10000,period: 'custom',startDate: '2026-11-01',endDate: '2026-11-30',category: null } as const
  await saveGoal(savings)
  await addContribution({ id: crypto.randomUUID(),goalId: savings.id,amountPaise: 1000,date: '2026-11-29' })
  await saveTransaction({ id: crypto.randomUUID(),type: 'expense',amountPaise: 4000,description: 'Reset expense',category: 'Other',paymentMethod: 'Cash',dateTime: new Date().toISOString(),source: 'manual' })
  localStorage.setItem('fintrk.transactions', '[]')
  localStorage.setItem('fintrk.goals', JSON.stringify({ goals: [], contributions: [] }))
  localStorage.setItem('other.application', 'keep')
  profile()
  await user.click(screen.getByRole('button', { name: 'Reset Guest Data' }))
  let dialog = screen.getByRole('dialog', { name: 'Reset FinTrk guest data?' })
  expect(within(dialog).getByRole('button', { name: 'Confirm reset' })).toBeDisabled()
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(loadPreferences().displayName).toBe('Keep me')
  expect(localStorage.getItem('fintrk.transactions')).toBe('[]')
  await user.click(screen.getByRole('button', { name: 'Reset Guest Data' }))
  dialog = screen.getByRole('dialog')
  await user.click(within(dialog).getByRole('checkbox'))
  await user.click(within(dialog).getByRole('button', { name: 'Confirm reset' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('guest data has been reset')
  expect(screen.getByLabelText('Display name')).toHaveValue('')
  expect(screen.getByLabelText('Appearance')).toHaveValue('system')
  expect(localStorage.length).toBe(1)
  expect(localStorage.getItem('other.application')).toBe('keep')
  expect(loadGoals()).toEqual({ goals: [],contributions: [] })
  expect(loadTransactions()).toEqual([])
  expect(guestDataApi.profile.displayName).toBe('')
  await user.click(screen.getByRole('link', { name: 'Transactions' }))
  expect(screen.getByText('No transactions yet')).toBeInTheDocument()
  await user.click(screen.getByRole('link', { name: 'Goals' }))
  expect(screen.getByText('No goals yet')).toBeInTheDocument()
})

test('shows currency, real AI configuration and privacy information without requesting a microphone', async () => {
  const requestMicrophone = vi.fn()
  const permission = Object.assign(new EventTarget(), { state: 'prompt' })
  vi.stubGlobal('MediaRecorder', class {})
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: requestMicrophone }, permissions: { query: vi.fn().mockResolvedValue(permission) } })
  vi.mocked(fetch).mockImplementation(withTransactionApi(async () => new Response(JSON.stringify({ configured: true }))))
  profile()
  expect(await screen.findByText(/Groq is configured/)).toBeInTheDocument()
  expect(await screen.findByText(/Not yet granted/)).toBeInTheDocument()
  act(() => { permission.state = 'denied'; permission.dispatchEvent(new Event('change')) })
  expect(screen.getByText(/Blocked — change permission/)).toBeInTheDocument()
  expect(requestMicrophone).not.toHaveBeenCalled()
  expect(screen.getByText(/Indian Rupee/)).toBeInTheDocument()
  expect(screen.getByText(/does not persist raw recordings or transcripts/)).toBeInTheDocument()
  expect(screen.getByText(/external AI provider Groq processes/)).toBeInTheDocument()
})

test('permission inspection failures offer browser settings and clean up permission listeners', async () => {
  vi.stubGlobal('MediaRecorder', class {})
  const permission = Object.assign(new EventTarget(), { state: 'granted' })
  const remove = vi.spyOn(permission, 'removeEventListener')
  const query = vi.fn().mockResolvedValue(permission)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() }, permissions: { query } })
  const view = profile()
  expect(await screen.findByText('Allowed')).toBeInTheDocument()
  view.unmount()
  expect(remove).toHaveBeenCalledWith('change', expect.any(Function))
  query.mockRejectedValue(new Error('unsupported permission query'))
  profile()
  expect(await screen.findByText(/Permission information is unavailable. Check your browser/)).toBeInTheDocument()
})

test('missing AI credentials and unavailable backend are reported honestly', async () => {
  const view = profile()
  expect(await screen.findByText(/Groq is not configured/)).toBeInTheDocument()
  view.unmount()
  vi.mocked(fetch).mockRejectedValue(new Error('offline'))
  profile()
  expect(await screen.findByText(/Backend unavailable or status unknown/)).toBeInTheDocument()
})

test('save failure preserves draft and stored preferences; reset failure remains in the dialog', async () => {
  const user = userEvent.setup()
  profile()
  await user.type(screen.getByLabelText('Display name'), 'Still here')
  guestDataApi.failProfileWrites = true
  await user.click(screen.getByRole('button', { name: 'Save preferences' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to save preferences')
  expect(screen.getByLabelText('Display name')).toHaveValue('Still here')
  expect(loadPreferences().displayName).toBe('')
  await user.click(screen.getByRole('button', { name: 'Reset Guest Data' }))
  await user.click(within(screen.getByRole('dialog',{name:'Reset FinTrk guest data?'})).getByRole('checkbox'))
  guestDataApi.failReset = true
  await user.click(screen.getByRole('button', { name: 'Confirm reset' }))
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('Reset could not finish')
})

test('appearance changes apply immediately and explicitly report a failed profile synchronization',async()=>{
 const user=userEvent.setup();profile();guestDataApi.failProfileWrites=true
 await user.selectOptions(screen.getByLabelText('Appearance'),'dark')
 expect(document.documentElement.dataset.theme).toBe('dark')
 expect(await screen.findByText('Appearance is applied on this browser but could not be synchronized. Retry Save preferences.')).toBeInTheDocument()
 expect(guestDataApi.profile.appearance).toBeUndefined()
 guestDataApi.failProfileWrites=false
 await user.click(screen.getByRole('button',{name:'Save preferences'}))
 await screen.findByText('Preferences saved.')
 expect(guestDataApi.profile.appearance).toBe('dark')
})

test('corrupt preferences remain untouched and cannot be accidentally overwritten', async () => {
  localStorage.setItem('fintrk.preferences', 'broken')
  profile()
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Unable to read preferences'))
  expect(screen.getByRole('button', { name: 'Save preferences' })).toBeDisabled()
  expect(localStorage.getItem('fintrk.preferences')).toBe('broken')
})
