import {t} from './i18n'
import {compactTooltipProps} from './chartConfig'
import { useMemo } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { calculateGoalOverview, goalStatusLabels } from './goalAnalytics'
import type { Contribution, Goal } from './goalModel'
import { formatINR, type Transaction } from './transactionModel'

const colors = ['#164E3D', '#25855A', '#66756E', '#83A693', '#B2C8BA', '#476D5C', '#7C8767', '#435852']
const cardClass = 'min-w-0 rounded-card border border-line bg-surface p-5 sm:p-6'
const percent = (value: number) => `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(value)}%`

export default function GoalAnalyticsPanel({ goals, contributions, transactions, now, transactionsError }: { goals: Goal[]; contributions: Contribution[]; transactions: Transaction[]; now: Date; transactionsError: string }) {
  const result = useMemo(() => {
    try { return { data: calculateGoalOverview(goals, contributions, transactions, now), error: '' } }
    catch { return { data: null, error: 'Goal analytics cannot be calculated accurately because progress exceeds the supported amount range.' } }
  }, [goals, contributions, transactions, now])
  const data = result.data
  if (transactionsError || !data) return <section aria-label={t("Goal analytics")} className="mt-10"><p role="alert" className="text-sm text-error">{transactionsError ? t("Goal analytics are unavailable until transaction data can be read.") : result.error}</p></section>

  return <section aria-label={t("Goal analytics")} className="mt-10 border-t border-line pt-8">
    <h2 className="text-2xl font-semibold tracking-tight">{t("Your goals at a glance")}</h2>
    <p className="mt-2 text-xs leading-5 text-muted">{t("Active means unfinished and unexpired, including future goals. Completed includes funded savings goals and spending periods that ended within budget.")}</p>
    <dl className="mt-5 grid gap-4 sm:grid-cols-3">
      <div className={cardClass}><dt className="text-sm text-muted">{t("Active savings goals")}</dt><dd className="mt-3 text-3xl font-semibold text-primary">{data.activeSavingsCount}</dd></div>
      <div className={cardClass}><dt className="text-sm text-muted">{t("Total allocated savings")}</dt><dd className="mt-3 break-all text-2xl font-semibold text-success">{formatINR(data.totalAllocatedPaise)}</dd></div>
      <div className={cardClass}><dt className="text-sm text-muted">{t("Completed goals")}</dt><dd className="mt-3 text-3xl font-semibold text-primary">{data.completedCount}</dd></div>
    </dl>
    <p className="mt-3 text-xs leading-5 text-muted">{t("Allocated savings are theoretical contributions within each savings goal's dates, including completed and expired goals. Targets are not allocations.")}</p>
    <div className="mt-5 grid gap-5 lg:grid-cols-[1.2fr_1fr]">
      <section aria-label={t("Savings contribution trend")} className={cardClass}>
        <h3 className="text-base font-semibold">{t("Savings contribution trend")}</h3><p className="mt-1 text-xs text-muted">{t("Daily totals on recorded contribution dates · Asia/Kolkata")}</p>
        {data.contributionTrend.length === 0 ? <p className="flex h-60 items-center justify-center text-center text-sm text-muted">{t("No savings contributions to plot yet.")}</p> : <>
          <div role="img" aria-label={t("Line chart of savings contributions by date")} className="mt-5 h-60 min-w-0">
            <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 500, height: 240 }}>
              <LineChart data={data.contributionTrend} margin={{ top: 10, right: 15, left: 0, bottom: 5 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="date" tickFormatter={value => String(value).slice(5)} minTickGap={30} tick={{ fontSize: 10 }} />
                <YAxis tickFormatter={value => `₹${Number(value) / 100}`} width={65} tick={{ fontSize: 10 }} />
                <Tooltip {...compactTooltipProps} formatter={value => [formatINR(Number(value)), 'Contributions']} />
                <Line dataKey="amountPaise" type="linear" stroke="var(--primary)" strokeWidth={2} dot={data.contributionTrend.length < 10} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer py-2">{t("View contribution data")}</summary><div tabIndex={0} role="region" aria-label={t('Savings contribution data')} className="max-h-48 overflow-auto"><table className="w-full text-left"><thead><tr><th className="py-2">{t("Date")}</th><th>{t("Contributed")}</th></tr></thead><tbody>{data.contributionTrend.map(day => <tr key={day.date}><td className="py-1">{day.date}</td><td>{formatINR(day.amountPaise)}</td></tr>)}</tbody></table></div></details>
        </>}
      </section>
      <section aria-label={t("Goal allocation")} className={cardClass}>
        <h3 className="text-base font-semibold">{t("Goal allocation")}</h3><p className="mt-1 text-xs text-muted">{t("Theoretical savings allocated to each goal")}</p>
        {data.allocations.length === 0 ? <p className="flex h-60 items-center justify-center text-center text-sm text-muted">{t("No allocated savings yet.")}</p> : <>
          <div role="img" aria-label={t("Pie chart of savings allocated by goal")} className="h-56">
            <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 350, height: 224 }}><PieChart><Pie data={data.allocations} dataKey="amountPaise" nameKey="name" outerRadius={85} isAnimationActive={false}>{data.allocations.map((item, index) => <Cell key={item.id} fill={colors[index % colors.length]} />)}</Pie><Tooltip {...compactTooltipProps} formatter={value => formatINR(Number(value))} /></PieChart></ResponsiveContainer>
          </div>
          <dl className="space-y-2 text-xs">{data.allocations.map((item, index) => <div key={item.id} className="flex justify-between gap-3"><dt className="flex min-w-0 items-start gap-2"><span aria-hidden="true" className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: colors[index % colors.length] }} /><span className="break-words">{item.name}</span></dt><dd className="font-medium">{formatINR(item.amountPaise)}</dd></div>)}</dl>
        </>}
      </section>
    </div>
    <section aria-label={t("Spending-limit analytics")} className={`${cardClass} mt-5`}>
      <h3 className="text-base font-semibold">{t("Spending-limit utilization")}</h3>
      {data.spendingLimits.length === 0 ? <p className="py-10 text-sm text-muted">{t("No spending limits yet. Create one to track utilization.")}</p> : <>
        <div role="img" aria-label={t("Bar chart of spending-limit utilization")} className="mt-5 min-w-0" style={{ height: Math.max(220, data.spendingLimits.length * 48) }}>
          <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 220 }}>
            <BarChart layout="vertical" data={data.spendingLimits} margin={{ top: 5, bottom: 5, right: 20, left: 0 }}>
              <CartesianGrid stroke="var(--border)" horizontal={false} />
              <XAxis type="number" tickFormatter={value => `${value}%`} domain={[0, Math.max(100, ...data.spendingLimits.map(item => Math.ceil(item.percentage)))]} tick={{ fontSize: 10 }} />
              <YAxis type="category" dataKey="id" width={95} tickFormatter={id => { const name = data.spendingLimits.find(item => item.id === id)!.name; return name.length > 13 ? `${name.slice(0, 12)}…` : name }} tick={{ fontSize: 10 }} />
              <Tooltip {...compactTooltipProps} formatter={value => [percent(Number(value)), 'Utilization']} labelFormatter={id => data.spendingLimits.find(item => item.id === id)?.name ?? String(id)} />
              <Bar dataKey="percentage" maxBarSize={22} radius={[0, 6, 6, 0]} isAnimationActive={false}>{data.spendingLimits.map(item => <Cell key={item.id} fill={item.status === 'exceeded-limit' ? 'var(--error)' : 'var(--primary)'} />)}</Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <ul className="mt-4 divide-y divide-line">{data.spendingLimits.map(item => <li key={item.id} className="py-3 text-xs leading-5"><p className="break-words font-semibold">{item.name} · {goalStatusLabels[item.status]}</p><p className="text-muted">{percent(item.percentage)}{t(" utilized · ")}{formatINR(item.remainingPaise)}{t(" remaining")}{item.excessPaise > 0 && ` · ${formatINR(item.excessPaise)} over limit`}</p></li>)}</ul>
      </>}
    </section>
  </section>
}
