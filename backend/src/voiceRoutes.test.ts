import request from 'supertest'
import { expect, test, vi } from 'vitest'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { MAX_AUDIO_BYTES, MAX_CONCURRENT_TRANSCRIPTIONS } from './voiceRoutes.ts'
import type { TranscribeAudio } from './transcription.ts'
import {request as httpRequest} from 'node:http'
import {AIUnavailable} from './aiUsage.ts'

const config = readConfig({ GROQ_API_KEY: 'test-only-key' })
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)])
const attach = (app: ReturnType<typeof createApp>, bytes = webm, contentType = 'audio/webm') => request(app).post('/api/voice/transcribe').attach('audio', bytes, { filename: 'recording.webm', contentType })

test('speech quota failures identify transcription, report reset timing and release recording resources',async()=>{
 const transcribe=vi.fn<TranscribeAudio>().mockRejectedValueOnce(new AIUnavailable('hourly audio limit','speech',37)).mockResolvedValueOnce('spent 40 on tea')
 const app=createApp(config,transcribe),blocked=await attach(app).expect(429)
 expect(blocked.body).toMatchObject({stage:'transcription',retryAfterSeconds:37,code:'application_quota'})
 expect(blocked.body.error).toContain('Speech transcription');expect(blocked.headers['retry-after']).toBe('37')
 expect(transcribe.mock.calls[0][0].every(value=>value===0)).toBe(true)
 await attach(app).expect(200)
})

test.each(['English','Hindi','Hinglish','Marathi','Gujarati','Bengali'])('SPEC 34 forwards the explicit %s voice hint without translating audio',async language=>{
 const transcribe=vi.fn<TranscribeAudio>().mockResolvedValue('unchanged transcript')
 const response=await request(createApp(config,transcribe)).post('/api/voice/transcribe').set('X-FinTrk-Voice-Language',language).attach('audio',webm,{filename:'recording.webm',contentType:'audio/webm'}).expect(200)
 expect(transcribe.mock.calls[0][4]).toBe(language);expect(response.body.text).toBe('unchanged transcript')
})
test('SPEC 34 rejects an invalid voice hint before contacting a provider',async()=>{
 const transcribe=vi.fn<TranscribeAudio>()
 await request(createApp(config,transcribe)).post('/api/voice/transcribe').set('X-FinTrk-Voice-Language','unsupported').attach('audio',webm,{filename:'recording.webm',contentType:'audio/webm'}).expect(400)
 expect(transcribe).not.toHaveBeenCalled()
})

test('missing credentials return an understandable error without calling the provider', async () => {
  const transcribe = vi.fn<TranscribeAudio>()
  const response = await attach(createApp(readConfig({}), transcribe)).expect(503)
  expect(response.body.error).toMatch(/not configured.*type your command/)
  expect(transcribe).not.toHaveBeenCalled()
})

test.each([
  ['English', 'Spent forty rupees on tea'], ['Hindi', 'चाय पर चालीस रुपये खर्च किए'],
  ['Hinglish', 'Aaj chai pe forty rupees spend kiye'], ['Marathi', 'चहासाठी चाळीस रुपये खर्च केले'],
  ['Gujarati', 'ચા માટે ચાલીસ રૂપિયા ખર્ચ્યા'], ['Bengali', 'চায়ের জন্য চল্লিশ টাকা খরচ করেছি'],
])('returns the actual mocked provider transcription for %s without translating it', async (_language, text) => {
  const transcribe = vi.fn<TranscribeAudio>().mockResolvedValue(` ${text} `)
  const response = await attach(createApp(config, transcribe)).expect(200)
  expect(response.body).toEqual({ text })
  expect(response.headers['cache-control']).toBe('no-store')
  expect(transcribe).toHaveBeenCalledWith(expect.any(Buffer), 'audio/webm', 'webm', expect.any(AbortSignal))
  // The provider's input buffer is cleared after the request, including successful requests.
  expect(transcribe.mock.calls[0][0].every(byte => byte === 0)).toBe(true)
})

test.each([
  ['audio/webm', webm],
  ['audio/mp4', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A '), Buffer.alloc(16)])],
  ['audio/ogg', Buffer.concat([Buffer.from('OggS'), Buffer.alloc(20)])],
  ['audio/wav', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(16)])],
])('accepts the %s recording container', async (mime, bytes) => {
  await attach(createApp(config, vi.fn<TranscribeAudio>().mockResolvedValue('recognized speech')), bytes, mime).expect(200)
})

test('rejects missing or empty uploads without calling the provider', async () => {
  const transcribe = vi.fn<TranscribeAudio>()
  const app = createApp(config, transcribe)
  await request(app).post('/api/voice/transcribe').expect(400)
  await attach(app, Buffer.alloc(0)).expect(400)
  expect(transcribe).not.toHaveBeenCalled()
})

test('rejects unsupported MIME types and mismatched container bytes', async () => {
  const transcribe = vi.fn<TranscribeAudio>()
  const app = createApp(config, transcribe)
  await attach(app, Buffer.from('not audio'), 'text/plain').expect(415)
  await attach(app, Buffer.from('this is not an audio container')).expect(415)
  await attach(app, webm, 'audio/mp4').expect(415)
  await attach(app, Buffer.from([1, 2])).expect(415)
  expect(transcribe).not.toHaveBeenCalled()
})

test('rejects oversized files and extra multipart fields/files', async () => {
  const transcribe = vi.fn<TranscribeAudio>()
  const app = createApp(config, transcribe)
  await attach(app, Buffer.alloc(MAX_AUDIO_BYTES + 1)).expect(413)
  await request(app).post('/api/voice/transcribe').field('extra', 'value').attach('audio', webm, { filename: 'a.webm', contentType: 'audio/webm' }).expect(400)
  await request(app).post('/api/voice/transcribe').attach('wrong', webm, { filename: 'a.webm', contentType: 'audio/webm' }).expect(400)
  await request(app).post('/api/voice/transcribe').attach('audio', webm, { filename: 'a.webm', contentType: 'audio/webm' }).attach('audio', webm, { filename: 'b.webm', contentType: 'audio/webm' }).expect(400)
  expect(transcribe).not.toHaveBeenCalled()
})

test('provider failures return a safe message and clear raw audio', async () => {
  const transcribe = vi.fn<TranscribeAudio>().mockRejectedValue(new Error('private provider diagnostic'))
  const response = await attach(createApp(config, transcribe)).expect(502)
  expect(response.body.error).toMatch(/speech provider.*try again/)
  expect(JSON.stringify(response.body)).not.toContain('private provider diagnostic')
  expect(transcribe.mock.calls[0][0].every(byte => byte === 0)).toBe(true)
})

test.each(['', '  \n '])('empty transcription returns no-speech guidance instead of invented text', async text => {
  const transcribe = vi.fn<TranscribeAudio>().mockResolvedValue(text)
  const response = await attach(createApp(config, transcribe)).expect(422)
  expect(response.body.error).toMatch(/No speech was recognized/)
  expect(response.body).not.toHaveProperty('text')
  expect(transcribe.mock.calls[0][0].every(byte => byte === 0)).toBe(true)
})

test('limits concurrent in-memory uploads and releases slots after completion', async () => {
  const resolve: ((value: string) => void)[] = []
  const transcribe = vi.fn<TranscribeAudio>().mockImplementation(() => new Promise(result => resolve.push(result)))
  const app = createApp(config, transcribe)
  const pending = Array.from({ length: MAX_CONCURRENT_TRANSCRIPTIONS }, () => attach(app).then(response => response))
  try {
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(MAX_CONCURRENT_TRANSCRIPTIONS))
    await attach(app).expect(503)
  } finally {
    resolve.forEach(complete => complete('recognized speech'))
    await Promise.all(pending)
  }
  transcribe.mockResolvedValue('next recording')
  await attach(app).expect(200)
})

test('provider timeout aborts processing and clears its in-memory audio', async () => {
  const originalTimeout = globalThis.setTimeout
  const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
    originalTimeout(callback, delay === 30_000 ? 10 : delay, ...args)) as typeof setTimeout)
  const transcribe = vi.fn<TranscribeAudio>().mockImplementation((_audio, _mime, _extension, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  }))
  try {
    const response = await attach(createApp(config, transcribe)).expect(504)
    expect(response.body.error).toMatch(/timed out/)
    expect(transcribe.mock.calls[0][3].aborted).toBe(true)
    expect(transcribe.mock.calls[0][0].every(byte => byte === 0)).toBe(true)
  } finally { timeout.mockRestore() }
})
test('aborted partial multipart uploads release slots before another valid recording',async()=>{
 const transcribe=vi.fn<TranscribeAudio>().mockResolvedValue('next recording'),server=createApp(config,transcribe).listen(0,'127.0.0.1')
 await new Promise<void>(resolve=>server.once('listening',resolve))
 const address=server.address() as {port:number}
 try{
  for(let i=0;i<MAX_CONCURRENT_TRANSCRIPTIONS+1;i++)await new Promise<void>(resolve=>{
   const upload=httpRequest({hostname:'127.0.0.1',port:address.port,path:'/api/voice/transcribe',method:'POST',headers:{'Content-Type':'multipart/form-data; boundary=security-fixture','Content-Length':'99999'}})
   upload.on('error',()=>{});upload.on('close',resolve)
   upload.write('--security-fixture\r\nContent-Disposition: form-data; name="audio"; filename="partial.webm"\r\nContent-Type: audio/webm\r\n\r\n')
   setTimeout(()=>upload.destroy(),30)
  })
  await request(server).post('/api/voice/transcribe').attach('audio',webm,{filename:'recording.webm',contentType:'audio/webm'}).expect(200)
  expect(transcribe).toHaveBeenCalledTimes(1)
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
})
