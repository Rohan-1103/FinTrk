type RecognitionResult={isFinal:boolean;0:{transcript:string}}
export type LocalRecognition={
 processLocally:boolean;lang:string;continuous:boolean;interimResults:boolean
 onstart:(()=>void)|null;onend:(()=>void)|null;onerror:((event:{error:string})=>void)|null
 onresult:((event:{resultIndex:number;results:ArrayLike<RecognitionResult>})=>void)|null
 start:()=>void;abort:()=>void
}
type RecognitionConstructor={new():LocalRecognition;available?:(options:{langs:string[];processLocally:true})=>Promise<string>}
export type WakeState={phase:'off'|'checking'|'listening'|'unavailable';message:string}
const offMessage='Wake listening is off. Use the microphone button at any time.'

export class ForegroundWakeListener{
 private generation=0
 private recognition:LocalRecognition|null=null
 private disposed=false
 private readonly foreground=()=>document.visibilityState==='visible'&&document.hasFocus()
 private readonly interrupt=()=>this.stop('Wake listening stopped. Enable it again while this page is active.')
 private readonly visibility=()=>{if(document.visibilityState!=='visible')this.interrupt()}
 constructor(private readonly changed:(state:WakeState)=>void,private readonly detected:()=>void){
  document.addEventListener('visibilitychange',this.visibility)
  window.addEventListener('blur',this.interrupt)
  window.addEventListener('pagehide',this.interrupt)
  window.addEventListener('fintrk:stop-microphone',this.interrupt)
 }
 private publish(phase:WakeState['phase'],message:string){if(!this.disposed)this.changed({phase,message})}
 stop(message=offMessage){
  this.generation++
  const recognition=this.recognition;this.recognition=null
  if(recognition){recognition.onstart=recognition.onend=recognition.onerror=recognition.onresult=null;try{recognition.abort()}catch{/* Already stopped. */}}
  this.publish('off',message)
 }
 async start(){
  this.stop();const token=this.generation
  if(!this.foreground()){this.publish('unavailable','Keep this page visible and focused before enabling wake listening.');return}
  const browser=window as Window&{SpeechRecognition?:RecognitionConstructor;webkitSpeechRecognition?:RecognitionConstructor}
  const Constructor=browser.SpeechRecognition??browser.webkitSpeechRecognition
  if(!Constructor?.available||!navigator.mediaDevices?.getUserMedia){this.publish('unavailable','On-device wake detection is unavailable in this browser. Use the microphone button.');return}
  this.publish('checking','Checking the on-device English speech pack. No cloud wake detection is used.')
  try{
   const recognition=new Constructor()
   if(!('processLocally' in recognition)){this.publish('unavailable','This browser cannot require on-device speech detection. Use the microphone button.');return}
   recognition.processLocally=true
   if(await Constructor.available({langs:['en-US'],processLocally:true})!=='available'){
    if(token===this.generation)this.publish('unavailable','An installed on-device English speech pack is required. This experiment will not fall back to a cloud recognizer. Use the microphone button.')
    return
   }
   if(token!==this.generation||!this.foreground()||this.disposed)return
   this.publish('checking','Waiting for microphone permission. Stop listening cancels this request locally.')
   // Request explicit microphone permission, then release this permission probe.
   // The recognizer owns its capture and is always aborted on stop or suspension.
   const stream=await navigator.mediaDevices.getUserMedia({audio:true})
   stream.getTracks().forEach(track=>track.stop())
   if(token!==this.generation||!this.foreground()||this.disposed)return
   this.recognition=recognition
   recognition.lang='en-US';recognition.continuous=true;recognition.interimResults=false
   recognition.onstart=()=>{if(token===this.generation&&this.foreground())this.publish('listening','Listening on-device for “Hey FinTrack”. Keep this page open and active.');else this.stop()}
   recognition.onend=()=>{if(token===this.generation)this.stop('The browser ended wake listening. Enable it again, or use the microphone button.')}
   recognition.onerror=()=>{if(token===this.generation){this.stop();this.publish('unavailable','On-device wake listening stopped or microphone access failed. Use the microphone button; cloud detection was not enabled.')}}
   recognition.onresult=event=>{
    if(token!==this.generation||!this.foreground())return
    for(let index=event.resultIndex;index<event.results.length;index++){
     const result=event.results[index]
     if(result.isFinal&&/^hey\s+fin\s*track[.!?]?$/i.test(result[0].transcript.trim())){
      this.stop('Wake phrase detected. Listening stopped.');this.detected();return
     }
    }
   }
   // Setting an unknown JS property alone is insufficient: both the property
   // and the local availability API above must exist before capture can start.
   recognition.start()
  }catch{
   if(token===this.generation){this.stop();this.publish('unavailable','Wake listening could not start. Check microphone permission and on-device support, or use the microphone button.')}
  }
 }
 dispose(){
  this.stop();this.disposed=true
  document.removeEventListener('visibilitychange',this.visibility)
  window.removeEventListener('blur',this.interrupt)
  window.removeEventListener('pagehide',this.interrupt)
  window.removeEventListener('fintrk:stop-microphone',this.interrupt)
 }
}
