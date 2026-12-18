import { expect, test, vi } from 'vitest'
import { readConfig } from './config.ts'
import { createGroqTranscriber } from './transcription.ts'
import {readFileSync} from 'node:fs'
import type {SpeechRecognitionProvider} from './aiProviders.ts'
import {AIUsage} from './aiUsage.ts'
import {openDatabase} from './database.ts'

const mocks = vi.hoisted(() => ({ create: vi.fn(), options: vi.fn(), file: vi.fn() }))
vi.mock('groq-sdk', () => ({
  default: class {
    audio = { transcriptions: { create: mocks.create } }
    constructor(options: unknown) { mocks.options(options) }
  },
  toFile: mocks.file,
}))

test('sends configured multilingual model, auto-detects language and uses a bounded timeout without retries', async () => {
  mocks.create.mockResolvedValue({ text: 'चाय पर चालीस रुपये' })
  mocks.file.mockResolvedValue('mock-file')
  const transcribe = createGroqTranscriber(readConfig({ GROQ_API_KEY: 'test-only-key', GROQ_TRANSCRIPTION_MODEL: 'whisper-large-v3' }))
  const signal = new AbortController().signal
  const buffer = Buffer.alloc(16044)
  buffer.write('RIFF');buffer.writeUInt32LE(16036,4);buffer.write('WAVEfmt ',8);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(8000,24);buffer.writeUInt32LE(16000,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(16000,40)
  await expect(transcribe(buffer, 'audio/wav', 'wav', signal)).resolves.toBe('चाय पर चालीस रुपये')
  expect(mocks.options).toHaveBeenCalledWith({ apiKey: 'test-only-key', timeout: 30000, maxRetries: 0, logLevel:'off' })
  expect(mocks.file).toHaveBeenCalledWith(buffer, 'recording.wav', { type: 'audio/wav' })
  expect(mocks.create).toHaveBeenCalledWith({ file: 'mock-file', model: 'whisper-large-v3', response_format: 'verbose_json', temperature: 0 }, { signal,timeout:12000 })
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('language')
})

test('missing credentials do not instantiate a Groq client', async () => {
  mocks.options.mockClear()
  const transcribe = createGroqTranscriber(readConfig({}))
  expect(mocks.options).not.toHaveBeenCalled()
  await expect(transcribe(Buffer.alloc(0), 'audio/webm', 'webm', new AbortController().signal)).rejects.toThrow('not configured')
})
test('production adapters suppress SDK request logging even if GROQ_LOG requests debug output',()=>{
 vi.stubEnv('GROQ_LOG','debug')
 try{mocks.options.mockClear();createGroqTranscriber(readConfig({GROQ_API_KEY:'test-only-key'}));expect(mocks.options).toHaveBeenLastCalledWith(expect.objectContaining({logLevel:'off'}))}finally{vi.unstubAllEnvs()}
})

const recording=()=>readFileSync(new URL('../evaluation/spec35-audio/en-IN-clean.wav',import.meta.url))
test.each([['English','en'],['Hindi','hi'],['Hinglish',undefined],['Marathi','mr'],['Gujarati','gu'],['Bengali','bn']] as const)('maps %s at the actual speech adapter without forcing a different language',async(language,code)=>{
 const call=vi.fn().mockResolvedValue({data:{text:'synthetic transcript',duration:3}})
 const provider:SpeechRecognitionProvider={transcribe:call}
 await expect(createGroqTranscriber(readConfig({GROQ_API_KEY:'test-only-key'}),provider)(recording(),'audio/wav','wav',new AbortController().signal,language)).resolves.toBe('synthetic transcript')
 expect(call.mock.calls[0][0].language).toBe(code)
})
test('validates duration server-side before invoking a speech provider',async()=>{
 const call=vi.fn(),transcribe=createGroqTranscriber(readConfig({GROQ_API_KEY:'test-only-key'}),{transcribe:call})
 await expect(transcribe(Buffer.from('invalid'),'audio/webm','webm',new AbortController().signal)).rejects.toThrow(/readable duration/)
 const audio=Buffer.alloc(121*16000+44)
 audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8);audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);audio.writeUInt32LE(8000,24);audio.writeUInt32LE(16000,28);audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(audio.length-44,40)
 await expect(transcribe(audio,'audio/wav','wav',new AbortController().signal)).rejects.toThrow(/two minutes/)
 expect(call).not.toHaveBeenCalled()
})
test('streaming WebM without a declared container duration remains supported',async()=>{
 const audio=readFileSync(new URL('../evaluation/spec35-audio/streaming-container.webm',import.meta.url))
 const call=vi.fn().mockResolvedValue({data:{text:'synthetic transcript',duration:3}})
 await expect(createGroqTranscriber(readConfig({GROQ_API_KEY:'test-only-key'}),{transcribe:call})(audio,'audio/webm','webm',new AbortController().signal)).resolves.toBe('synthetic transcript')
 expect(call).toHaveBeenCalledTimes(1)
})
test('speech fallback is bounded, shares quota, and records duration without retaining audio',async()=>{
 const db=openDatabase(':memory:'),config=readConfig({GROQ_API_KEY:'test-only-key'}),usage=new AIUsage(db,config)
 const call=vi.fn().mockRejectedValueOnce(Object.assign(new Error('unavailable'),{status:404})).mockResolvedValueOnce({data:{text:'synthetic transcript',duration:3}})
 try{
  await usage.run('owner',()=>createGroqTranscriber(config,{transcribe:call})(recording(),'audio/wav','wav',new AbortController().signal))
  expect(call.mock.calls.map(args=>args[0].model)).toEqual(['whisper-large-v3-turbo','whisper-large-v3'])
  expect((await usage.summary('owner')).user).toMatchObject({speechRequests:2,audioSeconds:3,failures:1})
  expect(JSON.stringify(db.readAIUsage())).not.toContain('synthetic transcript')
 }finally{db.close()}
})
test.each([401,403,429])('speech status %s never rotates to another model',async status=>{
 const call=vi.fn().mockRejectedValue(Object.assign(new Error('provider rejected'),{status}))
 await expect(createGroqTranscriber(readConfig({GROQ_API_KEY:'test-only-key'}),{transcribe:call})(recording(),'audio/wav','wav',new AbortController().signal)).rejects.toThrow()
 expect(call).toHaveBeenCalledTimes(1)
})
