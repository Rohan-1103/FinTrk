import { useCallback, useState } from 'react'
import { AudioLines } from 'lucide-react'
import { Outlet } from 'react-router-dom'
import AssistantDialog from './AssistantDialog'
import BottomNavigation from './BottomNavigation'

export type AssistantContext = { openAssistant: () => void }

export default function ApplicationLayout() {
  const [assistantOpen, setAssistantOpen] = useState(false)
  const openAssistant = useCallback(() => setAssistantOpen(true), [])
  const closeAssistant = useCallback(() => setAssistantOpen(false), [])

  return (
    <>
      <div inert={assistantOpen}>
        <div className="application-content mx-auto max-w-6xl px-5 sm:px-8 lg:px-12">
          <header className="flex items-center justify-between gap-4 border-b border-line py-6">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 items-center justify-center rounded-control bg-primary text-white">
                <AudioLines size={21} aria-hidden="true" />
              </span>
              <span className="text-xl font-bold tracking-tight">FinTrk</span>
            </div>
            <span className="rounded-control border border-line px-3 py-1.5 text-xs font-medium text-muted">Web prototype</span>
          </header>
          <Outlet context={{ openAssistant } satisfies AssistantContext} />
          <footer className="border-t border-line py-5 text-xs leading-5 text-muted">FinTrk · Built for everyday money moments.</footer>
        </div>
        <BottomNavigation onOpenAssistant={openAssistant} />
      </div>
      {assistantOpen && <AssistantDialog onClose={closeAssistant} />}
    </>
  )
}
