import { useEffect } from 'react'
import { loadAppearance, subscribeToAppearance } from './preferences'

export default function Appearance() {
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const apply = () => {
      let appearance = 'system'
      try { appearance = loadAppearance() } catch { /* Use system appearance if storage is unavailable. */ }
      const theme = appearance === 'system' ? media?.matches ? 'dark' : 'light' : appearance
      document.documentElement.dataset.theme = theme
      document.documentElement.style.colorScheme = theme
    }
    apply()
    const unsubscribe = subscribeToAppearance(apply)
    media?.addEventListener('change', apply)
    return () => { unsubscribe(); media?.removeEventListener('change', apply) }
  }, [])
  return null
}
