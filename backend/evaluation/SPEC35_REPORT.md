# SPEC 35 — measured AI comparison

Measured on 2026-12-18 using the user's confirmed approved Groq Free project. No mocked responses, production recordings or production transcripts are included. No new paid inference service or paid tier was enabled. This is a development regression benchmark, not a held-out population accuracy estimate. The final implementation was adjusted after intermediate runs; those raw runs are retained separately.

## Same 80 synthetic text commands, actual HTTP pipeline

Both runs use the identical frozen dataset SHA-256 'e8dd7aaaf803415e0b69a39d4a37f0bd65c756de829430dda8a017ef39cc04f5', fixed application date 2026-12-04, the same primary model, normal validators, deterministic financial calculations and in-memory financial repositories. No mutation is confirmed. Baseline ran before SPEC 35 source edits. Each raw JSON report includes timestamps, source fingerprints and individual results. They are in [baseline](spec23-spec35-baseline.json) and [optimized](spec23-spec35-complete.json).

| Metric | Before SPEC 35 | After SPEC 35 |
|---|---:|---:|
| Transaction extraction, exact scored fields | 56/60 (93.33%) | 59/60 (98.33%) |
| Exact monetary accuracy | 56/60 (93.33%) | 59/60 (98.33%) |
| Category accuracy | 56/60 (93.33%) | 59/60 (98.33%) |
| Expected response type | 70/80 (87.50%) | 78/80 (97.50%) |
| Clarification recall | 12/17 (70.59%) | 17/17 (100.00%) |
| Clarification precision | 12/12 (100.00%) | 17/18 (94.44%) |
| HTTP service errors | 10 | 1 |
| Interpreter invocations | 20 | 1 |
| Whole-request latency p50 | 4 ms | 3 ms |
| Whole-request latency p95 | 7117 ms | 5 ms |

Transaction extraction is exact whole-command ordered count/type/amount/category/payment/date vectors over the 60 positive fixtures. Descriptions are not annotated in that legacy dataset and are **not** measured. Clarification recall requires the correct route, a nonempty question and no partial proposals; it is not a human assessment of question quality. Errors count as wrong, rather than disappearing from the denominators. Baseline latency includes the evaluator's documented 6.5s pacing and three bounded quota waits/retries; final latency uses the same pacing rule but needs fewer provider calls. These are application-pipeline timings, not a controlled provider-only speed comparison.

The legacy gold mismatch, S23-049, expects a received refund to become ordinary income. The previously approved linked-refund policy correctly asks for the original expense. The legacy gold was intentionally **not changed** to improve the headline score. Under the current refund policy, the final run has 59/59 exact positive transaction vectors and 18/18 required clarifications; the baseline has 56/59 vectors and 12/18 clarifications. This is a separate policy-adjusted interpretation, not a second measured run. The final run also has 1 HTTP service error(s); its Hindi financial query did not produce a validated response after the bounded attempt budget. No records were saved. The earlier development run reached 79/80 with no service errors, but that better result is not substituted for the final run. Preview-model variability and validation failures remain a limitation.

Final measured provider usage: 2 LLM requests, 255 input tokens, 110 output tokens, 994 ms accumulated provider latency. Baseline token counts were not instrumented and cannot be compared honestly. Request-body/prompt reduction is implemented, but no numerical baseline token-saving percentage is claimed. Provider remaining quota is a timestamped observation, not guaranteed capacity or an application entitlement.

## Real speech experiment: 18 synthetic recordings, two actual arms

The added [manifest](spec35-audio/manifest.json) covers all six voice modes, Indian and British English TTS voice variants, Hindi, Marathi, Gujarati, Bengali, mixed Hindi/English, number words, an in-utterance correction, English/Hindi financial queries and seeded pink background noise. Recordings are synthetic Microsoft Edge TTS, generated with the [evaluation-only script](../scripts/generate-ai-audio.py). No human recordings were collected. These voice simulations **do not establish real regional-accent or noisy-human-speech accuracy**.

Both arms call actual whisper-large-v3-turbo, temperature zero, with the same audio bytes and language hint. The baseline reproduces the old json response/30s/no-retry request. The optimized arm uses verbose_json, duration validation, a 12s attempt timeout, quota reservations and eligible bounded fallback. There were no fallback-triggering errors. Requests were interleaved and paced 6.5s apart; pacing is outside the recorded per-request latency.

| Metric | Original speech request | Optimized speech request |
|---|---:|---:|
| Actual requests | 18 | 18 |
| Provider errors | 0 | 0 |
| Empty transcripts | 1 | 1 |
| STT + local diagnostic p50 | 226 ms | 239 ms |
| STT + local diagnostic p95 | 611 ms | 350 ms |
| Exact money after the same deterministic validator | 6/14 (42.86%) | 6/14 (42.86%) |
| Category after the same deterministic validator | 2/14 (14.29%) | 2/14 (14.29%) |
| Response type after the same local diagnostic | 8/18 (44.44%) | 8/18 (44.44%) |

These diagnostic extraction scores are **not full assistant accuracy**: the audio experiment intentionally does not call the LLM after transcription. Unsupported transcripts would normally reach the LLM or require clarification. Gujarati produced an empty clean transcript; Bengali and Gujarati TTS transcription/normalization were weak, and some speech output changed wording/tense or punctuation. Money/category scores therefore do not improve in this speech-only change. A larger consented, human-speaker benchmark is still needed. The raw results are [here](spec35-audio-actual.json); the corrected deterministic re-scoring and its source hash are [here](spec35-audio-rescored.json). No recordings or failed cases were removed from the denominators.

## Model and Free-plan verification

The approved project's authenticated /models endpoint returned Qwen 3.8 27B, GPT-OSS 20B/120B and both Whisper models on 2026-12-18. No keys are recorded. Groq lists Qwen as **preview**, so its availability is less stable than production models; retaining it preserves the existing multilingual integration. English-compatible GPT-OSS 20B is the default fallback for confidently English requests only. Regional/Hinglish commands are never silently sent to an English-only-reviewed fallback; a bounded same-model transient retry or manual entry remains available. This is a conservative application policy, not a claim that GPT-OSS can never handle other languages.

- [Groq model catalog](https://console.groq.com/docs/models), [Qwen multilingual/schema support](https://console.groq.com/docs/model/qwen/qwen3.8-27b), [Qwen Apache-2.0 model card](https://huggingface.co/Qwen/Qwen3.8-27B).
- [GPT-OSS Apache-2.0 model card](https://openai.com/index/gpt-oss-model-card/), [Groq GPT-OSS 20B capabilities](https://console.groq.com/docs/model/openai/gpt-oss-20b). This implementation restricts fallback to English pending broader language validation.
- [Groq speech models/languages](https://console.groq.com/docs/speech-to-text), [Whisper Turbo MIT/99-language model card](https://huggingface.co/openai/whisper-large-v3-turbo). Primary Turbo, fallback large-v3; all six existing voice modes are preserved, with Hinglish using automatic detection.
- [Free limits and response headers](https://console.groq.com/docs/rate-limits): reviewed LLMs 10 RPM/100 RPD/8,000 TPM/200,000 TPD; Whisper models 10 RPM/100 RPD/1,800 audio seconds/hour/7,200/day. Organization limits apply across users. Application limits are shared across fallback models and can only be configured at or below those ceilings. The console and observed response headers take precedence over published defaults when stricter.
- [Reasoning controls](https://console.groq.com/docs/reasoning): Qwen uses none; compatible GPT-OSS fallback uses low. No inference tier, billing upgrade, account/key rotation or quota bypass is implemented. Recheck the account plan, model permissions, free eligibility and limits before deployment/model changes.

## Limits and manual verification

Apply migration 014 after 013 before running cloud AI; the service-only usage RPC requires the existing backend service credential. Without durable quota storage, remote inference fails closed while supported deterministic commands and manual data management remain available. Accounting updates prune entries older than seven days; until the next update, older metadata can remain in storage. The ledger contains owner hashes, request/model IDs, numeric usage, outcomes, latency and quota observations; it never stores commands, audio or financial context. Successful output tokens/duration are measured when returned. Failed/unknown usage retains conservative reservations; measured-token counts explicitly identify missing measurements. Limits use rolling windows to remain conservative across provider resets. Adaptive per-user shares are bounded by the global budgets; guest-cookie rotation cannot bypass global capacity.

1. With a verified account, enter “Spent 40 on tea”. Review the proposal and cancel; verify no transaction was saved. Then explicitly confirm another proposal.
2. Ask a more complex multilingual question and inspect the no-store /api/assistant/usage response. Only your aggregate usage and global totals/remaining snapshots should appear.
3. In a local test environment set AI_REQUESTS_PER_DAY=1 and AI_EXPECTED_ACTIVE_USERS=1. Use one remote interpretation, then retry a different remote command. Verify the free-capacity message, no automatic fallback on 429, and continued manual entry/local commands/analytics.
4. Restart the server with the same database and verify the reservation remains. Sign in as another test owner and verify private records and own usage remain isolated.
5. Record a short command in each desired voice language. Confirm microphone cleanup, review transcription/amount/payment, and correct unclear speech manually. Do not infer human accent reliability from these synthetic measurements.

Verification: 355 frontend tests, 174 browser checks (6 installation checks intentionally skipped on mobile/tablet), successful frontend/backend builds. Final backend totals are recorded in the implementation summary. No deployment was performed for this specification.
