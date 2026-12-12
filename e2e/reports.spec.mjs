import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import {test,expect,checkLayout} from './helpers.mjs'
const transaction=(patch={})=>({id:randomUUID(),description:'चाय, "special"',type:'expense',amountPaise:4001,category:'Food & Drink',paymentMethod:'UPI',dateTime:'2026-11-15T10:00:00Z',source:'manual',merchant:'দোকান',notes:'First line\nSecond line',...patch})
// Parse quoted CSV cells including embedded CR/LF and escaped double quotes.
function csvRows(text){const rows=[];let row=[],cell='',quoted=false;for(let i=text.charCodeAt(0)===0xfeff?1:0;i<text.length;i++){const char=text[i];if(char==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++}else quoted=!quoted}else if(char===','&&!quoted){row.push(cell);cell=''}else if(char==='\r'&&!quoted&&text[i+1]==='\n'){row.push(cell);rows.push(row);row=[];cell='';i++}else cell+=char}return rows}
const seed=async(page,records)=>{expect((await page.request.post('/api/transactions/batch',{headers:{'Idempotency-Key':randomUUID()},data:{transactions:records}})).ok()).toBeTruthy()}
const preview=async(page)=>{await page.getByLabel('Report month',{exact:true}).fill('2026-11');await page.getByRole('button',{name:'Generate report preview',exact:true}).click();return page.getByRole('article',{name:'Financial report preview',exact:true})}

test('confirmed CSV exports every matching row with UTF-8, safe formulas, exact money and India dates regardless of pagination',async({page})=>{
 const records=Array.from({length:60},(_,index)=>transaction({description:`Expense ${index}`})),original=records[0]
 records.push(transaction({amountPaise:1001,refundOf:original.id,description:'Refund'}),transaction({description:'=SUM(1,2)',merchant:'+cmd',notes:'@cmd',dateTime:'2026-10-31T18:30:00Z'}),transaction({description:'Outside period',dateTime:'2026-11-30T18:30:00Z'}),transaction({description:'Deleted row'}))
 await seed(page,records);await page.request.delete(`/api/transactions/${records.at(-1).id}`)
 await page.goto('/transactions');await expect(page.getByText('Page 1 of 3',{exact:true})).toBeVisible();await page.getByRole('link',{name:'Reports and Export',exact:true}).click()
 const article=await preview(page);await expect(article).toContainText('The CSV includes all 62');await expect(article).toContainText('61 original expenses')
 const downloads=[];page.on('download',value=>downloads.push(value))
 await page.getByRole('button',{name:'Download transaction CSV',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Download financial records?',exact:true});await expect(dialog.getByRole('button',{name:'Confirm CSV download',exact:true})).toBeDisabled();await dialog.getByRole('button',{name:'Cancel',exact:true}).click();expect(downloads).toHaveLength(0)
 await page.getByRole('button',{name:'Download transaction CSV',exact:true}).click();dialog=page.getByRole('dialog',{name:'Download financial records?',exact:true});await dialog.getByRole('checkbox').check()
 const promise=page.waitForEvent('download');await dialog.getByRole('button',{name:'Confirm CSV download',exact:true}).click();const download=await promise
 expect(download.suggestedFilename()).toBe('FinTrk_Transactions_2026-11.csv');const bytes=await readFile(await download.path());expect([...bytes.subarray(0,3)]).toEqual([239,187,191]);const rows=csvRows(bytes.toString('utf8'));expect(rows).toHaveLength(63);expect(rows[0]).toEqual(['Transaction ID','Date (Asia/Kolkata)','Time (Asia/Kolkata)','Description','Type','Amount (INR)','Category','Payment method','Merchant','Notes','Time precision','Refund of transaction ID'])
 expect(rows.find(row=>row[0]===records[1].id).slice(3,10)).toEqual(['Expense 1','Expense','40.01','Food & Drink','UPI','দোকান','First line\nSecond line'])
 const protectedRow=rows.find(row=>row[0]===records[61].id);expect(protectedRow.slice(1,6)).toEqual(['2026-11-01','00:00:00',"'=SUM(1,2)",'Expense','40.01']);expect(protectedRow[8]).toBe("'+cmd");expect(protectedRow[9]).toBe("'@cmd")
 const refund=rows.find(row=>row[0]===records[60].id);expect(refund[4]).toBe('Refund');expect(refund[5]).toBe('10.01');expect(refund[11]).toBe(original.id)
 expect(rows.flat()).not.toContain('Outside period');expect(rows.flat()).not.toContain('Deleted row')
 await checkLayout(page)
})

test('report preview and print layout show deterministic summaries and exclude application controls',async({page},testInfo)=>{
 const original=transaction({amountPaise:10001}),refund=transaction({amountPaise:2001,refundOf:original.id}),income=transaction({type:'income',category:'Salary',amountPaise:50000,description:'Salary'})
 await seed(page,[original,refund,income]);await page.goto('/profile');await page.getByRole('link',{name:'Open Reports and Export',exact:true}).click();const article=await preview(page)
 for(const [label,value] of [['Total income','₹500.00'],['Gross expenditure','₹100.01'],['Refunds','₹20.01'],['Net expenditure','₹80.00'],['Net savings','₹420.00'],['Transaction count','3']])await expect(article.locator('dl > div').filter({has:page.getByText(label,{exact:true})})).toContainText(value)
 await checkLayout(page);expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>node.target)}))).toEqual([])
 await page.evaluate(()=>{window.printCalls=0;window.print=()=>window.printCalls++});expect(await page.evaluate(()=>window.printCalls)).toBe(0);await page.getByRole('button',{name:'Print financial report',exact:true}).click();expect(await page.evaluate(()=>window.printCalls)).toBe(1)
 await page.emulateMedia({media:'print',colorScheme:'dark'});await expect(page.getByRole('button',{name:'Generate report preview',exact:true})).toBeHidden();await expect(page.locator('.bottom-navigation')).toBeHidden();await expect(article).toBeVisible();await expect(article.getByText('Transaction sample',{exact:true})).toBeHidden();await expect(article).toHaveCSS('background-color','rgb(255, 255, 255)');await expect(page.locator('html')).toHaveCSS('background-color','rgb(255, 255, 255)');await page.screenshot({path:testInfo.outputPath('financial-report-print.png'),fullPage:true})
 await page.emulateMedia({media:'screen',colorScheme:'light'});await expect(page.getByRole('button',{name:'Generate report preview',exact:true})).toBeVisible()
})

test('yearly, custom and empty previews clear stale results and empty downloads contain headings only',async({page})=>{
 await seed(page,[transaction()]);await page.goto('/reports');await page.getByRole('combobox',{name:'Report period',exact:true}).selectOption('yearly');await page.getByLabel('Report year',{exact:true}).fill('2026');await page.getByRole('button',{name:'Generate report preview',exact:true}).click();await expect(page.getByRole('article',{name:'Financial report preview',exact:true})).toContainText('2026-01-01 to 2026-12-31')
 await page.getByRole('combobox',{name:'Report period',exact:true}).selectOption('custom');await expect(page.getByRole('article',{name:'Financial report preview',exact:true})).toHaveCount(0);await page.getByLabel('Report start date',{exact:true}).fill('2026-12-10');await page.getByLabel('Report end date',{exact:true}).fill('2026-11-10');await page.getByRole('button',{name:'Generate report preview',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Start date must be on or before end date.');await expect(page.getByRole('button',{name:'Download transaction CSV',exact:true})).toHaveCount(0)
 await page.getByLabel('Report start date',{exact:true}).fill('2024-02-29');await page.getByLabel('Report end date',{exact:true}).fill('2024-02-29');await page.getByRole('button',{name:'Generate report preview',exact:true}).click();await expect(page.getByRole('article',{name:'Financial report preview',exact:true})).toContainText('No transactions in this period')
 await page.getByRole('button',{name:'Download transaction CSV',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Download financial records?',exact:true});await dialog.getByRole('checkbox').check();const promise=page.waitForEvent('download');await dialog.getByRole('button',{name:'Confirm CSV download',exact:true}).click();const download=await promise;expect(download.suggestedFilename()).toBe('FinTrk_Transactions_2024-02-29_to_2024-02-29.csv');expect(csvRows((await readFile(await download.path())).toString('utf8'))).toHaveLength(1)
})
