import {useEffect,useRef,useState} from 'react'
import {ForegroundWakeListener,type WakeState} from './foregroundWake'

export default function ForegroundWakeControl({onWake}:{onWake:()=>void}){
 const listener=useRef<ForegroundWakeListener|null>(null)
 const [state,setState]=useState<WakeState>({phase:'off',message:'Wake listening is off. Use the microphone button at any time.'})
 useEffect(()=>{const current=new ForegroundWakeListener(setState,onWake);listener.current=current;return()=>{listener.current=null;current.dispose()}},[onWake])
 const active=state.phase==='checking'||state.phase==='listening'
 return <section aria-label="Foreground wake phrase" className="mt-3 rounded-control border border-line p-3 text-sm">
  <div className="flex flex-wrap items-center justify-between gap-3"><p aria-live="polite"><span aria-hidden="true">{state.phase==='listening'?'● ':''}</span>{state.message}</p>{active&&<button className="min-h-11 shrink-0 rounded-control border border-line px-3 font-semibold" onClick={()=>listener.current?.stop()}>Stop listening</button>}</div>
  <details className="mt-2"><summary>Experimental “Hey FinTrack” wake phrase</summary><p className="mt-2 text-muted">Optional, on-device and foreground only. Say the phrase on its own. It opens the assistant without starting a recording or sending wake audio to a server. You then press Start recording or type. Accuracy varies; use the microphone button if detection fails. Listening stops when this page loses focus, is hidden, closes or the browser ends capture. It never resumes automatically. Closed or suspended apps cannot reliably detect the phrase.</p><button className="mt-3 min-h-11 rounded-control border border-line px-3 font-semibold disabled:opacity-50" disabled={active} onClick={()=>void listener.current?.start()}>Enable foreground listening</button></details>
 </section>
}
