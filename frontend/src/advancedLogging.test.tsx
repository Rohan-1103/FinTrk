import {render,screen,fireEvent,waitFor} from '@testing-library/react'
import {expect,test,vi} from 'vitest'
import TransactionReview from './TransactionReview'
import {formatTransactionDate} from './transactionModel'
import {transactionApi} from './test/transactionApi'
import type {TransactionProposal} from '@fintrk/transactions'
const proposal:TransactionProposal={type:'expense',amountPaise:30000,description:'Dinner',category:'Food & Drink',paymentMethod:'UPI',dateTime:'2026-12-03T12:30:00.000Z',source:'voice',timePrecision:'evening'}
test('day-part review labels uncertainty and requires confirmation',async()=>{
 const saved=vi.fn()
 render(<TransactionReview proposals={[proposal]} onSaved={saved}/>)
 expect(screen.getByText(/evening; exact time not specified/)).toBeInTheDocument()
 expect(transactionApi.records).toEqual([])
 fireEvent.click(screen.getByRole('button',{name:'Confirm and save all'}))
 await waitFor(()=>expect(saved).toHaveBeenCalledOnce())
 expect(transactionApi.records[0]).toMatchObject({timePrecision:'evening',amountPaise:30000})
})
test('an explicit clock edit removes uncertainty while unedited exact timestamps keep their original display',async()=>{
 expect(formatTransactionDate(proposal)).toContain('evening; exact time not specified')
 expect(formatTransactionDate({...proposal,timePrecision:'day'})).toContain('time not specified')
 expect(formatTransactionDate({...proposal,timePrecision:undefined})).not.toContain('not specified')
 const saved=vi.fn()
 render(<TransactionReview proposals={[proposal]} onSaved={saved}/>)
 fireEvent.change(screen.getByLabelText('Date and time (Asia/Kolkata)'),{target:{value:'2026-12-03T19:15:00'}})
 expect(screen.queryByText(/sorting anchor/)).not.toBeInTheDocument()
 fireEvent.click(screen.getByRole('button',{name:'Confirm and save all'}))
 await waitFor(()=>expect(saved).toHaveBeenCalledOnce())
 expect(transactionApi.records[0].timePrecision).toBeNull()
 expect(transactionApi.records[0].dateTime).toBe('2026-12-03T13:45:00.000Z')
})
