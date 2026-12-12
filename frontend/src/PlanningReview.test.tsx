import {render,screen,within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {expect,test,vi} from 'vitest'
import PlanningReview from './PlanningReview'
import {type Goal,type PlanningResponse} from '@fintrk/transactions'
import {withTransactionApi,guestDataApi} from './test/transactionApi'
const goal:Goal={id:crypto.randomUUID(),name:'Vacation',type:'savings',period:'custom',startDate:'2026-12-01',endDate:'2026-12-31',targetPaise:5000000,category:null}
const stamp={id:crypto.randomUUID(),revision:1,expiresAt:Date.now()+300000,ttlSeconds:300}
const plan=(patch:Partial<PlanningResponse>={}):PlanningResponse=>({request:{intent:'CREATE_GOAL',language:'English',name:'Vacation',category:null,period:null,startDate:null,endDate:'2026-12-31',amountPaise:5000000,amountEvidence:'50000',metric:'progress'},candidates:[{before:null,after:goal}],contribution:null,expectedContributions:[],answer:null,...patch})
test('editable planning proposal does not save until explicit confirmation and displays the allocation disclaimer',async()=>{
 const done=vi.fn(),cancel=vi.fn(),request=vi.fn(async(_url:unknown,options?:RequestInit)=>{const body=JSON.parse(String(options!.body));guestDataApi.goals={goals:[body.mutation.after],contributions:[]};return new Response(JSON.stringify(guestDataApi.goals))})
 vi.stubGlobal('fetch',withTransactionApi(request))
 const user=userEvent.setup()
 render(<PlanningReview plan={plan()} conversation={stamp} onResult={vi.fn()} onDone={done} onCancel={cancel} onBusy={vi.fn()}/>)
 expect(screen.getByText(/not verified bank balances/)).toBeInTheDocument()
 await user.click(screen.getByRole('button',{name:'Edit proposal'}))
 const dialog=screen.getByRole('dialog'),amount=within(dialog).getByLabelText('Target amount (₹)')
 await user.clear(amount);await user.type(amount,'60000')
 await user.click(within(dialog).getByRole('button',{name:'Use revised plan'}))
 expect(request).not.toHaveBeenCalled();expect(done).not.toHaveBeenCalled()
 expect(screen.getByRole('region',{name:'Proposed'})).toHaveTextContent('₹60,000.00')
 await user.click(screen.getByRole('button',{name:'Confirm plan'}))
 expect(request).toHaveBeenCalledTimes(1)
 expect(JSON.parse(String(request.mock.calls[0][1]!.body))).toMatchObject({confirmation:'CONFIRM_PLAN',mutation:{operation:'create',after:{targetPaise:6000000}}})
 expect(done).toHaveBeenCalledTimes(1)
})
test('cancellation does not send a mutation, ambiguous choices require selection and queries have no confirm button',async()=>{
 const cancel=vi.fn(),request=vi.fn(),user=userEvent.setup()
 vi.stubGlobal('fetch',withTransactionApi(request))
 const view=render(<PlanningReview plan={plan()} conversation={stamp} onResult={vi.fn()} onDone={vi.fn()} onCancel={cancel} onBusy={vi.fn()}/>)
 await user.click(screen.getByRole('button',{name:'Cancel'}));expect(cancel).toHaveBeenCalled();expect(request).not.toHaveBeenCalled()
 view.unmount()
 const ambiguous=plan({candidates:[{before:goal,after:null},{before:{...goal,id:crypto.randomUUID(),name:'Holiday'},after:null}]})
 const next=vi.fn();request.mockResolvedValue(new Response(JSON.stringify({status:'planning',mode:'parser',notice:'',plan:plan(),conversation:{...stamp,revision:2}})))
 const second=render(<PlanningReview plan={ambiguous} conversation={stamp} onResult={next} onDone={vi.fn()} onCancel={cancel} onBusy={vi.fn()}/>)
 expect(screen.queryByRole('button',{name:'Confirm plan'})).not.toBeInTheDocument()
 await user.click(screen.getByRole('button',{name:/Holiday/}));expect(next).toHaveBeenCalled()
 second.unmount()
 render(<PlanningReview plan={plan({answer:{name:'Vacation',type:'savings',currentPaise:1000000,targetPaise:5000000,remainingPaise:4000000,percentage:20,daysRemaining:20,requiredDailyPaise:200000,trajectoryPaise:1500000,trajectoryState:'behind'}})} conversation={stamp} onResult={next} onDone={vi.fn()} onCancel={cancel} onBusy={vi.fn()}/>)
 expect(screen.getByText('Behind')).toBeInTheDocument();expect(screen.getByText(/Linear target by today: ₹15,000.00/)).toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'Confirm plan'})).not.toBeInTheDocument()
})
test('confirmation retry keeps its request ID and amount fixed after a failed request',async()=>{
 const request=vi.fn(async()=>new Response(JSON.stringify({error:'Try again'}),{status:503})),user=userEvent.setup()
 vi.stubGlobal('fetch',withTransactionApi(request))
 render(<PlanningReview plan={plan({candidates:[{before:goal,after:null}],contribution:{id:crypto.randomUUID(),goalId:goal.id,date:'2026-12-05',amountPaise:200000,direction:'withdrawal'}})} conversation={stamp} onResult={vi.fn()} onDone={vi.fn()} onCancel={vi.fn()} onBusy={vi.fn()}/>)
 await user.click(screen.getByRole('button',{name:'Confirm plan'}));await screen.findByRole('alert')
 expect(screen.getByLabelText('Allocation amount (₹)')).toBeDisabled()
 await user.click(screen.getByRole('button',{name:'Confirm plan'}))
 expect(request.mock.calls[0]).toEqual(request.mock.calls[1])
})
