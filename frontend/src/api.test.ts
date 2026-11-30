import { afterEach, expect, test, vi } from 'vitest'
import { getHealth, getAssistantAvailability, interpretCommand, transcribeAudio } from './api'

afterEach(() => vi.unstubAllGlobals())

test('reads validated AI configuration status and propagates unavailable or malformed responses', async () => {
  const controller = new AbortController()
  const mock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ configured: true })))
  vi.stubGlobal('fetch', mock)
  await expect(getAssistantAvailability(controller.signal)).resolves.toEqual({ configured: true })
  expect(mock).toHaveBeenCalledWith('/api/assistant/status', { headers: { Accept: 'application/json' }, signal: controller.signal })
  mock.mockResolvedValueOnce(new Response('{}', { status: 503 }))
  await expect(getAssistantAvailability(controller.signal)).rejects.toThrow('AI status unavailable')
  mock.mockResolvedValueOnce(new Response(JSON.stringify({ configured: 'yes' })))
  await expect(getAssistantAvailability(controller.signal)).rejects.toThrow()
})

test('requests backend health through the relative API path', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  await expect(getHealth()).resolves.toEqual({ status: 'ok' })
  expect(fetchMock).toHaveBeenCalledWith('/api/health', { headers: { Accept: 'application/json' } })
})

test('reports API errors without fabricating a healthy response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Unavailable', { status: 503 })))
  await expect(getHealth()).rejects.toThrow('HTTP 503')
})

test('rejects malformed health responses', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'unknown' }))))
  await expect(getHealth()).rejects.toThrow()
})

test('propagates network failures', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Network unavailable')))
  await expect(getHealth()).rejects.toThrow('Network unavailable')
})

test.each(['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg', 'audio/wav'])('uploads %s using multipart audio and validates returned text', async type => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ text: ' recognized text ' })))
  vi.stubGlobal('fetch', fetchMock)
  await expect(transcribeAudio(new Blob(['mock audio'], { type }), new AbortController().signal)).resolves.toBe('recognized text')
  expect(fetchMock.mock.calls[0][1].body.get('audio')).toBeInstanceOf(File)
})

test('rejects empty, oversized and unsupported recordings before uploading', async () => {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  for (const blob of [new Blob([], { type: 'audio/webm' }), new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'audio/webm' }), new Blob(['text'], { type: 'text/plain' })]) {
    await expect(transcribeAudio(blob, new AbortController().signal)).rejects.toThrow()
  }
  expect(fetchMock).not.toHaveBeenCalled()
})

test.each([
  [503, { error: 'Speech transcription is not configured. Type your command.' }, 'not configured'],
  [502, { error: 'The speech provider is unavailable.' }, 'speech provider'],
  [422, { error: 'No speech was recognized.' }, 'No speech'],
  [200, { text: '' }, 'No speech'],
  [502, {}, 'Transcription is unavailable'],
])('handles transcription response status %s with an understandable error', async (status, body, message) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })))
  await expect(transcribeAudio(new Blob(['audio'], { type: 'audio/webm' }), new AbortController().signal)).rejects.toThrow(message)
})

test('interpretation sends text and source as JSON and validates proposal responses', async () => {
  const result = { status: 'proposals', mode: 'parser', notice: 'Limited parser', proposals: [{ type: 'expense', amountPaise: 4000, description: 'Tea', category: 'Food & Drink', paymentMethod: 'Unspecified', dateTime: '2026-11-29T00:00:00Z', source: 'manual' }] }
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(result)))
  vi.stubGlobal('fetch', fetchMock)
  await expect(interpretCommand('spent 40 on tea', 'manual', new AbortController().signal)).resolves.toEqual(result)
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ text: 'spent 40 on tea', source: 'manual' })
})

test('interpretation rejects invalid responses, missing essential fields and server errors', async () => {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  for (const body of [{ status: 'proposals', mode: 'groq', notice: '', proposals: [] }, { status: 'clarification', mode: 'parser', notice: '', question: '' }, {}]) {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body)))
    await expect(interpretCommand('spent 40 on tea', 'manual', new AbortController().signal)).rejects.toThrow('could not be validated')
  }
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Provider unavailable' }), { status: 502 }))
  await expect(interpretCommand('spent 40 on tea', 'manual', new AbortController().signal)).rejects.toThrow('Provider unavailable')
})

test('interpretation rejects empty commands before making a request', async () => {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  await expect(interpretCommand(' ', 'manual', new AbortController().signal)).rejects.toThrow()
  expect(fetchMock).not.toHaveBeenCalled()
})
