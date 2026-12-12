import { expect,test } from 'vitest'
import { matchCorrections,parseCorrectionCommand,validateCorrection,emptyReference,emptyChanges } from './transactionCorrections.ts'
import type { CorrectionIntent,Transaction } from '@fintrk/transactions'
const now=new Date('2026-12-04T10:00Z')
const record=(patch:Partial<Transaction>={}):Transaction => ({id:crypto.randomUUID(),type:'expense',amountPaise:4000,description:'Morning chai at Cafe Rose',category:'Food & Drink',paymentMethod:'Cash',dateTime:'2026-12-04T08:30:00+05:30',source:'voice',...patch})
const intent=(reference:Partial<CorrectionIntent['reference']>={},changes:Partial<CorrectionIntent['changes']>={}):CorrectionIntent => ({intent:'UPDATE_TRANSACTION',reference:{...emptyReference,description:'chai',...reference},changes:{...emptyChanges,amountPaise:3500,amountEvidence:'35',...changes},language:'English'})
test('exact reference matching combines description, merchant, amount, category, payment and India date/time',() => {
  const first=record(),second=record({paymentMethod:'UPI'}),third=record({description:'chai at Another Cafe'}),fourth=record({dateTime:'2026-12-03T08:30:00+05:30'})
  const query=intent({merchant:'Cafe Rose',amountPaise:4000,amountEvidence:'40',category:'Food & Drink',paymentMethod:'Cash',date:'today',time:'08:30',timeOfDay:'morning'})
  expect(matchCorrections(query,[first,second,third,fourth],now).candidates).toEqual([{before:first,after:{...first,amountPaise:3500}}])
})
test('keeps all ambiguous matches, never fuzzy-matches unrelated text and returns no matches truthfully',() => {
  const first=record(),second=record()
  expect(matchCorrections(intent(),[first,second],now).candidates).toHaveLength(2)
  expect(matchCorrections(intent(),[record({description:'Chain restaurant'})],now).candidates).toEqual([])
  expect(matchCorrections(intent({description:'petrol'}),[first],now).candidates).toEqual([])
})
test.each([['morning','05:00',true],['morning','12:00',false],['afternoon','12:00',true],['afternoon','17:00',false],['evening','17:00',true],['evening','21:00',false],['night','21:00',true],['night','04:59',true],['night','05:00',false]] as const)('honors %s boundary %s', (timeOfDay,time,match) => {
  expect(matchCorrections(intent({timeOfDay}),[record({dateTime:`2026-12-04T${time}:00+05:30`})],now).candidates).toHaveLength(match?1:0)
})
test('date corrections preserve India time, time corrections preserve date and source',() => {
  const original=record()
  const changed=matchCorrections(intent({}, {amountPaise:null,amountEvidence:null,date:'yesterday'}),[original],now).candidates[0].after!
  expect(changed.dateTime).toBe('2026-12-03T03:00:00.000Z');expect(changed.source).toBe('voice')
  const changedTime=matchCorrections(intent({}, {amountPaise:null,amountEvidence:null,time:'09:45'}),[original],now).candidates[0].after!
  expect(changedTime.dateTime).toBe('2026-12-04T04:15:00.000Z')
  expect(() => matchCorrections(intent({date:'2026-02-30'}),[original],now)).toThrow(RangeError)
})
test('corrects payment methods and proposes deletions without modifying inputs',() => {
  const original=record()
  const query=intent({paymentMethod:'Cash'},{amountPaise:null,amountEvidence:null,paymentMethod:'UPI'})
  expect(matchCorrections(query,[original],now).candidates[0].after).toEqual({...original,paymentMethod:'UPI'})
  expect(matchCorrections({...query,intent:'DELETE_TRANSACTION',changes:{...emptyChanges}},[original],now).candidates).toEqual([{before:original,after:null}])
  expect(original.paymentMethod).toBe('Cash')
})
test('extracts the requested English and past Hinglish correction examples',() => {
  expect(parseCorrectionCommand('Change my morning chai expense from 40 to 35 rupees.')).toMatchObject({correction:{intent:'UPDATE_TRANSACTION',reference:{description:'chai',timeOfDay:'morning',amountPaise:4000},changes:{amountPaise:3500}}})
  expect(parseCorrectionCommand('Kal ka petrol expense 500 nahi 450 tha.')).toMatchObject({correction:{language:'Hinglish',reference:{date:'yesterday',description:'petrol',amountPaise:50000},changes:{amountPaise:45000}}})
  expect(parseCorrectionCommand('Change my grocery payment method from Cash to UPI.')).toMatchObject({correction:{reference:{category:'Groceries',paymentMethod:'Cash'},changes:{paymentMethod:'UPI'}}})
  expect(parseCorrectionCommand("Delete yesterday's auto expense.")).toMatchObject({correction:{intent:'DELETE_TRANSACTION',reference:{date:'yesterday',description:'auto',type:'expense'}}})
})
test('does not guess unsupported edits, ungrounded amounts, empty references or model-selected IDs',() => {
  expect(parseCorrectionCommand('spent 40 on chai')).toBeNull()
  expect(parseCorrectionCommand('Total expenditure this month')).toBeNull()
  for(const command of ['Change my expense','Delete all expenses','Change chai payment method from cheque to UPI','Change chai from 0 to 35']) expect(parseCorrectionCommand(command)).toHaveProperty('clarification')
  expect(() => validateCorrection(intent(), 'change chai from 40 to 30')).toThrow(RangeError)
  expect(() => validateCorrection(intent({}, {amountPaise:3000}), 'change chai from 40 to 35')).toThrow(RangeError)
  expect(() => validateCorrection({...intent(),reference:{...emptyReference,type:'expense'}}, 'change expense to 35')).toThrow(RangeError)
  expect(() => validateCorrection({...intent(),id:crypto.randomUUID()}, 'change chai to 35')).toThrow()
  expect(() => validateCorrection({...intent(),intent:'DELETE_TRANSACTION'}, 'delete chai 35')).toThrow(RangeError)
})
