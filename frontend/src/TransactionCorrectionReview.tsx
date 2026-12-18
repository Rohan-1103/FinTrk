import {t} from './i18n'
import { useRef, useState } from 'react'
import type { ConversationConfirmation, CorrectionProposal, Transaction } from '@fintrk/transactions'
import { saveTransaction, deleteTransaction } from './transactionStorage'
import { GuestRequestError } from './guestApi'
import { formatTransactionDate, formatINR } from './transactionModel'

const fields = ['description','type','amountPaise','category','paymentMethod','dateTime','source','timePrecision','merchant','notes','tags','refundOf','splitGroupId'] as const
const labels = {description:'Description',type:'Type',amountPaise:'Amount',category:'Category',paymentMethod:'Payment method',dateTime:'Date and time (India)',source:'Source',timePrecision:'Time precision',merchant:'Merchant',notes:'Notes',tags:'Tags',refundOf:'Refund of expense',splitGroupId:'Split purchase'}
function display(record: Transaction, field: typeof fields[number]) {
  if (field === 'amountPaise') return formatINR(record.amountPaise)
  if (field === 'dateTime') return formatTransactionDate(record)
  if(field==='tags')return record.tags?.join(', ') || '—'
  return field==='timePrecision'?(record.timePrecision??'exact'):record[field]
}
export default function TransactionCorrectionReview({ proposal, onDone, onCancel, onBusy, conversation, onSelect }: { conversation?:ConversationConfirmation; onSelect?:(id:string)=>void; proposal:CorrectionProposal; onDone:() => void; onCancel:() => void; onBusy:(value:boolean) => void }) {
  const [selected,setSelected] = useState(proposal.candidates.length === 1 ? 0 : -1)
  const [state,setState] = useState<'idle'|'saving'|'done'|'stale'|'cancelled'>('idle')
  const [error,setError] = useState('')
  const lock = useRef(false)
  const attempted = useRef(false)
  const requestId = useRef<string | null>(null)
  const deleting = proposal.intent === 'DELETE_TRANSACTION'
  const candidate = proposal.candidates[selected]
  const unchanged = candidate?.after && fields.every(field => candidate.before[field] === candidate.after![field])
  async function confirm() {
    if (lock.current || !candidate || unchanged || state === 'stale' || state === 'cancelled') return
    lock.current=true; attempted.current=true
    requestId.current ??= crypto.randomUUID()
    setState('saving'); setError(''); onBusy(true)
    try {
      const condition = {expected:candidate.before,requestId:requestId.current,...(conversation?{conversation}:{})}
      if (deleting) await deleteTransaction(candidate.before.id,condition)
      else if (candidate.after) await saveTransaction(candidate.after,condition)
      setState('done'); onDone()
    } catch (failure) {
      const stale = failure instanceof GuestRequestError && [404,409].includes(failure.status)
      setState(stale ? 'stale' : 'idle')
      setError(stale ? 'This transaction was changed or deleted, or this confirmation conflicts with an earlier request. Ask again and review the latest record before confirming.' : 'The change could not be confirmed. Retry this same confirmation to safely check or finish the request.')
      lock.current=false
    } finally { onBusy(false) }
  }
  if (state === 'cancelled') return <p role="status" className="mt-3 text-sm">{t("Correction cancelled. Nothing was changed.")}</p>
  if (!proposal.candidates.length) return <p role="status" className="mt-3 text-sm">{t("No transactions match these details. Add the description, old amount, payment method or exact date to your command and try again. Include the saved merchant name or description.")}</p>
  return <div className="mt-4 space-y-4">
    {proposal.candidates.length > 1 && <fieldset disabled={state === 'saving' || state === 'done' || state === 'stale' || attempted.current} className="space-y-3"><legend className="mb-2 text-sm font-semibold">{t("Several transactions match. Select the one you mean.")}</legend>{proposal.candidates.map(({before},index) => <label key={before.id} className="flex min-h-11 items-start gap-3 rounded-control border border-line p-3 text-sm"><input type="radio" name="correction-transaction" checked={selected === index} onChange={() => {setSelected(index);setError('');onSelect?.(before.id)}} className="mt-1" /><span className="min-w-0 break-words">{before.description} · {formatINR(before.amountPaise)}<br /><span className="text-xs text-muted">{display(before,'dateTime')} · {before.category} · {before.paymentMethod}</span></span></label>)}</fieldset>}
    {candidate && <>
      <p className="text-sm font-semibold">{deleting ? t("Review this transaction before deleting it.") : t("Review the existing and proposed values.")}</p>
      <table className="w-full table-fixed text-left text-xs"><caption className="sr-only">{deleting ? t("Deletion confirmation") : t("Transaction changes")}</caption><thead><tr><th scope="col" className="w-[30%] py-2">{t("Field")}</th><th scope="col" className="w-[35%] px-2">{t("Previous")}</th><th scope="col" className="w-[35%] px-2">{t("Proposed")}</th></tr></thead><tbody>{fields.filter(field=>!['timePrecision','merchant','notes','tags','refundOf','splitGroupId'].includes(field)||candidate.before[field]!=null||candidate.after?.[field]!=null).map(field => {
        const changed = deleting || candidate.before[field] !== candidate.after?.[field]
        return <tr key={field} className={changed ? 'bg-secondary text-primary' : 'border-t border-line'}><th scope="row" className="break-words py-3 pr-2 font-medium">{labels[field]}{' '}{changed && <span className="mt-1 block text-[10px]">{deleting ? t("Removed") : t("Changed")}</span>}</th><td className="break-words px-2 py-3">{display(candidate.before,field)}</td><td className="break-words px-2 py-3 font-semibold">{candidate.after ? display(candidate.after,field) : t("Deleted")}</td></tr>
      })}</tbody></table>
      {unchanged && <p role="status" className="text-sm">{t("The requested values are already recorded. No update is needed.")}</p>}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {state === 'done' ? <p role="status" className="text-sm font-semibold text-success">{t("Transaction ")}{deleting ? t("deleted") : t("updated")}{t(". Your dashboard, spending limits and insights are refreshed.")}</p> : <p className="text-xs text-muted">{state === 'saving' ? t("Confirming the change. Please wait for the result.") : deleting ? t("After confirmation, this record can be recovered from Recently deleted for 30 days. Resolve linked refunds on Transactions before deleting an original expense.") : t("Nothing changes until you explicitly confirm.")}</p>}
      <button type="button" disabled={state === 'saving' || state === 'done' || state === 'stale' || Boolean(unchanged)} onClick={() => void confirm()} className={`min-h-12 w-full rounded-control px-4 text-sm font-semibold text-white disabled:opacity-50 ${deleting ? 'bg-error' : 'bg-primary'}`}>{state === 'saving' ? t("Confirming…") : state === 'done' ? t("Change confirmed") : deleting ? t("Confirm deletion") : t("Confirm changes")}</button>
    </>}
    {state !== 'done' && <button type="button" disabled={state === 'saving'} onClick={() => { if(lock.current) return; setState('cancelled'); onCancel() }} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium disabled:opacity-50">{t("Cancel correction")}</button>}
  </div>
}
