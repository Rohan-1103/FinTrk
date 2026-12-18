import {t} from './i18n'
import { useOutletContext } from 'react-router-dom'
import { ArrowUpRight, Coffee, IndianRupee, Mic, ShoppingBasket, TrainFront } from 'lucide-react'
import type { AssistantContext } from './ApplicationLayout'
import FinancialDashboard from './FinancialDashboard'

const examples = [
  { icon: Coffee, command: 'Spent 80 rupees on chai and snacks.', category: 'The little everyday things' },
  { icon: TrainFront, command: 'Paid 150 rupees for an auto ride.', category: 'Getting from A to B' },
  { icon: ShoppingBasket, command: 'Spent 650 rupees on groceries.', category: 'Keeping the kitchen stocked' },
]

export default function Home() {
  const { openAssistant } = useOutletContext<AssistantContext>()

  return (
      <main className="pb-10 pt-12 sm:pt-16">
        <section aria-labelledby="home-title" className="max-w-2xl">
          <p className="mb-4 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">
            <IndianRupee size={15} aria-hidden="true" />{t(" Made for everyday India")}</p>
          <h1 id="home-title" className="text-4xl font-semibold leading-[1.12] tracking-[-0.045em] sm:text-6xl">{t("Your money. Your voice.")}</h1>
          <p className="mt-5 text-base leading-7 text-muted sm:text-lg">{t("A voice-first personal finance assistant built for India.")}</p>

        </section>

        <div className="mt-8">
          <section aria-labelledby="examples-title" className="rounded-card border border-line bg-surface p-6 sm:p-8">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{t("Small spends. Simple words.")}</p>
            <h2 id="examples-title" className="mt-2 text-xl font-semibold tracking-tight">{t("A little less typing.")}</h2>
            <p className="mt-2 text-sm leading-6 text-muted">{t("Example voice commands for daily expenses:")}</p>
            <ul className="mt-4 divide-y divide-line">
              {examples.map(({ icon: Icon, command, category }) => (
                <li key={command} className="flex items-start gap-3 py-4">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-secondary text-primary"><Icon size={18} aria-hidden="true" /></span>
                  <div>
                    <p className="text-sm font-medium leading-6">“{command}”</p>
                    <p className="mt-0.5 text-xs leading-5 text-muted">{category}</p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-xs leading-5 text-muted">{t("Illustrative examples only. No expenses are being recorded.")}</p>
          </section>
        </div>

        <section aria-labelledby="try-title" className="mt-5 rounded-card border border-line bg-secondary/50 p-6 sm:p-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 id="try-title" className="text-lg font-semibold tracking-tight">{t("Your next expense starts with a word.")}</h2>
          <p className="mt-1.5 text-sm leading-6 text-ink">{t("Record, review and confirm your transactions. You stay in control of what gets saved.")}</p>
            </div>
            <button type="button" aria-haspopup="dialog" onClick={openAssistant} className="flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-control bg-primary px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-primary/90">
              <Mic size={18} aria-hidden="true" />{t(" Try speaking ")}<ArrowUpRight size={16} aria-hidden="true" />
            </button>
          </div>
        </section>
        <FinancialDashboard />
      </main>
  )
}
