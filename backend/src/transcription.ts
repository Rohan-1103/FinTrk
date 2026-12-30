import { toFile } from 'groq-sdk'
import {createGroqSpeechProvider,reviewedModel,transientProviderFailure,type SpeechRecognitionProvider} from './aiProviders.ts'
import {remoteAttempt} from './aiUsage.ts'
import {parseBuffer} from 'music-metadata'
import type { ServerConfig } from './config.ts'

export type TranscribeAudio = (audio: Buffer, mimeType: string, extension: string, signal: AbortSignal,language?:import('@fintrk/transactions').Profile['voiceLanguage']) => Promise<string>
export class InvalidRecording extends Error {}

export async function recordingSeconds(audio: Buffer, mimeType: string) {
  const metadata = await parseBuffer(audio, { mimeType }, { duration: true }).catch(() => null)
  const seconds = metadata?.format.duration
  if (!seconds || !Number.isFinite(seconds) || seconds > 120) {
    throw new InvalidRecording('Use a recording of at most two minutes with readable duration metadata, or type the command.')
  }
  return seconds
}

export function createGroqTranscriber(config: ServerConfig,provider:SpeechRecognitionProvider=createGroqSpeechProvider(config)): TranscribeAudio {
  // No client is created without credentials; the server and health endpoint remain available.
  return async (audio, mimeType, extension, signal,language) => {
    if (!config.GROQ_API_KEY) throw new Error('Transcription is not configured')
    // Read container duration server-side; client duration headers cannot control quota.
    const seconds = await recordingSeconds(audio, mimeType)
    const languageCode=({English:'en',Hindi:'hi',Marathi:'mr',Gujarati:'gu',Bengali:'bn'} as Record<string,string>)[language??'']
    const file = await toFile(audio, `recording.${extension}`, { type: mimeType })
    let model=config.GROQ_TRANSCRIPTION_MODEL
    reviewedModel(model,'speech')
    for(let attempt=0;attempt<2;attempt++)try{
    return await remoteAttempt('speech',model,0,Math.max(10,seconds),async observe=>{
    const {data:result,headers} = await provider.transcribe({
      file,
      model,
      response_format: 'verbose_json',
      temperature: 0,
      // Automatic and Hinglish retain multilingual, mixed-language detection.
      ...(languageCode?{language:languageCode}:{}),
    }, signal)
    observe({headers,seconds:result.duration??seconds})
    return result.text
    })
    }catch(error){
      if(attempt||signal.aborted||!transientProviderFailure(error))throw error
      if(config.GROQ_TRANSCRIPTION_FALLBACK_MODEL!=='none'){model=config.GROQ_TRANSCRIPTION_FALLBACK_MODEL;reviewedModel(model,'speech')}
    }
    throw new Error('Transcription unavailable')
  }
}
