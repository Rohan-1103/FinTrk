import {goalSchema,type Goal,type BudgetPeriod,type Transaction} from './index.ts'
import {getReportingRange,reportingDate,filterTransactions} from './financialCalculations.ts'
import {expenditurePaise} from './transactionManagement.ts'

const day=86400000
export const defaultBudgetConfig={repeat:false,rollover:false,activeUntil:null,archivedOn:null}
const shift=(date:string,count:number)=>new Date(Date.parse(`${date}T00:00Z`)+count*day).toISOString().slice(0,10)
const safe=(amount:bigint)=>{if(amount>BigInt(Number.MAX_SAFE_INTEGER)||amount< -BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('Budget arithmetic exceeds the supported amount range.');return Number(amount)}
export function budgetRange(period:Goal['period'],date:string,end?:string){return period==='custom'?{start:date,end:end!}:getReportingRange(period==='weekly'?'week':period==='monthly'?'month':'year',new Date(`${date}T12:00Z`))}
function nextRange(goal:Goal,last:BudgetPeriod){const start=shift(last.endDate,1);return goal.period==='custom'?{start,end:shift(start,Math.round((Date.parse(goal.endDate)-Date.parse(goal.startDate))/day))}:budgetRange(goal.period,start)}
function snapshot(goal:Goal,startDate:string,endDate:string):BudgetPeriod{return {id:`${goal.id}:${startDate}`,name:goal.name,startDate,endDate,targetPaise:goal.targetPaise,category:goal.category,rollover:goal.budget?.rollover??false}}
function validateConfig(goal:Goal){
 const until=goal.budget?.activeUntil
 if(until){const range=goal.period==='custom'?null:budgetRange(goal.period,until);if(range?range.end!==until:(Date.parse(until)-Date.parse(goal.endDate))%(Date.parse(goal.endDate)-Date.parse(goal.startDate)+day)!==0)throw new RangeError('A repeating budget must end on a complete period boundary.')}
}
export function materializeBudget(goal:Goal,now:Date):Goal{
 goalSchema.parse(goal)
 if(goal.type!=='spending'||!goal.budget)return goal
 validateConfig(goal)
 const periods=(goal.budgetPeriods??[snapshot(goal,goal.startDate,goal.endDate)]).map(item=>({...item}))
 const today=reportingDate(now),until=[today,goal.budget.activeUntil,goal.budget.archivedOn].filter((value):value is string=>!!value).sort()[0]
 if(goal.budget.repeat){
  while(periods.at(-1)!.endDate<until){
   const next=nextRange(goal,periods.at(-1)!)
   if(next.start>until)break
   if(periods.length>=1200)throw new RangeError('Budget history supports at most 1200 periods. Renew with a more recent start date.')
   periods.push(snapshot(goal,next.start,next.end))
  }
 }
 return goalSchema.parse({...goal,budgetPeriods:periods})
}
export function createBudgetGoal(goal:Goal,now:Date){const {budgetPeriods:_history,...settings}=goal;return materializeBudget(goalSchema.parse(settings),now)}
export function updateBudgetGoal(previous:Goal,patch:Partial<Omit<Goal,'id'>>,now:Date):Goal{
 const original=materializeBudget(previous,now),{budgetPeriods:_ignored,...settings}=patch
 const item=goalSchema.parse({...original,...settings,id:original.id})
 if(!original.budget && !item.budget)return item
 if(item.type!=='spending')throw new RangeError('A budget must remain a spending limit; create a separate savings goal.')
 const today=reportingDate(now),oldPeriods=original.budgetPeriods??[snapshot(original,original.startDate,original.endDate)]
 if(oldPeriods.some(period=>period.startDate<=today)&&(item.period!==original.period||item.startDate!==original.startDate||item.endDate!==original.endDate))throw new RangeError('Started budget dates and frequency are retained for history. Renew the budget or create a new budget for a different schedule.')
 if(item.budget?.activeUntil!==original.budget?.activeUntil && item.budget?.activeUntil && item.budget.activeUntil<today)throw new RangeError('Use a current or future repeating end date; past budget periods cannot be removed.')
 if(!original.budget?.repeat && item.budget?.repeat && oldPeriods.at(-1)!.endDate<today)throw new RangeError('Renew the ended budget before enabling automatic repetition.')
 const cutoff=[item.budget?.archivedOn,item.budget?.activeUntil].filter((value):value is string=>!!value).sort()[0]
 const retained=cutoff?oldPeriods.filter((period,index)=>index===0||period.startDate<=cutoff):oldPeriods
 const periods=retained[0].startDate>today&&(item.startDate!==original.startDate||item.endDate!==original.endDate)?[snapshot(item,item.startDate,item.endDate)]:retained.map(period=>period.endDate<today?period:{...period,name:item.name,targetPaise:item.targetPaise,category:item.category,rollover:item.budget?.rollover??false})
 return materializeBudget({...item,budget:item.budget??defaultBudgetConfig,budgetPeriods:periods},now)
}
export function renewBudgetGoal(previous:Goal,now:Date):Goal{
 if(previous.type!=='spending')throw new RangeError('Only spending budgets can be renewed.')
 const goal=materializeBudget({...previous,budget:previous.budget??defaultBudgetConfig},now),today=reportingDate(now)
 const periods=goal.budgetPeriods!,last=periods.at(-1)!
 if(last.startDate>today)throw new RangeError('The next budget period is already planned.')
 let next=nextRange(goal,last)
 if(next.end<today)next=goal.period==='custom'?{start:today,end:shift(today,Math.round((Date.parse(goal.endDate)-Date.parse(goal.startDate))/day))}:budgetRange(goal.period,today)
 if(periods.length>=1200)throw new RangeError('Budget history supports at most 1200 periods.')
 return materializeBudget({...goal,budget:{...goal.budget!,activeUntil:null,archivedOn:null},budgetPeriods:[...periods,snapshot(goal,next.start,next.end)]},now)
}
export function sameGoalSettings(a:Goal,b:Goal){const {budgetPeriods:_a,...first}=a,{budgetPeriods:_b,...second}=b;return JSON.stringify(first)===JSON.stringify(second)}
export type BudgetStatus='active'|'approaching-limit'|'exceeded-limit'|'completed'|'expired'
export function calculateBudgetHistory(input:Goal,transactions:readonly Transaction[],now:Date){
 if(input.type!=='spending')throw new RangeError('Choose a spending budget.')
 const goal=materializeBudget(input,now),periods=goal.budgetPeriods??[snapshot(goal,goal.startDate,goal.endDate)],today=reportingDate(now)
 let carry=0n,previousEnd:string|null=null
 return periods.map(period=>{
  const rolloverIn=previousEnd&&shift(previousEnd,1)===period.startDate?carry:0n
  const available=safe(BigInt(period.targetPaise)+rolloverIn)
  const matching=filterTransactions(transactions,{start:period.startDate,end:period.endDate}).filter(item=>item.type==='expense'&&(!period.category||item.category===period.category))
  const expenditure=safe(matching.reduce((sum,item)=>sum+BigInt(expenditurePaise(item)),0n))
  const balance=BigInt(available)-BigInt(expenditure),remaining=safe(balance>0n?balance:0n),excess=safe(balance<0n?-balance:0n)
  carry=period.rollover&&balance>0n?balance:0n;previousEnd=period.endDate
  const percentage=expenditure/available*100
  const status:BudgetStatus=excess>0?'exceeded-limit':today>period.endDate?'completed':percentage>=80?'approaching-limit':'active'
  return {...period,rolloverInPaise:safe(rolloverIn),rolloverOutPaise:safe(carry),availablePaise:available,currentPaise:expenditure,remainingPaise:remaining,excessPaise:excess,percentage,status,daysRemaining:Math.max(0,Math.round((Date.parse(period.endDate)-Date.parse(today>period.startDate?today:period.startDate))/day)+1),hasStarted:today>=period.startDate,hasEnded:today>period.endDate,matchingCount:matching.length,transactions:matching}
 })
}
export function calculateCurrentBudget(goal:Goal,transactions:readonly Transaction[],now:Date){
 const history=calculateBudgetHistory(goal,transactions,now),today=reportingDate(now),cutoff=[today,goal.budget?.archivedOn,goal.budget?.activeUntil].filter((value):value is string=>!!value).sort()[0]
 const current=history.find(period=>period.startDate<=today&&period.endDate>=today&&period.startDate<=cutoff)??[...history].reverse().find(period=>period.startDate<=cutoff)??history[0]
 const expired=!!goal.budget?.archivedOn||!!goal.budget?.activeUntil&&today>goal.budget.activeUntil
 return {...current,status:expired?'expired' as const:current.status}
}
