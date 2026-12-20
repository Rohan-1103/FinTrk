import {parseRecurringCommand,recurringResponse,validateRecurringExtraction} from './recurringInterpretation.ts'
import {incompleteActivity} from './loggingLanguage.ts'
import express, { Router, type ErrorRequestHandler } from 'express'
import { interpretationRequestSchema, interpretationResponseSchema,categories,paymentMethods } from '@fintrk/transactions'
import type { ServerConfig } from './config.ts'
import { indiaDateTime, resolveDateTime, advancedInterpretationSchema, assistantOutputSchema, normalizeInterpretation, type InterpretText } from './interpretation.ts'
import { parseSimpleCommand } from './fallbackParser.ts'
import { financialQuerySchema } from '@fintrk/transactions'
import { calculateQuery } from '@fintrk/transactions/financialQueries'
import { parseFinancialQuery } from './financialQueryInterpretation.ts'
import type { Repository } from './repository.ts'
import { createGuestRouter } from './guestSession.ts'
import { parseCorrectionCommand, validateCorrection, matchCorrections } from './transactionCorrections.ts'
import { AssistantContexts, ContextFailure, type ConversationEntry } from './assistantContext.ts'
import { resolveModelFollowUp, resolveFollowUp } from './assistantFollowUps.ts'
import { z } from 'zod'
import { correctionIntentSchema, contextualChangeSchema, transactionSchema, type TransactionProposal, type InterpretationResponse } from '@fintrk/transactions'
import { mergeSimpleClarification, resolveAmountClarification } from './clarification.ts'
import {parsePlanningCommand,validatePlanningExtraction,buildPlanningResponse,isPlanningCommand} from './planning.ts'
import {planMutationSchema,conversationConfirmationSchema} from '@fintrk/transactions'
import {validatePlanMutation} from '@fintrk/transactions/planning'
import {isDeepStrictEqual} from 'node:util'
import {DatabaseConflict,DatabaseNotFound} from './database.ts'
import {DatabaseUnavailable,DatabaseInvalid} from './repository.ts'
import {defaultPersonalization} from '@fintrk/transactions'
import {personalizeResponse} from './personalization.ts'
import {AIUsage,AIUnavailable,capacityResponse} from './aiUsage.ts'

export function createAssistantRouter(config: ServerConfig, interpret: InterpretText, clock: () => Date = () => new Date(), database?: Repository, contexts = new AssistantContexts(config.ASSISTANT_CONTEXT_TTL_SECONDS, () => clock().getTime()),usage?:AIUsage) {
  const router = Router()
  let active = 0
  const identity = database ? createGuestRouter(database) : null
  const establish = async (request: express.Request, response:express.Response) => {
    if (response.locals.guest) return
    if (!identity) throw new Error('Repository unavailable')
    await new Promise<void>((resolve,reject) => {
      const finished=()=>resolve()
      response.once('finish',finished)
      identity(request,response,error=>{response.off('finish',finished);error?reject(error):resolve()})
    })
  }
  router.get('/usage',async(request,response)=>{try{await establish(request,response);if(!response.headersSent)response.json(await usage?.summary(response.locals.guest))}catch{response.status(503).json({error:'AI usage accounting is unavailable. Manual entry and supported local commands remain available.'})}})
  router.post('/planning/:action',express.json({limit:'2mb'}),async(request,response)=>{
    response.set('Cache-Control','no-store')
    let entry:ConversationEntry|undefined
    try{
      await establish(request,response);if(response.headersSent)return
      const stamp=conversationConfirmationSchema.parse(request.body.conversation)
      const repository:Repository=response.locals.repository??database!
      if(request.params.action==='select'){
        const selected=z.object({goalId:z.string().uuid(),conversation:conversationConfirmationSchema}).strict().parse(request.body)
        const id=selected.goalId,previous=contexts.get(stamp.id,response.locals.guest)
        if(previous.revision!==stamp.revision||!previous.state.plan?.candidates.some(item=>item.before?.id===id))throw new ContextFailure(409,'Select a plan from the latest response.')
        const intent=previous.state.plan.request
        entry=contexts.begin(stamp.id,response.locals.guest,stamp.revision)
        const plan=buildPlanningResponse(intent,await repository.goalState(response.locals.guest),await repository.list(response.locals.guest),clock(),id)
        contexts.remember(entry,{status:'planning',mode:'parser',notice:'Review this plan before confirming.',plan},'', 'manual')
        response.json({status:'planning',mode:'parser',notice:'Review this plan before confirming.',plan,conversation:contexts.stamp(entry)});return
      }
      if(request.params.action!=='confirm')throw new RangeError('Unknown planning action.')
      const input=z.object({confirmation:z.literal('CONFIRM_PLAN'),conversation:conversationConfirmationSchema,requestId:z.string().uuid(),mutation:planMutationSchema}).strict().parse(request.body)
      const value=validatePlanMutation(input.mutation)
      entry=contexts.get(stamp.id,response.locals.guest)
      if(entry.busy||entry.revision!==stamp.revision)throw new ContextFailure(409,'This proposal changed. Review and confirm the latest proposal.')
      const replay=entry.confirmed?.requestId===input.requestId
      if(replay){if(entry.confirmed!.operation!=='plan'||!isDeepStrictEqual(entry.confirmed!.value,value))throw new ContextFailure(409,'Conflicting confirmation retry.')}
      else{
        const plan=entry.state.plan,candidate=plan?.candidates.length===1?plan.candidates[0]:null
        const operation=plan?.contribution?(plan.request.intent==='WITHDRAW_SAVINGS'?'withdraw':'allocate'):plan?.request.intent.startsWith('ARCHIVE')?'archive':candidate?.before?'update':'create'
        if(!plan||plan.answer||!candidate||entry.state.clarification||operation!==value.operation||!isDeepStrictEqual(candidate.before,value.before)||!isDeepStrictEqual(plan.expectedContributions,value.expectedContributions))throw new ContextFailure(409,'Review a current unambiguous planning proposal first.')
        if(value.after&&(value.after.id!==candidate.after?.id||value.after.type!==candidate.after.type))throw new ContextFailure(409,'Keep the proposed plan identity and type.')
        if(value.contribution&&(value.contribution.id!==plan.contribution?.id||value.contribution.goalId!==candidate.before?.id||value.contribution.date!==plan.contribution.date))throw new ContextFailure(409,'Keep the proposed allocation identity and date.')
      }
      entry.busy=true
      const state=await repository.confirmPlan(response.locals.guest,value,input.requestId)
      entry.confirmed={requestId:input.requestId,operation:'plan',value:structuredClone(value)};entry.state.plan=null;contexts.touch(entry)
      response.json(state)
    }catch(error){const status=error instanceof ContextFailure?error.status:error instanceof DatabaseConflict?409:error instanceof DatabaseNotFound?404:error instanceof DatabaseUnavailable?503:error instanceof RangeError||error instanceof z.ZodError||error instanceof DatabaseInvalid?400:503;response.status(status).json({error:error instanceof Error&&status!==503?error.message:'Planning is unavailable. Nothing has been confirmed.'})}
    finally{if(entry)entry.busy=false}
  })
  router.delete('/conversation/:id', async(request,response) => {
    response.set('Cache-Control','no-store')
    try {
      const id=z.string().uuid().parse(request.params.id)
      await establish(request,response);if(response.headersSent)return
      contexts.clear(id,response.locals.guest)
      response.json({cleared:true})
    }catch(error){response.status(error instanceof ContextFailure?error.status:400).json({error:error instanceof ContextFailure?error.message:'Invalid conversation.'})}
  })
  router.post('/interpret', express.json({ limit: '32kb' }), async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const input = interpretationRequestSchema.safeParse(request.body)
    if (!input.success) { response.status(400).json({ error: 'Provide a text command of 1–2000 characters and a manual or voice source.' }); return }
    if (active >= 2) { response.status(503).json({ error: 'Interpretation is busy. Please try again shortly.' }); return }
    active++
    let conversation:ConversationEntry|undefined
    let previousPlan:import('@fintrk/transactions').PlanningResponse|null=null
    let continuing=false
    const usageRequestId=crypto.randomUUID()
    const controller = new AbortController()
    const disconnected = () => { if (!response.writableEnded) controller.abort() }
    response.on('close', disconnected)
    const timer = setTimeout(() => controller.abort(), 30_000)
    try {
      const now = clock()
      let preferences=defaultPersonalization
      if(database){await establish(request,response);if(response.headersSent)return;preferences=(await (response.locals.repository as Repository??database).getProfile(response.locals.guest)).personalization??defaultPersonalization}
      let mode: 'groq'|'parser' = config.GROQ_API_KEY ? 'groq' : 'parser'
      const id=request.get('X-FinTrk-Conversation')
      if(id){
        const revision=request.get('X-FinTrk-Conversation-Revision')
        const parsed=z.string().uuid().safeParse(id)
        if(!parsed.success || (revision!==undefined && !/^\d+$/.test(revision))){response.status(400).json({error:'Invalid conversation reference.'});return}
        await establish(request,response);if(response.headersSent)return
        if(revision!==undefined)previousPlan=contexts.get(id,response.locals.guest).state.plan
        conversation=contexts.begin(id,response.locals.guest,revision===undefined?undefined:Number(revision))
        const selected=request.get('X-FinTrk-Selected-Transaction')
        if(selected){const index=conversation.state.selectedTransactions.indexOf(selected);if(index<0)throw new ContextFailure(409,'Select a transaction from the current response.');conversation.state.selectedIndex=index}
      }
      const send=(result:InterpretationResponse)=>{
        const validated=interpretationResponseSchema.parse(personalizeResponse(result,preferences,input.data.text))
        if(conversation){
          if(!continuing && validated.status==='clarification'){conversation.state.pending=null;conversation.state.selectedTransactions=[];conversation.state.query=null}
          contexts.remember(conversation,validated,input.data.text,conversation.state.clarification?.source==='voice'?'voice':input.data.source)
          validated.conversation=contexts.stamp(conversation)
        }
        response.json(validated)
      }
      const orphanFilter=input.data.text.trim().replace(/[.!?]+$/,'').match(/^(?:only|via)\s+(.+)$/i)
      if(!conversation&&orphanFilter&&[...categories,...paymentMethods].some(value=>value.toLowerCase()===orphanFilter[1].toLowerCase())){send({status:'clarification',mode:'parser',notice:'Nothing has been saved or changed.',question:'Start with a complete financial command before applying a category or payment filter.'});return}
      const ordinal=input.data.text.trim().toLowerCase().replace(/[.!?]$/,'').match(/^(?:the )?(first|second|third|1|2|3|पहला|दूसरा|तीसरा|पहिला|दुसरा|પહેલું|બીજું|প্রথম|দ্বিতীয়)(?: one)?$/)
      if(previousPlan&&previousPlan.candidates.length>1&&ordinal){
        const value=ordinal[1],index=['first','1','पहला','पहिला','પહેલું','প্রথম'].includes(value)?0:['second','2','दूसरा','दुसरा','બીજું','দ্বিতীয়'].includes(value)?1:2
        const selected=previousPlan.candidates[index]?.before
        if(!selected){send({status:'clarification',mode:'parser',notice:'Nothing has changed.',question:'Choose one of the plans in the latest response.'});return}
        const repository:Repository=response.locals.repository??database!
        const plan=buildPlanningResponse(previousPlan.request,await repository.goalState(response.locals.guest),await repository.list(response.locals.guest),now,selected.id)
        send({status:'planning',mode:'parser',notice:'Review the selected plan. Explicit confirmation is still required.',plan});return
      }
      const recurringText=conversation?.state.clarification&&/recurring|every|subscription|हर महीने|दर महिन|દર મહિને|প্রতি মাসে/i.test(conversation.state.clarification.command)?`${conversation.state.clarification.command}\n${input.data.text}`:input.data.text
      try{
        const intent=parseRecurringCommand(recurringText,now)
        if(intent){await establish(request,response);if(response.headersSent)return;if(!conversation)conversation=contexts.begin(crypto.randomUUID(),response.locals.guest);const repository:Repository=response.locals.repository??database!;send({status:'recurring',mode:'parser',notice:'Recurring plans are not completed transactions. Review and explicitly confirm the rule.',recurring:recurringResponse(intent,(await repository.recurringState(response.locals.guest)).rules,now)});return}
      }catch(error){if(!(error instanceof RangeError))throw error;send({status:'clarification',mode:'parser',notice:'Nothing was recorded or scheduled.',question:error.message,contextText:recurringText});return}
      // Planning is routed before completed-transaction guards; a savings plan is not an expense.
      const planningClarification=conversation?.state.clarification
      const planningReply=planningClarification&&/deadline/i.test(planningClarification.question)?`by ${input.data.text}`:planningClarification&&/name should/i.test(planningClarification.question)?`named "${input.data.text}"`:input.data.text
      const planningText=planningClarification&&!isPlanningCommand(input.data.text)&&/budget|goal|saving|save|बचत|लक्ष्य|बजट|बजेट|બજેટ|লক্ষ্য/i.test(planningClarification.command)?`${planningClarification.command}\n${planningReply}`:input.data.text
      let localPlanning
      try{localPlanning=parsePlanningCommand(planningText,now)}catch(error){if(!(error instanceof RangeError))throw error;send({status:'clarification',mode:'parser',notice:'No plans or allocations have changed.',question:error.message,contextText:planningText});return}
      if(localPlanning){
        await establish(request,response);if(response.headersSent)return
        if(!conversation){conversation=contexts.begin(crypto.randomUUID(),response.locals.guest)}
        try{const repository:Repository=response.locals.repository??database!;const plan=buildPlanningResponse(localPlanning,await repository.goalState(response.locals.guest),await repository.list(response.locals.guest),now);send({status:'planning',mode:'parser',notice:'Theoretical planning only. Review and explicitly confirm changes; no bank transfer is performed.',plan})}
        catch(error){if(!(error instanceof RangeError))throw error;send({status:'clarification',mode:'parser',notice:'No plans or allocations have changed.',question:error.message,contextText:planningText})}
        return
      }
      const activity=incompleteActivity(input.data.text)
      if(activity && !activity.startsWith('Is this a financial information query')){send({status:'clarification',mode,notice:'Nothing has been saved or changed.',question:activity});return}
      if(input.data.pendingProposals){
        if(!conversation || conversation.state.pending?.kind!=='logging' || input.data.pendingProposals.length>conversation.state.pending.proposals.length)throw new ContextFailure(409,'Review the latest pending proposal before supplying edits.')
        conversation.state.pending.proposals=input.data.pendingProposals
      }
      const follow=conversation?resolveFollowUp(conversation,input.data.text,input.data.source,now):null
      const standalone=!follow && Boolean(parseCorrectionCommand(input.data.text) || parseFinancialQuery(input.data.text) || /^(?:i\s+)?(?:spent|paid|received|earned)\b/i.test(input.data.text.trim()))
      if(standalone && conversation){conversation.state.clarification=null;conversation.state.pending=null;conversation.state.selectedTransactions=[];conversation.state.query=null;conversation.state.selectedIndex=null;conversation.state.previousIntent=null;conversation.state.requestedMetric=null;conversation.state.category=null;conversation.state.dateRange=null;conversation.state.lastProposal=null;conversation.state.correctionIntent=null}
      continuing=Boolean(follow || conversation?.state.clarification)
      if(follow && 'result' in follow && follow.result){send(follow.result);return}
      if(follow && 'selectedPatch' in follow){
        const repository:Repository=response.locals.repository??database!
        let ids=conversation!.state.selectedTransactions
        if(conversation!.state.selectedIndex!==null)ids=ids.slice(conversation!.state.selectedIndex,conversation!.state.selectedIndex+1)
        const records=await repository.list(response.locals.guest)
        const candidates=records.filter(item=>ids.includes(item.id)).map(before=>({before,after:transactionSchema.parse({...before,...follow.selectedPatch,...(follow.preserveTime && follow.selectedPatch.dateTime?{dateTime:resolveDateTime(indiaDateTime(new Date(follow.selectedPatch.dateTime)).date,indiaDateTime(new Date(before.dateTime)).time,now)!}:{})})}))
        send({status:'correction',mode:'parser',notice:'Review and explicitly confirm the revised transaction. Nothing has been changed.',proposal:{intent:'UPDATE_TRANSACTION',language:'English',candidates}});return
      }
      const stored=conversation?.state.clarification
      const effectiveSource=stored?.source==='voice'||input.data.source==='voice'?'voice':'manual'
      const context = stored ?? (conversation ? undefined : input.data.clarification)
      const userText = context ? `${context.command}\n${input.data.text}` : input.data.text
      if (userText.length > 6000) { response.status(400).json({ error: 'This clarification is too long. Please start with a new complete command.' }); return }
      const merged = context ? mergeSimpleClarification(context.command, input.data.text) : input.data.text
      const amountClarification=context?resolveAmountClarification(context.command,input.data.text,context.question):null
      if(amountClarification){
        const candidate=normalizeInterpretation(parseSimpleCommand(amountClarification.command),amountClarification.command,effectiveSource,now,'parser')
        if(candidate.status==='proposals' && candidate.proposals.length===1 && candidate.proposals[0].amountPaise===amountClarification.amountPaise){send(candidate);return}
      }
      const modelText = context ? `Original command and prior user details:\n${context.command}\nClarification question (context only, not a transaction): ${context.question}\nAdditional user details:\n${input.data.text}\nUse these details together to interpret every transaction in the original command. The question is context, not a mandatory-field checklist. Once the requested date is supplied, an unstated exact clock time remains null; do not request an optional payment method or clock time or repeat a resolved clarification.` : input.data.text
      // Exact supported commands do not need a probabilistic intent decision.
      const localQuery=!context&&!follow?parseFinancialQuery(input.data.text):null
      if(localQuery && 'query' in localQuery)mode='parser'
      const localCorrection=!context&&!follow?parseCorrectionCommand(input.data.text):null
      if(localCorrection)mode='parser'
      const completedLogging=/\b(?:spent|paid|received|earned)\b|^daily (?:expenses|summary)\s*:|खर्च|खर्च्या|दिए|दिले|खर्च्य|ખર્ચ્યા|આપ્યા|খরচ|দিয়েছি|পেয়েছি/i.test(input.data.text)
      const ambiguousRevision=/(?:नहीं|नाही|nahi|not).*(?:था|थी|थे|\btha\b|\bthi\b|\bwas\b)/i.test(input.data.text)
      if(!context&&!follow&&!localQuery&&!localCorrection&&!ambiguousRevision){
        const local=advancedInterpretationSchema.safeParse(parseSimpleCommand(input.data.text))
        if(local.success && !local.data.clarification && local.data.transactions.length){
          const result=normalizeInterpretation(local.data,input.data.text,effectiveSource,now,'parser')
          if(result.status==='proposals'){send(result);return}
          // Exact evidence checks can reject a known local parse without asking an LLM
          // to guess at a missing amount, date, payment method or refund reference.
          if(result.status==='clarification'&&completedLogging){send(result);return}
        }
        if(local.success&&local.data.clarification&&/^(?:What exact amount was actually|The payment components|Did you pay the full bill|Which exact date and time|Specify UPI or Wallet|Was the refund received)/.test(local.data.clarification)){send({status:'clarification',mode:'parser',notice:'Nothing has been saved or changed.',question:local.data.clarification,contextText:userText});return}
      }
      const infer=()=>interpret(modelText, now, controller.signal, preferences.assistantLanguage==='Automatic'?(conversation ? contexts.modelSummary(conversation) : undefined):{...(conversation ? contexts.modelSummary(conversation) : {}),assistantLanguage:preferences.assistantLanguage})
      let raw:unknown = follow && 'raw' in follow ? follow.raw : localCorrection ?? (localQuery && 'query' in localQuery ? localQuery : mode === 'groq' ? await (usage?usage.run(response.locals.guest,infer,usageRequestId):infer()) : merged ? (parseCorrectionCommand(merged) ?? parseFinancialQuery(merged) ?? parseSimpleCommand(merged)) : { clarification: 'Please give the complete revised English command with its exact amount, type, description and any date/payment details.', transactions: [] })
      if (controller.signal.aborted) {
        if (!response.destroyed) response.status(504).json({ error: 'Interpretation timed out. Please try again.' })
        return
      }
      let modelFollow=false
      if(raw&&typeof raw==='object'&&'recurring' in raw&&raw.recurring){
        const extracted=assistantOutputSchema.parse(raw)
        if(extracted.transactions.length||extracted.clarification||('query' in extracted&&extracted.query)||('correction' in extracted&&extracted.correction)||('planning' in extracted&&extracted.planning)||('followUp' in extracted&&extracted.followUp))throw new Error('Conflicting recurring intent')
        await establish(request,response);if(response.headersSent)return;if(!conversation)conversation=contexts.begin(crypto.randomUUID(),response.locals.guest)
        try{const repository:Repository=response.locals.repository??database!;send({status:'recurring',mode,notice:'Recurring plans require confirmation; nothing has been recorded.',recurring:recurringResponse(validateRecurringExtraction(raw.recurring,userText),(await repository.recurringState(response.locals.guest)).rules,now)})}catch(error){if(!(error instanceof RangeError))throw error;send({status:'clarification',mode,notice:'Nothing changed.',question:error.message,contextText:userText})}return
      }

      if(raw&&typeof raw==='object'&&'planning' in raw&&raw.planning){
        const extracted=assistantOutputSchema.parse(raw)
        if(extracted.transactions.length||extracted.clarification||('query' in extracted&&extracted.query)||('correction' in extracted&&extracted.correction)||('followUp' in extracted&&extracted.followUp))throw new Error('Conflicting planning intent')
        await establish(request,response);if(response.headersSent)return
        if(!conversation)conversation=contexts.begin(crypto.randomUUID(),response.locals.guest)
        try{const repository:Repository=response.locals.repository??database!,intent=validatePlanningExtraction(raw.planning,userText);send({status:'planning',mode,notice:'Theoretical planning only. Nothing is saved without confirmation.',plan:buildPlanningResponse(intent,await repository.goalState(response.locals.guest),await repository.list(response.locals.guest),now)})}catch(error){if(!(error instanceof RangeError))throw error;send({status:'clarification',mode,notice:'No plans or allocations have changed.',question:error.message,contextText:userText})}return
      }
      if(raw && typeof raw==='object' && 'followUp' in raw && raw.followUp){
        const extraction=assistantOutputSchema.parse(raw)
        if(extraction.transactions.length || extraction.clarification || ('query' in extraction && extraction.query) || ('correction' in extraction && extraction.correction))throw new Error('Conflicting follow-up')
        if(!conversation){send({status:'clarification',mode,notice:'',question:'Start a conversation with a complete command first.'});return}
        const resolved=resolveModelFollowUp(conversation,contextualChangeSchema.parse(raw.followUp),input.data.text,input.data.source,now)
        continuing=true;modelFollow=true
        if(resolved && 'result' in resolved && resolved.result){send(resolved.result);return}
        if(resolved && 'raw' in resolved){raw=resolved.raw}
        else if(resolved && 'selectedPatch' in resolved){
          const repository:Repository=response.locals.repository??database!
          const ids=conversation.state.selectedIndex===null?conversation.state.selectedTransactions:conversation.state.selectedTransactions.slice(conversation.state.selectedIndex,conversation.state.selectedIndex+1)
          const candidates=(await repository.list(response.locals.guest)).filter(item=>ids.includes(item.id)).map(before=>({before,after:transactionSchema.parse({...before,...(resolved.selectedPatch as Partial<TransactionProposal>)})}))
          send({status:'correction',mode,notice:'Review and explicitly confirm the revised transaction.',proposal:{intent:'UPDATE_TRANSACTION',language:'English',candidates}});return
        }else throw new Error('Invalid contextual change')
      }
      if (raw && typeof raw === 'object' && 'correction' in raw && raw.correction) {
        if (!database) throw new Error('Repository unavailable')
        if (mode === 'groq' && !follow && !modelFollow) {
          const extracted = assistantOutputSchema.parse(raw)
          if (extracted.transactions.length || extracted.clarification || ('query' in extracted && extracted.query)) throw new Error('Conflicting intent')
        }
        try {
          const intent = (follow || modelFollow) && conversation ? correctionIntentSchema.parse(raw.correction) : validateCorrection(raw.correction, userText)
          if(conversation)conversation.state.correctionIntent=intent
          await establish(request,response)
          if (response.headersSent) return
          const repository: Repository = response.locals.repository ?? database
          const proposal = matchCorrections(intent, await repository.list(response.locals.guest), now)
          send({ status:'correction', mode, notice:mode === 'parser' ? 'Limited deterministic correction parser. Review the matching records. Nothing has been changed.' : 'Review the matching records and proposed changes. Nothing has been changed.', proposal })
        } catch (error) {
          if (!(error instanceof RangeError)) throw error
          send({ status:'clarification', mode, notice:'Nothing has been changed.', question:error.message, contextText:userText })
        }
        return
      }
      if (raw && typeof raw === 'object' && 'query' in raw && raw.query) {
        const query = financialQuerySchema.parse(raw.query)
        if (mode === 'groq' && !follow && !modelFollow) {
          const extracted = assistantOutputSchema.parse(raw)
          if (extracted.transactions.length || extracted.clarification || ('correction' in extracted && extracted.correction)) throw new Error('Conflicting intent')
        }
        if (!database) throw new Error('Repository unavailable')
        await establish(request,response)
        if (response.headersSent) return
        const repository: Repository = response.locals.repository ?? database
        const records = await repository.list(response.locals.guest)
        const goals = ['remaining_budget', 'goal_progress'].includes(query.metric) ? await repository.goalState(response.locals.guest) : { goals: [], contributions: [] }
        try {
          const answer = calculateQuery(query, records, goals, now,preferences.weekStart)
          send({ status: 'financial', mode, notice: mode === 'parser' ? `Limited deterministic query parser: English only. The default period is this month; weeks start ${preferences.weekStart===0?'Sunday':preferences.weekStart===6?'Saturday':'Monday'} and named periods cover the full calendar period.` : '', answer })
        } catch (error) {
          if (!(error instanceof RangeError)) throw error
          const questions = { English: 'Please check the date range, goal or filters and ask again. Use a valid range of at most ten years.', Hindi: 'कृपया सही तारीख सीमा, लक्ष्य और फ़िल्टर देकर फिर पूछें। सीमा दस साल तक हो सकती है।', Hinglish: 'Sahi date range, goal aur filters ke saath phir poochhein. Range das saal tak ho sakti hai.', Marathi: 'कृपया योग्य तारीख मर्यादा, ध्येय आणि फिल्टर देऊन पुन्हा विचारा. मर्यादा दहा वर्षांपर्यंत असू शकते.', Gujarati: 'કૃપા કરીને સાચી તારીખ મર્યાદા, લક્ષ્ય અને ફિલ્ટર સાથે ફરી પૂછો. મર્યાદા દસ વર્ષ સુધી હોઈ શકે છે.', Bengali: 'সঠিক তারিখের সীমা, লক্ষ্য ও ফিল্টার দিয়ে আবার জিজ্ঞাসা করুন। সীমা দশ বছর পর্যন্ত হতে পারে।' }
          send({ status: 'clarification', mode, notice: '', question: questions[query.language], contextText: userText })
        }
        return
      }
      const transactionRaw = mode === 'groq' && raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter(([key]) => !['query', 'correction', 'followUp','planning','recurring'].includes(key))) : raw
      const result = normalizeInterpretation(transactionRaw, follow && 'evidence' in follow && follow.evidence ? follow.evidence : mode === 'parser' && merged ? merged : userText, effectiveSource, now, mode)
      if(mode==='groq'&&result.status==='clarification'&&raw&&typeof raw==='object'&&'transactions' in raw&&Array.isArray(raw.transactions)&&raw.transactions.length)await usage?.validationFailure(response.locals.guest,usageRequestId)
      if (result.status === 'clarification') result.contextText = follow && 'evidence' in follow && follow.evidence ? follow.evidence : mode === 'parser' && merged ? merged : userText
      send(result)
    } catch(error) {
      if(error instanceof ContextFailure){if(!response.headersSent)response.status(error.status).json({error:error.message});return}
      if(error instanceof z.ZodError&&usage&&response.locals.guest)await usage.validationFailure(response.locals.guest,usageRequestId).catch(()=>{})
      const providerStatus=(error as {status?:number})?.status
      const status=controller.signal.aborted?504:providerStatus===429?429:providerStatus && providerStatus>=500?503:502
      const message=error instanceof AIUnavailable?error.message:controller.signal.aborted?'Interpretation timed out. Please try again or use manual entry.':status===429?'Command interpretation has reached its free request limit. Manual entry, analytics and supported local commands remain available; no transactions were saved.':status===503?'Command interpretation is temporarily unavailable. Manual entry, analytics and supported local commands remain available; no transactions were saved.':'I could not reliably understand that command. Please rephrase it or use manual entry; no transactions were saved.'
      if (!response.destroyed) {if(error instanceof AIUnavailable&&error.retryAfterSeconds)response.set('Retry-After',String(error.retryAfterSeconds));response.status(status).json({ ...(error instanceof AIUnavailable?capacityResponse(error,'llm'):{error:message,stage:'interpretation'}), ...(conversation?{conversation:contexts.stamp(conversation)}:{}) })}
    } finally {
      clearTimeout(timer)
      response.off('close', disconnected)
      if(conversation)conversation.busy=false
      active--
    }
  })
  const bodyError: ErrorRequestHandler = (error, _request, response, _next) => {
    response.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'Send a valid JSON text command of at most 2000 characters.' })
  }
  router.use(bodyError)
  return router
}
