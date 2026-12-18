# SPEC 17: optional email accounts

FinTrk opens in guest mode, with no registration wall. SQLite guest mode needs no Supabase configuration. Existing Supabase cloud guest mode also remains available with only the three SPEC 16 variables. Account management is enabled when `SUPABASE_SERVICE_ROLE_KEY` is added to a complete cloud configuration.

## Configuration

1. Use the Supabase project configured in [SUPABASE.md](SUPABASE.md). Apply `migrations/001_supabase.sql` once if not already installed, then apply the **entire** `migrations/002_auth.sql` once in that project's SQL Editor as the database owner. Existing guest records are retained. Do not rerun 001 over an existing installation.
2. In Authentication → Sign In / Providers, enable the **Email** provider and allow new email sign-ups. Configure SMTP for delivery to your evaluators' addresses; Supabase's default email service has recipient and rate restrictions.
3. In Authentication → Email Templates, make both the **Magic Link** and **Confirm signup** messages show the code using `{{ .Token }}`, for example:

   ```html
   <p>Your FinTrk verification code is <strong>{{ .Token }}</strong>.</p>
   ```

   This app uses typed email codes, not a redirect callback. The same email OTP mechanism supplies a fresh code for account deletion. Keep email confirmation enabled. Six to ten numeric code characters are supported.
4. In backend `.env` retain `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_JWT_SECRET`. Add:

   ```dotenv
   SUPABASE_SERVICE_ROLE_KEY=<project-secret-key-or-legacy-service-role-key>
   ```

   Obtain this from the project's API Keys settings. This privileged key is backend-only. It is used for Supabase Auth administration and the restricted migration RPC, never for ordinary financial reads/writes. No frontend environment variable or SDK installation is needed.
5. Restart Express with `npm run dev` from `D:\FinTrk\backend`, and Vite with `npm run dev` from `D:\FinTrk\frontend`. Profile now offers email sign-in while every other page remains accessible to guests. Removing the service key disables account actions but keeps cloud guest mode; clearing all Supabase variables selects local SQLite guest mode. Keep the JWT signing secret stable: it also derives the encryption key for account cookies, so rotating it requires users to sign in again.

## Ownership and session checks

Supabase access and refresh tokens are stored in an authenticated-encryption (AES-GCM) HttpOnly, SameSite=Strict cookie. Only account ID/email and action status are returned to the frontend. Every authenticated backend request calls Supabase `getUser`, checks verified email, and checks the corresponding `auth.sessions` row and its `not_after` limit. Expired access tokens refresh on the server; revoked sessions are rejected even while their old JWT has not expired. Provider failures return errors and never select guest storage implicitly.

Cloud financial operations forward the real user's Supabase access token. RLS computes the account owner from the verified `sub`; the backend cannot select another user through a request field. Account owner rows link to `auth.users` with cascading foreign keys. Guest identities and account identities remain separate. Signing out revokes the current Supabase session, clears encrypted authentication/OAuth-flow cookies and financial memory snapshots, and locks account-scoped IndexedDB copies while preserving pending changes until online sign-in, then restores the browser's guest access. If provider revocation cannot be confirmed, the browser is still signed out and the UI reports that fact.

## Explicit guest migration

After signing in, select **Migrate guest data**, read the scope, check confirmation and confirm. Only this browser's cloud guest cookie and the currently validated account determine the source and destination; request bodies cannot choose user IDs. Local SQLite data is not silently uploaded. Earlier browser-local records still have their existing explicit transfer controls.

Migration copies transactions, goals, contributions, retry records and a profile into the account in one PostgreSQL transaction, then removes the source guest data. Matching UUIDs are skipped, conflicting records abort the whole operation, retries do not duplicate records, and original insertion order is preserved. An existing account profile is retained. The migration RPC is executable only by the server's privileged role after session and guest-cookie verification; authenticated clients cannot invoke it directly. The source guest cookie is cleared after success so signing out starts a separate empty guest session.

## Account deletion

Profile → **Delete Account** requires a confirmation checkbox and a new email code. **Send deletion code** sends only to the signed-in user's verified email. A five-minute encrypted challenge binds that request to the same user and Supabase session. The backend verifies the fresh OTP, revalidates that it belongs to that same account, and only then calls Supabase's hard `deleteUser` operation. PostgreSQL cascades delete associated transactions, goals, contributions, recurring rules/occurrences, notifications/preferences, retry records, migration associations, stored Google authorization and profile with the Auth account. Migration 015 removes owner/request linkage from retained numeric AI quota metadata in that same transaction. No separate application-data deletion happens before the Auth deletion call; a provider failure does not partially erase financial data. Other users and unmigrated guest data are unaffected. Account-specific appearance and the current browser’s account cache are removed on successful deletion; a nonfinancial local tombstone blocks delayed financial writes. A global device theme can remain.

Account deletion clears account/OAuth-flow cookies and current-browser financial caches. Failed local cleanup is disclosed instead of reporting that server deletion failed. Other offline devices cannot be remotely erased; they must reconnect for revocation and may require clearing site data. Google grant revocation is attempted after successful deletion without deleting user-owned workbooks. Exported spreadsheets, downloaded files and printed reports remain outside FinTrk. Old tokens cannot access records after deletion because session/user membership is checked in both the backend and RLS. Guest reset remains a distinct action restricted to guest mode.

## Verification

Run `npm test`, `npm run typecheck`, and `npm run build` in both `backend` and `frontend`. Tests use mocked email/Auth provider responses and execute the actual PostgreSQL migrations and RLS in PGlite. They do not send real emails or delete hosted accounts.

For a **dedicated disposable Supabase project**, apply migrations 001–015 in order and configure the email provider and backend variables above:

1. Open Home in two separate browser profiles without signing in. Add records to each guest and verify isolation. In Profile confirm that guest reset is still available.
2. In profile A, enter an email address you control, request its real code and verify it. Confirm the account email is shown, guest records are not automatically copied, and authenticated records survive reload, backend restart and sign-in to the same account in another browser.
3. Add an account transaction, goal, contribution and profile preference. Sign in to another account in profile B: it must not see or change A's UUIDs. A's financial endpoints reject B's requests with 404. Anonymous access remains guest access.
4. Cancel migration first. Then confirm migration of A's guest records. Verify amounts, contributions and dashboard totals, including same-minute ordering. Retrying a lost migration response must not duplicate records. To verify conflicts, create a conflicting UUID in the disposable project before migration: the entire migration must fail with guest data retained.
5. Sign out. Verify account records disappear immediately and guest access resumes. Replay an old account cookie only in this controlled test: it must receive 401, not account data or a silent guest success. Revoke a session through the Supabase dashboard and verify the same rejection. A Supabase outage must show a session error without changing identity or accepting financial writes as a guest.
6. For deletion, use only a disposable test account. Open Delete Account and cancel. Reopen it: confirmation without a fresh code must be blocked. Request the code, try an incorrect code, and verify nothing is deleted. Request a fresh code and deliberately confirm deletion. Check `auth.users`, `fintrk.guest_sessions`, transactions, goals, contributions and profiles in the SQL Editor: that account's data must be gone, while B and unrelated guest records remain. Verify a reused cookie no longer grants access.
7. Inspect network responses: no access token, refresh token, service key or signing secret is returned in JSON or frontend storage. Cookies contain encrypted opaque values. Do not include real credentials in screenshots or logs.
8. Finally, clear Supabase variables in a separate backend environment and verify the local SQLite guest application still works without any sign-in requirement.

Relevant Supabase documentation: [email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless), [server user validation](https://supabase.com/docs/reference/javascript/auth-getuser), [session revocation](https://supabase.com/docs/guides/auth/sessions), [admin deletion](https://supabase.com/docs/reference/javascript/auth-admin-deleteuser).


SPEC 36 adds bounded per-process OTP/IP throttles without throttling harmless session reads. Invalid ciphertext is rejected before AES-GCM decryption with a fixed 128-bit tag. Short-lived assistant state is cleared for the owner on successful sign-out/deletion in the current process; other instances retain only their existing bounded TTL and reject revoked sessions before access. Configure provider/edge rate limits separately for distributed abuse protection. See [the security audit](../SECURITY_AUDIT_SPEC36.md) and apply migration 015 before release.
