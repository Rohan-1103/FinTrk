import { expect,test,vi } from 'vitest'
import { AssistantContexts,ContextFailure } from './assistantContext.ts'
import { resolveModelFollowUp, resolveFollowUp } from './assistantFollowUps.ts'
import { calculateQuery } from '@fintrk/transactions/financialQueries'
import { readConfig } from './config.ts'
import type { FinancialQuery,TransactionProposal,InterpretationResponse } from '@fintrk/transactions'
const now=new Date('2026-12-04T10:00Z')
const proposal:TransactionProposal={type:'expense',amountPaise:4000,description:'chai',category:'Food & Drink',paymentMethod:'Cash',dateTime:'2026-12-04T03:00:00.000Z',source:'voice'}
const query:FinancialQuery={metric:'expenditure',category:'Food & Drink',paymentMethod:'UPI',time:{period:'this_month',start:null,end:null},compare:false,comparison:null,goalName:null,language:'English'}
function setup(result?:InterpretationResponse){const contexts=new AssistantContexts(30,()=>now.getTime());const entry=contexts.begin(crypto.randomUUID(),'owner');if(result)contexts.remember(entry,result,'command','manual');entry.busy=false;return {contexts,entry}}
const logging=(proposals=[proposal]):InterpretationResponse=>({status:'proposals',mode:'parser',notice:'',proposals})
test('inherits metric, category and payment method while changing only the requested period/filter',()=>{
 const {entry}=setup({status:'financial',mode:'parser',notice:'',answer:calculateQuery(query,[],{goals:[],contributions:[]},now)})
 expect(resolveFollowUp(entry,'What about yesterday?','manual',now)).toMatchObject({raw:{query:{...query,time:{period:'yesterday',start:null,end:null}}}})
 expect(resolveFollowUp(entry,'And last month?','manual',now)).toMatchObject({raw:{query:{...query,time:{period:'last_month',start:null,end:null}}}})
 expect(resolveFollowUp(entry,'Only groceries.','manual',now)).toMatchObject({raw:{query:{...query,category:'Groceries'}}})
 expect(entry.state).toMatchObject({previousIntent:'FINANCIAL_QUERY',requestedMetric:'expenditure',category:'Food & Drink',dateRange:{start:'2026-12-01',end:'2026-12-31'}})
})
test('references a selected pending transaction without saving and retains unrelated fields',()=>{
 const second={...proposal,description:'bus',category:'Transport' as const}
 const {entry}=setup(logging([proposal,second]))
 expect(resolveFollowUp(entry,'Change it to 35.','manual',now)).toMatchObject({result:{status:'clarification'}})
 expect(resolveFollowUp(entry,'The second one.','manual',now)).toMatchObject({result:{status:'proposals'}})
 expect(entry.state.selectedIndex).toBe(1)
 const changed=resolveFollowUp(entry,'Change it to 35.','manual',now)
 expect(changed).toMatchObject({result:{status:'proposals',proposals:[proposal,{...second,amountPaise:3500}]}})
 expect(resolveFollowUp(entry,'No, I paid through UPI.','manual',now)).toMatchObject({result:{proposals:[proposal,{...second,paymentMethod:'UPI'}]}})
 expect(resolveFollowUp(entry,'Add another 50 for transport.','voice',now)).toMatchObject({result:{status:'proposals',proposals:[proposal,second,{amountPaise:5000,category:'Transport',paymentMethod:'Cash',source:'voice'}]}})
})
test('preserves clock time for date-only follow-ups and constrains uncertain references',()=>{
 const {entry}=setup(logging())
 expect(resolveFollowUp(entry,'What about yesterday?','manual',now)).toMatchObject({result:{proposals:[{...proposal,dateTime:'2026-12-03T03:00:00.000Z'}]}})
 expect(resolveFollowUp(entry,'The second one.','manual',now)).toMatchObject({result:{status:'clarification'}})
 expect(resolveFollowUp(entry,'Only lifestyle.','manual',now)).toMatchObject({result:{status:'clarification'}})
 const empty=setup().entry
 expect(resolveFollowUp(empty,'Change it to 35.','manual',now)).toMatchObject({result:{status:'clarification'}})
})
test('contexts expire with configurable inactivity and isolate owners and conversation IDs',()=>{
 let clock=now.getTime();const contexts=new AssistantContexts(30,()=>clock),id=crypto.randomUUID()
 const entry=contexts.begin(id,'a');entry.busy=false
 expect(()=>contexts.get(id,'b')).toThrow(ContextFailure)
 expect(contexts.begin(crypto.randomUUID(),'a').state.pending).toBeNull()
 clock+=29000;contexts.touch(entry);clock+=29000;expect(contexts.get(id,'a')).toBe(entry)
 clock+=1001;expect(()=>contexts.get(id,'a')).toThrow(/expired/)
 expect(contexts.begin(id,'a').state.previousIntent).toBeNull()
 expect(readConfig({ASSISTANT_CONTEXT_TTL_SECONDS:'60'}).ASSISTANT_CONTEXT_TTL_SECONDS).toBe(60)
 for(const value of ['0','29','1801','invalid'])expect(()=>readConfig({ASSISTANT_CONTEXT_TTL_SECONDS:value})).toThrow()
})
test('clear and new turns invalidate previous confirmations, including a turn that fails',()=>{
 const {entry,contexts}=setup(logging())
 const stamp=contexts.stamp(entry),records=[{...proposal,id:crypto.randomUUID()}]
 contexts.begin(entry.id,'owner',stamp.revision);entry.busy=false
 expect(()=>contexts.reserve('owner',stamp,crypto.randomUUID(),'logging',records)).toThrow(/no longer current/)
 contexts.clear(entry.id,'owner')
 expect(()=>contexts.get(entry.id,'owner')).toThrow(/expired/)
})
test('model context is bounded and excludes record histories, selected IDs and snapshots',()=>{
 const {entry,contexts}=setup(logging())
 entry.state.selectedTransactions=Array.from({length:50},()=>crypto.randomUUID())
 entry.state.clarification={command:'x'.repeat(2000),question:'Which amount?',source:'voice'}
 const summary=JSON.stringify(contexts.modelSummary(entry))
 expect(summary.length).toBeLessThan(2000)
 for(const id of entry.state.selectedTransactions)expect(summary).not.toContain(id)
 expect(summary).not.toContain('x'.repeat(501))
})

test('model-extracted patches preserve other pending proposals and reject ungrounded amounts',()=>{
 const second={...proposal,description:'bus',amountPaise:5000,category:'Transport' as const}
 const {entry}=setup(logging([proposal,second]));entry.state.selectedIndex=1
 const change={metric:null,category:null,paymentMethod:'UPI' as const,time:null,amountPaise:3500,amountEvidence:'35',addAnother:false}
 expect(resolveModelFollowUp(entry,change,'Actually 35, UPI.','manual',now)).toMatchObject({result:{status:'proposals',proposals:[proposal,{...second,amountPaise:3500,paymentMethod:'UPI'}]}})
 expect(resolveModelFollowUp(entry,{...change,amountPaise:4500},'Actually 35, UPI.','manual',now)).toMatchObject({result:{status:'clarification'}})
})

test('expiry timer removes sensitive state without waiting for the next request',()=>{
 vi.useFakeTimers()
 try{
  const contexts=new AssistantContexts(30),entry=contexts.begin(crypto.randomUUID(),'owner')
  contexts.remember(entry,logging(),'raw command','manual');entry.busy=false
  const entries=(contexts as unknown as {entries:Map<string,unknown>}).entries
  expect(entries.size).toBe(1)
  vi.advanceTimersByTime(30_001)
  expect(entries.size).toBe(0)
 }finally{vi.useRealTimers()}
})
