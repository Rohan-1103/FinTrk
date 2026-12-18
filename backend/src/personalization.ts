import {defaultPersonalization,normalizeAliasPhrase,type Personalization,type InterpretationResponse} from '@fintrk/transactions'
import {ambiguousPayment,paymentExpression} from './loggingLanguage.ts'
const normalize=normalizeAliasPhrase
const notices={
 English:'Review the response. Nothing is saved or changed without your confirmation.',
 Hindi:'उत्तर की जाँच करें। आपकी पुष्टि के बिना कुछ भी सहेजा या बदला नहीं जाता।',
 Hinglish:'Jawab check karein. Aapki confirmation ke bina kuch save ya change nahi hota.',
 Marathi:'उत्तर तपासा. तुमच्या पुष्टीशिवाय काहीही जतन किंवा बदलले जात नाही.',
 Gujarati:'જવાબ તપાસો. તમારી પુષ્ટિ વિના કંઈપણ સાચવવામાં કે બદલવામાં આવતું નથી.',
 Bengali:'উত্তর যাচাই করুন। আপনার নিশ্চিতকরণ ছাড়া কিছু সংরক্ষণ বা পরিবর্তন করা হয় না।',
}
export function personalizeResponse(result:InterpretationResponse,preferences:Personalization=defaultPersonalization,text=''):InterpretationResponse{
 const value=structuredClone(result),language=preferences.assistantLanguage
 if(language!=='Automatic'){
  if(value.status==='financial')value.answer.query.language=language
  if(value.status==='planning')value.plan.request.language=language
  if(value.status==='recurring')value.recurring.intent.language=language
  if(value.status==='correction')value.proposal.language=language
  // Keep specific safety/validation details; untranslated messages fall back to English.
  if(value.status==='proposals')value.notice=notices[language]+(value.notice?' '+value.notice:'')
 }
 if(value.status==='proposals'){
  value.proposals=value.proposals.map(proposal=>{
   const alias=proposal.type==='expense'?preferences.aliases.find(item=>normalize(item.phrase)===normalize(proposal.description)):undefined
   const explicitPayment=paymentExpression(text)!==null||ambiguousPayment(text)||/\b(?:cash|upi|wallet|card|bank transfer)\b|यूपीआई|युपीआय|यूपीआय|કેશ|યુપીઆઈ|ইউপিআই|ক্যাশ|कैश|कॅश|कार्ड|कार्डाने|কার্ড|કાર્ડ/iu.test(text)
   const method=alias?.paymentMethod&&alias.paymentMethod!=='Unspecified'?alias.paymentMethod:preferences.preferredPaymentMethod
   return {...proposal,...(alias?{description:alias.description,...(alias.merchant?{merchant:alias.merchant}:{}),...(alias.category?{category:alias.category}:{})}:{}),
    // Preferences never contain an amount. A validated explicit method is retained.
    ...(proposal.paymentMethod==='Unspecified'&&!explicitPayment?{paymentMethod:method}:{})}
  })
 }
 return value
}
