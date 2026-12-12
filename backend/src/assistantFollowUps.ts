import { parseSimpleCommand } from './fallbackParser.ts'
import { mergeSimpleClarification } from './clarification.ts'
import { numericEvidence, indiaDateTime, resolveDateTime } from './interpretation.ts'
import { type ContextualChange,amountInputSchema,categories,paymentMethods,transactionProposalSchema,transactionSchema,type InterpretationResponse,type TransactionProposal,type CorrectionProposal } from '@fintrk/transactions'
import { resolveQueryRange } from '@fintrk/transactions/financialQueries'
import type { ConversationEntry } from './assistantContext.ts'

export type FollowUpResolution={result:InterpretationResponse;retainSelection?:boolean}|{raw:unknown;evidence?:string}|{selectedPatch:Partial<TransactionProposal>;preserveTime?:boolean}|null
export function resolveFollowUp(entry:ConversationEntry,text:string,source:TransactionProposal['source'],now:Date):FollowUpResolution {
 const value=text.trim().replace(/[.!?]+$/,'').trim()
 const state=entry.state
 const clarify=(question:string):InterpretationResponse=>({status:'clarification',mode:'parser',notice:'Nothing has been saved or changed.',question})
 const ordinal=value.match(/^(?:the |choose |select )?(first|second|third|fourth|fifth|\d+)(?: one| transaction)?$/i)
 if(ordinal && (!state.clarification || state.pending || state.selectedTransactions.length)){
  const words=['first','second','third','fourth','fifth'];const index=/^\d+$/.test(ordinal[1])?Number(ordinal[1])-1:words.indexOf(ordinal[1].toLowerCase())
  const count=state.pending?.kind==='logging'?state.pending.proposals.length:state.selectedTransactions.length
  if(index<0 || index>=count)return {result:clarify('That transaction number is not in the current list. Please select one of the displayed transactions.')}
  state.selectedIndex=index
  if(state.pending?.kind==='correction')return {result:{status:'correction',mode:'parser',notice:'Selected transaction. Review and explicitly confirm the proposed change.',proposal:{...state.pending.proposal,candidates:[state.pending.proposal.candidates[index]]}} satisfies InterpretationResponse}
  if(state.pending?.kind==='logging')return {result:{status:'proposals',mode:'parser',notice:`Selected transaction ${index+1}. Additional changes apply to this proposal. Confirm explicitly to save.`,proposals:state.pending.proposals} satisfies InterpretationResponse}
  return {result:clarify(`Selected transaction ${index+1}. What would you like to change?`),retainSelection:true}
 }
 const period=value.match(/^(?:(?:what|how) about |and |only )?(today|yesterday|this week|last week|this month|last month|this year|last year)$/i)
 const category=value.match(/^only (.+)$/i)
 const payment=value.match(/^(?:no[, ]+)?(?:i paid (?:through|via|by)|(?:use|only|via)) (.+)$/i)
 const amount=value.match(/^(?:no[, ]+)?(?:change (?:it|that|the amount) to|make (?:it|that)|(?:it was|the amount was)) (\d+(?:\.\d{1,2})?)(?: rupees)?$/i)
 const addition=value.match(/^add another (\d+(?:\.\d{1,2})?)(?: rupees)? (?:for|on) (.+)$/i)
 if(state.clarification && !state.pending && !state.query && !state.selectedTransactions.length && (payment||amount)){
  let command=state.clarification.command
  if(payment){
    const method=paymentMethods.find(item=>item.toLowerCase()===payment[1].toLowerCase())
    if(!method)return {result:clarify('Which existing payment method do you mean?')}
    command=command.replace(/\s+via\s+.+$/i,'')+` via ${method}`
  }
  if(amount){const merged=mergeSimpleClarification(command,amount[1]);if(!merged)return {result:clarify('Please give the complete revised command with its exact amount and description.')};command=merged}
  return {raw:parseSimpleCommand(command),evidence:command}
 }
 const isFollowUp=Boolean(period||category||payment||amount||addition)
 if(!isFollowUp)return null
 if(period && state.query){
  const query={...state.query,time:{period:period[1].toLowerCase().replaceAll(' ','_') as NonNullable<typeof state.query>['time']['period'],start:null,end:null},comparison:null}
  return {raw:{query},evidence:undefined}
 }
 const canonicalCategory=(input:string)=>categories.find(item=>item.toLowerCase()===input.toLowerCase())??({food:'Food & Drink',grocery:'Groceries',groceries:'Groceries',transport:'Transport'} as const)[input.toLowerCase() as 'food']??null
 if(category && state.query){
  const selected=canonicalCategory(category[1]);if(!selected)return {result:clarify('Which existing category do you mean?')}
  return {raw:{query:{...state.query,category:selected}},evidence:undefined}
 }
 if(payment && state.query){
  const selected=paymentMethods.find(item=>item.toLowerCase()===payment[1].toLowerCase());if(!selected)return {result:clarify('Which existing payment method do you mean?')}
  return {raw:{query:{...state.query,paymentMethod:selected}},evidence:undefined}
 }
 if(addition){
  const parsed=amountInputSchema.safeParse(addition[1]),selected=canonicalCategory(addition[2])
  if(!parsed.success || !selected)return {result:clarify('Give a positive exact amount and an existing expense category.')}
  const prior=state.pending?.kind==='logging'?state.pending.proposals[state.selectedIndex??state.pending.proposals.length-1]:state.lastProposal
  const proposal=transactionProposalSchema.parse({type:'expense',amountPaise:parsed.data,description:addition[2],category:selected,paymentMethod:prior?.paymentMethod??'Unspecified',dateTime:prior?.dateTime??now.toISOString(),source})
  const proposals=state.pending?.kind==='logging'?[...state.pending.proposals,proposal]:[proposal]
  if(proposals.length>10)return {result:clarify('Review and confirm or clear the current proposals before adding more. At most ten are supported.')}
  state.selectedIndex=proposals.length-1
  return {result:{status:'proposals',mode:'parser',notice:'Another transaction proposed. Review all entries and confirm explicitly; nothing has been saved.',proposals} satisfies InterpretationResponse}
 }
 if(state.correctionIntent && (period || category || (payment && state.pending?.kind==='correction' && state.pending.proposal.intent==='DELETE_TRANSACTION'))){
  const reference={...state.correctionIntent.reference}
  if(period){const range=resolveQueryRange({period:period[1].toLowerCase().replaceAll(' ','_') as 'today',start:null,end:null},now);if(range.start!==range.end)return {result:clarify('Choose one date to identify the transaction.')};reference.date=range.start}
  if(category){const selected=canonicalCategory(category[1]);if(!selected)return {result:clarify('Which existing category do you mean?')};reference.category=selected}
  if(payment){const selected=paymentMethods.find(item=>item.toLowerCase()===payment[1].toLowerCase());if(!selected)return {result:clarify('Which existing payment method do you mean?')};reference.paymentMethod=selected}
  return {raw:{correction:{...state.correctionIntent,reference}}}
 }
 if(state.pending?.kind==='correction' && state.pending.proposal.intent==='DELETE_TRANSACTION' && !amount)return {result:clarify('Give a complete revised deletion command so I can match its details again.')}
 const patch:Partial<TransactionProposal>={}
 if(amount){const parsed=amountInputSchema.safeParse(amount[1]);if(!parsed.success)return {result:clarify('Give a positive amount with at most two decimal places.')};patch.amountPaise=parsed.data}
 if(payment){const selected=paymentMethods.find(item=>item.toLowerCase()===payment[1].toLowerCase());if(!selected)return {result:clarify('Which existing payment method do you mean?')};patch.paymentMethod=selected}
 if(category){const selected=canonicalCategory(category[1]);if(!selected)return {result:clarify('Which existing category do you mean?')};patch.category=selected}
 if(period){const range=resolveQueryRange({period:period[1].toLowerCase().replaceAll(' ','_') as 'today',start:null,end:null},now);if(range.start!==range.end)return {result:clarify('Choose one transaction date, not a reporting period.')};patch.dateTime=new Date(`${range.start}T12:00:00+05:30`).toISOString()}
 if(state.pending?.kind==='logging'){
  if(!state.pending.proposals.length)return {result:clarify('There are no pending transactions. Give a complete command first.')}
  if(state.selectedIndex===null)return {result:clarify('Which proposed transaction do you mean? Say “the second one” or give its number.')}
  const proposals=state.pending.proposals.map((proposal,index)=>index===state.selectedIndex?transactionProposalSchema.parse({...proposal,...patch,...(period && patch.dateTime?{dateTime:resolveDateTime(indiaDateTime(new Date(patch.dateTime)).date,indiaDateTime(new Date(proposal.dateTime)).time,now)!}:{})}):proposal)
  return {result:{status:'proposals',mode:'parser',notice:'Proposal revised. Review and confirm it again; nothing has been saved.',proposals} satisfies InterpretationResponse}
 }
 if(state.pending?.kind==='correction'){
  let candidates=state.pending.proposal.candidates
  if(state.selectedIndex!==null)candidates=candidates.slice(state.selectedIndex,state.selectedIndex+1)
  const proposal:CorrectionProposal={...state.pending.proposal,intent:'UPDATE_TRANSACTION',candidates:candidates.map(item=>({before:item.before,after:transactionSchema.parse({...item.before,...item.after,...patch,...(period && patch.dateTime?{dateTime:resolveDateTime(indiaDateTime(new Date(patch.dateTime)).date,indiaDateTime(new Date(item.after?.dateTime??item.before.dateTime)).time,now)!}:{})})}))}
  return {result:{status:'correction',mode:'parser',notice:'Proposal revised. Select a transaction if needed, review the new values and confirm again.',proposal} satisfies InterpretationResponse}
 }
 if(state.selectedTransactions.length)return {selectedPatch:patch,preserveTime:Boolean(period)}
 return {result:clarify('There is no active transaction or query to apply this to. Give a complete command first.')}
}

// The model extracts changed parameters only; inheritance and batch preservation remain deterministic.
export function resolveModelFollowUp(entry:ConversationEntry,change:ContextualChange,text:string,source:TransactionProposal['source'],now:Date):FollowUpResolution{
 const clarify=(question:string)=>({result:{status:'clarification',mode:'groq',notice:'Nothing has been saved or changed.',question} satisfies InterpretationResponse})
 if(change.amountPaise!==null){
  if(!change.amountEvidence || !text.normalize('NFKC').toLocaleLowerCase().includes(change.amountEvidence.normalize('NFKC').toLocaleLowerCase()))return clarify('Please give the exact amount in your command.')
  const amount=numericEvidence(change.amountEvidence)
  if(amount && (!amount.success || amount.data!==change.amountPaise))return clarify('Please confirm the exact amount; the extracted value does not match your command.')
 }else if(change.amountEvidence!==null)return clarify('Please give a valid amount.')
 if(!Object.entries(change).some(([key,value])=>key==='addAnother'?value:value!==null))return clarify('Which parameter should change?')
 if(entry.state.query && !change.addAnother && change.amountPaise===null){
  return {raw:{query:{...entry.state.query,...(change.metric?{metric:change.metric}:{}),...(change.category?{category:change.category}:{}),...(change.paymentMethod?{paymentMethod:change.paymentMethod}:{}),...(change.time?{time:change.time,comparison:null}:{})}}}
 }
 if(change.metric)return clarify('Ask a financial query with its metric and reporting period.')
 if(entry.state.correctionIntent && !change.addAnother && (change.category || change.time || (change.paymentMethod && entry.state.pending?.kind==='correction' && entry.state.pending.proposal.intent==='DELETE_TRANSACTION' && change.amountPaise===null))){
  const previous=entry.state.correctionIntent,reference={...previous.reference},changes={...previous.changes}
  if(change.category)reference.category=change.category
  if(change.time){const range=resolveQueryRange(change.time,now);if(range.start!==range.end)return clarify('Choose one date to identify the transaction.');reference.date=range.start}
  const intent=change.amountPaise!==null?'UPDATE_TRANSACTION':previous.intent
  if(change.amountPaise!==null){changes.amountPaise=change.amountPaise;changes.amountEvidence=change.amountEvidence}
  if(change.paymentMethod){if(intent==='DELETE_TRANSACTION')reference.paymentMethod=change.paymentMethod;else changes.paymentMethod=change.paymentMethod}
  return {raw:{correction:{...previous,intent,reference,changes}}}
 }

 const accumulated:Partial<TransactionProposal>={}
 const money=(value:number)=>`${BigInt(value)/100n}.${String(BigInt(value)%100n).padStart(2,'0')}`
 let result:ReturnType<typeof resolveFollowUp>=null
 const apply=(command:string)=>{
  result=resolveFollowUp(entry,command,source,now)
  if(result && 'selectedPatch' in result){Object.assign(accumulated,result.selectedPatch);result={...result,selectedPatch:accumulated}}
  if(result && 'result' in result && result.result?.status==='proposals')entry.state.pending={kind:'logging',proposals:result.result.proposals}
  if(result && 'result' in result && result.result?.status==='correction'){
   entry.state.pending={kind:'correction',proposal:result.result.proposal};entry.state.selectedTransactions=result.result.proposal.candidates.map(item=>item.before.id);entry.state.selectedIndex=result.result.proposal.candidates.length===1?0:null
  }
 }
 if(change.addAnother){
  if(change.amountPaise===null || !change.category)return clarify('Give an amount and category for the additional transaction.')
  apply(`Add another ${money(change.amountPaise)} for ${change.category}`)
 }else if(change.amountPaise!==null)apply(`Change it to ${money(change.amountPaise)}`)
 if(change.category && !change.addAnother)apply(`Only ${change.category}`)
 if(change.paymentMethod)apply(`No, I paid through ${change.paymentMethod}`)
 if(change.time){
  const range=resolveQueryRange(change.time,now)
  if(range.start!==range.end)return clarify('Choose one transaction date.')
  // Named daily dates share the same deterministic date-preserving path.
  if(change.time.period==='today'||change.time.period==='yesterday')apply(`What about ${change.time.period}`)
  else return clarify('Please state a complete transaction correction for a custom date.')
 }
 return result??clarify('Which parameter should change? Give the amount, category, payment method or reporting period.')
}
