import {t} from './i18n'
import { useEffect, useRef, useState } from 'react'
import { amountInputSchema, categories, paymentMethods, transactionSchema, type ConversationConfirmation, type Transaction, type TransactionProposal } from '@fintrk/transactions'
import { amountForInput, formatTransactionDate, formatINR } from './transactionModel'
import { saveTransactions } from './transactionStorage'

function indiaInput(dateTime: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(dateTime))
  const part = (type: string) => parts.find(item => item.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`
}

function inputToInstant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) return ''
  const date = new Date(`${value}+05:30`)
  if (!Number.isFinite(date.getTime()) || indiaInput(date.toISOString()) !== (value.length === 16 ? `${value}:00` : value)) return ''
  return date.toISOString()
}

export default function TransactionReview({ proposals, onSaved, conversation, onBusy, onDraftChange }: { onDraftChange?:(proposals:TransactionProposal[])=>void; conversation?:ConversationConfirmation; onBusy?:(value:boolean)=>void; proposals: TransactionProposal[]; onSaved: (count: number) => void }) {
  const [drafts, setDrafts] = useState(() => proposals.map(proposal => ({ ...proposal, id: crypto.randomUUID(), amount: amountForInput(proposal.amountPaise), dateInput: indiaInput(proposal.dateTime) })))
  const [errors, setErrors] = useState<Record<string, Record<string, string>>>({})
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const confirmation = useRef(false)
  const edited=useRef(false)
  useEffect(()=>{
    if(!edited.current || !onDraftChange)return
    const parsed=drafts.map(draft=>{
      const amount=amountInputSchema.safeParse(draft.amount)
      const dateTime=draft.dateInput===indiaInput(draft.dateTime)?draft.dateTime:inputToInstant(draft.dateInput)
      return transactionSchema.omit({id:true}).safeParse({...draft,amountPaise:amount.success?amount.data:0,dateTime})
    })
    if(parsed.every(result=>result.success))onDraftChange(parsed.map(result=>result.data!))
  },[drafts,onDraftChange])

  const totals = { income: 0n, expense: 0n }
  let validTotals = true
  drafts.forEach(draft => {
    const amount = amountInputSchema.safeParse(draft.amount)
    if (!amount.success) validTotals = false
    else totals[draft.type] += BigInt(amount.data)
  })
  if (totals.income > BigInt(Number.MAX_SAFE_INTEGER) || totals.expense > BigInt(Number.MAX_SAFE_INTEGER)) validTotals = false

  function update(id: string, field: string, value: string) {
    if (confirmation.current) return
    edited.current=true
    setDrafts(previous => previous.map(draft => draft.id === id ? { ...draft, [field]: value,...(field==='dateInput'?{timePrecision:null}:{}) } : draft))
    setSaveError('')
  }

  async function confirm() {
    if (confirmation.current || drafts.length === 0) return
    const nextErrors: Record<string, Record<string, string>> = {}
    const records: Transaction[] = []
    drafts.forEach(draft => {
      const amount = amountInputSchema.safeParse(draft.amount)
      const dateTime = draft.dateInput === indiaInput(draft.dateTime) ? draft.dateTime : inputToInstant(draft.dateInput)
      const result = transactionSchema.safeParse({ ...draft, amountPaise: amount.success ? amount.data : 0, dateTime })
      const fields: Record<string, string> = {}
      if (!amount.success) fields.amount = amount.error.issues[0].message
      if (!result.success) result.error.issues.forEach(issue => { fields[String(issue.path[0])] = issue.message })
      if (!dateTime) fields.dateTime = 'Choose a valid date and time in Asia/Kolkata.'
      if (Object.keys(fields).length > 0) nextErrors[draft.id] = fields
      else if (result.success) records.push(result.data)
    })
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0 || !validTotals) {
      setSaveError('Check each amount, description and date before confirming. Proposed totals must stay within the supported range.')
      return
    }
    confirmation.current = true
    setSaving(true)
    onBusy?.(true)
    try {
      await saveTransactions(records,false,conversation)
      setSaved(true)
      setSaveError('')
      onSaved(records.length)
    } catch {
      confirmation.current = false
      setSaveError('Unable to confirm the batch save. Your draft is preserved; retry with the same proposals to avoid duplicates.')
    } finally { setSaving(false);onBusy?.(false) }
  }

  const inputClass = 'mt-1 min-h-11 w-full min-w-0 rounded-control border border-line bg-surface px-3 py-2 text-sm'
  return (
    <div className="mt-4 space-y-4">
      <dl className="grid grid-cols-2 gap-3 rounded-control border border-line bg-surface p-3 text-xs">
        <div><dt>{t("Proposed income")}</dt><dd className="mt-1 break-all text-base font-semibold text-success">{validTotals ? formatINR(Number(totals.income)) : '—'}</dd></div>
        <div><dt>{t("Proposed expenses")}</dt><dd className="mt-1 break-all text-base font-semibold text-error">{validTotals ? formatINR(Number(totals.expense)) : '—'}</dd></div>
      </dl>
      {drafts.map((draft, index) => {
        const error = errors[draft.id] ?? {}
        const hint = (name: string) => error[name] ? <p id={`${draft.id}-${name}-error`} className="mt-1 text-xs text-error">{error[name]}</p> : null
        const accessibility = (name: string) => ({ 'aria-invalid': Boolean(error[name]), 'aria-describedby': error[name] ? `${draft.id}-${name}-error` : undefined })
        return <fieldset key={draft.id} disabled={saved || saving} className="min-w-0 space-y-3 rounded-card border border-line p-3">
          <legend className="px-1 text-sm font-semibold">{t("Transaction ")}{index + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium">{t("Type")}<select value={draft.type} onChange={event => update(draft.id, 'type', event.target.value)} className={inputClass}><option value="expense">{t("Expense")}</option><option value="income">{t("Income")}</option></select></label>
            <div><label className="text-xs font-medium">{t("Amount (₹)")}<input inputMode="decimal" value={draft.amount} onChange={event => { if (/^\d*(\.\d{0,2})?$/.test(event.target.value)) update(draft.id, 'amount', event.target.value) }} className={inputClass} {...accessibility('amount')} /></label>{hint('amount')}</div>
          </div>
          <div><label className="block text-xs font-medium">{t("Description")}<input maxLength={200} value={draft.description} onChange={event => update(draft.id, 'description', event.target.value)} onKeyDown={event => { if (event.key === ' ') event.stopPropagation() }} className={inputClass} {...accessibility('description')} /></label>{hint('description')}</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium">{t("Category")}<select value={draft.category} onChange={event => update(draft.id, 'category', event.target.value)} className={inputClass}>{categories.map(category => <option key={category} value={category}>{t(category)}</option>)}</select></label>
            <label className="text-xs font-medium">{t("Payment method")}<select value={draft.paymentMethod} onChange={event => update(draft.id, 'paymentMethod', event.target.value)} className={inputClass}>{paymentMethods.map(method => <option key={method} value={method}>{t(method)}</option>)}</select></label>
          </div>
          <div><label className="block text-xs font-medium">{t("Date and time (Asia/Kolkata)")}<input type="datetime-local" step="1" value={draft.dateInput} onChange={event => update(draft.id, 'dateInput', event.target.value)} className={inputClass} {...accessibility('dateTime')} /></label>{hint('dateTime')}{draft.timePrecision&&<p className="mt-1 text-xs text-muted">{formatTransactionDate(draft)}{t(". The clock value above is a sorting anchor. Editing it specifies an exact time.")}</p>}</div>
          <div className="flex items-center justify-between gap-3"><p className="text-xs text-muted">{t("Source: ")}{draft.source === 'voice' ? t("Voice") : t("Manual text")}</p><button type="button" onClick={() => { if (!confirmation.current) {edited.current=true;setDrafts(previous => previous.filter(item => item.id !== draft.id))} }} className="min-h-11 rounded-control px-2 text-xs font-medium text-error">{t("Remove proposal ")}{index + 1}</button></div>
        </fieldset>
      })}
      {drafts.length === 0 && <p className="text-sm text-muted">{t("All proposals removed. Record again or cancel to start over.")}</p>}
      {saveError && <p role="alert" className="text-sm leading-6 text-error">{saveError}</p>}
      {saved ? <p role="status" className="rounded-control bg-secondary p-3 text-sm font-semibold text-success">{t("Saved ")}{drafts.length} {drafts.length === 1 ? t("transaction") : t("transactions")}{t(" successfully. Your dashboard and history are updated.")}</p> : <p className="text-xs text-muted">{t("Check every field. Only the remaining proposals will be saved after you confirm.")}</p>}
      <button type="button" disabled={saved || saving || drafts.length === 0} onClick={confirm} className="min-h-12 w-full rounded-control bg-primary px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{saved ? t("Transactions saved") : saving ? t("Saving…") : t("Confirm and save all")}</button>
    </div>
  )
}
