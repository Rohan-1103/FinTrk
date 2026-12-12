import { test, expect, openTextAssistant, transactions } from './helpers.mjs'

test('reported savings, transaction count, category, highest expense and goal progress questions show the correct response types',async({page})=>{
 const now=new Date(),today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(now)
 const common={paymentMethod:'UPI',dateTime:now.toISOString(),source:'manual'}
 for(const record of [{id:crypto.randomUUID(),type:'income',amountPaise:100000,description:'Test salary',category:'Salary'},{id:crypto.randomUUID(),type:'expense',amountPaise:10000,description:'Test groceries',category:'Groceries'},{id:crypto.randomUUID(),type:'expense',amountPaise:4000,description:'Test chai',category:'Food & Drink'}])expect((await page.request.post('/api/transactions',{data:{...common,...record}})).ok()).toBeTruthy()
 const goal={id:crypto.randomUUID(),name:'Test Laptop',type:'savings',targetPaise:10000,period:'custom',startDate:today,endDate:today,category:null}
 expect((await page.request.post('/api/goals',{data:goal})).ok()).toBeTruthy()
 expect((await page.request.post(`/api/goals/${goal.id}/contributions`,{data:{id:crypto.randomUUID(),goalId:goal.id,amountPaise:1000,date:today}})).ok()).toBeTruthy()
 await page.goto('/')
 const dialog=await openTextAssistant(page,'Net savings this month')
 const answer=dialog.getByRole('region',{name:'Financial answer',exact:true})
 await expect(answer).toContainText('Net savings')
 await expect(answer).toContainText('₹860.00')
 for(const [command,label] of [['Total how many transactions occurred this month?','Transaction count'],['Category-wise expenditure this month.','Category-wise expenditure'],['Highest expense this month','Highest expense'],['Savings goal progress for this month','Savings goal progress']]){
 await dialog.getByLabel('Text command',{exact:true}).fill(command)
 await dialog.getByRole('button',{name:'Interpret command',exact:true}).click()
 await expect(answer).toContainText(label)
 if(command.startsWith('Category')){await expect(answer).toContainText('Groceries');await expect(answer).toContainText('Food & Drink')}
 if(command.startsWith('Savings goal')){await expect(answer).toContainText('Test Laptop');await expect(answer.getByRole('progressbar')).toHaveAttribute('value','10')}
 }
 expect(await transactions(page)).toHaveLength(3)
})

test('queries saved records, drills into contributors, compares periods and preserves logging', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('region',{name:'Financial overview',exact:true})).toBeVisible()
  const record = { id:crypto.randomUUID(),type:'expense',amountPaise:12345,description:'Query test groceries',category:'Groceries',paymentMethod:'UPI',dateTime:new Date().toISOString(),source:'manual' }
  expect((await page.request.post('/api/transactions',{data:record})).ok()).toBeTruthy()
  let dialog = await openTextAssistant(page,'How much did I spend this month?')
  const answer = dialog.getByRole('region',{name:'Financial answer',exact:true})
  await expect(answer).toContainText('₹123.45')
  await expect(answer.getByRole('region',{name:'Total expenditure'})).toBeVisible()
  await answer.getByText('View contributing transactions (1)').click()
  await expect(answer.getByText(/Query test groceries/)).toBeVisible()
  await expect(dialog.getByRole('button',{name:'Confirm and save'})).toHaveCount(0)
  await dialog.getByLabel('Text command',{exact:true}).fill('Compare expenditure this month vs last month')
  await dialog.getByRole('button',{name:'Interpret command',exact:true}).click()
  await expect(dialog.getByRole('region',{name:'Previous period',exact:true})).toContainText('₹0.00')
  await dialog.getByLabel('Text command',{exact:true}).fill('Category-wise expenditure this month')
  await dialog.getByRole('button',{name:'Interpret command',exact:true}).click()
  await expect(dialog.getByRole('img',{name:'Category-wise expenditure',exact:true})).toBeVisible()
  await expect(dialog.getByText('Groceries',{exact:true})).toBeVisible()
  await dialog.getByLabel('Text command',{exact:true}).fill('Savings goal progress')
  await dialog.getByRole('button',{name:'Interpret command',exact:true}).click()
  await expect(dialog.getByText('No matching goal is available for this period.')).toBeVisible()
  await dialog.getByLabel('Text command',{exact:true}).fill('Expenditure from 2026-12-31 to 2026-12-01')
  await dialog.getByRole('button',{name:'Interpret command',exact:true}).click()
  await expect(dialog.getByRole('region',{name:'Clarification needed'})).toBeVisible()
  await dialog.getByLabel('Text command',{exact:true}).fill('spent 40 on chai')
  await dialog.getByRole('button',{name:'Interpret command',exact:true}).click()
  await expect(dialog.getByRole('region',{name:'Transaction proposals',exact:true})).toBeVisible()
  expect(await transactions(page)).toEqual([record])
})

test('transcribed financial query uses the same read-only response flow', async ({page}) => {
  await page.route('**/api/voice/transcribe', route => route.fulfill({json:{text:'Total income today'}}))
  await page.goto('/')
  await page.getByRole('button',{name:'Microphone: open assistant',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'FinTrk assistant'})
  await expect(dialog.getByLabel('Recording duration')).toContainText('00:01')
  await dialog.getByRole('button',{name:'Stop recording',exact:true}).click()
  await expect(dialog.getByLabel('Transcription',{exact:true})).toHaveValue('Total income today')
  await expect(dialog.getByRole('region',{name:'Financial answer',exact:true})).toContainText('No matching transactions in this period.')
  expect(await transactions(page)).toEqual([])
})
