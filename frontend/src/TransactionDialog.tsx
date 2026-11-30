import { useRef, useState, type FormEvent } from 'react'
import Modal from './Modal'
import { amountForInput, categories, localDateTime, paymentMethods, transactionInputSchema, type Transaction } from './transactionModel'

export default function TransactionDialog({ transaction, onSave, onClose }: {
  transaction?: Transaction
  onSave: (transaction: Transaction) => Promise<void>
  onClose: () => void
}) {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState('')
  const id = useRef(transaction?.id ?? crypto.randomUUID())
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [amount, setAmount] = useState(transaction ? amountForInput(transaction.amountPaise) : '')

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const data = new FormData(event.currentTarget)
    const result = transactionInputSchema.safeParse(Object.fromEntries(data))
    if (!result.success) {
      const nextErrors: Record<string, string> = {}
      result.error.issues.forEach(issue => { nextErrors[String(issue.path[0])] ??= issue.message })
      setErrors(nextErrors)
      return
    }
    setErrors({})
    pending.current = true; setSaving(true); setSaveError('')
    try {
      await onSave({ ...result.data, id: id.current, source: transaction?.source ?? 'manual' })
    } catch {
      setSaveError('Unable to save or confirm this transaction. Your draft is preserved. Retry with the same transaction ID to avoid duplicates.')
    } finally { pending.current = false; setSaving(false) }
  }

  const inputClass = 'mt-2 min-h-11 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink'
  const error = (name: string) => errors[name] ? <p id={`${name}-error`} className="mt-1 text-xs text-error">{errors[name]}</p> : null
  const accessibility = (name: string) => ({ 'aria-invalid': Boolean(errors[name]), 'aria-describedby': errors[name] ? `${name}-error` : undefined })

  return (
    <Modal title={transaction ? 'Edit transaction' : 'Add transaction'} onClose={onClose}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <fieldset>
          <legend className="text-sm font-medium">Transaction type</legend>
          <div className="mt-2 grid grid-cols-2 gap-3">
            {(['expense', 'income'] as const).map(type => <label key={type} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-line bg-surface px-3 text-sm has-checked:border-primary has-checked:bg-secondary"><input type="radio" name="type" value={type} defaultChecked={(transaction?.type ?? 'expense') === type} className="accent-primary" />{type === 'expense' ? 'Expense' : 'Income'}</label>)}
          </div>
        </fieldset>
        <div>
          <label htmlFor="amount" className="text-sm font-medium">Amount (₹)</label>
          <input id="amount" name="amount" type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={event => {
            // Allow incomplete decimal entry and clearing; Zod validates the final amount on save.
            if (/^\d*(\.\d{0,2})?$/.test(event.target.value)) setAmount(event.target.value)
          }} className={inputClass} {...accessibility('amount')} />
          {error('amount')}
        </div>
        <div>
          <label htmlFor="description" className="text-sm font-medium">Description</label>
          <input id="description" name="description" maxLength={200} defaultValue={transaction?.description ?? ''} onKeyDown={event => {
            // Keep surrounding keyboard shortcuts from consuming spaces during text entry.
            if (event.key === ' ') event.stopPropagation()
          }} className={inputClass} {...accessibility('description')} />
          {error('description')}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="category" className="text-sm font-medium">Category</label>
            <select id="category" name="category" defaultValue={transaction?.category ?? ''} className={inputClass} {...accessibility('category')}>
              <option value="" disabled>Select category</option>
              {categories.map(category => <option key={category}>{category}</option>)}
            </select>
            {error('category')}
          </div>
          <div>
            <label htmlFor="paymentMethod" className="text-sm font-medium">Payment method</label>
            <select id="paymentMethod" name="paymentMethod" defaultValue={transaction?.paymentMethod ?? 'Unspecified'} className={inputClass} {...accessibility('paymentMethod')}>
              {paymentMethods.map(method => <option key={method}>{method}</option>)}
            </select>
            {error('paymentMethod')}
          </div>
        </div>
        <div>
          <label htmlFor="dateTime" className="text-sm font-medium">Date and time</label>
          <input id="dateTime" name="dateTime" type="datetime-local" defaultValue={localDateTime(transaction ? new Date(transaction.dateTime) : new Date())} className={`${inputClass} min-w-0`} {...accessibility('dateTime')} />
          {error('dateTime')}
        </div>
        {Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-error">Please check the highlighted fields.</p>}
        {saveError && <p role="alert" className="text-sm text-error">{saveError}</p>}
        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button type="button" onClick={onClose} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium">Cancel</button>
          <button type="submit" disabled={saving} className="min-h-11 rounded-control bg-primary px-5 text-sm font-semibold text-white">{saving ? 'Saving…' : 'Save transaction'}</button>
        </div>
      </form>
    </Modal>
  )
}
