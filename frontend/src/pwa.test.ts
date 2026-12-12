import {afterEach,expect,test,vi} from 'vitest'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {serviceWorkerSource} from '../pwaPlugin'

afterEach(()=>vi.unstubAllGlobals())
test('manifest declares an installable standalone app with correctly sized normal and maskable PNG icons',()=>{
 const manifest=JSON.parse(readFileSync('public/manifest.webmanifest','utf8'))
 expect(manifest).toMatchObject({name:'FinTrk — Personal Finance',short_name:'FinTrk',start_url:'/',scope:'/',display:'standalone',theme_color:'#164e3d'})
 expect(manifest.icons.map((icon:{sizes:string})=>icon.sizes)).toEqual(['192x192','512x512','512x512'])
 expect(manifest.icons[2].purpose).toBe('maskable')
 for(const icon of manifest.icons){const bytes=readFileSync('public'+icon.src);const size=Number(icon.sizes.split('x')[0]);expect(bytes.subarray(1,4).toString()).toBe('PNG');expect(bytes.readUInt32BE(16)).toBe(size);expect(bytes.readUInt32BE(20)).toBe(size)}
 expect(readFileSync('index.html','utf8')).toContain('rel="manifest"')
})

function worker(){
 const events=new Map<string,(event:any)=>void>(),cache={addAll:vi.fn(async()=>undefined),match:vi.fn(async()=>new Response('offline shell'))}
 const caches={open:vi.fn(async()=>cache),keys:vi.fn(async()=>['fintrk-shell-old','other-app']),delete:vi.fn(async()=>true)}
 const self={addEventListener:(name:string,callback:(event:any)=>void)=>events.set(name,callback),location:{origin:'https://fintrk.test'},skipWaiting:vi.fn(),clients:{claim:vi.fn()}}
 const fetch=vi.fn(async()=>new Response('network'))
 runInNewContext(serviceWorkerSource(['/','/assets/app.js','/offline.html'],'test-version'),{self,caches,fetch,URL,Response})
 return {events,cache,caches,self,fetch}
}
test('worker caches only its explicit shell list, waits for update consent, and removes only its own obsolete caches',async()=>{
 const w=worker();let pending:Promise<unknown>|undefined
 w.events.get('install')!({waitUntil:(promise:Promise<unknown>)=>pending=promise});await pending
 expect(w.cache.addAll).toHaveBeenCalledWith(['/','/assets/app.js','/offline.html']);expect(w.self.skipWaiting).not.toHaveBeenCalled()
 w.events.get('message')!({data:{type:'IGNORE'}});expect(w.self.skipWaiting).not.toHaveBeenCalled()
 w.events.get('message')!({data:{type:'ACTIVATE_UPDATE'}});expect(w.self.skipWaiting).toHaveBeenCalledOnce()
 w.events.get('activate')!({waitUntil:(promise:Promise<unknown>)=>pending=promise});await pending
 expect(w.caches.delete).toHaveBeenCalledExactlyOnceWith('fintrk-shell-old');expect(w.self.clients.claim).toHaveBeenCalledOnce()
})
test.each([
 ['/api/transactions','GET','cors'],['/api/auth/session','GET','cors'],['/api/voice/transcribe','POST','cors'],
 ['/recording.webm','GET','cors'],['/financial-report.csv','GET','navigate'],['/assets/app.js?token=private','GET','cors'],
 ['https://other.test/assets/app.js','GET','cors'],['blob:https://fintrk.test/audio','GET','cors'],['/assets/app.js','POST','cors'],
])('worker does not intercept sensitive or non-shell request %s %s',(path,method,mode)=>{
 const w=worker(),respondWith=vi.fn()
 w.events.get('fetch')!({request:{url:new URL(path,'https://fintrk.test').href,method,mode},respondWith})
 expect(respondWith).not.toHaveBeenCalled();expect(w.cache.addAll).not.toHaveBeenCalled()
})
test('known navigation falls back offline without ever storing its network response',async()=>{
 const w=worker();w.fetch.mockRejectedValueOnce(new TypeError('offline'));let response:Promise<Response>|undefined
 w.events.get('fetch')!({request:{url:'https://fintrk.test/transactions',method:'GET',mode:'navigate'},respondWith:(promise:Promise<Response>)=>response=promise})
 expect(await (await response)!.text()).toBe('offline shell');expect(w.cache.match).toHaveBeenCalledWith('/')
 expect(w.cache.addAll).not.toHaveBeenCalled()
})
test('registration exposes waiting updates, supports the install prompt, and activates only on request',async()=>{
 vi.resetModules()
 const serviceWorkers=new EventTarget(),waiting={postMessage:vi.fn()},registration=Object.assign(new EventTarget(),{waiting,active:{},installing:null,update:vi.fn(async()=>undefined)})
 Object.assign(serviceWorkers,{controller:{},register:vi.fn(async()=>registration),ready:Promise.resolve(registration)})
 vi.stubGlobal('navigator',{serviceWorker:serviceWorkers})
 const pwa=await import('./pwa');await pwa.registerPwa()
 expect((serviceWorkers as any).register).toHaveBeenCalledExactlyOnceWith('/offline-worker.js',{updateViaCache:'none'})
 expect(pwa.getPwaState().updateAvailable).toBe(true);expect(waiting.postMessage).not.toHaveBeenCalled()
 const install=Object.assign(new Event('beforeinstallprompt',{cancelable:true}),{prompt:vi.fn(async()=>undefined),userChoice:Promise.resolve({outcome:'dismissed'})})
 window.dispatchEvent(install);expect(install.defaultPrevented).toBe(true);expect(pwa.getPwaState().installAvailable).toBe(true)
 await pwa.installPwa();expect(install.prompt).toHaveBeenCalledOnce();expect(pwa.getPwaState().installed).toBe(false)
 const stop=vi.fn();window.addEventListener('fintrk:stop-microphone',stop,{once:true});pwa.activatePwaUpdate()
 expect(stop).toHaveBeenCalledOnce();expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({type:'ACTIVATE_UPDATE'})
 window.dispatchEvent(new Event('appinstalled'));expect(pwa.getPwaState().installed).toBe(true)
})
test('failed registration explains offline-shell limitations',async()=>{
 vi.resetModules();const sw=Object.assign(new EventTarget(),{register:vi.fn(async()=>{throw new Error('Storage denied')})})
 vi.stubGlobal('navigator',{serviceWorker:sw});const pwa=await import('./pwa');await pwa.registerPwa()
 expect(pwa.getPwaState().error).toContain('offline app shell could not be saved')
})
