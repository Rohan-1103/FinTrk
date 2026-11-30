import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { transactionApi, transactionRequest, guestDataApi, guestDataRequest, withTransactionApi,authenticationApi,authenticationRequest } from './transactionApi'
import { refreshTransactions } from '../transactionStorage'
import { refreshGoals } from '../goalStorage'
import { refreshPreferences } from '../preferences'
import { refreshAuthentication } from '../authentication'

// jsdom has no layout engine; charts use their initial dimensions in component tests.
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

afterEach(cleanup)
beforeEach(async () => {
  localStorage.clear()
  transactionApi.records = []; transactionApi.failReads = false; transactionApi.failWrites = false; transactionApi.requests.clear(); transactionRequest.mockClear()
  guestDataApi.goals = { goals: [],contributions: [] }; guestDataApi.profile = { displayName: '',voiceLanguage: 'Automatic' }
  guestDataApi.failGoalReads = false; guestDataApi.failGoalWrites = false; guestDataApi.failProfileReads = false; guestDataApi.failProfileWrites = false; guestDataApi.failReset = false; guestDataRequest.mockClear()
  authenticationApi.enabled = false; authenticationApi.user = null; authenticationApi.canMigrateGuest = false; authenticationApi.fail = false; authenticationApi.failDelete = false; authenticationApi.guest = null; authenticationApi.account = null; authenticationRequest.mockClear()
  vi.stubGlobal('fetch', withTransactionApi(vi.fn(async () => new Response(JSON.stringify({ configured: false })))))
  await refreshAuthentication()
  await refreshTransactions()
  await refreshGoals()
  await refreshPreferences()
})
