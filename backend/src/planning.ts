import {planningIntentSchema,type PlanningIntent,type PlanningResponse,type GoalState,type Goal,type Transaction} from '@fintrk/transactions'
import {budgetRange,defaultBudgetConfig,updateBudgetGoal,createBudgetGoal,calculateBudgetHistory} from '@fintrk/transactions/budgetCalculations'
import {planningProgress,validateAllocations} from '@fintrk/transactions/planning'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {parseIndianAmount,normalizeDigits} from './indianAmounts.ts'
import {classifyExpense} from './loggingLanguage.ts'

export function isPlanningCommand(text:string){return /\bbudget\b|\bgoal\b|\bfund\b|\bsave\b|\bsavings\b|how much more.*need for|बजट|बजेट|बच[ताि]|वाचव|लक्ष्य|ध्येय|બજેટ|બચ[તા]|লক্ষ্য|বাজেট|সঞ্চয়/i.test(text)}
function language(text:string):PlanningIntent['language']{return /[\u0a80-\u0aff]/.test(text)?'Gujarati':/[\u0980-\u09ff]/.test(text)?'Bengali':/[\u0900-\u097f]/.test(text)?/माझ|साठी|मध्ये|ठेवा|करायच|बजेट/.test(text)?'Marathi':'Hindi':/\b(?:mera|mere|mujhe|liye|karo|mein|chahiye)\b/i.test(text)?'Hinglish':'English'}
export function parsePlanningCommand(text:string,now:Date):PlanningIntent|null{
 if(!isPlanningCommand(text))return null
 if(/\b(?:increase|reduce|decrease)\b.*\bby\b|\b(?:not|don't|do not|maybe|approximately)\b/i.test(text))throw new RangeError('Please state one definite planning action and the exact final target amount.')
 if(/^(?:net savings|savings rate|savings goal progress|remaining budget|total|category-wise|payment)/i.test(text.trim()))return null
 if(/\b(?:spent|paid|received|earned)\b/i.test(text)&&!/\b(?:allocate|withdraw)\b/i.test(text))return null
 if(/^(?:how much (?:is|have)|what is).*budget|^how much.*budget.*(?:this|last) month/i.test(text))return null
 const budget=/budget|बजट|बजेट|બજેટ|বাজেট/i.test(text),query=/how|on track|progress|remaining|कितन|किती|कितना|કેટલ|কত|कैसा|कैसी/i.test(text)
 const archive=/archive|बंद|સંગ્રહ|আর্কাইভ/i.test(text),withdraw=/withdraw|remove|निकाल|काढ|ઉપાડ|তুল/i.test(text)
 const allocate=!budget&&/\badd\b|allocate|contribute|जोड़|जमा|जोड|ઉમેર|যোগ/i.test(text)
 const update=/increase|change|update|reduce|बढ़ा|बढ|बदल|વધાર|পরিবর্তন/i.test(text)
 const intent:PlanningIntent['intent']=query?(budget?'QUERY_BUDGET':'QUERY_GOAL'):archive?(budget?'ARCHIVE_BUDGET':'ARCHIVE_GOAL'):withdraw?'WITHDRAW_SAVINGS':allocate?'ALLOCATE_SAVINGS':budget?(update?'UPDATE_BUDGET':'CREATE_BUDGET'):update?'UPDATE_GOAL':'CREATE_GOAL'
 let period:PlanningIntent['period']=/weekly|this week|साप्ताहिक|અઠવાડ|সাপ্তাহিক/i.test(text)?'weekly':/monthly|this month|मासिक|महीने|महीना|mahine|માસિક|মাসিক/i.test(text)?'monthly':/yearly|this year|annual|वार्षिक|વર્ષ|বার্ষিক/i.test(text)?'yearly':null
 const today=reportingDate(now),dates=text.match(/\d{4}-\d{2}-\d{2}/g)??[]
 let endDate=dates.at(-1)??null,startDate=dates.length>1?dates[0]:null
 if(dates.length>1&&!period&&intent==='CREATE_BUDGET')period='custom'
 if(allocate||withdraw){startDate=dates[0]??null;endDate=null}
 const months=['january','february','march','april','may','june','july','august','september','october','november','december']
 const regional:Record<string,number>={'दिसंबर':11,'दिसम्बर':11,'डिसेंबर':11,'ડિસેમ્બર':11,'ডিসেম্বর':11}
 const monthMatches=[...text.toLowerCase().matchAll(new RegExp(`(?:by|until|तक|पर्यंत|સુધી|মধ্যে)\\s*(${months.join('|')}|${Object.keys(regional).join('|')})(?:\\s+(20\\d{2}))?`,'gi')),...text.toLowerCase().matchAll(new RegExp(`(${Object.keys(regional).join('|')})(?:\\s+(20\\d{2}))?\\s*(?:तक|पर्यंत|સુધી|মধ্যে)`,'g'))].sort((a,b)=>a.index!-b.index!)
 const month=monthMatches.at(-1)
 if(month&&(!dates.length||month.index!>text.lastIndexOf(dates.at(-1)!))){const m=months.indexOf(month[1].toLowerCase()),index=m<0?regional[month[1]]:m,year=Number(month[2]??today.slice(0,4));endDate=new Date(Date.UTC(year,index+1,0)).toISOString().slice(0,10)}
 let amountText=text.replace(/\d{4}-\d{2}-\d{2}/g,match=>' '.repeat(match.length))
 for(const match of monthMatches)if(match[2]){const start=match.index!+match[0].lastIndexOf(match[2]);amountText=amountText.slice(0,start)+'    '+amountText.slice(start+4)}
 const tokens=[...amountText.matchAll(/[\p{L}\p{M}\p{N}]+(?:[.,][\p{L}\p{M}\p{N}]+)*/gu)]
 const amounts:{value:number;evidence:string}[]=[]
 for(let a=0;a<tokens.length;a++)for(let b=Math.min(tokens.length,a+10);b>a;b--){const evidence=amountText.slice(tokens[a].index!,tokens[b-1].index!+tokens[b-1][0].length),v=parseIndianAmount(evidence);if(v.success){amounts.push({value:v.data,evidence});a=b-1;break}}
 if(amounts.length>1)throw new RangeError('Please give one exact planning amount and an unambiguous deadline.')
 const category=budget?classifyExpense(text):null
 let name:string|null=null
 const nameText=text.replace(/\d{4}-\d{2}-\d{2}/g,'').replace(/\s+(?:on|dated)\s*$/i,'').trim()
 const named=text.match(/["“]([^"”]+)["”]/)??text.match(/(?:named|called|नाम|नाव)\s+([^.,]+)$/i)
 if(named)name=named[1].trim()
 else if(budget&&category==='Other'){
  const reference=text.match(/(?:my|the)\s+(.+?)\s+budget/i)?.[1].replace(/\b(?:weekly|monthly|yearly|annual|overall)\b/gi,'').trim()
  if(reference)name=`${reference} budget`
 }
 else if(!budget){
  const match=nameText.match(/for\s+(?:my\s+)?(.+?)(?=\s+(?:by|goal)\b|[?.!]|$)/i)??nameText.match(/(?:to|from|my)\s+(?:my\s+)?(.+?)(?=\s+(?:goal)\b|[?.!]|$)/i)
  if(match)name=match[1].replace(/\b(?:savings|goal)\b/gi,'').trim()||null
  const regionalName=text.match(/^(.+?)\s*(?:के लिए|ke liye|साठी|માટે|জন্য)/iu)
  if(regionalName)name=regionalName[1].replace(/^(?:मुझे|मला|મારે|मैं|mujhe)\s*/i,'').trim()
 }
 const result=planningIntentSchema.safeParse({intent,language:language(text),name,category:category==='Other'?null:category,period,startDate,endDate,amountPaise:amounts[0]?.value??null,amountEvidence:amounts[0]?.evidence??null,metric:/on track|राह|योग्य|পথে/i.test(text)?'on_track':/more|remaining|कितन|किती|કેટલ|কত/i.test(text)?'remaining':'progress'})
 if(!result.success)throw new RangeError('Please provide valid dates and an exact plan name, amount and period.')
 return result.data
}
export function validatePlanningExtraction(raw:unknown,text:string){
 const value=planningIntentSchema.parse(raw)
 if(!isPlanningCommand(text))throw new RangeError('Please state the budget or savings goal command explicitly.')
 if(value.amountPaise!==null){const amount=value.amountEvidence&&parseIndianAmount(value.amountEvidence);if(!amount||!amount.success||amount.data!==value.amountPaise||!normalizeDigits(text).toLowerCase().includes(normalizeDigits(value.amountEvidence!).toLowerCase()))throw new RangeError('Please confirm the exact planning amount.')}
 return value
}
export function buildPlanningResponse(request:PlanningIntent,state:GoalState,transactions:readonly Transaction[],now:Date,selectedId?:string):PlanningResponse{
 const budget=request.intent.endsWith('BUDGET'),today=reportingDate(now),query=request.intent.startsWith('QUERY'),creating=request.intent.startsWith('CREATE')
 const allocation=request.intent==='ALLOCATE_SAVINGS'||request.intent==='WITHDRAW_SAVINGS'
 const datesMatch=(goal:Goal)=>{
  if(allocation)return true
  if(budget&&goal.budget&&(request.startDate||request.endDate))return calculateBudgetHistory(goal,[],now).some(period=>(!request.startDate||period.startDate===request.startDate)&&(!request.endDate||period.endDate===request.endDate))
  return (!request.startDate||goal.startDate===request.startDate)&&(!request.endDate||creating||request.intent==='UPDATE_GOAL'||goal.endDate===request.endDate)
 }
 let matches=state.goals.filter(goal=>goal.type===(budget?'spending':'savings')&&!goal.archivedOn&&!goal.budget?.archivedOn&&(!request.name||goal.name.toLocaleLowerCase()===request.name.toLocaleLowerCase())&&(!request.category||goal.category===request.category)&&(!request.period||goal.period===request.period)&&datesMatch(goal))
 if(selectedId)matches=matches.filter(goal=>goal.id===selectedId)
 const response:PlanningResponse={request,candidates:[],contribution:null,expectedContributions:[],answer:null}
 // Setting a named/category budget updates an existing unique match. Savings creation is explicit.
 if(creating&&(!budget||matches.length===0)){
  if(!request.amountPaise)throw new RangeError('What exact target or spending limit should be used?')
  if(!budget&&!request.name)throw new RangeError('What name should this savings goal have?')
  if(budget&&!request.period)throw new RangeError('Choose weekly, monthly, yearly or a custom start and end date.')
  if(budget&&request.period==='custom'&&!request.endDate)throw new RangeError('Give both custom budget dates.')
  if(!budget&&!request.endDate)throw new RangeError('What exact deadline should the savings goal have? Include the year if needed.')
  const period=budget?request.period!:'custom',range=budget?budgetRange(period,request.startDate??today,request.endDate??undefined):{start:request.startDate??today,end:request.endDate!}
  if(range.end<today)throw new RangeError('Choose a current or future deadline, including its year.')
  const after=createBudgetGoal({id:crypto.randomUUID(),name:request.name??`${request.category??'Overall'} budget`,type:budget?'spending':'savings',targetPaise:request.amountPaise,period,startDate:range.start,endDate:range.end,category:budget?request.category:null,...(budget?{budget:{...defaultBudgetConfig,repeat:true}}:{})},now)
  response.candidates=[{before:null,after}];return response
 }
 if(matches.length>100)throw new RangeError('Please narrow the plan by exact name, category and period.')
 if(!matches.length)throw new RangeError('No matching active plan was found. Give its exact name, category or period, or explicitly create a new plan.')
 if(matches.length>1){response.candidates=matches.map(before=>({before,after:null}));return response}
 const before=matches[0];response.expectedContributions=state.contributions.filter(item=>item.goalId===before.id)
 const referencedPeriods=budget&&(request.startDate||request.endDate)?calculateBudgetHistory(before,transactions,now).filter(period=>(!request.startDate||period.startDate===request.startDate)&&(!request.endDate||period.endDate===request.endDate)):[]
 if(referencedPeriods.length>1)throw new RangeError('Specify one complete budget period.')
 if(query){
  response.candidates=[{before,after:null}];response.answer=planningProgress(before,state.contributions,transactions,now)
  if(referencedPeriods[0]){const period=referencedPeriods[0];response.answer={...response.answer,name:period.name,currentPaise:period.currentPaise,targetPaise:period.availablePaise,remainingPaise:period.remainingPaise,percentage:period.percentage,daysRemaining:period.daysRemaining}}
  return response
 }
 if(referencedPeriods[0]&&(referencedPeriods[0].endDate<today||referencedPeriods[0].startDate>today))throw new RangeError('Budget edits apply to current and future settings. Closed period settings are retained; select the active period or create a separate budget.')
 if(request.intent==='ALLOCATE_SAVINGS'||request.intent==='WITHDRAW_SAVINGS'){
  if(!request.amountPaise)throw new RangeError('What exact theoretical allocation amount should be changed?')
  const contribution={id:crypto.randomUUID(),goalId:before.id,amountPaise:request.amountPaise,date:request.startDate??today,...(request.intent==='WITHDRAW_SAVINGS'?{direction:'withdrawal' as const}:{})}
  if(contribution.date>today)throw new RangeError('Choose today or a past date for a recorded theoretical allocation.')
  validateAllocations(before,[...state.contributions,contribution]);response.contribution=contribution;response.candidates=[{before,after:null}];return response
 }
 let after:Goal
 if(request.intent.startsWith('ARCHIVE'))after=budget?updateBudgetGoal(before,{budget:{...(before.budget??defaultBudgetConfig),archivedOn:today}},now):{...before,archivedOn:today}
 else{
  if(!request.amountPaise&&!request.endDate)throw new RangeError('State the new target amount or deadline.')
  const patch={...(request.amountPaise?{targetPaise:request.amountPaise}:{}),...(!budget&&request.endDate?{endDate:request.endDate,period:'custom' as const}:{})}
  after=budget?updateBudgetGoal(before,patch,now):{...before,...patch}
  validateAllocations(after,state.contributions)
 }
 response.candidates=[{before,after}];return response
}
