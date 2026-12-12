import {transactionSchema,categories,paymentMethods,type Transaction} from './index.ts'
import {reportingDate} from './financialCalculations.ts'
export {recurringDay,recurringRuleSchema,recurringOccurrenceSchema,recurringStateSchema,recurringChangeSchema,type RecurringRule,type RecurringOccurrence,type RecurringState,type RecurringChange,type RecurringHistory} from './index.ts'
import {recurringDay,recurringRuleSchema,type RecurringRule,type RecurringOccurrence,type RecurringState,type RecurringChange,type RecurringHistory} from './index.ts'
const days=86400000
function dateAt(rule:RecurringRule,index:number){
 const start=new Date(`${rule.startDate}T00:00Z`)
 if(rule.frequency==='daily'||rule.frequency==='weekly')return new Date(start.getTime()+index*(rule.frequency==='weekly'?7:1)*days).toISOString().slice(0,10)
 const month=rule.frequency==='monthly'?start.getUTCMonth()+index:start.getUTCMonth(),year=start.getUTCFullYear()+(rule.frequency==='yearly'?index:0)
 const first=new Date(0);first.setUTCFullYear(year,month,1);first.setUTCHours(0,0,0,0)
 const last=new Date(first);last.setUTCMonth(last.getUTCMonth()+1);last.setUTCDate(0)
 first.setUTCDate(Math.min(start.getUTCDate(),last.getUTCDate()))
 const value=first.toISOString().slice(0,10);recurringDay.parse(value);return value
}
export function nextRecurringDate(rule:RecurringRule,bound:string):string|null{
 recurringDay.parse(bound)
 const start=new Date(`${rule.startDate}T00:00Z`),target=new Date(`${bound}T00:00Z`)
 let index=rule.frequency==='monthly'?(target.getUTCFullYear()-start.getUTCFullYear())*12+target.getUTCMonth()-start.getUTCMonth():rule.frequency==='yearly'?target.getUTCFullYear()-start.getUTCFullYear():Math.ceil((target.getTime()-start.getTime())/(days*(rule.frequency==='weekly'?7:1)))
 index=Math.max(0,index)
 let date=dateAt(rule,index);if(date<bound)date=dateAt(rule,++index)
 return rule.endDate&&date>rule.endDate?null:date
}
export const dayAfter=(date:string)=>new Date(Date.parse(`${date}T00:00Z`)+days).toISOString().slice(0,10)
export function validateRecurringRule(rule:RecurringRule,before:RecurringRule|null,hasOccurrences=false,allowEnded=false){
 const value=recurringRuleSchema.parse(rule)
 if(value.nextDate&&nextRecurringDate(value,value.nextDate)!==value.nextDate)throw new RangeError('Next expected date must be on the anchored recurrence schedule.')
 if(!before&&!value.nextDate&&!allowEnded)throw new RangeError('Choose a next expected occurrence.')
 if(before){
  if(before.id!==value.id||before.sourceTransactionId!==value.sourceTransactionId)throw new RangeError('Keep the rule identity and source transaction.')
  if(hasOccurrences&&(value.startDate!==before.startDate||value.frequency!==before.frequency))throw new RangeError('Started schedules retain their start date and frequency. Archive and create a new rule for a different schedule.')
  if(before.nextDate&&value.nextDate===null&&!(value.endDate&&value.endDate<before.nextDate))throw new RangeError('Pause or archive the rule to stop future generation; keep its next date.')
 }
 return value
}
export function generateRecurring(state:RecurringState,now:Date,limit=200){
 const today=reportingDate(now),existing=new Set(state.occurrences.map(item=>`${item.ruleId}:${item.dueDate}`)),occurrences:RecurringOccurrence[]=[],changes:{expected:RecurringRule;rule:RecurringRule}[]=[]
 let steps=0
 for(const before of state.rules){
  if(before.status!=='active')continue
  let next=before.nextDate
  while(next&&next<=today&&steps<limit){
   steps++
   const key=`${before.id}:${next}`
   if(!existing.has(key)){
    const draft=transactionSchema.parse({id:crypto.randomUUID(),type:before.type,description:before.description,category:before.category,amountPaise:before.amountPaise,paymentMethod:before.paymentMethod,dateTime:`${next}T12:00:00+05:30`,source:'manual',timePrecision:'day'})
    occurrences.push({ruleId:before.id,dueDate:next,status:'pending',draft,transactionId:null});existing.add(key)
   }
   next=nextRecurringDate(before,dayAfter(next))
  }
  if(next!==before.nextDate)changes.push({expected:before,rule:{...before,nextDate:next}})
 }
 return {changes,occurrences,hasMore:state.rules.some(rule=>{const current=changes.find(item=>item.rule.id===rule.id)?.rule??rule;return current.status==='active'&&!!current.nextDate&&current.nextDate<=today})}
}
export function changeRecurringDraft(change:Exclude<RecurringChange,{operation:'rule'}>,now:Date){
 const before=change.expected
 if(before.status!=='pending')throw new RangeError('This occurrence was already resolved. Refresh the recurring section.')
 let draft=change.draft??before.draft
 draft=transactionSchema.strict().parse(draft)
 if(draft.id!==before.draft.id||draft.refundOf||draft.deletedAt||draft.splitGroupId||draft.source!==before.draft.source)throw new RangeError('A recurring draft must remain an independent transaction with its original ID.')
 if(reportingDate(draft.dateTime)>reportingDate(now))throw new RangeError('Do not confirm future transactions as completed. Choose an actual date on or before today.')
 if(change.operation!=='edit'&&change.draft)throw new RangeError('Save edited draft details first, then explicitly confirm the revised draft.')
 return {...before,draft,status:change.operation==='confirm'?'confirmed' as const:change.operation==='skip'?'skipped' as const:change.operation==='cancel'?'cancelled' as const:'pending' as const,transactionId:change.operation==='confirm'?draft.id:null}
}
export function subscriptionSummary(rules:readonly RecurringRule[],now:Date,occurrences:readonly RecurringOccurrence[]=[]){
 const start=reportingDate(now),end=new Date(Date.parse(`${start}T00:00Z`)+29*days).toISOString().slice(0,10)
 let total=0n,count=0
 const counted=new Set<string>()
 const subscriptions=rules.filter(rule=>rule.subscription&&rule.type==='expense'&&rule.status==='active')
 for(const item of occurrences)if(item.status==='pending'&&item.draft.type==='expense'&&item.dueDate>=start&&item.dueDate<=end&&subscriptions.some(rule=>rule.id===item.ruleId)){total+=BigInt(item.draft.amountPaise);count++;counted.add(`${item.ruleId}:${item.dueDate}`)}
 for(const rule of subscriptions){
  let date=rule.nextDate?nextRecurringDate(rule,rule.nextDate>start?rule.nextDate:start):null
  while(date&&date<=end){if(!counted.has(`${rule.id}:${date}`)){total+=BigInt(rule.amountPaise);count++}date=nextRecurringDate(rule,dayAfter(date))}
 }
 if(total>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('Expected subscription total exceeds the supported amount range.')
 return {subscriptions,amountPaise:Number(total),count,start,end}
}


export function recurringHistoryPreview(rule:RecurringRule,throughDate:string,source?:Transaction){
 recurringDay.parse(throughDate)
 if(rule.sourceTransactionId && (!source||source.id!==rule.sourceTransactionId||source.deletedAt||source.refundOf))throw new RangeError('Load and review the source transaction before backfilling this rule.')
 const dates:string[]=[]
 let date=nextRecurringDate(rule,rule.startDate)
 while(date&&date<=throughDate){
  if(dates.length>=5000)throw new RangeError('This backfill exceeds 5,000 occurrences. Choose a later start date; nothing has been created.')
  dates.push(date);date=nextRecurringDate(rule,dayAfter(date))
 }
 const sourceDate=source?reportingDate(source.dateTime):null
 return {dates,sourceDate,count:dates.filter(date=>date!==sourceDate).length}
}

export function prepareRecurringCreation(rule:RecurringRule,history:RecurringHistory,now:Date,source?:Transaction){
 const today=reportingDate(now)
 if(history.throughDate!==today)throw new RangeError('The date changed. Review the backfill count again before confirming.')
 const preview=history.choice==='backfill'?recurringHistoryPreview(rule,today,source):{dates:[],sourceDate:null,count:0}
 if(preview.count!==history.count)throw new RangeError('The number of previous transactions changed. Review the count again before confirming.')
 const records:Transaction[]=[],occurrences:RecurringOccurrence[]=[]
 for(const dueDate of preview.dates){
  const draft=source&&dueDate===preview.sourceDate?source:transactionSchema.parse({id:crypto.randomUUID(),type:rule.type,amountPaise:rule.amountPaise,description:rule.description,category:rule.category,paymentMethod:rule.paymentMethod,dateTime:`${dueDate}T12:00:00+05:30`,source:'manual',timePrecision:'day'})
  if(draft!==source)records.push(draft)
  occurrences.push({ruleId:rule.id,dueDate,status:'confirmed',draft,transactionId:draft.id})
 }
 const bound=history.choice==='backfill'?dayAfter(today):today
 const nextDate=nextRecurringDate(rule,rule.nextDate&&rule.nextDate>bound?rule.nextDate:bound)
 return {rule:{...rule,nextDate},records,occurrences}
}
