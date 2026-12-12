import {useSyncExternalStore} from 'react'

type InstallPrompt=Event&{prompt:()=>Promise<void>;userChoice:Promise<{outcome:'accepted'|'dismissed'}>}
type PwaState={ready:boolean;updateAvailable:boolean;installAvailable:boolean;installed:boolean;error:string}
let state:PwaState={ready:false,updateAvailable:false,installAvailable:false,installed:false,error:''}
const listeners=new Set<()=>void>()
let registration:ServiceWorkerRegistration|undefined
let prompt:InstallPrompt|undefined
let started=false,acceptedUpdate=false
const publish=(patch:Partial<PwaState>)=>{state={...state,...patch};listeners.forEach(listener=>listener())}
export const usePwa=()=>useSyncExternalStore(listener=>{listeners.add(listener);return()=>{listeners.delete(listener)}},()=>state)
export const getPwaState=()=>state
export async function installPwa(){
  if(!prompt)return
  const request=prompt;prompt=undefined;publish({installAvailable:false,error:''})
  try{await request.prompt();await request.userChoice}catch{publish({error:'Installation could not start. Use your browser’s Install app or Add to Home screen menu.'})}
}
export function activatePwaUpdate(){
  if(!registration?.waiting)return
  acceptedUpdate=true
  window.dispatchEvent(new Event('fintrk:stop-microphone'))
  registration.waiting.postMessage({type:'ACTIVATE_UPDATE'})
}
export async function checkPwaUpdate(){
  try{await registration?.update()}catch{publish({error:'Unable to check for an update. Reconnect and try again.'})}
}
export async function registerPwa(){
  if(started)return
  started=true
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();prompt=event as InstallPrompt;publish({installAvailable:true})})
  window.addEventListener('appinstalled',()=>{prompt=undefined;publish({installed:true,installAvailable:false})})
  publish({installed:window.matchMedia?.('(display-mode: standalone)').matches===true||(navigator as Navigator&{standalone?:boolean}).standalone===true})
  if(!('serviceWorker' in navigator)){publish({error:'Offline app installation is unavailable in this browser. Manual entry remains available while connected.'});return}
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    publish({ready:true})
    // Never reload another tab automatically: its open drafts may be unsaved.
    if(acceptedUpdate)window.location.reload()
    else if(registration?.active&&state.ready)publish({updateAvailable:false})
  })
  try{
    registration=await navigator.serviceWorker.register('/offline-worker.js',{updateViaCache:'none'})
    const inspect=()=>publish({ready:Boolean(navigator.serviceWorker.controller),updateAvailable:Boolean(registration?.waiting&&navigator.serviceWorker.controller),error:''})
    inspect()
    registration.addEventListener('updatefound',()=>{const worker=registration?.installing;worker?.addEventListener('statechange',inspect)})
    void navigator.serviceWorker.ready.then(inspect)
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void checkPwaUpdate()})
  }catch{publish({error:'The offline app shell could not be saved. Keep this tab open, reconnect and reload to retry. Pending IndexedDB changes remain separate.'})}
}
