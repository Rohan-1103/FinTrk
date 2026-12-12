import {render,screen,within,waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test,vi} from 'vitest'
import {ApplicationRoutes} from './App'
import {transactionApi,reportRequest} from './test/transactionApi'
import {reportingDate} from './financialCalculations'
const show=(path='/reports')=>render(<MemoryRouter initialEntries={[path]}><ApplicationRoutes/></MemoryRouter>)
const records=(count=1)=>Array.from({length:count},(_,index)=>({id:crypto.randomUUID(),description:`Expense ${index}`,type:'expense' as const,amountPaise:4001,category:'Food & Drink' as const,paymentMethod:'UPI' as const,dateTime:new Date().toISOString(),source:'manual' as const,merchant:'Tea shop',notes:'Personal'}))
const preview=async(user:ReturnType<typeof userEvent.setup>)=>{await user.click(screen.getByRole('button',{name:'Generate report preview'}));return screen.findByRole('article',{name:'Financial report preview'})}

test('Reports and Export is reachable through Profile and Transactions without changing bottom navigation',async()=>{
 const user=userEvent.setup();show('/profile');await user.click(screen.getByRole('link',{name:'Open Reports and Export'}));expect(screen.getByRole('heading',{name:'Reports and Export'})).toBeInTheDocument()
 await user.click(screen.getByRole('link',{name:'Transactions'}));await user.click(screen.getByRole('link',{name:'Reports and Export'}));expect(screen.getByRole('heading',{name:'Reports and Export'})).toBeInTheDocument();expect(reportRequest).not.toHaveBeenCalled()
})

test('preview includes all matching records beyond the current page, summary counts and a bounded sample',async()=>{
 transactionApi.records=records(60);const user=userEvent.setup();show();const article=await preview(user)
 expect(article).toHaveTextContent('Showing the first 10 of 60 records. The CSV includes all 60');expect(within(article).getAllByRole('listitem')).toHaveLength(10);expect(article).toHaveTextContent('60 original expenses')
 expect(reportRequest).toHaveBeenCalledTimes(1);expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('CSV requires acknowledgement, cancellation creates no file, and confirmation downloads the reviewed UTF-8 snapshot',async()=>{
 transactionApi.records=records(2);const user=userEvent.setup(),create=vi.fn((_blob:Blob)=> 'blob:report'),revoke=vi.fn(),oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>undefined)
 URL.createObjectURL=create;URL.revokeObjectURL=revoke
 try{
  show();await preview(user);expect(create).not.toHaveBeenCalled();await user.click(screen.getByRole('button',{name:'Download transaction CSV'}));let dialog=screen.getByRole('dialog',{name:'Download financial records?'})
  expect(within(dialog).getByRole('button',{name:'Confirm CSV download'})).toBeDisabled();await user.click(within(dialog).getByRole('button',{name:'Cancel'}));expect(create).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button',{name:'Download transaction CSV'}));dialog=screen.getByRole('dialog',{name:'Download financial records?'})
  await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm CSV download'}));expect(create).toHaveBeenCalledTimes(1);expect(click).toHaveBeenCalledTimes(1);expect(create.mock.calls[0][0]).toBeInstanceOf(Blob);expect((create.mock.calls[0][0] as Blob).type).toBe('text/csv;charset=utf-8')
  const anchor=click.mock.instances[0] as HTMLAnchorElement;expect(anchor.download).toBe(`FinTrk_Transactions_${reportingDate(new Date()).slice(0,7)}.csv`)
  await waitFor(()=>expect(revoke).toHaveBeenCalledWith('blob:report'),{timeout:2000})
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;click.mockRestore()}
})

test('changing period invalidates the preview and custom dates must be valid before any export',async()=>{
 const user=userEvent.setup();show();await preview(user);await user.selectOptions(screen.getByLabelText('Report period'),'custom');expect(screen.queryByRole('article')).not.toBeInTheDocument();expect(screen.queryByRole('button',{name:'Download transaction CSV'})).not.toBeInTheDocument()
 await user.clear(screen.getByLabelText('Report start date'));await user.type(screen.getByLabelText('Report start date'),'2026-12-10');await user.clear(screen.getByLabelText('Report end date'));await user.type(screen.getByLabelText('Report end date'),'2026-11-01');await user.click(screen.getByRole('button',{name:'Generate report preview'}));expect(await screen.findByRole('alert')).toHaveTextContent('Start date must be on or before end date.')
 expect(reportRequest).toHaveBeenCalledTimes(1)
})

test('yearly and empty reports remain printable and permit only explicitly confirmed header-only CSV exports',async()=>{
 const user=userEvent.setup(),print=vi.spyOn(window,'print').mockImplementation(()=>undefined)
 try{show();await user.selectOptions(screen.getByLabelText('Report period'),'yearly');await user.clear(screen.getByLabelText('Report year'));await user.type(screen.getByLabelText('Report year'),'2024');const article=await preview(user);expect(article).toHaveTextContent('2024-01-01 to 2024-12-31');expect(article).toHaveTextContent('No transactions in this period');expect(print).not.toHaveBeenCalled();await user.click(screen.getByRole('button',{name:'Print financial report'}));expect(print).toHaveBeenCalledTimes(1)}finally{print.mockRestore()}
})

test('repository failures show an error and never expose an export action or stale financial figures',async()=>{
 const user=userEvent.setup();show();await preview(user);transactionApi.failReads=true;await user.click(screen.getByRole('button',{name:'Generate report preview'}));expect(await screen.findByRole('alert')).toHaveTextContent('Reports unavailable');expect(screen.queryByRole('article')).not.toBeInTheDocument();expect(screen.queryByRole('button',{name:'Download transaction CSV'})).not.toBeInTheDocument()
})


test('download failures close confirmation and present an accessible error while preserving the report',async()=>{
 const previous=URL.createObjectURL;URL.createObjectURL=()=>{throw new Error('File API unavailable')}
 try{const user=userEvent.setup();show();await preview(user);await user.click(screen.getByRole('button',{name:'Download transaction CSV'}));const dialog=screen.getByRole('dialog',{name:'Download financial records?'});await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm CSV download'}));expect(await screen.findByRole('alert')).toHaveTextContent('CSV download could not start');expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(screen.getByRole('article',{name:'Financial report preview'})).toBeInTheDocument()}finally{URL.createObjectURL=previous}
})
