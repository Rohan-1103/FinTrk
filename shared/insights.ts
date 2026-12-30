import type {Goal,Transaction} from './index.ts'
import {calculateFinancials,filterTransactions,getReportingRange,reportingDate,validateRange,type DatePeriod,type ReportingRange} from './financialCalculations.ts'
import {calculateBudgetHistory} from './budgetCalculations.ts'
import {expenditurePaise,summarizeTransactions} from './transactionManagement.ts'

export type InsightsPeriod=DatePeriod|'quarter'
const day=86400000
const shift=(date:string,days:number)=>new Date(Date.parse(`${date}T00:00Z`)+days*day).toISOString().slice(0,10)
const safe=(amount:bigint)=>{if(amount>BigInt(Number.MAX_SAFE_INTEGER)||amount< -BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('Insight totals exceed the supported amount range.');return Number(amount)}
const sum=(values:readonly number[])=>safe(values.reduce((total,value)=>{if(!Number.isSafeInteger(value))throw new RangeError('Invalid insight amount.');return total+BigInt(value)},0n))
export function insightsRange(period:InsightsPeriod,now:Date,custom?:ReportingRange,weekStart=1):ReportingRange{
 if(period!=='quarter')return getReportingRange(period,now,custom,weekStart)
 const today=reportingDate(now),month=Math.floor((Number(today.slice(5,7))-1)/3)*3
 const start=`${today.slice(0,4)}-${String(month+1).padStart(2,'0')}-01`,end=new Date(`${start}T00:00Z`)
 end.setUTCMonth(end.getUTCMonth()+3);end.setUTCDate(0)
 return {start,end:end.toISOString().slice(0,10)}
}
export function previousInsightsRange(period:InsightsPeriod,range:ReportingRange):ReportingRange{
 validateRange(range)
 if(period==='custom'){const days=Math.round((Date.parse(range.end)-Date.parse(range.start))/day)+1;return {start:shift(range.start,-days),end:shift(range.start,-1)}}
 return insightsRange(period,new Date(`${shift(range.start,-1)}T12:00Z`))
}
export function insightChange(current:number|null,previous:number|null,rate=false){
 if(current===null||previous===null)return {absolute:null,percentage:null}
 const absolute=current-previous
 if(!rate&&!Number.isSafeInteger(absolute))throw new RangeError('Insight change exceeds the supported amount range.')
 return {absolute,percentage:rate||previous===0?null:absolute/Math.abs(previous)*100}
}
export const weekdays=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'] as const
export function alignInsightSeries<T extends {label:string}>(current:readonly T[],previous?:readonly T[]|null){
 return Array.from({length:Math.max(current.length,previous?.length??0)},(_,index)=>({label:current[index]?.label??`Previous only: ${previous![index].label}`,current:current[index]??null,previous:previous?.[index]??null}))
}
export function spendingWeekday(date:string){return weekdays[(new Date(`${date}T00:00Z`).getUTCDay()+6)%7]}
const merchantKey=(value:string)=>value.trim().replace(/\s+/g,' ').toLocaleLowerCase('en-IN')
export function insightBudgetRows(records:readonly Transaction[],goals:readonly Goal[],range:ReportingRange,now:Date){
 const selected=filterTransactions(records,range)
 return goals.filter(goal=>goal.type==='spending').flatMap(goal=>{
  const periods=calculateBudgetHistory(goal,records,now).filter(period=>period.startDate<=range.end&&period.endDate>=range.start)
  if(!periods.length)return []
  const eligible=periods.flatMap(period=>selected.filter(item=>item.type==='expense'&&(!period.category||item.category===period.category)&&reportingDate(item.dateTime)>=period.startDate&&reportingDate(item.dateTime)<=period.endDate))
  const availablePaise=sum(periods.map(period=>period.availablePaise)),spentPaise=sum(eligible.map(expenditurePaise))
  return [{id:goal.id,label:goal.name,availablePaise,spentPaise,percentage:availablePaise===0?null:spentPaise/availablePaise*100,periodCount:periods.length,transactions:eligible.map(item=>item.id)}]
 })
}

function snapshot(records:readonly Transaction[],goals:readonly Goal[],range:ReportingRange,now:Date){
 const selected=filterTransactions(records,range),financial=calculateFinancials(selected,range,now)
 const expense=selected.filter(item=>item.type==='expense'),purchases=expense.filter(item=>!item.refundOf)
 const days=Math.round((Date.parse(range.end)-Date.parse(range.start))/day)+1
 let cumulative=0
 const daily=financial.dailySpending.map(item=>{cumulative=sum([cumulative,item.amountPaise]);return {...item,cumulativePaise:cumulative}})
 const monthly=new Map<string,Transaction[]>(),flows=new Map<string,Transaction[]>()
 const weekdayAmounts=new Map<string,number[]>()
 const monthlyGrain=days>62
 for(const item of selected){
  const date=reportingDate(item.dateTime),month=date.slice(0,7),bucket=monthlyGrain?month:date
  // These buckets belong to this calculation; append without copying the growing
  // history for every record. Reuse the reporting date for weekday totals too.
  if(!monthly.has(month))monthly.set(month,[])
  if(!flows.has(bucket))flows.set(bucket,[])
  monthly.get(month)!.push(item);flows.get(bucket)!.push(item)
  if(item.type==='expense'){
   const weekday=spendingWeekday(date)
   if(!weekdayAmounts.has(weekday))weekdayAmounts.set(weekday,[])
   weekdayAmounts.get(weekday)!.push(expenditurePaise(item))
  }
 }
 const monthKeys=[...new Set(daily.map(item=>item.date.slice(0,7)))],flowKeys=monthlyGrain?monthKeys:daily.map(item=>item.date)
 const flow=flowKeys.map(label=>{const value=summarizeTransactions(flows.get(label)??[]);return {label,incomePaise:value.incomePaise,expenditurePaise:value.expenditurePaise}})
 const savings=monthKeys.map(label=>{const value=summarizeTransactions(monthly.get(label)??[]);return {label,amountPaise:value.netPaise}})
 const methods=[...new Set(expense.map(item=>item.paymentMethod))].map(label=>({label,amountPaise:sum(expense.filter(item=>item.paymentMethod===label).map(expenditurePaise))})).sort((a,b)=>b.amountPaise-a.amountPaise||a.label.localeCompare(b.label))
 const week=weekdays.map(label=>({label,amountPaise:sum(weekdayAmounts.get(label)??[])}))
 const merchants=new Map<string,{label:string;groups:Set<string>;transactions:string[]}>()
 for(const item of purchases){if(!item.merchant?.trim())continue;const key=merchantKey(item.merchant),entry=merchants.get(key)??{label:item.merchant.trim().replace(/\s+/g,' '),groups:new Set<string>(),transactions:[]};entry.groups.add(item.splitGroupId??item.id);entry.transactions.push(item.id);merchants.set(key,entry)}
 const merchantRows=[...merchants].map(([key,value])=>({key,label:value.label,count:value.groups.size,transactions:value.transactions})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'en-IN'))
 const highest=[...purchases].sort((a,b)=>b.amountPaise-a.amountPaise||Date.parse(b.dateTime)-Date.parse(a.dateTime)||a.id.localeCompare(b.id)).slice(0,10)
 const budgets=insightBudgetRows(records,goals,range,now)
 const largestCategory=financial.categoryExpenses.find(item=>item.amountPaise>0)??null
 const highestDay=[...daily].filter(item=>item.amountPaise>0).sort((a,b)=>b.amountPaise-a.amountPaise||a.date.localeCompare(b.date))[0]??null
 return {range,records:selected,kpis:{income:financial.totalIncomePaise,expenses:financial.totalExpensesPaise,savings:financial.netSavingsPaise,rate:financial.savingsRate,average:Math.round(financial.totalExpensesPaise/days),count:selected.length},daily,flow,savings,methods,week,merchants:merchantRows,highest,budgets,categories:financial.categoryExpenses.map(item=>({label:item.category,amountPaise:item.amountPaise})),largestCategory,highestDay,days,monthlyGrain}
}
export function calculateInsights(records:readonly Transaction[],goals:readonly Goal[],period:InsightsPeriod,range:ReportingRange,now:Date,compare=false){
 validateRange(range)
 if((Date.parse(range.end)-Date.parse(range.start))/day>3660)throw new RangeError('Choose an Insights range of at most ten years.')
 const current=snapshot(records,goals,range,now),previous=compare?snapshot(records,goals,previousInsightsRange(period,range),now):null
 const changes=Object.fromEntries((Object.keys(current.kpis) as (keyof typeof current.kpis)[]).map(key=>[key,previous?insightChange(current.kpis[key],previous.kpis[key],key==='rate'):null])) as Record<keyof typeof current.kpis,ReturnType<typeof insightChange>|null>
 const categoryLabels=[...new Set([...current.categories,...previous?.categories??[]].map(item=>item.label))]
 const categoryComparison=categoryLabels.map(label=>({label,current:current.categories.find(item=>item.label===label)?.amountPaise??0,previous:previous?previous.categories.find(item=>item.label===label)?.amountPaise??0:null})).sort((a,b)=>b.current-a.current||a.label.localeCompare(b.label))
 return {current,previous,changes,categoryComparison}
}
export type InsightsReport=ReturnType<typeof calculateInsights>
export type InsightSelection={kind:'category'|'payment'|'day'|'cumulative'|'weekday'|'merchant'|'budget'|'record'|'month'|'income'|'expenses'|'all';value:string;previous?:boolean}
export function insightTransactions(report:InsightsReport,selection:InsightSelection){
 const data=selection.previous?report.previous:report.current
 if(!data)return {range:report.current.range,records:[] as Transaction[]}
 const budgetIds=selection.kind==='budget'?new Set(data.budgets.find(item=>item.id===selection.value)?.transactions??[]):null
 const records=data.records.filter(item=>{
  const expense=item.type==='expense',date=reportingDate(item.dateTime)
  switch(selection.kind){
   case 'category':return expense&&item.category===selection.value
   case 'payment':return expense&&item.paymentMethod===selection.value
   case 'day':return expense&&date===selection.value
   case 'cumulative':return expense&&date<=selection.value
   case 'weekday':return expense&&spendingWeekday(date)===selection.value
   case 'merchant':return expense&&!item.refundOf&&!!item.merchant&&merchantKey(item.merchant)===selection.value
   case 'budget':return budgetIds!.has(item.id)
   case 'record':return item.id===selection.value
   case 'month':return date.slice(0,7)===selection.value
   case 'income':return item.type==='income'&&!item.refundOf&&(!selection.value||date.startsWith(selection.value))
   case 'expenses':return expense&&(!selection.value||date.startsWith(selection.value))
   default:return true
  }
 })
 return {range:data.range,records}
}
