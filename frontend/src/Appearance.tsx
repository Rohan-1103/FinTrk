import { useEffect } from 'react'
import { getPersonalization,loadAppearance, subscribeToAppearance } from './preferences'

export function applyAppearance(){
  let appearance='system';try{appearance=loadAppearance()}catch{/* Browser storage can be unavailable. */}
  const theme=appearance==='system'?(window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light'):appearance
  document.documentElement.dataset.theme=theme;document.documentElement.style.colorScheme=theme;document.documentElement.style.backgroundColor='var(--background)'
  const preferences=getPersonalization(),root=document.documentElement
  root.lang=preferences.interfaceLanguage
  root.style.fontSize=preferences.textSize==='large'?'112.5%':preferences.textSize==='extra-large'?'125%':'100%'
  root.dataset.motion=preferences.reducedMotion
  root.dataset.textSize=preferences.textSize
  root.dataset.contrast=preferences.highContrast?'high':'normal'
  root.style.setProperty('--chart-font-size',preferences.textSize==='standard'?'11px':preferences.textSize==='large'?'13px':'14px')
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
