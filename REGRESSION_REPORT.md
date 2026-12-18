# SPEC 37 — final release validation

Validation date: 18 December 2026. Workspace: Windows, Node.js 24.3.0, Chromium/Chrome/Edge, Docker Desktop Linux engine. Baseline application commit: `65235a1` (SPEC 36). **Manual release approval is pending. SPEC 37 has not been committed, pushed or deployed.**

## Scope and specification review

Read AGENTS.md, the complete current README specification history, the earlier regression report, UI_REFINEMENTS.md, AUTH.md, SUPABASE.md, SHEETS.md, the SPEC 35 actual evaluation report and the SPEC 36 security audit. Reviewed implementation/test surfaces for the original application through SPEC 19 and specifications 20–36. The repository does not contain separate original approval documents for every early specification; its README, retained implementation/tests and Git history are the available record. This is not a claim to have recovered unavailable original chat transcripts. The obsolete “create only AGENTS.md” current-spec paragraph is superseded by the user's explicit SPEC 37 instruction; its engineering rules remain applicable.

No new product features, UI design, dependencies, models or paid services were added. Existing evaluation JSON files that were already untracked were left untouched.

## Final automated results

| Check | Result and actual evidence |
| --- | --- |
| Backend unit/API/SQLite/PostgreSQL integration suite | **525 passed, 34 files**; output/spec37-backend-final.log |
| Frontend unit/component/integration suite | **360 passed, 33 files**; output/spec37-frontend-final.log |
| Final Playwright run at all five widths | **298 passed, 12 intentionally skipped, 0 failed**, 5.3 minutes; output/spec37-browser-final.log. Pre-optimization run also passed 298 with the same 12 skips. |
| Financial calculations coverage | **97.29% statements (72/74), 93.22% branches (55/59), 100% functions (15/15), 100% lines (63/63)**; output/spec37-financial-coverage-final.log |
| Production frontend and backend builds/type checks | Passed; output/spec37-build-final.log |
| Playwright configuration type check; measurement script syntax | Passed |
| Clean credential-free Docker Compose build/start | Passed; empty dedicated volume, healthy container, UID 1000; output/spec37-docker.log |
| Docker persistence and final configuration | Synthetic ₹12.34 record survived restart; final source rebuilt healthy. Quota override 7 and context TTL 60 reached the final container. All ten provider credential/config keys checked were empty. Test service stopped, test volume retained. |
| Root/backend/frontend/shared npm advisory audits | **0 known vulnerabilities** in all four current reports; output/spec37-*-audit.json |
| Credential audit | **0 findings**, 310 source/build text files, 495 reachable historical text blobs; 3 configured local secrets compared internally, never printed. output/spec37-credentials.log |

The coverage threshold remains enforced at 90% for all four metrics in frontend/vite.config.ts. The shared financial calculation module is measured, not its frontend re-export. The complete frontend suite is run separately from the focused coverage command. No passing full-application coverage percentage is claimed.

Final distinct suite total: **1,183 passed** (525 backend + 360 frontend + 298 browser), **12 intentional browser skips**, **0 failed**. The focused coverage run exercises tests already included in the frontend count and is not added again.

Initial attempts are retained rather than hidden: sandboxed backend HTTP connections produced EACCES failures (356 passed, 168 failed, 2 errors); the authorized loopback-enabled rerun passed. Full-suite V8 coverage stalled under both Windows fork and thread pools and was stopped; an overlapping diagnostic run encountered the coverage directory lock. Sequential focused financial coverage with thread workers passed. Early performance runs hit an idle keep-alive ECONNRESET after database timings; fresh HTTP connections resolved the harness problem. Compose `restart --wait` was unsupported by the installed CLI; `restart` followed by `up -d --wait` passed. These failed/stopped attempts are not counted as successful suites.

## End-to-end acceptance matrix

The browser suite runs the built production entry point against isolated temporary SQLite databases. PostgreSQL/PGlite tests execute migrations 001–015, RLS and service RPCs locally. External provider responses are fixtures unless explicitly identified below.

| Requested capability | Evidence and boundary |
| --- | --- |
| Authentication and guest access | Credential-free guest browser startup; backend OTP, refresh/revocation, forged-session rejection and account isolation. Actual SMTP delivery and live account lifecycle need manual acceptance. |
| Manual creation and editing | Browser amount validation, integer-paise persistence, editing, filtering, deletion and restoration. |
| Multilingual voice logging and multiple transactions | Browser synthetic microphone + mocked STT/interpretation with actual review and SQLite saving; backend all six language hints, structured validation, splits, multiple proposals and explicit confirmation. This does not establish physical microphone or current multilingual model accuracy. |
| Voice financial queries, corrections/deletion, conversation | Read-only queries from real fixture records, drill-downs, ambiguity, explicit reviewed mutations, stale/replay rejection, correction/follow-up/minimize/expiry/clear flows. |
| Refunds, budget calculation and rollover | Atomic refund limits/relationships/restoration, net signed expenditure, safe integer bounds, period boundaries and historical recalculation in both repository implementations. Browser changes refresh totals and rollover. |
| Goals, contributions and recurring confirmation | Independent theoretical allocations/withdrawals; explicit plan/rule/draft confirmation, anchored recurrence, daily/monthly/yearly backfill counts and deduplication. Pending drafts never become actual spending without confirmation. |
| Financial notifications | Thresholds/eligibility/read persistence, exactly two item actions, immediate removal on read and correct detail navigation. Actual OS notification delivery is not certified. |
| Dashboard and Insights | Exact fixtures, India dates, filters, refunds, empty/zero baselines, comparisons, chart drill-downs, dense same-date aggregation and overflow checks. |
| CSV and Google Sheets | Actual browser CSV download/encoding/formula safety and complete exports. Google API/OAuth/encrypted grants/leases/isolation tested with fixtures and actual SQL. Live Sheets export is blocked by missing Google runtime configuration. |
| Offline persistence and sync | Real IndexedDB, offline browser restart, permanent UUIDs, durable operations/receipts, lost-response retries, conflicts, session/cache isolation and retained pending records. Authenticated browser APIs use controlled fixtures; hosted cross-device sync remains manual. |
| PWA installation | Manifest/worker/cache exclusions/update handling; actual desktop Chromium, Chrome and Edge installation in disposable profiles. Android-sized Chrome emulation is separate from physical Android installation. |
| Profile and accessibility | Persistence, theme/system mode, languages/fallbacks, alias precedence, large text/reduced motion, focus/keyboard controls and scoped axe/contrast checks. |
| User isolation and account deletion | Actual PostgreSQL RLS/cascades/service-role restrictions, all financial mutation/export authorization, revoked sessions, quota unlinking and local erasure tests. No real hosted user's account was deleted. |

Responsive projects: **360×800, 390×844, 768×1024, 1024×768, 1440×1000**. Each runs the full applicable suite, including layout/no horizontal overflow, light/dark accessibility, dialogs and enlarged text/chart cases. Desktop installation runs once at 1440; the same three cases are intentionally skipped in the other four projects (12 skips). Chromium viewport coverage is not physical-device or Safari/Firefox certification.

## Actual measurements and verified optimizations

Reproduce with `npm run build`, then `node --experimental-transform-types scripts/measure-release.mjs`. Numeric raw results are in output/spec37-performance-before.json and output/spec37-performance-after.json. They contain no production financial records or transcripts. HTTP timings consume response bodies, use fresh connections, and include local serialization/network overhead. Browser measurements use a fresh 390px context with the service worker blocked, so they measure rendering separately from shell precaching. No artificial CPU/network throttling was applied. Runs overlapped some regression work; they are observations, not a controlled hardware benchmark.

| Workload | Before p50 / p95 | After p50 / p95 |
| --- | --- | --- |
| SQLite owner list, 10,000 rows, 20 samples | 20.38 / 23.20 ms | 21.17 / 25.53 ms |
| Shared financial calculation, 10,000 rows, 20 samples | 72.56 / 81.45 ms | 87.80 / 110.95 ms |
| Insights calculation, 10,000 rows, 5 samples | **484.33 / 503.54 ms** | **178.95 / 188.74 ms** |
| Local transactions API, 10,000 rows, 20 samples | 45.03 / 61.69 ms | 50.72 / 71.71 ms |
| Local deterministic assistant, 20 samples | 1.94 / 3.63 ms | 3.10 / 4.23 ms |

Insights improvements remove quadratic copying of growing date/month arrays and seven repeated expense/date scans for weekday totals. Local calculation-owned arrays now append; exact safe arithmetic, refunds, input immutability and returned shapes are preserved. A dense 2,001-entry regression checks exact weekday/flow/monthly amounts. The measured median Insights calculation decreased about 63%; other unchanged workloads varied and are not presented as improvements.

For the 10,000-record Insights browser load, load-to-network-idle was 1864.75 → 1575.97 ms and the maximum observed long task 430 → 269 ms. These are single browser observations per route, not percentile/FCP/LCP or a production mobile performance guarantee. All four measured pages had no runtime errors or page overflow. Significant long tasks remain for large histories.

A verified duplicated startup session GET was removed: main.tsx already verifies before render, so App now reuses that result and still revalidates on focus. Measured calls changed from **two to one** on every sampled page. A regression checks both startup reuse and focus revalidation. Profile still performs two profile reads and Insights can evaluate notifications twice as independent data loads settle; they are documented rather than suppressed with a potentially stale cross-user cache.

SQLite EXPLAIN used `transactions_guest (guest_id=?)`, with no table scan for the measured owner query. API/calculation layers intentionally retrieve full owner histories for deterministic analytics; this remains O(n) retrieval/validation/serialization, not server-side paging. No unmeasured Supabase index/query rewrite was attempted.

Final JavaScript: **1,147,250 bytes**, **326,778 gzip bytes** using Node gzipSync; CSS **35,714 bytes**, **7,552 gzip bytes**. Before JS: 1,147,157 / 326,737 bytes. Vite's large-chunk advisory remains. No bundle-size reduction or speculative loading redesign is claimed. Fonts/icons and shell precaching add transfer/storage beyond this JS/CSS figure.

### Existing production deployment

Read-only Render inspection in the approved Rohan workspace verified Docker/main, runtime node dist/server.js, /api/health, one free Oregon instance and automatic deployments. Existing deploy **dep-dcikhtc9v7es73b4m4l0**, commit **65235a1**, was **live**. This is SPEC 36, not these local SPEC 37 changes.

Actual HTTPS measurements against https://fintrk.onrender.com, 10 sequential requests per endpoint, fresh isolated guest, no mutations:

| Endpoint | p50 | p95 |
| --- | ---: | ---: |
| /api/health | 271 ms | 385 ms |
| /api/auth/session | 260 ms | 1092 ms |
| /api/profile | 1078 ms | 1757 ms |
| Deterministic assistant proposal | 1033 ms | 1568 ms |

The production assistant measurement used ten synthetic supported text commands and verified the deterministic parser/proposal route, with zero financial confirmations. It measures the actual hosted application and database/profile overhead; it is not hosted LLM or speech recognition latency.

Observed CSP, HSTS max-age=31536000 and API Cache-Control: no-store. SPEC 36 tests verify Secure/HttpOnly/SameSite cookie behavior behind the HTTPS proxy. The deployed environment contains TRUST_PROXY and Supabase/Groq configuration key names; secret values were not retrieved. HTTPS behavior is verified externally, not inferred from the presence of a variable. These WAN/cloud timings include local network, Render and Supabase overhead and do not measure individual production SQL queries or signed-in latency. Cold-start performance and concurrent load were not measured.

Hosted Google configuration keys are absent. Live OAuth/export cannot be accepted until configured and tested with approved accounts and synthetic records. The user reports migration 015 was applied; no privileged hosted catalog inspection or migration was performed during SPEC 37.

## Documentation and configuration fixes

README now documents all five widths, final validation/coverage/performance commands, runtime environment defaults, current synchronized appearance, two-action notifications, static-shell worker limits and manual release gates. Compose previously ignored the documented root .env context lifetime and AI quota/fallback overrides; those existing settings are now forwarded and verified in the container. Defaults remain credential-free. The root environment example now lists these non-secret AI settings. No cloud setting was changed.

## Remaining blockers and manual release approval

1. **Physical microphone validation is pending.** A separate user check was requested for recording, playback and a ₹40 proposal. No physical microphone result was received. Synthetic MediaRecorder tests and historical synthetic Groq recordings do not prove a real microphone, accent or noisy-human-speech result. Wake detection remains an unsupported/reliability-limited foreground experiment, deferred by the user for a future mobile app.
2. **Physical Android installed-PWA acceptance is pending.** Test installation, standalone launch and offline relaunch on a real Android Chrome device. Desktop installation and Android emulation are verified separately.
3. **Live provider acceptance is incomplete.** Approved disposable-account SMTP/sign-in, real multilingual voice workflows, cross-device preferences/sync and fresh-code account deletion require manual staging validation. Google Sheets configuration and actual consent/export are blocked. Do not delete either owner's real account or send real financial history merely to satisfy a checklist.
4. **No new AI accuracy or hosted assistant timing claim.** Current deterministic pipeline latency was measured. No fresh hosted STT/LLM evaluation was run. The historical SPEC 35 actual report includes 18 synthetic recordings/two real arms, weak Gujarati/Bengali results and a failed Hindi query; it is prior evidence, not a SPEC 37 pass. Full human-accent/noise quality remains unestablished.
5. **Scale/platform limits remain.** Large monolithic JS, full-history retrieval and remaining >50 ms browser tasks; Chromium-only automated layouts; unencrypted IndexedDB; browser eviction/offline erasure limits; per-process ingress throttles; bounded process-local context; metadata-derived audio duration; provider retention/backups and deployment-specific edge settings. See SECURITY_AUDIT_SPEC36.md for scope, not stronger guarantees. Base-image OS vulnerability scanning, penetration testing, exhaustive assistive-technology checks and load testing were not performed.

No known critical financial accuracy, authorization or data-integrity failure remains in the completed suites. **The application is not marked ready for release while the manual gates remain open.** Review the final results and README's manual acceptance checklist, then provide explicit release approval. No commit, push, migration, deployment or next specification is authorized by this report.
