import { act,render,screen,within,waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach,expect,test } from 'vitest'
import { ApplicationRoutes } from './App'
import { authenticationApi,authenticationRequest,transactionApi } from './test/transactionApi'
import { refreshAuthentication } from './authentication'
import { saveTransaction,loadTransactions } from './transactionStorage'

beforeEach(async () => { authenticationApi.enabled = true; await refreshAuthentication() })
function profile() { return render(<MemoryRouter initialEntries={['/profile']}><ApplicationRoutes /></MemoryRouter>) }
async function login(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Account email'),'person@example.test')
  await user.click(screen.getByRole('button',{ name: 'Send sign-in code' }))
  await user.type(await screen.findByLabelText('Sign-in code'),'123456')
  await user.click(screen.getByRole('button',{ name: 'Verify sign-in code' }))
  expect(await screen.findByText('person@example.test')).toBeInTheDocument()
}
const record = () => ({ id: crypto.randomUUID(),type: 'expense' as const,amountPaise: 4000,description: 'Guest tea',category: 'Food & Drink' as const,paymentMethod: 'Cash' as const,dateTime: new Date().toISOString(),source: 'manual' as const })

test('guest access is optional and local mode stays usable without registration', async () => {
  authenticationApi.enabled = false; await refreshAuthentication()
  profile()
  expect(screen.getByText(/Cloud accounts are not configured/)).toBeInTheDocument()
  expect(screen.getByRole('button',{ name: 'Reset Guest Data' })).toBeInTheDocument()
  expect(screen.queryByLabelText('Account email')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('link',{ name: 'Transactions' }))
  expect(await screen.findByRole('button',{ name: 'Add transaction' })).toBeEnabled()
})
test('learning that optional cloud sign-in is enabled does not discard an open guest transaction draft', async () => {
  const user = userEvent.setup()
  authenticationApi.enabled = false; await refreshAuthentication()
  render(<MemoryRouter initialEntries={['/transactions']}><ApplicationRoutes /></MemoryRouter>)
  await user.click(screen.getByRole('button',{ name: 'Add transaction' }))
  await user.type(screen.getByLabelText('Description'),'Keep this draft')
  authenticationApi.enabled = true
  await act(async () => { await refreshAuthentication() })
  expect(screen.getByRole('dialog',{ name: 'Add transaction' })).toBeInTheDocument()
  expect(screen.getByLabelText('Description')).toHaveValue('Keep this draft')
})
test('email codes sign in, preserve separate guest records, and sign-out clears account snapshots and restores guest access', async () => {
  const user = userEvent.setup(),guest = record()
  await saveTransaction(guest)
  profile(); await login(user)
  expect(screen.queryByRole('button',{ name: 'Reset Guest Data' })).not.toBeInTheDocument()
  expect(await screen.findByRole('button',{ name: 'Sign out' })).toBeInTheDocument()
  expect(() => loadTransactions()).toThrow('Loading')
  await user.click(screen.getByRole('link',{ name: 'Transactions' }))
  expect(await screen.findByText('No transactions yet')).toBeInTheDocument()
  await user.click(screen.getByRole('link',{ name: 'Profile' }))
  const accountRecord = { ...record(),description: 'Private account purchase' }
  await act(async () => { await saveTransaction(accountRecord) })
  await user.click(screen.getByRole('button',{ name: 'Sign out' }))
  expect(await screen.findByLabelText('Account email')).toBeInTheDocument()
  await user.click(screen.getByRole('link',{ name: 'Transactions' }))
  expect(await screen.findByText('Guest tea')).toBeInTheDocument()
  expect(loadTransactions()).toEqual([guest])
  expect(transactionApi.records).not.toContainEqual(accountRecord)
})
test('invalid sign-in codes retain input and do not change ownership', async () => {
  const user = userEvent.setup(); profile()
  await user.type(screen.getByLabelText('Account email'),'person@example.test')
  await user.click(screen.getByRole('button',{ name: 'Send sign-in code' }))
  await user.type(await screen.findByLabelText('Sign-in code'),'000000')
  await user.click(screen.getByRole('button',{ name: 'Verify sign-in code' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Invalid sign-in code')
  expect(screen.getByLabelText('Sign-in code')).toHaveValue('000000')
  expect(authenticationApi.user).toBeNull()
})

test('saved light appearance survives repeated sign-out/sign-in transitions on this browser',async()=>{
 const user=userEvent.setup();profile();await login(user)
 await user.selectOptions(await screen.findByLabelText('Appearance'),'light')
 await user.click(screen.getByRole('button',{name:'Save preferences'}))
 await screen.findByText('Preferences saved.')
 for(let index=0;index<2;index++){
 await user.click(screen.getByRole('button',{name:'Sign out'}))
 await screen.findByLabelText('Account email')
 expect(screen.getByLabelText('Appearance')).toHaveValue('light')
 await login(user)
 expect(await screen.findByLabelText('Appearance')).toHaveValue('light')
 expect(localStorage.getItem('fintrk.appearance')).toBe('"light"')
 }
})
test('guest migration is explicit, cancellable, and refreshes account data without duplicates', async () => {
  const user = userEvent.setup(),guest = record(); await saveTransaction(guest)
  profile(); await login(user)
  expect(transactionApi.records).toEqual([])
  await user.click(screen.getByRole('button',{ name: 'Migrate guest data' }))
  const dialog = screen.getByRole('dialog',{ name: 'Migrate guest data?' })
  expect(within(dialog).getByRole('button',{ name: 'Confirm migration' })).toBeDisabled()
  await user.click(within(dialog).getByRole('button',{ name: 'Cancel' }))
  expect(transactionApi.records).toEqual([])
  await user.click(screen.getByRole('button',{ name: 'Migrate guest data' }))
  await user.click(within(screen.getByRole('dialog',{name:'Migrate guest data?'})).getByRole('checkbox'))
  await user.click(screen.getByRole('button',{ name: 'Confirm migration' }))
  expect(await screen.findByText(/Guest data migrated/)).toBeInTheDocument()
  await user.click(screen.getByRole('link',{ name: 'Transactions' }))
  expect(await screen.findByText('Guest tea')).toBeInTheDocument()
  expect(loadTransactions()).toEqual([guest])
  expect(screen.queryByRole('button',{ name: 'Migrate guest data' })).not.toBeInTheDocument()
})

test('signed-in appearance is restored from the backend after its local cache is cleared',async()=>{
 const user=userEvent.setup();profile();await login(user)
 await user.selectOptions(screen.getByLabelText('Appearance'),'light')
 await screen.findByText('Appearance saved.')
 await user.click(screen.getByRole('button',{name:'Sign out'}));await screen.findByLabelText('Account email')
 localStorage.clear()
 await login(user)
 expect(screen.getByLabelText('Appearance')).toHaveValue('light')
 expect(document.documentElement.dataset.theme).toBe('light')
})
test('account deletion requires explicit acknowledgement and a fresh code, retains data on failure, and returns to guest after success', async () => {
  const user = userEvent.setup(); profile(); await login(user)
  await user.click(screen.getByRole('button',{ name: 'Delete Account' }))
  let dialog = screen.getByRole('dialog',{ name: 'Delete your account?' })
  expect(within(dialog).getByRole('button',{ name: 'Delete my account' })).toBeDisabled()
  await user.click(within(dialog).getByRole('button',{ name: 'Cancel' }))
  expect(authenticationApi.user).not.toBeNull()
  await user.click(screen.getByRole('button',{ name: 'Delete Account' }))
  dialog = screen.getByRole('dialog')
  await user.click(within(dialog).getByRole('checkbox'))
  expect(within(dialog).getByRole('button',{ name: 'Delete my account' })).toBeDisabled()
  await user.click(within(dialog).getByRole('button',{ name: 'Send deletion code' }))
  await user.type(await screen.findByLabelText('Deletion code'),'654321')
  authenticationApi.failDelete = true
  await user.click(within(dialog).getByRole('button',{ name: 'Delete my account' }))
  expect(within(dialog).getByRole('alert')).toHaveTextContent('could not be verified')
  expect(authenticationApi.user).not.toBeNull()
  authenticationApi.failDelete = false
  await user.click(within(dialog).getByRole('button',{ name: 'Delete my account' }))
  expect(await screen.findByText(/Account deleted/)).toBeInTheDocument()
  expect(authenticationApi.user).toBeNull()
  expect(authenticationRequest.mock.calls.filter(([url,options]) => url.endsWith('/account') && options?.method === 'DELETE')).toHaveLength(2)
})
test('session verification failure does not silently show a signed-in account as a guest', async () => {
  const user = userEvent.setup(); profile(); await login(user)
  authenticationApi.fail = true
  await act(async () => { await refreshAuthentication() })
  expect(await screen.findByText(/Account session could not be verified/)).toBeInTheDocument()
  expect(screen.queryByLabelText('Account email')).not.toBeInTheDocument()
  expect(screen.getByRole('button',{ name: 'Continue as guest' })).toBeInTheDocument()
})
