import {t} from './i18n'
import {useLocation} from 'react-router-dom'
import RecurringSection from './RecurringSection'
import BudgetDetails from './BudgetDetails'
import { useCallback, useEffect, useState } from 'react'
import { Pencil, Plus, Target, Trash2 } from 'lucide-react'
import { type Goal } from './goalModel'
import { calculateGoalAnalytics, goalStatusLabels } from './goalAnalytics'
import GoalAnalyticsPanel from './GoalAnalyticsPanel'
import { deleteGoal, loadGoals, subscribeToGoals, refreshGoals, goalsAreLoading, readLegacyGoals, importLegacyGoals, type GoalState } from './goalStorage'
import { loadTransactions, subscribeToTransactions, transactionsAreLoading } from './transactionStorage'
import { formatINR, type Transaction } from './transactionModel'
import GoalDialog, { ContributionDialog } from './GoalDialog'
import Modal from './Modal'

function readState() {
  let goals: GoalState = { goals: [], contributions: [] }
  let transactions: Transaction[] = []
  let goalsError = ''
  let transactionsError = ''
  try { goals = loadGoals() } catch { goalsError = goalsAreLoading() ? 'Loading goals…' : 'Unable to load goals from the backend. Please retry.' }
  try { transactions = loadTransactions() } catch { transactionsError = transactionsAreLoading() ? 'Loading transactions for spending limits…' : 'Unable to load transactions. Spending-limit progress is unavailable until the transaction data can be read.' }
  return { goals, transactions, goalsError, transactionsError }
}
type OpenDialog = { kind: 'goal'; goal?: Goal } | { kind: 'contribution' | 'delete'; goal: Goal } | null

export default function GoalsPage() {
  const location=useLocation()
  const [state, setState] = useState(readState)
  const [now, setNow] = useState(() => new Date())
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const [showArchived,setShowArchived]=useState(false)
  const [error, setError] = useState('')
  const close = useCallback(() => { setDialog(null); setError('') }, [])
  useEffect(() => {
    const refresh = () => { setState(readState()); setNow(new Date()) }
    const unsubscribeGoals = subscribeToGoals(refresh)
    const unsubscribeTransactions = subscribeToTransactions(refresh)
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => { unsubscribeGoals(); unsubscribeTransactions(); window.removeEventListener('focus', refresh); window.clearInterval(timer) }
  }, [])

  async function remove(goal: Goal) {
    try { await deleteGoal(goal.id); close() }
    catch { setError('Unable to delete this goal. Nothing has been removed. Please try again.') }
  }

  return <main className="py-10 sm:py-14">
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
      <div><p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">{t("Make room for what matters")}</p><h1 className="text-3xl font-semibold tracking-tight">{t("Goals")}</h1></div>
      <button type="button" disabled={Boolean(state.goalsError)} onClick={() => setDialog({ kind: 'goal' })} className="flex min-h-12 items-center justify-center gap-2 rounded-control bg-primary px-5 text-sm font-semibold text-white disabled:opacity-50"><Plus size={18} aria-hidden="true" />{t("Create goal")}</button>
    </div>
    {state.goalsError && <div className="mt-6"><p role={goalsAreLoading() ? 'status' : 'alert'} className="text-sm text-error">{state.goalsError}</p><button type="button" onClick={() => void refreshGoals().catch(() => undefined)} className="min-h-11 text-sm font-semibold text-primary">{t("Retry loading goals")}</button></div>}
    <LegacyGoalImport />
    {state.transactionsError && <p role="alert" className="mt-6 text-sm text-error">{state.transactionsError}</p>}
    {!state.goalsError && state.goals.goals.length === 0 && <section className="mt-8 rounded-card border border-line bg-surface px-6 py-14 text-center"><Target size={30} aria-hidden="true" className="mx-auto mb-5 text-primary" /><h2 className="text-lg font-semibold">{t("No goals yet")}</h2><p className="mt-2 text-sm leading-6 text-muted">{t("Create a savings goal or spending limit to get started.")}</p></section>}
    <label className="mt-5 flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={showArchived} onChange={event=>setShowArchived(event.target.checked)}/>{t("Show archived budgets and goals")}</label>
    <div className="mt-8 grid gap-5 lg:grid-cols-2">
      {state.goals.goals.filter(goal=>showArchived||location.hash===`#goal-${goal.id}`||(!goal.budget?.archivedOn&&!goal.archivedOn)).map(goal => {
        let progress: ReturnType<typeof calculateGoalAnalytics> | null = null
        let progressError = ''
        try { if (!(goal.type === 'spending' && state.transactionsError)) progress = calculateGoalAnalytics(goal, state.goals.contributions, state.transactions, now) }
        catch { progressError = 'Progress exceeds the supported amount range and cannot be shown accurately.' }
        return <section id={`goal-${goal.id}`} key={goal.id} aria-label={goal.name} className="min-w-0 rounded-card border border-line bg-surface p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs font-medium text-primary">{goal.type === 'savings' ? t("Savings goal") : t("Spending limit")} · <span className="capitalize">{goal.period}</span></p><h2 className="mt-2 break-words text-xl font-semibold">{goal.name}</h2></div><div className="flex shrink-0"><button type="button" aria-label={`Edit ${goal.name}`} onClick={() => setDialog({ kind: 'goal', goal })} className="flex size-11 items-center justify-center rounded-control text-muted hover:bg-secondary"><Pencil size={17} aria-hidden="true" /></button>{!goal.budget&&<button type="button" aria-label={`Delete ${goal.name}`} onClick={() => setDialog({ kind: 'delete', goal })} className="flex size-11 items-center justify-center rounded-control text-error hover:bg-secondary"><Trash2 size={17} aria-hidden="true" /></button>}</div></div>
          <p className="mt-3 text-xs leading-5 text-muted">{progress&&'budgetPeriod' in progress?progress.budgetPeriod.startDate:goal.startDate}{t(" to ")}{progress&&'budgetPeriod' in progress?progress.budgetPeriod.endDate:goal.endDate}{t(" · Asia/Kolkata")}{goal.type === 'spending' && ` · ${goal.category ?? 'All expense categories'}`}</p>
          {progress ? <>
            <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-5 text-xs">
              <div><dt className="text-muted">{t("Target amount")}</dt><dd className="mt-1 break-all text-lg font-semibold">{formatINR(goal.targetPaise)}</dd></div>
              <div><dt className="text-muted">{goal.type === 'savings' ? t("Saved so far") : t("Spent so far")}</dt><dd className={`mt-1 break-all text-lg font-semibold ${goal.type === 'spending' ? 'text-error' : 'text-success'}`}>{formatINR(progress.currentPaise)}</dd></div>
              <div><dt className="text-muted">{t("Remaining amount")}</dt><dd className="mt-1 break-all text-sm font-semibold">{formatINR(progress.remainingPaise)}</dd></div>
              <div><dt className="text-muted">{goal.type === 'savings' ? t("Completion") : t("Utilization")}</dt><dd className="mt-1 break-all text-sm font-semibold">{new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(progress.percentage)}%</dd></div>
              <div><dt className="text-muted">{t("Days remaining")}</dt><dd className="mt-1 text-sm font-semibold">{progress.daysRemaining}</dd></div>
            </dl>
            <p className="mt-4 text-xs leading-5 text-muted">{progress.hasEnded ? t("This goal period has ended.") : !progress.hasStarted ? t("This goal period has not started yet.") : progress.daysRemaining === 0 ? t("This goal period ends today.") : t("Days are measured to the end date in India.")}</p>
            {progress.excessPaise > 0 && <p className={`mt-3 text-sm font-medium ${goal.type === 'spending' ? 'text-error' : 'text-success'}`}>{goal.type === 'spending' ? t("Over limit by") : t("Above target by")} {formatINR(progress.excessPaise)}</p>}
            {progress.matchingCount === 0 && <p className="mt-3 text-sm text-muted">{goal.type === 'savings' ? t("No contributions in this period yet.") : t("No matching expenses in this period yet.")}</p>}
          </> : <p role="alert" className="mt-5 text-sm text-error">{progressError || 'Spending-limit progress is unavailable.'}</p>}
          {goal.type === 'savings' ? <><button type="button" onClick={() => setDialog({ kind: 'contribution', goal })} className="mt-5 min-h-11 rounded-control border border-line px-4 text-sm font-semibold text-primary">{t("Add contribution")}</button><p className="mt-3 text-xs leading-5 text-muted">{t("Contributions are tracked separately and never counted as expenses.")}</p></> : <p className="mt-5 text-xs leading-5 text-muted">{t("Updates automatically from matching expense transactions.")}</p>}
          {goal.type==='spending'&&!state.transactionsError&&<BudgetDetails goal={goal} transactions={state.transactions} now={now}/>}
          {progress && <div className="mt-4 border-t border-line pt-4">
            <p className={`text-xs font-semibold ${progress.status === 'exceeded-limit' || progress.status === 'expired' ? 'text-error' : 'text-primary'}`}>{t("Status: ")}{goalStatusLabels[progress.status]}</p>
            {goal.type === 'savings' && <><p className="mt-2 text-xs text-muted">{t("Theoretical savings allocations; not a verified bank balance. No money is transferred.")}</p><p className="mt-2 text-xs text-muted">{t("Required daily savings")}</p><p className="mt-1 text-sm font-semibold text-primary">{progress.requiredDailyPaise === null ? t("Deadline passed") : `${formatINR(progress.requiredDailyPaise)} / day`}</p><p className="mt-1 text-xs leading-5 text-muted">{progress.status === 'completed' ? t("Target achieved. No further savings are required.") : progress.status === 'expired' ? t("The goal expired with an amount still remaining.") : `Rounded up to the next paise over ${progress.savingDays} days, including the first available day and end date.`}</p></>}
          </div>}
        </section>
      })}
    </div>
    {!state.goalsError && <GoalAnalyticsPanel goals={state.goals.goals} contributions={state.goals.contributions} transactions={state.transactions} now={now} transactionsError={state.transactionsError} />}
    {dialog?.kind === 'goal' && <GoalDialog goal={dialog.goal} hasContributions={state.goals.contributions.some(item => item.goalId === dialog.goal?.id)} onClose={close} />}
    {dialog?.kind === 'contribution' && <ContributionDialog goal={dialog.goal} onClose={close} />}
    {dialog?.kind === 'delete' && <Modal title={t("Delete goal?")} onClose={close}><p className="break-words text-sm leading-6 text-muted">{t("Delete “")}{dialog.goal.name}{t("” and its contributions? This cannot be undone. Transactions are not affected.")}</p>{error && <p role="alert" className="mt-3 text-sm text-error">{error}</p>}<div className="mt-6 flex justify-end gap-3"><button type="button" onClick={close} className="min-h-11 rounded-control border border-line px-4 text-sm">{t("Cancel")}</button><button type="button" onClick={() => remove(dialog.goal)} className="min-h-11 rounded-control bg-error px-4 text-sm font-semibold text-white">{t("Delete goal")}</button></div></Modal>}
    <RecurringSection />

  </main>
}

function LegacyGoalImport() {
  const [open,setOpen] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const close = useCallback(() => { if (!busy) setOpen(false) },[busy])
  let count = 0, invalid = false
  try { count = readLegacyGoals()?.goals.length ?? 0 } catch { invalid = true }
  async function transfer() {
    if (busy) return
    setBusy(true); setError('')
    try { await importLegacyGoals(); setOpen(false) }
    catch { setError('Unable to finish transferring local goals. The local copy is preserved. Retrying the same records will not duplicate contributions or overwrite conflicting goals.') }
    finally { setBusy(false) }
  }
  return <>
    {invalid && <p role="alert" className="mt-5 text-sm text-error">{t("Earlier local goals could not be validated. They have not been changed.")}</p>}
    {count > 0 && <section aria-label={t("Local goals transfer")} className="mt-6 rounded-card border border-line bg-surface p-5"><p className="text-sm leading-6 text-muted">{count}{t(" goals from the earlier browser-local prototype are available. Transfer them and their contributions to the active guest or signed-in account.")}</p><button type="button" onClick={() => setOpen(true)} className="mt-3 min-h-11 text-sm font-semibold text-primary">{t("Transfer local goals")}</button></section>}
    {open && <Modal title={t("Transfer local goals?")} onClose={close}><p className="text-sm leading-6 text-muted">{t("Send your earlier goals and contributions to the backend for the active guest or signed-in account? The local copy is removed only after the transfer succeeds.")}</p>{error && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}<div className="mt-5 flex justify-end gap-3"><button type="button" disabled={busy} onClick={close} className="min-h-11 rounded-control border border-line px-4 text-sm">{t("Cancel")}</button><button type="button" disabled={busy} onClick={transfer} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">{busy ? t("Transferring…") : t("Confirm transfer")}</button></div></Modal>}
  </>
}
