import { useCallback,useRef,useState,type FormEvent } from 'react'
import Modal from './Modal'
import { useAuthentication,sendSignInCode,verifySignInCode,refreshAuthentication,signOut,migrateGuestData,sendDeletionCode,deleteAccount } from './authentication'

const input = 'mt-2 min-h-11 w-full rounded-control border border-line bg-surface px-3 text-sm'
const action = 'min-h-11 rounded-control border border-line px-4 text-sm font-semibold text-primary disabled:opacity-50'
export default function AccountPanel() {
  const account = useAuthentication()
  const [email,setEmail] = useState(''),[code,setCode] = useState(''),[sent,setSent] = useState(false)
  const [dialog,setDialog] = useState<'migration' | 'deletion' | null>(null)
  const [acknowledged,setAcknowledged] = useState(false),[deletionSent,setDeletionSent] = useState(false),[deletionCode,setDeletionCode] = useState('')
  const [busy,setBusy] = useState(false),[error,setError] = useState(''),[message,setMessage] = useState('')
  const pending = useRef(false)
  const close = useCallback(() => { if (pending.current) return; setDialog(null); setAcknowledged(false); setDeletionSent(false); setDeletionCode(''); setError(''); setMessage('') },[])
  async function run(operation: () => Promise<void>,success = '') {
    if (pending.current) return
    pending.current = true; setBusy(true); setError('')
    try { await operation(); setMessage(success) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Account action failed. Please try again.') }
    finally { pending.current = false; setBusy(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      if (!sent) { await sendSignInCode(email); setSent(true) }
      else await verifySignInCode(email,code)
    },sent ? '' : 'Check your email for the sign-in code.')
  }
  return <section aria-labelledby="account-title" className="mt-8 min-w-0 rounded-card border border-line bg-surface p-5 sm:p-6">
    <h2 id="account-title" className="text-lg font-semibold">Account</h2>
    {account.notice && <p role="status" className="mt-3 text-sm leading-6 text-success">{account.notice}</p>}
    {!account.initialized && !account.error ? <p role="status" className="mt-3 text-sm text-muted">Checking account availability…</p> : account.error ? <><p role="alert" className="mt-3 text-sm text-error">{account.error}</p><div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={() => void refreshAuthentication()} className={action}>Retry session check</button><button type="button" disabled={busy} onClick={() => void run(signOut)} className={action}>Continue as guest</button></div></> : !account.enabled ? <p className="mt-3 text-sm leading-6 text-muted">Cloud accounts are not configured. You can keep using guest mode without registration.</p> : account.user ? <>
      <p className="mt-3 break-words text-sm text-muted">Signed in as <span className="font-semibold text-ink">{account.user.email}</span></p>
      <p className="mt-2 text-xs leading-5 text-muted">Your financial records belong to this verified account. Signing out restores this browser's separate guest access. Unsynchronized changes remain isolated on this browser for this account; sign back in to synchronize them.</p>
      {account.canMigrateGuest&&<p className="mt-2 text-xs leading-5 text-muted">Migrate guest data moves transactions, goals and contributions you created before signing in on this browser into your account. It is optional and requires your confirmation. Skip it to keep guest and account records separate.</p>}
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => void run(signOut)} className={action}>Sign out</button>
        {account.canMigrateGuest && <button type="button" onClick={() => { setError(''); setDialog('migration') }} className={action}>Migrate guest data</button>}
        <button type="button" onClick={() => { setError(''); setDialog('deletion') }} className="min-h-11 rounded-control border border-error px-4 text-sm font-semibold text-error">Delete Account</button>
      </div>
    </> : <>
      <p className="mt-3 text-sm leading-6 text-muted">Guest access stays available. Sign in or create an account using a code sent to your email.</p>
      <form onSubmit={submit} className="mt-5 max-w-lg space-y-4"><label className="block text-sm font-medium">Account email<input type="email" required autoComplete="email" maxLength={254} value={email} disabled={busy || sent} onChange={event => setEmail(event.target.value)} className={input} /></label>
        {sent && <label className="block text-sm font-medium">Sign-in code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" maxLength={10} value={code} onChange={event => setCode(event.target.value)} className={input} /></label>}
        <div className="flex flex-wrap gap-3"><button type="submit" disabled={busy} className={action}>{busy ? 'Please wait…' : sent ? 'Verify sign-in code' : 'Send sign-in code'}</button>{sent && <button type="button" disabled={busy} onClick={() => { setSent(false); setCode(''); setMessage('') }} className={action}>Change email or resend</button>}</div>
      </form>
    </>}
    {error && !dialog && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}
    {message && !dialog && <p role="status" className="mt-4 text-sm text-muted">{message}</p>}
    {dialog && <Modal title={dialog === 'migration' ? 'Migrate guest data?' : 'Delete your account?'} onClose={close}>
      <p className="text-sm leading-6 text-muted">{dialog === 'migration' ? "Move this browser's cloud guest transactions, recurring rules/drafts, goals, contributions and profile into your signed-in account? Matching records are not duplicated. Conflicting IDs stop the whole transfer. An existing account profile is kept. After success, those guest records belong to the account." : 'Permanently delete your account, its local cache and unsynchronized changes, and its transactions, recurring rules/drafts, goals, contributions and profile. Other users and separate guest records are unaffected. This cannot be undone. A fresh code sent to your verified email is required.'}</p>
      <label className="mt-5 flex items-start gap-3 text-sm leading-6"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} className="mt-1" />{dialog === 'migration' ? 'I confirm moving this guest data to my account.' : 'I understand that deleting my account cannot be undone.'}</label>
      {dialog === 'deletion' && <div className="mt-4 space-y-4"><button type="button" disabled={busy} onClick={() => void run(async () => { await sendDeletionCode(); setDeletionSent(true) },'A fresh deletion code was sent to your verified email.')} className={action}>Send deletion code</button>{deletionSent && <label className="block text-sm font-medium">Deletion code<input inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={deletionCode} onChange={event => setDeletionCode(event.target.value)} className={input} /></label>}</div>}
      {message && <p role="status" className="mt-4 text-sm text-muted">{message}</p>}{error && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}
      <div className="mt-6 flex flex-wrap justify-end gap-3"><button type="button" disabled={busy} onClick={close} className={action}>Cancel</button><button type="button" disabled={busy || !acknowledged || (dialog === 'deletion' && (!deletionSent || !/^\d{6,10}$/.test(deletionCode)))} onClick={() => void run(async () => { if (dialog === 'migration') await migrateGuestData(); else await deleteAccount(deletionCode) })} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Please wait…' : dialog === 'migration' ? 'Confirm migration' : 'Delete my account'}</button></div>
    </Modal>}
  </section>
}
