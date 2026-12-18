import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import {t} from './i18n'
import {getPersonalization} from './preferences'

function focusableControls(panel: HTMLElement | null) {
  return Array.from(panel?.querySelectorAll<HTMLElement>('*') ?? []).filter(element =>
    element.matches('button, input, select, textarea, a[href], [tabindex="0"]') && !element.matches(':disabled'),
  )
}

export default function Modal({ title, onClose, children, closeLabel, descriptionId, minimized = false }: { title: string; onClose: () => void; children: ReactNode; closeLabel?: string; descriptionId?: string; minimized?:boolean }) {
  const titleId = useId()
  const overlay = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)

  useEffect(() => {
    if(minimized)return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const siblings = Array.from(document.body.children).filter((element): element is HTMLElement => element instanceof HTMLElement && element !== overlay.current)
    const previousInert = siblings.map(element => element.inert)
    const previousOverflow = document.body.style.overflow
    siblings.forEach(element => { element.inert = true })
    document.body.style.overflow = 'hidden'
    focusableControls(panel.current)[0]?.focus()

    return () => {
      siblings.forEach((element, index) => { element.inert = previousInert[index] })
      document.body.style.overflow = previousOverflow
      if (trigger?.isConnected) trigger.focus()
    }
  }, [onClose,minimized])

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
    if (event.key === 'Tab') {
      const items = focusableControls(panel.current)
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
  }

  return createPortal(
    <div ref={overlay} hidden={minimized} style={minimized?{display:'none'}:undefined} aria-hidden={minimized || undefined} className="fixed inset-0 z-30 flex items-center justify-center bg-ink/40 p-4">
      <section ref={panel} onKeyDown={handleKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} className="relative max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-card border border-line bg-background p-5 sm:p-7">
        <button type="button" aria-label={closeLabel ?? (getPersonalization().interfaceLanguage==='en'?`Close ${title.toLowerCase()}`:t('Close')+' '+t(title))} onClick={onClose} className="absolute right-2 top-2 flex size-11 items-center justify-center rounded-control text-muted hover:bg-secondary"><X size={20} aria-hidden="true" /></button>
        <h2 id={titleId} className="mb-6 pr-9 text-xl font-semibold">{t(title)}</h2>
        {children}
      </section>
    </div>, document.body,
  )
}
