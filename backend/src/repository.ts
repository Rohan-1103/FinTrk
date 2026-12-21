import type { TransactionDatabase } from './database.ts'
import type { LedgerSettings } from '@fintrk/transactions/ledger'

// SQLite is synchronous; cloud calls are asynchronous. Routes await either implementation.
export type Repository = {
  [Key in keyof TransactionDatabase]: (...args: Parameters<TransactionDatabase[Key]>) => ReturnType<TransactionDatabase[Key]> | Promise<ReturnType<TransactionDatabase[Key]>>
} & {
  readonly storageMode?: 'sqlite' | 'supabase'
  forAccount?: (userId: string,accessToken: string) => Repository
  getLedgerSettings?: (owner:string) => Promise<LedgerSettings|null>
  configureLedgerSettings?: (owner:string,settings:LedgerSettings) => Promise<LedgerSettings>
}
export class DatabaseUnavailable extends Error {
  constructor() { super('Cloud storage is unavailable. Check the Supabase configuration, migrations and connection. SQLite has not been used.') }
}
export class DatabaseInvalid extends Error {}
