import 'fake-indexeddb/auto'
import {setOfflineAccount,eraseOfflineAccount} from '../offlineStorage'
import {defaultNotificationPreferences} from '@fintrk/transactions/notifications'
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { transactionApi, transactionRequest, guestDataApi, guestDataRequest, withTransactionApi,authenticationApi,authenticationRequest,recurringApi,notificationApi,notificationRequest,reportRequest,sheetsApi,sheetsRequest } from './transactionApi'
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
  setOfflineAccount(null)
  await eraseOfflineAccount('a11ce123-1234-4234-8234-123456789abc')
  localStorage.clear()
  sheetsApi.configured=false;sheetsApi.fail=false;sheetsApi.records.clear();sheetsRequest.mockClear()
  reportRequest.mockClear()
  notificationApi.state={preferences:structuredClone(defaultNotificationPreferences),items:[]};notificationRequest.mockClear()
  recurringApi.state={rules:[],occurrences:[],hasMore:false}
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
