import { expect, test, vi } from 'vitest'
import { readConfig } from './config.ts'
import { createGroqTranscriber } from './transcription.ts'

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
  const buffer = Buffer.from('mock audio')
  await expect(transcribe(buffer, 'audio/webm', 'webm', signal)).resolves.toBe('चाय पर चालीस रुपये')
  expect(mocks.options).toHaveBeenCalledWith({ apiKey: 'test-only-key', timeout: 30000, maxRetries: 0 })
  expect(mocks.file).toHaveBeenCalledWith(buffer, 'recording.webm', { type: 'audio/webm' })
  expect(mocks.create).toHaveBeenCalledWith({ file: 'mock-file', model: 'whisper-large-v3', response_format: 'json', temperature: 0 }, { signal })
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('language')
})

test('missing credentials do not instantiate a Groq client', async () => {
  mocks.options.mockClear()
  const transcribe = createGroqTranscriber(readConfig({}))
  expect(mocks.options).not.toHaveBeenCalled()
  await expect(transcribe(Buffer.alloc(0), 'audio/webm', 'webm', new AbortController().signal)).rejects.toThrow('not configured')
})
