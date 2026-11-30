import { afterEach, expect, test, vi } from 'vitest'
import request from 'supertest'
import { app } from './app.ts'
import { readConfig } from './config.ts'

afterEach(() => vi.unstubAllEnvs())

test('startup configuration works with no credentials or environment file', async () => {
  vi.stubEnv('GROQ_API_KEY', undefined)
  vi.stubEnv('PORT', undefined)
  expect(readConfig({})).toMatchObject({ PORT: 3001, DATABASE_PATH: 'fintrk.sqlite', storageMode: 'sqlite', GROQ_TRANSCRIPTION_MODEL: 'whisper-large-v3-turbo', GROQ_INTERPRETATION_MODEL: 'qwen/qwen3.8-27b' })
  expect(readConfig({}).GROQ_API_KEY).toBeUndefined()
  const response = await request(app).get('/api/health').expect(200)
  expect(response.body).toEqual({ status: 'ok' })
})

test('a blank optional API key from .env.example is treated as absent', () => {
  expect(readConfig({ GROQ_API_KEY: '' }).GROQ_API_KEY).toBeUndefined()
  expect(readConfig({ GROQ_API_KEY: '   ' }).GROQ_API_KEY).toBeUndefined()
})

test('validates the optional port configuration', () => {
  expect(readConfig({ PORT: '3002' }).PORT).toBe(3002)
  for (const PORT of ['', '0', '-1', '65536', '3001.5', 'not-a-port']) {
    expect(() => readConfig({ PORT })).toThrow()
  }
})

test('supports a container listen address while retaining the development loopback default', () => {
  expect(readConfig({}).HOST).toBe('127.0.0.1')
  expect(readConfig({ HOST: '0.0.0.0', PORT: '3000' })).toMatchObject({ HOST: '0.0.0.0', PORT: 3000, storageMode: 'sqlite', authEnabled: false })
  expect(() => readConfig({ HOST: ' ' })).toThrow()
})

test('proxy trust is explicit and limited to one hop', () => {
  expect(readConfig({}).TRUST_PROXY).toBe('0')
  expect(readConfig({ TRUST_PROXY: '1', PORT: '10000' }).PORT).toBe(10000)
  for (const TRUST_PROXY of ['true', '2', '']) expect(() => readConfig({ TRUST_PROXY })).toThrow()
})

test('allows a configurable transcription model and rejects an empty identifier', () => {
  expect(readConfig({ GROQ_TRANSCRIPTION_MODEL: 'whisper-large-v3' }).GROQ_TRANSCRIPTION_MODEL).toBe('whisper-large-v3')
  expect(() => readConfig({ GROQ_TRANSCRIPTION_MODEL: ' ' })).toThrow()
})
