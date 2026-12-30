import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { readConfig } from './config.ts'
import { createIndicTranscriber, createVoiceTranscriber, indicSpeechLanguages } from './indicTranscription.ts'
import { InvalidRecording } from './transcription.ts'

const config = readConfig({
  INDIC_STT_ENABLED: '1',
  INDIC_STT_BASE_URL: 'http://indic.internal:8000',
  INDIC_STT_SERVICE_TOKEN: 'test-token-for-indic-inference-only',
})
const wav = readFileSync(new URL('../evaluation/spec35-audio/hi-IN-clean.wav', import.meta.url))

describe('private Indic speech routing', () => {
  it.each(indicSpeechLanguages)('sends %s audio only to the configured service', async language => {
    const transport = vi.fn<typeof fetch>(async (_url, request) => {
      expect(Buffer.from(request?.body as Uint8Array)).toEqual(wav)
      return Response.json({ text: ' transcript ' })
    })
    const whisper = vi.fn().mockResolvedValue('whisper')
    const transcribe = createVoiceTranscriber(config, whisper, createIndicTranscriber(config, transport))
    await expect(transcribe(wav, 'audio/wav', 'wav', new AbortController().signal, language)).resolves.toBe('transcript')
    const [url, request] = transport.mock.calls[0]
    expect(String(url)).toBe('http://indic.internal:8000/transcribe')
    expect(request?.headers).toMatchObject({ 'X-FinTrk-Voice-Language': language, Authorization: `Bearer ${config.INDIC_STT_SERVICE_TOKEN}` })
    expect(request?.redirect).toBe('error')
    expect((request?.body as Uint8Array).every(byte => byte === 0)).toBe(true)
    expect(whisper).not.toHaveBeenCalled()
  })

  it('keeps Automatic, non-WAV and feature-disabled requests on Whisper', async () => {
    const whisper = vi.fn().mockResolvedValue('whisper')
    const indic = vi.fn()
    const signal = new AbortController().signal
    await createVoiceTranscriber(config, whisper, indic)(wav, 'audio/wav', 'wav', signal)
    await createVoiceTranscriber(config, whisper, indic)(wav, 'audio/webm', 'webm', signal, 'Hindi')
    await createVoiceTranscriber(readConfig({}), whisper, indic)(wav, 'audio/wav', 'wav', signal, 'Hindi')
    expect(whisper).toHaveBeenCalledTimes(3)
    expect(indic).not.toHaveBeenCalled()
  })

  it('falls back once when the private service fails or returns no speech', async () => {
    const whisper = vi.fn().mockResolvedValue('whisper')
    const indic = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce('')
    const transcribe = createVoiceTranscriber(config, whisper, indic)
    const signal = new AbortController().signal
    for (const language of ['Hindi', 'Gujarati'] as const) {
      await expect(transcribe(wav, 'audio/wav', 'wav', signal, language)).resolves.toBe('whisper')
    }
    expect(whisper).toHaveBeenCalledTimes(2)
  })

  it('does not send invalid or cancelled audio to either provider', async () => {
    const transport = vi.fn<typeof fetch>()
    const whisper = vi.fn()
    const transcribe = createVoiceTranscriber(config, whisper, createIndicTranscriber(config, transport))
    await expect(transcribe(Buffer.alloc(8), 'audio/wav', 'wav', new AbortController().signal, 'Hindi')).rejects.toBeInstanceOf(InvalidRecording)
    await expect(transcribe(wav, 'audio/wav', 'wav', AbortSignal.abort(), 'Hindi')).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport).not.toHaveBeenCalled()
    expect(whisper).not.toHaveBeenCalled()
  })
})
