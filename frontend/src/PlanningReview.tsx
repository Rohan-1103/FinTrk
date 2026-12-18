import {t} from './i18n'
import {useRef,useState} from 'react'
import {type InterpretationResponse,type PlanningResponse,type ConversationStamp,type PlanMutation,interpretationResponseSchema,goalStateSchema,amountInputSchema} from '@fintrk/transactions'
import {formatINR,amountForInput} from './transactionModel'
import {refreshGoals} from './goalStorage'
import GoalDialog from './GoalDialog'
import {allocationNotices} from '@fintrk/transactions/planning'

const words={
 English:['Review financial plan','Select the intended plan','Previous','Proposed','Edit proposal','Confirm plan','Cancel','Theoretical savings allocations only; these are not verified bank balances. No money is transferred.','Allocated / spent','Remaining target / budget','Days remaining','Required per remaining day','Linear target by today','No AI prediction: the linear target grows evenly from the start date to the deadline, including today.','On track','Behind','Ahead','Not started','Expired','Archived'],
 Hindi:['वित्तीय योजना की समीक्षा','सही योजना चुनें','पहले','प्रस्तावित','प्रस्ताव बदलें','योजना की पुष्टि','रद्द करें','केवल काल्पनिक बचत आवंटन; यह सत्यापित बैंक शेष नहीं है। पैसे ट्रांसफर नहीं होते।','आवंटित / खर्च','बाकी लक्ष्य / बजट','बाकी दिन','हर बाकी दिन ज़रूरी','आज तक रैखिक लक्ष्य','रैखिक लक्ष्य आरंभ से अंतिम तारीख तक समान रूप से बढ़ता है; यह AI भविष्यवाणी नहीं है।','सही राह पर','पीछे','आगे','शुरू नहीं','समाप्त','संग्रहीत'],
 Hinglish:['Financial plan review','Sahi plan chunein','Pehle','Proposed','Proposal badlein','Plan confirm karein','Cancel','Sirf theoretical savings allocation; verified bank balance nahi. Paise transfer nahi hote.','Allocated / spent','Baaki target / budget','Baaki din','Har baaki din zaroori','Aaj tak linear target','Linear target start se deadline tak barabar badhta hai; AI prediction nahi.','On track','Peechhe','Aage','Shuru nahi','Expired','Archived'],
 Marathi:['आर्थिक योजनेचा आढावा','योग्य योजना निवडा','पूर्वी','प्रस्तावित','प्रस्ताव बदला','योजनेची पुष्टी','रद्द करा','हे फक्त काल्पनिक बचत वाटप आहे; सत्यापित बँक शिल्लक नाही. पैसे हस्तांतरित होत नाहीत.','वाटप / खर्च','उर्वरित लक्ष्य / बजेट','उर्वरित दिवस','प्रति उर्वरित दिवस आवश्यक','आजपर्यंतचे रेषीय लक्ष्य','रेषीय लक्ष्य सुरुवातीपासून अंतिम तारखेपर्यंत समान वाढते; AI अंदाज नाही.','योग्य मार्गावर','मागे','पुढे','सुरू नाही','कालबाह्य','संग्रहित'],
 Gujarati:['નાણાકીય યોજનાની સમીક્ષા','યોગ્ય યોજના પસંદ કરો','પહેલાં','પ્રસ્તાવિત','પ્રસ્તાવ બદલો','યોજનાની પુષ્ટિ','રદ કરો','માત્ર સૈદ્ધાંતિક બચત ફાળવણી; આ ચકાસાયેલ બેંક બેલેન્સ નથી. પૈસા ટ્રાન્સફર થતા નથી.','ફાળવણી / ખર્ચ','બાકી લક્ષ્ય / બજેટ','બાકી દિવસ','દર બાકી દિવસે જરૂરી','આજ સુધીનું રેખીય લક્ષ્ય','રેખીય લક્ષ્ય શરૂઆતથી અંતિમ તારીખ સુધી સમાન વધે છે; AI આગાહી નથી.','યોગ્ય માર્ગે','પાછળ','આગળ','શરૂ નથી','સમાપ્ત','આર્કાઇવ'],
 Bengali:['আর্থিক পরিকল্পনা পর্যালোচনা','সঠিক পরিকল্পনা বাছুন','আগে','প্রস্তাবিত','প্রস্তাব বদলান','পরিকল্পনা নিশ্চিত করুন','বাতিল','শুধু তাত্ত্বিক সঞ্চয় বরাদ্দ; এটি যাচাইকৃত ব্যাংক ব্যালেন্স নয়। টাকা স্থানান্তর হয় না।','বরাদ্দ / খরচ','বাকি লক্ষ্য / বাজেট','বাকি দিন','প্রতি বাকি দিনে প্রয়োজন','আজ পর্যন্ত রৈখিক লক্ষ্য','রৈখিক লক্ষ্য শুরু থেকে শেষ তারিখ পর্যন্ত সমান হারে বাড়ে; এটি AI পূর্বাভাস নয়।','সঠিক পথে','পিছিয়ে','এগিয়ে','শুরু হয়নি','মেয়াদ শেষ','আর্কাইভ'],
}
export default function PlanningReview({plan,conversation,onResult,onDone,onCancel,onBusy}:{plan:PlanningResponse;conversation:ConversationStamp;onResult:(result:InterpretationResponse)=>void;onDone:()=>void;onCancel:()=>void;onBusy:(busy:boolean)=>void}){
 const [after,setAfter]=useState(plan.candidates[0]?.after??null),[amount,setAmount]=useState(plan.contribution?amountForInput(plan.contribution.amountPaise):''),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const pending=useRef(false),requestId=useRef(crypto.randomUUID()),retry=useRef<PlanMutation|null>(null)
 const w=words[plan.request.language],candidate=plan.candidates[0],answer=plan.answer
 const button='min-h-11 rounded-control border border-line px-3 text-sm font-semibold disabled:opacity-50'
 async function run(action:'select'|'confirm',goalId?:string){
  if(pending.current)return
  pending.current=true;setBusy(true);onBusy(true);setError('')
  try{
   let body:object
   if(action==='select')body={conversation:{id:conversation.id,revision:conversation.revision},goalId}
   else{
    const contribution=plan.contribution?{...plan.contribution,amountPaise:amountInputSchema.parse(amount)}:null
    const operation=contribution?(contribution.direction?'withdraw':'allocate'):plan.request.intent.startsWith('ARCHIVE')?'archive':candidate.before?'update':'create'
    const mutation:PlanMutation=retry.current??{operation,before:candidate.before,after,contribution,expectedContributions:plan.expectedContributions}
    retry.current=mutation
    body={conversation:{id:conversation.id,revision:conversation.revision},requestId:requestId.current,confirmation:'CONFIRM_PLAN',mutation}
   }
   const response=await fetch(`/api/assistant/planning/${action}`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body)})
   const data=await response.json()
   if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Unable to change plan.')
   if(action==='select')onResult(interpretationResponseSchema.parse(data))
   else{goalStateSchema.parse(data);await refreshGoals();onDone()}
  }catch(failure){setError(failure instanceof Error?failure.message:'Planning failed. Please retry.')}
  finally{pending.current=false;setBusy(false);onBusy(false)}
 }
 return <div aria-label={w[0]} className="mt-3 space-y-3 text-sm">
  <p className="rounded-control bg-secondary p-3 text-xs leading-5">{allocationNotices[plan.request.language]}</p>
  {error&&<p role="alert" className="text-error">{error}</p>}
  {plan.candidates.length>1?<><p>{w[1]}</p>{plan.candidates.map(item=><button key={item.before!.id} disabled={busy} className={`${button} block w-full text-left`} onClick={()=>void run('select',item.before!.id)}>{item.before!.name} · {item.before!.category??'All categories'} · {item.before!.startDate} – {item.before!.endDate} · {formatINR(item.before!.targetPaise)}</button>)}</>:answer?<>
   <h4 className="font-semibold">{answer.name}</h4>
   <p>{w[8]}: {formatINR(answer.currentPaise)} / {formatINR(answer.targetPaise)}</p>
   <progress aria-label={answer.name} max={100} value={Math.max(0,Math.min(100,answer.percentage))} className="w-full accent-primary"/>
   <p>{w[9]}: {formatINR(answer.remainingPaise)}</p><p>{w[10]}: {answer.daysRemaining}</p>
   {answer.type==='savings'&&<><p>{w[11]}: {answer.requiredDailyPaise===null?'—':formatINR(answer.requiredDailyPaise)}</p><p>{w[12]}: {formatINR(answer.trajectoryPaise!)}</p><p className="font-semibold">{w[{on_track:14,behind:15,ahead:16,not_started:17,expired:18,archived:19}[answer.trajectoryState!]]}</p><p className="text-xs text-muted">{w[13]}</p></>}
  </>:<>
   <div className="grid grid-cols-2 gap-3">{[candidate?.before,after].map((goal,index)=><section key={index} aria-label={index?w[3]:w[2]} className="min-w-0 rounded-control border border-line p-3"><h4 className="font-semibold">{index?w[3]:w[2]}</h4>{goal?<><p className="break-words">{goal.name}</p><p className={candidate.before?.targetPaise!==after?.targetPaise&&index?'font-bold text-primary':''}>{formatINR(goal.targetPaise)}</p><p>{goal.category??'All categories'} · {goal.period}</p><p className="break-words text-xs">{goal.startDate} – {goal.endDate}</p>{goal.budget&&<p className="text-xs">{goal.budget.repeat?t("Repeats automatically"):t("One period")} · {goal.budget.rollover?t("Positive rollover"):t("No rollover")}{goal.budget.activeUntil?` · Until ${goal.budget.activeUntil}`:''}</p>}{(goal.archivedOn||goal.budget?.archivedOn)&&<p>{w[19]}</p>}</>:<p>—</p>}</section>)}</div>
   {plan.contribution&&<><p>{candidate.before?.name} · {plan.contribution.direction?t("Withdraw allocation"):t("Add allocation")} · {plan.contribution.date}</p><label className="block">{t("Allocation amount (₹)")}<input disabled={busy||Boolean(retry.current)} value={amount} onChange={event=>setAmount(event.target.value)} inputMode="decimal" className="mt-1 min-h-11 w-full rounded-control border border-line bg-background px-3"/></label></>}
   {after&&!plan.request.intent.startsWith('ARCHIVE')&&<button className={button} disabled={busy||Boolean(retry.current)} onClick={()=>setEditing(true)}>{w[4]}</button>}
   <div className="flex gap-3"><button disabled={busy} onClick={onCancel} className={button}>{w[6]}</button><button disabled={busy} onClick={()=>void run('confirm')} className={`${button} bg-primary text-white`}>{busy?'…':w[5]}</button></div>
  </>}
  {editing&&after&&<GoalDialog goal={after} isNew={!candidate.before} onClose={()=>setEditing(false)} onReview={goal=>{setAfter(goal);requestId.current=crypto.randomUUID();retry.current=null}}/>}
 </div>
}
