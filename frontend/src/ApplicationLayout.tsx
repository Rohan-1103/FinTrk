import {getPersonalization} from './preferences'
import {t} from './i18n'
import {PwaUpdateNotice} from './PwaControls'
import SyncStatus from './SyncStatus'
import NotificationCenter from './NotificationCenter'
import {syncRecurring} from './recurringStorage'
import { useCallback, useState,useEffect } from 'react'
import { AudioLines } from 'lucide-react'
import { Outlet,useLocation } from 'react-router-dom'
import AssistantDialog from './AssistantDialog'
import BottomNavigation from './BottomNavigation'

export type AssistantContext = { openAssistant: () => void; openWakeAssistant:()=>void }

export default function ApplicationLayout() {
  const location=useLocation()
  useEffect(()=>{if(!location.hash)return;const id=location.hash.slice(1);let observer:MutationObserver|undefined;const focus=()=>{const target=document.getElementById(id);if(!target)return false;target.setAttribute('tabindex','-1');target.focus();target.scrollIntoView?.({block:'center',behavior:getPersonalization().reducedMotion==='reduce'||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});observer?.disconnect();return true};if(!focus()){observer=new MutationObserver(focus);observer.observe(document.body,{childList:true,subtree:true})}const timeout=window.setTimeout(()=>observer?.disconnect(),15000);return()=>{observer?.disconnect();window.clearTimeout(timeout)}},[location.key,location.hash])
  useEffect(()=>{const sync=()=>{void syncRecurring().catch(()=>undefined)};sync();window.addEventListener('focus',sync);window.addEventListener('online',sync);const timer=window.setInterval(sync,60000);return()=>{window.removeEventListener('focus',sync);window.removeEventListener('online',sync);window.clearInterval(timer)}},[])

  const [assistantFromWake,setAssistantFromWake]=useState(false)
  const [assistantMinimized,setAssistantMinimized]=useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [savedNotice,setSavedNotice]=useState('')
  const openAssistant = useCallback(() => {window.dispatchEvent(new Event('fintrk:stop-microphone'));setAssistantFromWake(false);setSavedNotice('');setAssistantMinimized(false);setAssistantOpen(true)}, [])
  const openWakeAssistant=useCallback(()=>{setAssistantFromWake(true);setSavedNotice('');setAssistantMinimized(false);setAssistantOpen(true)},[])
  const closeAssistant = useCallback(() => setAssistantOpen(false), [])

  return (
    <>
      <div inert={assistantOpen && !assistantMinimized}>
        <a href="#main-content" className="skip-link">{t("Skip to main content")}</a>
        <div className="application-content mx-auto max-w-6xl px-5 sm:px-8 lg:px-12">
          <header className="flex items-center justify-between gap-3 border-b border-line py-3">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 items-center justify-center rounded-control bg-primary text-white">
                <AudioLines size={21} aria-hidden="true" />
              </span>
              <span className="text-xl font-bold tracking-tight">{t("FinTrk")}</span>
            </div>
            <div className="flex items-center gap-3"><span className="hidden rounded-control border border-line px-3 py-1.5 text-xs font-medium text-muted sm:block">{t("Web prototype")}</span><NotificationCenter/><SyncStatus/></div>
          </header>
          <PwaUpdateNotice/>
          <div id="main-content" tabIndex={-1}><Outlet context={{ openAssistant,openWakeAssistant } satisfies AssistantContext} /></div>
          {savedNotice&&<p role="status" className="mb-5 rounded-control border border-line bg-surface p-4 text-sm text-success">{savedNotice}</p>}
          <footer className="border-t border-line py-5 text-xs leading-5 text-muted">{t("FinTrk · Built for everyday money moments.")}</footer>
        </div>
        <BottomNavigation onOpenAssistant={openAssistant} />
      </div>
      {assistantOpen && <AssistantDialog autoStartRecording={!assistantFromWake} onClose={closeAssistant} onSaved={count=>setSavedNotice(`Saved ${count} transaction${count===1?'':'s'} successfully.`)} minimized={assistantMinimized} onMinimizeChange={setAssistantMinimized} />}
    </>
  )
}
