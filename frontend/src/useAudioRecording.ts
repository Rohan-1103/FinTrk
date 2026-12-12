import { useCallback, useEffect, useRef, useState } from 'react'

type RecordingState = {
  status: 'idle' | 'requesting' | 'listening' | 'stopping' | 'recorded' | 'error'
  permission: 'Not requested' | 'Requesting' | 'Granted' | 'Denied' | 'Unavailable'
  duration: number
  audioUrl: string
  audioBlob: Blob | null
  error: string
  analyser: AnalyserNode | null
}
type Resources = {
  stream?: MediaStream
  recorder?: MediaRecorder
  context?: AudioContext
  source?: MediaStreamAudioSourceNode
  analyser?: AnalyserNode
  timer?: ReturnType<typeof setTimeout>
  interval?: ReturnType<typeof setInterval>
}

export function useAudioRecording(autoStart=true) {
  const [state, setState] = useState<RecordingState>({ status: 'requesting', permission: 'Requesting', duration: 0, audioUrl: '', audioBlob: null, error: '', analyser: null })
  const resources = useRef<Resources>({})
  const generation = useRef(0)
  const audioUrl = useRef('')

  const revokeAudio = useCallback(() => {
    if (audioUrl.current) URL.revokeObjectURL(audioUrl.current)
    audioUrl.current = ''
  }, [])

  const release = useCallback((discard: boolean) => {
    const current = resources.current
    clearTimeout(current.timer)
    clearInterval(current.interval)
    if (current.recorder) {
      if (discard) {
        current.recorder.onstop = null
        current.recorder.ondataavailable = null
        current.recorder.onerror = null
      }
      if (current.recorder.state !== 'inactive') current.recorder.stop()
    }
    current.stream?.getTracks().forEach(track => track.stop())
    current.stream = undefined
    current.source?.disconnect()
    current.source = undefined
    current.analyser?.disconnect()
    current.analyser = undefined
    if (current.context && current.context.state !== 'closed') void current.context.close().catch(() => {})
    current.context = undefined
    if (discard) resources.current = {}
  }, [])

  const fail = useCallback((token: number, error: unknown) => {
    if (token !== generation.current) return
    generation.current++
    release(true)
    const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : ''
    const denied = name === 'NotAllowedError' || name === 'SecurityError'
    const message = denied ? 'Microphone permission was denied. Allow microphone access in your browser settings, or type a command below.'
      : name === 'NotFoundError' ? 'No microphone was found. Connect a microphone, or type a command below.'
      : name === 'NotReadableError' ? 'The microphone is unavailable or in use by another app. Try again, or type below.'
      : 'Unable to record audio. Try again, or use the text-command field below.'
    setState(previous => ({ ...previous, status: 'error', permission: denied ? 'Denied' : previous.permission === 'Granted' ? 'Granted' : 'Unavailable', error: message, analyser: null }))
  }, [release])

  const stop = useCallback(() => {
    if (resources.current.recorder?.state !== 'recording') return
    setState(previous => ({ ...previous, status: 'stopping', analyser: null }))
    release(false)
  }, [release])

  const start = useCallback(async () => {
    const token = ++generation.current
    release(true)
    revokeAudio()
    setState({ status: 'requesting', permission: 'Requesting', duration: 0, audioUrl: '', audioBlob: null, error: '', analyser: null })
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof AudioContext === 'undefined') {
      setState(previous => ({ ...previous, status: 'error', permission: 'Unavailable', error: 'Audio recording is not supported in this browser. Use a supported browser on HTTPS or localhost, or type a command below.' }))
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (token !== generation.current) { stream.getTracks().forEach(track => track.stop()); return }
      const current = resources.current
      current.stream = stream
      setState(previous => ({ ...previous, permission: 'Granted' }))
      const context = new AudioContext()
      current.context = context
      const analyser = context.createAnalyser()
      analyser.fftSize = 256
      current.analyser = analyser
      const source = context.createMediaStreamSource(stream)
      current.source = source
      source.connect(analyser)
      await context.resume()
      if (token !== generation.current) return
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type))
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      current.recorder = recorder
      const chunks: Blob[] = []
      recorder.ondataavailable = event => { if (token === generation.current && event.data.size > 0) chunks.push(event.data) }
      recorder.onerror = () => fail(token, new Error('Recording failed'))
      recorder.onstop = () => {
        if (token !== generation.current) return
        release(false)
        if (chunks.length === 0) { fail(token, new Error('No audio captured')); return }
        const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0].type })
        audioUrl.current = URL.createObjectURL(blob)
        setState(previous => ({ ...previous, status: 'recorded', audioUrl: audioUrl.current, audioBlob: blob, analyser: null }))
        recorder.ondataavailable = null
        recorder.onstop = null
        recorder.onerror = null
        current.recorder = undefined
      }
      recorder.start(250)
      const startedAt = Date.now()
      setState(previous => ({ ...previous, status: 'listening', analyser }))
      current.interval = setInterval(() => {
        if (token === generation.current) setState(previous => ({ ...previous, duration: Math.min(30, Math.floor((Date.now() - startedAt) / 1000)) }))
      }, 200)
      current.timer = setTimeout(() => {
        if (token === generation.current) {
          setState(previous => ({ ...previous, duration: 30 }))
          stop()
        }
      }, 30_000)
    } catch (error) { fail(token, error) }
  }, [fail, release, revokeAudio, stop])

  useEffect(() => {
    if(autoStart&&navigator.onLine!==false&&document.visibilityState!=='hidden')void start()
    else setState(previous=>({...previous,status:'idle',permission:autoStart?'Unavailable':'Not requested'}))
    return () => { generation.current++; release(true); revokeAudio() }
  }, [autoStart, start, release, revokeAudio])

  const cancel = useCallback(() => {
    generation.current++
    release(true)
    revokeAudio()
    setState(previous => ({ ...previous, status: 'idle', duration: 0, audioUrl: '', audioBlob: null, error: '', analyser: null }))
  }, [release, revokeAudio])

  useEffect(()=>{
    const hidden=()=>{if(document.visibilityState==='hidden')cancel()}
    document.addEventListener('visibilitychange',hidden)
    window.addEventListener('pagehide',cancel)
    window.addEventListener('fintrk:stop-microphone',cancel)
    return()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',cancel);window.removeEventListener('fintrk:stop-microphone',cancel)}
  },[cancel])

  return { ...state, stop, cancel, recordAgain: start }
}
