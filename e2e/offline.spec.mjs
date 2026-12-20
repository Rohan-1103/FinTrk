import {test,expect,chromium} from '@playwright/test'
import {mkdir} from 'node:fs/promises'

test('a recovered synchronization clears an empty-queue network failure without discarding data',async({page})=>{
 const identity={id:'32a00000-0000-4000-8000-000000000002',email:'rohangoswami1134@gmail.com'}
 let fail=false,syncWrites=0
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname
  const json=body=>route.fulfill({status:200,json:body})
  if(path==='/api/auth/session')return fail?route.abort('timedout'):json({enabled:true,user:identity,canMigrateGuest:false})
  if(path==='/api/transactions')return json([])
  if(path==='/api/transactions/sync'){syncWrites++;return json([])}
  if(path==='/api/profile')return json({displayName:'Sync recovery',voiceLanguage:'Automatic'})
  if(path==='/api/goals')return json({goals:[],contributions:[]})
  return route.continue()
 })
 await page.goto('/transactions')
 const sync=page.getByRole('button',{name:'Sync',exact:true})
 await expect(sync).toHaveAttribute('title',/No pending changes/)
 await expect(sync).toHaveAttribute('aria-busy','false')
 fail=true;await sync.click()
 const dialog=page.getByRole('dialog',{name:'Synchronization',exact:true})
 await expect(dialog.getByRole('alert')).toContainText('Pending changes are preserved')
 await expect(sync).toHaveAttribute('title',/Synchronization failed/)
 fail=false;await dialog.getByRole('button',{name:'Sync Now',exact:true}).click()
 await expect(sync).toHaveAttribute('title',/No pending changes/)
 await expect(dialog.getByRole('alert')).toHaveCount(0)
 expect(syncWrites).toBe(0)
})

test('SPEC 32 offline manual entry and editing survive a browser restart and sync without duplicates',async({},testInfo)=>{
 test.setTimeout(90000)
 const profile=testInfo.outputPath('offline-profile');await mkdir(profile,{recursive:true})
 const identity={id:'32a00000-0000-4000-8000-000000000001',email:'rohangoswami1134@gmail.com'}
 let records=[],fail=true,blockSync=true,releaseSync
 const receipts=new Set(),attempts=[]
 async function launch(){
   const context=await chromium.launchPersistentContext(profile,{headless:true,viewport:testInfo.project.use.viewport,baseURL:'http://127.0.0.1:4173'})
   await context.route('**/api/**',async route=>{
     const path=new URL(route.request().url()).pathname
     const json=(body,status=200)=>route.fulfill({status,json:body})
     if(path==='/api/auth/session')return json({enabled:true,user:identity,canMigrateGuest:false})
     if(path==='/api/transactions/sync'){
       const op=route.request().postDataJSON();attempts.push(op.operationId)
       if(blockSync)await new Promise(resolve=>{releaseSync=resolve})
       if(!receipts.has(op.operationId)){
         receipts.add(op.operationId)
         if(op.kind==='create')records.push(op.transaction)
         else if(op.kind==='update')records=records.map(item=>item.id===op.id?{...item,...op.patch}:item)
         else records=records.filter(item=>item.id!==op.id)
       }
       return fail?json({error:'Response unavailable after commit'},503):json(records)
     }
     if(path==='/api/transactions')return json(records)
     if(path==='/api/goals')return json({goals:[],contributions:[]})
     if(path==='/api/profile')return json({displayName:'Offline test',voiceLanguage:'Automatic'})
     return route.continue()
   })
   return context
 }
 let context=await launch()
 try{
   let page=await context.newPage()
   await page.goto('/transactions')
   await expect(page.getByRole('button',{name:'Add transaction',exact:true})).toBeEnabled()
   await page.evaluate(async()=>{await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}))})
   await context.setOffline(true)
   await expect(page.getByRole('button',{name:'Sync',exact:true})).toHaveAttribute('title',/Offline/)
   await page.getByRole('button',{name:'Add transaction',exact:true}).click()
   await page.getByLabel('Amount (₹)').fill('125')
   await page.getByLabel('Description',{exact:true}).fill('Restart lunch')
   await page.getByLabel('Category',{exact:true}).selectOption('Food & Drink')
   await page.getByRole('button',{name:'Save transaction',exact:true}).click()
   await expect(page.getByRole('dialog')).toHaveCount(0)
   await expect(page.getByRole('button',{name:'Sync',exact:true})).toHaveAttribute('title',/1 pending change/)
   await context.close()
   context=await launch();await context.setOffline(true)
   page=await context.newPage();await page.goto('/transactions')
   await expect(page.getByText('Restart lunch',{exact:true})).toBeVisible()
   await expect(page.getByRole('button',{name:'Sync',exact:true})).toHaveAttribute('title',/1 pending change/)
   await page.getByRole('button',{name:/Edit Restart lunch/}).click()
   await page.getByLabel('Amount (₹)').fill('150')
   await page.getByRole('button',{name:'Save transaction',exact:true}).click()
   await expect(page.getByRole('button',{name:'Sync',exact:true})).toHaveAttribute('title',/2 pending changes/)
   await context.setOffline(false)
   const sync=page.getByRole('button',{name:'Sync',exact:true})
   await expect(sync).toHaveAttribute('aria-busy','true')
   await expect(sync.locator('svg')).toHaveAttribute('data-state','syncing')
   await expect(sync.locator('svg')).toHaveCSS('animation-name','spin')
   await expect.poll(()=>typeof releaseSync).toBe('function')
   blockSync=false;releaseSync()
   await expect(page.getByRole('button',{name:'Sync',exact:true})).toHaveAttribute('title',/Synchronization failed/)
   expect(records).toHaveLength(1)
   fail=false;await page.getByRole('button',{name:'Sync',exact:true}).click()
   await expect(page.getByRole('button',{name:'Sync',exact:true})).toHaveAttribute('title',/No pending changes/)
   expect(records).toHaveLength(1);expect(records[0].amountPaise).toBe(15000)
   expect(attempts[0]).toBe(attempts[1]);expect(receipts.size).toBe(2)
 }finally{await context.close()}
})
