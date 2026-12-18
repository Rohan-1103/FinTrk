import {t} from './i18n'
import {useRef,useState} from 'react'
import type {Goal,Transaction} from '@fintrk/transactions'
import {calculateBudgetHistory,calculateCurrentBudget,defaultBudgetConfig} from '@fintrk/transactions/budgetCalculations'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {formatINR} from './transactionModel'
import {saveGoal,renewBudget} from './goalStorage'
import Modal from './Modal'

export default function BudgetDetails({goal,transactions,now}:{goal:Goal;transactions:readonly Transaction[];now:Date}){
 const [action,setAction]=useState<'archive'|'renew'|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const requestId=useRef(''),pending=useRef(false)
 let history:ReturnType<typeof calculateBudgetHistory>,current:ReturnType<typeof calculateCurrentBudget>
 try{history=calculateBudgetHistory(goal,transactions,now);current=calculateCurrentBudget(goal,transactions,now)}catch{return <p role="alert" className="mt-3 text-sm text-error">{t("Budget arithmetic is outside the supported range.")}</p>}
 const past=history.filter(period=>period.endDate<reportingDate(now))
 function open(next:'archive'|'renew'){requestId.current=crypto.randomUUID();setError('');setAction(next)}
 async function confirm(){
  if(pending.current)return;pending.current=true;setBusy(true);setError('')
  try{if(action==='renew')await renewBudget(goal.id,requestId.current);else await saveGoal({...goal,budget:{...(goal.budget??defaultBudgetConfig),archivedOn:reportingDate(now)}});setAction(null)}
  catch(failure){setError(failure instanceof Error?failure.message:'Unable to change budget.')}
  finally{pending.current=false;setBusy(false)}
 }
 const button='min-h-11 rounded-control border border-line px-3 text-xs font-semibold text-primary disabled:opacity-50'
 return <div className="mt-4 space-y-3 border-t border-line pt-4">
  <p className="text-xs text-muted">{t("Budget period: ")}{current.startDate}{t(" to ")}{current.endDate}{t(" · Asia/Kolkata")}</p>
  <dl className="grid grid-cols-2 gap-3 text-xs"><div><dt>{t("Available budget")}</dt><dd className="mt-1 font-semibold">{formatINR(current.availablePaise)}</dd></div><div><dt>{t("Rolled over into this period")}</dt><dd className="mt-1 font-semibold">{formatINR(current.rolloverInPaise)}</dd></div></dl>
  <progress aria-label={`${goal.name} budget utilization`} value={Math.max(0,Math.min(100,current.percentage))} max={100} className="w-full accent-primary"/>
  <p className="text-xs text-muted">{goal.budget?.repeat?t("Repeats automatically"):t("One period at a time")} · {goal.budget?.rollover?t("Positive unused balance rolls forward"):t("Rollover disabled")}{goal.budget?.activeUntil?` · Repeats through ${goal.budget.activeUntil}`:''}{goal.budget?.archivedOn?` · Archived ${goal.budget.archivedOn}`:''}</p>
  <details><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">{t("Budget history (")}{past.length})</summary>{past.length===0?<p className="text-xs text-muted">{t("No previous periods yet.")}</p>:<div className="max-h-80 overflow-auto"><table className="w-full text-left text-xs"><caption className="sr-only">{t("Previous periods for ")}{goal.name}</caption><thead><tr><th className="p-2">{t("Period")}</th><th className="p-2">{t("Available")}</th><th className="p-2">{t("Net spent")}</th><th className="p-2">{t("Remaining")}</th><th className="p-2">{t("Carry forward")}</th><th className="p-2">{t("State")}</th></tr></thead><tbody>{past.map(period=><tr key={period.id} className="border-t border-line"><td className="p-2">{period.startDate}{t(" to ")}{period.endDate}<br/>{period.name} · {period.category??'All categories'}</td><td className="p-2">{formatINR(period.availablePaise)}</td><td className="p-2">{formatINR(period.currentPaise)}</td><td className="p-2">{formatINR(period.remainingPaise)}</td><td className="p-2">{formatINR(period.rolloverOutPaise)}</td><td className="p-2">{period.status.replaceAll('-',' ')}</td></tr>)}</tbody></table></div>}</details>
  <div className="flex flex-wrap gap-3">{!goal.budget?.archivedOn&&<button type="button" onClick={()=>open('archive')} className={button}>{t("Archive budget")}</button>}<button type="button" onClick={()=>open('renew')} disabled={history.at(-1)!.startDate>reportingDate(now)} className={button}>{t("Renew budget")}</button></div>
  {action&&<Modal title={action==='archive'?'Archive budget?':'Renew budget?'} onClose={()=>{if(!pending.current)setAction(null)}}><p className="text-sm leading-6 text-muted">{action==='archive'?t("Archive this budget and stop creating further periods? Existing period dates, history and calculations are retained."):t("Create the next distinct budget period? An ended budget renews in the current calendar period (custom periods restart today). Archive/end scheduling is cleared; existing history is retained. Positive rollover applies only to adjacent periods.")}</p>{error&&<p role="alert" className="mt-3 text-sm text-error">{error}</p>}<div className="mt-5 flex justify-end gap-3"><button disabled={busy} onClick={()=>setAction(null)} className={button}>{t("Cancel")}</button><button disabled={busy} onClick={()=>void confirm()} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50">{busy?t("Saving…"):action==='archive'?t("Confirm archive"):t("Confirm renewal")}</button></div></Modal>}
 </div>
}
