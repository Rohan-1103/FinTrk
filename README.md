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
npm run test:coverage --prefix frontend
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

The suite builds both projects and launches the real production server on port 4173 with a temporary SQLite database and all provider credentials explicitly cleared. Do not run against a real financial database. Tests cover 360px, 768px and 1440px Chromium viewports, actual API persistence and guest isolation. Voice tests use a synthetic browser microphone and mocked transcription/interpretation HTTP responses; they do not contact Groq or validate real recognition quality. Accessibility checks use axe and keyboard interactions; screenshots and the HTML report are generated locally in ignored test-output directories. No automatic retries hide failures.

See [REGRESSION_REPORT.md](REGRESSION_REPORT.md) for the actual SPEC 19 results, fixes, verification scope and remaining limitations.

## Render deployment preparation

This repository is prepared for a **Docker Web Service**, serving React and `/api` from one HTTPS origin. These instructions do not claim an actual Render deployment has been performed.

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
- SQLite guest ownership depends on a browser cookie. Clearing it loses access to that guest's records. Browser appearance preferences remain local; Supabase accounts are optional.
- This is a hackathon prototype with no bank integration or financial advice. Back up persistent storage before operational use. Cloud provider quotas, SMTP delivery and model availability depend on your provider configuration.
