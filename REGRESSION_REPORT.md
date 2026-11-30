# SPEC 19 regression and deployment preparation report

Date: 30 November 2026. Environment: Windows, Node.js 24.3.0, isolated SQLite databases, Playwright Chromium headless. No product features were added.

## Final automated results

| Check | Actual result |
| --- | --- |
| Frontend Vitest component/unit/integration suite | 223 tests passed in 17 files |
| Backend Vitest unit/database/API integration suite | 153 tests passed in 12 files |
| Playwright browser regressions | 33 tests passed: 11 each at 360×800, 768×1024 and 1440×1000 |
| Financial calculation module coverage | 100% statements, branches, functions and lines |
| Frontend TypeScript check | Passed |
| Backend TypeScript check | Passed |
| Playwright TypeScript configuration check | Passed using the existing backend TypeScript compiler |
| Frontend production build | Passed |
| Backend production build | Passed |
| Credential-pattern/configured-secret scan of source and built frontend text | No findings |
| Whitespace/error-marker diff check | Passed |

Total: **409 passing tests**, with no automatic Playwright retries. Early test-selector/scroll-check issues and actual accessibility failures were corrected before the final run; failed intermediate runs are not presented as successful verification.

## What the browser tests verify

- Real production entry point starts without reading an `.env` file, with Groq and Supabase configuration explicitly cleared. Health, account availability, text-parser fallback and SPA deep links work.
- All four navigation destinations and active states, plus the Home assistant CTA and central microphone entry point.
- Manual transactions: text amount rejection, description spaces, integer-paise amounts, creation, editing, search, income/expense filters, deletion cancellation and confirmed deletion.
- Dashboard income, expenses, net savings, today's expenses, savings rate, recent entries and custom date filtering from actual isolated test records.
- Text command cancellation, clarification, editable proposals, explicit confirmation, disabled repeat submission and immediate dashboard refresh.
- Browser-native recording with Chromium's synthetic microphone, audio upload, mocked transcription/interpretation responses, multiple proposals, removal/editing, real backend batch saving, success feedback, cancellation and stopped microphone tracks. The mocks exist only in the test suite.
- Goal creation, manual savings contributions, remaining amounts and percentages, spending-limit updates from transactions, and reload persistence. Contributions do not create expense transactions.
- Profile name/language persistence, dark appearance, and system preference following browser light/dark changes.
- Separate browser contexts cannot read or alter each other's transactions; the guest cookie is HttpOnly and SameSite=Strict.
- A separately spawned production server uses a dynamically assigned non-default `PORT`. Real SQLite transaction records, profile data and the browser's guest identity survive terminating and restarting that process against the same temporary database.
- Unknown API/static paths and requests for environment files, Git configuration and SQLite files return 404.

All generated financial records are confined to temporary test databases. Existing development databases, configured cloud records and real provider credentials are not used. Test outputs, caches, screenshots and browsers are ignored by Git and Docker.

## Responsive, accessibility and security review

Reviewed screenshots at all three requested widths. Home, Transactions, populated Goals and Profile were audited in light and dark appearances, including transaction/goal dialogs and assistant proposal controls. Checks cover horizontal overflow, space above the fixed bottom navigation, labels, contrast, keyboard focus trapping, Escape dismissal and focus restoration. The final axe WCAG A/AA checks reported no violations in the audited states. Explicit SVG text checks additionally verify at least 4.5:1 dark chart-label contrast because axe treats chart contents as images. This is a scoped regression audit, not a certification of exhaustive accessibility compliance or physical-device testing.

Actual issues fixed:

1. **HTTPS proxy handling:** optional `TRUST_PROXY=1` trusts the immediate deployment proxy. Integration tests verify HTTPS same-origin requests, Secure/HttpOnly/SameSite cookies, cross-origin rejection and refusal to trust forwarded protocol headers in direct-hosting mode.
2. **Home CTA contrast:** its explanatory sentence now uses the existing primary text color on the tinted card.
3. **Proposal total contrast:** the income/expense totals retain their brand colors on the existing surface background with a thin neutral border.
4. **Dark chart-label contrast:** Recharts' inline fill overrode the previous theme rule. The theme now overrides that inline value; browser tests check the computed contrast.
5. **Docker health check:** now follows runtime `PORT` rather than hardcoding 3000.

Source review found no application logging of audio, transcripts, financial records or credentials. Server log messages contain only startup mode/address and generic errors. Secret checks included configured backend secret values and common credential/private-key patterns; these checks cannot prove that every possible secret format is absent. Actual environment files, databases, dependencies, caches and build outputs remain excluded from Git. Appearance remains browser-local; financial storage stays behind the existing API.

## Deployment preparation and unresolved verification

The README documents a Render Docker Web Service, private GitHub access, `0.0.0.0` binding, runtime `PORT`, health checks, trusted HTTPS proxy configuration, runtime secrets and persistent storage. SQLite requires a persistent disk at `/app/data` and one service instance; a diskless deployment must use configured Supabase storage for durable records. Partial cloud configuration still fails startup; outages do not silently select SQLite.

- **Render deployment was not performed.** Hosted HTTPS, disk ownership, redeploy persistence and platform behavior require the README's post-deployment verification steps.
- **No live Groq, SMTP, Supabase Auth or hosted cloud migration test was performed in this specification.** Provider behavior is mocked in automated tests; existing PGlite tests execute the PostgreSQL migrations locally. Run the separate real-provider procedures before claiming hosted integration success.
- The user reports Docker startup succeeded on a collaborator's PC. This report does not claim an independently verified final Docker rebuild on this machine; the earlier local Docker run was blocked by insufficient C: disk space. The production process and persistent SQLite behavior were verified directly by Playwright.
- Browser coverage is Chromium at the specified viewport sizes. Safari, Firefox, real Android/iOS hardware, physical microphones and real multilingual recognition quality remain unverified.
- Vite emits a non-failing bundle-size warning (approximately 927 KB minified / 267 KB gzip for the main JavaScript chunk). No unrelated code-splitting redesign was introduced.
- Browser background Android wake-word listening remains a future concept. Without Groq, only manual entry and the limited English numeric command parser are available. Clearing a guest cookie loses access to that guest identity.

No unresolved failures remain in the automated regression suite. The deployment and live-provider checks above remain explicitly unverified.

## Reproduce and manually verify

Install shared, backend, frontend and root dependencies as described in the README, then run:

```sh
npm test --prefix backend
npm run test:coverage --prefix frontend
npm run typecheck --prefix backend
npm run typecheck --prefix frontend
npx playwright install chromium
npm run test:e2e
npm run test:e2e:report
```

For the extra tooling configuration check:

```sh
node backend/node_modules/typescript/bin/tsc --noEmit --module NodeNext --moduleResolution NodeNext --target ES2022 --skipLibCheck --typeRoots backend/node_modules/@types playwright.config.ts
```

The end-to-end command builds both production projects. On Windows with limited C: space, set `PLAYWRIGHT_BROWSERS_PATH` to the ignored `.cache/ms-playwright` directory on the repository drive before installing and running browsers, as shown in the README.

For manual acceptance, start `docker compose up --build`, then open localhost:3000 at 360px, 768px and 1440px. Add/edit a transaction and check Home totals; cancel then confirm a text proposal; contribute to a goal; change appearance; reload and restart; verify persistence and isolation using a separate browser profile. Use the documented optional credentials only for separate live voice and cloud-account tests. Follow the README's Render-specific HTTPS cookie and redeploy checks after an actual deployment.
