import {z} from 'zod'
import type {GoalState,Transaction} from './index.ts'
import type {RecurringState} from './recurring.ts'
import {calculateCurrentBudget} from './budgetCalculations.ts'
import {planningProgress} from './planning.ts'
import {calculateFinancials,filterTransactions,getReportingRange,reportingDate} from './financialCalculations.ts'

export const alertTypes=['budget_threshold','budget_exceeded','recurring_upcoming','recurring_pending','goal_deadline','goal_completed','weekly_summary','monthly_summary','daily_logging'] as const
export type AlertType=typeof alertTypes[number]
export const notificationActionSchema=z.enum(['read','unread','dismiss','claim','claimAndroid'])
export type NotificationAction=z.infer<typeof notificationActionSchema>
export const notificationPreferencesSchema=z.object({enabled:z.object({budget_threshold:z.boolean(),budget_exceeded:z.boolean(),recurring_upcoming:z.boolean(),recurring_pending:z.boolean(),goal_deadline:z.boolean(),goal_completed:z.boolean(),weekly_summary:z.boolean(),monthly_summary:z.boolean(),daily_logging:z.boolean()}).strict(),budgetThresholds:z.array(z.number().int().min(1).max(99)).min(1).max(10).transform(values=>[...new Set(values)].sort((a,b)=>a-b)),upcomingDays:z.number().int().min(1).max(30),goalDeadlineDays:z.number().int().min(0).max(90),dailyTime:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),browserDelivery:z.boolean()}).strict()
export type NotificationPreferences=z.infer<typeof notificationPreferencesSchema>
export const defaultNotificationPreferences:NotificationPreferences={enabled:{budget_threshold:true,budget_exceeded:true,recurring_upcoming:true,recurring_pending:true,goal_deadline:true,goal_completed:true,weekly_summary:true,monthly_summary:true,daily_logging:false},budgetThresholds:[80,90],upcomingDays:3,goalDeadlineDays:7,dailyTime:'20:00',browserDelivery:false}
export const financialNotificationSchema=z.object({key:z.string().min(1).max(200),type:z.enum(alertTypes),title:z.string().min(1).max(240),body:z.string().min(1).max(1200),href:z.string().regex(/^\/(?:goals(?:#[A-Za-z0-9:-]+)?|transactions|insights\?start=\d{4}-\d{2}-\d{2}&end=\d{4}-\d{2}-\d{2})$/),createdAt:z.string().datetime(),updatedAt:z.string().datetime(),state:z.enum(['unread','read','dismissed']),active:z.boolean(),browserClaimed:z.boolean()}).strict()
export type FinancialNotification=z.infer<typeof financialNotificationSchema>
export const notificationStateSchema=z.object({preferences:notificationPreferencesSchema,items:z.array(financialNotificationSchema)}).strict()
export type NotificationState=z.infer<typeof notificationStateSchema>
export type AlertSource={records:Transaction[];goals:GoalState;recurring:RecurringState;preferences:NotificationPreferences}
export type AlertCandidate=Pick<FinancialNotification,'key'|'type'|'title'|'body'|'href'>
export const unreadNotificationCount=(items:readonly FinancialNotification[])=>items.filter(item=>item.active&&item.state==='unread').length
const shift=(date:string,days:number)=>new Date(Date.parse(`${date}T00:00Z`)+days*86400000).toISOString().slice(0,10)
const money=(amount:number)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(amount/100)
const percent=(value:number)=>new Intl.NumberFormat('en-IN',{maximumFractionDigits:1}).format(value)
export function evaluateAlerts(source:AlertSource,now:Date,weekStart=1):AlertCandidate[]{
 const preferences=notificationPreferencesSchema.parse(source.preferences),today=reportingDate(now),alerts:AlertCandidate[]=[]
 const add=(type:AlertType,key:string,title:string,body:string,href:string)=>{if(preferences.enabled[type])alerts.push({type,key,title,body,href})}
 for(const goal of source.goals.goals){
  if(goal.archivedOn||goal.budget?.archivedOn)continue
  if(goal.type==='spending'){
   if(!preferences.enabled.budget_threshold&&!preferences.enabled.budget_exceeded)continue
   const progress=calculateCurrentBudget(goal,source.records,now)
   if(!progress.hasStarted||progress.hasEnded||progress.status==='expired')continue
   const period=`${goal.id}:${progress.startDate}`,href=`/goals#goal-${goal.id}`
   for(const threshold of preferences.budgetThresholds)if(BigInt(progress.currentPaise)*100n>=BigInt(progress.availablePaise)*BigInt(threshold))add('budget_threshold',`budget-threshold:${period}:${threshold}`,`${goal.name}: ${threshold}% budget threshold`,`${percent(progress.percentage)}% utilized: ${money(progress.currentPaise)} net expenditure against ${money(progress.availablePaise)} available in ${progress.startDate}–${progress.endDate}. This condition is met in the currently saved records.`,href)
   if(progress.excessPaise>0)add('budget_exceeded',`budget-exceeded:${period}`,`${goal.name}: budget exceeded`,`${money(progress.excessPaise)} above the available limit for ${progress.startDate}–${progress.endDate}. Refunds and corrections can change this amount.`,href)
  }else if(preferences.enabled.goal_completed||preferences.enabled.goal_deadline){
   const progress=planningProgress(goal,source.goals.contributions,source.records,now),href=`/goals#goal-${goal.id}`
   if(progress.remainingPaise===0)add('goal_completed',`goal-completed:${goal.id}`,`${goal.name}: savings target met`,`${money(progress.currentPaise)} in recorded theoretical allocations against a target of ${money(goal.targetPaise)}. This is not a verified bank balance.`,href)
   else if(goal.startDate<=today&&goal.endDate>=today&&goal.endDate<=shift(today,preferences.goalDeadlineDays))add('goal_deadline',`goal-deadline:${goal.id}:${goal.endDate}`,`${goal.name}: deadline approaching`,`Deadline ${goal.endDate}; ${money(progress.remainingPaise)} of the theoretical allocation target remains. Recorded allocations are not bank balances.`,href)
  }
 }
 for(const rule of source.recurring.rules){
  if(rule.type==='expense'&&rule.status==='active'&&rule.nextDate&&rule.nextDate>=today&&rule.nextDate<=shift(today,preferences.upcomingDays))add('recurring_upcoming',`recurring-upcoming:${rule.id}:${rule.nextDate}`,`Upcoming expense: ${rule.description}`,`${money(rule.amountPaise)} expected on ${rule.nextDate}. This is a scheduled expectation, not a completed or verified payment.`,`/goals#recurring-rule-${rule.id}`)
 }
 for(const item of source.recurring.occurrences)if(item.status==='pending')add('recurring_pending',`recurring-pending:${item.ruleId}:${item.dueDate}`,`Pending draft: ${item.draft.description}`,`${item.draft.type==='income'?'Expected income':'Expected expense'} ${money(item.draft.amountPaise)}, due ${item.dueDate}. Review and confirm, edit, skip or cancel; it is not an actual transaction yet.`,'/goals#recurring-plans')
 for(const period of ['week','month'] as const){
  const type=period==='week'?'weekly_summary':'monthly_summary'
  if(!preferences.enabled[type])continue
  const current=getReportingRange(period,now,undefined,weekStart),range=getReportingRange(period,new Date(`${shift(current.start,-1)}T12:00Z`),undefined,weekStart),records=filterTransactions(source.records,range)
  if(!records.length)continue
  const data=calculateFinancials(records,range,now)
  add(type,`${type}:${range.start}`,`${period==='week'?'Weekly':'Monthly'} financial summary`,`${range.start}–${range.end}: income ${money(data.totalIncomePaise)}, net expenditure ${money(data.totalExpensesPaise)}, net savings ${money(data.netSavingsPaise)} across ${records.length} saved transactions. Based on the current saved records.`,`/insights?start=${range.start}&end=${range.end}`)
 }
 const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now)
 if(time>=preferences.dailyTime&&!source.records.some(item=>!item.deletedAt&&item.type==='expense'&&!item.refundOf&&reportingDate(item.dateTime)===today))add('daily_logging',`daily-logging:${today}`,'Daily expense logging reminder',`Your ${preferences.dailyTime} India-time reminder: no original expense is recorded for ${today}. Log any actual expenses if needed; this does not assert that you spent money.`,'/transactions')
 return alerts
}
export function mergeAlerts(items:readonly FinancialNotification[],candidates:readonly AlertCandidate[],now:Date):FinancialNotification[]{
 const remaining=new Map(candidates.map(item=>[item.key,item])),timestamp=now.toISOString()
 const merged=items.map(item=>{const value=remaining.get(item.key);remaining.delete(item.key);const next=value?{...item,...value,active:true}:{...item,active:false};return {...next,updatedAt:JSON.stringify({...next,updatedAt:''})===JSON.stringify({...item,updatedAt:''})?item.updatedAt:timestamp}})
 for(const candidate of remaining.values())merged.push({...candidate,createdAt:timestamp,updatedAt:timestamp,state:'unread',active:true,browserClaimed:false})
 return merged
}
