export class AssistantRequestError extends Error { constructor(message:string,readonly conversation:import('@fintrk/transactions').ConversationStamp|null=null){super(message)} }
import { z } from 'zod'
import {loadPreferences} from './preferences'
import { conversationStampSchema, interpretationRequestSchema, interpretationResponseSchema, type ClarificationContext, type InterpretationResponse, type TransactionProposal } from '@fintrk/transactions'

const healthResponseSchema = z.object({ status: z.literal('ok') })
export type HealthResponse = z.infer<typeof healthResponseSchema>

export async function getAssistantAvailability(signal: AbortSignal) {
  const response = await fetch('/api/assistant/status', { headers: { Accept: 'application/json' }, signal })
  if (!response.ok) throw new Error('AI status unavailable.')
  return z.object({ configured: z.boolean() }).parse(await response.json())
}

export async function getHealth(): Promise<HealthResponse> {
  const response = await fetch('/api/health', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`Health request failed (HTTP ${response.status}).`)
  return healthResponseSchema.parse(await response.json())
}

const transcriptionSchema = z.object({ text: z.string().trim().min(1) })
const errorSchema = z.object({ error: z.string().min(1) })

export async function transcribeAudio(audio: Blob, signal: AbortSignal): Promise<string> {
  if (audio.size === 0) throw new Error('No audio was recorded. Record again or type your command.')
  if (audio.size > 5 * 1024 * 1024) throw new Error('Recording is too large. Maximum upload size is 5 MB.')
  const extensions: Record<string, string> = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav' }
  const extension = extensions[audio.type.split(';')[0].toLowerCase()]
  if (!extension) throw new Error('Unsupported audio format. Please use a browser that records WebM, MP4, Ogg or WAV audio.')
  const body = new FormData()
  body.append('audio', audio, `recording.${extension}`)
  let response: Response
  let voiceLanguage='Automatic';try{voiceLanguage=loadPreferences().voiceLanguage}catch{/* Use multilingual detection until preferences load. */}
  try {
    response = await fetch('/api/voice/transcribe', { method: 'POST', body, headers: { Accept: 'application/json',...(voiceLanguage!=='Automatic'?{'X-FinTrk-Voice-Language':voiceLanguage}:{}) }, signal })
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error('Unable to reach the transcription service. Check your connection and try again, or type your command.')
  }
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const parsed = errorSchema.safeParse(data)
    throw new Error(parsed.success ? parsed.data.error : 'Transcription is unavailable. Please try again or type your command.')
  }
  const result = transcriptionSchema.safeParse(data)
  if (!result.success) throw new Error('No speech was recognized. Please record again or type your command.')
  return result.data.text
}

export async function interpretCommand(text: string, source: TransactionProposal['source'], signal: AbortSignal, clarification?: ClarificationContext, conversation?: {id:string;revision?:number;selectedId?:string}, pendingProposals?:TransactionProposal[]): Promise<InterpretationResponse> {
  const body = interpretationRequestSchema.parse({ text, source, ...(clarification ? { clarification } : {}),...(pendingProposals?{pendingProposals}:{}) })
  let response: Response
  try {
    response = await fetch('/api/assistant/interpret', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(conversation ? {'X-FinTrk-Conversation':conversation.id,...(conversation.revision!==undefined?{'X-FinTrk-Conversation-Revision':String(conversation.revision)}:{}),...(conversation.selectedId?{'X-FinTrk-Selected-Transaction':conversation.selectedId}:{})} : {}) }, body: JSON.stringify(body), signal })
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error('Unable to reach the interpretation service. Check your connection and try again.')
  }
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const parsed = errorSchema.safeParse(data)
    const stamp=conversationStampSchema.safeParse(data && typeof data==='object' && 'conversation' in data?data.conversation:null)
    throw new AssistantRequestError(parsed.success ? parsed.data.error : 'Interpretation is unavailable. Please try again.',stamp.success?stamp.data:null)
  }
  const parsed = interpretationResponseSchema.safeParse(data)
  if (!parsed.success) throw new Error('The transaction proposals could not be validated. Please try again; nothing has been saved.')
  return parsed.data
}

export async function clearAssistantConversation(id:string) {
  await fetch(`/api/assistant/conversation/${encodeURIComponent(id)}`,{method:'DELETE',credentials:'same-origin',headers:{Accept:'application/json'},keepalive:true}).catch(()=>undefined)
}
