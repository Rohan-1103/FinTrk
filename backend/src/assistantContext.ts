import type {RecurringRule} from '@fintrk/transactions/recurring'
import type {PlanningResponse,PlanningIntent} from '@fintrk/transactions'
import { indiaDateTime } from './interpretation.ts'
import { isDeepStrictEqual } from 'node:util'
import type { ClarificationContext, ConversationConfirmation, ConversationStamp, CorrectionIntent, CorrectionProposal, FinancialQuery, InterpretationResponse, Transaction, TransactionProposal } from '@fintrk/transactions'
import type { ReportingRange } from '@fintrk/transactions/financialCalculations'

export class ContextFailure extends Error { readonly status:number; constructor(status:number,message:string){super(message);this.status=status} }
export type ConversationState = {
  previousIntent:'LOG_TRANSACTION'|'FINANCIAL_QUERY'|CorrectionIntent['intent']|PlanningIntent['intent']|'CREATE_RECURRING_RULE'|'QUERY_RECURRING_RULES'|null
  selectedTransactions:string[]; selectedIndex:number|null
  requestedMetric:FinancialQuery['metric']|null; category:FinancialQuery['category']; dateRange:ReportingRange|null
  query:FinancialQuery|null; correctionIntent:CorrectionIntent|null; clarification:(ClarificationContext & {source:TransactionProposal['source']})|null
  pending: {kind:'logging';proposals:TransactionProposal[]}|{kind:'correction';proposal:CorrectionProposal}|null
  recurringRule:RecurringRule|null
  plan:PlanningResponse|null
  lastProposal:TransactionProposal|null
}
export type ConversationEntry = { id:string; owner:string; revision:number; expiresAt:number; busy:boolean; state:ConversationState; confirmed?:{requestId:string;operation:string;value:unknown}; timer?:ReturnType<typeof setTimeout> }
const emptyState=():ConversationState=>({recurringRule:null,plan:null,previousIntent:null,selectedTransactions:[],selectedIndex:null,requestedMetric:null,category:null,dateRange:null,query:null,correctionIntent:null,clarification:null,pending:null,lastProposal:null})
export class AssistantContexts {
  private entries=new Map<string,ConversationEntry>()
  readonly ttlSeconds:number
  private clock:()=>number
  constructor(ttlSeconds=300,clock:()=>number=Date.now){this.ttlSeconds=ttlSeconds;this.clock=clock}
  private remove(entry:ConversationEntry){clearTimeout(entry.timer);this.entries.delete(entry.id)}
  clearOwner(owner:string){for(const entry of this.entries.values())if(entry.owner===owner){entry.state=emptyState();delete entry.confirmed;this.remove(entry)}}
  private schedule(entry:ConversationEntry){
    clearTimeout(entry.timer)
    entry.timer=setTimeout(()=>{ if(entry.expiresAt<=this.clock())this.remove(entry);else this.schedule(entry) },Math.max(1,entry.expiresAt-this.clock()))
    entry.timer.unref()
  }
  get(id:string,owner:string,create=false){
    let entry=this.entries.get(id)
    if(entry && entry.expiresAt<=this.clock()){this.remove(entry);entry=undefined}
    if(entry && entry.owner!==owner)throw new ContextFailure(403,'This conversation belongs to a different session. Start a new conversation.')
    if(!entry){
      if(!create)throw new ContextFailure(410,'Conversation expired. Start a new conversation and review a new proposal.')
      if(this.entries.size>=1000)throw new ContextFailure(503,'Assistant conversation capacity is busy. Try again shortly.')
      entry={id,owner,revision:0,expiresAt:this.clock()+this.ttlSeconds*1000,busy:false,state:emptyState()}
      this.entries.set(id,entry);this.schedule(entry)
    }
    return entry
  }
  begin(id:string,owner:string,revision?:number){
    const entry=this.get(id,owner,revision===undefined)
    if(entry.busy)throw new ContextFailure(409,'Wait for the pending assistant operation to finish.')
    if(revision!==undefined && revision!==entry.revision)throw new ContextFailure(409,'This conversation changed. Start a new conversation or use its latest response.')
    entry.busy=true
    // Immediately invalidate the old confirmation, including on failed or cancelled interpretation.
    entry.revision++;entry.confirmed=undefined;entry.state.plan=null;entry.state.recurringRule=null;this.touch(entry)
    return entry
  }
  touch(entry:ConversationEntry){entry.expiresAt=this.clock()+this.ttlSeconds*1000;this.schedule(entry)}
  stamp(entry:ConversationEntry):ConversationStamp{return {id:entry.id,revision:entry.revision,expiresAt:entry.expiresAt,ttlSeconds:this.ttlSeconds}}
  clear(id:string,owner:string){const entry=this.get(id,owner);this.remove(entry)}
  remember(entry:ConversationEntry,result:InterpretationResponse,text:string,source:TransactionProposal['source']){
    const state=entry.state
    state.clarification=null
    state.recurringRule=result.status==='recurring'?result.recurring.proposedRule:null
    state.plan=result.status==='planning'?result.plan:null
    if(result.status==='recurring'){state.previousIntent=result.recurring.intent.intent;state.pending=null;state.query=null;state.lastProposal=null;state.selectedTransactions=[];state.selectedIndex=null;state.correctionIntent=null}
    else if(result.status==='planning'){state.previousIntent=result.plan.request.intent;state.query=null;state.pending=null;state.selectedTransactions=[];state.selectedIndex=null;state.correctionIntent=null;state.lastProposal=null;state.requestedMetric=null;state.dateRange=null;state.category=result.plan.request.category}
    else if(result.status==='financial'){
      state.correctionIntent=null;state.previousIntent='FINANCIAL_QUERY';state.query=result.answer.query;state.requestedMetric=result.answer.query.metric;state.category=result.answer.query.category;state.dateRange=result.answer.range
      state.selectedTransactions=result.answer.current.transactions.slice(0,50).map(item=>item.id);state.selectedIndex=state.selectedTransactions.length===1?0:null;state.pending=null
    }else if(result.status==='proposals'){
      state.correctionIntent=null;state.previousIntent='LOG_TRANSACTION';state.query=null;state.pending={kind:'logging',proposals:result.proposals};state.lastProposal=result.proposals.at(-1)!;state.selectedTransactions=[]
      if(state.selectedIndex===null || state.selectedIndex>=result.proposals.length)state.selectedIndex=result.proposals.length===1?0:null
      state.category=result.proposals[state.selectedIndex??0]?.category??null
    }else if(result.status==='correction'){
      const candidate=result.proposal.candidates[0]
      if(state.correctionIntent && candidate?.after && result.proposal.intent==='UPDATE_TRANSACTION'){
        const {before,after}=candidate
        const date=indiaDateTime(new Date(after.dateTime))
        state.correctionIntent={...state.correctionIntent,intent:'UPDATE_TRANSACTION',changes:{
          amountPaise:before.amountPaise===after.amountPaise?null:after.amountPaise,amountEvidence:null,
          description:before.description===after.description?null:after.description,type:before.type===after.type?null:after.type,
          category:before.category===after.category?null:after.category,paymentMethod:before.paymentMethod===after.paymentMethod?null:after.paymentMethod,
          date:before.dateTime===after.dateTime?null:date.date,time:before.dateTime===after.dateTime?null:date.time,
        }}
      }
      state.previousIntent=result.proposal.intent;state.query=null;state.pending={kind:'correction',proposal:result.proposal};state.selectedTransactions=result.proposal.candidates.map(item=>item.before.id);state.selectedIndex=result.proposal.candidates.length===1?0:null
    }else{
      state.clarification={command:(result.contextText??text).slice(-2000),question:result.question,source}
      // A clarification suspends any previous confirmation until a revised proposal is returned.
    }
    this.touch(entry)
  }
  reserve(owner:string,confirmation:ConversationConfirmation,requestId:string,operation:'update'|'remove'|'logging',value:Transaction[]|{expected:Transaction;patch?:Partial<Transaction>}){
    const entry=this.get(confirmation.id,owner)
    if(entry.busy || entry.revision!==confirmation.revision)throw new ContextFailure(409,'This proposal is no longer current. Review the revised proposal and confirm again.')
    if(entry.confirmed?.requestId===requestId){
      if(entry.confirmed.operation!==operation || !isDeepStrictEqual(entry.confirmed.value,value))throw new ContextFailure(409,'Conflicting confirmation retry.')
      entry.busy=true;this.touch(entry);return entry
    }
    const pending=entry.state.pending
    if(operation==='logging'){
      if(pending?.kind!=='logging' || !Array.isArray(value))throw new ContextFailure(409,'There is no pending transaction proposal.')
      const proposals=value.map(({id:_id,...item})=>item)
      // Review may edit fields; IDs and requested proposal count are still explicitly confirmed.
      if(!proposals.length || proposals.length>pending.proposals.length)throw new ContextFailure(409,'Review the latest transaction proposal.')
    }else{
      if(pending?.kind!=='correction' || Array.isArray(value))throw new ContextFailure(409,'There is no pending correction proposal.')
      const candidate=pending.proposal.candidates.find(item=>isDeepStrictEqual(item.before,value.expected))
      if(!candidate || (operation==='remove' ? pending.proposal.intent!=='DELETE_TRANSACTION' : pending.proposal.intent!=='UPDATE_TRANSACTION' || !isDeepStrictEqual({...candidate.before,...value.patch},candidate.after)))throw new ContextFailure(409,'Review and confirm the current proposed change.')
    }
    if(entry.state.clarification)throw new ContextFailure(409,'Answer the clarification and review a new proposal first.')
    entry.busy=true;this.touch(entry)
    return entry
  }
  committed(entry:ConversationEntry,records:Transaction[],affectedIds:string[],template?:TransactionProposal){
    entry.state.pending=null;entry.state.clarification=null;entry.state.selectedTransactions=affectedIds.filter(id=>records.some(item=>item.id===id));entry.state.selectedIndex=entry.state.selectedTransactions.length===1?0:null
    if(template)entry.state.lastProposal=template
    this.touch(entry)
  }
  async confirm(owner:string,stamp:ConversationConfirmation,requestId:string,operation:'update'|'remove'|'logging',value:Transaction[]|{expected:Transaction;patch?:Partial<Transaction>},action:()=>Promise<Transaction[]>){
    const entry=this.reserve(owner,stamp,requestId,operation,value)
    try {
      const records=await action()
      const ids=Array.isArray(value)?value.map(item=>item.id):[value.expected.id]
      const latest=records.find(item=>item.id===ids.at(-1))
      const template=latest?(({id:_id,...proposal})=>proposal)(latest):undefined
      this.committed(entry,records,ids,template)
      entry.confirmed={requestId,operation,value:structuredClone(value)}
      return records
    }finally{entry.busy=false}
  }
  modelSummary(entry:ConversationEntry){
    const state=entry.state
    const selected=state.pending?.kind==='logging'?state.pending.proposals[state.selectedIndex??0]:undefined
    // No transaction history, record IDs, repository snapshots or raw transcript history.
    return {previousIntent:state.previousIntent,query:state.query,selectedCount:state.selectedTransactions.length,selectedOrdinal:state.selectedIndex===null?null:state.selectedIndex+1,pendingKind:state.pending?.kind??null,pendingCount:state.pending?.kind==='logging'?state.pending.proposals.length:state.pending?.kind==='correction'?state.pending.proposal.candidates.length:0,proposedTransaction:selected?{type:selected.type,amountPaise:selected.amountPaise,description:selected.description.slice(0,80),category:selected.category,paymentMethod:selected.paymentMethod,dateTime:selected.dateTime}:null,activeClarification:state.clarification?{question:state.clarification.question.slice(0,300),command:state.clarification.command.slice(0,500)}:null}
  }
}
