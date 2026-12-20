# FinTrk

FinTrk is a mobile-first, voice-first personal finance web prototype built for a hackathon, with INR amounts and reporting dates in Asia/Kolkata. Record daily income and expenses, review financial summaries, and track savings goals and spending limits.

## Features

- Manual transaction creation, editing, deletion, search and income/expense filters.
- Home dashboard with date filters, income, expenses, savings, spending charts and recent transactions.
- Browser recording with waveform, playback and a 30-second limit. Optional Groq transcription and multilingual transaction interpretation.
- Editable transaction proposals, clarification and explicit confirmation before saving; retry protection prevents duplicate saves.
- Savings goals, contributions, spending limits and deterministic goal analytics.
- Profile preferences, light/dark/system appearance and confirmed guest data reset.
- Isolated guest sessions without mandatory registration. Optional Supabase email-code accounts, explicit guest migration, sign-out and verified account deletion.

## Docker startup

Install Docker with Compose and start its Linux container engine. From the repository root:

```sh
docker compose up --build
```

Open **http://localhost:3000**. No `.env` file or credentials are required. One Express process serves the built React application and `/api`, including direct navigation to `/transactions`, `/goals` and `/profile`.

SQLite is stored at `/app/data/fintrk.sqlite` in the named `fintrk-data` volume. `docker compose down` stops the application without deleting that volume. The container runs as a non-root user. Existing development databases are not automatically imported into the container.

For background startup and status checks:

```sh
docker compose up --build -d --wait
docker compose ps
docker compose logs fintrk
```

## Optional Groq configuration

Copy the root `.env.example` to `.env` and fill `GROQ_API_KEY` locally. Optional model identifiers are `GROQ_TRANSCRIPTION_MODEL` and `GROQ_INTERPRETATION_MODEL`; defaults are in the example. Use models available to your Groq account. Recreate the container after changing configuration:

```sh
docker compose up -d --build
```

Without Groq, transcription displays an understandable unavailable message. Manual entry and the limited deterministic English text parser remain available. Supported commands include `spent 40 on tea`, `received 50000 as salary`, and `spent 40 on tea and paid 200 for groceries`. Parser results must still be reviewed and explicitly confirmed. Unsupported or ambiguous commands ask for clarification rather than inventing records.

## Optional Supabase configuration

Leave all Supabase variables blank for SQLite. To enable cloud mode, set **all three** root `.env` values: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable or legacy anon key), and `SUPABASE_JWT_SECRET` (the project's accepted legacy HS256 signing secret).

Follow [backend/SUPABASE.md](backend/SUPABASE.md) for exact migration instructions and real-cloud verification. Apply `backend/migrations/001_supabase.sql` once to a new project. For accounts, also apply `backend/migrations/002_auth.sql` once, configure email delivery and OTP templates, and set the backend-only `SUPABASE_SERVICE_ROLE_KEY`. Follow [backend/AUTH.md](backend/AUTH.md). Do not rerun migrations over an existing installation blindly.

Credentials are runtime backend configuration only; never put privileged credentials in `VITE_` variables, source code or an image. Partial cloud configuration fails startup. A cloud outage does not silently switch to SQLite. Local SQLite records are not silently uploaded when changing modes.

## Development

Use Node.js 24 or newer. Install dependencies from the repository root:

```sh
npm ci --prefix shared
npm ci --prefix backend
npm ci --prefix frontend
npm ci
```

Run these in separate terminals:

```sh
cd backend
npm run dev
```

```sh
cd frontend
npm run dev
```

Open http://localhost:5173. Vite proxies `/api` to Express at `127.0.0.1:3001`. Development uses optional `backend/.env`, independently of Compose's root `.env`. With no backend credentials, development uses local SQLite as well.

Production builds and same-process serving outside Docker:

```sh
npm run build --prefix frontend
npm run build --prefix backend
npm start --prefix backend
```

The default standalone port is 3001; Docker sets port 3000 and listens on all container interfaces.

## Tests and manual verification

```sh
npm test --prefix backend
npm test --prefix frontend
npm run typecheck --prefix backend
npm run typecheck --prefix frontend
npm run test:coverage --prefix frontend -- src/financialCalculations.test.ts --pool=threads
npm run build --prefix frontend
npm run build --prefix backend
```

After Docker startup without credentials:

1. Check `http://localhost:3000/api/health` returns `{"status":"ok"}`; open and reload each page directly.
2. Add a manual transaction, edit it, and check Transactions, Home and matching spending limits update. No records are seeded automatically.
3. Restart with `docker compose restart`; the same browser should retain its guest records. Stop/start with `docker compose down` then `docker compose up -d --wait` to verify volume persistence.
4. Try the text command `spent 40 on tea`, edit its proposal, then explicitly confirm once. Verify one transaction appears. Cancel another proposal and verify it is not saved.
5. Record and stop audio. Without Groq, verify the explanation and text fallback; manual entry should remain usable. With Groq configured, verify transcription and review before saving.
6. Check `/api/not-implemented` and `/assets/missing.js` return 404 instead of the React document. Confirm Profile allows guest access without Supabase.

Backend tests use isolated local databases and mocked external services; they do not send real email. Follow the separate cloud verification procedures above when enabling Supabase.

### Browser regression tests

After installing the dependencies above, install Playwright Chromium and run:

```sh
npx playwright install chromium
npm run test:e2e
npm run test:e2e:report
```

On Linux CI, use `npx playwright install --with-deps chromium`. If C: is nearly full on Windows, set `$env:PLAYWRIGHT_BROWSERS_PATH="$PWD\.cache\ms-playwright"` in PowerShell before both the install and test commands to place browsers on the repository's drive.

The suite builds both projects and launches the real production server on port 4173 with a temporary SQLite database and all provider credentials explicitly cleared. Do not run against a real financial database. Tests cover 360px, 390px, 768px, 1024px and 1440px Chromium viewports, actual API persistence and guest isolation. Voice tests use a synthetic browser microphone and mocked transcription/interpretation HTTP responses; they do not contact Groq or validate real recognition quality. Accessibility checks use axe and keyboard interactions; screenshots and the HTML report are generated locally in ignored test-output directories. No automatic retries hide failures.

See [REGRESSION_REPORT.md](REGRESSION_REPORT.md) for the final SPEC 37 results, coverage, measured performance and remaining release gates.

## Render deployment preparation

This repository is prepared for a **Docker Web Service**, serving React and `/api` from one HTTPS origin. The existing SPEC 36 deployment was verified live during SPEC 37. SPEC 37 changes remain local pending manual release approval; the setup below also applies to a new service.

1. In Render, choose **New → Web Service**, connect GitHub, and grant Render access to the private `Rohan-1103/FinTrk` repository. Select branch `main` and runtime **Docker**. Keep the root directory empty (repository root), Docker build context `.`, and Dockerfile path `./Dockerfile`.
2. Keep the image's default start command (`node dist/server.js` from `/app/backend`). Set the health check path to **`/api/health`**. Express binds to `HOST=0.0.0.0` from the Docker image and reads Render's `PORT`; the container health check uses the same variable. Docker Compose is for local startup and is not run by Render.
3. Set **`TRUST_PROXY=1`** in Render's runtime environment. This trusts the immediate HTTPS reverse proxy so same-origin API requests and Secure cookies work after TLS termination. Leave it `0` for direct local HTTP. Do not enable proxy trust when the app can be reached through untrusted direct ingress or a different proxy topology without reviewing forwarded-header handling.
4. For **SQLite**, leave all Supabase variables absent and attach a **persistent disk** mounted at `/app/data`. Set `DATABASE_PATH=/app/data/fintrk.sqlite` (already the Docker default). Use a paid service plan that supports persistent disks and one instance; do not deploy durable SQLite records on an ephemeral filesystem. Confirm the disk is writable by the container's non-root `node` user. Back up the database and its WAL consistently before maintenance. Existing local development records are not uploaded automatically.
5. Alternatively, configure the three Supabase storage variables and apply the migrations as described above. Cloud mode does not need a SQLite disk. Use `SUPABASE_SERVICE_ROLE_KEY` only if enabling accounts, and configure SMTP and code templates per `backend/AUTH.md`. Configure the production HTTPS Site URL in Supabase. FinTrk uses typed email codes, not a redirect callback. With a supported diskless plan, understand the host's sleep/cold-start and resource limits.
6. Optionally add `GROQ_API_KEY` and model overrides as runtime secrets. Do not add keys to Docker build arguments, `VITE_` variables, Git or the frontend. Render settings are independent of local `.env` files, which are excluded from the image.
7. Deploy through Render when ready. Watch its build/start logs for successful startup, then open `https://<your-service>.onrender.com/api/health` and confirm `{"status":"ok"}`. Directly open `/transactions`, `/goals` and `/profile` and verify navigation. Inspect the guest cookie in browser developer tools: **HttpOnly, Secure, SameSite=Strict** on HTTPS.
8. Perform the manual verification above, including cancellation and a record surviving a Render restart/redeploy in the same browser. Try a second browser profile to verify isolation. If enabling Groq or Supabase, run the documented live-provider checks separately; automated mocks do not establish live provider availability. No credentials are required to evaluate manual entry and supported English text commands.

Render references: [Docker deployments](https://render.com/docs/docker), [web service port binding](https://render.com/docs/web-services#port-binding), [persistent disk requirements and restrictions](https://render.com/docs/disks). A disk-backed service has deployment/scaling constraints; review those before selecting a plan.

## Prototype limitations

- Android background wake-word activation is a future concept, not a browser capability.
- Browser microphone access requires localhost or HTTPS and a supported browser. For remote/mobile hosting, configure HTTPS; ordinary LAN HTTP will not enable recording.
- Groq transcription and multilingual interpretation require credentials and network availability. Without them, only the limited English numeric parser and manual entry are supported.
- Audio and transcripts are processed temporarily, without persistent raw recordings or transcripts. Configured external AI providers process submitted commands; confirmed transaction records are persisted.
- SQLite guest ownership depends on a browser cookie. Clearing it loses access to that guest's records. Signed-in appearance and personalization persist in the authorized user profile, with an account-scoped local copy; Supabase accounts are optional.
- This is a hackathon prototype with no bank integration or financial advice. Back up persistent storage before operational use. Cloud provider quotas, SMTP delivery and model availability depend on your provider configuration.


## SPEC 20 — voice-based financial queries

The existing assistant accepts financial questions as text or transcribed speech. Groq extracts only the metric, category, payment method, goal name, command language and periods. No financial records, goal balances or calculated answers are sent to the model. Validated queries read the current guest/account repository and run the same deterministic TypeScript financial and goal engine as the dashboard. Queries never create transactions or modify goals.

Supported metrics: income, expenditure, net savings, savings rate, transaction count, category and payment-method expense breakdowns, highest expense (including ties), average daily expenditure, remaining spending budget, savings goal progress, and period comparisons. Periods use Asia/Kolkata, Monday-start weeks and full calendar periods: today/yesterday, this/last week, month or year, and custom inclusive YYYY-MM-DD ranges. An omitted period defaults to this month. Custom ranges are limited to ten years. Daily averages include zero-spend calendar days. A missing income or zero comparison baseline produces an unavailable rate, rather than an invented percentage. Rate changes use percentage points.

Budget and savings-goal questions select an existing goal overlapping the requested period and use its entire configured period, matching the Goals page. Name a goal when several match. Savings progress uses recorded contributions, not income minus expenses. The response separates those contributions from transaction drill-downs. Remaining budget is clamped at zero and overspending is displayed separately.

With no Groq key, the deterministic fallback supports a limited English query vocabulary and asks for clarification on unsupported filters. Use quoted exact goal names, e.g. `Savings goal progress for "Laptop" this month`. With the existing provider configured, extraction supports English, Hindi, Hinglish, Marathi, Gujarati and Bengali; the response uses deterministic localized templates. Provider accuracy and real microphone transcription must be checked manually with the configured service.

### Manual verification for SPEC 20

1. Start the existing backend and frontend using the development commands above. Use your own saved records; no demo records are added by this feature.
2. Open the microphone assistant and type or speak `Total income this month`, `Total expenditure today`, `Net savings this year`, `Savings rate last month`, and `How many transactions this week?`. Compare each result with the dashboard and transaction history. Querying must not show a save action or change records.
3. Ask `Category-wise expenditure this month`, `Payment method-wise expenditure this month`, `Highest expense this month`, and `Average daily expenditure this month`. Check the chart/table, tied highest expenses, and the full-calendar-day average. Expand **View contributing transactions** and check the exact contributing records.
4. Ask `How much did I spend on food via UPI this month?`. Check that both filters apply. Repeat questions for yesterday, last week, last year and `Expenditure from 2026-11-01 to 2026-11-30` using dates relevant to your records.
5. Ask `Compare expenditure this month vs last month`. Verify both displayed ranges and contributor lists. Check an empty comparison baseline and a savings-rate comparison.
6. Ask `Remaining budget this month` and `Savings goal progress for "YOUR EXACT GOAL NAME" this month`. Check the existing goal target, progress, contributions and any overspending. With no goal or several matching goals, check the unavailable/ambiguous message.
7. Try an empty period, `Expenditure from 2026-12-31 to 2026-12-01`, an unknown category, and an unsupported forecast question. Expect a truthful empty/unavailable response or clarification, with no writes.
8. With Groq configured, repeat in your command language, including real voice input. Check localized answers and extraction accuracy. Finally, log a transaction through the existing review/confirmation flow and verify it still saves only after confirmation.

Automated checks: `npm run test --prefix backend`, `npm run test --prefix frontend`, `npm run build`, and `npx playwright test`. On this Windows workspace the preinstalled browser cache is selected with `$env:PLAYWRIGHT_BROWSERS_PATH = 'D:\FinTrk\.cache\ms-playwright'` before running Playwright.

Stop after SPEC 20 for manual verification and explicit approval before SPEC 21. No Git commit is part of this specification.


## SPEC 21 — voice-based transaction corrections and deletion

The assistant extracts `UPDATE_TRANSACTION` or `DELETE_TRANSACTION` references separately from proposed changes. The server retrieves only the current guest/account's records through the repository and matches every supplied description token, merchant token (in description), old amount, category, payment method, date, clock time and part of day deterministically. It never asks the model to pick a transaction. Morning is 05:00–11:59, afternoon 12:00–16:59, evening 17:00–20:59 and night 21:00–04:59 on the referenced India calendar date. Absent date filters search all recorded dates. Multiple matches require explicit selection; no matches ask for more identifying details. No fuzzy match is silently selected.

The confirmation table shows previous/proposed fields and highlights changes. Cancellation does not write. Explicit confirmation reuses the transaction PATCH/DELETE services with the reviewed snapshot and a stable request ID. Both SQLite and PostgreSQL atomically reject changed/deleted records and persist successful retry receipts; replaying a successful request cannot overwrite later edits or delete a recreated record. Existing manual CRUD is unchanged. Successful changes publish the normal transaction change event so dashboard, history, spending limits and goal analytics recompute. Savings contributions stay independent of transaction corrections.

The free parser supports the four specification examples (including the past-tense Hinglish petrol correction), simple description/merchant/date/time qualifiers, numeric amount corrections and payment-method changes. Other wording and languages use the configured Groq extractor. The existing schema has no standalone merchant field: merchant names must be present in a saved description. Changed dates preserve the original India time unless a new time is explicit; source is always preserved. No new dependencies are required.

**Cloud prerequisite:** apply [migration 003](backend/migrations/003_transaction_corrections.sql) after 001 and 002 as described in [SUPABASE.md](backend/SUPABASE.md). SQLite needs no external migration. Hosted migration execution and live Groq/microphone accuracy remain manual verification steps.

### Manual verification for SPEC 21

1. Start the existing backend/frontend. With your own transactions, speak or type `Change my morning chai expense from 40 to 35 rupees.` Check the existing date/amount/payment details and the highlighted ₹40 → ₹35 proposal. Cancel first and verify no change; repeat and explicitly confirm. Check history and dashboard totals.
2. Try `Kal ka petrol expense 500 nahi 450 tha.` against a matching yesterday transaction, and `Change my grocery payment method from Cash to UPI.` Check that only the requested value changes and the original source remains intact.
3. Use a description/amount shared by several records. Verify nothing is preselected and no confirmation button appears until you select a transaction. Check all details, select one and confirm; other matches must remain unchanged.
4. Ask to delete a nonexistent record. Expect a no-match explanation asking for more details, with no deletion action. Ask `Delete yesterday's auto expense.` for a real matching record; review all existing details and cancel once before repeating and explicitly confirming deletion.
5. Open a proposal in tab A, then edit or delete that transaction in tab B. Confirm in A: it must report a stale/deleted record and require a new interpretation/review. It must never recreate the record or overwrite the newer edit.
6. Double-click confirmation and, if testing a lost response, retry the same displayed confirmation. Verify one mutation, a stable request ID in the request body, and no duplicate/reverted changes. Controls stay locked while confirmation is pending.
7. Check affected spending limits and goal insights after amount/category/date corrections or deletion. In another guest profile or signed-in account, ensure the original user's transactions are absent from matches and cannot be mutated.
8. With Groq configured, repeat using real microphone input and your preferred command language. Review extraction and matching accuracy before confirming. Recheck ordinary transaction logging and SPEC 20 financial queries.

Run backend/frontend suites, the production build and Playwright regression as above. Stop for manual approval before SPEC 22. No Git commit is included.


## SPEC 22 — conversational context and follow-up commands

An active assistant conversation now keeps bounded structured state in backend memory: previous intent, relevant query parameters and date range, selected transaction IDs/index, active clarification and pending proposals. It is scoped to the authenticated account or guest identity plus a random conversation ID. Each turn has a revision; older proposal confirmations are rejected, including when a subsequent interpretation fails. Existing database snapshot/retry checks still apply. Additional details and selections never save anything automatically.

Follow-ups include `What about yesterday?`, `And last month?`, `Only groceries.`, `Change it to 35.`, `The second one.`, `No, I paid through UPI.`, and `Add another 50 for transport.` Relevant parameters are inherited and explicitly replaced parameters take precedence. Dates changed on unsaved logging proposals retain their clock time; date/category follow-ups on corrections rerun matching while retaining the requested correction, and deletion follow-ups retain deletion intent; reporting periods use the existing India calendar engine. Selection ordinals refer to the current displayed list. Multiple candidates still require a deliberate selection and final confirmation. A new full command replaces unrelated prior parameters. An added transaction joins the pending batch, or starts a fresh proposal if the previous batch was already saved.

The assistant can be minimized and resumed using **Resume assistant** or the microphone launcher. Review components remain mounted, so edited fields and selections are retained; microphone resources are released. **New Conversation**, closing the assistant or switching account clears the browser session. Cancellation of a correction clears that pending context. No context/transcript is saved to browser storage or the database.

Set backend `ASSISTANT_CONTEXT_TTL_SECONDS` to 30–1800 seconds (default 300). Context expires after inactivity since the last assistant turn or confirmation. The browser uses the returned deadline to discard the transcript, audio and pending reviews, including while minimized. Drafts without a successful server response have a five-minute browser limit. Backend expiry timers remove state even without another request. Clearing/expiry invalidates confirmations. A backend restart also clears conversational state; financial records remain persisted normally. This memory is intentionally process-local and does not add distributed session infrastructure.

Known follow-ups are resolved deterministically. Other commands use only the current command and a small structured extraction summary with no repository snapshots, record IDs, financial history or accumulated transcript history. Active clarification text is bounded to 2000 characters; model summaries include at most 500 characters of the current clarification command. A clarification can be answered by voice or text using the existing controls. The free parser retains its English/limited Hinglish scope; live multilingual extraction accuracy still needs manual verification.

### Manual verification for SPEC 22

1. Start FinTrk and ask `Total expenditure this month`, followed by `What about yesterday?`, `Only groceries.`, and `And last month?`. Check that only the requested period/category changes and each answer uses actual records.
2. Say or type `spent on chai`. Answer the amount clarification using text, then repeat in a new conversation using **Answer by voice**. Neither answer should save a transaction. Revise the returned proposal using `Change it to 35.` and `No, I paid through UPI.`; check that the description, date and other fields are retained.
3. Say `Add another 50 for transport.` and then `The second one.` followed by `Change it to 45.`. Verify only the selected proposal changes. Confirm explicitly only after reviewing the entire batch.
4. Edit a proposal field manually, minimize the assistant, use normal navigation, and resume using either the resume button or microphone launcher. Check that context, edits and selection remain; the microphone must stop while minimized.
5. Open an existing correction proposal, select a candidate and revise it with a follow-up. The old confirmation must disappear; only the revised proposal can be confirmed. A captured older confirmation request with its earlier conversation revision must return 409 without writing.
6. Use **New Conversation** and verify text, context, audio and pending proposals are cleared. A follow-up such as `What about yesterday?` must ask for a full command. Close/reopen the assistant and repeat this check.
7. Temporarily set `ASSISTANT_CONTEXT_TTL_SECONDS=30`, restart the backend, interpret a proposal, minimize and wait over 30 seconds. Resume and check the expiration message and absence of old confirmation controls. Restore the intended timeout afterward.
8. Use a different browser guest/account and verify it cannot access or clear the original conversation ID. Sign out or switch accounts with the assistant minimized: the previous user's transcript/proposals must disappear. Recheck SPEC 20 queries and SPEC 21 corrections/deletion.

Run backend/frontend suites, the production build and Playwright regression as above. No new dependencies or database migration are required for SPEC 22. Stop for manual approval before SPEC 23; no Git commit is included.


## SPEC 23 — advanced natural-language transaction logging

The existing assistant now recognizes supported English/Hinglish and Hindi, Marathi, Gujarati and Bengali number expressions, Indian digits, decimal k/thousand/lakh amounts, compound amounts and explicit regional fraction forms. Money validation uses integer paise and BigInt arithmetic; unknown, ambiguous or out-of-range expressions require clarification. The deterministic fallback has a finite documented vocabulary; it is not a universal language model. The configured Groq extractor uses the extended structured schema, then the same deterministic validation runs before confirmation.

Supported completed purchases include multiple clauses and daily summaries, previous-day/day-before-yesterday/last-weekday dates, stated parts of day, explicit split payments, explicit personal shares, received income/refunds/reimbursements, paid-out refunds and same-utterance amount corrections. App aliases identify a method only when the actual method is explicit (GPay/PhonePe/Paytm UPI versus Paytm wallet). Planned, hypothetical and negated transactions are not saved. Missing optional payment/date/clock metadata alone should not force clarification; existing defaults still apply when absent.

Split purchases produce component proposals only, with exact sum validation and no additional total proposal. Explicit personal shares produce one share proposal; headcount is not used to invent a share. Statements must be grounded in the user's text, independent purchase evidence cannot overlap, and all existing review/confirmation, context-revision, ownership and retry protections remain in place.

An optional `timePrecision` field preserves day/morning/afternoon/evening/night uncertainty. Internal timestamps for day-parts are sorting anchors, not asserted actual clock times. Review, history and dashboard display the uncertainty label; editing to an explicit clock time clears it. SQLite adds the nullable field on opening an older database. Supabase requires [migration 004](backend/migrations/004_transaction_time_precision.sql) after migrations 001–003; it also preserves metadata during guest-to-account migration and conditional updates. No hosted migration is automatically applied.

### Evaluation and reproducibility

The curated [80-command dataset](backend/evaluation/transaction-logging.json) includes 60 positive logging commands, 17 expected clarification cases and three financial queries, using a fixed India reporting clock. It was used during development and is not an independent held-out benchmark. The evaluator uses the actual HTTP assistant pipeline with real schema validation and an isolated in-memory SQLite repository. It never confirms a proposal or saves financial records. Unit tests with mocked providers are separate from these runs.

See the [actual SPEC 23 evaluation report](backend/evaluation/REPORT.md) for final scores, provider errors, clarification-quality review and remaining limitations.

From `backend`:

```powershell
node --env-file-if-exists=.env scripts/evaluate-logging.ts actual --pace-ms=13000
node scripts/evaluate-logging.ts parser-final --parser
```

The first command uses the existing configured Groq key/model, without printing secrets. Calls are paced, and at most three provider rate-limit retries are made while respecting short retry intervals. The second command deliberately selects the genuine no-key fallback, not mocked model outputs. Each JSON report records per-case responses, timestamps, model, source/dataset fingerprints, errors and exact scoring definitions. Provider failures remain in denominators. Amount/category/method accuracy is whole-command exact agreement, including count; transaction-count accuracy also includes the zero proposals expected for clarification/query cases. Clarification recall/precision are routing/question-presence measures; the accompanying report separately reviews semantic relevance and false clarifications.

### Manual verification for SPEC 23

1. Start the existing application. Say/type `Spent forty rupees on chai`, `Aaj chai pe chalis rupees spend kiye`, `Paid 1.5k for groceries via UPI`, and a regional command from the dataset. Check exact INR values, categories and methods. Nothing should be saved before confirmation.
   Regression check: `Today I spent rupees thousand on food.` must support ₹1000. If an amount clarification is displayed, reply `One thousand` by voice or enter `1000`; the recognized single-transaction amount reply is resolved deterministically, preserves the original date/payment details and still requires explicit confirmation. After restarting a backend, use **New Conversation** before retrying so the browser does not reuse an expired server context.
2. Try `Daily expenses: tea 40, bus 50, vegetables 150`. Check three separate proposals. For `Paid 500 for groceries, 300 by UPI and 200 cash`, check exactly two payment entries totalling ₹500, with no extra ₹500 entry. Change the components to 300 + 100 and verify clarification without partial proposals.
3. Try `Dinner was 1200, split between four people, my share was 300`. Check exactly one ₹300 proposal. Without an explicit share/paid amount, expect clarification.
4. Try `Chai 40, sorry 35 rupees`, a received transport reimbursement and a received grocery refund. Verify only the final amount is proposed and received versus paid direction uses the existing income/expense types.
5. Try `yesterday`, `day before yesterday`, `last Monday`, `yesterday evening` and `today morning`. Check India dates and part-of-day uncertainty labels. An unspecified exact time must not be displayed as known. Save a labelled proposal explicitly, reload, and verify the label survives; edit its clock time and verify uncertainty is cleared.
6. Compare explicit GPay UPI, PhonePe UPI, Paytm UPI and Paytm wallet commands with ambiguous Paytm/card commands. The latter must ask which actual method was used.
7. Try a planned purchase, a hypothetical affordability question, a negated payment and `How much did I spend yesterday?`. Verify these do not become transaction records; the financial query should retain the existing read-only response flow.
8. Run backend/frontend tests, production build and browser regression. Review actual evaluation reports and provider errors separately from unit-test passes. Live microphone transcription and regional wording outside the curated set remain manual checks.

Stop after reporting SPEC 23 evaluation results. No new dependency or Git commit is included.

## SPEC 24 — advanced transaction management

Transactions now support optional merchant (120 characters), notes (2000 characters), and up to 20 tags of 40 characters each. Tags are trimmed, deduplicated and stored in lowercase. Search includes merchant, notes and tags. Type, category, payment method, all requested tags and India date boundaries combine with AND. Sort by date, amount or category in either direction; ties retain the existing newest-addition order. Adjacent entries are grouped by their Asia/Kolkata reporting date without changing the chosen sort order.

History renders 25 entries per page. Income, net expenditure after refunds, net savings and matching count cover the entire filtered list, rather than only the visible page. Pagination uses the existing owner-scoped transaction snapshot; the backend still retrieves the full active history for shared dashboard/query calculations. No separate server paging cache or dependency has been introduced.

Use **Refund [description]** on an expense to create a full remaining refund or enter a partial amount. A refund has its own ID and payment/date details, links to the original expense through `refundOf`, and is stored as an expense reversal. It contributes negatively to expenditure and never to regular income. Its category must match the expense, its India reporting date cannot precede the expense and cumulative active refunds cannot exceed the original amount. The repository checks these invariants atomically for creation, editing and restoration. Changing an expense's amount/category/type/date is rejected if it would invalidate its refunds. A refund link cannot be reassigned through editing; delete the mistaken refund and create the correct link explicitly.

Refunds affect the reporting period and payment method in which they actually occurred. A period with refunds for earlier expenses can therefore have negative expenditure. Dashboard totals, query breakdowns, spending limits and insights use signed net expenditure; the shared category chart switches to a bar chart for negative values. Received-refund logging commands now require the user to open and link the original expense on Transactions, rather than producing regular income proposals. Historical unlinked income records are preserved; the migration does not guess which were refunds. The SPEC 23 evaluation artifacts describe that earlier version and are not accuracy measurements for this changed refund policy.

Deleting moves records to **Recently deleted**, outside all active financial calculations and assistant matching. Restore with explicit confirmation within 30 × 24 hours of the deletion instant. At the cutoff recovery is unavailable. Restore an original expense before its refunds; refund limits are rechecked, including when another refund was created while a record was deleted. Expired tombstones remain excluded and retain their IDs for conflict/retry protection; this specification does not add a background purge service. Guest reset and account deletion continue to erase owner data through their existing explicit flows.

An expense with active linked refunds cannot be deleted alone. In the deletion confirmation, explicitly select **Also move all linked refunds** to move the expense and its refunds together atomically, or first resolve the refund records individually. Assistant deletions use the same repository rule and direct users to Transactions to resolve relationships. Saved metadata and precision survive deletion/restoration. Previous mutation receipts remain safe across restoration.

New SPEC 23 split interpretations carry a `splitGroupId` shared by their existing component entries. Expand **Payment breakdown** to see each method and amount; select a component to edit it in the existing transaction dialog. Editing one component updates that entry once and recalculates the displayed purchase total. There is no additional parent-total transaction. Older component entries without an explicit group link are preserved separately; relationships are not guessed retrospectively.

SQLite adds a validated JSON metadata column automatically when opening an existing database. Supabase requires [migration 005](backend/migrations/005_transaction_management.sql), applied once after 001–004. It adds metadata storage, updates the existing invoker RPCs and guest transfer, and enforces refund relationships under the owner lock. Existing records, IDs and retry receipts are preserved. Hosted migrations are not applied automatically.

### Manual verification for SPEC 24

1. Edit an existing transaction's merchant, notes and comma-separated tags. Save, reload and check its original ID, timestamp, amount and source are preserved. Clear metadata and check those fields remain cleared after reload.
2. Add enough entries to exceed 25 records. Check previous/next navigation, all six sort options and India date headings. Combine type, category, payment method, multiple tags, search and custom dates. Check totals across all matching pages, invalid date feedback and **Clear filters**.
3. On a ₹1000 expense, add a ₹350 refund. Check expenditure becomes ₹650 with no additional income. Try refunding ₹700 more and reducing the expense below ₹350; both must fail without changing saved records. Add the remaining ₹650 to test a full refund.
4. Check refunds in another period/payment method using dashboard filters, assistant queries, spending limits and contributing records. A refund-only period must show negative expenditure; deleted records must be absent.
5. Cancel a deletion, then delete a standalone record and recover it through **Recently deleted** and **Confirm restoration**. Verify its ID/metadata and refreshed dashboard totals. An original with refunds requires the explicit related-deletion checkbox. Restore the expense before refunds; trying the reverse must fail.
6. Delete a partial refund, create another refund that consumes the remaining allowance, then attempt restoration of the deleted refund. It must fail if the cumulative total would exceed the expense. The exact 30-day boundary is covered by controlled-clock tests; recently deleted entries outside that boundary must not be offered for recovery.
7. Log a new split payment using the assistant, confirm, expand its breakdown and edit a component's amount or method. Check the grouped total and financial metrics count each component once. Legacy ungrouped records should remain intact.
8. Repeat in another guest/account and verify active/deleted history and refund links cannot cross users. For hosted storage, apply migration 005 to a backed-up/staging database first and verify pre-existing records and guest-to-account transfer. Repeat the main flows on mobile and with keyboard navigation.

Run backend/frontend suites, the production build and the complete Playwright regression. Stop for manual review after SPEC 24. No dependencies or Git commits are included.

## Verification feedback fixes — 5 December 2026

Recognized financial questions now use deterministic intent extraction even when Groq is configured. This includes `Net savings this month`, `Total how many transactions occurred this month?`, `Category-wise expenditure this month`, `Highest expense this month` and `Savings goal progress for this month`. A goal question uses recorded savings-goal contributions, never the savings-rate metric; multiple matching goals still require an exact goal name. Supported explicit completed logging patterns also resolve locally after the same amount/evidence/schema validation. Unrecognized wording and languages continue through Groq. Malformed model output gets at most one structured-extraction retry within the original timeout; quota and availability failures have distinct messages and do not cause automatic saves.

After successful confirmation of interpreted transaction logging, the assistant closes and the underlying page shows the saved count. Failed saves and unsaved proposals stay open. Opening the assistant again starts a fresh conversation. Manual income offers Salary, Business, Gifts and Other; expense choices omit Salary. Switching type clears an incompatible category. Older records retain their existing categories and IDs when edited.

Historical behavior (superseded by migration 012 and SPEC 34): appearance remained browser-local. Profile loading retains the saved appearance and merges only fields actually edited during loading. Late profile responses from a previous identity cannot replace the active profile. These changes prevent a loading/default draft from replacing Light with System during sign-out/sign-in or subsequent preference saving. They do not introduce cross-device appearance synchronization or require a database migration.

Invalid email codes now report **Invalid or expired email code. Check the code or request a new one.** Guest migration has a plain-language explanation: it moves this browser's pre-sign-in cloud guest records into the verified account after explicit confirmation; it is optional, and existing account profile details are retained.

### Retest these fixes

1. Save Light appearance, sign out and sign back into the same account twice in the same browser. Reload Profile; Light, name and voice language must remain correct. While a profile is loading, changing appearance must not blank the loaded name/language.
2. Submit a wrong numeric email code. Check the explicit invalid/expired-code message, retained code input and the resend/change-email action. Live email delivery and actual account sign-in remain provider-dependent manual checks; automated tests use isolated fixtures.
3. Ask all five financial questions above and compare values with saved Transactions and Goals. Category expenditure must include category entries; goal progress must name the goal or request an exact name if ambiguous. Queries must not write transactions.
4. Interpret one or several transactions, then confirm. Check automatic dismissal, page-level saved-count feedback, exactly one saved batch and refreshed totals. Cancel or simulate a failed save and check that nothing is silently saved or dismissed.
5. Switch a new manual transaction between Expense and Income. Check the relevant category choices and required reselection of incompatible values. Edit an older record with a category outside the new list; its existing category must remain available.
6. Docker diagnostics on this machine found Docker Desktop stopped; starting it restored engine connectivity. The isolated image build then failed because Docker storage became read-only while C: reached zero free bytes. Container startup is therefore not verified. Free sufficient C: space or move Docker Desktop's disk using its settings, restart Docker Desktop, then run `docker compose up --build -d --wait`, `docker compose ps` and `docker compose logs fintrk` from the repository root. No existing Docker data was pruned or relocated. The Dockerfile now copies all shared calculation modules needed by SPEC 20–24.

Local unit/API and browser checks use isolated databases. Live interpretation spot checks use synthetic in-memory records and do not confirm proposals. No dependencies or Git commits were added for these fixes.

## SPEC 25 — advanced budget management

Budgets extend the existing **Spending limit** goal, retaining its ID, category, target and transaction source. On **Goals → Create goal**, choose Spending limit, name, amount, optional expense category, and weekly, monthly, yearly or custom dates. Select **Repeat automatically each period** and **Roll over positive unused budget** independently. Repeat-until dates must finish a complete period. Weeks start Monday; all calendar boundaries use Asia/Kolkata. Custom repetitions keep the inclusive duration of the first period.

Each managed budget stores distinct period IDs and configuration snapshots on the existing goal. Closed periods retain their original limit, category, name and rollover setting; edits affect current and future periods. Once started, the first dates/frequency are retained to protect history. Use renewal or create a separate budget for another schedule. Legacy spending limits retain their original shape until edited, archived or renewed; savings goals and contributions remain separate.

Available budget is the period limit plus eligible incoming rollover. Net expenditure includes active expenses minus linked refunds in the period/category where they occurred. Remaining is `max(0, available − net expenditure)`; overspending is shown separately. Utilization uses available budget as its denominator. Remaining days include today and the final day. Refund-only periods can have negative expenditure and a remaining amount greater than the available limit. All amounts use the shared deterministic TypeScript engine with safe-integer overflow checks.

Only positive unused balances carry into an adjacent period when that outgoing period enabled rollover. Overspending carries zero debt. Changes to past transaction amounts, dates, categories, refunds, deletion or restoration recalculate affected balances and every following rollover; financial totals are never frozen in snapshots. Turning off outgoing rollover does not remove carry already earned from the previous period.

Cards show available budget, incoming rollover, remaining amount, utilization, days and **Budget history**. States are Active, Approaching limit (80–100%), Exceeded limit (above 100%), Completed (ended within limit), and Expired (archived or past the configured end date). Archived budgets are hidden by default and excluded from the overview; enable **Show archived budgets** to inspect them. Archive requires confirmation, stops automatic creation and cancels unstarted planned periods while retaining historical and current periods. Existing period dates and calculations are retained.

**Renew budget** requires confirmation and creates a distinct next period. An ended/lapsed budget renews in the current calendar period; a lapsed custom budget restarts today. Gaps receive no rollover. Renewal clears archive/end scheduling, preserves history and uses an owner-scoped retry receipt to avoid duplicate periods. Only one future period can be planned. Automatic repeating periods are materialized and persisted when goals are read, using the same calculation code in SQLite and Supabase; no scheduler or dependency is added. A budget supports up to 1200 periods and reports an error beyond that limit.

SQLite adds the goal metadata column automatically. Supabase deployments must apply [migration 006](backend/migrations/006_budget_management.sql) once after 001–005. Existing IDs, records and guest-transfer behavior are preserved. Hosted migration execution is not performed automatically.

### Manual verification for SPEC 25

1. On **Goals**, create an overall monthly Spending limit of ₹1000 with repeat and rollover enabled. Check the period dates, available ₹1000, zero spending and inclusive remaining days. Create a weekly Groceries budget and verify Monday–Sunday dates; also try yearly and custom dates. An incomplete repeat-until boundary should fail without losing the draft.
2. Add ₹600 of eligible expenses in the first period and inspect the following period: available should be ₹1400. Spend ₹1500 there; it should show ₹100 over limit and the next period should start at ₹1000. With rollover disabled, every period starts at its configured limit.
3. Open **Budget history**. Correct the first expense from ₹600 to ₹800, then add a linked ₹200 partial refund. Verify past net spending, remaining/carry and following available balances update. Move a transaction between dates/categories, delete and restore it, and check only eligible active records contribute. Income must not consume budget.
4. Edit a managed budget's name, category, limit and rollover setting. Verify closed history retains old settings and current/future periods use the changes. Started first dates/frequency should be locked. Check dashboard utilization and a remaining-budget assistant query against the same available amount.
5. Archive and cancel first; then confirm archive. Verify the card hides, **Show archived budgets** reveals its Expired state/history, and the overview excludes it. Renew and cancel first; confirm renewal, reload and verify one new period and preserved IDs/history. A second future renewal must be unavailable.
6. Test the 80%, 100% and over-limit boundaries, an ended one-off budget, and a configured repeating end date. Verify Active/Approaching limit/Exceeded limit/Completed/Expired states. Check phone and desktop layouts, including horizontal scrolling inside long history tables without page overflow.
7. For Supabase, apply 006 in an approved deployment account before testing. Verify saved budgets/history survive reload and guest-to-account migration, and another owner cannot access them. Local tests execute the SQL with isolated PostgreSQL fixtures; this is not evidence that a hosted deployment has been migrated.

Stop after SPEC 25 tests and manual verification instructions. No Git commit is included.

## SPEC 26 — voice-controlled financial planning

The existing assistant now distinguishes plan creation, updating, archiving, queries, allocation additions and allocation withdrawals from transaction logging. Supported intents are `CREATE_BUDGET`, `UPDATE_BUDGET`, `ARCHIVE_BUDGET`, `QUERY_BUDGET`, `CREATE_GOAL`, `UPDATE_GOAL`, `ARCHIVE_GOAL`, `QUERY_GOAL`, `ALLOCATE_SAVINGS` and `WITHDRAW_SAVINGS`. The deterministic parser supports explicit English and regional patterns; the configured Groq schema also supports planning extraction without IDs, calculations or financial histories. No provider credentials are required for the supported parser commands. No live provider accuracy evaluation is claimed for SPEC 26.

Examples: **Set my monthly food budget to 5000 rupees**, **I want to save 50000 for vacation by December**, **Add 2000 to my emergency fund**, **Withdraw 500 from my emergency fund**, **Increase my grocery budget to 6000**, **Change my vacation goal deadline to 2027-01-15**, **How much more do I need for my vacation?**, and **Am I on track with my savings goal?**. Names can be quoted. Supported multilingual creation includes **मुझे छुट्टी के लिए दिसंबर तक ५०००० रुपये बचाने हैं**, **मला सुट्टीसाठी डिसेंबरपर्यंत पन्नास हजार रुपये वाचवायचे आहेत**, **મારે પ્રવાસ માટે ડિસેમ્બર સુધી 50000 રૂપિયા બચાવવા છે**, and **Mujhe vacation ke liye 50000 save karna hai by December**. Unknown or incomplete wording requires clarification; it is not silently saved.

An unqualified month deadline uses the end of that month in the current India calendar year and shows the exact date for review. An already elapsed deadline requires a current/future date with its year. A new savings goal starts today unless explicit dates are supplied and uses a custom date range. A named weekly/monthly/yearly budget uses the existing calendar period and repeats automatically with rollover initially disabled; all settings are editable before confirmation. Setting an existing unique budget updates its ID rather than creating a duplicate. A generic new budget without an expense category is overall. An increase **to** an amount sets the new limit; relative **by** commands request the exact final target instead of guessing.

Matching uses only the current owner's repository records, with exact case-insensitive names and explicit category/period/date filters. Several matches produce selection cards; no mutation can be confirmed before one plan is selected. **The second one** and supported ordinal equivalents also select an ambiguous plan through the same voice/text interpretation route. Missing targets or deadlines, invalid dates, no matches and excessive withdrawals produce clarification/errors without writes. Additional clarification information never triggers an automatic save.

Confirmation cards show the old and proposed plan. **Edit proposal** opens the existing goal form in draft mode; **Use revised plan** updates the card without writing to the repository. Allocations have an editable rupee amount. **Confirm plan** is a separate explicit action. Cancellation, New Conversation, expiry and newer interpretation revisions invalidate pending confirmations. A busy guard prevents duplicate submissions, and the existing owner-scoped request table stores persistent planning receipts. Failed confirmation retries keep the exact request ID and reviewed payload. The repository compares the expected goal and allocation snapshot atomically, so edits, deletion or another allocation after interpretation require a fresh proposal.

Savings are **theoretical allocations, not verified bank balances**. Neither adding nor withdrawing an allocation transfers money, changes income or creates an expense. A withdrawal is a positive-amount reversal (`direction: withdrawal`) on the existing contribution record type. Its date must stay within the savings goal; the cumulative allocation cannot become negative on any reporting date. Existing positive contributions and IDs remain unchanged. Savings goals gain an optional archive date in existing goal metadata; archived budgets and goals can be shown using **Show archived budgets and goals** and are excluded from the active overview.

Planning answers use the shared deterministic TypeScript engine. Contributions dated after today are excluded from these as-of-today answers. Net progress is allocations minus withdrawals inside the goal dates. Remaining is `max(0, target − net allocation)`; remaining days include today through the deadline, or the entire upcoming period before its start. Required daily contribution is integer-paise ceiling division of remaining by those days; an unfunded expired goal has no achievable daily rate. The linear trajectory is `target × elapsed inclusive calendar days / total inclusive goal days`, clamped before start/after end. Its displayed amount rounds upward to the next paise; ahead/behind/equal compares the exact rational value using integer arithmetic. This is an even allocation schedule, **not an AI forecast**. It does not account for expected salary, returns or bank activity.

SQLite adds the optional contribution direction column automatically. Supabase deployments require [migration 007](backend/migrations/007_voice_planning.sql) once after 001–006. It extends existing contributions, adds atomic plan confirmation/receipts, and preserves withdrawals and archived goal metadata during guest transfer. Hosted migration execution remains a deployment step and has not been performed automatically. No dependencies or Git commits are added.

### Manual verification for SPEC 26

1. Open the assistant on **Goals**. Say/type **Set my monthly food budget to 5000 rupees**. Check category, limit, period and repeat/rollover settings. Open **Edit proposal**, change the limit, then **Use revised plan**. Verify no goal exists or changes until **Confirm plan**; confirm and reload to check persistence and the original ID on subsequent updates.
2. Say **I want to save 50000 for vacation by December**. Check the full deadline/year and theoretical-allocation disclaimer. Try a regional example above. Cancel first and verify nothing saved, then repeat and confirm. Missing amount/name/deadline should request details. For an elapsed month, provide its exact future year.
3. Create an Emergency fund savings goal whose dates include today. Say **Add 2000 to my emergency fund**, review and confirm. Say **Withdraw 500 from my emergency fund**, review and confirm. Check ₹1500 net allocation in Goals, two contribution entries through `/api/goals`, and unchanged Transactions, income and expenditure. A withdrawal above the available allocation must fail. No bank transfer should be claimed.
4. Create two savings goals with the same name or two monthly Grocery budgets. Request an allocation or increase. Verify no confirm button until you select a plan, either by its card or **The second one**. Check the chosen name, dates and ID. Confirming an older revision must fail. Another guest/account must not see or select those plans.
5. Ask **How much more do I need for my vacation?** and **Am I on track with my savings goal?**. Check progress, remaining, inclusive days, rounded required daily allocation and the labelled linear target. For a ten-day ₹1000 goal, at the end of day five the linear target is ₹500; ₹500 allocated is on track, less is behind and more is ahead. Querying must not write any record.
6. Interpret an update/allocation, change the goal or add another contribution in another tab, then confirm the earlier proposal. Expect a conflict and a fresh-review instruction. Try repeated confirmation and a network retry; only one mutation should persist. Cancel or clear the conversation and verify an old confirmation is rejected.
7. Say **Archive my vacation goal** or **Archive my grocery budget**, select if ambiguous, inspect and confirm. Check the default list and overview hide it, while **Show archived budgets and goals** retains it with its history. Allocations to an archived savings goal must be rejected.
8. Check real microphone transcription in your browser, including one regional command. The same proposal flow is used for voice and text. Automated browser tests use an isolated local database, and microphone/provider fixtures do not establish live speech-recognition or hosted-provider accuracy. For Supabase, apply 007 using an approved account before verifying hosted persistence and guest migration.

Stop after SPEC 26 verification; wait for manual approval before another specification.

## SPEC 27 — advanced financial insights

Open **Home → Explore insights** or `/insights`. The approved bottom navigation is unchanged. The page reads existing owner-scoped transaction and goal snapshots; it adds no endpoint, dependency, migration, predictive model or LLM request. Existing dashboard charts and financial behavior remain available.

Insights has one global India reporting range: Today, Week, Month, Quarter, Year or Custom range. Weeks start Monday; quarters start January/April/July/October; named periods are full calendar periods. Every KPI, chart, description and drill-down uses that range. Average daily expenditure divides signed net expenditure by every inclusive calendar day, including empty/future days within a named period, consistent with the existing full-period policy. Custom ranges support up to ten years; invalid/reversed dates show an error instead of zero metrics.

The six KPIs are total income, net expenses after linked refunds, net savings, savings rate, average daily expenditure and active transaction count (including refund entries). Net savings is income minus net expenditure, not a bank balance or savings-goal allocation. Deleted records are excluded. Refunds reduce expenditure on their actual date and payment method, so net categories, days and cumulative totals can be negative. Negative distributions use the existing signed-bar fallback instead of an invalid donut. Highest-expense lists exclude refunds and rank individual records; split-payment components remain individual entries there.

The page includes grouped income/expenditure bars, daily and cumulative expenditure lines, category and payment distributions, horizontal category comparison, monthly net savings, Monday–Sunday spending totals, highest expenses, named merchant frequency and budget utilization. Long chart labels are shortened visually, with exact names/amounts in tooltips and accessible data tables. Monetary axes use compact INR labels. Category/payment legends and chart data buttons are keyboard-accessible transaction drill-downs; painted donut slices and bar categories are clickable too. Detail lists load 25 entries at a time, and longer chart tables can reveal additional rows.

Enable **Compare with previous period** for the preceding calendar day/week/month/quarter/year, or the immediately preceding equal-length custom range. Absolute changes and relative percentage changes are shown for KPIs; rate differences use percentage points. A zero baseline has no relative percentage, and no-income savings rates remain undefined. Signed negative baselines use `difference / abs(previous)`. Expense increases/decreases use neutral comparison text rather than assuming every increase is harmful.

Comparison charts align ordinal days, flow buckets or months and explicitly label their prior dates. Different-length periods retain previous-only buckets, with missing selected values shown as unavailable rather than invented zeroes. Weekday comparisons align the same weekdays. Daily flow buckets are used for ranges up to 62 days; longer ranges use clipped calendar-month portions. Monthly savings always includes only the part of each month inside the chosen range. Category comparisons include categories present in either period. Highest expenses are shown as separate ranked lists rather than suggesting that unrelated records are comparable purchases.

Merchant frequency uses only supplied merchant names on original expenses, normalizing case and repeated whitespace. Descriptions are not guessed as merchants. A linked split group counts once per merchant, while its constituent entries remain visible in drill-downs. Refunds do not count as new merchant purchases. Weekday totals are not normalized for how often a weekday occurs in the selected range.

Budget utilization reuses historical budget-period configuration and rollover calculations. Its numerator includes only selected-range eligible expenses/refunds in overlapping budget periods. The denominator is the sum of the **full available amounts** of those periods, including deterministic incoming rollover, without prorating partial periods. Across several periods this is weighted utilization, not an assertion of current available cash. Historical corrections recompute rollover; archived budgets remain eligible for historical reports. Budget drill-downs use the actual matching record IDs. A goal-data outage hides budget results with a retry option while transaction insights remain available; a transaction outage hides all financial metrics instead of fabricating an empty dataset.

Deterministic descriptions identify the largest positive net spending category and highest positive net spending day. Ties use stable alphabetical/date ordering. Refund-only or zero-spend periods explain the absence of positive spending. The page does not infer reasons for spending or predict future activity.

### Manual verification for SPEC 27

1. From **Home**, select **Explore insights**. Verify the original five bottom navigation controls remain unchanged and `/insights` also loads directly. Switch through Today, Week, Month, Quarter and Year; verify the displayed Asia/Kolkata start/end dates, Monday weeks and calendar quarters.
2. Set a known custom range with income, expenses and linked partial refunds. Compare all six KPI cards against the active Transactions records. Confirm out-of-range and deleted entries are excluded, refunds reduce net expenses, and the average uses the inclusive number of calendar days. With no income, savings rate must show an explanation rather than 0% or Infinity.
3. Enable comparison. Check the explicitly displayed previous dates and absolute/percentage changes against saved records. For ₹100 versus a zero baseline, expect an absolute change and an unavailable percentage. Try February versus January: prior-only days must remain labelled, without adding invented selected-period days.
4. Inspect all requested visualizations. Use category/payment legend buttons and a painted donut slice to open **Contributing transactions**. Verify selected versus previous range, matching count, refunds and exact net totals. Open chart data tables and drill into a daily bucket, cumulative date, month, weekday, merchant or budget. A cumulative point should show expenses only through that point, and a grouped flow bucket should show only that bucket's entries.
5. Add an optional merchant name to a few expenses, including a linked split group. Verify case/whitespace-normalized counts, one purchase per split group, no refund purchases and no guessed merchants from descriptions. Check the highest expenses are original individual records, with split components labelled by the stated policy.
6. For a budget spanning the selected range, compare selected net spending against the full available limit and incoming rollover. Narrow the range to a few days; spending must narrow while the full-period denominator remains explicitly labelled. Correct an older expense or add a refund and check recalculated history/rollover. Archived budgets should still appear in relevant historical ranges.
7. Test an empty period, a refund-only period, reversed/invalid dates and a comparison with no previous records. Check helpful empty/undefined states and no fabricated percentages. Simulate transaction or goal read failure separately; financial errors should not masquerade as zero balances.
8. Check mobile and desktop, light and dark themes, keyboard focus, chart legends, tooltips and exact-value tables. Long tables should scroll inside their cards without horizontal page overflow. Analytics must not trigger `/api/assistant/interpret` or any new provider request.

Stop after SPEC 27 tests and manual verification instructions. No Git commit is included.

## SPEC 28 — recurring transactions and subscriptions

Open **Goals → Recurring transactions & subscriptions**. Recurring income and expense rules store description, category, exact INR amount, payment method, daily/weekly/monthly/yearly frequency, start date, optional inclusive end date, next expected occurrence, status and an optional explicit subscription designation. The existing Transactions page offers **Repeat** on original entries to copy one entry into a proposed recurring rule. It never changes or duplicates the source transaction; linked refunds cannot become rules, and split components are not guessed into a purchase total. Conversion defaults to the next future occurrence to avoid assuming earlier unknown payments.

**Review recurring rule** opens an explicit confirmation. Nothing is saved until **Confirm recurring rule**. Creating and editing rules, subscription designation, pause/resume and archive all require confirmation. Started rules retain their start date/frequency once occurrences exist; archive and create a separate rule for a different cadence. Amount/category/payment/description/end/next-date edits affect future generation; already generated drafts retain their own snapshots. The next expected date must be on the original anchored schedule. An ended schedule can have no next date; extending it requires explicitly selecting the next scheduled date.

Dates use Asia/Kolkata. Daily/weekly rules retain their start weekday; weekly recurring rules are not Monday-based budgets. Monthly schedules retain the original day: January 31 → February 28 → March 31. Yearly February 29 schedules use February 28 in ordinary years and return to February 29 in leap years. End dates include occurrences due on that day. For an intended monthly 31st, use a start date that actually contains a 31st and a next occurrence on the appropriate clamped schedule.

Opening the app, returning focus, reconnecting online, periodic foreground synchronization and **Synchronize recurring drafts** generate overdue/due **pending drafts only**. Missed dates are retained individually. Each sync processes at most 200 date steps; if more are outstanding, the page says so and the next sync continues without discarding dates. A unique `(owner, rule, due date)` constraint prevents multiple drafts for the same occurrence. Optimistic rule snapshots and the existing owner lock protect concurrent synchronization. No background worker or dependency is introduced.

Each draft can be edited, confirmed as completed, skipped or cancelled. **Save pending draft** preserves a pending draft and does not create a transaction. A separate **Confirm completed transaction** inserts its exact reviewed details through the existing transaction service, atomically with occurrence resolution. Skip/cancel also require confirmation and remain terminal in occurrence history. Rule pause/archive stop further generation but do not erase existing pending or resolved occurrences. Rewinding a next date cannot regenerate a confirmed/skipped/cancelled occurrence. Deleting a confirmed transaction later does not recreate it on the next sync.

Pending amounts, upcoming expenses and expected income stay separate from all actual metrics, budgets, goals and Insights. Draft dates initially carry the existing day-only uncertainty marker; no exact payment time or completed payment is asserted. An edited actual date cannot be in the future when a draft is confirmed. Confirmed transactions refresh the existing dashboard, spending limits and Insights through the current transaction snapshot events.

The subscription summary counts only active expense rules that the user explicitly designated and confirmed as subscriptions. It shows scheduled charges in the exact inclusive 30-day window starting today, including pending charges due inside that window once. Earlier overdue dates are listed separately rather than counted as future charges; paused/archived rules are excluded. There is no guessed merchant subscription classification, monthly-equivalent pricing or claim of verified billing/payment.

Voice/text commands include **My rent is 10000 every month on the first**, **My salary is 50000 every month**, **My streaming subscription is 500 every month**, **Show my recurring rules** and **Show my subscriptions**. The assistant extracts rule parameters, then opens the same editable rule form and confirmation. Missing optional payment methods remain Unspecified; ambiguous stated methods require clarification. Explicit start/end dates can be given as ISO dates. Without an explicit past start, a voice rule starts at the next expected occurrence rather than manufacturing historical obligations. Ambiguous completed-payment-versus-recurrence statements require clarification. Recurring proposals are tied to the short-lived owner-scoped assistant session; revised commands or cleared/expired sessions invalidate older confirmations. The LLM never inserts records or produces actual financial totals.

SQLite adds two new owner-scoped tables without changing existing transaction records or IDs. Supabase deployments require [migration 008](backend/migrations/008_recurring_transactions.sql) once after 001–007. It adds the rule/occurrence tables and invoker RPC with RLS, unique due dates, atomic confirmation/retry protection and guest-reset/transfer support. Rules and occurrence history migrate with the same IDs, and account deletion cascades through their existing owner. Hosted migration execution has not been performed automatically. No dependencies or Git commits are added.

### Manual verification for SPEC 28

1. On **Goals**, create a recurring expense for today, leave subscription off, and select **Review recurring rule**. Verify there are no saved rules until **Confirm recurring rule**. After confirmation, check one pending draft and unchanged actual Transactions/dashboard/Insights. Repeat for recurring income and an optional end date.
2. Open **Edit draft**, change amount or actual payment date, and **Save pending draft**. Verify actual totals remain unchanged. Open completion confirmation and go back first; then confirm. Check exactly one actual transaction with the edited values and refreshed budget/insight metrics. Retry/reload/synchronize repeatedly; it must not duplicate the occurrence or transaction.
3. Create a short daily rule with a past start and today as its end. Reopen the app to generate all missed dates. Skip one draft, cancel another and confirm a third. Verify separate resolved statuses and only the confirmed one in actual metrics. For a large backlog, follow the explicit next-batch message until caught up.
4. Verify January 31 → February's final day → March 31 and February 29 yearly behavior using rule dates and controlled test clocks. Weekly income should stay on its chosen start weekday. Invalid/unanchored next dates, reversed dates and future completed payments must fail without saving.
5. Pause and confirm; verify new generation stops. Resume and confirm; verify missed dates become pending drafts. Change a future amount/payment method and check existing drafts keep their original details. Archive and confirm, then **Show archived recurring rules** to inspect retained history.
6. On Transactions, choose **Repeat** on an original expense or income. Review its copied fields and future default next date; confirm. Verify the original record/ID/amount is unchanged and no second completed transaction was created. A split entry represents just that component; a refund must not offer conversion.
7. Say **My rent is 10000 every month on the first**. Review the proposed amount, category, Unspecified method if absent and exact next date. Edit the proposal if needed, then separately confirm the rule. Say **Show my recurring rules** and verify the saved owner-scoped schedule appears. An earlier assistant proposal must fail after a newer command or New Conversation.
8. Designate a streaming expense as a subscription and confirm. Check its rule and exact 30-day expected charges. A normal recurring expense must not automatically appear as a subscription. Pending/expected values must not be represented as actual expenditure or verified bank charges.
9. In two tabs, attempt concurrent sync and stale confirmations; one rule/date draft and one completed transaction should persist. Check another guest/account cannot retrieve or mutate them. For Supabase, apply 008 through an approved account before testing hosted persistence, guest migration and guest reset. Local PostgreSQL tests do not establish that the hosted migration has been applied.

Stop after SPEC 28 tests and manual verification instructions; wait for approval before another specification.


## SPEC 29 — financial alerts and reminders

The header bell opens an owner-scoped notification inbox with an active unread count, read/unread controls, dismissals and an optional resolved/dismissed history. Profile → **Alerts and reminders** controls each of the nine alert types independently. Budget thresholds default to 80% and 90% (configurable from 1–99%); exceeded-budget alerts are separate. Daily logging reminders are off by default. Reminder windows and time are configurable; all calendar and time boundaries use Asia/Kolkata.

Alerts are evaluated from actual repository records by the existing deterministic TypeScript financial engine, without LLM calls or new paid services. Evaluation runs on launch, once per minute while visible, on focus/reconnection, after recurring synchronization, after local financial changes and after alert preferences change. Changes made elsewhere appear on the next evaluation. Pending recurring drafts remain separate from completed income/expenditure. Savings progress uses theoretical allocations, not bank balances.

Stable owner-scoped keys prevent repeat alerts for a budget threshold/period, recurring occurrence, goal deadline/completion, summary period or daily reminder date. Re-evaluation updates the facts while preserving read/dismiss states. Refunds, corrections, archiving, resolved drafts or disabling a type make ineligible alerts inactive; history remains available and no longer contributes to unread counts. Re-crossing the same threshold in the same period reuses its existing notification. Historical notices cannot create a second browser banner. Weekly/monthly summaries cover only the latest fully completed calendar period with saved records, rather than generating every missed historical summary. Daily reminders appear after the configured time when no original active expense has been recorded for that India reporting date.

Browser notifications are optional and require the explicit **Allow browser notifications** action in Profile, followed by **Save alert settings**. Unsupported/blocked browsers retain full in-app functionality. Banners contain generic text, and an atomic server-side claim allows at most one foreground delivery attempt per fresh unread alert across tabs. Permission alone does not enable delivery. Delivery failures still leave the in-app alert available. **Notifications have no background push infrastructure or closed-browser schedule.** The later PWA shell worker only caches static assets. Reminders may appear on the next visit rather than exactly at their configured time. OS/banner delivery itself depends on browser and device settings.

SQLite creates the two additional notification tables non-destructively on startup. For Supabase, apply [009_notifications.sql](backend/migrations/009_notifications.sql) once after migrations 001–008; see [deployment instructions](backend/SUPABASE.md). No hosted database migration is applied automatically. Guest migration transfers alert preferences/history with their underlying records; reset/account deletion clears only that owner's data.

Manual verification (use a test guest or approved account):

1. Apply migration 009 if using Supabase, restart FinTrk, and open **Profile → Alerts and reminders**. Change thresholds/windows/time, save, reload, and verify persistence. Disable an individual type and confirm other types remain enabled.
2. Create a current ₹1,000 budget and save ₹800, then ₹150 of eligible expenses. Open the header bell: the 80% and then 90% alerts should appear once. Spend above ₹1,000 to see the separate exceeded alert. Refund/correct below a threshold: the alert should leave the active inbox and remain in history. Re-cross/reload: no duplicate row.
3. Verify each notification offers exactly View details and Mark as read. Mark it read and verify it immediately leaves the list and stays read after reload. Choose **View details** to verify the exact budget/goal/recurring section opens. For summary alerts, verify Insights selects the same dates shown in the alert.
4. Create an upcoming recurring expense within the configured window. Synchronize a due occurrence, check its pending-draft alert, then skip/cancel/confirm it. Verify the pending alert resolves and no pending amount becomes actual income/expenditure without confirmation.
5. Create a savings goal ending within the configured window; check its deadline alert. Add sufficient theoretical contributions, then a withdrawal. Verify completion/progress alerts follow saved allocations and never describe a verified bank balance.
6. Save transactions in the previous calendar week/month, refresh, and verify the corresponding summaries. Enable a daily reminder with a time earlier than now and no original expense recorded today; open the bell. Save an expense today and verify the reminder resolves. Closing the browser will not schedule delivery.
7. On a supported browser, confirm there is no permission prompt on launch. Use the explicit Profile permission button, save browser delivery, and trigger a new unread alert. Check the OS banner if permitted, then refresh/open another tab: no duplicate delivery attempt. Deny/block permission and verify in-app alerts still work. Verify guest/account switching never exposes another owner's inbox or preferences.

Automated coverage includes exact threshold comparisons (including floating-point boundary regression), refunds/corrections, rollover/date boundaries, recurring/goal eligibility, completed-period summaries, daily India-time reminders, deduplication, state persistence, preferences, owner isolation, SQL migration/CAS behavior, delivery claims, navigation, mobile/tablet/desktop layout and inbox accessibility. Browser-delivery tests use a controlled Notification API fixture; real OS delivery and hosted deployment require the manual checks above.


## SPEC 30 — financial reports and CSV exports

Open **Reports and Export** from Profile or Transactions. Choose a monthly, yearly or inclusive custom date range and generate a preview. The backend reads the current owner's complete active transaction history through the existing repository, applies Asia/Kolkata date filtering, and uses the deterministic financial engine for income, gross expenditure, refunds, net expenditure, net savings, category breakdowns and transaction counts. Deleted records, unconfirmed recurring drafts and theoretical goal allocations are excluded. Refunds reduce expenditure on their own recorded date, including when the original purchase falls outside the selected period.

The preview is a dated snapshot. Changing the period removes the previous preview and download action; regenerating includes later stored changes. The preview shows summary totals, category counts and a sample of the first ten transactions. CSV includes **every matching record**, irrespective of the Transactions page's filters or pagination. A separate acknowledgement and **Confirm CSV download** action are required; previewing or cancelling never downloads a file. Export uses the exact reviewed snapshot. Account/session changes unmount and discard that snapshot.

CSV fields: transaction ID, India reporting date, India time, description, type, INR amount, category, payment method, merchant, notes, time precision and linked original transaction ID for refunds. Amounts use exact decimal INR with two fractional digits, without thousands separators. Refunds have positive amounts and the explicit type **Refund**, so they are not mistaken for regular income. A missing exact time is blank; the time-precision column preserves day/part-of-day information instead of exporting an internal sorting anchor as a real clock time. Optional fields are blank when unavailable.

Files use UTF-8 with BOM, CRLF row separators and double-quoted cells with escaped quotes and embedded newlines. Text beginning with spreadsheet formula prefixes (`=`, `+`, `-`, `@`), including behind whitespace/invisible controls, is prefixed with an apostrophe. Leading tabs and line breaks are also neutralized. Keep this protection intact when opening or resaving exports; external spreadsheet import settings can reinterpret text. Monthly filenames follow `FinTrk_Transactions_2026-11.csv`; yearly/custom filenames identify the year or exact dates. Empty exports contain column headings only.

**Print financial report** opens the browser print dialog for the summary/category report. Print styles hide navigation, filters, download controls and transaction samples, and use a white print-friendly layout. The browser may offer Save as PDF; no PDF-generation dependency was added. Generated reports are held only in the response/UI memory; no report files or report history are stored on the server. CSV Blob URLs are revoked after starting the user-confirmed download. No new dependencies or database migration are required.

Manual verification:

1. Open Reports and Export from both **Profile** and **Transactions**, and verify the existing bottom navigation stays the same.
2. Preview a populated month/year/custom range. Compare income, gross expenditure, refunds, net expenditure, net savings, category totals and record counts against saved transactions. Test India-midnight boundaries and a refund whose original expense is in a different period.
3. Use more than 25 transactions and apply Transactions-page filters. Open Reports, choose the desired dates and confirm that the CSV contains all matching records, including later pages, rather than inheriting the list's pagination or filters.
4. Select **Download transaction CSV**. Verify confirmation is disabled until acknowledged, Cancel creates no download, and confirmation produces the named file. Inspect Hindi/regional text, commas, quotes, multiline notes, exact two-decimal INR and blank optional/unspecified-time fields. Test formula-like descriptions/merchant/notes: cells must be escaped and prefixed with an apostrophe.
5. Preview an empty period and confirm the zero summary/header-only CSV behavior. Reverse a custom range and verify the error and absence of an export action. Changing the period should remove the old preview until regenerated.
6. Select **Print financial report** and inspect the actual browser print preview: summary/category rows remain readable, while navigation and input/download controls are absent. Verify Save as PDF if your browser provides it.
7. Switch between a test guest and an approved signed-in account. A previous owner's preview must disappear and each newly generated report must contain only that active owner's records. A failed authorization/backend request must not show a guest fallback or enable a stale download.

Automated coverage checks date boundaries, exact arithmetic, refunds, CSV quoting/UTF-8/formula protection, empty exports, complete repository retrieval, guest/account authorization, UI confirmation/cancellation, mobile/tablet/desktop downloads, accessibility and print-media styles. Real browser print-dialog/device settings and external spreadsheet import behavior still require the manual checks above.


## SPEC 31 — Google Sheets export integration

Profile now has a separate Google Sheets connection. After explicit Google authorization, FinTrk creates and retains one empty **FinTrk - Transactions** workbook with a managed **Transactions** worksheet. Only an explicitly confirmed **Update Google Sheet** exports the full confirmed, non-deleted historical record set through the present. Monthly/yearly CSV downloads stay independent and do not create Google workbooks. Refreshes replace managed values atomically, reflect corrections/refunds/deletions and never import manual Google edits. Manual spreadsheet values may be overwritten.

Google tokens remain encrypted on the backend and bound to the signed-in FinTrk account. The optional integration uses file-specific app access (`drive.file`) with `openid email` for linked-account identification, without using Google to sign in to FinTrk. Missing Google credentials disable only this feature. Reconnect retains the original workbook; missing or uncertain workbooks need recovery or separately approved replacement. Rate limits, expired/revoked grants and uncertain write results produce status/error states rather than false success or automatic duplicate creation.

For Supabase, apply migration 010 after 001–009. Add the optional backend-only Google secrets described in [Google Sheets setup and security](backend/SHEETS.md); no new dependency was required. Real Google credentials/consent/API access have not been verified automatically. [Actual Google integration manual checklist](backend/SHEETS.md#actual-google-integration--manual-verification) is separate from mocked automated coverage.


## SPEC 32 - Offline financial tracking and synchronization

Synchronization timeout recovery: account verification has a 45-second browser deadline and transaction synchronization a 60-second deadline, covering the backend's sequential, individually bounded authentication/repository checks. Previously both inherited the generic 15-second deadline, which could display “signal is aborted without reason”. A timeout now identifies account verification or transaction synchronization, retains the queue and operation IDs, and permits the normal idempotent retry. A successful verified sync also clears an old failure when its queue is empty; it never removes an unsynchronized operation to clear the status. No server-side authorization or conflict rule is bypassed.

Authenticated transaction snapshots, goals and essential profile preferences are cached in IndexedDB under the verified account UUID. Guest mode retains its existing server persistence. Manual transaction creation, editing and deletion first commit an operation with a permanent UUID to IndexedDB; local totals and supported local text commands include pending changes. Native IndexedDB transactions are sufficient; no production wrapper dependency was added. `fake-indexeddb` is a test-only dependency.

The production service worker caches only the application shell and build assets, never API responses or credentials. After an initial successful online load and worker installation, the application can reload offline. Offline account selection uses a prior locally verified identity; it does not authenticate requests. Every sync verifies the current backend session and sends the expected account UUID. Backend authorization and RLS remain mandatory. Logout clears the local account selector and memory snapshots while preserving pending data isolated under its original owner; signing back into that account restores it. Successful account deletion clears that account's IndexedDB data. Another tab's logout/account switch also invalidates memory snapshots.

A durable FIFO queue synchronizes on reconnect, after a new manual change, and periodically while changes remain pending. **Sync Now** retries immediately. Each operation has an owner-scoped receipt recorded atomically with its database mutation. A lost response is safe to retry with the same operation ID; a retry cannot reapply an old change over a newer commit. Ordinary updates follow database commit order under the existing owner lock, without device timestamp comparisons. Deletes check the reviewed record; updates to deleted records and stale destructive changes fail explicitly. A failed operation and all later operations remain queued. The pending-change details show retained payloads. **Resolve pending change** permits only explicit acknowledged removal of the selected operation and explains that an uncertain already-committed mutation cannot be undone this way.

Cloud speech recognition and hosted LLM inference require connectivity. Offline text commands are deliberately limited to **balance**, **total income**, and **total expenses**, calculated from the local transaction projection. Use the transaction form for offline entry; goal mutations and other hosted services still require a connection. Local data may lag the cloud, and pending changes are not committed cloud records. Browser storage clearing or eviction can remove local data; keep pending changes synchronized when possible.

For hosted accounts, apply `backend/migrations/011_offline_sync.sql` after 001-010 before using synchronization. No hosted database was changed automatically.

Manual verification:

1. Sign in using an approved account, visit Transactions, Goals and Profile online, and wait for the production service worker to become active. Confirm that confirmed records and preferences load normally.
2. Disable network connectivity. Create a manual transaction, edit it, and delete another record. Verify the Offline label, pending count, retained details and updated local totals. Type the three supported local commands; unsupported commands must explain the limits without a fabricated AI answer.
3. Close the browser completely and reopen the same browser profile while offline. The app shell, transactions including pending edits, cached goals and preferences should remain available. Initial offline access without a prior local account must not expose another account's data.
4. Restore connectivity. Verify automatic synchronization, then refresh and check the same UUIDs and amounts against the committed database. Test **Sync Now**, including a temporary server failure and a lost response after commit; retries must not duplicate or reapply records.
5. Delete a record on another device, then attempt an offline update from this browser. Verify an explained conflict and preserved payload. For a stale offline deletion, verify that the newer record is not deleted. Review **Resolve pending change**; cancelling keeps the payload, and only explicit acknowledged discard removes the selected operation.
6. Sign out with pending changes. Verify that guest mode and another approved account cannot see or synchronize the original account's financial data. Sign back into the original account to resume. Repeat logout in another tab. Complete account deletion only with intended test data and verify that its local cache is removed.

Automated tests cover native IndexedDB persistence, offline CRUD, account isolation, authorization failures, transaction ordering, durable receipts, lost-response retries, destructive conflicts, local command limits, and a production Chromium restart with the same browser profile while offline. Cloud SQL is executed in a local PostgreSQL fixture; hosted network/provider behavior still needs the manual checks above.


## SPEC 33 - Installable PWA and foreground wake-phrase experiment

FinTrk now has a standalone web manifest, 192px and 512px icons, a dedicated maskable icon, an Apple touch icon, a theme color and a same-origin start URL. In Profile, **Install FinTrk** offers a browser install action when `beforeinstallprompt` is supported, otherwise platform-specific menu instructions. Running in standalone mode is detected without treating a dismissed prompt as a successful installation.

The existing SPEC 32 shell worker remains at `/offline-worker.js` so current installations can upgrade in place. The build hashes shell contents, not just filenames, to version its cache. Only an explicit build-generated list of HTML, JavaScript, CSS, fonts, icons and manifest assets is precached. API and authentication responses, audio uploads/recordings, arbitrary downloads, query-string URLs, blobs and cross-origin requests are excluded. Navigation responses are never written to Cache Storage. Financial records continue using the separate account-scoped IndexedDB implementation. The clear `/offline.html` help screen is precached along with the app shell.

New service workers wait for activation rather than forcing a reload. The app announces a waiting update and asks the user to save/copy unfinished drafts before **Reload and update**. Pending IndexedDB operations survive; unsaved forms and recordings are not persisted automatically. Microphone activity is stopped before the accepted reload. Other tabs are not forcibly reloaded. Profile also offers **Check for app update**; the worker, manifest and offline help use revalidation headers on the existing Express host.

### Foreground experiment results and limits

The experiment begins only after the user selects **Enable foreground listening** and grants microphone permission. It uses the browser's built-in speech recognizer only when both `processLocally` and `available({langs:['en-US'], processLocally:true})` establish that an on-device English speech pack is installed. There is no cloud fallback, continuous audio upload or new production dependency. A missing downloadable English pack offers an explicit **Download English speech pack** action through the browser’s native on-device install API; the browser may download its model, but wake audio stays local. Unsupported browsers explain the limitation and retain the normal microphone button. See [MDN processLocally](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally) and [local pack availability](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static).

In **Profile → Experimental “Hey FinTrack” wake phrase**, say **Hey FinTrack** (also **Hey FinTrk** or **Hey Fin Track**) as a separate final phrase. A match stops the recognizer and opens the existing assistant with recording paused. The user then presses **Start recording** or types a command. Subsequent ordinary command recording uses the existing bounded cloud transcription flow; it is not used for wake detection. Matching is intentionally narrow, and recognition accuracy varies with the browser, installed language pack, accent, microphone and noise. This is an experimental convenience, not a reliable always-on wake word.

Listening has a visible indicator and an immediate **Stop listening** action. It stops when the page loses focus, becomes hidden, receives pagehide, opens the ordinary microphone assistant, accepts an app update, or unmounts. Ordinary end-of-silence events restart recognition only while listening remains enabled and this page is focused and visible; repeated immediate endings stop with an explanation. Manual stop, navigation, hidden/pagehide, focus loss and errors never resume automatically. Permission-dialog focus changes are handled separately before capture starts. A late microphone permission response is stopped and ignored after cancellation. Normal command recording also releases its resources on pagehide/hidden/update cancellation. The app makes no detection claim while closed, suspended, backgrounded or unable to access the microphone.

Automated results establish the opt-in lifecycle, exact transcript matching, local-only configuration, unsupported-browser fallback, denied permissions, stale callbacks and microphone cleanup. Synthetic recognition events do **not** establish acoustic wake accuracy. Desktop installation is tested with actual isolated Chromium, Google Chrome and Microsoft Edge installations and standalone launches, followed by offline reloads. Android Chrome emulation verifies the manifest, responsive controls and offline shell; it does **not** establish Android WebAPK installation or physical-device microphone behavior. No Android device or SDK was available in this workspace at implementation time, so the physical-device checklist remains necessary.

### Manual verification

1. Open the HTTPS deployment in Android Chrome. Visit Profile, install through **Install app** or the Chrome menu, launch from the home-screen icon, and verify the standalone window, app name, icon and colors. Repeat installation in desktop Chrome and Edge using an isolated test profile. Do not equate an ordinary browser shortcut with an installed PWA.
2. While online, visit Transactions, Goals and Profile for a test account. After the offline shell is saved, disable connectivity and relaunch the installed app. Verify the offline indicator, previously cached account data, manual transaction entry and pending operations. Open **Offline help**. Inspect Cache Storage: no API responses, account records, recordings or downloads should be present.
3. Keep a form draft open, deploy an update and use **Check for app update**. Confirm the app does not reload automatically. Select **Review app update**, cancel, and verify the draft remains. Save/copy it, acknowledge the warning and select **Reload and update**. Verify the new shell is active and pending IndexedDB operations remain. Another open tab must not lose its form through an automatic reload.
4. Open Profile and expand the wake experiment. Before enabling, verify the microphone is inactive. Enable it in a supported browser with an installed on-device English pack, grant permission and say **Hey FinTrack** on its own. Verify that listening stops and the assistant opens without recording. Press **Start recording** only when ready to use ordinary cloud transcription. Verify no cloud audio requests occurred merely for wake detection.
5. Repeat **Stop listening**, microphone denial, switching tabs/windows, minimizing, locking/suspending, closing the app and reopening it. Listening must stop and remain off until explicitly enabled again. Recheck microphone indicators and resource release. Test real accents/noise and document failures; use the microphone button when unreliable. On unsupported Android/browser combinations, expect the explicit unsupported message and ordinary microphone fallback.

Deployment uses the existing Docker/Render setup; no new environment variables, backend endpoints, secrets or database migration are required by SPEC 33. A redeploy must use an approved account and be verified against the actual live URL. A successful local build or test is not evidence of a live redeployment.


## UI/UX refinements

See [UI_REFINEMENTS.md](UI_REFINEMENTS.md) for the per-item changes, wake-lifecycle root causes, complete removed-copy inventory, and manual verification. Cloud deployments must apply `backend/migrations/012_preferences_and_recurring_backfill.sql` after migrations 001–011 before deploying these refinements. SQLite adds the appearance column automatically.


## SPEC 34 — Personalization and accessibility

Profile now saves personalization through the existing authorized `/api/profile` service. Existing profiles keep English UI, Automatic voice/response language, System appearance, the current-month dashboard, unspecified payment method, Monday weeks, standard browser-relative text, system motion settings, normal contrast and the full dashboard. All six named voice modes (English, Hindi, Hinglish, Marathi, Gujarati and Bengali) plus Automatic remain available. Explicit voice language is a transcription hint; Automatic and Hinglish preserve mixed-language detection. This does not enable offline hosted transcription or wake detection.

The optional `personalization` object contains `interfaceLanguage` (`en`, `hi`, `mr`), `assistantLanguage` (Automatic or one of the six named languages), `dashboardPeriod` (`today`, `week`, `month`, `year`), `preferredPaymentMethod`, `weekStart` (Sunday=0, Monday=1, Saturday=6), `textSize` (`standard`, `large`, `extra-large`), `reducedMotion` (`system`, `reduce`), `highContrast`, `simplifiedDashboard` and `aliases`. Profile sends the complete personalization object on Save; top-level partial profile edits preserve its existing value. Server defaults supply missing members for older clients. Existing aliases and preferences are included in the account-scoped offline profile cache and isolated on logout/account switches. Account deletion clears that account's cache.

Week-start preferences affect dashboard/Insights weekly reporting, assistant weekly answers and new weekly summary calculations. Saved budget anchors, dates, rollover periods and recurring schedules are never rewritten. Existing notification history remains in the ledger; later evaluations use the selected reporting week. Simplified dashboard hides its charts and enlarges the metrics while keeping reports and transaction history available. Preferred payment is the initial value for new manual transactions and a fallback for unspecified proposals; editing a saved transaction retains its recorded method.

English source strings serve as catalog keys in `frontend/src/i18n.ts`. Hindi and Marathi cover core navigation, Profile settings, transaction controls and common dashboard text, with English fallback for untranslated detailed/technical copy. Additional locales need a catalog plus the validated locale/settings option. User-entered names, descriptions, merchant names, IDs and canonical stored enum values are not translated. Structured assistant financial/planning/correction responses use the preferred response language; hosted clarification generation receives that language as server context. Specific untranslated validation/safety messages retain their English details. No localization dependency or model fine-tuning was needed.

Aliases are explicit expense-description mappings, up to 30 per profile: `phrase`, `description`, optional `merchant`, `category` and `paymentMethod`. Matching uses the whole validated proposal description with shared Unicode, case, spacing and trailing-punctuation normalization. Ambiguous duplicates and punctuation-only phrases are rejected. Example: **Office chai → Tea at office / Office canteen**. Users still state the actual amount. Aliases have no amount setting; explicitly stated/validated amounts and payment methods are retained, and ambiguous payment mentions never trigger a guessed default. These are reviewable proposals, never automatic financial entries. Existing records are not relabeled.

Accessibility changes include translated names for common icon controls, a visible-on-focus keyboard skip link, visible focus rings, 44px action/checkbox/radio targets, stronger light-theme status-text contrast, browser-relative larger text (112.5% and 125%), scalable chart text/tooltips, keyboard-focusable scrolling chart tables, optional high contrast and reduced motion. Device reduced-motion settings always win. Default layout, chart availability, colors and interaction patterns remain recognizable; simplified presentation is opt-in.

### Manual verification

1. On Profile, set name, voice language, response language, appearance, reporting period, default payment, week start, text size, contrast/motion and simplified dashboard. Save, reload, sign out/in and check the same account in a fresh browser. Switch accounts and verify its own preferences load. Check cached preferences offline after an online profile load. A failed save must retain the draft and report the error.
2. Select Hindi, then Marathi UI, saving each choice. Navigate Home, Transactions, Goals, Insights, Reports and Profile. Verify localized common controls, correct `html` language, English fallback for detailed untranslated copy, unchanged stored payment/category values and unchanged user descriptions. Choose English to restore the default interface.
3. Configure **Office chai** with a description/merchant and optional method. Say/type **spent 40 on Office chai** and inspect the unsaved proposal. Repeat **spent 70 on Office chai via Cash**: amount 70 and Cash must take priority. Test an unmatched description, duplicate alias, punctuation-only alias and missing amount. No transaction should be saved until explicit confirmation.
4. Choose Sunday weeks and compare the weekly dashboard, Insights and assistant range. Verify an existing budget's saved dates, rollover and existing transaction totals have not changed. Toggle simplified dashboard off and verify the normal charts return.
5. At 360px, 768px and desktop widths, choose Extra large text and test light/dark/system appearance, high contrast, custom and device reduced motion. Use only the keyboard: Tab to the skip link, Enter to main content, open/close dialogs, cycle focus, expand chart data and scroll its focused table. Hover chart tooltips and inspect the accessible data values. Check no horizontal page overflow and no controls hidden beneath the bottom navigation.

### Migration and validation

Apply `backend/migrations/013_personalization.sql` once after migrations 001–012 before deploying SPEC 34 to Supabase. SQLite adds its nullable profile JSON column automatically. The cloud migration extends the existing profile RPC and preserves the existing service-only atomic guest transfer; new settings transfer only when the destination has no saved profile. It does not rewrite transactions, budgets or appearance choices. No live migration or deployment is performed by this specification.

Run `npm run test --prefix frontend -- --maxWorkers=2`, `npm run test --prefix backend -- --maxWorkers=2`, `npm run build` and `npx playwright test`. Tests cover owner-scoped persistence, restart/partial-update behavior, explicit guest transfer, localization fallback and canonical values, alias matching/precedence, every named voice hint, reporting week boundaries, theme and text scaling, reduced motion, contrast, keyboard focus, enlarged charts and the existing financial/PWA/offline flows. Browser tests use synthetic media/provider fixtures; actual speech recognition accuracy still needs physical-device verification.

SPEC 34 verification completed: **355 frontend tests, 451 backend tests and 174 full-suite browser checks passed**, with six intentional desktop-install skips on mobile/tablet projects. The final personalization browser recheck passed all 15 cases, including dark high-contrast chart visibility. Production builds and Git whitespace checks passed. No deployment was performed.
# SPEC 35 — AI accuracy and usage optimization

Speech recognition and language inference now use configurable provider interfaces with Groq retained. Exact supported logging, queries and corrections route through validated local parsers; ambiguous commands retain language-model interpretation and every financial mutation still requires explicit confirmation. Prompts use filtered short-lived context, a smaller query-specific schema, and no financial history. Two attempts maximum, 12-second attempt timeouts, reviewed compatible fallback and quota-aware failure handling preserve manual entry and analytics when remote inference is unavailable.

Apply backend migration **014 after 013** before cloud AI. The existing service credential is required for the service-only quota ledger. SQLite accounting persists in the same configured database. Usage reservations and provider quota observations survive restarts and coordinate workers; adaptive per-user shares and global Free-plan ceilings also cover fallback models. Unknown failed usage retains conservative reservations. Six voice modes remain supported. Recordings must have readable server-validated duration and be at most two minutes; the existing recorder stops at 30 seconds.

The [actual comparison report](backend/evaluation/SPEC35_REPORT.md) separates transaction extraction, money, category, clarification and latency. It includes the unchanged 80-case baseline comparison and 18 additional synthetic multilingual/noise recordings with 36 actual speech requests. Synthetic voice variants do not establish human accent reliability. See the report for remaining Gujarati/Bengali limitations and the legacy received-refund gold mismatch.

Run `npm run evaluate:logging -- <label> --pace-ms=6500` and `npm run evaluate:audio -- <label>` from backend **only with the approved Free project**; these make actual provider requests on synthetic fixtures. Keep real keys in backend `.env`. `npm run evaluate:report` regenerates the comparison from saved measurements without calling a provider. Evaluation audio generation is an optional development-only script; its Python tools are not runtime dependencies. Manual verification steps are in the report. No deployment is included in SPEC 35.


## SPEC 36 — security and privacy hardening

The [security audit](SECURITY_AUDIT_SPEC36.md) documents actual findings, preserved protections, fixes, verification and unresolved limits. This release adds an explicit browser security policy, consistent same-origin API checks, OTP/AI ingress throttles, disabled SDK request logging, bounded authenticated ciphertext, complete deletion/privacy disclosures, local cache locks and an automatic credential-leak regression test. It preserves existing owner-authorized repositories, confirmation/idempotency flows and application design.

Apply backend migration **015 after 014** before deployment. `npm run audit:credentials --prefix backend` scans source, available builds and reachable Git text history without printing secrets. `npm audit --prefix backend`, `npm audit --prefix frontend`, root `npm audit`, and `npm audit --prefix shared` check all lockfiles. No new dependency was required. Provider policies and deployment-specific settings are different verification surfaces; no zero-retention or universal remote-erasure promise is made. Manual staging checks are listed in the audit.

## SPEC 37 — final validation and release gate

### Clarification capacity repair

The generic free-capacity error reported after answering a clarification was traced to LLM admission, with live speech transcription succeeding. The limiter incorrectly charged the serialized structured-output schema as prompt text. It now reserves conservatively for message text, framing and the complete requested output, then reconciles actual provider usage. Clarification routing inspects the original command rather than the question/wrapper, and ordinary clarification replies use a bounded 1,536-token output allowance. Existing per-user/global free limits, durable reservations, model choices and confirmation requirements remain in force; no quota ledger is reset and no paid service is enabled.

Quota failures now identify **Speech transcription** or **Command interpretation**, the limiting window and a retry delay. A malformed provider response is no longer disguised as a capacity failure when its retry cannot be admitted. The Hindi STT currency spelling **रुपे** is validated as rupees without changing explicit amounts. A real-provider check of the reported two-purchase clarification returned ₹250 and ₹20 proposals, with zero records saved; malformed/extra-clarification responses encountered during debugging are not counted as successful checks. This spot check is not an accuracy benchmark.

To verify manually, start a new conversation, repeat the reported Hindi command, answer its date clarification, and check both amounts/dates before confirming. Cancel once and verify no records were saved. If a genuine quota is reached, check that the message names transcription or interpretation and gives the retry time; manual entry remains available. Automated fixtures cover wrapper routing, exact rupee amounts, token admission/retry timing, failure attribution and stopped audio resources.

See [REGRESSION_REPORT.md](REGRESSION_REPORT.md) for the measured results and the checks still requiring physical hardware or hosted-provider access. No new product feature or visual redesign is included. Insights groups dense histories without repeatedly copying arrays or recalculating weekdays, and the initial verified session is reused while focus still revalidates authorization. No financial confirmation, owner isolation or offline conflict check was removed.

Reproduce from the repository root after installing dependencies:

```sh
npm test --prefix backend -- --maxWorkers=2
npm test --prefix frontend -- --maxWorkers=2
npm run test:coverage --prefix frontend -- src/financialCalculations.test.ts --pool=threads
npm run build
npx playwright test
node --experimental-transform-types scripts/measure-release.mjs
npm run audit:credentials --prefix backend
```

Financial coverage measures the real shared calculation module and enforces 90% statements, branches, functions and lines. The full frontend suite runs separately: full-suite V8 coverage stalled on this Windows/Node environment, while the isolated financial coverage check completed. Backend tests include SQLite and actual PGlite execution of all PostgreSQL migrations and RLS; no real OTP messages or hosted-user deletion occur. Browser recording/provider fixtures are synthetic or mocked. Desktop PWA installation uses isolated Chromium/Chrome/Edge profiles; Android emulation does not establish installation on a physical phone.

The performance script uses 100, 1,000 and 10,000 synthetic records in a temporary SQLite database, a credential-free production server and a fresh mobile-sized browser. It writes numeric measurements to ignored `output/spec37-performance.json`; it does not call Groq, confirm transactions, or benchmark the production Supabase database. Browser measurements block the service worker to separate rendering from precaching. Run on an otherwise idle machine for comparisons; timings are observations, not release guarantees.

### Runtime environment reference

Root `.env` configures Compose; `backend/.env` configures local `npm run dev`/`npm start`. Render uses its own runtime environment. Examples contain no credentials. Do not copy privileged keys into `VITE_` variables or build arguments.

| Variables | Purpose and defaults |
| --- | --- |
| `PORT`, `HOST`, `DATABASE_PATH` | Standalone defaults: 3001, 127.0.0.1, fintrk.sqlite; Docker: 3000, 0.0.0.0, /app/data/fintrk.sqlite. Render supplies PORT. |
| `TRUST_PROXY` | 0 for direct local HTTP; 1 only behind the reviewed Render HTTPS proxy. |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET` | All absent for SQLite, or all configured for cloud. Apply migrations 001–015 in order for this version. |
| `SUPABASE_SERVICE_ROLE_KEY` | Backend account administration and service-only quota ledger; never a frontend key. |
| `GROQ_API_KEY`, `GROQ_INTERPRETATION_MODEL`, `GROQ_TRANSCRIPTION_MODEL` | Optional hosted AI; model defaults are in both environment examples. Manual entry works without them. |
| `GROQ_INTERPRETATION_FALLBACK_MODEL`, `GROQ_TRANSCRIPTION_FALLBACK_MODEL` | Reviewed compatible fallbacks; `none` disables fallback. Reverify availability and the approved Free project before live evaluation. |
| `AI_REQUESTS_PER_DAY`, `AI_TOKENS_PER_MINUTE`, `AI_TOKENS_PER_DAY` | Application ceilings: 100, 8000, 200000. Lower values are supported; higher values fail validation. |
| `AI_USER_REQUESTS_PER_DAY`, `AI_EXPECTED_ACTIVE_USERS` | Adaptive sharing inputs: 20 and 5. These do not grant extra provider quota. |
| `ASSISTANT_CONTEXT_TTL_SECONDS` | 300 by default; permitted range 30–1800. Process-local context, never persistent transcripts. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_TOKEN_ENCRYPTION_KEY`, `GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS` | Optional backend Sheets integration; see [SHEETS.md](backend/SHEETS.md). Absent Google configuration disables only Sheets. |

Compose now forwards the documented AI limits/fallbacks and context lifetime; previously those root `.env` overrides were ignored. Its credential-free defaults remain unchanged.

### Outstanding manual acceptance

1. On a physical Android Chrome device, install the PWA, launch standalone, record and play back a real command, and test an offline restart after an online account load. Browser tests cannot substitute for this hardware check.
2. With an approved test account and real microphone, review English, Hindi/Hinglish, Marathi, Gujarati and Bengali commands, multi-entry logging, queries, corrections and follow-ups. Cancel first; confirm only disposable records. Record actual failures. Historical synthetic Groq results are not a new human-speech validation.
3. In a disposable approved Supabase account, verify OTP delivery, a second-device preference reload, isolation, offline retry and complete account deletion. Never delete the owner's real account for validation. User-owned downloads and spreadsheets remain outside FinTrk.
4. Configure and test Google consent and an explicitly confirmed export with synthetic records. No Google keys were configured on the inspected Render service, so live Sheets delivery remains blocked.
5. Review [the regression report](REGRESSION_REPORT.md) and give explicit manual release approval. SPEC 37 does not commit, push or deploy automatically.
