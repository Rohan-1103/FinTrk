# UI/UX refinement review

The codebase scan covered the shared layout, notification center, wake controller, all seven Recharts tooltips in four components, profile/authentication paths, both database implementations, recurring creation paths (manual, transaction conversion and assistant), and shared CSV/Google Sheets exports.

## Changes by request

1. **Wake phrase:** the old flow had no native pack-install action; permission-dialog blur/focus could cancel or abandon startup; and a browser `end` event stopped listening even with continuous mode requested. Startup now waits for permission and returned focus, offers explicit local pack installation, reports startup failures, and restarts after silence only while enabled in the focused foreground. Repeated immediate termination stops with an explanation. Stop/navigation/hidden/pagehide cancel pending capture and release resources. FinTrack, Fin Track and FinTrk final phrase variants are accepted. No cloud wake recognition is used.
2. **Appearance:** appearance is saved immediately through the authorized profile service, retained across partial profile edits, cached per account, and loaded during authentication before the application renders. A small head script applies the cached theme before JavaScript boot; server appearance wins when the session loads. Older GET/PATCH responses cannot repaint a newer selection. Saving failures explicitly explain that the current choice is only cached on this browser. SQLite and PostgreSQL preserve existing data; cloud migration 012 is required.
3. **Header:** shared vertical padding reduced from 24px to 12px; interactive targets remain at least 44px.
4. **Sync:** shared labeled icon immediately follows the bell. It spins while synchronization is active (honoring reduced-motion), returns to idle, and exposes online/offline/pending/failure details and Sync Now in its dialog.
5. **Notifications:** each visible alert has exactly View details and Mark as read. Reading removes it optimistically; failure restores it with an error. Read/resolved notifications stay in the backend ledger but are excluded from the inbox. Dismiss/Mark unread/history controls were removed from the UI.
6. **Wake card scope:** Profile only. Leaving Profile disposes the listener. The obsolete Home Android vision card was removed.
7. **Charts:** all seven tooltips use the shared compact configuration (11px, 6px × 8px padding, 200px content width). Labels and values follow theme text colors. A subtle theme-aware cursor replaces Recharts’ opaque gray hover block.
8. **Reports and Export:** navigation and report/export actions use pill buttons, retaining link semantics for navigation.
9. **Archived recurring rules:** accessible link-style button switches between Show and Hide archived recurring rules.
10. **Copy:** exact removals are listed below. Privacy, destructive-action, financial-definition and offline limitations remain.
11. **Backfill:** creation review defaults to Only from now on and offers Add previous transactions too, showing the count before confirming. Daily, weekly, monthly and yearly schedules retain their anchor (month ends/leap dates clamp correctly), respect end dates, and include today without future entries. Linked source transactions are counted as already recorded. A rule/date occurrence ledger plus durable confirmation receipts prevents retry duplication. Rules and transactions commit atomically; stale date/count/source conflicts create nothing. Backfills exceeding 5,000 occurrences are rejected visibly and require a later start date. Existing unrelated transactions are not guessed to be duplicates based on description/amount.
12. **Export ID:** Transaction ID remains in shared CSV/Google Sheets exports, with a TODO to remove or replace it later.

## Manual verification

1. On mobile and desktop, visit Home, Transactions, Goals, Insights, Reports and Profile. Check the shorter header, 44px controls and Sync immediately after the bell. Disable connectivity, enter a transaction using a previously synchronized account, inspect pending status, reconnect, and watch Sync animate then idle. Use Sync Now; retry a temporary failure and confirm no duplicate.
2. Open an unread notification. Verify exactly two item actions. Mark as read, confirm immediate removal and persistence after reload. View details on another alert and verify its exact destination. Simulate a failed read request and verify the item returns with an error.
3. In Profile choose Light. Reload, sign out/in, then sign into the same test account on another browser/device. Confirm Light loads from the server. Try a failed save and read the browser-only warning. Switch accounts and verify each saved preference loads independently.
4. In a supported browser, expand the Profile wake card. Download the English pack if offered, then Enable foreground listening and grant permission. Return focus to the page and wait for the visible listening indicator. Say Hey FinTrack as a separate phrase; confirm listening stops and the assistant opens paused. Test silence/restart, Stop, permission denial, hidden tab, navigation and closing. Ordinary command transcription still needs a connection. Actual acoustic reliability and physical Android microphone behavior require device testing; synthetic tests do not establish those results.
5. Hover every chart in light/dark modes; verify compact readable tooltips and subtle hover highlighting. Inspect the spending-limit chart corresponding to the reported screenshot.
6. Create daily, monthly and yearly rules with past start dates. Review both history options/counts before confirmation. Verify exact generated dates/amounts, no future entries, no duplicate on retry/reload, and no duplicated source transaction when converting an existing entry. Test month ends, leap years and an ended rule. Confirm archived rules use the Show/Hide link-style toggle.
7. Download a transaction CSV and inspect Transaction ID. If Google Sheets is configured, verify the same column remains there. No export-schema migration is needed.

## Exact removed helper/card strings

- **TransactionsPage.tsx**: "Keep a record of what comes in and what goes out."
- **GoalsPage.tsx**: "Build your savings and keep everyday spending within reach."
- **ProfilePage.tsx**: "Your preferences and account information. Guest access remains available without registration."
- **Home.tsx**: "An easier way to keep up with everyday spending, envisioned around the way you naturally speak."
- **ProfilePage.tsx**: "Your name and voice preference are saved to the active profile. Earlier local values, if present, are transferred only when you save. Current transcription automatically detects language, including mixed-language commands."
- **FinancialDashboard.tsx**: "Where your money went · Selected period"
- **FinancialDashboard.tsx**: "Five most recent entries in the selected period."
- **GoalsPage.tsx**: "Goals and contributions are saved on the backend for the active guest or signed-in account."
- **GoalAnalyticsPanel.tsx**: "Matching expenses divided by each limit. Values above 100% show overspending."
- **Home.tsx**: "The Android vision"
- **Home.tsx**: "Planned feature"
- **Home.tsx**: "“Hey FinTrack”"
- **Home.tsx**: "The idea: say the wake word, then log an expense. A future native Android app would listen for “Hey FinTrack” in the background, so you could capture spending without opening the app."
- **Home.tsx**: "Future Android capability. Background wake-word detection is not available in this web prototype."
- **FinancialDashboard.tsx**: "Net savings as a percentage of income in the selected period."
- **NotificationCenter.tsx**: "Checked while FinTrk is active; no closed-browser scheduling. Resolved alerts stay in history."

Changed explanatory text (rather than removed wholesale): browser-local appearance copy now describes profile persistence; recurring-only-pending copy explains optional confirmed backfill; wake instructions describe local packs and foreground limits. Notification Dismiss/Mark unread/history controls and the archived-rules checkbox were replaced as described above.

## Automated verification

- Frontend: 346 tests passed (`npm run test --prefix frontend -- --maxWorkers=2 --reporter=dot`).
- Backend: 431 tests passed, including actual PostgreSQL migration/RLS, account-profile persistence, atomic history, source exclusion and a 501-transaction backfill spanning service batches (`npm run test --prefix backend -- --maxWorkers=2 --reporter=dot`).
- Full browser suite: 156 passed; six intentional desktop-install tests are excluded from mobile/tablet projects (`npx playwright test`). The final wake-startup change was also checked separately across all three viewports: three passed.
- Production frontend/backend build and Git whitespace check passed.
- The dark spending-limit tooltip was visually inspected at 360px in addition to the automated size/color/cursor assertions.

## Deployment and verification limits

Apply migration 012 to the existing Supabase database before publishing. No physical Android device was available; real wake audio remains a manual check. Unsupported browsers retain the existing microphone and text-entry controls.
