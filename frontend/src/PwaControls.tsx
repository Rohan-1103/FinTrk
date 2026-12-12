import {useState} from 'react'
import {Link} from 'react-router-dom'
import Modal from './Modal'
import {activatePwaUpdate,checkPwaUpdate,installPwa,usePwa} from './pwa'

export function PwaUpdateNotice(){
  const state=usePwa(),[confirm,setConfirm]=useState(false),[acknowledged,setAcknowledged]=useState(false)
  return <>
    {state.error&&<p aria-live="polite" className="mt-3 text-sm text-muted">{state.error}</p>}
    {state.updateAvailable&&<aside aria-label="App update" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-control border border-line p-3 text-sm"><p>A FinTrk update is ready. Save or copy open drafts before reloading.</p><button className="min-h-11 rounded-control border border-line px-3 font-semibold" onClick={()=>{setAcknowledged(false);setConfirm(true)}}>Review app update</button></aside>}
    {confirm&&<Modal title="Update FinTrk?" onClose={()=>setConfirm(false)}><p className="text-sm">This reloads the app. Pending transactions saved in IndexedDB remain queued, but unfinished forms and recordings are not saved automatically. Other open tabs will not reload automatically.</p><label className="mt-4 flex gap-2 text-sm"><input type="checkbox" checked={acknowledged} onChange={event=>setAcknowledged(event.target.checked)}/>I have saved or copied my open drafts.</label><div className="mt-4 flex gap-3"><button className="min-h-11 rounded-control border border-line px-3" onClick={()=>setConfirm(false)}>Later</button><button className="min-h-11 rounded-control bg-primary px-3 text-white disabled:opacity-50" disabled={!acknowledged} onClick={activatePwaUpdate}>Reload and update</button></div></Modal>}
  </>
}
export function PwaSettings(){
  const state=usePwa()
  return <section aria-labelledby="pwa-title" className="mt-8 rounded-card border border-line bg-surface p-5 sm:p-6"><h2 id="pwa-title" className="text-lg font-semibold">Install FinTrk</h2><p className="mt-3 text-sm text-muted">{state.installed?'FinTrk is running as an installed app.':state.installAvailable?'Install FinTrk for a standalone app window.':'In Android Chrome, open the browser menu and choose Install app or Add to Home screen. On desktop Chrome or Edge, use the address-bar install icon or browser menu. Installation availability depends on your browser.'}</p><div className="mt-3 flex flex-wrap gap-3">{state.installAvailable&&<button className="min-h-11 rounded-control bg-primary px-3 text-sm font-semibold text-white" onClick={()=>void installPwa()}>Install app</button>}<button className="min-h-11 rounded-control border border-line px-3 text-sm" onClick={()=>void checkPwaUpdate()}>Check for app update</button><Link to="/offline.html" reloadDocument className="inline-flex min-h-11 items-center rounded-control border border-line px-3 text-sm">Offline help</Link></div><p className="mt-3 text-xs text-muted">{state.ready?'Offline app shell saved on this browser.':'The first offline load needs a successful online visit and service worker installation.'} Financial data uses the separate account-scoped IndexedDB cache. The service worker caches only the app shell and static assets.</p></section>
}
