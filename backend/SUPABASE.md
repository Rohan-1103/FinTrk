# SPEC 16: local SQLite and Supabase storage

For optional email authentication and account management introduced in SPEC 17, apply `002_auth.sql` after `001_supabase.sql` and follow [AUTH.md](AUTH.md). Guest-only mode remains available without account configuration.

All storage stays behind the existing Express REST API. No Supabase package, project key, signing secret or guest JWT is sent to the frontend. The existing random HttpOnly guest cookie is hashed on the server. Guest cloud requests use 60-second, `authenticated` JWTs carrying that hash as the signed `fintrk_guest` claim. PostgreSQL obtains ownership from that claim, never a supplied guest ID. The storage RPC uses `SECURITY INVOKER`; RLS remains active for every operation. Guest-only storage creates no Supabase Auth accounts.

## Select a mode

In `backend/.env`, leave **all three** `SUPABASE_*` variables blank or absent for SQLite. `DATABASE_PATH` then selects the SQLite file, defaulting to `fintrk.sqlite` relative to the backend working directory.

Supply all three for Supabase. Partial configuration, an invalid project URL, a privileged API key or a short signing secret prevents startup. In cloud mode the server verifies the migration and signed access before listening. Timeouts, invalid credentials, missing migrations and outages fail explicitly; they never open or fall back to SQLite.

These are separate stores. Changing mode does not copy SQLite records into PostgreSQL. Mode-specific cookies (`fintrk_guest` and `fintrk_guest_cloud`) retain both guest identities when switching modes in the same browser. Returning to a mode restores access to that mode's records while its cookie remains. Guest reset affects the active store and the current browser's FinTrk local data, not the inactive store or other guests. Earlier browser-local transactions and goals still have their explicit import/transfer controls.

## Apply the PostgreSQL migration

1. Select a Supabase project you control. Use a separate disposable project for the real verification below.
2. Open its **SQL Editor**, create a new query, paste the entire `backend/migrations/001_supabase.sql` file and run it as the database owner. Run this migration **once**, before enabling cloud mode. It is wrapped in a transaction; a failure rolls back the migration. It creates the `fintrk` schema and tables, constraints, indexes, RLS policies and `public.fintrk_execute` RPC. It does not touch `auth.users` or other application schemas.
3. Keep `public` in the project's Data API exposed schemas (the default). The private `fintrk` schema does **not** need to be exposed. The API accesses it through the invoker RPC.
4. Confirm installation in the SQL Editor:

   ```sql
   select tablename, rowsecurity
   from pg_tables where schemaname = 'fintrk' order by tablename;
   select tablename, policyname, roles, qual, with_check
   from pg_policies where schemaname = 'fintrk' order by tablename;
   select p.proname, p.prosecdef
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'fintrk_execute';
   ```

   Expect six tables with `rowsecurity = true`, six ownership policies, and `prosecdef = false`. The guest lock inside each RPC serializes per-guest mutations, including contribution totals and reset. A complete transaction batch and its retry ledger commit or roll back together.

Alternatively, with PostgreSQL's `psql` already installed, use the project's direct or session-pooler connection details from **Connect**. From `D:\FinTrk\backend`:

```powershell
$env:PGSSLMODE = 'require'
psql --host=<database-host> --port=<database-port> --username=<database-user> --dbname=postgres --password --set=ON_ERROR_STOP=1 --file=migrations/001_supabase.sql
```

Replace the angle-bracket connection placeholders with your project's values and enter the database password at the prompt. Require a zero exit code before starting cloud mode.

## Configure backend credentials

This integration deliberately uses the project's **legacy HS256 JWT signing secret**, which must still be accepted by that project. It does not use a service-role key or Supabase anonymous sign-in. An API key alone cannot mint the guest-scoped tokens required by these policies. Projects that have revoked their legacy secret need a different signing-key integration before they can use this implementation.

1. In the Supabase project settings, copy the **Project URL** and a **publishable key** (`sb_publishable_...`) from the API Keys settings. A legacy `anon` key also works; a secret or `service_role` key is rejected.
2. From the project's JWT settings / **JWT Signing Keys → Legacy JWT Secret**, copy the existing accepted HS256 signing secret. Use the project's secret, not an invented application password. Do not change the project's signing-key state as part of these instructions.
3. Create `backend/.env` from `.env.example` if needed, or edit the existing file without replacing other settings. Set:

   ```dotenv
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_ANON_KEY=<project-publishable-key-or-legacy-anon-key>
   SUPABASE_JWT_SECRET=<accepted-project-legacy-HS256-signing-secret>
   ```

   All values are backend-only. No `VITE_SUPABASE_*` variables are used. The real `.env` is excluded by the root `.gitignore`.
4. Restart the backend from `D:\FinTrk\backend` with `npm run dev`. Expect `FinTrk API (supabase) listening ...`. A failed startup verification requires fixing the cloud setup; removing all three values is the explicit way to select local mode.
5. Start the frontend from `D:\FinTrk\frontend` with `npm run dev`. Its `/api` proxy and all REST request/response bodies remain unchanged.

Supabase references: [custom JWTs and the SDK accessToken option](https://supabase.com/docs/guides/auth/jwts), [accepted legacy JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys), [invoker database functions](https://supabase.com/docs/guides/database/functions).

## Automated local verification

From the repository root:

```powershell
npm --prefix backend test
npm --prefix backend run typecheck
npm --prefix backend run build
npm --prefix frontend test
npm --prefix frontend run typecheck
npm --prefix frontend run build
```

Cloud tests use the actual Supabase SDK with a controlled transport and PGlite's PostgreSQL engine. They execute the SQL migration, authenticated/anonymous database roles, RLS, the RPC, batch rollback and the Express routes. No cloud credentials or network access to a real project are required. These checks do not prove a hosted project's gateway accepts its configured signing key.

## Separate real Supabase integration verification

Use a **disposable Supabase project**, apply the migration and point `backend/.env` at it. This opt-in script creates labelled verification fixtures under two fresh random guest identities, then resets their application data. It does not access existing guests. Empty guest identity rows remain, matching normal guest reset behaviour.

From `D:\FinTrk\backend`:

```powershell
$env:FINTRK_VERIFY_SUPABASE = '1'
node --env-file-if-exists=.env scripts/verify-supabase.ts
Remove-Item Env:FINTRK_VERIFY_SUPABASE
```

Require a successful exit and the `Real Supabase integration checks passed` message. This exercises hosted JWT acceptance, persisted CRUD, atomic conflict rollback, retry protection after edits/deletion, contributions, profile updates, denial of unscoped access and signed-guest ownership. On failure, the script reports a safe error and attempts fixture cleanup; it never changes to SQLite.

Then manually verify the unchanged UI against that disposable project:

1. In browser profile A, add a manual transaction, confirm a voice proposal, create/edit a goal, add a savings contribution and save a display name/language. Reload and restart Express: all saved records must remain, with no duplicated voice confirmation. Check dashboard and goal analytics.
2. In a separate browser profile B, verify A's transaction history, goals and profile are absent. Requests to A's goal or transaction UUID from B must return 404. Confirming reset in B must leave A's data intact.
3. In A, open **Reset Guest Data** and cancel first. After deliberately confirming in this disposable test guest, transactions, goals, contributions and profile should clear together. Appearance resets only in A's browser; other guests are untouched.
4. Test outage behaviour in a separate backend process with the same complete configuration but an unreachable HTTPS project URL. Startup must fail, without creating a SQLite file. For an outage during a running session, block the project's hostname locally using your test environment's network controls, retry a read/save, and verify an error with the draft retained rather than an empty/local success. Restore connectivity and retry the same proposal IDs.
5. In browser developer tools, inspect `/api` requests and the built frontend: no Supabase signing secret, project API key or guest JWT should appear. Only Express guest cookies identify the browser. Avoid recording actual credentials in screenshots or reports.

Finally, restore the intended backend environment explicitly. To return to SQLite, clear all three Supabase values and restart Express. The existing SQLite guest cookie and database are retained.


## SPEC 21: transaction confirmation migration

After migrations 001 and 002, apply the entire `migrations/003_transaction_corrections.sql` once in the SQL Editor as the database owner. It adds `public.fintrk_confirm_mutation`, an invoker function protected by the existing RLS and guest/account identity. Under the existing owner lock it checks the reviewed transaction snapshot, calls the existing update/remove operation and saves a retry receipt in the same transaction. Existing financial records are retained. Without this migration cloud correction confirmations fail safely; they never fall back to SQLite. No hosted migration is applied automatically by Codex.


## SPEC 23: time-precision migration

Apply the entire `migrations/004_transaction_time_precision.sql` once after 001–003. It adds the nullable `timePrecision` field and updates the existing transaction listing, mutation and guest-transfer functions to retain it. Existing exact timestamps remain unchanged. Ordinary records omit null precision in API responses; explicit null in an update clears prior uncertainty. The migration preserves existing function permissions and ownership/RLS behavior. SQLite applies its compatible column addition automatically on opening a database. Hosted migration execution remains a manual deployment step.

## SPEC 24: transaction-management migration

Apply `migrations/005_transaction_management.sql` once after 001–004. The additive `management` JSONB column contains optional merchant, notes, tags, refund links, split group IDs and deletion timestamps. The API flattens these fields; old records retain their original shape and IDs. Active listing excludes deleted records; `listDeleted` and `restore` enforce the 30-day recovery window using the database clock. Existing mutation receipts and expected-record comparisons remain in place.

Updated invoker functions retain metadata during CRUD and guest-to-account transfer. An owner lock and database trigger validate active refund relationships, category/date/type consistency and cumulative caps, including updates and restoration. Removing a linked original requires explicit `resolveRefunds: true` or prior resolution of its refunds. Related deletion is atomic. Direct table deletion that would orphan active refunds is rejected. No hosted migration is automatically applied; local PostgreSQL tests exercise the complete ordered migrations and existing-record compatibility.

## SPEC 25: advanced budget migration

Apply the entire `migrations/006_budget_management.sql` once after 001–005, using an approved deployment account. It adds goal `management` JSONB, allows Monday-based weekly spending goals, and flattens optional budget configuration/period snapshots in existing goal responses. Old rows retain their IDs and response shape. Guest-to-account migration now copies this additive metadata too.

The new invoker `fintrk_budget` RPC uses the existing current-owner RLS and owner lock. The backend's shared TypeScript engine creates period snapshots; expected snapshots protect atomic synchronization and edits. Renewal receipts live in the existing owner-scoped retry table. Managed budgets are archived rather than deleted. No financial balances are stored or calculated by SQL; refunds, transaction corrections and rollover use current eligible records. No hosted migration has been applied automatically.

## SPEC 26: voice-planning migration

Apply the entire `migrations/007_voice_planning.sql` once after 001–006, using an approved deployment account. It adds nullable `direction: withdrawal` on the existing positive-amount contribution records; old additions retain their shape and IDs. Savings archive dates use existing goal metadata, without another goal/budget system.

`fintrk_plan` uses the existing owner identity, RLS, owner lock and retry table. Confirmation compares both the reviewed goal and allocation snapshots, applies the goal change or allocation atomically, and records the reviewed request for safe retries. The allocation trigger rejects a negative or unsafe cumulative theoretical balance. The RPC rejects allocations to archived/non-savings goals and dates outside the goal. Ordinary goal contribution forms reuse the same storage route. Guest transfer retains contribution direction and archived goals. Progress and the linear trajectory remain shared TypeScript calculations; these records never cause transfers or expense entries.

Local tests execute all migrations in PostgreSQL fixtures and test confirmations, withdrawals, isolation, stale snapshots, retries and guest-to-account transfer. No hosted migration has been executed automatically.

## SPEC 28: recurring-transaction migration

Apply the entire `migrations/008_recurring_transactions.sql` once after 001–007, using an approved account. It creates `recurring_rules` and `recurring_occurrences` without rewriting existing transactions. Occurrences have a composite unique key `(guest_id, rule_id, due_date)` and retain pending, confirmed, skipped and cancelled history. Rule JSON contains only confirmed scheduling settings; pending snapshots live separately from actual transaction rows.

`fintrk_recurring` is an invoker RPC under the existing current-owner RLS and owner lock. Shared TypeScript code calculates anchored schedules, month-end clamps and bounded missed-date batches; expected rule snapshots protect synchronization. Completion checks the reviewed occurrence, uses existing `fintrk_execute` transaction insertion and resolves the occurrence in the same transaction. Confirmation receipts reuse the owner-scoped request table. Repeated sync/confirmation cannot recreate a resolved due date, including after the actual transaction is later deleted.

Guest reset now erases recurring data atomically with existing guest data. Guest-to-account transfer retains rules, pending drafts, due-date identity, completed transaction links and retry receipts. Account deletion uses owner-session foreign-key cascades. Local PostgreSQL tests exercise the complete migration sequence, synchronization races, ownership and transfer. No hosted migration has been applied automatically.


## SPEC 29: notification migration

Apply the entire `migrations/009_notifications.sql` once after 001–008, using an approved deployment account. It adds owner-scoped `notification_preferences` and `notifications` tables with RLS and cascading foreign keys. It does not alter existing transaction, budget, contribution or recurring records/IDs. The invoker `fintrk_notifications` RPC locks the current owner, reads a consistent financial snapshot, and saves backend TypeScript calculations only if all source records and ledger entries still match. Conflicts retry against fresh records. Read/dismiss state and browser claims persist separately from changing financial conditions.

The replacement guest-migration function also copies preferences and notification history, retaining destination preferences/history on key conflicts. Guest reset removes notification data before the existing recurring/core reset. Account deletion cascades through owner foreign keys. The backend never uses a service-role key for ordinary notification reads/writes.

After migration, restart/redeploy the backend, read `/api/notifications`, then POST `{}` to `/api/notifications/evaluate` from the same FinTrk session. Verify Profile saves preferences, the bell reflects actual saved records, and two owner sessions cannot access each other's notifications. Local PGlite tests execute this actual migration and RPC under authenticated signed claims; hosted gateway acceptance and real OS notification delivery are separate deployment/manual checks. No hosted migration or background push service has been installed by this specification.


## SPEC 31: encrypted Google Sheets connection

Apply `migrations/010_google_sheets.sql` once after 001–009. It adds an encrypted account-only connector row with RLS, cascading owner deletion and a lease used to serialize Google operations across backend replicas. It does not copy authorizations from guests, change existing financial data or require a new financial repository. Configure backend-only Google credentials and an independent encryption key only after reading [SHEETS.md](SHEETS.md). No hosted migration or real Google authorization was performed automatically. The application remains operational when the optional Google variables are absent.


## SPEC 32: offline synchronization migration

Apply `migrations/011_offline_sync.sql` after 001-010 using an approved account. It adds `fintrk_offline` without rewriting financial records. The invoker RPC requires an active verified account and reuses the existing RLS identity, owner row lock and transaction-request receipt table. A receipt and mutation commit atomically; retries return current committed rows without reapplying the mutation. Ordinary updates follow server commit order. Deletes compare the reviewed snapshot under the same lock; missing/deleted records reject updates and deletions. The backend sync route additionally requires the expected account UUID, so pending data cannot fall back into guest storage or another account. No service-role bypass is used for transaction synchronization.

No hosted migration was executed automatically. Run the local cloudDatabase integration tests before deployment and follow the SPEC 32 manual checklist in the project README after applying the migration.

## Appearance and recurring-history refinement

After migrations 001–011, apply `migrations/012_preferences_and_recurring_backfill.sql` once before deploying the corresponding backend. It adds nullable profile appearance (preserving existing profile fields) and authorized, atomic recurring backfill/profile RPCs. These use the existing owner lock, RLS, confirmation receipts and transaction service; no credentials or environment variables change. A failed backfill rolls back the rule, receipt, historical transactions and occurrence ledger together.


## SPEC 34 profile personalization

Apply `migrations/013_personalization.sql` once after 001–012 before deploying SPEC 34. It adds nullable profile JSON preferences, retains the authorized profile RPC and wraps the previous service-only atomic guest migration so additional profile fields transfer into an empty account profile. An existing account profile wins. Defaults are applied by the validated shared schema; older rows remain valid. Profile/account caches retain their existing owner isolation. No new credentials, environment variables or financial-table migrations are required. Run the cloudDatabase integration suite before publishing.
# SPEC 35 usage accounting

Apply [014_ai_usage.sql](migrations/014_ai_usage.sql) after migration 013 before enabling cloud AI. The existing backend-only `SUPABASE_SERVICE_ROLE_KEY` accesses a service-only quota RPC; financial reads/writes continue through the existing owner-authorized repositories. Neither authenticated browser clients nor guests can inspect or rewrite the usage ledger. PostgreSQL compare-and-swap reservations coordinate multiple instances and survive restarts. There is no SQLite fallback when cloud accounting fails; manual management, analytics and supported deterministic commands remain available.

Accounting updates prune metadata older than seven days; older entries can remain until the next update. The ledger contains numeric usage, owner hashes, request/model IDs, latency, outcomes and quota observations. It never contains audio, commands, transaction descriptions or financial history. After migration 015, deleting an account removes owner/request linkage from quota entries atomically; unlinked numeric metadata preserves the global budget without retaining account-linked usage. Signing out preserves the account’s pending offline operations behind a local cache lock. `/api/assistant/usage` returns the verified caller's totals and global aggregates only. Keep the Groq project on its confirmed Free plan; recheck model permissions and free eligibility before changing configuration. No billing upgrade or paid inference tier is selected by the application.


## SPEC 36 security migration

Apply [015_security_privacy.sql](migrations/015_security_privacy.sql) once after 001–014 before deploying SPEC 36. It forces RLS on recurring, notification and Google authorization tables, removes account/request linkage from usage metadata during the account-owner cascade, and sanitizes quota CAS writes racing a deleted owner. Financial repositories still use the authenticated user JWT and invoker RPCs; the service key is limited to existing privileged account/usage operations. No hosted migration or deployment was performed during this specification.

See [the security audit](../SECURITY_AUDIT_SPEC36.md) for actual test/credential/dependency findings, provider-policy checks, retention exceptions and remaining platform limits.
