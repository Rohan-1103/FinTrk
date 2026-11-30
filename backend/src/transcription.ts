import Groq, { toFile } from 'groq-sdk'
import type { ServerConfig } from './config.ts'

export type TranscribeAudio = (audio: Buffer, mimeType: string, extension: string, signal: AbortSignal) => Promise<string>

export function createGroqTranscriber(config: ServerConfig): TranscribeAudio {
  // No client is created without credentials; the server and health endpoint remain available.
  const client = config.GROQ_API_KEY ? new Groq({ apiKey: config.GROQ_API_KEY, timeout: 30_000, maxRetries: 0 }) : null
  return async (audio, mimeType, extension, signal) => {
    if (!client) throw new Error('Transcription is not configured')
    const file = await toFile(audio, `recording.${extension}`, { type: mimeType })
    const result = await client.audio.transcriptions.create({
      file,
      model: config.GROQ_TRANSCRIPTION_MODEL,
      response_format: 'json',
      temperature: 0,
      // Omit language to allow multilingual and mixed-language recognition.
    }, { signal })
    return result.text
  }
}
