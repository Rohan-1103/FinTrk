import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {ForegroundWakeListener,type LocalRecognition,type WakeState} from './foregroundWake'

const instances:LocalRecognition[]=[]
const availability=vi.fn(async()=> 'available'),getUserMedia=vi.fn(),trackStop=vi.fn()
let listener:ForegroundWakeListener|undefined
class Recognition implements LocalRecognition{
 static available=availability
 processLocally=false;lang='';continuous=false;interimResults=true
 onstart:LocalRecognition['onstart']=null;onend:LocalRecognition['onend']=null;onerror:LocalRecognition['onerror']=null;onresult:LocalRecognition['onresult']=null
 start=vi.fn(()=>this.onstart?.());abort=vi.fn()
 constructor(){instances.push(this)}
}
beforeEach(()=>{
 vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');vi.spyOn(document,'hasFocus').mockReturnValue(true)
 instances.length=0;trackStop.mockClear();availability.mockReset().mockResolvedValue('available')
 getUserMedia.mockReset().mockResolvedValue({getTracks:()=>[{stop:trackStop}]})
 vi.stubGlobal('SpeechRecognition',Recognition);vi.stubGlobal('fetch',vi.fn())
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia}})
})
afterEach(()=>{listener?.dispose();listener=undefined;vi.restoreAllMocks();vi.unstubAllGlobals()})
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
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable',message:expect.stringContaining('not fall back')}))
 vi.stubGlobal('SpeechRecognition',undefined);await listener.start();expect(getUserMedia).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled()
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
test('disposal detaches event handlers and aborts recognition; browser termination does not silently restart',async()=>{
 const {listener,changed}=setup();await listener.start();instances[0].onend!();expect(instances[0].abort).toHaveBeenCalledOnce()
 await listener.start();const recognition=instances[1];listener.dispose();expect(recognition.abort).toHaveBeenCalledOnce()
 changed.mockClear();window.dispatchEvent(new Event('blur'));expect(changed).not.toHaveBeenCalled()
})
test('permission denial leaves manual microphone entry available and no recognizer running',async()=>{
 getUserMedia.mockRejectedValueOnce(new DOMException('Denied','NotAllowedError'))
 const {listener,changed}=setup();await listener.start();expect(instances[0].start).not.toHaveBeenCalled()
 expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({phase:'unavailable'}));expect(fetch).not.toHaveBeenCalled()
})
