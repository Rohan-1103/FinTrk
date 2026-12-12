type RecognitionResult={isFinal:boolean;0:{transcript:string}}
export type LocalRecognition={
 processLocally:boolean;lang:string;continuous:boolean;interimResults:boolean
 onstart:(()=>void)|null;onend:(()=>void)|null;onerror:((event:{error:string})=>void)|null
 onresult:((event:{resultIndex:number;results:ArrayLike<RecognitionResult>})=>void)|null
 start:()=>void;abort:()=>void
}
type RecognitionOptions={langs:string[];processLocally:true}
type RecognitionConstructor={new():LocalRecognition;available?:(options:RecognitionOptions)=>Promise<string>;install?:(options:RecognitionOptions)=>Promise<boolean>}
export type WakeState={phase:'off'|'checking'|'listening'|'needs-model'|'installing'|'unavailable';message:string}
const offMessage='Wake listening is off.'
const options:RecognitionOptions={langs:['en-US'],processLocally:true}
const constructor=()=>{const browser=window as Window&{SpeechRecognition?:RecognitionConstructor;webkitSpeechRecognition?:RecognitionConstructor};return browser.SpeechRecognition??browser.webkitSpeechRecognition}

export class ForegroundWakeListener{
 private generation=0
 private recognition:LocalRecognition|null=null
 private disposed=false
 private enabled=false
 private permissionPending=false
 private phase:WakeState['phase']='off'
 private restartTimer:number|undefined
 private startTimer:number|undefined
 private cancelFocus:(()=>void)|undefined
 private readonly foreground=()=>document.visibilityState==='visible'&&document.hasFocus()
 // Browser permission prompts can blur the document. There is no active wake
 // capture at this stage; resume setup only after permission AND focus return.
 private readonly blur=()=>{if(!this.permissionPending&&this.phase!=='installing')this.interrupt()}
 private readonly interrupt=()=>this.stop('Wake listening stopped. Enable it again while this page is active.')
 private readonly visibility=()=>{if(document.visibilityState!=='visible')this.interrupt()}
 constructor(private readonly changed:(state:WakeState)=>void,private readonly detected:()=>void){
  document.addEventListener('visibilitychange',this.visibility)
  window.addEventListener('blur',this.blur)
  window.addEventListener('pagehide',this.interrupt)
  window.addEventListener('fintrk:stop-microphone',this.interrupt)
 }
 private publish(phase:WakeState['phase'],message:string){this.phase=phase;if(!this.disposed)this.changed({phase,message})}
 stop(message=offMessage){
  this.generation++;this.enabled=false;this.permissionPending=false
  window.clearTimeout(this.restartTimer);window.clearTimeout(this.startTimer);this.cancelFocus?.();this.cancelFocus=undefined
  const recognition=this.recognition;this.recognition=null
  if(recognition){recognition.onstart=recognition.onend=recognition.onerror=recognition.onresult=null;try{recognition.abort()}catch{/* Already stopped. */}}
  this.publish('off',message)
 }
 private waitForForeground(token:number):Promise<boolean>{
  if(this.foreground())return Promise.resolve(true)
  this.publish('checking','Microphone allowed. Return focus to this page to start listening.')
  return new Promise(resolve=>{
   let timeout:number,interval:number
   const finish=(ready:boolean)=>{window.clearTimeout(timeout);window.clearInterval(interval);window.removeEventListener('focus',check);this.cancelFocus=undefined;resolve(ready)}
   const check=()=>{if(token!==this.generation||this.disposed)finish(false);else if(this.foreground())finish(true)}
   this.cancelFocus=()=>finish(false)
   window.addEventListener('focus',check);interval=window.setInterval(check,50)
   timeout=window.setTimeout(()=>finish(false),10000)
  })
 }
 async installLanguagePack(){
  this.stop();const token=this.generation,Constructor=constructor()
  if(!Constructor?.install){this.publish('unavailable','This browser cannot install on-device speech packs. Use the microphone button.');return}
  this.publish('installing','Installing the browser’s English speech pack. Wake listening has not started.')
  try{
   // Called directly from the download button, preserving the transient gesture
   // required by the native installation API. No microphone audio is uploaded.
   const installed=await Constructor.install(options)
   if(token!==this.generation||this.disposed)return
   this.publish(installed?'off':'needs-model',installed?'English speech pack ready. Enable foreground listening to continue.':'The English speech pack could not be installed. Reconnect and retry, or use the microphone button.')
  }catch{if(token===this.generation)this.publish('needs-model','Speech pack installation was blocked. Allow the browser download and retry, or use the microphone button.')}
 }
 async start(){
  this.stop();const token=this.generation
  if(!this.foreground()){this.publish('unavailable','Keep this page visible and focused before enabling wake listening.');return}
  const Constructor=constructor()
  if(!Constructor?.available||!navigator.mediaDevices?.getUserMedia){this.publish('unavailable','On-device wake detection is unavailable in this browser. Use the microphone button.');return}
  this.publish('checking','Checking on-device English speech support…')
  try{
   const recognition=new Constructor()
   if(!('processLocally' in recognition)){this.publish('unavailable','This browser cannot require on-device speech detection. Use the microphone button.');return}
   recognition.processLocally=true
   const availability=await Constructor.available(options)
   if(token!==this.generation||this.disposed)return
   if(availability!=='available'){
    const downloadable=['downloadable','downloading'].includes(availability)&&typeof Constructor.install==='function'
    this.publish(downloadable?'needs-model':'unavailable',downloadable?'Download the English speech pack below, then enable listening. Audio stays on-device.':'On-device English recognition is unavailable. Use the microphone button; cloud wake detection is never enabled.')
    return
   }
   if(!this.foreground()){this.publish('off','Return to this page and enable listening again.');return}
   this.permissionPending=true
   this.publish('checking','Waiting for microphone permission…')
   const stream=await navigator.mediaDevices.getUserMedia({audio:true})
   stream.getTracks().forEach(track=>track.stop())
   if(token!==this.generation||this.disposed)return
   const focused=await this.waitForForeground(token)
   if(token!==this.generation||this.disposed)return
   this.permissionPending=false
   if(!focused){this.stop('Listening did not start because this page was not focused. Enable it again.');return}
   this.recognition=recognition;this.enabled=true
   recognition.lang='en-US';recognition.continuous=true;recognition.interimResults=false
   let startedAt=0,quickEnds=0
   const begin=()=>{
    if(token!==this.generation||!this.enabled||!this.foreground())return
    try{
     startedAt=Date.now()
     recognition.start()
     if(this.phase!=='listening')this.startTimer=window.setTimeout(()=>{if(token===this.generation&&this.enabled){this.stop();this.publish('unavailable','The browser did not start recognition. Check microphone permission or use the microphone button.')}},6000)
    }catch{this.stop();this.publish('unavailable','The on-device recognizer could not restart. Enable listening again or use the microphone button.')}
   }
   recognition.onstart=()=>{
    window.clearTimeout(this.startTimer);startedAt=Date.now()
    if(token===this.generation&&this.foreground())this.publish('listening','Listening on-device for “Hey FinTrack”.')
    else this.stop()
   }
   recognition.onend=()=>{
    window.clearTimeout(this.startTimer)
    if(token!==this.generation||!this.enabled)return
    if(!this.foreground()){this.interrupt();return}
    quickEnds=Date.now()-startedAt<1500?quickEnds+1:0
    if(quickEnds>=3){this.stop();this.publish('unavailable','The browser repeatedly ended recognition. Check on-device support or use the microphone button.');return}
    this.publish('checking','Restarting foreground listening…')
    this.restartTimer=window.setTimeout(begin,300)
   }
   recognition.onerror=event=>{
    if(token!==this.generation||event.error==='no-speech')return
    this.stop()
    if(event.error==='language-not-supported'||event.error==='service-not-allowed')this.publish(Constructor.install?'needs-model':'unavailable','The browser could not activate the local English pack. Install it below or use the microphone button.')
    else this.publish('unavailable',event.error==='not-allowed'?'Microphone permission was denied. Allow microphone access in the address-bar site settings, then enable listening again.':`On-device recognition stopped (${event.error}). Enable it again or use the microphone button.`)
   }
   recognition.onresult=event=>{
    if(token!==this.generation||!this.foreground()||!this.enabled)return
    for(let index=event.resultIndex;index<event.results.length;index++){
     const result=event.results[index]
     if(result.isFinal&&/^hey[\s,]+fin[\s-]*(?:track|trk)[.!?,]*$/i.test(result[0].transcript.trim())){
      this.stop('Wake phrase detected.');this.detected();return
     }
    }
   }
   begin()
  }catch(error){
   if(token===this.generation){this.stop();this.publish('unavailable',error instanceof DOMException&&error.name==='NotAllowedError'?'Microphone permission was denied. Allow it in the browser’s site settings and try again.':'Wake listening could not start. Check microphone permission and on-device support, or use the microphone button.')}
  }
 }
 dispose(){
  this.disposed=true;this.stop()
  document.removeEventListener('visibilitychange',this.visibility)
  window.removeEventListener('blur',this.blur)
  window.removeEventListener('pagehide',this.interrupt)
  window.removeEventListener('fintrk:stop-microphone',this.interrupt)
 }
}
