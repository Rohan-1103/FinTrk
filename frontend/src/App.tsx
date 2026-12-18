import ReportsPage from './ReportsPage'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import ApplicationLayout from './ApplicationLayout'
import Home from './Home'
import InsightsPage from './InsightsPage'
import TransactionsPage from './TransactionsPage'
import GoalsPage from './GoalsPage'
import ProfilePage from './ProfilePage'
import Appearance from './Appearance'
import {usePersonalization} from './preferences'
import { useEffect } from 'react'
import { useAuthentication,refreshAuthentication } from './authentication'

export function ApplicationRoutes() {
  usePersonalization()
  const authentication = useAuthentication()
  useEffect(() => {
    const refresh = () => { void refreshAuthentication() }
    // main.tsx verifies the session before rendering. Keep focus revalidation
    // without repeating that completed request on the initial mount.
    if(!authentication.initialized)refresh(); window.addEventListener('focus',refresh)
    return () => window.removeEventListener('focus',refresh)
  },[])
  return (
    <><Appearance /><Routes key={authentication.epoch}>
      <Route element={<ApplicationLayout />}>
        <Route index element={<Home />} />
        <Route path="insights" element={<InsightsPage />} />
        <Route path="transactions" element={<TransactionsPage />} />
        <Route path="goals" element={<GoalsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="reports" element={<ReportsPage />} />
      </Route>
    </Routes></>
  )
}

export default function App() {
  return <BrowserRouter><ApplicationRoutes /></BrowserRouter>
}
