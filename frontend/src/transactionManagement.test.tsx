import {render,screen,within,fireEvent} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test} from 'vitest'
import type {Transaction} from './transactionModel'
import {transactionApi} from './test/transactionApi'
import {refreshTransactions,loadTransactions} from './transactionStorage'
import {ApplicationRoutes} from './App'

const item=(overrides:Partial<Transaction>={}):Transaction=>({id:crypto.randomUUID(),type:'expense',amountPaise:10000,description:'Groceries',category:'Groceries',paymentMethod:'UPI',dateTime:'2026-12-03T18:30:00.000Z',source:'manual',...overrides})
async function setup(records:Transaction[]){transactionApi.records=records;await refreshTransactions();return render(<MemoryRouter initialEntries={['/transactions']}><ApplicationRoutes/></MemoryRouter>)}

test('combined filters, pagination and filtered totals reflect the entire matching list',async()=>{
 const user=userEvent.setup()
 await setup(Array.from({length:28},(_,index)=>item({description:`Purchase ${index}`,amountPaise:(index+1)*100,tags:index===0?['home','weekly']:['home']})))
 expect(screen.getByText('28 matching transactions · totals across all matching pages')).toBeVisible()
 expect(screen.getByText('Page 1 of 2')).toBeVisible()
 await user.click(screen.getByRole('button',{name:'Next page'}))
 expect(screen.getByText('Page 2 of 2')).toBeVisible()
 expect(screen.getAllByRole('button',{name:/^Edit Purchase/})).toHaveLength(3)
 await user.selectOptions(screen.getByLabelText('Category filter'),'Groceries')
 await user.selectOptions(screen.getByLabelText('Payment method filter'),'UPI')
 const tags=screen.getByLabelText('Filter tags (all, comma-separated)')
 fireEvent.change(tags,{target:{value:'home,'}})
 expect(tags).toHaveValue('home,')
 fireEvent.change(tags,{target:{value:'home,weekly'}})
 fireEvent.change(screen.getByLabelText('From date (India)'),{target:{value:'2026-12-04'}})
 fireEvent.change(screen.getByLabelText('To date (India)'),{target:{value:'2026-12-04'}})
 const totals=screen.getByRole('region',{name:'Filtered totals'})
 expect(within(totals).getByText('1 matching transactions · totals across all matching pages')).toBeVisible()
 expect(within(totals).getByText('₹1.00')).toBeVisible()
 expect(screen.getAllByRole('button',{name:/^Edit Purchase/})).toHaveLength(1)
 fireEvent.change(screen.getByLabelText('To date (India)'),{target:{value:'2026-12-03'}})
 expect(screen.getByRole('alert')).toHaveTextContent('Start date')
 await user.click(screen.getByRole('button',{name:'Clear filters'}))
 await user.selectOptions(screen.getByLabelText('Sort transactions'),'amount-asc')
 expect(screen.getAllByRole('button',{name:/^Edit Purchase/})[0]).toHaveAccessibleName('Edit Purchase 0')
})

test('metadata edits retain existing IDs and normalize tags without losing notes or merchant',async()=>{
 const user=userEvent.setup(),original=item({dateTime:'2026-12-03T18:30:37.123Z'})
 await setup([original])
 await user.click(screen.getByRole('button',{name:'Edit Groceries'}))
 await user.type(screen.getByLabelText('Merchant (optional)'),'Local Market')
 await user.type(screen.getByLabelText('Notes (optional)'),'For home')
 await user.type(screen.getByLabelText('Tags (comma-separated, optional)'),'Home, weekly, home')
 await user.click(screen.getByRole('button',{name:'Save transaction'}))
 expect(loadTransactions()[0]).toMatchObject({id:original.id,dateTime:original.dateTime,merchant:'Local Market',notes:'For home',tags:['home','weekly']})
 expect(screen.getByText('Merchant: Local Market')).toBeVisible()
 expect(screen.getByText('Tags: home, weekly')).toBeVisible()
})

test('deleting the final entry of the final page clamps navigation immediately',async()=>{
 const user=userEvent.setup()
 await setup(Array.from({length:51},(_,index)=>item({description:`Purchase ${index}`})))
 await user.click(screen.getByRole('button',{name:'Next page'}))
 await user.click(screen.getByRole('button',{name:'Next page'}))
 expect(screen.getByText('Page 3 of 3')).toBeVisible()
 await user.click(screen.getByRole('button',{name:'Delete Purchase 0'}))
 await user.click(screen.getByRole('button',{name:'Delete transaction'}))
 expect(screen.getByText('Page 2 of 2')).toBeVisible()
 await user.click(screen.getByRole('button',{name:'Previous page'}))
 expect(screen.getByText('Page 1 of 2')).toBeVisible()
})

test('linked refunds reduce displayed totals and explicit related deletion can be recovered',async()=>{
 const user=userEvent.setup(),original=item()
 await setup([original])
 await user.click(screen.getByRole('button',{name:'Refund Groceries'}))
 const dialog=screen.getByRole('dialog',{name:'Add linked refund'})
 expect(within(dialog).getByText(/not income/)).toBeVisible()
 await user.clear(within(dialog).getByLabelText('Amount (₹)'))
 await user.type(within(dialog).getByLabelText('Amount (₹)'),'40')
 await user.click(within(dialog).getByRole('button',{name:'Save transaction'}))
 expect(loadTransactions()[1]).toMatchObject({type:'expense',refundOf:original.id,amountPaise:4000})
 const totals=screen.getByRole('region',{name:'Filtered totals'})
 expect(within(totals).getByText('₹60.00')).toBeVisible()
 expect(within(totals).getByText('₹0.00')).toBeVisible()
 await user.click(screen.getByRole('button',{name:'Delete Groceries'}))
 const confirmation=screen.getByRole('dialog',{name:'Delete transaction?'})
 expect(within(confirmation).getByRole('button',{name:'Delete transaction'})).toBeDisabled()
 await user.click(within(confirmation).getByRole('checkbox'))
 await user.click(within(confirmation).getByRole('button',{name:'Delete transaction'}))
 expect(loadTransactions()).toEqual([])
 await user.click(screen.getByRole('button',{name:'Recently deleted'}))
 const deletedList=await screen.findByRole('list',{name:'Deleted transactions'})
 const originalRow=within(deletedList).getByText('Groceries',{exact:true}).closest('li')!
 expect(within(deletedList).getAllByRole('button').every(button=>button.textContent==='Restore')).toBe(true)
 await user.click(within(originalRow).getByRole('button',{name:'Restore'}))
 expect(loadTransactions()).toEqual([])
 await user.click(screen.getByRole('button',{name:'Confirm restoration'}))
 expect(loadTransactions().map(item=>item.id)).toEqual([original.id])
})

test('split payment breakdown opens the chosen component without inventing another total record',async()=>{
 const user=userEvent.setup(),splitGroupId=crypto.randomUUID(),upi=item({splitGroupId,amountPaise:30000}),cash=item({splitGroupId,amountPaise:20000,paymentMethod:'Cash'})
 await setup([upi,cash])
 await user.click(screen.getAllByText(/Payment breakdown ·/)[0])
 await user.click(screen.getAllByRole('button',{name:'Edit Cash component'})[0])
 const dialog=screen.getByRole('dialog',{name:'Edit transaction'})
 expect(within(dialog).getByLabelText('Amount (₹)')).toHaveValue('200.00')
 expect(within(dialog).getByRole('region',{name:'Payment breakdown'})).toHaveTextContent('UPI: ₹300.00')
 await user.selectOptions(within(dialog).getByLabelText('Payment method'),'Debit Card')
 await user.click(within(dialog).getByRole('button',{name:'Save transaction'}))
 expect(loadTransactions()).toHaveLength(2)
 expect(loadTransactions().find(item=>item.id===cash.id)).toMatchObject({splitGroupId,paymentMethod:'Debit Card'})
})

test('recently deleted separates record details, sorts newest first and retries a failed load',async()=>{
 const user=userEvent.setup(),now=Date.now()
 await setup([item({description:'Older deleted entry',deletedAt:new Date(now-86400000).toISOString()}),item({description:'लंबा विवरण '+ 'long description '.repeat(8),deletedAt:new Date(now).toISOString()})])
 transactionApi.failReads=true
 await user.click(screen.getByRole('button',{name:'Recently deleted'}))
 const section=screen.getByRole('region',{name:'Recently deleted'})
 expect(await within(section).findByRole('alert')).toHaveTextContent('Check your connection and retry')
 expect(within(section).queryByText('No recoverable transactions.')).not.toBeInTheDocument()
 transactionApi.failReads=false
 await user.click(within(section).getByRole('button',{name:'Retry recently deleted'}))
 const rows=within(await within(section).findByRole('list',{name:'Deleted transactions'})).getAllByRole('listitem')
 expect(rows[0]).toHaveTextContent('लंबा विवरण');expect(rows[1]).toHaveTextContent('Older deleted entry')
 for(const row of rows){
  const restore=within(row).getByRole('button',{name:'Restore'})
  expect(restore.textContent).toBe('Restore');expect(restore).toHaveAccessibleDescription()
  expect(within(row).getByText('Expense · ₹100.00')).toBeInTheDocument()
  expect(row.querySelector('time')).toHaveAttribute('datetime')
 }
})

test('a failed restoration keeps its deleted record and succeeds after retrying confirmation',async()=>{
 const user=userEvent.setup(),record=item({deletedAt:new Date().toISOString()})
 await setup([record]);await user.click(screen.getByRole('button',{name:'Recently deleted'}))
 await user.click(await screen.findByRole('button',{name:'Restore'}))
 const dialog=screen.getByRole('dialog',{name:'Restore transaction?'})
 transactionApi.failWrites=true
 await user.click(within(dialog).getByRole('button',{name:'Confirm restoration'}))
 expect(await within(dialog).findByRole('alert')).toHaveTextContent('Test backend unavailable')
 expect(loadTransactions()).toEqual([])
 expect(screen.getByRole('list',{name:'Deleted transactions'})).toHaveTextContent('Groceries')
 transactionApi.failWrites=false
 await user.click(within(dialog).getByRole('button',{name:'Confirm restoration'}))
 expect(loadTransactions()[0].id).toBe(record.id)
 expect(await screen.findByText('No recoverable transactions.')).toBeInTheDocument()
})
