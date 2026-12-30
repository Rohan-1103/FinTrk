import type { TransactionDatabase } from './database.ts'
import type { LedgerSettings } from '@fintrk/transactions/ledger'
import type { Transaction } from '@fintrk/transactions'

export type ManualLedgerChange =
  | { create: Transaction }
  | { id: string; patch: Partial<Omit<Transaction, 'id' | 'source' | 'refundOf' | 'splitGroupId' | 'deletedAt'>> }

// SQLite is synchronous; cloud calls are asynchronous. Routes await either implementation.
export type Repository = {
  [Key in keyof TransactionDatabase]: (...args: Parameters<TransactionDatabase[Key]>) => ReturnType<TransactionDatabase[Key]> | Promise<ReturnType<TransactionDatabase[Key]>>
} & {
  readonly storageMode?: 'sqlite' | 'supabase'
  forAccount?: (userId: string,accessToken: string,sessionId?: string) => Repository
  getLedgerSettings?: (owner:string) => Promise<LedgerSettings|null>
  configureLedgerSettings?: (owner:string,settings:LedgerSettings) => Promise<LedgerSettings>
  manualLedgerTransactions?: (owner: string, change?: ManualLedgerChange) => Promise<Transaction[]>
}
export class DatabaseUnavailable extends Error {
  constructor() { super('Cloud storage is unavailable. Check the Supabase configuration, migrations and connection. SQLite has not been used.') }
}
export class DatabaseInvalid extends Error {}
export class DatabaseSessionChanged extends Error {}
