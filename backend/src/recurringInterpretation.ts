import {recurringIntentSchema,type RecurringIntent,type RecurringResponse,type RecurringRule} from '@fintrk/transactions'
import {nextRecurringDate,dayAfter,validateRecurringRule} from '@fintrk/transactions/recurring'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {parseIndianAmount,normalizeDigits} from './indianAmounts.ts'
import {classifyExpense,paymentExpression,ambiguousPayment} from './loggingLanguage.ts'
export function parseRecurringCommand(text:string,now:Date):RecurringIntent|null{
 if(!/\b(?:recurring|subscription|subscriptions|every)\b|हर महीने|हर सप्ताह|हर दिन|દર મહિને|প্রতি মাসে|दर महिन/i.test(text))return null
 if(/\b(?:paid|spent|received)\b/i.test(text)&&!/\b(?:create|make|rule|recurring)\b/i.test(text))throw new RangeError('Should this be recorded once as a completed payment, or saved as a recurring rule?')
 const query=/\b(?:show|list|what|upcoming|retrieve)\b|^(?:my )?subscriptions[?.!]*$/i.test(text),frequency=/every (?:day|daily)|हर दिन|दररोज/i.test(text)?'daily':/every week|weekly|हर सप्ताह|साप्ताहिक/i.test(text)?'weekly':/every month|monthly|हर महीने|દર મહિને|প্রতি মাসে|दर महिन/i.test(text)?'monthly':/every year|yearly|annually|हर साल/i.test(text)?'yearly':null
 if(!query&&ambiguousPayment(text))throw new RangeError('Which actual payment method should this recurring rule use: Cash, UPI, debit/credit card, Bank Transfer or Wallet?')
 const quoted=text.match(/["“]([^"”]+)["”]/)?.[1]??null,dates=text.match(/\d{4}-\d{2}-\d{2}/g)??[]
 const day=text.match(/\bon\s+(?:the\s+)?(first|last|\d{1,2}(?:st|nd|rd|th)?)/i)?.[1]?.toLowerCase(),monthDay=day?day==='first'?1:day==='last'?31:parseInt(day):null
 const clean=text.replace(/\d{4}-\d{2}-\d{2}/g,match=>' '.repeat(match.length)).replace(/\bon\s+(?:the\s+)?(?:first|last|\d{1,2}(?:st|nd|rd|th)?)/gi,' ')
 const tokens=[...clean.matchAll(/[\p{L}\p{M}\p{N}]+(?:[.,][\p{L}\p{M}\p{N}]+)*/gu)],amounts:{value:number;evidence:string}[]=[]
 for(let a=0;a<tokens.length;a++)for(let b=Math.min(tokens.length,a+10);b>a;b--){const evidence=clean.slice(tokens[a].index!,tokens[b-1].index!+tokens[b-1][0].length),value=parseIndianAmount(evidence);if(value.success){amounts.push({value:value.data,evidence});a=b-1;break}}
 if(!query&&amounts.length>1)throw new RangeError('Give one exact recurring amount and one recurrence schedule.')
 let description=quoted
 if(!query&&!description){description=text.split(/\bevery\b|\b(?:daily|weekly|monthly|yearly)\b|हर महीने|हर सप्ताह|દર મહિને|প্রতি মাসে|दर महिन/i)[0].replace(/^(?:my|create|make|a|an|recurring|i pay|i receive)\s+/gi,'').replace(/\b(?:is|rupees|rs|inr|subscription|income|expense)\b/gi,'').replace(amounts[0]?.evidence??'\u0000','').replace(/\b(?:my|recurring|rule|for)\b/gi,'').replace(/[.,]/g,'').trim()||null}
 const income=/\b(?:salary|income|receive|earn)\b|वेतन|पगार|આવક|বেতন/i.test(text),expense=/\b(?:rent|pay|expense|subscription|bill|membership)\b|किराया|खर्च|ભાડું|ভাড়া/i.test(text)
 const startDate=dates.length>1?dates[0]:dates[0]&&!/\b(?:until|end)\b/i.test(text)?dates[0]:/starting tomorrow|from tomorrow/i.test(text)?dayAfter(reportingDate(now)):null
 const result=recurringIntentSchema.safeParse({intent:query?'QUERY_RECURRING_RULES':'CREATE_RECURRING_RULE',language:/[\u0a80-\u0aff]/.test(text)?'Gujarati':/[\u0980-\u09ff]/.test(text)?'Bengali':/[\u0900-\u097f]/.test(text)?/दर महिन|पगार/.test(text)?'Marathi':'Hindi':'English',description:query?quoted:description,type:income?'income':expense?'expense':null,category:income&&/salary|वेतन|पगार|বেতন/i.test(text)?'Salary':classifyExpense(text),paymentMethod:paymentExpression(text),amountPaise:amounts[0]?.value??null,amountEvidence:amounts[0]?.evidence??null,frequency,startDate,endDate:dates.length>1?dates[1]:dates[0]&&/\b(?:until|end)\b/i.test(text)?dates[0]:null,monthDay,subscription:/\bsubscriptions?\b/i.test(text)})
 if(!result.success)throw new RangeError('Please give valid recurring dates, amount and schedule.')
 return result.data
}
export function recurringResponse(input:RecurringIntent,rules:RecurringRule[],now:Date):RecurringResponse{
 if(input.intent==='QUERY_RECURRING_RULES')return {intent:input,proposedRule:null,rules:rules.filter(rule=>(!input.description||rule.description.toLocaleLowerCase().includes(input.description.toLocaleLowerCase()))&&(!input.type||rule.type===input.type)&&(!input.subscription||rule.subscription))}
 if(!input.amountPaise||!input.description||!input.type||!input.frequency)throw new RangeError('Give the recurring description, exact amount, income or expense type, and daily/weekly/monthly/yearly frequency.')
 const today=reportingDate(now)
 let startDate=input.startDate??today
 if(input.startDate&&input.monthDay&&Number(input.startDate.slice(8))!==input.monthDay)throw new RangeError('Use a start date containing the original anchor day, then choose its next clamped occurrence. For a monthly 31st schedule, start on a 31st.')
 if(input.monthDay&&!input.startDate){
  if(input.frequency!=='monthly')throw new RangeError('Give an explicit start date for a day-specific non-monthly schedule.')
  const date=new Date(`${today.slice(0,7)}-01T00:00Z`)
  while(true){const last=new Date(date);last.setUTCMonth(last.getUTCMonth()+1);last.setUTCDate(0);if(last.getUTCDate()>=input.monthDay){date.setUTCDate(input.monthDay);startDate=date.toISOString().slice(0,10);break}date.setUTCMonth(date.getUTCMonth()-1)}
 }
 const base:RecurringRule={id:crypto.randomUUID(),type:input.type,description:input.description,amountPaise:input.amountPaise,category:input.category??'Other',paymentMethod:input.paymentMethod??'Unspecified',frequency:input.frequency,startDate,endDate:input.endDate,nextDate:null,status:'active',subscription:input.type==='expense'&&input.subscription,sourceTransactionId:null}
 const proposedRule=validateRecurringRule({...base,nextDate:nextRecurringDate(base,input.startDate??today)},null)
 return {intent:input,proposedRule,rules:[]}
}
export function validateRecurringExtraction(raw:unknown,text:string){const value=recurringIntentSchema.parse(raw);if(value.intent==='CREATE_RECURRING_RULE'){const amount=value.amountEvidence&&parseIndianAmount(value.amountEvidence);if(!amount||!amount.success||amount.data!==value.amountPaise||!normalizeDigits(text).toLocaleLowerCase().includes(normalizeDigits(value.amountEvidence!).toLocaleLowerCase()))throw new RangeError('Please confirm the exact recurring amount.');if(value.subscription&&!/\bsubscription\b|सदस्य|સબ્સ્ક્રિપ્શન|সাবস্ক্রিপশন/i.test(text))throw new RangeError('Please explicitly designate a subscription, or leave that option off.')}return value}
