import { emptyReference, emptyChanges } from './transactionCorrections.ts'
import { expect, test, vi } from 'vitest'
import { createGroqInterpreter } from './groqInterpretation.ts'
import { readConfig } from './config.ts'

const mocks = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('groq-sdk', () => ({ default: class { chat = { completions: { create: mocks.create } } } }))

test('requests multilingual structured extraction with configured model, India clock and schema', async () => {
  mocks.create.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ clarification: 'How much did you spend?', transactions: [] }) } }] })
  const interpret = createGroqInterpreter(readConfig({ GROQ_API_KEY: 'test-only-key' }))
  const signal = new AbortController().signal
  await expect(interpret('चाय पर खर्च किए', new Date('2026-11-29T18:40Z'), signal)).resolves.toMatchObject({ clarification: 'How much did you spend?' })
  const [options, requestOptions] = mocks.create.mock.calls[0]
  expect(options.model).toBe('qwen/qwen3.8-27b')
  expect(options.response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true } })
  expect(options.messages[0].content).toContain('2026-11-30')
  expect(options.messages[1]).toEqual({ role: 'user', content: 'चाय पर खर्च किए' })
  expect(requestOptions.signal).toBe(signal)
})

test.each(['not-json', '{"transactions":[]}', '{}'])('rejects invalid model content: %s', async content => {
  mocks.create.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content } }] })
  const interpret = createGroqInterpreter(readConfig({ GROQ_API_KEY: 'test-only-key' }))
  await expect(interpret('spent 40 on tea', new Date(), new AbortController().signal)).rejects.toThrow()
})

test('does not accept truncated model responses', async () => {
  mocks.create.mockResolvedValue({ choices: [{ finish_reason: 'length', message: { content: '{}' } }] })
  await expect(createGroqInterpreter(readConfig({ GROQ_API_KEY: 'test-only-key' }))('text', new Date(), new AbortController().signal)).rejects.toThrow('Incomplete')
})

test('retries malformed structured extraction once and validates the replacement',async()=>{
 mocks.create.mockClear()
 mocks.create.mockRejectedValueOnce(Object.assign(new Error('invalid structured JSON'),{status:400,code:'json_validate_failed'})).mockResolvedValueOnce({choices:[{finish_reason:'stop',message:{content:JSON.stringify({clarification:'Which amount?',transactions:[]})}}]})
 const signal=new AbortController().signal
 expect(await createGroqInterpreter(readConfig({GROQ_API_KEY:'test-only-key'}))('unrecognized wording',new Date(),signal)).toMatchObject({clarification:'Which amount?'})
 expect(mocks.create).toHaveBeenCalledTimes(2)
 expect(mocks.create.mock.calls.every(call=>call[1].signal===signal)).toBe(true)
})

test('does not retry authentication, quota or cancelled requests',async()=>{
 for(const failure of [{status:401},{status:429}]){
 mocks.create.mockReset();mocks.create.mockRejectedValue(Object.assign(new Error('Unavailable'),failure))
 await expect(createGroqInterpreter(readConfig({GROQ_API_KEY:'test-only-key'}))('wording',new Date(),new AbortController().signal)).rejects.toThrow()
 expect(mocks.create).toHaveBeenCalledTimes(1)
 }
 mocks.create.mockReset();const controller=new AbortController();controller.abort()
 mocks.create.mockRejectedValue(new SyntaxError('Aborted malformed content'))
 await expect(createGroqInterpreter(readConfig({GROQ_API_KEY:'test-only-key'}))('wording',new Date(),controller.signal)).rejects.toThrow()
 expect(mocks.create).toHaveBeenCalledTimes(1)
})

test('structured extraction supports corrections without model-selected records or database access',async () => {
 const correction={intent:'UPDATE_TRANSACTION',language:'Hinglish',reference:{...emptyReference,description:'petrol',date:'yesterday',amountPaise:50000,amountEvidence:'500'},changes:{...emptyChanges,amountPaise:45000,amountEvidence:'450'}}
 mocks.create.mockResolvedValue({choices:[{finish_reason:'stop',message:{content:JSON.stringify({clarification:null,transactions:[],query:null,correction})}}]})
 const result=await createGroqInterpreter(readConfig({GROQ_API_KEY:'test-only-key'}))('Kal ka petrol expense 500 nahi 450 tha.',new Date('2026-12-04T10:00Z'),new AbortController().signal)
 expect(result).toMatchObject({correction})
 const options=mocks.create.mock.lastCall![0]
 expect(options.messages[0].content).toContain('Never output IDs, select records')
 expect(options.response_format.json_schema.schema.properties.correction).toBeDefined()
 expect(options.messages[1].content).toBe('Kal ka petrol expense 500 nahi 450 tha.')
})
