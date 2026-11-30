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
