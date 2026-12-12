import {type Contribution,type Goal,type GoalState,type PlanMutation,type Transaction,goalSchema,planMutationSchema} from './index.ts'
import {calculateGoalProgress} from './goalCalculations.ts'
import {reportingDate} from './financialCalculations.ts'
export const allocationNotices={English:'Theoretical savings allocations only; these are not verified bank balances. No money is transferred.',Hindi:'केवल काल्पनिक बचत आवंटन; यह सत्यापित बैंक शेष नहीं है। पैसे ट्रांसफर नहीं होते।',Hinglish:'Sirf theoretical savings allocation; verified bank balance nahi. Paise transfer nahi hote.',Marathi:'हे फक्त काल्पनिक बचत वाटप आहे; सत्यापित बँक शिल्लक नाही. पैसे हस्तांतरित होत नाहीत.',Gujarati:'માત્ર સૈદ્ધાંતિક બચત ફાળવણી; આ ચકાસાયેલ બેંક બેલેન્સ નથી. પૈસા ટ્રાન્સફર થતા નથી.',Bengali:'শুধু তাত্ত্বিক সঞ্চয় বরাদ্দ; এটি যাচাইকৃত ব্যাংক ব্যালেন্স নয়। টাকা স্থানান্তর হয় না.'}
export const contributionValue=(item:Contribution)=>item.direction==='withdrawal'?-item.amountPaise:item.amountPaise
export function validateAllocations(goal:Goal,items:readonly Contribution[]){
 let total=0n
 for(const item of items.filter(item=>item.goalId===goal.id).sort((a,b)=>a.date.localeCompare(b.date)||Number(!!a.direction)-Number(!!b.direction))){
  if(item.date<goal.startDate||item.date>goal.endDate)throw new RangeError('Keep all allocations and withdrawals within the goal dates.')
  total+=BigInt(contributionValue(item))
  if(total<0n)throw new RangeError('Withdrawal exceeds the theoretical allocation available on that date.')
  if(total>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('Savings allocation exceeds the supported range.')
 }
}
export function planningProgress(goal:Goal,contributions:readonly Contribution[],transactions:readonly Transaction[],now:Date){
 const today=reportingDate(now),eligible=contributions.filter(item=>item.date<=today)
 const progress=calculateGoalProgress(goal,eligible,transactions,now)
 const first=today<goal.startDate?goal.startDate:today
 const days=goal.endDate<today?0:Math.round((Date.parse(goal.endDate)-Date.parse(first))/86400000)+1
 const required=progress.remainingPaise===0?0:days?Number((BigInt(progress.remainingPaise)+BigInt(days)-1n)/BigInt(days)):null
 const duration=Math.round((Date.parse(goal.endDate)-Date.parse(goal.startDate))/86400000)+1
 const elapsed=Math.max(0,Math.min(duration,Math.round((Date.parse(today)-Date.parse(goal.startDate))/86400000)+1))
 const numerator=BigInt(goal.targetPaise)*BigInt(elapsed),denominator=BigInt(duration)
 const trajectory=Number((numerator+denominator-1n)/denominator)
 const state:'archived'|'not_started'|'expired'|'behind'|'on_track'|'ahead'=goal.archivedOn?'archived':today<goal.startDate?'not_started':today>goal.endDate&&progress.remainingPaise>0?'expired':BigInt(progress.currentPaise)*denominator<numerator?'behind':BigInt(progress.currentPaise)*denominator===numerator?'on_track':'ahead'
 return {name:goal.name,type:goal.type,currentPaise:progress.currentPaise,targetPaise:'budgetPeriod' in progress?progress.budgetPeriod.availablePaise:goal.targetPaise,remainingPaise:progress.remainingPaise,percentage:progress.percentage,daysRemaining:'budgetPeriod' in progress?progress.daysRemaining:days,requiredDailyPaise:goal.type==='savings'?required:null,trajectoryPaise:goal.type==='savings'?trajectory:null,trajectoryState:goal.type==='savings'?state:null}
}
export function validatePlanMutation(input:PlanMutation){
 const value=planMutationSchema.parse(input),{operation,before,after,contribution}=value
 if(operation==='create'){
  if(before||!after||contribution)throw new RangeError('Invalid plan creation.')
 }else{
  if(!before)throw new RangeError('Select a plan first.')
  if(operation==='allocate'||operation==='withdraw'){
   if(after||!contribution||before.type!=='savings'||before.archivedOn||contribution.goalId!==before.id||Boolean(contribution.direction)!==(operation==='withdraw'))throw new RangeError('Invalid savings allocation.')
  }else if(!after||contribution||after.id!==before.id||after.type!==before.type)throw new RangeError('The plan identity and type must be retained.')
  if(operation==='archive'&&after && !(after.type==='spending'?after.budget?.archivedOn:after.archivedOn))throw new RangeError('Archive date required.')
 }
 if(after)goalSchema.parse(after)
 return value
}
export function checkPlanSnapshot(value:PlanMutation,state:GoalState){
 const normalize=(v:unknown):string=>JSON.stringify(v,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item)
 const actual=state.goals.find(goal=>goal.id===(value.before??value.after)!.id)??null
 if(normalize(actual)!==normalize(value.before))throw new RangeError('This plan changed or was deleted. Interpret again and review its latest details.')
 const contributions=state.contributions.filter(item=>item.goalId===value.before?.id)
 if(normalize(contributions)!==normalize(value.expectedContributions))throw new RangeError('Savings allocations changed. Interpret again before confirming.')
}
