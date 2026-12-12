import request from 'supertest'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, createApp } from './app.ts'
import { readConfig } from './config.ts'

test('GET /api/health returns JSON indicating a healthy server', async () => {
  const response = await request(app).get('/api/health').expect(200).expect('Content-Type', /json/)
  expect(response.body).toEqual({ status: 'ok' })
})

test('unimplemented API endpoints return 404', async () => {
  await request(app).get('/api/accounts').expect(404)
})

test.each([undefined, 'server-only-test-key'])('AI status reports configuration without exposing credentials or contacting the provider', async key => {
  const server = createApp(readConfig({ GROQ_API_KEY: key }))
  const response = await request(server).get('/api/assistant/status').expect(200)
  expect(response.body).toEqual({ configured: Boolean(key) })
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.text).not.toContain('server-only-test-key')
})

let frontend: string
beforeAll(async () => {
  frontend = await mkdtemp(join(tmpdir(), 'fintrk-spa-'))
  await mkdir(join(frontend, 'assets'))
  await writeFile(join(frontend, 'index.html'), '<!doctype html><div id="root">FinTrk production shell</div>')
  await writeFile(join(frontend, 'assets', 'app.js'), 'console.log("FinTrk")')
  await writeFile(join(frontend,'offline-worker.js'),'self.addEventListener("fetch",()=>{})')
  await writeFile(join(frontend,'manifest.webmanifest'),JSON.stringify({name:'FinTrk',display:'standalone'}))
  await writeFile(join(frontend,'offline.html'),'<!doctype html><h1>You are offline</h1>')
})
afterAll(async () => { await rm(frontend, { recursive: true, force: true }) })

test('serves compiled assets and the SPA on direct navigation to every application route', async () => {
  const server = createApp(readConfig({}), undefined, undefined, undefined, undefined, undefined, frontend)
  for (const route of ['/', '/transactions', '/goals', '/profile', '/insights']) {
    const response = await request(server).get(route).set('Accept', 'text/html').expect(200).expect('Content-Type', /html/)
    expect(response.text).toContain('FinTrk production shell')
  }
  const asset = await request(server).get('/assets/app.js').expect(200).expect('Content-Type', /javascript/)
  expect(asset.text).toContain('console.log')
  await request(server).head('/profile').set('Accept', 'text/html').expect(200)
})

test('SPA serving does not mask missing API endpoints, assets or non-HTML requests', async () => {
  const server = createApp(readConfig({}), undefined, undefined, undefined, undefined, undefined, frontend)
  const missingApi = await request(server).get('/api/not-implemented').set('Accept', 'text/html').expect(404)
  expect(missingApi.headers['content-type']).toMatch(/json/)
  for (const route of ['/assets/missing.js', '/.env']) {
    const response = await request(server).get(route).expect(404)
    expect(response.text).not.toContain('FinTrk production shell')
  }
  await request(server).get('/profile').set('Accept', 'application/json').expect(404)
  await request(server).post('/profile').expect(404)
})

test('SPEC 33 worker, manifest and offline page revalidate so deployment updates are discoverable',async()=>{
 const server=createApp(readConfig({}),undefined,undefined,undefined,undefined,undefined,frontend)
 await request(server).get('/offline-worker.js').expect(200).expect('Cache-Control','no-cache').expect('Content-Type',/javascript/)
 await request(server).get('/manifest.webmanifest').expect(200).expect('Cache-Control','no-cache').expect('Content-Type',/manifest\+json/)
 await request(server).get('/offline.html').expect(200).expect('Cache-Control','no-cache').expect('Content-Type',/html/)
})

test('packaged app keeps local guest access and supported text interpretation without credentials', async () => {
  const server = createApp(readConfig({}), undefined, undefined, undefined, undefined, undefined, frontend)
  const guest = request.agent(server)
  const session = await guest.get('/api/auth/session').expect(200)
  expect(session.body).toMatchObject({ enabled: false, user: null })
  await guest.get('/api/transactions').expect(200)
  const result = await guest.post('/api/assistant/interpret').send({ text: 'spent 40 on tea', source: 'manual' }).expect(200)
  expect(result.body).toMatchObject({ mode: 'parser', proposals: [{ amountPaise: 4000 }] })
  const speech = await guest.post('/api/voice/transcribe').expect(503)
  expect(speech.body.error).toContain('type your command instead')
})

test('trusted HTTPS proxy permits same-origin requests and issues secure HttpOnly guest cookies', async () => {
  const server = createApp(readConfig({ TRUST_PROXY: '1' }))
  const response = await request(server).get('/api/transactions')
    .set('Host', 'fintrk.example').set('Origin', 'https://fintrk.example').set('X-Forwarded-Proto', 'https').expect(200)
  expect(response.headers['set-cookie'][0]).toMatch(/HttpOnly/)
  expect(response.headers['set-cookie'][0]).toMatch(/; Secure/)
  expect(response.headers['set-cookie'][0]).toMatch(/SameSite=Strict/)
  await request(server).post('/api/auth/code').set('Host', 'fintrk.example').set('Origin', 'https://fintrk.example')
    .set('X-Forwarded-Proto', 'https').send({ email: 'test@example.com' }).expect(503)
  await request(server).get('/api/transactions').set('Host', 'fintrk.example').set('Origin', 'https://other.example')
    .set('X-Forwarded-Proto', 'https').expect(403)
})

test('direct hosting does not trust a forged forwarded protocol', async () => {
  const server = createApp(readConfig({}))
  await request(server).get('/api/transactions').set('Host', 'fintrk.example').set('Origin', 'https://fintrk.example')
    .set('X-Forwarded-Proto', 'https').expect(403)
  const response = await request(server).get('/api/transactions').set('X-Forwarded-Proto', 'https').expect(200)
  expect(response.headers['set-cookie'][0]).not.toMatch(/; Secure/)
})
