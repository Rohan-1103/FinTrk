import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function temporaryDatabase() {
  await mkdir(resolve('.cache'), { recursive: true })
  return mkdtemp(resolve('.cache/e2e-'))
}

// Runs the real production entry point, never backend/.env or live credentials.
export async function startServer(directory, port) {
  const child = spawn(process.execPath, ['backend/dist/server.js'], {
    cwd: resolve('.'),
    env: {
      ...process.env, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1', TRUST_PROXY: '0',
      DATABASE_PATH: join(directory, 'regression.sqlite'),
      GROQ_API_KEY: '', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', SUPABASE_JWT_SECRET: '', SUPABASE_SERVICE_ROLE_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let output = ''
  child.stdout.on('data', data => { output = (output + data).slice(-4000) })
  child.stderr.on('data', data => { output = (output + data).slice(-4000) })
  let exited = false
  const closed = new Promise(resolve => child.once('exit', () => { exited = true; resolve() }))
  async function stop() { if (!exited) child.kill('SIGTERM'); await closed }
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (exited) throw new Error(`Production server exited: ${output}`)
      try {
        const result = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) })
        if (result.ok) return { stop }
      } catch { /* Wait only for this isolated server's startup. */ }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error(`Production server startup timed out: ${output}`)
  } catch (error) { await stop(); throw error }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const directory = await temporaryDatabase()
  const server = await startServer(directory, 4173)
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
    await server.stop()
    await rm(directory, { recursive: true, force: true })
    process.exit(0)
  })
}
