const byId = id => document.getElementById(id)
const status = byId('status')
let email
let accountId
let busy = false

async function request(path, method = 'GET', body) {
  const response = await fetch('/api/auth/' + path, {
    method, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(accountId && ['delete-code', 'account'].includes(path) ? { 'X-FinTrk-Account': accountId } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(path === 'account' ? 90_000 : 45_000),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'FinTrk could not complete the request.')
  return data
}

async function run(operation) {
  if (busy) return
  busy = true
  document.querySelectorAll('button').forEach(button => { button.disabled = true })
  status.textContent = 'Please wait…'
  try {
    await operation()
  } catch (error) {
    status.textContent = error.name === 'TimeoutError' ? 'FinTrk took too long to respond. Check the session before trying again.' : error.message
    byId('retry').hidden = false
  } finally {
    busy = false
    document.querySelectorAll('button').forEach(button => { button.disabled = false })
  }
}

function showAccount(user) {
  accountId = user.id
  byId('identity').textContent = user.email
  byId('signin').hidden = byId('verify').hidden = byId('retry').hidden = true
  byId('account').hidden = false
  byId('deletion').reset()
  byId('deletion').hidden = true
  status.textContent = 'Request a fresh deletion code for this account.'
}

function showSignIn() {
  accountId = undefined
  byId('account').hidden = byId('verify').hidden = byId('retry').hidden = true
  byId('signin').hidden = false
  status.textContent = 'Verify the email on your account to continue.'
}

async function checkSession() {
  const session = await request('session').catch(error => {
    // An expired browser session can be cleared with the explicit switch action.
    byId('switch').hidden = false
    byId('account').hidden = false
    byId('identity').textContent = 'Session could not be verified'
    byId('challenge').hidden = byId('deletion').hidden = true
    throw error
  })
  if (!session.enabled) throw new Error('FinTrk account service is currently unavailable.')
  byId('challenge').hidden = false
  if (session.user) showAccount(session.user)
  else showSignIn()
}

function submit(id, action) {
  byId(id).addEventListener('submit', event => {
    event.preventDefault()
    void run(action)
  })
}

byId('retry').addEventListener('click', () => void run(checkSession))
byId('switch').addEventListener('click', () => void run(async () => {
  const { revoked } = await request('sign-out', 'POST', {})
  byId('signin').reset()
  showSignIn()
  if (!revoked) status.textContent = 'Signed out here. The previous session could not be verified as revoked.'
}))
submit('signin', async () => {
  const address = byId('email').value.trim()
  await request('code', 'POST', { email: address, intent: 'account-deletion' })
  email = address
  byId('verify').reset()
  byId('verify').hidden = false
  status.textContent = 'Enter the sign-in code sent to ' + email + '.'
  byId('signin-code').focus()
})
submit('verify', async () => {
  const code = byId('signin-code').value
  byId('verify').reset()
  const { user } = await request('verify', 'POST', { email, code })
  showAccount(user)
})
submit('challenge', async () => {
  byId('deletion').reset()
  byId('deletion').hidden = true
  await request('delete-code', 'POST', {})
  byId('deletion').hidden = false
  status.textContent = 'Enter the new deletion code and confirm permanent deletion.'
  byId('deletion-code').focus()
})
submit('deletion', async () => {
  if (!byId('confirm').checked) throw new Error('Confirm permanent deletion to continue.')
  const code = byId('deletion-code').value
  byId('deletion').reset()
  const { warning } = await request('account', 'DELETE', { confirmation: 'DELETE_ACCOUNT', code })
  byId('account').hidden = byId('retry').hidden = true
  status.textContent = warning || 'Your FinTrk account was deleted.'
})
void run(checkSession)
