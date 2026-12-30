import type { ServerConfig } from './config.ts'
import { createGroqTranscriber, InvalidRecording, recordingSeconds, type TranscribeAudio } from './transcription.ts'

export const indicSpeechLanguages = ['Hindi', 'Hinglish', 'Marathi', 'Gujarati'] as const
type IndicLanguage = typeof indicSpeechLanguages[number]

function supportsIndic(language: Parameters<TranscribeAudio>[4]): language is IndicLanguage {
  return indicSpeechLanguages.some(candidate => candidate === language)
}

export function createIndicTranscriber(config: ServerConfig, transport: typeof fetch = fetch, timeoutMs = 12_000): TranscribeAudio {
  return async (audio, mimeType, _extension, signal, language) => {
    if (!config.INDIC_STT_BASE_URL || !config.INDIC_STT_SERVICE_TOKEN || !supportsIndic(language)) {
      throw new Error('Indic speech is unavailable for this request')
    }
    await recordingSeconds(audio, mimeType)
    signal.throwIfAborted()
    const body = new Uint8Array(audio)
    try {
      const result = await transport(new URL('/transcribe', config.INDIC_STT_BASE_URL), {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${config.INDIC_STT_SERVICE_TOKEN}`,
          'Content-Type': mimeType,
          'X-FinTrk-Voice-Language': language,
        },
        body,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      })
      if (!result.ok) {
        await result.body?.cancel()
        throw new Error('Indic speech service unavailable')
      }
      const payload: unknown = await result.json()
      const text = (payload as { text?: unknown } | null)?.text
      if (typeof text !== 'string' || text.length > 4_000) throw new Error('Invalid Indic speech response')
      return text.trim()
    } finally {
      body.fill(0)
    }
  }
}

export function createVoiceTranscriber(
  config: ServerConfig,
  whisper = createGroqTranscriber(config),
  indic = createIndicTranscriber(config),
): TranscribeAudio {
  if (config.INDIC_STT_ENABLED !== '1') return whisper
  return async (audio, mimeType, extension, signal, language) => {
    if (!supportsIndic(language) || extension !== 'wav') return whisper(audio, mimeType, extension, signal, language)
    try {
      const text = await indic(audio, mimeType, extension, signal, language)
      signal.throwIfAborted()
      if (text.trim()) return text
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof InvalidRecording) throw error
    }
    return whisper(audio, mimeType, extension, signal, language)
  }
}
