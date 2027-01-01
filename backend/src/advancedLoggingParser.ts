import type {AdvancedInterpretation} from './interpretation.ts'
import {parseIndianAmount} from './indianAmounts.ts'
import {ambiguousPayment,classifyExpense,correctedAmount,hasPersonalShare,incompleteActivity,paymentExpression} from './loggingLanguage.ts'
type Item=AdvancedInterpretation['transactions'][number]
function amounts(text:string){
 const tokens=[...text.matchAll(/[\p{L}\p{M}\p{Nd}]+(?:[.,][\p{L}\p{M}\p{Nd}]+)*/gu)]
 const matches:{start:number;end:number;evidence:string;amountPaise:number}[]=[]
 for(let start=0;start<tokens.length;start++)for(let end=Math.min(tokens.length,start+12);end>start;end--){
  const a=tokens[start].index!,b=tokens[end-1].index!+tokens[end-1][0].length,evidence=text.slice(a,b),parsed=parseIndianAmount(evidence)
  if(parsed.success){matches.push({start:a,end:b,evidence,amountPaise:parsed.data});start=end-1;break}
 }
 return matches
}
function dateParts(text:string,tenseEvidence=text){
 let clean=text,date:string|null=null,time:string|null=null,timeOfDay:Item['timeOfDay']=null
 const dates=[...text.matchAll(/day before yesterday|last (?:night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|yesterday|today|tomorrow|\d{4}-\d{2}-\d{2}|गईकाल|गईकल|ગઈકાલે|গতকাল|काल|कल|\bkal\b|आज|\baaj\b/gi)]
 if(dates.length>1)return null
 if(dates[0]){
  const token=dates[0][0]
  const yesterday=['काल','कल','गईकाल','गईकल','ગઈકાલે','গতকাল']
  const romanPast=/^kal$/i.test(token)&&/\b(?:kharch (?:kiya|kiye|ki|kara)|(?:paise )?diye|pay kiya|mila|mili)\b/i.test(tenseEvidence)
  const lastNight=/^last night$/i.test(token)
  date=/^(?:आज|aaj)$/i.test(token)?'today':yesterday.includes(token)||romanPast||lastNight?'yesterday':token.toLowerCase()
  if(lastNight)timeOfDay='night'
  if(/^kal$/i.test(token)&&!romanPast)return null
  if((token==='काल'||token==='कल')&&!/केले|दिले|खर्च|मिळाल|थे|था/i.test(tenseEvidence))return null
  clean=clean.replace(token,'')
 }
 const part=clean.match(/\b(morning|afternoon|evening|night|raat)\b|सुबह|शाम|सकाळी|સવારે|સાંજે|সকালে|সন্ধ্যায়|(?<![\p{L}\p{M}])(?:रात्री|रातरी|रात|રાત્રે(?:મે)?|রাতে)(?![\p{L}\p{M}])/iu)
 if(part){timeOfDay=/morning|सुबह|सकाळी|સવારે|সকালে/i.test(part[0])?'morning':/afternoon/i.test(part[0])?'afternoon':/evening|शाम|સાંજે|সন্ধ্যায়/i.test(part[0])?'evening':'night';clean=clean.replace(part[0],'');date??='today'}
 const clock=clean.match(/\bat\s+((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)\b/i)
 if(clock){if(timeOfDay)return null;time=clock[1];clean=clean.replace(clock[0],'')}
 if(/\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|ago)\b|\d{1,2}:\d{2}/i.test(clean))return null
 return {clean,date,time,timeOfDay}
}
const expense=/\b(?:spent|paid|spend kiye|kharch (?:kiya|kiye|ki|kara)|pay kiya|diye|cost|expenses|expense|dinner was)\b|खर्च|दिए|दिया|दिले|ખર્ચ્?યા|આપ્યા|খরচ|খরোছ করেছি|দিয়েছি/i
const income=/\b(?:received|earned)\b|मिला|मिली|मिळाला|मिळाले|મળ્યો|পেয়েছি/i
const englishPaymentDetail=String.raw`(?:(?:i\s+)?paid(?:\s+(?:it|the bill))?\s+)?(?:(?:in|by|via|with|using)\s+)?(?:cash|upi|(?:debit|credit) card|bank transfer|wallet)`
const englishPaymentSuffix=new RegExp(String.raw`(?:\s+and\s+|,\s*(?:and\s+)?)`+englishPaymentDetail+String.raw`[.!]?\s*$`,'iu')
function description(text:string){return text
 .replace(englishPaymentSuffix,' ')
 .replace(/\s+(?:aur\s+(?:cash|upi)\s+(?:mein|me|se)\s+pay kiya|और\s+(?:नकद|नगद|कैश)(?:\s+में)?\s+भुगतान किया|और\s+(?:कैश|यूपीआई)\s+(?:में|से)\s+पे किया|आणि\s+रोख(?:\s+पैसे)?\s+दिले|અને\s+(?:રોકડા?|રોકળા)\s+ચ[ુૂ]કવ્યા|এবং\s+নগদ\s+দিয়েছি)[.!।]*\s*$/iu,' ')
 .replace(/\b(?:maine|kharch|mein|pay kiya)\b|\s+पर(?=\s|$)/giu,' ')
 .replace(/\b(?:daily expenses|daily summary|i|my|our|a|an|the|today|spent|paid|spend|kiye|diye|ke|liye|pe|received|earned|was|cost|rupees|rupaye|rupay|rs|inr|on|for|as|of|at|using|through|via|by|with|from|and|sorry|no|nahi|using|it|in|personal|share|split|between|people)\b/gi,' ')
 .replace(/मैंने|मुझे|आज|रुपये|रुपए|रुपे|रुपिस|खर्च कि(?:ए|ये|या)|खर्च|दिए|दिया|था|थी|नहीं|मी |मला |केले|दिले|मिळाला|मिळाले|મેં|મને|માટે|રૂપિયા|ખર્ચ્?યા|આપ્યા|મળ્યો|আমি|জন্য|টাকা|খরচ করেছি|খরোছ করেছি|খরচ|দিয়েছি|পেয়েছি/gu,' ')
 .replace(/UPI|Cash|Debit Card|Credit Card|Bank Transfer|Wallet|GPay|PhonePe|Paytm|Google Pay|नकद|नगद|कैश|कॅश|रोख|રોકડા?|કેશ|নগদ|ক্যাশ/gi,' ').replace(/[,:;.!।]/g,' ').replace(/\s+/g,' ').trim()}

const paymentContinuation=new RegExp(String.raw`^(?:(?:and|और|aur|आणि|અને|এবং)\s+)?(?:`+englishPaymentDetail+String.raw`|(?:नकद|नगद|कैश)(?:\s+में)?\s+भुगतान किया|(?:cash|upi)\s+(?:mein|me|se)\s+pay kiya|रोख(?:\s+पैसे)?\s+दिले|રોકડા?\s+ચૂકવ્યા|নগদ\s+দিয়েছি)[.!।]*\s*$`,'iu')

function loggingClauses(text:string):string[]{
 const content=text.replace(/^\s*(?:daily expenses|daily summary)\s*:\s*/i,'')
 const separators=[...content.matchAll(/\s*;\s*|\s*(?:(?<!\p{Nd}),|,(?!\p{Nd}))\s*|\s+and\s+(?=(?:(?:i\s+)?(?:spent|paid|received|earned)\b|\d+(?:\.\d+)?\s+(?:on|for)\b|(?:tea|bus|vegetables|milk|chai)\b))|\s+और\s+(?=(?:सब्ज|बस|चाय))/giu)]
 const clauses:string[]=[]
 let start=0
 for(const [index,separator] of separators.entries()){
  const next=content.slice(separator.index+separator[0].length,separators[index+1]?.index)
  const clause=content.slice(start,separator.index)
  const comma=separator[0].includes(',')
  if(comma){
   const prefix=dateParts(clause,next)
   if(prefix?.date&&!prefix.clean.trim())continue
  }
  if((comma||/^\s+and\s+$/i.test(separator[0]))&&paymentContinuation.test(next)&&amounts(clause).length>0)continue
  clauses.push(clause)
  start=separator.index+separator[0].length
 }
 clauses.push(content.slice(start))
 return clauses.filter(value=>value.trim())
}
export function parseAdvancedCommand(text:string):AdvancedInterpretation|null{
 const clarify=(clarification:string):AdvancedInterpretation=>({clarification,transactions:[]})
 const problem=incompleteActivity(text)
 if(problem)return clarify(problem)
 if(/^(?:change|correct|delete|update|remove|what|how|compare|only|and last)\b/i.test(text.trim()))return null
 const independent=/;|\band\s+(?=(?:i\s+)?(?:spent|paid|received|earned)\b)/i.test(text)
 const parts=dateParts(text)??(independent?{clean:text,date:null,time:null,timeOfDay:null}:null)
 if(!parts)return clarify('Which exact date and time or part of day should be used?')
 const all=amounts(parts.clean)
 const completedIncome=income.test(text),completedExpense=expense.test(text)
 if(/\brefund\b/i.test(text)&&!completedIncome&&!/\bpaid\b/i.test(text))return clarify('Was the refund received as income or paid out as an expense?')
 const shareMarker=parts.clean.match(/\bmy (?:personal )?share(?: was| is| of)?\b|मेरा हिस्सा|माझा वाटा|મારો ભાગ|আমার (?:ভাগ|অংশ)/i)
 if(shareMarker){
  const head=parts.clean.slice(0,shareMarker.index),tail=parts.clean.slice(shareMarker.index!+shareMarker[0].length),total=amounts(head)[0],share=amounts(tail)[0]
  if(!total||!share||share.amountPaise>total.amountPaise)return clarify('What exact personal share did you pay, and what was the full bill?')
  if(ambiguousPayment(text))return clarify('What actual payment method was used for your personal share?')
  const desc=description(head.slice(0,total.start))
  if(!desc)return null
  const method=paymentExpression(tail)??paymentExpression(head)
  return {clarification:null,transactions:[{type:'expense',amountPaise:total.amountPaise,amountEvidence:total.evidence,description:desc,category:classifyExpense(text),paymentMethod:method,paymentEvidence:method?text:null,statementEvidence:text,date:parts.date,time:parts.time,timeOfDay:parts.timeOfDay,paymentSplit:null,personalShare:{amountPaise:share.amountPaise,amountEvidence:share.evidence}}]}
 }
 if(/\bsplit (?:between|among|with)\b/i.test(text))return clarify('Did you pay the full bill, or what exact personal share should be recorded?')
 if(all.length>=3){
  const components=all.slice(1).map((amount,index)=>{
   const evidence=parts.clean.slice(amount.end,all[index+2]?.start??parts.clean.length).trim()
   return {...amount,paymentEvidence:evidence,paymentMethod:paymentExpression(evidence)}
  })
  if(components.every(value=>value.paymentMethod&&!/\b(?:on|for|spent|paid|received|earned)\b/i.test(value.paymentEvidence))){
   const total=all[0]
   if(components.reduce((sum,value)=>sum+BigInt(value.amountPaise),0n)!==BigInt(total.amountPaise))return clarify('The payment components do not equal the total. Please correct the amounts.')
   const desc=description(parts.clean.slice(0,all[1].start).replace(total.evidence,''))
   if(!desc)return null
   return {clarification:null,transactions:[{type:completedIncome?'income':'expense',amountPaise:total.amountPaise,amountEvidence:total.evidence,description:desc,category:classifyExpense(desc),paymentMethod:null,paymentEvidence:null,statementEvidence:text,date:parts.date,time:parts.time,timeOfDay:parts.timeOfDay,personalShare:null,paymentSplit:{totalPaise:total.amountPaise,totalEvidence:total.evidence,components:components.map(value=>({amountPaise:value.amountPaise,amountEvidence:value.evidence,paymentMethod:value.paymentMethod!,paymentEvidence:value.paymentEvidence}))}}]}
  }
 }
 const corrected=correctedAmount(parts.clean)
 const sharedDate=/^\s*(?:today|yesterday|day before yesterday|last (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|आज|aaj)[\s,]/i.test(text)?parts.date:null
 const clauses=corrected?[text]:loggingClauses(text)
 if(clauses.length>10)return clarify('Please provide at most ten transactions.')
 const transactions:Item[]=[]
 for(const originalClause of clauses){
  const local=dateParts(originalClause)
  if(!local)return clarify('Which exact date and time should be used for this transaction?')
  const clause=local.clean
  const found=amounts(clause)
  const amount=corrected?found.find(value=>value.amountPaise===corrected.amountPaise&&value.evidence.includes(corrected.evidence)):found.length===1?found[0]:undefined
  if(!amount)return null
  if(ambiguousPayment(clause))return clarify('Specify UPI or Wallet for the app, or Debit Card versus Credit Card.')
  if(!completedIncome&&!completedExpense&&!/daily expenses|daily summary/i.test(text)&&!corrected)return null
  let descText=clause
  for(const match of [...found].reverse())descText=descText.slice(0,match.start)+descText.slice(match.end)
  const desc=description(descText)
  if(!desc||desc.length>200||/\d|\b(?:or|maybe|next|magic|tomorrow)\b/i.test(desc))return null
  let method=paymentExpression(clause)
  if(/\bvia\b/i.test(clause)&&!method)return clarify('Which actual payment method did you use?')
  const type=income.test(clause)?'income':expense.test(clause)?'expense':completedIncome&&!completedExpense?'income':'expense'
  // Clause evidence must be verbatim, including any date removed for deterministic parsing.
  const statement=originalClause.trim()
  transactions.push({type,amountPaise:amount.amountPaise,amountEvidence:amount.evidence,description:desc,category:classifyExpense(desc),paymentMethod:method,paymentEvidence:method?statement:null,statementEvidence:statement,date:local.date??sharedDate,time:local.time,timeOfDay:local.timeOfDay,paymentSplit:null,personalShare:null})
 }
 return transactions.length?{clarification:null,transactions}:null
}
