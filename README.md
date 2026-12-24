# Ashish Lalwani Outreach Agent

Standalone Next.js application for the 24/7 Cloud Outbound Advisory Agent for Ashish Lalwani (Vibgyor Real Estate).

- **Sender**: Alina (`alina@vibgyorrealestate.com`)
- **Send Window**: 75–85 emails/day paced between 12:00 PM – 5:00 PM IST (Mon–Sat)
- **Daily Report**: 9:00 PM IST Daily Summary Report
- **Ledger**: 30-day auto-rotating Google Sheet (`GSHEET_WEBHOOK_URL` / `GSHEET_PUBLIC_URL`)

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000` (redirects to `/outreach`).

## CLI Commands

```bash
npm test                                               # Run unit tests
npm run build                                          # Production Next.js build
npm run outreach -- --query "real estate companies in Delhi" --limit 5 --dry-run
npm run outreach:summary                               # Send 9 PM IST summary report
npm run outreach:daemon                                # Run local background daemon
```

## Deployment & Scheduling

1. Push this repository to GitHub and import it into Vercel. Add the variables from `.env.example`.
2. **Secrets (required — all API routes fail closed in production):**
   - `OUTREACH_ACCESS_KEY` — the dashboard asks for it once (stored in the browser).
   - `CRON_SECRET` — Bearer token for the cron endpoint.
3. **Scheduler:** Google Apps Script is the only 5-minute pinger. In the Sheet's Apps Script project paste `scripts/google-apps-script.js`, add Script Property `CRON_SECRET` (same value as Vercel), redeploy the web app, then run `installVercelFiveMinuteTrigger` once. Vercel cron only fires the 9 PM IST summary. The GitHub workflow is manual-only (`workflow_dispatch`); add repo secret `CRON_SECRET` if you use it.
4. **Gmail relay (optional):** paste `scripts/gmail-relay-apps-script.js`, set Script Property `RELAY_SECRET` equal to `GMAIL_WEBHOOK_SECRET` in Vercel.
5. **Opt-outs:** every email carries an unsubscribe line. When someone replies "unsubscribe", add their address to the `Suppression_Manual` tab of the Sheet — they are never contacted again.
6. **Duplicate protection:** before each send the app claims the address in the Sheet under a document lock (`claim_email`), so overlapping ticks cannot email the same person twice.
