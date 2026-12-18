# Ashish Lalwani Outreach Agent

Standalone Next.js application for the 24/7 Cloud Outbound Advisory Agent for Ashish Lalwani (Vibgyor Real Estate).

- **Sender**: Alina (`alina@vibgyorrealestate.com`)
- **Send Window**: 50–60 emails/day paced between 12:00 PM – 5:00 PM IST (Mon–Sat)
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

## Vercel & GitHub Actions Deployment

1. Push this repository to GitHub.
2. Import the repository into a new Vercel project and add the environment variables listed in `.env.example`.
3. In GitHub → **Settings → Secrets and variables → Actions**:
   - Add a **Variable** `VERCEL_APP_URL` set to your new Vercel deployment URL (e.g. `https://your-project.vercel.app`).
   - Optionally add a **Secret** `CRON_SECRET` matching the `CRON_SECRET` env var in Vercel.
4. Disable the old `.github/workflows/outreach-cloud-cron.yml` and `vercel.json` cron in the portfolio repository to avoid duplicate sends.
