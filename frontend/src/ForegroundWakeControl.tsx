import {t} from './i18n'
import {useEffect,useRef,useState} from 'react'
import {ForegroundWakeListener,type WakeState} from './foregroundWake'

export default function ForegroundWakeControl({onWake}:{onWake:()=>void}){
 const listener=useRef<ForegroundWakeListener|null>(null)
 const [state,setState]=useState<WakeState>({phase:'off',message:'Wake listening is off.'})
 useEffect(()=>{const current=new ForegroundWakeListener(setState,onWake);listener.current=current;return()=>{listener.current=null;current.dispose()}},[onWake])
 const active=state.phase==='checking'||state.phase==='listening'||state.phase==='installing'
 return <section aria-label={t("Foreground wake phrase")} className="mt-3 rounded-control border border-line p-3 text-sm">
  <div className="flex flex-wrap items-center justify-between gap-3"><p aria-live="polite"><span aria-hidden="true">{state.phase==='listening'?'● ':''}</span>{state.message}</p>{active&&<button className="min-h-11 shrink-0 rounded-control border border-line px-3 font-semibold" onClick={()=>listener.current?.stop()}>{t("Stop listening")}</button>}</div>
  <details className="mt-2"><summary>{t("Experimental “Hey FinTrack” wake phrase")}</summary><p className="mt-2 text-muted">{t("Say “Hey FinTrack” on its own while this page is active. Audio stays on-device. A match opens the assistant with recording paused. Listening stops when you leave this page; closed or suspended apps cannot detect the phrase.")}</p>{state.phase==='needs-model'&&<button className="mt-3 mr-3 min-h-11 rounded-control border border-line px-3 font-semibold" onClick={()=>void listener.current?.installLanguagePack()}>{t("Download English speech pack")}</button>}<button className="mt-3 min-h-11 rounded-control border border-line px-3 font-semibold disabled:opacity-50" disabled={active} onClick={()=>void listener.current?.start()}>{t("Enable foreground listening")}</button></details>
 </section>
}
