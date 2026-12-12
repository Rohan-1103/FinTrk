import {randomUUID} from 'node:crypto'
import {test,expect,checkLayout} from './helpers.mjs'

test('the shared compact header keeps Sync immediately after the bell and wake controls stay in Profile',async({page})=>{
 for(const path of ['/','/transactions','/goals','/insights','/reports','/profile']){
  await page.goto(path)
  const header=page.locator('header'),bell=header.getByRole('button',{name:/Notifications,/}),sync=header.getByRole('button',{name:'Sync',exact:true})
  const a=await bell.boundingBox(),b=await sync.boundingBox(),box=await header.boundingBox()
  expect(box.height).toBeLessThanOrEqual(72)
  expect(a.width).toBeGreaterThanOrEqual(44);expect(b.height).toBeGreaterThanOrEqual(44)
  expect(b.x-a.x-a.width).toBeGreaterThanOrEqual(0);expect(b.x-a.x-a.width).toBeLessThanOrEqual(16)
  await expect(sync.locator('svg')).toHaveAttribute('data-state','idle')
  await expect(page.getByRole('region',{name:'Foreground wake phrase'})).toHaveCount(path==='/profile'?1:0)
  if(path==='/transactions'||path==='/profile'){
   const link=page.getByRole('link',{name:path==='/profile'?'Open Reports and Export':'Reports and Export',exact:true})
   expect(await link.evaluate(node=>parseFloat(getComputedStyle(node).borderRadius))).toBeGreaterThanOrEqual(22)
  }
  await checkLayout(page)
 }
})

test('backend appearance is applied before the app renders without depending on browser storage',async({page})=>{
 await page.goto('/profile')
 await page.getByRole('combobox',{name:'Appearance',exact:true}).selectOption('light')
 await expect(page.getByText('Appearance saved.',{exact:true})).toBeVisible()
 expect((await (await page.request.get('/api/profile')).json()).appearance).toBe('light')
 await page.evaluate(()=>localStorage.clear())
 await page.emulateMedia({colorScheme:'dark'})
 await page.addInitScript(()=>{
  window.__firstAppTheme=null
  new MutationObserver(()=>{
   if(window.__firstAppTheme===null&&document.querySelector('h1'))window.__firstAppTheme=document.documentElement.dataset.theme
  }).observe(document,{childList:true,subtree:true})
 })
 await page.reload();await expect(page.getByRole('combobox',{name:'Appearance',exact:true})).toHaveValue('light')
 expect(await page.evaluate(()=>window.__firstAppTheme)).toBe('light')
 await expect(page.locator('html')).toHaveAttribute('data-theme','light')
})

test('the dark spending-limit chart has a compact readable tooltip and a subtle hover cursor',async({page},testInfo)=>{
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())
 const goal={id:randomUUID(),name:'Food Expense Allocation',type:'spending',targetPaise:300000,period:'custom',startDate:date,endDate:date,category:'Food & Drink'}
 expect((await page.request.post('/api/goals',{data:goal})).ok()).toBeTruthy()
 expect((await page.request.post('/api/transactions',{data:{id:randomUUID(),type:'expense',description:'Food',amountPaise:201200,category:'Food & Drink',paymentMethod:'UPI',dateTime:new Date().toISOString(),source:'manual'}})).ok()).toBeTruthy()
 await page.goto('/profile');await page.getByRole('combobox',{name:'Appearance',exact:true}).selectOption('dark')
 await expect(page.getByText('Appearance saved.',{exact:true})).toBeVisible()
 await page.goto('/goals')
 const chart=page.getByRole('img',{name:'Bar chart of spending-limit utilization',exact:true})
 await chart.scrollIntoViewIfNeeded()
 await chart.locator('.recharts-bar-rectangle').first().hover()
 const tooltip=chart.locator('.recharts-default-tooltip')
 await expect(tooltip).toBeVisible();await expect(tooltip).toHaveCSS('font-size','11px')
 await expect(tooltip).toHaveCSS('padding','6px 8px')
 await expect(tooltip.locator('.recharts-tooltip-item')).toHaveCSS('color',await page.locator('body').evaluate(node=>getComputedStyle(node).color))
 expect((await tooltip.boundingBox()).width).toBeLessThanOrEqual(202)
 await expect(chart.locator('.recharts-tooltip-cursor')).toHaveAttribute('fill-opacity','0.28')
 await page.getByRole('region',{name:'Spending-limit analytics'}).screenshot({path:testInfo.outputPath('compact-dark-tooltip.png')})
 await checkLayout(page)
})

for(const frequency of ['daily','monthly','yearly'])test(`${frequency} backfill shows its count and commits historical entries only once`,async({page})=>{
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),year=Number(today.slice(0,4)),month=Number(today.slice(5,7))
 const start=frequency==='daily'?new Date(Date.parse(today+'T00:00Z')-2*86400000).toISOString().slice(0,10):frequency==='monthly'?`${year}-01-01`:`${year-2}-01-01`
 const count=frequency==='monthly'?month:3
 await page.goto('/goals');await page.getByRole('button',{name:'Create recurring rule',exact:true}).click()
 await page.getByLabel('Recurring description',{exact:true}).fill('Historical service')
 await page.getByLabel('Recurring amount (₹)',{exact:true}).fill('100')
 await page.getByRole('combobox',{name:'Frequency',exact:true}).selectOption(frequency)
 await page.getByLabel('Recurring start date',{exact:true}).fill(start)
 await page.getByRole('button',{name:'Review recurring rule',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Confirm recurring rule',exact:true})
 await expect(dialog).toContainText('0 transactions will be created.')
 await dialog.getByRole('radio',{name:'Add previous transactions too',exact:true}).check()
 await expect(dialog).toContainText(`${count} transactions will be created.`)
 expect(await (await page.request.get('/api/transactions')).json()).toEqual([])
 const request=page.waitForRequest(req=>req.url().endsWith('/api/recurring/change')&&req.method()==='POST')
 await dialog.getByRole('button',{name:'Confirm recurring rule',exact:true}).click()
 const confirmed=(await request).postDataJSON()
 await expect(dialog).toBeHidden()
 expect((await page.request.post('/api/recurring/change',{data:confirmed})).ok()).toBeTruthy()
 const records=await (await page.request.get('/api/transactions')).json()
 expect(records).toHaveLength(count);expect(new Set(records.map(item=>item.id)).size).toBe(count)
 expect(records.every(item=>item.amountPaise===10000&&item.dateTime.slice(0,10)<=today)).toBe(true)
 await page.reload()
 expect((await (await page.request.get('/api/transactions')).json())).toHaveLength(count)
})
