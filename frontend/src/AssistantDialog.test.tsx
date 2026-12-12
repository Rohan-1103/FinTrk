import { transactionApi, transactionRequest, withTransactionApi } from './test/transactionApi'
import { StrictMode, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import AssistantDialog from './AssistantDialog'
import { ApplicationRoutes } from './App'
import { loadTransactions } from './transactionStorage'
import { reportingDate } from './financialCalculations'
import type { TransactionProposal } from '@fintrk/transactions'

const streams: { getTracks: () => { stop: ReturnType<typeof vi.fn> }[] }[] = []
const contexts: MockAudioContext[] = []
const recorders: MockRecorder[] = []
const getUserMedia = vi.fn()
const draw = { clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), strokeStyle: '', lineWidth: 0 }
const frameRequest = vi.fn(() => 1)
const frameCancel = vi.fn()
const createAudioUrl = vi.fn(() => 'blob:temporary-audio')
const revokeAudioUrl = vi.fn()
const transcriptionFetch = vi.fn()

function makeStream() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
  const stream = { getTracks: () => tracks }
  streams.push(stream)
  return stream
}

class MockAudioContext {
  state = 'suspended'
  analyser = { fftSize: 256, getByteTimeDomainData: vi.fn((samples: Uint8Array) => samples.fill(128)), disconnect: vi.fn() }
  source = { connect: vi.fn(), disconnect: vi.fn() }
  createAnalyser = vi.fn(() => this.analyser)
  createMediaStreamSource = vi.fn(() => this.source)
  resume = vi.fn(async () => { this.state = 'running' })
  close = vi.fn(async () => { this.state = 'closed' })
  constructor() { contexts.push(this) }
}

class MockRecorder {
  static isTypeSupported = vi.fn((type: string) => type === 'audio/webm;codecs=opus')
  state = 'inactive'
  mimeType = 'audio/webm;codecs=opus'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  includeAudio = true
  start = vi.fn(() => { this.state = 'recording' })
  stop = vi.fn(() => {
    this.state = 'inactive'
    // MediaRecorder delivers the last chunk and stop event asynchronously.
    void Promise.resolve().then(() => {
      if (this.includeAudio) this.ondataavailable?.({ data: new Blob(['mock audio bytes'], { type: this.mimeType }) })
      this.onstop?.(new Event('stop'))
    })
  })
  constructor() { recorders.push(this) }
}

function DialogHost() {
  const [open, setOpen] = useState(true)
  return open ? <AssistantDialog onClose={() => setOpen(false)} /> : <p>Assistant closed</p>
}

async function settle() { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
async function openDialog() { const view = render(<DialogHost />); await settle(); return view }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  streams.length = 0
  contexts.length = 0
  recorders.length = 0
  vi.clearAllMocks()
  getUserMedia.mockReset().mockImplementation(async () => makeStream())
  MockRecorder.isTypeSupported.mockImplementation(type => type === 'audio/webm;codecs=opus')
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('MediaRecorder', MockRecorder)
  transcriptionFetch.mockReset().mockImplementation(async (path: string) => path === '/api/assistant/interpret'
    ? new Response(JSON.stringify({ status: 'clarification', question: 'Please provide an exact amount.', mode: 'parser', notice: 'Limited parser' }))
    : new Response(JSON.stringify({ error: 'Speech transcription is not configured on the server. You can type your command instead.' }), { status: 503 }))
  vi.stubGlobal('fetch', withTransactionApi(transcriptionFetch))
  vi.stubGlobal('AudioContext', MockAudioContext)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', frameRequest)
  vi.stubGlobal('cancelAnimationFrame', frameCancel)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createAudioUrl
    static revokeObjectURL = revokeAudioUrl
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => draw as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('central microphone activation requests native permission and starts recording', async () => {
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)
  expect(getUserMedia).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Microphone: open assistant' }))
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for browser microphone permission')
  expect(screen.getByText('Microphone permission: Requesting')).toBeInTheDocument()
  await settle()
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
  expect(getUserMedia).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Microphone permission: Granted')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Listening · Recording')
  expect(recorders[0].start).toHaveBeenCalledWith(250)
  expect(contexts[0].source.connect).toHaveBeenCalledWith(contexts[0].analyser)
  expect(contexts[0].analyser.getByteTimeDomainData).toHaveBeenCalled()
  expect(draw.stroke).toHaveBeenCalled()
  expect(frameRequest).toHaveBeenCalled()
})

test('stop releases microphone and audio resources and enables in-memory playback', async () => {
  await openDialog()
  act(() => { vi.advanceTimersByTime(2_000) })
  expect(screen.getByLabelText('Recording duration')).toHaveTextContent('00:02 / 00:30')
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  expect(contexts[0].source.disconnect).toHaveBeenCalled()
  expect(contexts[0].analyser.disconnect).toHaveBeenCalled()
  await settle()
  expect(screen.getByRole('status')).toHaveTextContent('Recording ready for playback')
  expect(screen.getByLabelText('Recorded audio playback')).toHaveAttribute('src', 'blob:temporary-audio')
  expect(screen.getByLabelText('Recorded audio playback')).toHaveAttribute('controls')
  expect(createAudioUrl).toHaveBeenCalledWith(expect.any(Blob))
  expect(frameCancel).toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Stop recording' })).not.toBeInTheDocument()
})

test.each(['Cancel', 'Close assistant'])('%s stops recording, discards audio and clears timers', async label => {
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: label }))
  await settle()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(recorders[0].stop).toHaveBeenCalledTimes(1)
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  expect(frameCancel).toHaveBeenCalled()
  expect(createAudioUrl).not.toHaveBeenCalled()
  act(() => { vi.runOnlyPendingTimers() })
  expect(vi.getTimerCount()).toBe(0)
})

test('Escape closes the dialog and cleans up recording', async () => {
  await openDialog()
  fireEvent.keyDown(screen.getByLabelText('Text command'), { key: 'Escape' })
  await settle()
  expect(recorders[0].stop).toHaveBeenCalledTimes(1)
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('timeout stops at 30 seconds and retains playback until closing', async () => {
  await openDialog()
  await act(async () => { vi.advanceTimersByTime(30_000); await Promise.resolve() })
  expect(screen.getByLabelText('Recording duration')).toHaveTextContent('00:30 / 00:30')
  expect(recorders[0].stop).toHaveBeenCalledTimes(1)
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(screen.getByLabelText('Recorded audio playback')).toBeInTheDocument()
  act(() => { vi.advanceTimersByTime(30_000) })
  expect(recorders[0].stop).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Close assistant' }))
  expect(revokeAudioUrl).toHaveBeenCalledWith('blob:temporary-audio')
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  expect(HTMLMediaElement.prototype.load).toHaveBeenCalled()
})

test('record again revokes prior audio and starts a fresh recording with a reset duration', async () => {
  await openDialog()
  act(() => { vi.advanceTimersByTime(2_000) })
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Record again' }))
  await settle()
  expect(getUserMedia).toHaveBeenCalledTimes(2)
  expect(revokeAudioUrl).toHaveBeenCalledWith('blob:temporary-audio')
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  expect(screen.queryByLabelText('Recorded audio playback')).not.toBeInTheDocument()
  expect(screen.getByLabelText('Recording duration')).toHaveTextContent('00:00 / 00:30')
  expect(recorders[1].start).toHaveBeenCalled()
})

test.each([
  ['NotAllowedError', 'permission was denied', 'Denied'],
  ['NotFoundError', 'No microphone was found', 'Unavailable'],
  ['NotReadableError', 'in use by another app', 'Unavailable'],
])('handles %s with a text-command fallback', async (name, message, permission) => {
  getUserMedia.mockRejectedValueOnce(new DOMException('Microphone unavailable', name))
  await openDialog()
  expect(screen.getByRole('alert')).toHaveTextContent(message)
  expect(screen.getByText(`Microphone permission: ${permission}`)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'Spent 40 rupees on chai' } })
  expect(screen.getByLabelText('Text command')).toHaveValue('Spent 40 rupees on chai')
  expect(screen.getByText('Review the proposals and confirm explicitly to save. Cancelling discards unsaved drafts.')).toBeInTheDocument()
  expect(recorders).toHaveLength(0)
})

test.each(['mediaDevices', 'MediaRecorder', 'AudioContext'])('handles unsupported %s without requesting microphone access', async missing => {
  if (missing === 'mediaDevices') vi.stubGlobal('navigator', {})
  else vi.stubGlobal(missing, undefined)
  await openDialog()
  expect(screen.getByRole('alert')).toHaveTextContent('not supported in this browser')
  expect(screen.getByLabelText('Text command')).toBeInTheDocument()
  expect(getUserMedia).not.toHaveBeenCalled()
})

test('a permission request resolved after cancellation stops all late tracks without recording', async () => {
  let resolve!: (stream: ReturnType<typeof makeStream>) => void
  getUserMedia.mockReturnValueOnce(new Promise(result => { resolve = result }))
  render(<DialogHost />)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  const stream = makeStream()
  await act(async () => { resolve(stream); await Promise.resolve() })
  expect(stream.getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(recorders).toHaveLength(0)
  expect(contexts).toHaveLength(0)
})

test('unmounting while recording releases all resources and ignores late recording events', async () => {
  const view = await openDialog()
  const oldHandler = recorders[0].onstop
  view.unmount()
  await settle()
  oldHandler?.(new Event('stop'))
  expect(createAudioUrl).not.toHaveBeenCalled()
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  act(() => { vi.runOnlyPendingTimers() })
  expect(vi.getTimerCount()).toBe(0)
})

test('recorder errors release resources and leave the text fallback available', async () => {
  await openDialog()
  act(() => { recorders[0].onerror?.(new Event('error')) })
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to record audio')
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(createAudioUrl).not.toHaveBeenCalled()
})

test('a recording with no audio chunks shows an error rather than a fake playback', async () => {
  await openDialog()
  recorders[0].includeAudio = false
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to record audio')
  expect(createAudioUrl).not.toHaveBeenCalled()
})

test('uses the browser default recording format when preferred MIME types are unsupported', async () => {
  MockRecorder.isTypeSupported.mockReturnValue(false)
  await openDialog()
  expect(screen.getByRole('status')).toHaveTextContent('Listening')
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByLabelText('Recorded audio playback')).toBeInTheDocument()
})

test('StrictMode discards superseded permission results and cleans up every stream', async () => {
  const view = render(<StrictMode><AssistantDialog onClose={() => {}} /></StrictMode>)
  await settle()
  expect(recorders).toHaveLength(1)
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  view.unmount()
  await settle()
  expect(streams.every(stream => stream.getTracks().every(track => track.stop.mock.calls.length === 1))).toBe(true)
  expect(contexts.every(context => context.close.mock.calls.length === 1)).toBe(true)
})

test('audio context initialization failure releases an already granted microphone', async () => {
  vi.stubGlobal('AudioContext', class extends MockAudioContext {
    constructor() {
      super()
      this.resume.mockRejectedValueOnce(new Error('Audio context unavailable'))
    }
  })
  await openDialog()
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to record audio')
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  expect(recorders).toHaveLength(0)
})

test('cancelling during context startup cleans resources before resume completes', async () => {
  let resume!: () => void
  vi.stubGlobal('AudioContext', class extends MockAudioContext {
    constructor() {
      super()
      this.resume.mockImplementationOnce(() => new Promise<void>(resolve => { resume = resolve }))
    }
  })
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await act(async () => { resume(); await Promise.resolve() })
  expect(streams[0].getTracks().every(track => track.stop.mock.calls.length === 1)).toBe(true)
  expect(contexts[0].close).toHaveBeenCalledTimes(1)
  expect(recorders).toHaveLength(0)
})

test.each([
  'Spent forty rupees on tea', 'चाय पर चालीस रुपये खर्च किए', 'Aaj chai pe forty rupees spend kiye',
  'चहासाठी चाळीस रुपये खर्च केले', 'ચા માટે ચાલીસ રૂપિયા ખર્ચ્યા', 'চায়ের জন্য চল্লিশ টাকা খরচ করেছি',
])('shows and allows editing the actual returned transcription: %s', async text => {
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ text })))
  const before = localStorage.getItem('fintrk.transactions')
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByRole('status')).toHaveTextContent('Transcription ready')
  expect(screen.getByLabelText('Transcription')).toHaveValue(text)
  fireEvent.change(screen.getByLabelText('Transcription'), { target: { value: `${text} edited` } })
  expect(screen.getByLabelText('Transcription')).toHaveValue(`${text} edited`)
  expect(localStorage.getItem('fintrk.transactions')).toBe(before)
  expect(transcriptionFetch.mock.calls.filter(call => call[0] === '/api/voice/transcribe')).toHaveLength(1)
  const [path, options] = transcriptionFetch.mock.calls[0]
  expect(path).toBe('/api/voice/transcribe')
  expect(options.method).toBe('POST')
  const audio = options.body.get('audio') as File
  expect(audio.name).toBe('recording.webm')
  expect(audio.size).toBeGreaterThan(0)
  expect(options.headers).not.toHaveProperty('Content-Type')
})

test('displays Transcribing and ignores a pending response after record again', async () => {
  let resolve!: (response: Response) => void
  transcriptionFetch.mockReturnValueOnce(new Promise(result => { resolve = result }))
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByRole('status')).toHaveTextContent('Transcribing')
  const signal = transcriptionFetch.mock.calls[0][1].signal as AbortSignal
  fireEvent.click(screen.getByRole('button', { name: 'Record again' }))
  expect(signal.aborted).toBe(true)
  resolve(new Response(JSON.stringify({ text: 'old recording transcript' })))
  await settle()
  expect(screen.getByRole('status')).toHaveTextContent('Listening')
  expect(screen.getByLabelText('Text command')).toHaveValue('')
})

test('cancelling aborts the upload and prevents a late transcription from being retained', async () => {
  let resolve!: (response: Response) => void
  transcriptionFetch.mockReturnValueOnce(new Promise(result => { resolve = result }))
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  const signal = transcriptionFetch.mock.calls[0][1].signal as AbortSignal
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(signal.aborted).toBe(true)
  resolve(new Response(JSON.stringify({ text: 'discarded transcript' })))
  await settle()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByText('discarded transcript')).not.toBeInTheDocument()
  expect(revokeAudioUrl).toHaveBeenCalled()
})

test('typing instead of waiting cancels transcription and preserves manual text', async () => {
  let resolve!: (response: Response) => void
  transcriptionFetch.mockReturnValueOnce(new Promise(result => { resolve = result }))
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'My manual command' } })
  resolve(new Response(JSON.stringify({ text: 'late automatic transcript' })))
  await settle()
  expect(screen.getByLabelText('Text command')).toHaveValue('My manual command')
})

test('missing credentials and network failures leave a usable text fallback', async () => {
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('Speech transcription is not configured')
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'Typed expense' } })
  expect(screen.getByLabelText('Text command')).toHaveValue('Typed expense')
  fireEvent.click(screen.getByRole('button', { name: 'Record again' }))
  await settle()
  transcriptionFetch.mockRejectedValueOnce(new TypeError('Network down'))
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to reach the transcription service')
  expect(screen.getByLabelText('Text command')).toBeInTheDocument()
})

test('empty speech is shown as an error without invented text', async () => {
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ text: ' ' })))
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('No speech was recognized')
  expect(screen.getByLabelText('Text command')).toHaveValue('')
})

test('a stuck transcription times out and aborts the upload', async () => {
  transcriptionFetch.mockReturnValueOnce(new Promise(() => {}))
  await openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  act(() => { vi.advanceTimersByTime(35_000) })
  expect(screen.getByRole('alert')).toHaveTextContent('Transcription timed out')
  expect(transcriptionFetch.mock.calls[0][1].signal.aborted).toBe(true)
})

const proposalResponse = {
  status: 'proposals', mode: 'parser', notice: 'Limited deterministic parser: English numeric commands only.',
  proposals: [{ type: 'expense', amountPaise: 4025, description: 'Chai', category: 'Food & Drink', paymentMethod: 'Unspecified', dateTime: '2026-11-29T09:00:00.000Z', source: 'manual' }],
}

test('manual text displays validated transaction proposals and limitations without saving', async () => {
  const before = localStorage.getItem('fintrk.transactions')
  await openDialog()
  expect(screen.getByRole('button', { name: 'Interpret command' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent 40.25 on chai' } })
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...proposalResponse, proposals: [...proposalResponse.proposals, { ...proposalResponse.proposals[0], type: 'income', amountPaise: 5000000, description: 'Salary', category: 'Salary' }] })))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  await settle()
  expect(screen.getByRole('region', { name: 'Transaction proposals' })).toBeInTheDocument()
  expect(screen.getByText('₹40.25')).toHaveClass('text-error')
  expect(screen.getByText('₹50,000.00')).toHaveClass('text-success')
  expect(screen.getByText('Limited deterministic parser: English numeric commands only.')).toBeInTheDocument()
  const [path, options] = transcriptionFetch.mock.calls[0]
  expect(path).toBe('/api/assistant/interpret')
  expect(JSON.parse(options.body)).toEqual({ text: 'spent 40.25 on chai', source: 'manual' })
  expect(localStorage.getItem('fintrk.transactions')).toBe(before)
  expect(screen.getByRole('button', { name: 'Confirm and save all' })).toBeEnabled()
})

test('a missing amount shows a clarification question without proposals', async () => {
  await openDialog()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent on chai' } })
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'clarification', question: 'How much did you spend on chai?', mode: 'groq', notice: 'Nothing has been saved.' })))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  await settle()
  expect(screen.getByRole('region', { name: 'Clarification needed' })).toHaveTextContent('How much did you spend on chai?')
  expect(screen.queryByRole('region', { name: 'Transaction proposals' })).not.toBeInTheDocument()
})

test('transcribed text is interpreted with a voice source', async () => {
  await openDialog()
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ text: 'चाय पर ४० रुपये खर्च किए' })))
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...proposalResponse, mode: 'groq', proposals: [{ ...proposalResponse.proposals[0], source: 'voice', description: 'चाय', amountPaise: 4000 }] })))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  await settle()
  expect(JSON.parse(transcriptionFetch.mock.calls[1][1].body)).toEqual({ text: 'चाय पर ४० रुपये खर्च किए', source: 'voice' })
  expect(screen.getByText('Source: Voice')).toBeInTheDocument()
  expect(screen.getByLabelText('Description')).toHaveValue('चाय')
})

test('editing text aborts interpretation and ignores stale proposals', async () => {
  let resolve!: (response: Response) => void
  await openDialog()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent 40 on chai' } })
  transcriptionFetch.mockReturnValueOnce(new Promise(result => { resolve = result }))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  expect(screen.getByRole('button', { name: 'Interpreting…' })).toBeDisabled()
  const signal = transcriptionFetch.mock.calls[0][1].signal as AbortSignal
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent 50 on bus' } })
  expect(signal.aborted).toBe(true)
  resolve(new Response(JSON.stringify(proposalResponse)))
  await settle()
  expect(screen.queryByRole('region', { name: 'Transaction proposals' })).not.toBeInTheDocument()
})

test('invalid interpretation responses display an error without partial proposals', async () => {
  await openDialog()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent 40 on chai' } })
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...proposalResponse, proposals: [{ ...proposalResponse.proposals[0], amountPaise: '40' }] })))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('could not be validated')
  expect(screen.queryByRole('region', { name: 'Transaction proposals' })).not.toBeInTheDocument()
})

test('closing the assistant cancels a pending interpretation and clears timers', async () => {
  await openDialog()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent 40 on chai' } })
  transcriptionFetch.mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  const signal = transcriptionFetch.mock.calls[0][1].signal as AbortSignal
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(signal.aborted).toBe(true)
  act(() => { vi.runOnlyPendingTimers() })
  expect(vi.getTimerCount()).toBe(0)
})

function proposal(overrides: Partial<TransactionProposal> = {}): TransactionProposal {
  return { type: 'expense', amountPaise: 4000, description: 'Chai', category: 'Food & Drink', paymentMethod: 'Unspecified', dateTime: new Date().toISOString(), source: 'voice', ...overrides }
}
function reviewResponse(proposals: TransactionProposal[]) {
  return new Response(JSON.stringify({ status: 'proposals', mode: 'groq', notice: 'Review these proposals before confirming.', proposals }))
}
function queueRecording(proposals: TransactionProposal[], text = 'spent 40 on chai') {
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ text }))).mockResolvedValueOnce(reviewResponse(proposals))
}
async function manualReview(proposals: TransactionProposal[]) {
  await openDialog()
  fireEvent.change(screen.getByLabelText('Text command'), { target: { value: 'spent 40 on chai' } })
  transcriptionFetch.mockResolvedValueOnce(reviewResponse(proposals))
  fireEvent.click(screen.getByRole('button', { name: 'Interpret command' }))
  await settle()
}

test('full voice workflow edits multiple proposals, removes one, confirms once and updates dashboard and history', async () => {
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Microphone: open assistant' }))
  await settle()
  queueRecording([proposal(), proposal({ type: 'income', amountPaise: 5000000, description: 'Salary', category: 'Salary' }), proposal({ amountPaise: 10000, description: 'Remove this' })], 'spent 40 on chai, received 50000 as salary and spent 100 on groceries')
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(loadTransactions()).toEqual([])
  const first = within(screen.getByRole('group', { name: 'Transaction 1' }))
  fireEvent.change(first.getByLabelText('Amount (₹)'), { target: { value: '50.25' } })
  fireEvent.change(first.getByLabelText('Description'), { target: { value: 'Bus ride' } })
  fireEvent.change(first.getByLabelText('Category'), { target: { value: 'Transport' } })
  fireEvent.change(first.getByLabelText('Payment method'), { target: { value: 'Cash' } })
  fireEvent.change(first.getByLabelText('Type'), { target: { value: 'income' } })
  fireEvent.change(first.getByLabelText('Type'), { target: { value: 'expense' } })
  const localDate = `${reportingDate(new Date())}T14:30:00`
  fireEvent.change(first.getByLabelText('Date and time (Asia/Kolkata)'), { target: { value: localDate } })
  fireEvent.click(screen.getByRole('button', { name: 'Remove proposal 3' }))
  const review = screen.getByRole('region', { name: 'Transaction proposals' })
  expect(within(review).getByText('₹50.25')).toHaveClass('text-error')
  expect(within(review).getByText('₹50,000.00')).toHaveClass('text-success')
  const writesBefore = transactionRequest.mock.calls.filter(call => call[1]?.method === 'POST').length
  const confirm = screen.getByRole('button', { name: 'Confirm and save all' })
  act(() => { confirm.click(); confirm.click() })
  await settle()
  expect(transactionRequest.mock.calls.filter(call => call[1]?.method === 'POST').length - writesBefore).toBe(1)
  expect(loadTransactions()).toHaveLength(2)
  expect(loadTransactions()[0]).toMatchObject({ amountPaise: 5025, description: 'Bus ride', category: 'Transport', paymentMethod: 'Cash', source: 'voice', dateTime: new Date(`${localDate}+05:30`).toISOString() })
  expect(screen.queryByRole('dialog',{name:'FinTrk assistant'})).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Saved 2 transactions successfully')
  const overview = screen.getByRole('region', { name: 'Financial overview' })
  expect(within(overview).getByText('₹49,949.75')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Transactions' }))
  await settle()
  expect(screen.getByText('Bus ride')).toBeInTheDocument()
  expect(screen.getByText('Salary',{selector:'p'})).toBeInTheDocument()
  expect(screen.queryByText('Remove this')).not.toBeInTheDocument()
})

test('saving from the Transactions route refreshes the underlying history immediately', async () => {
  render(<MemoryRouter initialEntries={['/transactions']}><ApplicationRoutes /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Microphone: open assistant' }))
  await settle()
  queueRecording([proposal()])
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and save all' }))
  await settle()
  expect(screen.getByText('Chai')).toBeInTheDocument()
  expect(screen.queryByText('No transactions yet')).not.toBeInTheDocument()
  expect(loadTransactions()).toHaveLength(1)
})

test('failed batch save preserves every edited draft and succeeds on retry without duplicate IDs', async () => {
  const ids = vi.spyOn(crypto, 'randomUUID')
  await manualReview([proposal(), proposal({ type: 'income', description: 'Gift', category: 'Gifts', amountPaise: 10000 })])
  const generated = ids.mock.calls.length
  const first = within(screen.getByRole('group', { name: 'Transaction 1' }))
  fireEvent.change(first.getByLabelText('Description'), { target: { value: 'Tea and snacks' } })
  fireEvent.change(first.getByLabelText('Amount (₹)'), { target: { value: '55.50' } })
  transactionApi.failWrites = true
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and save all' }))
  await settle()
  expect(loadTransactions()).toEqual([])
  expect(screen.getByRole('alert')).toHaveTextContent('Your draft is preserved')
  expect(first.getByLabelText('Description')).toHaveValue('Tea and snacks')
  expect(first.getByLabelText('Amount (₹)')).toHaveValue('55.50')
  expect(screen.getByRole('group', { name: 'Transaction 2' })).toBeInTheDocument()
  transactionApi.failWrites = false
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and save all' }))
  await settle()
  expect(loadTransactions()).toHaveLength(2)
  expect(new Set(loadTransactions().map(transaction => transaction.id)).size).toBe(2)
  expect(ids.mock.calls.length).toBe(generated)
})

test('invalid edited essentials block the whole batch until corrected', async () => {
  await manualReview([proposal(), proposal({ description: 'Lunch' })])
  const first = within(screen.getByRole('group', { name: 'Transaction 1' }))
  fireEvent.change(first.getByLabelText('Amount (₹)'), { target: { value: '' } })
  fireEvent.change(first.getByLabelText('Description'), { target: { value: '' } })
  fireEvent.change(first.getByLabelText('Date and time (Asia/Kolkata)'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and save all' }))
  await settle()
  expect(loadTransactions()).toEqual([])
  expect(first.getByLabelText('Amount (₹)')).toHaveAttribute('aria-invalid', 'true')
  expect(first.getByLabelText('Description')).toHaveAttribute('aria-invalid', 'true')
  expect(first.getByLabelText('Date and time (Asia/Kolkata)')).toHaveAttribute('aria-invalid', 'true')
})

test('cancellation discards the complete draft without saving', async () => {
  await manualReview([proposal(), proposal({ description: 'Lunch' })])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(loadTransactions()).toEqual([])
})

test('record again clears the review without saving, and removing all proposals disables confirmation', async () => {
  await manualReview([proposal()])
  fireEvent.click(screen.getByRole('button', { name: 'Remove proposal 1' }))
  expect(screen.getByRole('button', { name: 'Confirm and save all' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Record again' }))
  await settle()
  expect(screen.queryByRole('region', { name: 'Transaction proposals' })).not.toBeInTheDocument()
  expect(screen.getByLabelText('Text command')).toHaveValue('')
  expect(screen.getByRole('status')).toHaveTextContent('Listening')
  expect(loadTransactions()).toEqual([])
})

test('a targeted question accepts additional text while retaining the original voice command', async () => {
  await openDialog()
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ text: 'spent on chai' })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'clarification', question: 'How much did you spend on chai?', contextText: 'spent on chai', mode: 'groq', notice: 'Please clarify.' })))
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  fireEvent.change(screen.getByLabelText('Additional details'), { target: { value: '40' } })
  transcriptionFetch.mockResolvedValueOnce(reviewResponse([proposal()]))
  fireEvent.click(screen.getByRole('button', { name: 'Use clarification' }))
  await settle()
  expect(JSON.parse(transcriptionFetch.mock.calls[2][1].body)).toEqual({ text: '40', source: 'voice', clarification: { command: 'spent on chai', question: 'How much did you spend on chai?' } })
  expect(loadTransactions()).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and save all' }))
  await settle()
  expect(loadTransactions()[0]).toMatchObject({ description: 'Chai', amountPaise: 4000, source: 'voice' })
})

test('a targeted question accepts a new voice answer and automatically returns to review', async () => {
  await openDialog()
  transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({ text: 'spent on chai' })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'clarification', question: 'How much did you spend on chai?', contextText: 'spent on chai', mode: 'groq', notice: 'Please clarify.' })))
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Answer by voice' }))
  await settle()
  expect(getUserMedia).toHaveBeenCalledTimes(2)
  queueRecording([proposal()], '40')
  fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  await settle()
  expect(JSON.parse(transcriptionFetch.mock.calls[3][1].body)).toMatchObject({ text: '40', source: 'voice', clarification: { command: 'spent on chai' } })
  expect(screen.getByRole('region', { name: 'Transaction proposals' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and save all' }))
  await settle()
  expect(loadTransactions()).toHaveLength(1)
})


function conversationResult(revision=1,id=crypto.randomUUID(),proposals=proposalResponse.proposals) {
 return {...proposalResponse,proposals,conversation:{id,revision,expiresAt:Date.now()+30_000,ttlSeconds:30}}
}
test('minimizing and expanding preserves edited proposals and releases the microphone',async()=>{
 await openDialog()
 const result=conversationResult()
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'spent 40.25 on chai'}})
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(result)))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 fireEvent.change(screen.getByLabelText('Amount (₹)'),{target:{value:'50.25'}})
 fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Edited chai'}})
 const requests=getUserMedia.mock.calls.length
 fireEvent.click(screen.getByRole('button',{name:'Minimize assistant'}));await settle()
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
 expect(screen.getByRole('button',{name:'Resume assistant'})).toBeInTheDocument()
 expect(document.body.style.overflow).not.toBe('hidden')
 fireEvent.click(screen.getByRole('button',{name:'Resume assistant'}));await settle()
 expect(screen.getByLabelText('Amount (₹)')).toHaveValue('50.25')
 expect(screen.getByLabelText('Description')).toHaveValue('Edited chai')
 expect(getUserMedia).toHaveBeenCalledTimes(requests)
 expect(transactionRequest.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(0)
})
test('follow-up revisions invalidate old review controls and carry edited drafts without auto-saving',async()=>{
 await openDialog()
 const first=conversationResult()
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'spent 40.25 on chai'}})
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(first)))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 const oldConfirmation=screen.getByRole('button',{name:'Confirm and save all'})
 fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Edited chai'}});await settle()
 const next=conversationResult(2,first.conversation.id,[{...first.proposals[0],description:'Edited chai',amountPaise:3500}])
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'Change it to 35.'}})
 expect(oldConfirmation.isConnected).toBe(false)
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(next)))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 const options=transcriptionFetch.mock.calls.filter(call=>call[0]==='/api/assistant/interpret').at(-1)![1]
 expect(options.headers['X-FinTrk-Conversation']).toBe(first.conversation.id)
 expect(options.headers['X-FinTrk-Conversation-Revision']).toBe('1')
 expect(JSON.parse(options.body)).toMatchObject({text:'Change it to 35.',pendingProposals:[{description:'Edited chai'}]})
 expect(loadTransactions()).toEqual([])
 fireEvent.click(screen.getByRole('button',{name:'Confirm and save all'}));await settle()
 const batch=transactionRequest.mock.calls.find(([,options])=>options?.method==='POST')![1]
 expect(JSON.parse(String(batch?.body)).conversation).toEqual({id:first.conversation.id,revision:2})
 expect(loadTransactions()[0]).toMatchObject({amountPaise:3500,description:'Edited chai'})
})
test('New Conversation clears context, pending proposals and transcripts and changes the conversation ID',async()=>{
 await openDialog()
 const first=conversationResult()
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'spent 40.25 on chai'}})
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(first)))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 fireEvent.click(screen.getByRole('button',{name:'New Conversation'}));await settle()
 expect(screen.getByLabelText('Text command')).toHaveValue('')
 expect(screen.queryByRole('region',{name:'Transaction proposals'})).not.toBeInTheDocument()
 expect(transcriptionFetch.mock.calls.some(call=>call[0]===`/api/assistant/conversation/${first.conversation.id}` && call[1]?.method==='DELETE')).toBe(true)
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'What about yesterday?'}})
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({status:'clarification',mode:'parser',notice:'',question:'Give a complete command.'})))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 const latest=transcriptionFetch.mock.calls.filter(call=>call[0]==='/api/assistant/interpret').at(-1)![1]
 expect(latest.headers['X-FinTrk-Conversation']).not.toBe(first.conversation.id)
 expect(localStorage.getItem('fintrk.assistant')).toBeNull()
 expect(loadTransactions()).toEqual([])
})
test('an inactive context expires while minimized and removes old confirmations',async()=>{
 await openDialog()
 const first=conversationResult()
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'spent 40.25 on chai'}})
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(first)))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 fireEvent.click(screen.getByRole('button',{name:'Minimize assistant'}));await settle()
 await act(async()=>{vi.advanceTimersByTime(30_001);await Promise.resolve()})
 fireEvent.click(screen.getByRole('button',{name:'Resume assistant'}));await settle()
 expect(screen.getByText('Conversation expired after inactivity. Start a new command.')).toBeInTheDocument()
 expect(screen.getByLabelText('Text command')).toHaveValue('')
 expect(screen.queryByRole('button',{name:'Confirm and save all'})).not.toBeInTheDocument()
 expect(loadTransactions()).toEqual([])
})
test('a recorded follow-up keeps the conversation reference and remains an unsaved proposal',async()=>{
 await openDialog()
 const first=conversationResult()
 fireEvent.change(screen.getByLabelText('Text command'),{target:{value:'spent 40.25 on chai'}})
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(first)))
 fireEvent.click(screen.getByRole('button',{name:'Interpret command'}));await settle()
 fireEvent.click(screen.getByRole('button',{name:'Record again'}));await settle()
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify({text:'No, I paid through UPI.'})))
 transcriptionFetch.mockResolvedValueOnce(new Response(JSON.stringify(conversationResult(2,first.conversation.id,[{...first.proposals[0],paymentMethod:'UPI'}]))))
 fireEvent.click(screen.getByRole('button',{name:'Stop recording'}));await settle()
 expect(screen.getByLabelText('Payment method')).toHaveValue('UPI')
 const latest=transcriptionFetch.mock.calls.filter(call=>call[0]==='/api/assistant/interpret').at(-1)![1]
 expect(latest.headers['X-FinTrk-Conversation']).toBe(first.conversation.id)
 expect(JSON.parse(latest.body)).toMatchObject({text:'No, I paid through UPI.',source:'voice'})
 expect(loadTransactions()).toEqual([])
})
