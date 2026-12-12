import { useEffect } from 'react'
import { loadAppearance, subscribeToAppearance } from './preferences'

export function applyAppearance(){
  let appearance='system';try{appearance=loadAppearance()}catch{/* Browser storage can be unavailable. */}
  const theme=appearance==='system'?(window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light'):appearance
  document.documentElement.dataset.theme=theme;document.documentElement.style.colorScheme=theme;document.documentElement.style.backgroundColor='var(--background)'
}

export default function Appearance() {
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const apply=applyAppearance
    apply()
    const unsubscribe = subscribeToAppearance(apply)
    media?.addEventListener('change', apply)
    return () => { unsubscribe(); media?.removeEventListener('change', apply) }
  }, [])
  return null
}
