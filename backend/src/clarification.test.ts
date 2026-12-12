import {expect,test} from 'vitest'
import {mergeSimpleClarification,resolveAmountClarification} from './clarification.ts'
import {parseIndianAmount} from './indianAmounts.ts'

const question='Please confirm the exact rupee amount for “food”. The amount expression could not be validated.'
test.each(['One thousand','One thousand.','1000','₹1,000','rupees one thousand'])('resolves the reported voice amount clarification: %s',answer=>{
 expect(resolveAmountClarification('Today I spent rupees thousand on food.',answer,question)).toEqual({command:'Today I spent 1000 on food.',amountPaise:100000})
})
test('word replies fill missing amounts and retain the original date and payment method',()=>{
 expect(mergeSimpleClarification('spent on food via UPI','One thousand')).toBe('spent 1000 on food via UPI')
 expect(resolveAmountClarification('I spent rupees thousand on food yesterday via UPI','one thousand',question)).toEqual({command:'I spent 1000 on food yesterday via UPI',amountPaise:100000})
 expect(resolveAmountClarification('Today I spent on food.','one thousand',question)?.command).toBe('Today I spent 1000 on food.')
 expect(mergeSimpleClarification('spent on chai','forty five')).toBe('spent 45 on chai')
})
test.each(['yes','0','-1000','one thousand or two thousand','thousands','k','and thousand'])('does not guess an exact amount from %s',answer=>{
 expect(resolveAmountClarification('Today I spent rupees thousand on food.',answer,question)).toBeNull()
 expect(parseIndianAmount(answer).success).toBe(false)
})
test('a numeric reply never substitutes for an unrelated clarification or selects from multiple purchases',()=>{
 expect(resolveAmountClarification('spent 1000 on food','one thousand','Which payment method did you use?')).toBeNull()
 expect(resolveAmountClarification('spent 1000 on food; paid 500 for transport','one thousand',question)).toBeNull()
 expect(resolveAmountClarification('paid 1000 for dinner split among four people','one thousand',question)).toBeNull()
 expect(resolveAmountClarification('Total expenditure this month','one thousand',question)).toBeNull()
})
