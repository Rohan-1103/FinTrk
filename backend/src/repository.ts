import type { TransactionDatabase } from './database.ts'

// SQLite is synchronous; cloud calls are asynchronous. Routes await either implementation.
export type Repository = {
  [Key in keyof TransactionDatabase]: (...args: Parameters<TransactionDatabase[Key]>) => ReturnType<TransactionDatabase[Key]> | Promise<ReturnType<TransactionDatabase[Key]>>
} & { readonly storageMode?: 'sqlite' | 'supabase'; forAccount?: (userId: string,accessToken: string) => Repository }
export class DatabaseUnavailable extends Error {
  constructor() { super('Cloud storage is unavailable. Check the Supabase configuration, migrations and connection. SQLite has not been used.') }
}
export class DatabaseInvalid extends Error {}
