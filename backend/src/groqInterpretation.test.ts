import { expect, test, vi } from 'vitest'
import { createGroqInterpreter } from './groqInterpretation.ts'
import { readConfig } from './config.ts'

const mocks = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('groq-sdk', () => ({ default: class { chat = { completions: { create: mocks.create } } } }))

test('requests multilingual structured extraction with configured model, India clock and schema', async () => {
  mocks.create.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ clarification: 'How much did you spend?', transactions: [] }) } }] })
  const interpret = createGroqInterpreter(readConfig({ GROQ_API_KEY: 'test-only-key' }))
  const signal = new AbortController().signal
  await expect(interpret('चाय पर खर्च किए', new Date('2026-11-29T18:40Z'), signal)).resolves.toMatchObject({ clarification: 'How much did you spend?' })
  const [options, requestOptions] = mocks.create.mock.calls[0]
  expect(options.model).toBe('qwen/qwen3.8-27b')
  expect(options.response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true } })
  expect(options.messages[0].content).toContain('2026-11-30')
  expect(options.messages[1]).toEqual({ role: 'user', content: 'चाय पर खर्च किए' })
  expect(requestOptions.signal).toBe(signal)
})

test.each(['not-json', '{"transactions":[]}', '{}'])('rejects invalid model content: %s', async content => {
  mocks.create.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content } }] })
  const interpret = createGroqInterpreter(readConfig({ GROQ_API_KEY: 'test-only-key' }))
  await expect(interpret('spent 40 on tea', new Date(), new AbortController().signal)).rejects.toThrow()
})

test('does not accept truncated model responses', async () => {
  mocks.create.mockResolvedValue({ choices: [{ finish_reason: 'length', message: { content: '{}' } }] })
  await expect(createGroqInterpreter(readConfig({ GROQ_API_KEY: 'test-only-key' }))('text', new Date(), new AbortController().signal)).rejects.toThrow('Incomplete')
})
