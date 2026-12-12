import {test,expect,chromium,devices} from '@playwright/test'
import {mkdir} from 'node:fs/promises'

test('SPEC 33 manifest, registration, static-only cache and offline help work on desktop and Android-sized Chrome',async({page,context})=>{
 await page.goto('/profile')
 const cdp=await context.newCDPSession(page)
 const manifest=await cdp.send('Page.getAppManifest')
 expect(manifest.errors).toEqual([])
 const config=JSON.parse(manifest.data)
 expect(config).toMatchObject({id:'/',start_url:'/',display:'standalone',short_name:'FinTrk'})
 expect(config.icons.some(icon=>icon.sizes==='192x192')).toBe(true)
 expect(config.icons.some(icon=>icon.sizes==='512x512'&&icon.purpose==='maskable')).toBe(true)
 await page.evaluate(async()=>{await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}))})
 await page.evaluate(async()=>{await fetch('/api/transactions');await fetch('/api/profile');await fetch('/api/voice/transcribe',{method:'POST',body:new Blob(['audio'],{type:'audio/webm'})})})
 const cached=await page.evaluate(async()=>{const names=await caches.keys();return(await Promise.all(names.filter(name=>name.startsWith('fintrk-shell-')).map(async name=>(await(await caches.open(name)).keys()).map(request=>new URL(request.url).pathname)))).flat()})
 expect(cached).toContain('/manifest.webmanifest');expect(cached).toContain('/offline.html')
 expect(cached.some(path=>path.startsWith('/api/')||/\.(webm|wav|mp3|csv)$/.test(path))).toBe(false)
 await expect(page.getByRole('region',{name:'Install FinTrk'})).toContainText('Android Chrome')
 await context.setOffline(true);await page.goto('/offline.html')
 await expect(page.getByRole('heading',{name:'You’re offline'})).toBeVisible()
 await expect(page.getByRole('link',{name:'Open saved transactions'})).toHaveAttribute('href','/transactions')
})

for(const channel of ['chromium','chrome','msedge'])test(`SPEC 33 installed desktop ${channel} launches standalone and its saved shell reopens offline`,async({},testInfo)=>{
 test.skip(testInfo.project.name!=='desktop-1440','Desktop OS installation is tested once; responsive cases run above.')
 test.setTimeout(60000)
 const profile=testInfo.outputPath('installed-pwa-profile');await mkdir(profile,{recursive:true})
 const context=await chromium.launchPersistentContext(profile,{headless:false,...(channel==='chromium'?{}:{channel}),baseURL:'http://127.0.0.1:4173'})
 let installed=false,session
 try{
  const page=await context.newPage();await page.goto('/')
  await page.evaluate(async()=>{await navigator.serviceWorker.ready})
  const pageSession=await context.newCDPSession(page)
  const errors=await pageSession.send('Page.getInstallabilityErrors');expect(errors.installabilityErrors).toEqual([])
  session=await context.browser().newBrowserCDPSession()
  await session.send('PWA.install',{manifestId:'http://127.0.0.1:4173/',installUrlOrBundleUrl:'http://127.0.0.1:4173/'})
  installed=true
  await session.send('PWA.changeAppUserSettings',{manifestId:'http://127.0.0.1:4173/',displayMode:'standalone'})
  const launched=context.waitForEvent('page')
  await session.send('PWA.launch',{manifestId:'http://127.0.0.1:4173/'})
  const app=await launched;await app.waitForLoadState()
  expect(await app.evaluate(()=>matchMedia('(display-mode: standalone)').matches)).toBe(true)
  await app.goto('http://127.0.0.1:4173/profile');await expect(app.getByRole('region',{name:'Install FinTrk'})).toContainText('running as an installed app')
  await context.setOffline(true);await app.reload();await expect(app.getByRole('heading',{name:'Profile',exact:true})).toBeVisible()
 }finally{
  if(installed)await session.send('PWA.uninstall',{manifestId:'http://127.0.0.1:4173/'}).catch(()=>undefined)
  await context.close()
 }
})

test('SPEC 33 Android Chrome emulation parses the install configuration and loads the shell offline',async({browser})=>{
 const context=await browser.newContext({...devices['Pixel 7'],baseURL:'http://127.0.0.1:4173'})
 try{
  const page=await context.newPage();await page.goto('/profile')
  await expect(page.getByRole('heading',{name:'Install FinTrk'})).toBeVisible()
  const cdp=await context.newCDPSession(page),manifest=await cdp.send('Page.getAppManifest')
  expect(manifest.errors).toEqual([]);expect(JSON.parse(manifest.data).display).toBe('standalone')
  await page.evaluate(async()=>{await navigator.serviceWorker.ready})
  await context.setOffline(true);await page.goto('/offline.html');await expect(page.getByRole('heading',{name:'You’re offline'})).toBeVisible()
 }finally{await context.close()}
})

test('SPEC 33 foreground detection is opt-in, local-only, visibly stoppable and opens a paused assistant',async({page})=>{
 await page.addInitScript(()=>{
  window.__wakeStarts=0;window.__wakeAborts=0;window.__probeTracks=[]
  const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia=async options=>{const stream=await original(options);window.__probeTracks.push(...stream.getTracks());return stream}
  window.SpeechRecognition=class{
   static async available(){return 'available'}
   processLocally=false
   constructor(){window.__wakeRecognition=this}
   start(){window.__wakeStarts++;this.onstart?.()}
   abort(){window.__wakeAborts++}
  }
 })
 const uploads=[];page.on('request',request=>{if(/\/api\/(voice|assistant\/interpret)/.test(request.url()))uploads.push(request.url())})
 await page.goto('/profile')
 const section=page.getByRole('region',{name:'Foreground wake phrase'})
 expect(await page.evaluate(()=>window.__wakeStarts)).toBe(0)
 await section.getByText('Experimental “Hey FinTrack” wake phrase',{exact:true}).click()
 await section.getByRole('button',{name:'Enable foreground listening'}).click()
 await expect(section).toContainText('Listening on-device')
 expect(await page.evaluate(()=>window.__wakeRecognition.processLocally)).toBe(true)
 expect(await page.evaluate(()=>window.__probeTracks.every(track=>track.readyState==='ended'))).toBe(true)
 await section.getByRole('button',{name:'Stop listening'}).click()
 await expect(section).toContainText('Wake listening is off')
 await section.getByRole('button',{name:'Enable foreground listening'}).click()
 await expect(section).toContainText('Listening on-device')
 await page.evaluate(()=>window.__wakeRecognition.onresult({resultIndex:0,results:[{isFinal:true,0:{transcript:'Hey FinTrack'}}]}))
 const assistant=page.getByRole('dialog',{name:'FinTrk assistant'})
 await expect(assistant).toContainText('No command recording has started')
 await expect(assistant.getByRole('button',{name:'Start recording'})).toBeVisible()
 expect(uploads).toEqual([])
 await assistant.getByRole('button',{name:'Start recording'}).click()
 await expect(assistant).toContainText('Listening · Recording')
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
 await expect(assistant).toContainText('Microphone idle')
 expect(await page.evaluate(()=>window.__probeTracks.every(track=>track.readyState==='ended'))).toBe(true)
 expect(uploads).toEqual([])
})

test('SPEC 33 waiting updates preserve an open form until the user explicitly accepts reload',async({page,context})=>{
 let version=1
 await context.route('**/offline-worker.js',async route=>{
  const response=await route.fetch()
  await route.fulfill({response,body:(await response.text())+`\n// update lifecycle fixture ${version}\n`,headers:{...response.headers(),'cache-control':'no-cache'}})
 })
 await page.goto('/profile')
 await page.evaluate(async()=>{await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}))})
 await page.getByLabel('Display name',{exact:true}).fill('Keep this unsaved draft')
 const initial=await page.evaluate(()=>performance.timeOrigin)
 version=2
 await page.getByRole('button',{name:'Check for app update'}).click()
 const update=page.getByRole('complementary',{name:'App update'})
 await expect(update).toBeVisible()
 expect(await page.evaluate(()=>performance.timeOrigin)).toBe(initial)
 await expect(page.getByLabel('Display name',{exact:true})).toHaveValue('Keep this unsaved draft')
 await update.getByRole('button',{name:'Review app update'}).click()
 let dialog=page.getByRole('dialog',{name:'Update FinTrk?'})
 await expect(dialog.getByRole('button',{name:'Reload and update'})).toBeDisabled()
 await dialog.getByRole('button',{name:'Later'}).click()
 expect(await page.evaluate(()=>performance.timeOrigin)).toBe(initial)
 await update.getByRole('button',{name:'Review app update'}).click()
 dialog=page.getByRole('dialog',{name:'Update FinTrk?'})
 await dialog.getByRole('checkbox').check()
 await Promise.all([page.waitForEvent('domcontentloaded'),dialog.getByRole('button',{name:'Reload and update'}).click()])
 expect(await page.evaluate(()=>performance.timeOrigin)).not.toBe(initial)
 await expect(page.getByRole('heading',{name:'Profile',exact:true})).toBeVisible()
})
