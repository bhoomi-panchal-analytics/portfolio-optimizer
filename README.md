# portfolio-optimizer

QuantEdge: a multi-asset portfolio site for Indian investors. Build a portfolio by dragging in shares, funds, bonds, commodities, currencies and digital assets, then study its risk, compare eight optimised strategies, and get long-term suggestions.

> **All prices, fundamentals and ESG scores are simulated.** Only the news headlines are real. Nothing here is investment advice.

## How it runs

| Part | Where | What it does |
| --- | --- | --- |
| Website | `public/` | Plain JavaScript. `boot.js` loads everything from the API; the portfolio maths in `engine.js` runs in the browser. |
| API and login | `src/` | A Cloudflare Worker. Every page, file and API address needs the site password. |
| Database | `migrations/` | Cloudflare D1: market data, saved versions, working state, headlines. |
| Timed job | `src/feeds.ts` | Reads one of five news feeds every three minutes. |
| Larger design | `backend/` | FastAPI, PostgreSQL 16 (43 tables) and Python workers, for many users with separate logins. **Not deployed.** See its own README. |

The optimiser stays in the browser because its main strategy takes about 8 to 17 ms of CPU, and Workers Free allows 10 ms a request.

### API

All need a signed-in session, except health.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/v1/market` | Instruments, daily returns, dates, fund flows |
| GET | `/v1/instruments?q=` | Search instruments |
| GET, PUT | `/v1/state` | Draft portfolio, limits and plan. A save from an outdated tab gets 409 |
| GET, POST | `/v1/versions` | List or save portfolio versions |
| GET, DELETE | `/v1/versions/{id}` | One version |
| GET | `/v1/headlines?limit=` | Stored headlines and feed status |
| GET | `/v1/health` | Is it up |

## Change the password

In the Cloudflare dashboard: **Workers & Pages → portfolio-optimizer → Settings → Variables and Secrets**, edit `SITE_PASSWORD`, then deploy. Everyone is signed out. After eight wrong tries an address waits 15 minutes.

There is one shared password, so everyone who has it sees and edits the same portfolios.

## Work on it

Needs Node 22.19 or newer. Create `.dev.vars` (ignored by Git) with any values for `SITE_PASSWORD` and `SESSION_KEY`. The database id is in `cloudflare.config.ts`.

```bash
npm install
npx cf d1 migrations apply <database id> --local
npm run seed -- <database id> --local
npm run dev
```

Check and test:

```bash
npm run check
npm test
```

Deploy, after `npx cf auth login`:

```bash
npm run deploy
```

## Use real prices

Replace the rows in `instrument` (see `scripts/seed.mjs` for the format) and change `market_doc.version`, which tells browsers to fetch again. Exchange data usually needs a licence before you can show it to others.
