import {t} from './i18n'
import {compactTooltipProps} from './chartConfig'
import {usePersonalization} from './preferences'
import ExpenseChart from './ExpenseChart'
import { useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ArrowUpRight, CalendarDays, Wallet } from 'lucide-react'
import { calculateFinancials, getReportingRange, type DatePeriod } from './financialCalculations'
import { loadTransactions, subscribeToTransactions, transactionsAreLoading, refreshTransactions } from './transactionStorage'
import { formatTransactionDate, formatINR, type Transaction } from './transactionModel'

function readTransactions() {
  try { return { transactions: loadTransactions(), error: '' } }
  catch { return { transactions: [] as Transaction[], error: transactionsAreLoading() ? 'Loading dashboard transactions…' : 'Unable to load dashboard transactions. Check the backend and retry.' } }
}

const periods: { value: DatePeriod; label: string }[] = [
  { value: 'today', label: 'Today' }, { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' }, { value: 'year', label: 'This Year' },
  { value: 'custom', label: 'Custom Range' },
]
const chartColors = ['#164E3D', '#25855A', '#66756E', '#83A693', '#B2C8BA', '#476D5C', '#7C8767', '#435852', '#91A4A0', '#657F77', '#B5BEAA']
const cardClass = 'min-w-0 rounded-card border border-line bg-surface p-5 sm:p-6'

export default function FinancialDashboard() {
  const preferences=usePersonalization()
  const id = useId()
  const [stored, setStored] = useState(readTransactions)
  const [now, setNow] = useState(() => new Date())
  const [period, setPeriod] = useState<DatePeriod>(preferences.dashboardPeriod)
  useEffect(()=>setPeriod(preferences.dashboardPeriod),[preferences.dashboardPeriod])
  const [custom, setCustom] = useState(() => getReportingRange('month', now))

  useEffect(() => {
    const refresh = () => { setStored(readTransactions()); setNow(new Date()) }
    const unsubscribe = subscribeToTransactions(refresh)
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => { unsubscribe(); window.removeEventListener('focus', refresh); window.clearInterval(timer) }
  }, [])

  const report = useMemo(() => {
    try {
      const range = getReportingRange(period, now, custom,preferences.weekStart)
      return { range, data: calculateFinancials(stored.transactions, range, now), error: '' }
    } catch (error) {
      return { range: null, data: null, error: error instanceof Error ? error.message : 'Unable to calculate dashboard.' }
    }
  }, [stored.transactions, period, now, custom,preferences.weekStart])
  const data = report.data

  return (
    <section aria-labelledby={`${id}-title`} data-simplified={preferences.simplifiedDashboard} className="dashboard mt-12 border-t border-line pt-10">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-control bg-secondary text-primary"><Wallet size={21} aria-hidden="true" /></span>
        <div><p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{t("A clearer picture")}</p><h2 id={`${id}-title`} className="mt-1 text-2xl font-semibold tracking-tight">{t("Your money at a glance")}</h2></div><Link to="/insights" className="ml-auto inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-primary">{t("Explore insights")}<ArrowUpRight size={16} aria-hidden="true" /></Link>
      </div>
      <fieldset className="mt-6">
        <legend className="mb-3 text-sm font-medium">{t("Reporting period")}</legend>
        <div className="flex flex-wrap gap-2">
          {periods.map(option => <button key={option.value} type="button" aria-pressed={period === option.value} onClick={() => setPeriod(option.value)} className={`min-h-11 rounded-control border px-4 text-xs font-medium ${period === option.value ? 'border-primary bg-primary text-white' : 'border-line bg-surface text-muted hover:bg-secondary'}`}>{t(option.label)}</button>)}
        </div>
        {period === 'custom' && <div className="mt-4 grid max-w-lg gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium">{t("Start date")}<input type="date" value={custom.start} onChange={event => setCustom({ ...custom, start: event.target.value })} className="mt-2 min-h-11 w-full min-w-0 rounded-control border border-line bg-surface px-3 text-sm" /></label>
          <label className="text-xs font-medium">{t("End date")}<input type="date" value={custom.end} onChange={event => setCustom({ ...custom, end: event.target.value })} className="mt-2 min-h-11 w-full min-w-0 rounded-control border border-line bg-surface px-3 text-sm" /></label>
        </div>}
      </fieldset>
      <p className="mt-3 text-xs leading-5 text-muted">{t('Asia/Kolkata · {week} · Full calendar periods',{week:t('Weeks start {day}',{day:t(preferences.weekStart===0?t("Sunday"):preferences.weekStart===6?t("Saturday"):t("Monday"))})})}{report.range && ` · ${report.range.start} to ${report.range.end}`}</p>

      {(stored.error || report.error) ? <div className="mt-5 rounded-card border border-line p-5"><p role={stored.error && transactionsAreLoading() ? 'status' : 'alert'} className="text-sm text-error">{stored.error || report.error}</p>{stored.error && !transactionsAreLoading() && <button type="button" onClick={() => void refreshTransactions().catch(() => undefined)} className="mt-2 min-h-11 text-sm font-semibold text-primary">{t("Retry loading dashboard")}</button>}</div> : data && <>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr]">
          <section aria-label={t("Financial overview")} className={`${cardClass} sm:col-span-2 lg:col-span-1`}>
            <h3 className="text-sm font-medium text-muted">{t("Financial overview")}</h3>
            <p className="mt-4 text-xs text-muted">{t("Net savings")}</p>
            <p className={`mt-1 break-all text-3xl font-semibold tracking-tight ${data.netSavingsPaise < 0 ? 'text-error' : 'text-primary'}`}>{formatINR(data.netSavingsPaise)}</p>
            <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-4 text-xs"><div><dt className="text-muted">{t("Income")}</dt><dd className="mt-1 break-all text-sm font-semibold text-success">{formatINR(data.totalIncomePaise)}</dd></div><div><dt className="text-muted">{t("Expenses")}</dt><dd className="mt-1 break-all text-sm font-semibold text-error">{formatINR(data.totalExpensesPaise)}</dd></div></dl>
          </section>
          <section aria-label={t("Today's expenses")} className={cardClass}>
            <CalendarDays size={20} className="mb-4 text-primary" aria-hidden="true" /><h3 className="text-sm font-medium text-muted">{t("Today's expenses")}</h3>
            <p className="mt-3 break-all text-2xl font-semibold text-error">{formatINR(data.todayExpensesPaise)}</p>
            <p className="mt-3 text-xs leading-5 text-muted">{t("Today in India, across all transactions. Independent of the reporting period.")}</p>
          </section>
          <section aria-label={t("Savings rate")} className={cardClass}>
            <h3 className="text-sm font-medium text-muted">{t("Savings rate")}</h3>
            <p className={`mt-4 break-all text-3xl font-semibold ${data.savingsRate !== null && data.savingsRate < 0 ? 'text-error' : 'text-primary'}`}>{data.savingsRate === null ? '—' : `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(data.savingsRate)}%`}</p>
            {data.savingsRate===null&&<p className="mt-3 text-xs leading-5 text-muted">{t("No income in this period. A savings rate cannot be calculated.")}</p>}
          </section>
        </div>

        {!preferences.simplifiedDashboard&&<div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
          <section aria-label={t("Spending trend")} className={cardClass}>
            <h3 className="text-base font-semibold">{t("Spending trend")}</h3><p className="mt-1 text-xs text-muted">{t("Daily expenses · Selected period")}</p>
            {data.dailySpending.every(day=>day.amountPaise===0) ? <p className="flex h-60 items-center justify-center text-sm text-muted">{t("No expenses in this period.")}</p> : <>
              <div className="mt-5 h-60 min-w-0" role="img" aria-label={t("Line chart of daily spending in the selected period")}>
                <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 500, height: 240 }}>
                  <LineChart data={data.dailySpending} margin={{ top: 10, right: 16, bottom: 5, left: 0 }}>
                    <CartesianGrid stroke="var(--border)" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={date => String(date).slice(5)} minTickGap={35} tick={{ fontSize: 10 }} />
                    <YAxis tickFormatter={value => `₹${Number(value) / 100}`} width={65} tick={{ fontSize: 10 }} />
                    <Tooltip {...compactTooltipProps} formatter={value => [formatINR(Number(value)), 'Expenses']} />
                    <Line type="linear" dataKey="amountPaise" stroke="var(--primary)" strokeWidth={2} dot={data.dailySpending.length < 10} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer py-2">{t("View daily spending data")}</summary><div tabIndex={0} role="region" aria-label={t('Daily spending data')} className="max-h-48 overflow-auto"><table className="w-full text-left"><thead><tr><th className="py-2">{t("Date (India)")}</th><th>{t("Expenses")}</th></tr></thead><tbody>{data.dailySpending.map(day => <tr key={day.date}><td className="py-1">{day.date}</td><td>{formatINR(day.amountPaise)}</td></tr>)}</tbody></table></div></details>
            </>}
          </section>
          <section aria-label={t("Expense categories")} className={cardClass}>
            <h3 className="text-base font-semibold">{t("Expense categories")}</h3>
            {data.categoryExpenses.length === 0 ? <p className="flex h-60 items-center justify-center text-sm text-muted">{t("No expenses to break down yet.")}</p> : <>
              <ExpenseChart data={data.categoryExpenses.map(item => ({ label: item.category, amountPaise: item.amountPaise }))} label={t("Donut chart of expenses by category")} />
              <dl className="space-y-2 text-xs">{data.categoryExpenses.map((item, index) => <div key={item.category} className="flex items-center justify-between gap-3"><dt className="flex items-center gap-2"><span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: chartColors[index % chartColors.length] }} />{item.category}</dt><dd className="font-medium">{formatINR(item.amountPaise)}</dd></div>)}</dl>
            </>}
          </section>
        </div>

        }
        <section aria-label={t("Recent transactions")} className={`${cardClass} mt-4`}>
          <div className="flex items-center justify-between gap-3"><h3 className="text-base font-semibold">{t("Recent transactions")}</h3><Link to="/transactions" className="flex min-h-11 items-center gap-1 rounded-control px-2 text-xs font-semibold text-primary">{t("View All")}<ArrowUpRight size={16} aria-hidden="true" /></Link></div>

          {data.recentTransactions.length === 0 ? <p className="py-7 text-sm text-muted">{t("No transactions in this period. Add an income or expense to get started.")}</p> : <ul className="divide-y divide-line">{data.recentTransactions.map(transaction => <li key={transaction.id} className="flex items-center justify-between gap-4 py-4"><div className="min-w-0"><p className="break-words text-sm font-medium">{transaction.refundOf?`Refund: ${transaction.description}`:transaction.description}</p><p className="mt-1 text-xs text-muted">{transaction.category} · {formatTransactionDate(transaction)}</p></div><p className={`shrink-0 text-sm font-semibold ${(transaction.type === 'income' || transaction.refundOf) ? 'text-success' : 'text-error'}`}>{(transaction.type === 'income' || transaction.refundOf) ? '+' : '−'}{formatINR(transaction.amountPaise)}</p></li>)}</ul>}
        </section>
      </>}
    </section>
  )
}
