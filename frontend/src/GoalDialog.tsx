import {t} from './i18n'
import { useRef, useState, type FormEvent } from 'react'
import Modal from './Modal'
import { amountForInput, amountInputSchema, categories } from './transactionModel'
import { goalDateRange, goalSchema, type Goal } from './goalModel'
import { addContribution, saveGoal } from './goalStorage'
import { reportingDate } from './financialCalculations'
import {defaultBudgetConfig} from '@fintrk/transactions/budgetCalculations'

const inputClass = 'mt-2 min-h-11 w-full min-w-0 rounded-control border border-line bg-surface px-3 py-2 text-sm'
const cancelClass = 'min-h-11 rounded-control border border-line px-4 text-sm font-medium'
const saveClass = 'min-h-11 rounded-control bg-primary px-5 text-sm font-semibold text-white'

export default function GoalDialog({ goal, hasContributions = false, onClose,onReview,isNew=false }: { goal?: Goal; hasContributions?: boolean; onClose: () => void;onReview?:(goal:Goal)=>void;isNew?:boolean }) {
  const initial = goalDateRange('monthly', reportingDate(new Date()), '')
  const [name, setName] = useState(goal?.name ?? '')
  const [amount, setAmount] = useState(goal ? amountForInput(goal.targetPaise) : '')
  const [type, setType] = useState<Goal['type']>(goal?.type ?? 'savings')
  const [period, setPeriod] = useState<Goal['period']>(goal?.period ?? 'monthly')
  const [start, setStart] = useState(goal?.startDate ?? initial.start)
  const [end, setEnd] = useState(goal?.endDate ?? initial.end)
  const [category, setCategory] = useState<Goal['category']>(goal?.category ?? null)
  const [repeat,setRepeat]=useState(goal?.budget?.repeat??false)
  const [rollover,setRollover]=useState(goal?.budget?.rollover??false)
  const [activeUntil,setActiveUntil]=useState(goal?.budget?.activeUntil??'')
  const started=!isNew&&goal?.type==='spending'&&goal.startDate<=reportingDate(new Date())
  const [error, setError] = useState('')
  const [id] = useState(() => crypto.randomUUID())
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)

  function changePeriod(next: Goal['period'], anchor = start) {
    setPeriod(next)
    try { const range = goalDateRange(next, anchor, end); setStart(range.start); setEnd(range.end) }
    catch { setStart(anchor) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending.current) return
    const target = amountInputSchema.safeParse(amount)
    if (!target.success) { setError(target.error.issues[0].message); return }
    const result = goalSchema.safeParse({ id: goal?.id ?? id, name, type, period, targetPaise: target.data, startDate: start, endDate: end, category: type === 'spending' ? category : null,...(type==='spending'?{budget:{...defaultBudgetConfig,repeat,rollover,activeUntil:repeat&&activeUntil?activeUntil:null,archivedOn:goal?.budget?.archivedOn??null}}:{}) })
    if (!result.success) { setError(result.error.issues[0].message); return }
    pending.current = true; setSaving(true)
    try { if(onReview)onReview(result.data);else await saveGoal(result.data); onClose() }
    catch(failure) { setError(`Unable to save the goal. ${failure instanceof Error?failure.message:''} Your draft is preserved.`) }
    finally { pending.current = false; setSaving(false) }
  }

  return <Modal title={goal ? 'Edit goal' : 'Create goal'} onClose={onClose}>
    <form noValidate onSubmit={submit} className="space-y-4">
      <label className="block text-sm font-medium">{t("Goal name")}<input maxLength={80} value={name} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === ' ') event.stopPropagation() }} className={inputClass} /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">{t("Goal type")}<select disabled={Boolean(onReview)||hasContributions||Boolean(goal?.budget)} value={type} onChange={event => {setType(event.target.value as Goal['type']);if(event.target.value==='savings'&&period==='weekly')changePeriod('monthly')}} className={inputClass}><option value="savings">{t("Savings goal")}</option><option value="spending">{t("Spending limit")}</option></select></label>
        <label className="text-sm font-medium">{t("Target amount (₹)")}<input inputMode="decimal" value={amount} onChange={event => { if (/^\d*(\.\d{0,2})?$/.test(event.target.value)) setAmount(event.target.value) }} className={inputClass} /></label>
      </div>
      {hasContributions && <p className="text-xs text-muted">{t("This goal has contributions, so its savings type is preserved.")}</p>}
      <label className="block text-sm font-medium">{t("Period")}<select disabled={started} value={period} onChange={event => changePeriod(event.target.value as Goal['period'])} className={inputClass}>{type==='spending'&&<option value="weekly">{t("Weekly")}</option>}<option value="monthly">{t("Monthly")}</option><option value="yearly">{t("Yearly")}</option><option value="custom">{t("Custom range")}</option></select></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">{t("Start date")}<input disabled={started} type="date" value={start} onChange={event => { if (period === 'custom') setStart(event.target.value); else changePeriod(period, event.target.value) }} className={inputClass} /></label>
        <label className="text-sm font-medium">{t("End date")}<input disabled={started} type="date" readOnly={period !== 'custom'} value={end} onChange={event => setEnd(event.target.value)} className={inputClass} /></label>
      </div>
      <p className="text-xs leading-5 text-muted">{t("Dates use Asia/Kolkata. Monthly and yearly goals use the full calendar period of the start date. Progress includes only entries within the goal dates.")}</p>
      {type === 'spending' && <label className="block text-sm font-medium">{t("Expense category (optional)")}<select value={category ?? ''} onChange={event => setCategory((event.target.value || null) as Goal['category'])} className={inputClass}><option value="">{t("All expense categories")}</option>{categories.map(item => <option key={item}>{item}</option>)}</select></label>}
      {type==='spending'&&<fieldset className="space-y-3 rounded-control border border-line p-3 text-sm"><legend className="px-1 font-medium">{t("Budget settings")}</legend><label className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={repeat} onChange={event=>setRepeat(event.target.checked)}/>{t("Repeat automatically each period")}</label><label className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={rollover} onChange={event=>setRollover(event.target.checked)}/>{t("Roll over positive unused budget")}</label>{repeat&&<label className="block">{t("Repeat until (optional)")}<input type="date" min={end} value={activeUntil} onChange={event=>setActiveUntil(event.target.value)} className={inputClass}/></label>}<p className="text-xs leading-5 text-muted">{t("Weeks run Monday–Sunday. Repeating end dates must finish a full period. Custom budgets repeat for the same number of days. Overspending never carries forward. Started dates/frequency and closed-period settings are retained in history; edits affect the current and future periods.")}</p></fieldset>}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <div className="flex justify-end gap-3 border-t border-line pt-4"><button type="button" onClick={onClose} className={cancelClass}>{t("Cancel")}</button><button type="submit" disabled={saving} className={saveClass}>{saving ? t("Saving…") : onReview?t("Use revised plan"):t("Save goal")}</button></div>
    </form>
  </Modal>
}

export function ContributionDialog({ goal, onClose }: { goal: Goal; onClose: () => void }) {
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(reportingDate(new Date()))
  const [error, setError] = useState('')
  const [id] = useState(() => crypto.randomUUID())
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending.current) return
    const parsed = amountInputSchema.safeParse(amount)
    if (!parsed.success) { setError(parsed.error.issues[0].message); return }
    pending.current = true; setSaving(true)
    try { await addContribution({ id, goalId: goal.id, amountPaise: parsed.data, date }); onClose() }
    catch (failure) { setError(failure instanceof Error && failure.message === 'Choose a contribution date within the goal period.' ? failure.message : 'Unable to add the contribution. Your draft is preserved. Check the date and try again.') }
    finally { pending.current = false; setSaving(false) }
  }
  return <Modal title={t("Add contribution")} onClose={onClose}>
    <p className="mb-4 text-sm text-muted">{t("Add savings to “")}{goal.name}{t("”. Contributions are separate from your income and expense transactions.")}</p>
    <form noValidate onSubmit={submit} className="space-y-4">
      <label className="block text-sm font-medium">{t("Contribution amount (₹)")}<input inputMode="decimal" value={amount} onChange={event => { if (/^\d*(\.\d{0,2})?$/.test(event.target.value)) setAmount(event.target.value) }} className={inputClass} /></label>
      <label className="block text-sm font-medium">{t("Contribution date")}<input type="date" min={goal.startDate} max={goal.endDate} value={date} onChange={event => setDate(event.target.value)} className={inputClass} /></label>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <div className="flex justify-end gap-3 border-t border-line pt-4"><button type="button" onClick={onClose} className={cancelClass}>{t("Cancel")}</button><button type="submit" disabled={saving} className={saveClass}>{saving ? t("Saving…") : t("Add contribution")}</button></div>
    </form>
  </Modal>
}
