import {expect,test} from 'vitest'
import {parseIndianAmount} from './indianAmounts.ts'
import {normalizeInterpretation,resolveDateTime,indiaDateTime,type AdvancedInterpretation} from './interpretation.ts'
import {parseSimpleCommand} from './fallbackParser.ts'
const now=new Date('2026-12-04T10:00:00Z')
function parse(text:string){return normalizeInterpretation(parseSimpleCommand(text),text,'voice',now,'parser')}
function proposals(text:string){const result=parse(text);if(result.status!=='proposals')throw new Error(result.status==='clarification'?result.question:'Expected proposals');return result.proposals}
const base=(statementEvidence:string,overrides:Partial<AdvancedInterpretation['transactions'][number]>={}):AdvancedInterpretation=>({clarification:null,transactions:[{type:'expense',amountPaise:50000,amountEvidence:'500',description:'groceries',category:'Groceries',paymentMethod:null,date:null,time:null,statementEvidence,paymentEvidence:null,timeOfDay:null,paymentSplit:null,personalShare:null,...overrides}]})
test.each([
 ['forty',4000],['chalis',4000],['pachaas',5000],['forty-five',4500],['two hundred and fifty',25000],['thousand',100000],['rupees thousand',100000],['One thousand',100000],['1.5k',150000],['1.0001k',100010],['2 thousand',200000],['one lakh twenty five thousand',12500000],['1,25,000',12500000],['डेढ़ सौ',15000],['डेढ़ लाख',15000000],['दो सौ पचास',25000],['चाळीस',4000],['दीडशे',15000],['पन्नास हजार',5000000],['ચાલીસ',4000],['દોઢસો',15000],['બસો',20000],['চল্লিশ',4000],['দেড়শো',15000],['দুইশো',20000],['দেড় লাখ',15000000],['৪০',4000],['૪૦',4000],['४०',4000],['90071992547409.91',Number.MAX_SAFE_INTEGER],
] as const)('converts %s exactly to integer paise',(input,expected)=>expect(parseIndianAmount(input)).toEqual({success:true,data:expected}))
test.each(['-35','0','40 or 50','forty fifty','one two','1,2,3','1.001','1.000001k','90071992547409.92','two lakh one lakh','around fifty'])('rejects ambiguous or unsafe amount %s',value=>expect(parseIndianAmount(value).success).toBe(false))

test('the reported Hindi STT rupee spelling preserves exact amounts without accepting unknown suffixes',()=>{
 expect(parseIndianAmount('250 रुपे')).toEqual({success:true,data:25000})
 expect(parseIndianAmount('20 रुपे')).toEqual({success:true,data:2000})
 expect(parseIndianAmount('250 unknown')).toMatchObject({success:false})
 expect(parseIndianAmount('250 or 20 रुपे')).toMatchObject({success:false})
})
test('recognizes the Bengali microphone variant for twenty only with a currency word',()=>{
 expect(parseIndianAmount('বিস তাকা')).toEqual({success:true,data:2000})
 expect(parseIndianAmount('বিস')).toMatchObject({success:false})
})
test('daily summaries, regional past dates and clause-local timestamps regress actual evaluation failures',()=>{
 expect(proposals('Today I spent rupees thousand on food.')[0]).toMatchObject({amountPaise:100000,description:'food',category:'Food & Drink'})
 expect(proposals('Aaj chai pe chalis rupees spend kiye.')[0]).toMatchObject({amountPaise:4000,category:'Food & Drink'})
 expect(proposals('Auto ke liye pachaas rupaye diye.')[0]).toMatchObject({amountPaise:5000,category:'Transport'})
 expect(proposals('Daily expenses: tea 40, bus 50, vegetables 150.').map(item=>item.amountPaise)).toEqual([4000,5000,15000])
 const hindi=proposals('कल मैंने दूध पर साठ रुपये खर्च किए थे।')[0],bengali=proposals('গতকাল আমি ওষুধে একশো টাকা খরচ করেছি।')[0]
 expect(indiaDateTime(new Date(hindi.dateTime)).date).toBe('2026-12-03');expect(indiaDateTime(new Date(bengali.dateTime)).date).toBe('2026-12-03')
 const mixed=proposals('spent 40 on chai via UPI yesterday at 14:30; received 50000 as salary via Bank Transfer')
 expect(mixed[0].dateTime).toBe('2026-12-03T09:00:00.000Z');expect(mixed[1].dateTime).toBe(now.toISOString())
})
test('split payments create components only; mismatched sums cannot yield partial proposals',()=>{
 const split=proposals('Paid 500 for groceries, 300 by UPI and 200 cash.')
 expect(split.map(item=>[item.amountPaise,item.paymentMethod])).toEqual([[30000,'UPI'],[20000,'Cash']])
 expect(split.reduce((sum,item)=>sum+item.amountPaise,0)).toBe(50000)
 expect(parse('Paid 500 for groceries, 300 by UPI and 100 cash.').status).toBe('clarification')
 const text='Paid 500 for groceries, 300 by UPI and 200 cash.'
 const raw=base(text,{paymentSplit:{totalPaise:50000,totalEvidence:'500',components:[{amountPaise:30000,amountEvidence:'300',paymentMethod:'UPI',paymentEvidence:'UPI'},{amountPaise:10000,amountEvidence:'200',paymentMethod:'Cash',paymentEvidence:'cash'}]}})
 expect(normalizeInterpretation(raw,text,'voice',now,'groq').status).toBe('clarification')
 expect(normalizeInterpretation(base(text),text,'voice',now,'groq').status).toBe('clarification')
})
test('explicit personal shares do not record totals or divide headcounts',()=>{
 expect(proposals('Dinner was 1200, split between four people, my share was 300.').map(item=>item.amountPaise)).toEqual([30000])
 expect(proposals('Our taxi cost 900; my share was 250 and I paid it in cash.')[0]).toMatchObject({amountPaise:25000,paymentMethod:'Cash'})
 expect(parse('Dinner was 1200 split between four people.').status).toBe('clarification')
})
test('same-utterance corrections replace the original amount and preserve income/refund direction',()=>{
 expect(proposals('Chai 40, sorry 35 rupees.').map(item=>item.amountPaise)).toEqual([3500])
 expect(proposals('Paid fifty, sorry forty five for the bus.')[0]).toMatchObject({amountPaise:4500,category:'Transport'})
 expect(parse('Received a refund of 200 for returned groceries through UPI.')).toMatchObject({status:'clarification',question:expect.stringContaining('original expense')})
 expect(proposals('Paid a refund of 300 to a customer via Bank Transfer.')[0]).toMatchObject({type:'expense',category:'Business'})
 expect(proposals('Paid a refund of 300 to a customer via Bank Transfer; received 50000 as salary.').map(item=>item.type)).toEqual(['expense','income'])
 expect(parse('Refund 200 for groceries.').status).toBe('clarification')
})
test('unknown methods, plans and hypothetical transactions never become financial records',()=>{
 for(const text of ['Paid 200 using Paytm.','Paid 100 for coffee by card.','I will spend 500 on groceries tomorrow.','If I spent 500 on groceries, could I afford rent?','I did not spend 40 on chai.','मी उद्या किराण्यासाठी पाचशे रुपये देणार आहे.'])expect(parse(text).status).toBe('clarification')
 expect(proposals('Paid 80 for an auto with Paytm UPI.')[0].paymentMethod).toBe('UPI')
 expect(proposals('Paid 200 for groceries from my Paytm wallet.')[0].paymentMethod).toBe('Wallet')
})
test('relative days and stated day-parts keep honest time precision',()=>{
 expect(proposals('Paid 800 for groceries last Monday.')[0]).toMatchObject({timePrecision:'day',dateTime:'2026-11-30T10:00:00.000Z'})
 const evening=proposals('Spent 300 on dinner yesterday evening.')[0]
 expect(evening.timePrecision).toBe('evening');expect(indiaDateTime(new Date(evening.dateTime)).date).toBe('2026-12-03')
 expect(resolveDateTime('last monday','12:00',new Date('2026-11-30T10:00Z'))).toBe('2026-11-23T06:30:00.000Z')
 expect(parse('I will spend 40 on chai tomorrow.').status).toBe('clarification')
})

test('payment wording stays with its purchase without swallowing another transaction',()=>{
 expect(proposals('Last night I spent Rs. 230 on dinner and paid in cash.')[0]).toMatchObject({
  timePrecision:'night',dateTime:'2026-12-03T16:30:00.000Z',paymentMethod:'Cash',description:'dinner',
 })
 expect(proposals('Spent 230 on dinner and paid 75 in cash for tea.').map(item=>[item.amountPaise,item.paymentMethod])).toEqual([
  [23000,'Unspecified'],[7500,'Cash'],
 ])
 expect(proposals('Spent 230 on dinner, paid 75 in cash for tea.').map(item=>[item.amountPaise,item.paymentMethod])).toEqual([
  [23000,'Unspecified'],[7500,'Cash'],
 ])
 expect(proposals('Paid 1,25,000 for rent in cash')[0]).toMatchObject({amountPaise:12500000,paymentMethod:'Cash'})
 expect(parse('I went to dinner and paid in cash.').status).toBe('clarification')
 expect(parse('Spent 230 on dinner via UPI and paid in cash.').status).toBe('clarification')
 expect(parse('Spent 230 on dinner via UPI, paid in cash.').status).toBe('clarification')
 expect(parse('Kal raat dinner pe 230 rupees.').status).toBe('clarification')
})
test('model evidence cannot overlap purchases or invent amounts',()=>{
 const text='Paid 500 for groceries.'
 const transaction=base(text).transactions[0]
 expect(normalizeInterpretation({clarification:null,transactions:[transaction,transaction]},text,'voice',now,'groq').status).toBe('clarification')
 expect(normalizeInterpretation(base(text,{amountPaise:99999}),text,'voice',now,'groq').status).toBe('clarification')
})

test.each([
 ['મેં કરિયાણા માટે બસો રૂપિયા ખર્ચ્યા.',[[20000,'Unspecified']]],
 ['किराने पर 500 रुपये दिए, 300 UPI से और 200 नकद।',[[30000,'UPI'],[20000,'Cash']]],
] as const)('regresses live evaluation false clarification: %s',(text,expected)=>{
 expect(proposals(text).map(item=>[item.amountPaise,item.paymentMethod])).toEqual(expected)
})
