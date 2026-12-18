import {t} from './i18n'
import { useRef, useState, type FormEvent } from 'react'
import Modal from './Modal'
import {incomeCategories,expenseCategories} from '@fintrk/transactions'
import {usePersonalization} from './preferences'
import { amountForInput, categories, localDateTime, paymentMethods, transactionInputSchema, type Transaction } from './transactionModel'

export default function TransactionDialog({ transaction, onSave, onClose, refundOriginal, availableRefundPaise, splitPayments,title,saveLabel }: {
  transaction?: Transaction
  title?:string
  saveLabel?:string
  refundOriginal?: Transaction
  availableRefundPaise?: number
  splitPayments?: Transaction[]
  onSave: (transaction: Transaction) => Promise<void>
  onClose: () => void
}) {
  const personalization=usePersonalization()
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState('')
  const id = useRef(transaction?.id ?? crypto.randomUUID())
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [amount, setAmount] = useState(transaction ? amountForInput(transaction.amountPaise) : availableRefundPaise ? amountForInput(availableRefundPaise) : '')
  const isRefund=Boolean(transaction?.refundOf || refundOriginal)
  const [type,setType]=useState<Transaction['type']>(transaction?.type??'expense')
  const [category,setCategory]=useState<Transaction['category']|''>(transaction?.category??refundOriginal?.category??'')
  const choices:readonly Transaction['category'][]=type==='income'?incomeCategories:expenseCategories
  const previous=transaction??refundOriginal
  const legacyCategory=previous?.type===type && category===previous.category && !choices.includes(previous.category)?previous.category:null
  function changeType(next:Transaction['type']){setType(next);const allowed:readonly Transaction['category'][]=next==='income'?incomeCategories:expenseCategories;if(category&&!allowed.includes(category))setCategory('')}

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const data = new FormData(event.currentTarget)
    const result = transactionInputSchema.safeParse({...Object.fromEntries(data),tags:String(data.get('tags') || '').split(',').map(tag=>tag.trim()).filter(Boolean)})
    if (!result.success) {
      const nextErrors: Record<string, string> = {}
      result.error.issues.forEach(issue => { nextErrors[String(issue.path[0])] ??= issue.message })
      setErrors(nextErrors)
      return
    }
    setErrors({})
    pending.current = true; setSaving(true); setSaveError('')
    try {
      await onSave({ ...transaction,...result.data,...(transaction && String(data.get('dateTime'))===localDateTime(new Date(transaction.dateTime))?{dateTime:transaction.dateTime}:{}),...(isRefund?{type:'expense',refundOf:transaction?.refundOf || refundOriginal!.id}:{}),...(transaction?.timePrecision && String(data.get('dateTime'))===localDateTime(new Date(transaction.dateTime))?{timePrecision:transaction.timePrecision}:transaction?.timePrecision?{timePrecision:null}:{}), id: id.current, source: transaction?.source ?? 'manual' })
    } catch(error) {
      setSaveError(`Unable to save this transaction. ${error instanceof Error?error.message:''} Your draft is preserved.`)
    } finally { pending.current = false; setSaving(false) }
  }

  const inputClass = 'mt-2 min-h-11 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink'
  const error = (name: string) => errors[name] ? <p id={`${name}-error`} className="mt-1 text-xs text-error">{errors[name]}</p> : null
  const accessibility = (name: string) => ({ 'aria-invalid': Boolean(errors[name]), 'aria-describedby': errors[name] ? `${name}-error` : undefined })

  return (
    <Modal title={title??(refundOriginal ? 'Add linked refund' : transaction ? 'Edit transaction' : 'Add transaction')} onClose={onClose}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        {isRefund && <p className="text-sm text-muted">{t("Refund of ")}{refundOriginal?.description || transaction?.refundOf}{t(". This reduces expenditure and is not income.")}{availableRefundPaise!==undefined?` Available to refund: ₹${amountForInput(availableRefundPaise)}.`:''}</p>}
        {splitPayments && splitPayments.length>1 && <section aria-label={t("Payment breakdown")} className="rounded-control border border-line p-3 text-sm"><p className="font-medium">{t("Payment breakdown")}</p><ul>{splitPayments.map(item=><li key={item.id}>{item.paymentMethod}: ₹{amountForInput(item.amountPaise)}{item.id===transaction?.id?t(" (editing this component)"):''}</li>)}</ul><p className="mt-2 text-muted">{t("Edit this component’s amount or method below. Each saved component contributes once to the purchase total.")}</p></section>}
        <fieldset hidden={isRefund}>
          <legend className="text-sm font-medium">{t("Transaction type")}</legend>
          <div className="mt-2 grid grid-cols-2 gap-3">
            {(['expense', 'income'] as const).map(option => <label key={option} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-line bg-surface px-3 text-sm has-checked:border-primary has-checked:bg-secondary"><input type="radio" name="type" value={option} checked={type===option} onChange={()=>changeType(option)} className="accent-primary" />{option === 'expense' ? t("Expense") : t("Income")}</label>)}
          </div>
        </fieldset>
        <div>
          <label htmlFor="amount" className="text-sm font-medium">{t("Amount (₹)")}</label>
          <input id="amount" name="amount" type="text" inputMode="decimal" autoComplete="off" placeholder={t("0.00")} value={amount} onChange={event => {
            // Allow incomplete decimal entry and clearing; Zod validates the final amount on save.
            if (/^\d*(\.\d{0,2})?$/.test(event.target.value)) setAmount(event.target.value)
          }} className={inputClass} {...accessibility('amount')} />
          {error('amount')}
        </div>
        <div>
          <label htmlFor="description" className="text-sm font-medium">{t("Description")}</label>
          <input id="description" name="description" maxLength={200} defaultValue={transaction?.description ?? (refundOriginal?`Refund: ${refundOriginal.description}`.slice(0,200):'')} onKeyDown={event => {
            // Keep surrounding keyboard shortcuts from consuming spaces during text entry.
            if (event.key === ' ') event.stopPropagation()
          }} className={inputClass} {...accessibility('description')} />
          {error('description')}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="category" className="text-sm font-medium">{t("Category")}</label>
            <select id="category" name="category" value={category} onChange={event=>setCategory(event.target.value as Transaction['category'])} className={inputClass} {...accessibility('category')}>
              <option value="" disabled>{t("Select category")}</option>
              {legacyCategory&&<option value={legacyCategory}>{legacyCategory}{t(" (existing record)")}</option>}
              {choices.map(category => <option key={category} value={category}>{t(category)}</option>)}
            </select>
            {error('category')}
          </div>
          <div>
            <label htmlFor="paymentMethod" className="text-sm font-medium">{t("Payment method")}</label>
            <select id="paymentMethod" name="paymentMethod" defaultValue={transaction?.paymentMethod ?? personalization.preferredPaymentMethod} className={inputClass} {...accessibility('paymentMethod')}>
              {paymentMethods.map(method => <option key={method} value={method}>{t(method)}</option>)}
            </select>
            {error('paymentMethod')}
          </div>
        </div>
        <div><label htmlFor="merchant" className="text-sm font-medium">{t("Merchant (optional)")}</label><input id="merchant" name="merchant" maxLength={120} defaultValue={transaction?.merchant || ''} className={inputClass} />{error('merchant')}</div>
        <div><label htmlFor="notes" className="text-sm font-medium">{t("Notes (optional)")}</label><textarea id="notes" name="notes" maxLength={2000} defaultValue={transaction?.notes || ''} className={inputClass} />{error('notes')}</div>
        <div><label htmlFor="tags" className="text-sm font-medium">{t("Tags (comma-separated, optional)")}</label><input id="tags" name="tags" defaultValue={transaction?.tags?.join(', ') || ''} className={inputClass} />{error('tags')}</div>
        <div>
          <label htmlFor="dateTime" className="text-sm font-medium">{t("Date and time")}</label>
          <input id="dateTime" name="dateTime" type="datetime-local" defaultValue={localDateTime(transaction ? new Date(transaction.dateTime) : new Date())} className={`${inputClass} min-w-0`} {...accessibility('dateTime')} />
          {error('dateTime')}
        </div>
        {Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-error">{t("Please check the highlighted fields.")}</p>}
        {saveError && <p role="alert" className="text-sm text-error">{saveError}</p>}
        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button type="button" onClick={onClose} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium">{t("Cancel")}</button>
          <button type="submit" disabled={saving} className="min-h-11 rounded-control bg-primary px-5 text-sm font-semibold text-white">{saving ? t("Saving…") : saveLabel??'Save transaction'}</button>
        </div>
      </form>
    </Modal>
  )
}
