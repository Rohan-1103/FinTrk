import {t} from './i18n'
import {localFinancialCommand} from './localCommands'
import {loadTransactions} from './transactionStorage'
import RecurringAssistant from './RecurringAssistant'
import PlanningReview from './PlanningReview'
import TransactionCorrectionReview from './TransactionCorrectionReview'
import FinancialResponse from './FinancialResponse'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Mic } from 'lucide-react'
import Modal from './Modal'
import AudioWaveform from './AudioWaveform'
import { useAudioRecording } from './useAudioRecording'
import { AssistantRequestError, clearAssistantConversation, interpretCommand, transcribeAudio } from './api'
import type { ConversationStamp, ClarificationContext, InterpretationResponse, TransactionProposal } from '@fintrk/transactions'
import TransactionReview from './TransactionReview'

export default function AssistantDialog({ onClose, onSaved, onMinimizeChange, minimized:externalMinimized, autoStartRecording=true }: {autoStartRecording?:boolean; onClose: () => void; onSaved?:(count:number)=>void; onMinimizeChange?:(value:boolean)=>void; minimized?:boolean }) {
  const recording = useAudioRecording(autoStartRecording)
  const [localMinimized,setMinimized]=useState(false)
  const minimized=externalMinimized??localMinimized
  const [conversationStamp,setConversationStamp]=useState<ConversationStamp|null>(null)
  const conversationRef=useRef<{id:string;revision?:number;selectedId?:string}|null>(null)
  const pendingDrafts=useRef<TransactionProposal[]|undefined>(undefined)
  const draftsChanged=useCallback((proposals:TransactionProposal[])=>{pendingDrafts.current=proposals},[])
  const [contextNotice,setContextNotice]=useState('')
  const [mutationBusy, setMutationBusy] = useState(false)
  const safeClose = useCallback(() => { if (!mutationBusy) onClose() }, [mutationBusy, onClose])
  const descriptionId = useId()
  const [command, setCommand] = useState('')
  const [commandSource, setCommandSource] = useState<TransactionProposal['source']>('manual')
  const [localAnswer,setLocalAnswer]=useState('')
  const [answer, setAnswer] = useState('')
  const [savedCount, setSavedCount] = useState(0)
  const clarificationContext = useRef<(ClarificationContext & { source: TransactionProposal['source'] }) | null>(null)
  const clarificationRecording = useRef(false)
  const commandInput = useRef<HTMLTextAreaElement>(null)
  const resultSection = useRef<HTMLElement>(null)
  const [interpretation, setInterpretation] = useState<{ loading: boolean; result: InterpretationResponse | null; error: string }>({ loading: false, result: null, error: '' })
  const interpretationRequest = useRef<{ controller: AbortController; timer: ReturnType<typeof setTimeout> } | null>(null)
  const playback = useRef<HTMLAudioElement>(null)
  const transcriptionRequest = useRef<AbortController | null>(null)
  const [transcription, setTranscription] = useState<{ status: 'idle' | 'transcribing' | 'done' | 'error'; error: string }>({ status: 'idle', error: '' })
  const busy = recording.status === 'requesting' || recording.status === 'listening' || recording.status === 'stopping'

  const cancelInterpretation = useCallback(() => {
    if (interpretationRequest.current) {
      interpretationRequest.current.controller.abort()
      clearTimeout(interpretationRequest.current.timer)
      interpretationRequest.current = null
    }
  }, [])

  const resetInterpretation = useCallback(() => {
    cancelInterpretation()
    setInterpretation({ loading: false, result: null, error: '' })
    setSavedCount(0)
  }, [cancelInterpretation])

  useEffect(() => cancelInterpretation, [cancelInterpretation])
  useEffect(() => { if (interpretation.result) resultSection.current?.focus() }, [interpretation.result])

  const clearContext=useCallback((notice='New conversation started. Previous context and unconfirmed proposals were cleared.')=>{
    const id=conversationRef.current?.id
    conversationRef.current=null
    pendingDrafts.current=undefined
    if(id)void clearAssistantConversation(id)
    cancelInterpretation();transcriptionRequest.current?.abort();recording.cancel()
    clarificationContext.current=null;clarificationRecording.current=false
    setConversationStamp(null);setCommand('');setAnswer('');setSavedCount(0);setCommandSource('manual')
    setInterpretation({loading:false,result:null,error:''});setContextNotice(notice)
  },[cancelInterpretation,recording.cancel])
  useEffect(()=>()=>{const id=conversationRef.current?.id;if(id)void clearAssistantConversation(id)},[])
  useEffect(()=>{
    if(!conversationStamp && !command && !answer && !recording.audioBlob)return
    const remaining=conversationStamp?conversationStamp.expiresAt-Date.now():300_000
    const timer=setTimeout(()=>clearContext('Conversation expired after inactivity. Start a new command.'),Math.max(0,remaining))
    return ()=>clearTimeout(timer)
  },[conversationStamp,clearContext,command,answer,recording.audioBlob])
  function minimize(){
    if(mutationBusy || interpretation.loading || transcription.status==='transcribing')return
    recording.cancel();playback.current?.pause();setMinimized(true);onMinimizeChange?.(true)
  }
  function expand(){setMinimized(false);onMinimizeChange?.(false)}
  const runInterpretation = useCallback(async (text: string, source: TransactionProposal['source'], context: (ClarificationContext & { source: TransactionProposal['source'] }) | null = null) => {
    cancelInterpretation()
    conversationRef.current ??= {id:crypto.randomUUID()}
    setContextNotice('')
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      setInterpretation(previous => ({ loading: false, result: context ? previous.result : null, error: 'Interpretation timed out. Please try again.' }))
    }, 35_000)
    interpretationRequest.current = { controller, timer }
    commandInput.current?.focus()
    setInterpretation(previous => ({ loading: true, result: context ? previous.result : null, error: '' }))
    setSavedCount(0)
    try {
      const effectiveSource = source === 'voice' || context?.source === 'voice' ? 'voice' : 'manual'
      setLocalAnswer('')
      if(navigator.onLine===false){setLocalAnswer(localFinancialCommand(text,loadTransactions()));setInterpretation({loading:false,result:null,error:''});return}
      const result = await interpretCommand(text, effectiveSource, controller.signal, context ? { command: context.command, question: context.question } : undefined, conversationRef.current, pendingDrafts.current)
      if (!controller.signal.aborted) {
        pendingDrafts.current=undefined
        if(result.conversation){conversationRef.current={id:result.conversation.id,revision:result.conversation.revision};setConversationStamp(result.conversation)}
        clarificationContext.current = result.status === 'clarification' ? { command: result.contextText ?? (context ? `${context.command}\n${text}` : text), question: result.question, source: effectiveSource } : null
        if (result.status === 'clarification') setAnswer('')
        setInterpretation({ loading: false, result, error: '' })
      }
    } catch (error) {
      if(error instanceof AssistantRequestError && error.conversation){conversationRef.current={id:error.conversation.id,revision:error.conversation.revision};setConversationStamp(error.conversation)}
      if (!controller.signal.aborted) setInterpretation(previous => ({ loading: false, result: context ? previous.result : null, error: error instanceof Error ? error.message : 'Unable to interpret this command.' }))
    } finally {
      clearTimeout(timer)
      if (interpretationRequest.current?.controller === controller) interpretationRequest.current = null
    }
  }, [cancelInterpretation])

  useEffect(() => {
    const player = playback.current
    if (!player) return
    return () => {
      player.pause()
      player.removeAttribute('src')
      player.load()
    }
  }, [recording.audioUrl])

  useEffect(() => {
    if (!recording.audioBlob) {
      setTranscription({ status: 'idle', error: '' })
      return
    }
    const controller = new AbortController()
    transcriptionRequest.current = controller
    setTranscription({ status: 'transcribing', error: '' })
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return
      controller.abort()
      setTranscription({ status: 'error', error: 'Transcription timed out. Please record again or type your command.' })
    }, 35_000)
    void transcribeAudio(recording.audioBlob, controller.signal).then(text => {
      if (!controller.signal.aborted) {
        setTranscription({ status: 'done', error: '' })
        if (clarificationRecording.current && clarificationContext.current) {
          clarificationRecording.current = false
          setAnswer(text)
          void runInterpretation(text, 'voice', clarificationContext.current)
        } else {
          clarificationContext.current = null
          setCommand(text)
          setCommandSource('voice')
          void runInterpretation(text, 'voice')
        }
      }
    }).catch(error => {
      if (!controller.signal.aborted) setTranscription({ status: 'error', error: error instanceof Error ? error.message : 'Transcription failed. Please try again or type your command.' })
    }).finally(() => window.clearTimeout(timer))
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [recording.audioBlob, runInterpretation])

  return (
    <>
    {minimized && <button type="button" onClick={expand} className="fixed bottom-24 right-5 z-30 min-h-12 rounded-control bg-primary px-5 text-sm font-semibold text-white shadow-lg">{t("Resume assistant")}</button>}
    <Modal minimized={minimized} title={t("FinTrk assistant")} onClose={safeClose} closeLabel={t("Close assistant")} descriptionId={descriptionId}>
        {!autoStartRecording&&<p className="mb-4 text-sm text-muted">{t("Wake phrase detected. Press Start recording or type a command. No command recording has started.")}</p>}
        <div className="mb-4 flex flex-wrap gap-2">
          <button type="button" disabled={mutationBusy} onClick={()=>clearContext()} className="min-h-11 rounded-control border border-line px-3 text-xs font-medium disabled:opacity-50">{t("New Conversation")}</button>
          <button type="button" disabled={mutationBusy || interpretation.loading || transcription.status==='transcribing'} onClick={minimize} className="min-h-11 rounded-control border border-line px-3 text-xs font-medium disabled:opacity-50">{t("Minimize assistant")}</button>
        </div>
        {localAnswer&&<p role="status" className="mb-4 text-sm">{localAnswer}</p>}
        {navigator.onLine===false&&<p className="mb-4 text-sm">{t("Offline: use manual transaction entry, or type balance, total income, total expenses. Cloud speech recognition and hosted AI require a connection.")}</p>}
        {contextNotice && <p className="mb-4 text-xs text-muted">{contextNotice}</p>}
        <span className="mb-5 flex size-12 items-center justify-center rounded-full bg-secondary text-primary"><Mic size={24} aria-hidden="true" /></span>
        <p id={descriptionId} className="text-sm leading-6 text-muted">{t("Record up to 30 seconds. After stopping, audio is sent to Groq for transcription and the text is interpreted. With a configured provider, text is sent to Groq. Ask about your finances or review and edit transaction proposals. Financial answers use your saved records. Transactions are saved only after you explicitly confirm. Background wake-word detection is not available.")}</p>
        <p className="mt-2 text-xs leading-5 text-muted">{t("Automatic language detection: English, Hindi, Hinglish, Marathi, Gujarati and Bengali.")}</p>
        <p className="mt-4 text-xs font-medium text-muted">{t("Microphone permission: ")}{recording.permission}</p>
        <p role="status" className="mt-2 text-sm font-semibold text-primary">{transcription.status === 'transcribing' ? t("Transcribing…") : transcription.status === 'done' ? t("Transcription ready · You can edit the text below") : recording.status === 'requesting' ? t("Waiting for browser microphone permission…") : recording.status === 'listening' ? t("Listening · Recording") : recording.status === 'stopping' ? t("Finishing recording…") : recording.status === 'recorded' ? t("Recording ready for playback") : recording.status === 'idle' ? t("Microphone idle · Text input ready") : t("Recording unavailable")}</p>
        {recording.error && <p role="alert" className="mt-3 text-sm leading-6 text-error">{recording.error}</p>}
        {transcription.error && <p role="alert" className="mt-3 text-sm leading-6 text-error">{transcription.error}</p>}
        <AudioWaveform analyser={recording.analyser} />
        <p aria-label={t("Recording duration")} className="text-center text-sm font-medium tabular-nums">00:{String(recording.duration).padStart(2, '0')} / 00:30</p>
        {recording.audioUrl && <audio ref={playback} controls src={recording.audioUrl} aria-label={t("Recorded audio playback")} className="mt-4 w-full" />}
        <div className="my-5 flex flex-wrap gap-3">
          {recording.status === 'listening' && <button type="button" onClick={recording.stop} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">{t("Stop recording")}</button>}
          {!busy && <button type="button" disabled={mutationBusy || navigator.onLine===false} onClick={() => {
            transcriptionRequest.current?.abort()
            clarificationContext.current = null
            clarificationRecording.current = false
            resetInterpretation()
            setAnswer('')
            setCommand('')
            setCommandSource('manual')
            setTranscription({ status: 'idle', error: '' })
            void recording.recordAgain()
          }} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">{!autoStartRecording&&recording.status==='idle'?t("Start recording"):t("Record again")}</button>}
          <button type="button" onClick={safeClose} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium">{savedCount ? t("Done") : t("Cancel")}</button>
        </div>
        <div className="border-t border-line pt-4">
          <label htmlFor="text-command" className="text-sm font-medium">{commandSource === 'voice' ? t("Transcription") : t("Text command")}</label>
          <textarea ref={commandInput} id="text-command" disabled={mutationBusy} rows={3} maxLength={2000} value={command} onChange={event => {
            if (busy) recording.cancel()
            transcriptionRequest.current?.abort()
            clarificationContext.current = null
            clarificationRecording.current = false
            resetInterpretation()
            setAnswer('')
            if (transcription.status === 'transcribing') setTranscription({ status: 'idle', error: '' })
            setCommand(event.target.value)
            if (transcription.status !== 'done') setCommandSource('manual')
          }} onKeyDown={event => { if (event.key === ' ') event.stopPropagation() }} placeholder={t("Type a command instead")} className="mt-2 min-h-11 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm" />
          <p className="mt-2 text-xs leading-5 text-muted">{t("Review the proposals and confirm explicitly to save. Cancelling discards unsaved drafts.")}</p>
          <button type="button" disabled={mutationBusy || !command.trim() || savedCount > 0 || interpretation.loading || transcription.status === 'transcribing'} onClick={() => {
            clarificationContext.current = null
            void runInterpretation(command, commandSource)
          }} className="mt-4 min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{interpretation.loading ? t("Interpreting…") : t("Interpret command")}</button>
          {interpretation.error && <p role="alert" className="mt-3 text-sm text-error">{interpretation.error}</p>}
          {interpretation.result && <section ref={resultSection} tabIndex={-1} aria-label={interpretation.result.status === 'recurring' ? 'Recurring plans' : interpretation.result.status === 'planning' ? 'Financial planning' : interpretation.result.status === 'correction' ? 'Transaction correction' : interpretation.result.status === 'financial' ? 'Financial answer' : interpretation.result.status === 'proposals' ? 'Transaction proposals' : 'Clarification needed'} className="mt-5 rounded-card border border-line bg-surface p-4">
            <h3 className="text-sm font-semibold">{interpretation.result.status === 'recurring' ? t("Recurring plans") : interpretation.result.status === 'planning' ? t("Financial planning") : interpretation.result.status === 'correction' ? t("Transaction correction") : interpretation.result.status === 'financial' ? t("Financial answer") : interpretation.result.status === 'proposals' ? t("Review transaction proposals") : t("Clarification needed")}</h3>
            <p className="mt-2 text-xs leading-5 text-muted">{savedCount ? interpretation.result.status === 'correction' ? t("Confirmed changes have been saved.") : t("Confirmed transactions have been saved.") : interpretation.result.notice}</p>
            {interpretation.result.status === 'recurring' ? <RecurringAssistant key={interpretation.result.conversation?.revision} response={interpretation.result.recurring} conversation={interpretation.result.conversation} onBusy={setMutationBusy} onSaved={()=>{setInterpretation({loading:false,result:null,error:''});setContextNotice('Recurring rule confirmed. Occurrences remain pending until separately confirmed.')}}/> : interpretation.result.status === 'planning' && interpretation.result.conversation ? <PlanningReview key={`${interpretation.result.conversation.id}:${interpretation.result.conversation.revision}`} plan={interpretation.result.plan} conversation={interpretation.result.conversation} onResult={result=>{if(result.conversation){conversationRef.current={id:result.conversation.id,revision:result.conversation.revision};setConversationStamp(result.conversation)}setInterpretation({loading:false,result,error:''})}} onDone={()=>{setInterpretation({loading:false,result:null,error:''});setContextNotice('Financial plan confirmed. Theoretical allocations updated; no money transferred.')}} onCancel={()=>clearContext('Planning proposal cancelled.')} onBusy={setMutationBusy}/> : interpretation.result.status === 'correction' ? <TransactionCorrectionReview proposal={interpretation.result.proposal} conversation={interpretation.result.conversation ? {id:interpretation.result.conversation.id,revision:interpretation.result.conversation.revision}:undefined} onSelect={id=>{if(conversationRef.current)conversationRef.current.selectedId=id}} onDone={() => {if(conversationRef.current)delete conversationRef.current.selectedId;setConversationStamp(previous=>previous?{...previous,expiresAt:Date.now()+previous.ttlSeconds*1000}:null);setSavedCount(1)}} onCancel={()=>clearContext('Pending proposal cancelled. Start a new command.')} onBusy={setMutationBusy} /> : interpretation.result.status === 'financial' ? <FinancialResponse answer={interpretation.result.answer} /> : interpretation.result.status === 'clarification' ? <>
              <p className="mt-3 text-sm font-medium">{interpretation.result.question}</p>
              <label className="mt-3 block text-xs font-medium">{t("Additional details")}<textarea rows={2} maxLength={2000} value={answer} onChange={event => setAnswer(event.target.value)} onKeyDown={event => { if (event.key === ' ') event.stopPropagation() }} className="mt-1 w-full rounded-control border border-line px-3 py-2 text-sm" /></label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={!answer.trim() || interpretation.loading || (clarificationRecording.current && busy)} onClick={() => void runInterpretation(answer, 'manual', clarificationContext.current)} className="min-h-11 rounded-control bg-primary px-3 text-xs font-semibold text-white disabled:opacity-50">{t("Use clarification")}</button>
                {!busy && <button type="button" disabled={interpretation.loading} onClick={() => {
                  clarificationRecording.current = true
                  transcriptionRequest.current?.abort()
                  cancelInterpretation()
                  setTranscription({ status: 'idle', error: '' })
                  void recording.recordAgain()
                }} className="min-h-11 rounded-control border border-line px-3 text-xs font-medium">{t("Answer by voice")}</button>}
              </div>
              <p className="mt-2 text-xs leading-5 text-muted">{t("Your reply is combined with the original command. You can also revise the full command above.")}</p>
            </> : interpretation.result.status==='proposals' ? <TransactionReview proposals={interpretation.result.proposals} conversation={interpretation.result.conversation ? {id:interpretation.result.conversation.id,revision:interpretation.result.conversation.revision}:undefined} onBusy={setMutationBusy} onDraftChange={draftsChanged} onSaved={count=>{pendingDrafts.current=undefined;setConversationStamp(previous=>previous?{...previous,expiresAt:Date.now()+previous.ttlSeconds*1000}:null);setSavedCount(count);onSaved?.(count);onClose()}} /> : null}
          </section>}
        </div>
    </Modal>
    </>
  )
}
