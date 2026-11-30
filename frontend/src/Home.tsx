import { useOutletContext } from 'react-router-dom'
import { ArrowUpRight, Coffee, IndianRupee, Mic, ShoppingBasket, Smartphone, TrainFront } from 'lucide-react'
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
            <IndianRupee size={15} aria-hidden="true" /> Made for everyday India
          </p>
          <h1 id="home-title" className="text-4xl font-semibold leading-[1.12] tracking-[-0.045em] sm:text-6xl">Your money. Your voice.</h1>
          <p className="mt-5 text-base leading-7 text-muted sm:text-lg">A voice-first personal finance assistant built for India.</p>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted">An easier way to keep up with everyday spending, envisioned around the way you naturally speak.</p>
        </section>

        <div className="mt-10 grid gap-5 lg:grid-cols-[1.08fr_1fr]">
          <section aria-labelledby="wake-word-title" className="flex flex-col rounded-card bg-primary p-6 text-white sm:p-8">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-xs font-medium text-white/85"><Smartphone size={16} aria-hidden="true" /> The Android vision</span>
              <span className="rounded-control border border-white/25 px-2.5 py-1 text-[11px] font-medium">Planned feature</span>
            </div>
            <div aria-hidden="true" className="my-8 flex h-16 items-center justify-center gap-1.5">
              {[12, 22, 16, 34, 48, 28, 62, 42, 24, 52, 36, 18, 30, 16, 10].map((height, index) => (
                <span key={index} className="w-1.5 rounded-full bg-secondary/75" style={{ height }} />
              ))}
            </div>
            <h2 id="wake-word-title" className="text-3xl font-semibold tracking-tight">“Hey FinTrack”</h2>
            <p className="mt-3 text-sm leading-6 text-white/85">The idea: say the wake word, then log an expense. A future native Android app would listen for “Hey FinTrack” in the background, so you could capture spending without opening the app.</p>
            <div className="mt-6 flex items-start gap-2.5 border-t border-white/20 pt-5 text-xs leading-5 text-white/85">
              <Smartphone className="mt-0.5 shrink-0" size={16} aria-hidden="true" />
              <p>Future Android capability. Background wake-word detection is not available in this web prototype.</p>
            </div>
          </section>

          <section aria-labelledby="examples-title" className="rounded-card border border-line bg-surface p-6 sm:p-8">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Small spends. Simple words.</p>
            <h2 id="examples-title" className="mt-2 text-xl font-semibold tracking-tight">A little less typing.</h2>
            <p className="mt-2 text-sm leading-6 text-muted">Example voice commands for daily expenses:</p>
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
            <p className="text-xs leading-5 text-muted">Illustrative examples only. No expenses are being recorded.</p>
          </section>
        </div>

        <section aria-labelledby="try-title" className="mt-5 rounded-card border border-line bg-secondary/50 p-6 sm:p-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 id="try-title" className="text-lg font-semibold tracking-tight">Your next expense starts with a word.</h2>
              <p className="mt-1.5 text-sm leading-6 text-muted">Record, review and confirm your transactions. You stay in control of what gets saved.</p>
            </div>
            <button type="button" aria-haspopup="dialog" onClick={openAssistant} className="flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-control bg-primary px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-primary/90">
              <Mic size={18} aria-hidden="true" /> Try speaking <ArrowUpRight size={16} aria-hidden="true" />
            </button>
          </div>
        </section>
        <FinancialDashboard />
      </main>
  )
}
