import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {ForegroundWakeListener,type LocalRecognition,type WakeState} from './foregroundWake'

const instances:LocalRecognition[]=[]
const availability=vi.fn(async()=> 'available'),install=vi.fn(async()=>true),getUserMedia=vi.fn(),trackStop=vi.fn()
let listener:ForegroundWakeListener|undefined
let emitStart=true
class Recognition implements LocalRecognition{
 static available=availability
 static install=install
 processLocally=false;lang='';continuous=false;interimResults=true
 onstart:LocalRecognition['onstart']=null;onend:LocalRecognition['onend']=null;onerror:LocalRecognition['onerror']=null;onresult:LocalRecognition['onresult']=null
 start=vi.fn(()=>{if(emitStart)this.onstart?.()});abort=vi.fn()
 constructor(){instances.push(this)}
}
beforeEach(()=>{
 vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');vi.spyOn(document,'hasFocus').mockReturnValue(true)
 instances.length=0;trackStop.mockClear();availability.mockReset().mockResolvedValue('available')
 emitStart=true
 install.mockReset().mockResolvedValue(true)
 getUserMedia.mockReset().mockResolvedValue({getTracks:()=>[{stop:trackStop}]})
 vi.stubGlobal('SpeechRecognition',Recognition);vi.stubGlobal('fetch',vi.fn())
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia}})
})
afterEach(()=>{listener?.dispose();listener=undefined;vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals()})
function setup(){const changed=vi.fn<(state:WakeState)=>void>(),detected=vi.fn();listener=new ForegroundWakeListener(changed,detected);return{listener,changed,detected}}
test('never listens on construction; explicit start requires a local pack and microphone permission without network calls',async()=>{
 const {listener,changed}=setup()
 expect(getUserMedia).not.toHaveBeenCalled();expect(instances).toHaveLength(0)
 await listener.start()
 expect(availability).toHaveBeenCalledExactlyOnceWith({langs:['en-US'],processLocally:true})
 expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({audio:true});expect(trackStop).toHaveBeenCalledOnce()
 expect(instances[0].processLocally).toBe(true);expect(instances[0].continuous).toBe(true)
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'listening'}));expect(fetch).not.toHaveBeenCalled()
})
test('missing on-device support or a missing language pack never falls back to remote recognition',async()=>{
 const {listener,changed}=setup();availability.mockResolvedValueOnce('downloadable')
 await listener.start();expect(getUserMedia).not.toHaveBeenCalled();expect(instances[0].start).not.toHaveBeenCalled()
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'needs-model'}))
 expect(install).not.toHaveBeenCalled()
 await listener.installLanguagePack()
 expect(install).toHaveBeenCalledExactlyOnceWith({langs:['en-US'],processLocally:true})
 expect(getUserMedia).not.toHaveBeenCalled()
 await listener.start();expect(instances[1].start).toHaveBeenCalledOnce()
 listener.stop()
 vi.stubGlobal('SpeechRecognition',undefined);await listener.start();expect(getUserMedia).toHaveBeenCalledTimes(1);expect(fetch).not.toHaveBeenCalled()
})
test('only an isolated final Hey FinTrack opens the assistant once and aborts listening first',async()=>{
 const {listener,detected}=setup();await listener.start();const recognition=instances[0]
 const result=recognition.onresult!
 result({resultIndex:0,results:[{isFinal:false,0:{transcript:'Hey FinTrack'}}]})
 result({resultIndex:0,results:[{isFinal:true,0:{transcript:'I mentioned Hey FinTrack yesterday'}}]})
 expect(detected).not.toHaveBeenCalled()
 result({resultIndex:0,results:[{isFinal:true,0:{transcript:'Hey FinTrack!'}}]})
 expect(recognition.abort).toHaveBeenCalledOnce();expect(detected).toHaveBeenCalledOnce();expect(recognition.onresult).toBeNull()
 result({resultIndex:0,results:[{isFinal:true,0:{transcript:'Hey FinTrack'}}]});expect(detected).toHaveBeenCalledOnce()
})
test.each(['blur','pagehide','fintrk:stop-microphone'])('%s stops capture immediately and never restarts on focus',async(event)=>{
 const {listener,changed}=setup();await listener.start();window.dispatchEvent(new Event(event));window.dispatchEvent(new Event('focus'))
 expect(instances[0].abort).toHaveBeenCalledOnce();expect(instances[0].start).toHaveBeenCalledOnce()
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'off'}))
})
test('hidden/suspended pages stop and cannot enable listening',async()=>{
 const {listener,changed}=setup();await listener.start();vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden')
 document.dispatchEvent(new Event('visibilitychange'));expect(instances[0].abort).toHaveBeenCalledOnce()
 await listener.start();expect(getUserMedia).toHaveBeenCalledTimes(1);expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable'}))
})
test('stop while permission is pending releases every late microphone track without starting recognition',async()=>{
 let grant!:(stream:unknown)=>void;getUserMedia.mockImplementationOnce(()=>new Promise(resolve=>grant=resolve))
 const {listener}=setup(),starting=listener.start();await vi.waitFor(()=>expect(getUserMedia).toHaveBeenCalledOnce())
 listener.stop();grant({getTracks:()=>[{stop:trackStop},{stop:trackStop}]});await starting
 expect(trackStop).toHaveBeenCalledTimes(2);expect(instances[0].start).not.toHaveBeenCalled()
})
test('silence termination restarts only while enabled in the foreground and disposal cancels restart',async()=>{
 vi.useFakeTimers()
 const {listener,changed}=setup();await listener.start();const recognition=instances[0]
 recognition.onend!();await vi.advanceTimersByTimeAsync(300);expect(recognition.start).toHaveBeenCalledTimes(2)
 recognition.onend!();listener.dispose();await vi.advanceTimersByTimeAsync(1000)
 expect(recognition.start).toHaveBeenCalledTimes(2);expect(recognition.abort).toHaveBeenCalledOnce()
 changed.mockClear();window.dispatchEvent(new Event('blur'));expect(changed).not.toHaveBeenCalled()
})

test('permission-dialog blur waits for foreground focus instead of cancelling startup',async()=>{
 let grant!:(stream:unknown)=>void;getUserMedia.mockImplementationOnce(()=>new Promise(resolve=>grant=resolve))
 const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true)
 const {listener,changed}=setup(),starting=listener.start()
 await vi.waitFor(()=>expect(getUserMedia).toHaveBeenCalledOnce())
 focused.mockReturnValue(false);window.dispatchEvent(new Event('blur'))
 grant({getTracks:()=>[{stop:trackStop}]});await vi.waitFor(()=>expect(trackStop).toHaveBeenCalledOnce())
 expect(instances[0].start).not.toHaveBeenCalled()
 focused.mockReturnValue(true);window.dispatchEvent(new Event('focus'));await starting
 expect(instances[0].start).toHaveBeenCalledOnce();expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'listening'}))
})

test('repeated immediate browser termination stops with an actionable error',async()=>{
 vi.useFakeTimers();const {listener,changed}=setup();await listener.start()
 for(let i=0;i<3;i++){instances[0].onend!();await vi.advanceTimersByTimeAsync(300)}
 expect(instances[0].start).toHaveBeenCalledTimes(3)
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable',message:expect.stringContaining('repeatedly ended')}))
})

test('a browser that never emits start cannot leave the UI checking indefinitely',async()=>{
 vi.useFakeTimers();emitStart=false
 const {listener,changed}=setup();await listener.start()
 await vi.advanceTimersByTimeAsync(6000)
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable',message:expect.stringContaining('did not start')}))
 expect(instances[0].abort).toHaveBeenCalledOnce()
})

test('repeated endings before the browser emits start also stop instead of retrying forever',async()=>{
 vi.useFakeTimers();emitStart=false
 const {listener,changed}=setup();await listener.start()
 for(let i=0;i<3;i++){instances[0].onend!();await vi.advanceTimersByTimeAsync(300)}
 expect(instances[0].start).toHaveBeenCalledTimes(3)
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable'}))
})

test.each(['Hey FinTrk','Hey Fin Track','Hey, FinTrack!'])('accepts the final wake phrase alias %s',async(transcript)=>{
 const {listener,detected}=setup();await listener.start()
 instances[0].onresult!({resultIndex:0,results:[{isFinal:true,0:{transcript}}]})
 expect(detected).toHaveBeenCalledOnce();expect(instances[0].abort).toHaveBeenCalledOnce()
})
test('permission denial leaves manual microphone entry available and no recognizer running',async()=>{
 getUserMedia.mockRejectedValueOnce(new DOMException('Denied','NotAllowedError'))
 const {listener,changed}=setup();await listener.start();expect(instances[0].start).not.toHaveBeenCalled()
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable'}));expect(fetch).not.toHaveBeenCalled()
})
