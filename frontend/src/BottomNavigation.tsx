import {t} from './i18n'
import { ArrowLeftRight, House, Mic, Target, UserRound } from 'lucide-react'
import { NavLink } from 'react-router-dom'

const destinations = [
  { to: '/', label: 'Home', icon: House },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/goals', label: 'Goals', icon: Target },
  { to: '/profile', label: 'Profile', icon: UserRound },
]

export default function BottomNavigation({ onOpenAssistant }: { onOpenAssistant: () => void }) {
  const links = destinations.map(({ to, label, icon: Icon }) => (
    <NavLink key={to} to={to} end className={({ isActive }) => `flex min-h-16 flex-col items-center justify-center gap-1 rounded-control px-1 text-[10px] font-medium transition-colors sm:text-xs ${isActive ? 'bg-secondary text-primary' : 'text-muted hover:bg-secondary/50 hover:text-primary'}`}>
      <Icon size={21} aria-hidden="true" />
      <span>{t(label)}</span>
    </NavLink>
  ))

  return (
    <nav aria-label={t("Main navigation")} className="bottom-navigation fixed inset-x-0 bottom-0 z-20 border-t border-line bg-background">
      <div className="mx-auto grid max-w-2xl grid-cols-5 items-center gap-1 px-2 pt-2">
        {links.slice(0, 2)}
        <button type="button" aria-label={t("Microphone: open assistant")} aria-haspopup="dialog" onClick={onOpenAssistant} className="mx-auto flex size-14 items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-primary/90">
          <Mic size={25} aria-hidden="true" />
        </button>
        {links.slice(2)}
      </div>
    </nav>
  )
}
