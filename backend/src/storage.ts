import { openDatabase } from './database.ts'
import { openCloudDatabase } from './cloudDatabase.ts'
import type { ServerConfig } from './config.ts'
import type { Repository } from './repository.ts'
import { createAuthProvider } from './authentication.ts'
import { guestAccessToken } from './cloudDatabase.ts'

export function createStorage(config: ServerConfig, sqlitePath = config.DATABASE_PATH): Repository {
  return config.storageMode === 'supabase' ? openCloudDatabase(config) : openDatabase(sqlitePath)
}
export async function verifyStorage(config: ServerConfig, repository: Repository) {
  // Checks credentials, accepted guest JWTs and the migration, without creating records.
  if (config.storageMode === 'supabase') await repository.hasGuest('0'.repeat(64))
  if (config.authEnabled) await createAuthProvider(config).active(guestAccessToken('0'.repeat(64),config.SUPABASE_JWT_SECRET!))
}
