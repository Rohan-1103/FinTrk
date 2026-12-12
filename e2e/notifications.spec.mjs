import {randomUUID} from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import {test,expect,checkLayout} from './helpers.mjs'
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())
const state=async page=>(await (await page.request.get('/api/notifications')).json())
async function seed(page){const date=today(),goal={id:randomUUID(),name:'Food budget',type:'spending',targetPaise:100000,period:'custom',startDate:date,endDate:date,category:'Food & Drink'},record={id:randomUUID(),description:'Lunch',type:'expense',amountPaise:81000,category:'Food & Drink',paymentMethod:'UPI',dateTime:new Date().toISOString(),source:'manual'};expect((await page.request.post('/api/goals',{data:goal})).ok()).toBeTruthy();expect((await page.request.post('/api/transactions/batch',{headers:{'Idempotency-Key':randomUUID()},data:{transactions:[record]}})).ok()).toBeTruthy();return {goal,record}}

test('alerts resolve after corrections, retain read/dismiss history and open the exact budget across reloads',async({page},testInfo)=>{
 const {goal,record}=await seed(page)
 await page.goto('/');await page.getByRole('button',{name:'Notifications, 1 unread',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'Notifications',exact:true});await expect(dialog).toContainText('Food budget: 80% budget threshold')
 await dialog.getByRole('button',{name:'Mark read',exact:true}).click();await expect(page.getByRole('button',{name:'Notifications, 0 unread',exact:true})).toBeAttached()
 await dialog.getByRole('button',{name:'Mark unread',exact:true}).click();await dialog.getByRole('button',{name:'Dismiss',exact:true}).click();await expect(dialog).toContainText('No alerts to show.')
 await dialog.getByLabel('Include resolved and dismissed',{exact:true}).check();await expect(dialog).toContainText('dismissed')
 await dialog.getByRole('button',{name:'View details',exact:true}).click();await expect(page).toHaveURL(new RegExp(`/goals#goal-${goal.id}$`));await expect(page.locator(`[id="goal-${goal.id}"]`)).toBeFocused()
 expect((await state(page)).items[0].state).toBe('read');await page.reload();await page.getByRole('button',{name:'Notifications, 0 unread',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'Notifications',exact:true});await dialog.getByRole('button',{name:'Mark unread',exact:true}).click()
 expect((await page.request.patch(`/api/transactions/${record.id}`,{data:{amountPaise:100}})).ok()).toBeTruthy()
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(dialog).toContainText('No alerts to show.')
 await dialog.getByLabel('Include resolved and dismissed',{exact:true}).check();await expect(dialog).toContainText('Resolved or disabled')
 expect((await state(page)).items).toHaveLength(1)
 await checkLayout(page)
 expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>node.target)}))).toEqual([])
 await page.screenshot({path:testInfo.outputPath('notification-history.png')})
})

test('Profile alert preferences persist and daily reminders and calendar summaries navigate to their source period',async({page})=>{
 const date=new Date(`${today().slice(0,7)}-01T12:00Z`);date.setUTCDate(0);const end=date.toISOString().slice(0,10),start=`${end.slice(0,7)}-01`
 const record={id:randomUUID(),description:'Last month salary',type:'income',amountPaise:100000,category:'Salary',paymentMethod:'Bank Transfer',dateTime:`${start}T12:00:00Z`,source:'manual'}
 expect((await page.request.post('/api/transactions/batch',{headers:{'Idempotency-Key':randomUUID()},data:{transactions:[record]}})).ok()).toBeTruthy()
 await page.goto('/profile');const region=page.getByRole('region',{name:'Alerts and reminders',exact:true})
 for(const label of ['Budget utilization thresholds','Budget limit exceeded','Upcoming recurring expenses','Pending recurring drafts','Savings goal deadlines','Completed savings goals','Weekly financial summaries'])await region.getByLabel(label,{exact:true}).uncheck()
 await region.getByLabel('Daily expense logging reminder',{exact:true}).check();await region.getByLabel('Daily reminder time (India)',{exact:true}).fill('00:00')
 await region.getByLabel('Budget thresholds (%; comma separated)',{exact:true}).fill('75, 95');await region.getByRole('button',{name:'Save alert settings',exact:true}).click();await expect(region).toContainText('Alert settings saved.')
 await page.reload();await expect(region.getByLabel('Daily expense logging reminder',{exact:true})).toBeChecked();await expect(region.getByLabel('Budget utilization thresholds',{exact:true})).not.toBeChecked();await expect(region.getByLabel('Budget thresholds (%; comma separated)',{exact:true})).toHaveValue('75, 95')
 await page.getByRole('button',{name:'Notifications, 2 unread',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Notifications',exact:true})
 await dialog.getByRole('listitem').filter({hasText:'Monthly financial summary'}).getByRole('button',{name:'View details',exact:true}).click()
 await expect(page.getByLabel('Selected insight range',{exact:true})).toHaveText(`Selected: ${start} to ${end}`)
 await page.getByRole('button',{name:'Notifications, 1 unread',exact:true}).click();await page.getByRole('dialog',{name:'Notifications',exact:true}).getByRole('listitem').filter({hasText:'Daily expense logging reminder'}).getByRole('button',{name:'View details',exact:true}).click();await expect(page).toHaveURL(/\/transactions$/)
})

test('browser permission needs an explicit action and persisted claims prevent duplicate delivery across tabs',async({page,context})=>{
 await context.addInitScript(()=>{window.permissionRequests=0;window.delivered=[];class LocalNotification{static permission='default';static async requestPermission(){window.permissionRequests++;LocalNotification.permission='granted';return 'granted'}constructor(title,options){window.delivered.push({title,options})}close(){}}Object.defineProperty(window,'Notification',{configurable:true,value:LocalNotification})})
 await page.goto('/profile');const region=page.getByRole('region',{name:'Alerts and reminders',exact:true})
 await expect(region.getByRole('button',{name:'Allow browser notifications',exact:true})).toBeVisible();expect(await page.evaluate(()=>window.permissionRequests)).toBe(0)
 await region.getByRole('button',{name:'Allow browser notifications',exact:true}).click();await region.getByRole('button',{name:'Save alert settings',exact:true}).click();await expect(region).toContainText('Alert settings saved.')
 await seed(page);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect.poll(()=>page.evaluate(()=>window.delivered.length)).toBe(1)
 const second=await context.newPage();await second.goto('/');await second.evaluate(()=>{Notification.permission='granted';window.dispatchEvent(new Event('focus'))});await second.getByRole('button',{name:'Notifications, 1 unread',exact:true}).click();await second.getByRole('button',{name:'Refresh alerts',exact:true}).click()
 await expect.poll(async()=>{const items=(await state(second)).items;return items.filter(item=>item.browserClaimed).length}).toBe(1)
 expect(await second.evaluate(()=>window.delivered.length)).toBe(0);expect(await page.evaluate(()=>window.delivered.length)).toBe(1)
 await second.close()
})
