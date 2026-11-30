import { createApp } from './app.ts'
import { createStorage, verifyStorage } from './storage.ts'
import { readConfig } from './config.ts'

const config = readConfig()
const database = createStorage(config)
try { await verifyStorage(config, database) }
catch { console.error('Unable to verify cloud storage. Check Supabase credentials and migrations. SQLite has not been used.'); process.exit(1) }
const app = createApp(config, undefined, undefined, undefined, database)
const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`FinTrk (${config.storageMode}) listening at http://${config.HOST}:${config.PORT}`)
})
server.requestTimeout = 30_000
server.headersTimeout = 10_000
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close(() => { database.close(); process.exit(0) }))

server.on('error', () => {
  console.error('Unable to start FinTrk API. Check that the configured port is available.')
  process.exitCode = 1
})
