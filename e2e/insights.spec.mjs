import {randomUUID} from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import {test,expect,checkLayout} from './helpers.mjs'
const record=(amountPaise,date='2026-12-01',extra={})=>({id:randomUUID(),type:'expense',description:'Market groceries',amountPaise,category:'Groceries',paymentMethod:'UPI',dateTime:`${date}T12:00:00.000Z`,source:'manual',...extra})
async function seed(page){
 const original=record(10000,'2026-12-01',{merchant:'Local market'}),food=record(30000,'2026-12-02',{description:'Cafe lunch',category:'Food & Drink',paymentMethod:'Cash',merchant:'Cafe'})
 const records=[record(1000000,'2026-12-01',{type:'income',description:'Salary',category:'Salary'}),original,food,record(5000,'2026-12-03',{description:'Grocery refund',refundOf:original.id,paymentMethod:'Cash'}),record(500000,'2026-11-30',{type:'income',category:'Salary'}),record(20000,'2026-11-30',{description:'Old petrol',category:'Transport'}),record(90000,'2026-12-20',{description:'Outside selected days'})]
 expect((await page.request.post('/api/transactions/batch',{headers:{'Idempotency-Key':randomUUID()},data:{transactions:records}})).ok()).toBeTruthy()
 expect((await page.request.post('/api/goals',{data:{id:randomUUID(),name:'Grocery limit',type:'spending',period:'monthly',startDate:'2026-12-01',endDate:'2026-12-31',category:'Groceries',targetPaise:100000}})).ok()).toBeTruthy()
}
async function custom(page,start='2026-12-01',end='2026-12-03'){
 await page.getByRole('button',{name:'Custom range',exact:true}).click()
 await page.getByLabel('Insights start date',{exact:true}).fill(start)
 await page.getByLabel('Insights end date',{exact:true}).fill(end)
}
test('Insights applies one global period, compares real records and drills through chart sectors and accessible data',async({page},testInfo)=>{
 await seed(page);let modelCalls=0;page.on('request',request=>{if(request.url().includes('/api/assistant/interpret'))modelCalls++})
 await page.goto('/');await page.getByRole('link',{name:'Explore insights',exact:true}).click()
 await expect(page).toHaveURL(/\/insights$/)
 const navigation=page.getByRole('navigation',{name:'Main navigation'});await expect(navigation.locator('a,button')).toHaveCount(5)
 await expect(navigation.getByRole('link',{name:'Insights',exact:true})).toHaveCount(0)
 await custom(page)
 const kpis=page.getByRole('region',{name:'Insight KPIs'})
 await expect(kpis.getByRole('article',{name:'Net expenses',exact:true})).toContainText('₹350.00')
 await expect(kpis.getByRole('article',{name:'Average daily expenditure',exact:true})).toContainText('₹116.67')
 await expect(kpis.getByRole('article',{name:'Transaction count',exact:true})).toContainText('4')
 await page.getByLabel('Compare with previous period',{exact:true}).check()
 await expect(page.getByLabel('Selected insight range',{exact:true})).toContainText('Previous: 2026-11-28 to 2026-11-30')
 await expect(kpis.getByRole('article',{name:'Net expenses',exact:true})).toContainText('75%')
 const categories=page.getByRole('region',{name:'Category-wise expenditure',exact:true})
 // The larger donut sector's bounding-box center is the empty hole. Click the
 // smaller painted arc, then also exercise its keyboard-accessible alternative.
 await categories.locator('.recharts-pie-sector path').nth(1).click()
 let dialog=page.getByRole('dialog',{name:'Contributing transactions',exact:true})
 await expect(dialog).toContainText('Market groceries');await expect(dialog).toContainText('2 matching transactions')
 await dialog.getByRole('button',{name:'Close transaction details',exact:true}).click()
 await categories.getByRole('button',{name:'Groceries: selected transactions',exact:true}).click()
 await expect(dialog).toContainText('2 matching transactions');await expect(dialog).toContainText('Refund: Grocery refund');await expect(dialog).not.toContainText('Outside selected days')
 await dialog.getByRole('button',{name:'Close transaction details',exact:true}).click()
 await categories.getByRole('button',{name:'Transport: previous transactions',exact:true}).click();await expect(dialog).toContainText('Old petrol');await expect(dialog).toContainText('Previous period')
 await dialog.getByRole('button',{name:'Close transaction details',exact:true}).click()
 const budgets=page.getByRole('region',{name:'Budget utilization comparison',exact:true})
 await budgets.getByText('View budget utilization comparison data',{exact:true}).click()
 await expect(budgets.getByRole('table')).toContainText('5%')
 await budgets.getByRole('button',{name:'Selected period: Grocery limit; view transactions',exact:true}).click();await expect(dialog).toContainText('2 matching transactions')
 await dialog.getByRole('button',{name:'Close transaction details',exact:true}).click()
 await checkLayout(page)
 await page.screenshot({path:testInfo.outputPath('insights-light.png'),fullPage:true})
 await categories.screenshot({path:testInfo.outputPath('insights-categories.png')})
 const audit=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()
 expect(audit.violations.map(value=>({id:value.id,nodes:value.nodes.map(node=>node.target)}))).toEqual([])
 await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'))
 await checkLayout(page)
 expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(value=>({id:value.id,nodes:value.nodes.map(node=>({target:node.target,summary:node.failureSummary}))}))).toEqual([])
 expect(modelCalls).toBe(0)
})

test('quarter boundaries, empty data, zero baselines and invalid ranges remain readable without invented metrics',async({page})=>{
 await page.goto('/insights')
 await page.getByRole('button',{name:'Quarter',exact:true}).click()
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),month=Math.floor((Number(date.slice(5,7))-1)/3)*3+1
 await expect(page.getByLabel('Selected insight range',{exact:true})).toContainText(`${date.slice(0,4)}-${String(month).padStart(2,'0')}-01`)
 await expect(page.getByRole('article',{name:'Savings rate',exact:true})).toContainText('No income; savings rate is undefined.')
 await page.getByLabel('Compare with previous period',{exact:true}).check()
 await expect(page.getByRole('article',{name:'Net expenses',exact:true})).toContainText('percentage unavailable from a zero baseline')
 await custom(page)
 await page.getByLabel('Insights start date',{exact:true}).fill('2026-12-10')
 await expect(page.getByRole('alert')).toContainText('Start date must be on or before end date')
 await expect(page.getByRole('region',{name:'Insight KPIs',exact:true})).toHaveCount(0)
 await page.getByLabel('Insights start date',{exact:true}).fill('2026-12-01')
 await expect(page.getByRole('status')).toContainText('No transactions in the selected period')
 await checkLayout(page)
})
