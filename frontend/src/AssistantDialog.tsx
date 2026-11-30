import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Mic } from 'lucide-react'
import Modal from './Modal'
import AudioWaveform from './AudioWaveform'
import { useAudioRecording } from './useAudioRecording'
import { interpretCommand, transcribeAudio } from './api'
import type { ClarificationContext, InterpretationResponse, TransactionProposal } from '@fintrk/transactions'
import TransactionReview from './TransactionReview'

export default function AssistantDialog({ onClose }: { onClose: () => void }) {
  const recording = useAudioRecording()
  const descriptionId = useId()
  const [command, setCommand] = useState('')
  const [commandSource, setCommandSource] = useState<TransactionProposal['source']>('manual')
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

  const runInterpretation = useCallback(async (text: string, source: TransactionProposal['source'], context: (ClarificationContext & { source: TransactionProposal['source'] }) | null = null) => {
    cancelInterpretation()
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
      const result = await interpretCommand(text, effectiveSource, controller.signal, context ? { command: context.command, question: context.question } : undefined)
      if (!controller.signal.aborted) {
        clarificationContext.current = result.status === 'clarification' ? { command: result.contextText ?? (context ? `${context.command}\n${text}` : text), question: result.question, source: effectiveSource } : null
        if (result.status === 'clarification') setAnswer('')
        setInterpretation({ loading: false, result, error: '' })
      }
    } catch (error) {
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
    <Modal title="FinTrk assistant" onClose={onClose} closeLabel="Close assistant" descriptionId={descriptionId}>
        <span className="mb-5 flex size-12 items-center justify-center rounded-full bg-secondary text-primary"><Mic size={24} aria-hidden="true" /></span>
        <p id={descriptionId} className="text-sm leading-6 text-muted">Record up to 30 seconds. After stopping, audio is sent to Groq for transcription and the text is interpreted. With a configured provider, text is sent to Groq. Review and edit the proposals. Transactions are saved only after you explicitly confirm. Background wake-word detection is not available.</p>
        <p className="mt-2 text-xs leading-5 text-muted">Automatic language detection: English, Hindi, Hinglish, Marathi, Gujarati and Bengali.</p>
        <p className="mt-4 text-xs font-medium text-muted">Microphone permission: {recording.permission}</p>
        <p role="status" className="mt-2 text-sm font-semibold text-primary">{transcription.status === 'transcribing' ? 'Transcribing…' : transcription.status === 'done' ? 'Transcription ready · You can edit the text below' : recording.status === 'requesting' ? 'Waiting for browser microphone permission…' : recording.status === 'listening' ? 'Listening · Recording' : recording.status === 'stopping' ? 'Finishing recording…' : recording.status === 'recorded' ? 'Recording ready for playback' : recording.status === 'idle' ? 'Microphone idle · Text input ready' : 'Recording unavailable'}</p>
        {recording.error && <p role="alert" className="mt-3 text-sm leading-6 text-error">{recording.error}</p>}
        {transcription.error && <p role="alert" className="mt-3 text-sm leading-6 text-error">{transcription.error}</p>}
        <AudioWaveform analyser={recording.analyser} />
        <p aria-label="Recording duration" className="text-center text-sm font-medium tabular-nums">00:{String(recording.duration).padStart(2, '0')} / 00:30</p>
        {recording.audioUrl && <audio ref={playback} controls src={recording.audioUrl} aria-label="Recorded audio playback" className="mt-4 w-full" />}
        <div className="my-5 flex flex-wrap gap-3">
          {recording.status === 'listening' && <button type="button" onClick={recording.stop} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">Stop recording</button>}
          {!busy && <button type="button" onClick={() => {
            transcriptionRequest.current?.abort()
            clarificationContext.current = null
            clarificationRecording.current = false
            resetInterpretation()
            setAnswer('')
            setCommand('')
            setCommandSource('manual')
            setTranscription({ status: 'idle', error: '' })
            void recording.recordAgain()
          }} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">Record again</button>}
          <button type="button" onClick={onClose} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium">{savedCount ? 'Done' : 'Cancel'}</button>
        </div>
        <div className="border-t border-line pt-4">
          <label htmlFor="text-command" className="text-sm font-medium">{commandSource === 'voice' ? 'Transcription' : 'Text command'}</label>
          <textarea ref={commandInput} id="text-command" rows={3} maxLength={2000} value={command} onChange={event => {
            if (busy) recording.cancel()
            transcriptionRequest.current?.abort()
            clarificationContext.current = null
            clarificationRecording.current = false
            resetInterpretation()
            setAnswer('')
            if (transcription.status === 'transcribing') setTranscription({ status: 'idle', error: '' })
            setCommand(event.target.value)
            if (transcription.status !== 'done') setCommandSource('manual')
          }} onKeyDown={event => { if (event.key === ' ') event.stopPropagation() }} placeholder="Type a command instead" className="mt-2 min-h-11 w-full rounded-control border border-line bg-surface px-3 py-2 text-sm" />
          <p className="mt-2 text-xs leading-5 text-muted">Review the proposals and confirm explicitly to save. Cancelling discards unsaved drafts.</p>
          <button type="button" disabled={!command.trim() || savedCount > 0 || interpretation.loading || transcription.status === 'transcribing'} onClick={() => {
            clarificationContext.current = null
            void runInterpretation(command, commandSource)
          }} className="mt-4 min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{interpretation.loading ? 'Interpreting…' : 'Interpret command'}</button>
          {interpretation.error && <p role="alert" className="mt-3 text-sm text-error">{interpretation.error}</p>}
          {interpretation.result && <section ref={resultSection} tabIndex={-1} aria-label={interpretation.result.status === 'proposals' ? 'Transaction proposals' : 'Clarification needed'} className="mt-5 rounded-card border border-line bg-surface p-4">
            <h3 className="text-sm font-semibold">{interpretation.result.status === 'proposals' ? 'Review transaction proposals' : 'Clarification needed'}</h3>
            <p className="mt-2 text-xs leading-5 text-muted">{savedCount ? 'Confirmed transactions have been saved.' : interpretation.result.notice}</p>
            {interpretation.result.status === 'clarification' ? <>
              <p className="mt-3 text-sm font-medium">{interpretation.result.question}</p>
              <label className="mt-3 block text-xs font-medium">Additional details<textarea rows={2} maxLength={2000} value={answer} onChange={event => setAnswer(event.target.value)} onKeyDown={event => { if (event.key === ' ') event.stopPropagation() }} className="mt-1 w-full rounded-control border border-line px-3 py-2 text-sm" /></label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={!answer.trim() || interpretation.loading || (clarificationRecording.current && busy)} onClick={() => void runInterpretation(answer, 'manual', clarificationContext.current)} className="min-h-11 rounded-control bg-primary px-3 text-xs font-semibold text-white disabled:opacity-50">Use clarification</button>
                {!busy && <button type="button" disabled={interpretation.loading} onClick={() => {
                  clarificationRecording.current = true
                  transcriptionRequest.current?.abort()
                  cancelInterpretation()
                  setTranscription({ status: 'idle', error: '' })
                  void recording.recordAgain()
                }} className="min-h-11 rounded-control border border-line px-3 text-xs font-medium">Answer by voice</button>}
              </div>
              <p className="mt-2 text-xs leading-5 text-muted">Your reply is combined with the original command. You can also revise the full command above.</p>
            </> : <TransactionReview proposals={interpretation.result.proposals} onSaved={setSavedCount} />}
          </section>}
        </div>
    </Modal>
  )
}
