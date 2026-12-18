import Groq from 'groq-sdk'
import type {ChatCompletion,ChatCompletionCreateParamsNonStreaming} from 'groq-sdk/resources/chat/completions'
import type {Transcription,TranscriptionCreateParams} from 'groq-sdk/resources/audio/transcriptions'
import type {ServerConfig} from './config.ts'

export type ProviderReply<T>={data:T;headers?:Headers}
export interface LanguageModelProvider {complete(request:ChatCompletionCreateParamsNonStreaming,signal:AbortSignal):Promise<ProviderReply<ChatCompletion>>}
export interface SpeechRecognitionProvider {transcribe(request:TranscriptionCreateParams,signal:AbortSignal):Promise<ProviderReply<Transcription&{duration?:number}>>}
// Availability checked against the approved Free project's /models endpoint on
// 2026-12-18. Only these reviewed, freely eligible models may be configured.
export const reviewedModels={
 'qwen/qwen3.8-27b':{kind:'llm',license:'Apache-2.0',languages:'multilingual',preview:true},
 'openai/gpt-oss-20b':{kind:'llm',license:'Apache-2.0',languages:'English',preview:false},
 'openai/gpt-oss-120b':{kind:'llm',license:'Apache-2.0',languages:'English',preview:false},
 'whisper-large-v3-turbo':{kind:'speech',license:'MIT',languages:'99 languages',preview:false},
 'whisper-large-v3':{kind:'speech',license:'MIT',languages:'99 languages',preview:false},
} as const
export function reviewedModel(model:string,kind:'speech'|'llm'){
 const policy=reviewedModels[model as keyof typeof reviewedModels]
 if(!policy||policy.kind!==kind)throw new Error('The configured AI model has not been reviewed for free inference.')
 return policy
}
async function reply<T>(request:Promise<T>&{withResponse?:()=>Promise<{data:T;response:Response}>}):Promise<ProviderReply<T>>{
 if(request.withResponse){const result=await request.withResponse();return {data:result.data,headers:result.response.headers}}
 return {data:await request}
}
export function createGroqLanguageProvider(config:ServerConfig):LanguageModelProvider{
 const client=config.GROQ_API_KEY?new Groq({apiKey:config.GROQ_API_KEY,timeout:30000,maxRetries:0,logLevel:'off'}):null
 return {async complete(request,signal){if(!client)throw new Error('Interpreter not configured');return reply(client.chat.completions.create(request,{signal,timeout:12000}))}}
}
export function createGroqSpeechProvider(config:ServerConfig):SpeechRecognitionProvider{
 const client=config.GROQ_API_KEY?new Groq({apiKey:config.GROQ_API_KEY,timeout:30000,maxRetries:0,logLevel:'off'}):null
 return {async transcribe(request,signal){if(!client)throw new Error('Transcription is not configured');return reply(client.audio.transcriptions.create(request,{signal,timeout:12000}))}}
}
export function transientProviderFailure(error:unknown){const status=(error as {status?:number})?.status;return status===404||status===408||status===500||status===502||status===503||status===504||(error as Error)?.name==='APIConnectionError'||(error as Error)?.name==='APIConnectionTimeoutError'}
export function englishFallbackAllowed(text:string,context?:object){
 const language=(context as {assistantLanguage?:string})?.assistantLanguage
 return (!language||language==='English'||language==='Automatic')&&/^[\x00-\x7f]+$/.test(text)&&/^(?:(?:i|please)\s+)?(?:spent|paid|received|earned|how (?:much|many)|what|change|update|edit|delete|remove|show|explain)\b/i.test(text.trim())&&! /\b(?:hai|hain|maine|mujhe|mera|meri|nahi|rupe|rupaye|kal|aaj|kiti|kharch|chaalis|pachaas|pe|par|ka|ke|se|ne|hua|hue|diya|kiye|kiya|liye|kitna|kitne|mala|mane|ami|amar)\b/i.test(text)
}
export function compactModelContext(context?:object){
 if(!context)return undefined
 const source=context as Record<string,unknown>,result:Record<string,unknown>={}
 for(const key of ['previousIntent','pendingKind','assistantLanguage'])if(typeof source[key]==='string')result[key]=(source[key] as string).slice(0,40)
 for(const key of ['selectedCount','selectedOrdinal','pendingCount'])if(typeof source[key]==='number'&&source[key]>0)result[key]=source[key]
 for(const [key,fields] of [['query',['metric','period','comparison','compare','category','paymentMethod','goalName','language']],['proposedTransaction',['type','amountPaise','description','category','paymentMethod','dateTime']]] as const){
  const value=source[key]
  if(value&&typeof value==='object')result[key]=Object.fromEntries(fields.flatMap(field=>{const item=(value as Record<string,unknown>)[field];return item===null||['boolean','number','string'].includes(typeof item)?[[field,typeof item==='string'?item.slice(0,80):item]]:[]}))
 }
 // The current user message already contains any clarification command/question.
 return Object.keys(result).length?result:undefined
}
