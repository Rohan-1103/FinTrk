import AxeBuilder from '@axe-core/playwright'
import {test,expect,checkLayout} from './helpers.mjs'
const state=()=>({configured:true,authenticated:true,connected:true,googleEmail:'rohangoswami1134@gmail.com',spreadsheetId:'workbookFixture',missing:false,creationPending:false,creationUncertain:false,uncertain:false,reconnectRequired:false,lastExportAt:null,lastExportCount:null,retryAfter:0})

test('Google credentials absent preserve Profile, report exports and ordinary guest functionality',async({page})=>{
 await page.goto('/profile');const section=page.getByRole('region',{name:'Google Sheets export',exact:true})
 await expect(section).toContainText('Google Sheets is not configured. Other FinTrk features remain available.')
 await expect(section.getByRole('button',{name:'Connect Google Sheets',exact:true})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'Save preferences',exact:true})).toBeVisible();await checkLayout(page)
 await page.getByRole('link',{name:'Open Reports and Export',exact:true}).click();await expect(page.getByRole('heading',{name:'Reports and Export',exact:true})).toBeVisible()
})

test('mocked Google connection UI confirms lifetime updates, missing-file replacements and disconnection without changing FinTrk sign-in',async({page})=>{
 let value=state(),missing=false;const updates=[],replacements=[]
 await page.route('**/api/profile',route=>route.fulfill({json:{displayName:'',voiceLanguage:'Automatic'}}))
 await page.route('**/api/auth/session',route=>route.fulfill({json:{enabled:true,user:{id:'a11ce123-1234-4234-8234-123456789abc',email:'rohangoswami1134@gmail.com'},canMigrateGuest:false}}))
 await page.route('**/api/sheets/**',async route=>{const path=new URL(route.request().url()).pathname,body=route.request().method()==='POST'?route.request().postDataJSON():null
  if(path.endsWith('/update')){updates.push(body);if(missing){value.missing=true;await route.fulfill({status:409,json:{error:'Workbook is missing. Replacement requires approval.'}});return}value.lastExportAt=new Date().toISOString();value.lastExportCount=55}
  if(path.endsWith('/replace')){replacements.push(body);value.spreadsheetId='replacementFixture';value.missing=false}
  if(path.endsWith('/disconnect'))value.connected=false
  await route.fulfill({json:value})
 })
 await page.goto('/profile');const section=page.getByRole('region',{name:'Google Sheets export',exact:true});await expect(section).toContainText('rohangoswami1134@gmail.com');await expect(section).toContainText('Manually edited spreadsheet records may be overwritten')
 await section.getByRole('button',{name:'Update Google Sheet',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Update Google Sheet?',exact:true});await expect(dialog.getByRole('button',{name:'Confirm Update Google Sheet',exact:true})).toBeDisabled();await dialog.getByRole('button',{name:'Cancel',exact:true}).click();expect(updates).toHaveLength(0)
 await section.getByRole('button',{name:'Update Google Sheet',exact:true}).click();dialog=page.getByRole('dialog',{name:'Update Google Sheet?',exact:true});await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'Confirm Update Google Sheet',exact:true}).click();await expect(section).toContainText('Google Sheet updated with 55 confirmed transactions.');expect(updates[0]).toEqual({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'workbookFixture'})
 missing=true;await section.getByRole('button',{name:'Update Google Sheet',exact:true}).click();dialog=page.getByRole('dialog',{name:'Update Google Sheet?',exact:true});await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'Confirm Update Google Sheet',exact:true}).click();await expect(section).toContainText('The workbook is missing or inaccessible.');expect(replacements).toHaveLength(0)
 await section.getByRole('button',{name:'Create replacement workbook',exact:true}).click();dialog=page.getByRole('dialog',{name:'Create replacement workbook?',exact:true});await expect(dialog.getByRole('button',{name:'Confirm Create replacement workbook',exact:true})).toBeDisabled();await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'Confirm Create replacement workbook',exact:true}).click();await expect(section.getByRole('link',{name:'Open FinTrk workbook',exact:true})).toHaveAttribute('href','https://docs.google.com/spreadsheets/d/replacementFixture/edit');expect(replacements[0].confirmation).toBe('CREATE_REPLACEMENT_GOOGLE_WORKBOOK')
 await section.getByRole('button',{name:'Disconnect Google Sheets',exact:true}).click();dialog=page.getByRole('dialog',{name:'Disconnect Google Sheets?',exact:true});await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'Confirm Disconnect Google Sheets',exact:true}).click();await expect(section.getByRole('button',{name:'Reconnect Google Sheets',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible()
 await checkLayout(page);expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>node.target)}))).toEqual([])
})


test('OAuth return waits for ordinary FinTrk session verification and completes exactly once on a fresh page load',async({page})=>{
 let verified=false,finished=0,value={...state(),connected:false,spreadsheetId:null,googleEmail:null}
 await page.route('**/api/profile',route=>route.fulfill({json:{displayName:'',voiceLanguage:'Automatic'}}))
 await page.route('**/api/auth/session',async route=>{verified=true;await route.fulfill({json:{enabled:true,user:{id:'a11ce123-1234-4234-8234-123456789abc',email:'rohangoswami1134@gmail.com'},canMigrateGuest:false}})})
 await page.route('**/api/sheets/**',async route=>{if(new URL(route.request().url()).pathname.endsWith('/finish')){expect(verified).toBe(true);finished++;value=state()}await route.fulfill({json:value})})
 await page.goto('/profile?sheets=complete');await expect(page.getByRole('region',{name:'Google Sheets export',exact:true}).getByRole('button',{name:'Update Google Sheet',exact:true})).toBeVisible();await expect(page).toHaveURL(/\/profile$/);expect(finished).toBe(1)
})
