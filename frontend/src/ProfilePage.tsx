import {t} from './i18n'
import {ZodError} from 'zod'
import ForegroundWakeControl from './ForegroundWakeControl'
import PersonalizationFields from './PersonalizationFields'
import {useOutletContext} from 'react-router-dom'
import type {AssistantContext} from './ApplicationLayout'
import {PwaSettings} from './PwaControls'
import GoogleSheetsSettings from './GoogleSheetsSettings'
import {Link} from 'react-router-dom'
import AlertSettings from './AlertSettings'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { getAssistantAvailability } from './api'
import Modal from './Modal'
import AccountPanel from './AccountPanel'
import { useAuthentication } from './authentication'
import { defaultPreferences, loadAppearance, loadPreferences, resetGuestData, refreshPreferences, profileIsLoading, savePreferences, saveAppearancePreference, subscribeToPreferences, voiceLanguages, type Preferences } from './preferences'

const card = 'min-w-0 rounded-card border border-line bg-surface p-5 sm:p-6'
const input = 'mt-2 min-h-11 w-full rounded-control border border-line bg-surface px-3 text-sm'
function readPreferences() {
  try { return { value: loadPreferences(), error: '' } }
  catch { let appearance=defaultPreferences.appearance;try{appearance=loadAppearance()}catch{/* The appearance provider also handles unavailable browser storage. */}return { value: { ...defaultPreferences,appearance }, error: profileIsLoading() ? 'Loading profile…' : 'Unable to read preferences. Retry loading the profile or reset guest data to try again.' } }
}

export default function ProfilePage() {
  const assistant=useOutletContext<AssistantContext|null>()
  const [alertVersion,setAlertVersion]=useState(0)
  const authentication = useAuthentication()
  const [stored, setStored] = useState(readPreferences)
  const [draft, setDraft] = useState<Preferences>(stored.value)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [microphone, setMicrophone] = useState('Checking permission information…')
  const [ai, setAi] = useState('Checking backend configuration…')
  const pending = useRef(false)
  const editedFields=useRef(new Set<keyof Preferences>())
  const [busy,setBusy] = useState(false)
  const closeReset = useCallback(() => { if (pending.current) return; setConfirmReset(false); setAcknowledged(false); setError('') }, [])

  useEffect(() => subscribeToPreferences(() => {
    const next = readPreferences()
    setStored(next); setDraft(previous=>({...next.value,...Object.fromEntries([...editedFields.current].map(field=>[field,previous[field]]))}))
  }), [])

  useEffect(() => {
    let live = true
    let permission: PermissionStatus | undefined
    const update = () => {
      if (live && permission) setMicrophone(({ granted: 'Allowed', denied: 'Blocked — change permission in your browser site settings.', prompt: 'Not yet granted — your browser will ask when you start recording.' })[permission.state])
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') setMicrophone('Recording is unsupported in this browser. You can type commands instead.')
    else if (!navigator.permissions?.query) setMicrophone('Permission information is unavailable. Your browser will ask when you start recording.')
    else void navigator.permissions.query({ name: 'microphone' as PermissionName }).then(result => {
      if (!live) return
      permission = result; update(); permission.addEventListener('change', update)
    }).catch(() => { if (live) setMicrophone('Permission information is unavailable. Check your browser site settings or start recording.') })
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 10_000)
    void getAssistantAvailability(controller.signal).then(result => {
      if (live) setAi(result.configured ? 'Groq is configured for transcription and AI interpretation. Provider availability is checked when you use it.' : 'Groq is not configured. Voice transcription is unavailable; text commands use the limited deterministic parser.')
    }).catch(() => { if (live) setAi('Backend unavailable or status unknown. AI availability could not be checked.') }).finally(() => window.clearTimeout(timeout))
    return () => { live = false; window.clearTimeout(timeout); controller.abort(); permission?.removeEventListener('change', update) }
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault(); if (pending.current) return; setMessage(''); setError(''); pending.current = true; setBusy(true)
    try { const saved = await savePreferences(draft); editedFields.current.clear(); setDraft(saved); setMessage('Preferences saved.') }
    catch(failure) { setError(failure instanceof ZodError?`Unable to save preferences. ${failure.issues[0]?.message??'Check the preference fields.'}`:'Unable to save preferences. Please try again. Your changes are still in the form.') }
    finally { pending.current = false; setBusy(false) }
  }
  async function reset() {
    if (!acknowledged || pending.current) return
    pending.current = true; setBusy(true)
    try { await resetGuestData(true); setAlertVersion(value=>value+1); editedFields.current.clear(); pending.current = false; closeReset(); setMessage('FinTrk guest data has been reset.'); setStored(readPreferences()); setDraft({ ...defaultPreferences }) }
    catch { setError('Reset could not finish. Some FinTrk data may remain. Please try again.'); setMessage('') }
    finally { pending.current = false; setBusy(false) }
  }

  return <main className="py-10 sm:py-14">
    <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">{t("Make FinTrk yours")}</p>
    <h1 className="text-3xl font-semibold tracking-tight">{t("Profile")}</h1>

    <AccountPanel />
    <PwaSettings/>
    {assistant&&<ForegroundWakeControl onWake={assistant.openWakeAssistant}/>}
    {message && <p role="status" className="mt-5 text-sm text-success">{t(message)}</p>}
    {stored.error && <div className="mt-5"><p role={profileIsLoading() ? 'status' : 'alert'} className="text-sm text-error">{stored.error}</p><button type="button" onClick={() => void refreshPreferences().catch(() => undefined)} className="min-h-11 text-sm font-semibold text-primary">{t("Retry loading profile")}</button></div>}
    {error && !confirmReset && <p role="alert" className="mt-5 text-sm text-error">{error}</p>}
    <div className="mt-8 grid items-start gap-5 lg:grid-cols-2">
      <section className={card} aria-labelledby="preferences-title"><h2 id="preferences-title" className="text-lg font-semibold">{t("Preferences")}</h2>
        <form onSubmit={save} className="mt-5 space-y-5">
          <label className="block text-sm font-medium">{t("Display name")}<input disabled={busy || Boolean(stored.error)} autoComplete="nickname" maxLength={80} value={draft.displayName} onChange={event => { editedFields.current.add('displayName'); setDraft({ ...draft, displayName: event.target.value }) }} className={input} /></label>
          <label className="block text-sm font-medium">{t("Preferred voice language")}<select disabled={busy || Boolean(stored.error)} value={draft.voiceLanguage} onChange={event => { editedFields.current.add('voiceLanguage'); setDraft({ ...draft, voiceLanguage: event.target.value as Preferences['voiceLanguage'] }) }} className={input}>{voiceLanguages.map(language => <option key={language} value={language}>{t(language)}</option>)}</select></label>

          <label className="block text-sm font-medium">{t("Appearance")}<select disabled={busy} value={draft.appearance} onChange={event => {const appearance=event.target.value as Preferences['appearance'];editedFields.current.add('appearance');setDraft({...draft,appearance});setError('');void saveAppearancePreference(appearance).then(()=>setMessage('Appearance saved.')).catch(()=>setError('Appearance is applied on this browser but could not be synchronized. Retry Save preferences.'))}} className={input}><option value="light">{t("Light")}</option><option value="dark">{t("Dark")}</option><option value="system">{t("System")}</option></select></label>
          <p className="text-xs text-muted">{t("System follows your device's light or dark appearance.")}</p>
          <PersonalizationFields value={draft.personalization} disabled={busy||Boolean(stored.error)} onChange={personalization=>{editedFields.current.add('personalization');setDraft(previous=>({...previous,personalization}))}}/>
          <button disabled={Boolean(stored.error) || busy} type="submit" className="min-h-11 rounded-control bg-primary px-5 text-sm font-semibold text-white disabled:opacity-50">{t("Save preferences")}</button>
        </form>
      </section>
      <section className={card} aria-labelledby="reports-title"><h2 id="reports-title" className="text-lg font-semibold">{t("Reports and Export")}</h2><p className="mt-3 text-sm leading-6 text-muted">{t("Preview monthly, yearly or custom financial summaries, download confirmed CSV exports, or print a report.")}</p><Link to="/reports" className="mt-4 inline-flex min-h-11 items-center rounded-full border border-line px-4 text-sm font-semibold text-primary">{t("Open Reports and Export")}</Link></section>
      <GoogleSheetsSettings/>
      <AlertSettings key={alertVersion}/>
      <section className={card} aria-labelledby="information-title"><h2 id="information-title" className="text-lg font-semibold">{t("App information")}</h2><dl className="mt-5 space-y-5 text-sm leading-6">
        <div><dt className="font-semibold">{t("Currency")}</dt><dd className="text-muted">{t("Indian Rupee (INR · ₹). Amounts are stored in integer paise. Reporting dates use Asia/Kolkata.")}</dd></div>
        <div><dt className="font-semibold">{t("Microphone permission")}</dt><dd className="text-muted">{microphone}</dd><dd className="mt-1 text-xs text-muted">{t("Opening Profile does not request microphone access. Use the microphone button to record.")}</dd></div>
        <div><dt className="font-semibold">{t("AI availability")}</dt><dd className="text-muted">{ai}</dd></div>
      </dl></section>
      <section className={card} aria-labelledby="privacy-title"><h2 id="privacy-title" className="text-lg font-semibold">{t("Privacy")}</h2><div className="mt-4 space-y-3 text-sm leading-6 text-muted">
        <p>{t("Storage: confirmed financial records, goals, recurring rules, notifications and preferences are stored in FinTrk’s configured database. Cloud mode uses Supabase with owner-scoped policies; local development can use SQLite. Financial data is not stored in the service worker cache.")}</p>
        <p>{t("Offline storage: this browser can keep account-scoped confirmed records, essential preferences and pending operations in IndexedDB. Signing out locks the local account copy until online sign-in; pending changes are preserved. This cache is not encrypted by FinTrk. A shared or compromised device can expose browser storage; protect your device and clear site data when appropriate.")}</p>
        <p>{t("Audio and AI: recordings and transcripts are held temporarily in memory for playback, transcription and short-lived assistant context; FinTrk does not persist or log production recordings or transcripts. Context normally expires after five minutes of inactivity, with a server-configured maximum of thirty minutes. Microphone resources are released when recording stops or the assistant closes.")}</p>
        <p>{t("External processing: recorded audio and commands that need language understanding are sent to Groq. Only relevant short-lived context is included, never your complete financial history. Groq’s published policy allows limited reliability/abuse retention and usage metadata. FinTrk has not verified a zero-retention setting for this project and cannot promise deletion from external provider systems.")}</p>
        <p>{t("Retention: confirmed records remain until you delete them or your account. Recently deleted transactions can be restored for thirty days and may remain in database storage until account deletion or administrative cleanup. Pending operations remain on this browser until synchronized, explicitly discarded or removed with account deletion. Numeric AI usage metadata is pruned to seven days on accounting updates; older entries can remain until the next update. Usage contains no commands or recordings.")}</p>
        <p>{t("Account deletion: fresh email verification and confirmation remove the account and associated transactions, goals, contributions, recurring records, notifications, preferences and stored Google authorization. Account owner/request linkage is removed from AI usage, while unlinked model, timing and numeric quota metadata follows the usage-retention policy. The current browser’s financial cache is erased, with only a nonfinancial account-ID tombstone retained to block delayed writes; clearing site data removes that marker. Other offline devices must reconnect before receiving session revocation, and their local copies may require clearing site data. Provider backups follow their own retention policies.")}</p>
        <p>{t("Exports and Google access: Google Sheets export requires separate authorization. FinTrk attempts to revoke its stored grant after successful account deletion and warns if revocation cannot be confirmed. User-owned exported spreadsheets, printed reports and downloaded files remain outside FinTrk after deletion. Delete those copies and remove remaining Google access yourself when needed.")}</p>
        <p>{t("Guest access uses a browser-specific HttpOnly cookie. Clearing it can lose access to guest records. Reset Guest Data removes the current guest’s application data and local legacy copies; it does not revoke browser microphone permission or remove external copies or provider backups.")}</p>
        <p className="flex flex-wrap gap-x-4 gap-y-2"><a className="underline" href="https://console.groq.com/docs/your-data" target="_blank" rel="noopener noreferrer">Groq data policy</a><a className="underline" href="https://supabase.com/docs/guides/platform/backups" target="_blank" rel="noopener noreferrer">Supabase backups</a><a className="underline" href="https://policies.google.com/technologies/retention" target="_blank" rel="noopener noreferrer">Google retention policy</a></p>
      </div></section>
      {!authentication.user && <section className={card} aria-labelledby="reset-title"><h2 id="reset-title" className="text-lg font-semibold">{t("Guest data")}</h2><p className="mt-3 text-sm leading-6 text-muted">{t("Delete this guest's transactions, goals, contributions and profile from the backend, plus FinTrk's local data and appearance preference on this browser. Other guests are unaffected. This cannot be undone.")}</p><button type="button" onClick={() => { setMessage(''); setError(''); setConfirmReset(true) }} className="mt-5 min-h-11 rounded-control border border-error px-4 text-sm font-semibold text-error">{t("Reset Guest Data")}</button></section>}
    </div>
    {confirmReset && <Modal title={t("Reset FinTrk guest data?")} onClose={closeReset}><p className="text-sm leading-6 text-muted">{t("This permanently deletes your current guest's transactions, goals, contributions and profile from the backend and clears FinTrk's local data on this browser. Other guests and applications are unaffected. No cloud account is deleted.")}</p><label className="mt-5 flex items-start gap-3 text-sm leading-6"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} className="mt-1" />{t("I understand that this cannot be undone.")}</label>{error && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}<div className="mt-6 flex flex-wrap justify-end gap-3"><button type="button" onClick={closeReset} className="min-h-11 rounded-control border border-line px-4 text-sm">{t("Cancel")}</button><button type="button" disabled={!acknowledged || busy} onClick={reset} className="min-h-11 rounded-control bg-error px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? t("Resetting…") : t("Confirm reset")}</button></div></Modal>}
  </main>
}
