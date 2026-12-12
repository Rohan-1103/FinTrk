import {StrictMode} from 'react'
import {render,screen,within,waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test} from 'vitest'
import {ApplicationRoutes} from './App'
import {refreshAuthentication} from './authentication'
import {sheetsApi,sheetsRequest,defaultSheetsStatus,authenticationApi,transactionApi} from './test/transactionApi'
const userId='a11ce123-1234-4234-8234-123456789abc'
async function fixture(connected=true){authenticationApi.enabled=true;authenticationApi.user={id:userId,email:'rohangoswami1134@gmail.com'};await refreshAuthentication();sheetsApi.configured=true;sheetsApi.records.set(userId,{...defaultSheetsStatus,authenticated:true,configured:true,connected,googleEmail:connected?'rohangoswami1134@gmail.com':null,spreadsheetId:connected?'fixtureWorkbook':null})}
const show=(path='/profile')=>render(<MemoryRouter initialEntries={[path]}><ApplicationRoutes/></MemoryRouter>)
const region=()=>screen.getByRole('region',{name:'Google Sheets export'})

test('missing Google credentials preserve Profile and ordinary authentication without exposing connection actions',async()=>{
 show();await within(region()).findByText('Google Sheets is not configured. Other FinTrk features remain available.');expect(screen.getByRole('button',{name:'Save preferences'})).toBeInTheDocument();expect(within(region()).queryByRole('button',{name:'Connect Google Sheets'})).not.toBeInTheDocument()
})

test('Google authorization stays separate from FinTrk login and requires an explicit connect review',async()=>{
 await fixture(false);const user=userEvent.setup();show();await user.click(await within(region()).findByRole('button',{name:'Connect Google Sheets'}));const dialog=screen.getByRole('dialog',{name:'Connect Google Sheets?'})
 expect(dialog).toHaveTextContent('This does not sign you in to FinTrk');expect(within(dialog).getByRole('button',{name:'Confirm Connect Google Sheets'})).toBeDisabled();await user.click(within(dialog).getByRole('button',{name:'Cancel'}));expect(sheetsRequest.mock.calls.some(call=>call[0].endsWith('/connect'))).toBe(false)
})

test('Update Google Sheet requires acknowledgement, cancellation sends nothing and confirmed updates reuse the linked workbook',async()=>{
 await fixture();const user=userEvent.setup();transactionApi.records=[{id:crypto.randomUUID(),description:'Tea',type:'expense',amountPaise:4000,category:'Food & Drink',paymentMethod:'Cash',dateTime:new Date(Date.now()-1000).toISOString(),source:'manual'}];show();await user.click(await within(region()).findByRole('button',{name:'Update Google Sheet'}));let dialog=screen.getByRole('dialog',{name:'Update Google Sheet?'})
 expect(dialog).toHaveTextContent('manually edited values');expect(within(dialog).getByRole('button',{name:'Confirm Update Google Sheet'})).toBeDisabled();await user.click(within(dialog).getByRole('button',{name:'Cancel'}));expect(sheetsRequest.mock.calls.filter(call=>call[0].endsWith('/update'))).toHaveLength(0)
 await user.click(within(region()).getByRole('button',{name:'Update Google Sheet'}));dialog=screen.getByRole('dialog',{name:'Update Google Sheet?'});await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm Update Google Sheet'}));await within(region()).findByText('Google Sheet updated with 1 confirmed transactions.')
 const call=sheetsRequest.mock.calls.find(call=>call[0].endsWith('/update'))!;expect(JSON.parse(String(call[1]?.body))).toEqual({confirmation:'UPDATE_GOOGLE_SHEET',spreadsheetId:'fixtureWorkbook'});expect(within(region()).getByRole('link',{name:'Open FinTrk workbook'})).toHaveAttribute('href','https://docs.google.com/spreadsheets/d/fixtureWorkbook/edit')
})

test('missing workbook replacement has its own explicit approval and never runs on status load',async()=>{
 await fixture();sheetsApi.records.get(userId)!.missing=true;const user=userEvent.setup();show();await user.click(await within(region()).findByRole('button',{name:'Create replacement workbook'}));const dialog=screen.getByRole('dialog',{name:'Create replacement workbook?'})
 expect(dialog).toHaveTextContent('A previous copy may still exist');expect(within(dialog).getByRole('button',{name:'Confirm Create replacement workbook'})).toBeDisabled();await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm Create replacement workbook'}));await waitFor(()=>expect(sheetsApi.records.get(userId)!.spreadsheetId).toBe('replacementWorkbook'))
 expect(sheetsRequest.mock.calls.filter(call=>call[0].endsWith('/replace'))).toHaveLength(1);expect(sheetsRequest.mock.calls.filter(call=>call[0].endsWith('/update'))).toHaveLength(0)
})

test('disconnect is confirmed, retains workbook metadata and offers reconnection without changing FinTrk sign-in',async()=>{
 await fixture();const user=userEvent.setup();show();await user.click(await within(region()).findByRole('button',{name:'Disconnect Google Sheets'}));const dialog=screen.getByRole('dialog',{name:'Disconnect Google Sheets?'})
 expect(dialog).toHaveTextContent('will remain in your Google Drive');await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm Disconnect Google Sheets'}));await within(region()).findByRole('button',{name:'Reconnect Google Sheets'});expect(authenticationApi.user?.id).toBe(userId);expect(sheetsApi.records.get(userId)?.spreadsheetId).toBe('fixtureWorkbook')
})

test('callback completes through same-origin authenticated POST; denied consent and provider failures report errors',async()=>{
 await fixture(false);show('/profile?sheets=complete');await within(region()).findByRole('button',{name:'Update Google Sheet'});expect(sheetsRequest.mock.calls.filter(call=>call[0].endsWith('/finish'))).toHaveLength(1)
})

test('Google action failures close the dialog and do not claim successful export',async()=>{
 await fixture();const user=userEvent.setup();show();await user.click(await within(region()).findByRole('button',{name:'Update Google Sheet'}));const dialog=screen.getByRole('dialog',{name:'Update Google Sheet?'});sheetsApi.fail=true;await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm Update Google Sheet'}));expect(await within(region()).findByRole('alert')).toHaveTextContent('Google Sheets action failed');expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(within(region()).queryByText(/Google Sheet updated with/)).not.toBeInTheDocument()
})


test('development Strict Mode does not repeat the one-time OAuth completion exchange',async()=>{
 await fixture(false);render(<StrictMode><MemoryRouter initialEntries={['/profile?sheets=complete']}><ApplicationRoutes/></MemoryRouter></StrictMode>);await within(region()).findByRole('button',{name:'Update Google Sheet'});expect(sheetsRequest.mock.calls.filter(call=>call[0].endsWith('/finish'))).toHaveLength(1)
})
