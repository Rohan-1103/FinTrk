import { Router } from 'express'
import multer from 'multer'
import type { ServerConfig } from './config.ts'
import type { TranscribeAudio } from './transcription.ts'
import {InvalidRecording} from './transcription.ts'
import {voiceLanguages} from '@fintrk/transactions'
import {AIUnavailable,capacityResponse} from './aiUsage.ts'

export const MAX_AUDIO_BYTES = 5 * 1024 * 1024
export const MAX_CONCURRENT_TRANSCRIPTIONS = 2
const extensions: Record<string, string> = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav' }

function matchesContainer(buffer: Buffer, extension: string) {
  if (buffer.length < 12) return false
  if (extension === 'webm') return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
  if (extension === 'mp4') return buffer.toString('ascii', 4, 8) === 'ftyp'
  if (extension === 'ogg') return buffer.toString('ascii', 0, 4) === 'OggS'
  return buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE'
}

export function createVoiceRouter(config: ServerConfig, transcribe: TranscribeAudio) {
  const router = Router()
  let active = 0
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 0, parts: 1 },
    fileFilter: (_request, file, callback) => {
      if (!extensions[file.mimetype.split(';')[0].toLowerCase()]) callback(new Error('UNSUPPORTED_AUDIO'))
      else callback(null, true)
    },
  }).single('audio')

  router.post('/transcribe', (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    if (!config.GROQ_API_KEY) {
      response.status(503).json({ error: 'Speech transcription is not configured on the server. You can type your command instead.' })
      return
    }
    if (active >= MAX_CONCURRENT_TRANSCRIPTIONS) {
      response.status(503).json({ error: 'Transcription is busy. Please try again shortly or type your command.' })
      return
    }
    active++
    const controller = new AbortController()
    let cleaned=false
    const cleanup=()=>{
      if(cleaned)return;cleaned=true;clearTimeout(timer)
      request.file?.buffer?.fill(0)
      if(request.file)request.file.buffer=Buffer.alloc(0)
      delete request.file
      response.off('close',disconnected);active--
    }
    const disconnected=()=>{if(!response.writableEnded){controller.abort();request.destroy();cleanup()}}
    const timer=setTimeout(()=>{controller.abort();if(!response.destroyed&&!response.writableEnded)response.status(504).json({error:'Recording upload or transcription timed out. Record again or type your command.'});request.destroy();cleanup()},30000)
    response.on('close',disconnected)
    upload(request, response, async error => {
      try {
        if(response.writableEnded||response.destroyed||controller.signal.aborted)return
        if (error) {
          const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE'
          const unsupported = error instanceof Error && error.message === 'UNSUPPORTED_AUDIO'
          response.status(tooLarge ? 413 : unsupported ? 415 : 400).json({ error: tooLarge ? 'Recording is too large. Maximum upload size is 5 MB.' : unsupported ? 'Unsupported audio format. Use WebM, MP4, Ogg or WAV audio.' : 'Upload one audio file in the audio field, with no other fields.' })
          return
        }
        const file = request.file
        if (!file || file.size === 0) {
          response.status(400).json({ error: 'No audio recording was received. Record again or type your command.' })
          return
        }
        const mimeType = file.mimetype.split(';')[0].toLowerCase()
        const extension = extensions[mimeType]
        if (!extension || !matchesContainer(file.buffer, extension)) {
          response.status(415).json({ error: 'The recording does not match a supported audio format. Please record again.' })
          return
        }
        if (controller.signal.aborted) return
        const hint=request.get('X-FinTrk-Voice-Language')
        if(hint&&!voiceLanguages.includes(hint as typeof voiceLanguages[number])){response.status(400).json({error:'Choose a supported voice language.'});return}
        const text = (await (hint&&hint!=='Automatic'?transcribe(file.buffer,mimeType,extension,controller.signal,hint as typeof voiceLanguages[number]):transcribe(file.buffer, mimeType, extension, controller.signal))).trim()
        if (controller.signal.aborted) {
          if (!response.destroyed&&!response.writableEnded) response.status(504).json({ error: 'Transcription timed out. Please record again or type your command.' })
          return
        }
        if (!text) {
          response.status(422).json({ error: 'No speech was recognized. Speak clearly and record again, or type your command.' })
          return
        }
        response.json({ text })
      } catch(error) {
        if(error instanceof InvalidRecording){if(!response.destroyed)response.status(422).json({error:error.message});return}
        if(error instanceof AIUnavailable){if(!response.destroyed&&!response.writableEnded){if(error.retryAfterSeconds)response.set('Retry-After',String(error.retryAfterSeconds));response.status(429).json(capacityResponse(error,'speech'))}return}
        if (!response.destroyed&&!response.writableEnded) response.status(((error as {status?:number})?.status===429)?429:controller.signal.aborted ? 504 : 502).json({ stage:'transcription',error:controller.signal.aborted ? 'Transcription timed out. Please record again or type your command.' : 'The speech provider could not transcribe this recording. Please try again with a recording under two minutes or type your command. Manual entry and supported local commands remain available.' })
      } finally {
        cleanup()
      }
    })
  })
  return router
}
