# Outreach Agent: Test Strategy and Plan

Status: phases 0 to 4 done, D1 to D7 fixed. Phase 5 (automated dashboard tests) not started; every button was checked by hand on fake services. Baseline commit: `01d2361`. Date: 23 December 2026.

### 1. Executive Summary

The app sends real emails from a real address, so the costliest bugs are a wrong recipient, a duplicate, too many mails, or a mail at the wrong time. The existing 137 assertions cover the helpers well. The path that sends mail every day (`runStatelessCloudSendTick`), the new Sunday queue, the API routes and the dashboard have no automated tests, and nothing runs tests before a push goes live.

The plan, in order: upgrade Next.js, run tests on every push, test the daily send path with fake services, then the routes, sheet script and dashboard. No test may send a real email, spend Apollo credits or write to the live sheet.

### 2. Scope and Objectives

**In scope:** send pipeline, Sunday queue, daily report, sheet script, six API routes, dashboard, dependencies.

**Out of scope, with reason:**

| Skipped | Reason |
|---|---|
| Load testing | One scheduled caller every 5 minutes and one or two dashboard users |
| Visual regression, cross-browser matrix | Internal single-page tool; Chromium is enough |
| Payments, mobile app, SQL database, analytics | The app has none |
| Apollo, Gemini and Gmail themselves | Third-party; only our handling of their replies is tested |
| Inbox placement (spam folder) | Needs real sends; watch manually on Monday 28 December |

**Objectives:**

1. Every critical risk in section 4 has at least one automated test.
2. Every push runs type check, lint, tests and build.
3. No open critical advisory in production dependencies.
4. Sunday queue and Monday drain are proven in simulation before 27 December.

### 3. Current State and Target Shape

| Level | Now | Target | Share of target |
|---|---|---|---|
| Unit | 1 script, 18+ numbered blocks, 137 assertions | about 45 named tests | 70% |
| Integration (routes, tick, sheet script; services faked) | A few webhook cases inside the unit script | about 15 | 23% |
| End to end (dashboard in Chromium, API faked) | 0 | about 5 | 7% |

Coverage percentage and flake rate are not measured today. The first coverage run sets the baseline.

### 4. Risk Matrix

Score = impact (1-5) x likelihood (1-5).

| ID | Risk | Score | Covered today |
|---|---|---|---|
| R1 | Same person emailed twice, or two pings send one lead | 5x3 = 15 | Partly: local history, not the claim in a full tick |
| R2 | Sunday sends mail, or Monday queue sends wrong or repeated content | 5x3 = 15 | Slot function only |
| R3 | Daily cap exceeded. Fresh cap is 75-85; Monday total is about 160 | 4x4 = 16 | Local queue only |
| R4 | Known advisories in Next.js 16.2.11 (critical), sharp and postcss (high) | 5x3 = 15 | No |
| R5 | A broken commit reaches production, since push deploys at once | 4x4 = 16 | No |
| R6 | API reachable without a key | 5x2 = 10 | Auth function, not each route |
| R7 | Opted-out person is contacted | 5x2 = 10 | No |
| R8 | Wrong person or wrong name in a mail | 4x3 = 12 | Yes |
| R9 | Report sent twice or outside 9 PM | 3x3 = 9 | Yes |
| R10 | Dashboard shows wrong numbers | 2x4 = 8 | No |
| R11 | Sheet unavailable during a tick | 4x2 = 8 | No |

**Suspected defects found while reading the code.** Each gets a failing test first, then a fix.

| ID | Finding | Effect |
|---|---|---|
| D1 | **Fixed.** The dashboard counted only the local queue, not the sheet's Sunday queue | Showed "Queued: 0" on Sunday |
| D2 | **Fixed.** A row stuck on `SENDING` was not counted as sent | The daily cap could be exceeded |
| D3 | **Fixed.** A value starting with `=` from Apollo was written as is | Google Sheets could run it as a formula |
| D4 | **Fixed.** A 30-day reset archived unsent `QUEUED` rows | Those leads were lost and blocked for 30 days |
| D5 | **Fixed**, needs the sheet script pasted again. A `FAILED` address was picked again on every tick | One bad address could stop sending for its search target |
| D6 | **Fixed.** "Sync Sheet" rewrote rows already on the sheet from local history | Details blanked, or a sent row turned back into queued |
| D7 | **Fixed.** Leads queued from the dashboard were saved without a draft, only in a local file | On Vercel they were never sent |

### 5. Coverage Map

| Test | Risk | Level | Priority |
|---|---|---|---|
| Tick in window sends one mail and marks the row `SENT` | R1, R3 | Integration | 1 |
| Claim refused, or claim call fails: no mail | R1, R11 | Integration | 1 |
| Two ticks at once on one lead: one mail | R1 | Integration | 1 |
| Sunday tick: zero mails, one `QUEUED` row with a draft | R2 | Integration | 1 |
| Sunday stops at target; old sheet script queues nothing | R2, R3 | Integration | 1 |
| Monday tick: one queued plus one fresh, exact saved subject and body | R2 | Integration | 1 |
| Fresh cap reached: queue still drains, no fresh lead | R3 | Integration | 1 |
| 11:59, 12:00, 16:59, 17:00 IST through the cron route | R2 | Integration | 1 |
| Failed send marks the row `FAILED` and later rows still go | R1 | Integration | 2 |
| Sheet script: claim, suppression, queue order, reset (D3, D4) | R1, R7 | Integration | 2 |
| Every route returns 401 with no key and with a wrong key | R6 | Integration | 2 |
| Bad JSON and missing query return 400 | R6 | Integration | 2 |
| Sunday queue count reaches the dashboard (D1) | R10 | Integration | 2 |
| Stuck `SENDING` row counts toward the cap (D2) | R3 | Integration | 2 |
| Dashboard: wrong key, right key, counts shown | R10 | End to end | 3 |
| Dashboard: pickers build the right request; bad level rejected | R10 | End to end | 3 |
| Dashboard: labels, keyboard use and contrast (axe) | R10 | End to end | 3 |

R4 and R5 are covered by the upgrade and the push checks. R8 and R9 keep their existing tests.

### 6. Environments and Test Data

| Environment | Use | Data |
|---|---|---|
| Local and CI | All automated tests | Fake replies at the `fetch` boundary, `example.com` addresses, fixed clock |
| Vercel preview | Build check only | No live secrets |
| Production | Read-only check after deploy | Live, never written by tests |

Safety rules:

- Tests set their own dummy environment values and never load `.env.local`.
- Any request to an address that is not faked fails the test.
- Tests write to a temporary folder. Today the unit script writes to the real `data/` folder.

### 7. Tool Choice and Test Migration

There is no old browser suite to migrate. The migration is from one 682-line script, which stops at the first failure, to named tests.

| Criterion (weight) | `node:test` with `tsx` | Vitest | Jest |
|---|---|---|---|
| Fits the stack (25%) | 5 | 5 | 3 |
| Familiar, reuses current asserts (20%) | 5 | 4 | 3 |
| Documentation (15%) | 4 | 5 | 5 |
| CI use (15%) | 5 | 5 | 5 |
| Maintenance (10%) | 5 | 4 | 3 |
| Speed (10%) | 5 | 5 | 3 |
| Licence cost (5%) | 5 | 5 | 5 |
| **Weighted total** | **4.85** | **4.70** | **3.70** |

**Choice: `node:test`.** It is built into Node, needs no new package and keeps every existing `assert` line. Playwright is the only new development dependency, for the dashboard tests.

Migration steps:

1. Move one block first (send window) as the pattern for the rest.
2. Move the other blocks into files by module. Do not change what they assert.
3. Run the old script and the new tests together in CI until every assertion is mapped.
4. Break one expected value on purpose to prove the new tests can fail.
5. Delete the old script only when the map shows no missing assertion.

### 8. Work Phases

Sizes: S = 1 point, M = 2, L = 3. Capacity 16 points: 12 planned (75%), 4 kept as buffer for fixing what the tests find.

| Phase | Work | Size | Done when |
|---|---|---|---|
| 0 | Upgrade Next.js to a patched release; re-check build and dashboard | M | No critical advisory in `npm audit --omit=dev` |
| 1 | GitHub workflow: type check, lint, tests, build | S | A failing test turns the push red |
| 2 | Tick, Sunday and Monday tests with a fake sheet, Apollo and mail | L | All priority 1 rows in section 5 pass |
| 3 | Move the unit script to `node:test` | M | Assertion map complete |
| 4 | Routes and sheet script tests; fix D1 to D4 | M | All priority 2 rows pass |
| 5 | Playwright dashboard tests | M | All priority 3 rows pass |
| Buffer | Fixes and re-runs | 4 points | |

Phases 0 to 2 should finish before Sunday 27 December. If time is short, cut phase 5 first, then phase 3. Do not cut phase 2.

### 9. Entry and Exit Criteria

| Level | Start when | Done when |
|---|---|---|
| Unit | Code compiles | All pass, none skipped |
| Integration | Unit tests pass; fakes ready | Success, refusal and failure paths pass three runs in a row |
| End to end | Integration tests pass; app builds | Dashboard flows pass, no serious axe finding |
| Release | All levels pass; no open critical or high defect | Live page loads, routes return 401 without a key, sheet connects |

### 10. Quality Gates

| Gate | Pass condition |
|---|---|
| Pull request | Type check 0 errors, lint 0 errors, all tests pass, build succeeds |
| Merge to `main` | Same checks green on the latest commit |
| Deploy | Main Vercel project succeeds; section 9 release checks pass |
| Nightly | `npm audit --omit=dev` shows 0 critical |

A push straight to `main` still deploys before the checks finish. Only branch protection or Vercel deployment checks can stop that, and turning either on is the owner's decision.

### 11. Metrics

| Metric | Target | Review |
|---|---|---|
| Critical risks (15+) with an automated test or gate | 100% | Per change |
| Duplicate mails, wrong-day mails | 0 | Weekly, from the sheet |
| Mails per normal day / Monday after a queued Sunday | 75-85 / at most 170 | Weekly |
| Daily reports per day | Exactly 1 | Weekly |
| Unexplained test failures | Below 2% of runs | Monthly |
| Check duration per push | Under 5 minutes | Monthly |
| Line coverage of `pipeline.ts` | 80% | Per change |

### 12. Risks to the Plan and Manual Checks

| Risk | Response |
|---|---|
| Next.js upgrade breaks the build | Do it alone in its own commit, so it can be reverted |
| A fake differs from the real service | Copy the reply shapes the code already handles; do the manual checks below |
| The live sheet script differs from the repository copy | Compare the queue fields in its reply after each paste |

Manual checks:

- **Sunday 27 December, after 5 PM:** 75-85 `QUEUED` rows with a draft, no `SENT` row dated that day.
- **Monday 28 December, after 5 PM:** no Sunday row still `QUEUED`, no repeated email address, total at most 170. Check bounces and spam warnings in Alina's mailbox.

### 13. Ownership and Revision History

Owner: repository owner. Review after any wrong, duplicate or mistimed mail, after a new feature that sends mail, and every quarter.

| Date | Change |
|---|---|
| 23 December 2026 | First draft |
