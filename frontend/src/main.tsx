import {refreshAuthentication} from './authentication'
import {profileIsLoading,refreshPreferences} from './preferences'
import {applyAppearance} from './Appearance'
import {registerPwa} from './pwa'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

await refreshAuthentication()
if(profileIsLoading())await refreshPreferences().catch(()=>undefined)
applyAppearance()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if(import.meta.env.PROD)void registerPwa()
