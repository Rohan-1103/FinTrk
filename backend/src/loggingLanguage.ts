import {parseIndianAmount} from './indianAmounts.ts'
import type {Transaction} from '@fintrk/transactions'
export function incompleteActivity(text:string):string|null{
 if(/\b(?:will|would|might|planning|plan to|going to|what if|if i|did not|didn't|never spent|never paid|have not paid)\b|दूँगा|दूंगा|करूँगा|करूंगा|देणार|करणार|આપીશ|કરીશ|খরচ করব|খরচ করবো|টাকা দেব/i.test(text))return 'Only completed transactions can be logged. Please confirm what was actually paid or received.'
 if((/\b(?:around|approximately|roughly|maybe)\b|\d+\s+or\s+\d+|\bbetween\s+\d+\s+and\s+\d+/i.test(text)||(/\babout\b/i.test(text)&&!/\bwhat about\b/i.test(text))))return 'What exact amount was actually paid or received?'
 if(/\b(?:how much|what was my|what is my|can i afford|could i afford)\b/i.test(text))return 'Is this a financial information query or a completed transaction to record?'
 return null
}
function paymentExpressions(text:string){
 const found=new Set<Transaction['paymentMethod']>()
 if(/\bupi\b|यूपीआई|यूपीआय|યુપીઆઈ|ইউপিআই/i.test(text))found.add('UPI')
 if(/\bcash\b|नकद|नगद|कैश|कॅश|रोख|રોકડા?|(?<![\p{L}\p{M}])રોકળા(?![\p{L}\p{M}])|કેશ|নগদ|ক্যাশ/iu.test(text))found.add('Cash')
 if(/\bdebit card\b|डेबिट|ડેબિટ|ডেবিট/i.test(text))found.add('Debit Card')
 if(/\bcredit card\b|क्रेडिट|ક્રેડિટ|ক্রেডিট/i.test(text))found.add('Credit Card')
 if(/\bbank transfer\b|बैंक ट्रांसफर|बँक हस्तांतरण|બેંક ટ્રાન્સફર|ব্যাংক ট্রান্সফার/i.test(text))found.add('Bank Transfer')
 if(/\bwallet\b|वॉलेट|વોલેટ|ওয়ালেট/i.test(text))found.add('Wallet')
 return found
}
export function paymentExpression(text:string):Transaction['paymentMethod']|null{
 const found=paymentExpressions(text)
 return found.size===1?[...found][0]:null
}
export function ambiguousPayment(text:string){
 const found=paymentExpressions(text)
 return found.size>1||(found.size===0&&/\b(?:paytm|gpay|google pay|phonepe|card)\b|पेटीएम|फोनपे|ગૂગલ પે|পেটিএম/i.test(text))
}
export function hasPersonalShare(text:string){return /\bmy (?:personal )?share\b|मेरा हिस्सा|मेरी हिस्सेदारी|माझा वाटा|મારો ભાગ|আমার ভাগ|আমার অংশ/i.test(text)}
export function correctedAmount(text:string){
 const marker=/[, ]+(?:sorry|no(?!t\b)|nahi|नहीं|नही)\s+(.+)/i.exec(text)
 if(!marker)return null
 const tail=marker[1].replace(/[.!।]+$/,'').trim().split(/\s+/)
 for(let length=Math.min(8,tail.length);length>0;length--){const evidence=tail.slice(0,length).join(' ');const parsed=parseIndianAmount(evidence);if(parsed.success)return {amountPaise:parsed.data,evidence}}
 return null
}
export function classifyExpense(description:string):Transaction['category']{
 for(const [category,pattern] of [
 ['Food & Drink',/\b(?:tea|chai|chaha|coffee|cafe|ccd|lunch|dinner|breakfast|snacks|food)\b|चाय|चहा|खाना|खाने|जेवण|(?<![\p{L}\p{M}])डिनर(?![\p{L}\p{M}])|ચા|ભોજન|চা|খাবার/iu],
 ['Groceries',/\b(?:grocery|groceries|vegetables|milk)\b|सब्ज|किरान|दूध|भाजी|किराण|શાકભાજી|કરિયાણા|દૂધ|সবজি|বাজার|দুধ/i],
 ['Transport',/\b(?:auto|taxi|bus|metro|train|petrol|fuel|transport|travel|uber|ola)\b|पेट्रोल|बस|ऑटो|यात्रा|प्रवास|બસ|પેટ્રોલ|ઓટો|ভ্রমণ|বাস|ট্যাক্সি/i],
 ['Salary',/\bsalary\b|वेतन|पगार|પગાર|বেতন/i],['Health',/\b(?:medicine|doctor|hospital)\b|दवा|औषध|દવા|ওষুধ/i],
 ['Bills & Utilities',/\b(?:rent|electricity|internet|bill)\b|किराया|वीज|ભાડું|বিদ্যুৎ/i],['Business',/\bcustomer\b|ग्राहक|ગ્રાહક|গ্রাহক/i],['Gifts',/\bgift\b|उपहार|भेट|ભેટ|উপহার/i],
 ] as const)if(pattern.test(description))return category
 return 'Other'
}
