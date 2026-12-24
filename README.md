# portfolio-optimizer

QuantEdge: a multi-asset portfolio site for Indian investors. Create an account, describe a portfolio and its goal, then build it by dragging in shares, funds, bonds, commodities, currencies and digital assets. Record what you bought, study the risk, compare eight optimised strategies, and get long-term suggestions.

> **All prices, fundamentals and ESG scores are simulated.** Only the news headlines are real. Nothing here is investment advice.

## How it runs

| Part             | Where          | What it does                                                                                                                      |
| ---------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Website          | `public/`      | Plain JavaScript. `boot.js` loads everything from the API; the portfolio maths in `engine.js` runs in the browser.                |
| API and accounts | `src/`         | A Cloudflare Worker. `auth.ts` has accounts and sessions, `portfolios.ts` has portfolios and versions.                            |
| Database         | `migrations/`  | Cloudflare D1: accounts, portfolios, saved versions, market data, headlines.                                                      |
| Timed job        | `src/feeds.ts` | Reads one of five news feeds every three minutes.                                                                                 |
| Larger design    | `backend/`     | FastAPI, PostgreSQL 16 (43 tables) and Python workers, for many users with separate logins. **Not deployed.** See its own README. |

The optimiser stays in the browser because its main strategy takes about 8 to 17 ms of CPU, and Workers Free allows 10 ms a request.

### API

Everything except health and `/v1/auth/` needs a signed-in session, and returns only that person's data.

| Method           | Path                                          | Purpose                                             |
| ---------------- | --------------------------------------------- | --------------------------------------------------- |
| POST             | `/v1/auth/signup`, `login`, `reset`, `logout` | Accounts and sessions                               |
| GET, PATCH       | `/v1/me`                                      | Profile and signed-in devices                       |
| POST             | `/v1/me/credentials`, `recovery`, `delete`    | Security changes. Each asks for the password again  |
| POST             | `/v1/me/signout-others`                       | Sign out other devices                              |
| GET              | `/v1/me/export`                               | Everything stored about you                         |
| GET, POST        | `/v1/portfolios`                              | List or create                                      |
| GET, PUT, DELETE | `/v1/portfolios/{id}`                         | One portfolio. A save from an outdated tab gets 409 |
| GET, POST        | `/v1/portfolios/{id}/versions`                | Saved versions                                      |
| DELETE           | `/v1/portfolios/{id}/versions/{version}`      | Delete a version                                    |
| GET, PUT         | `/v1/state`                                   | Page settings                                       |
| GET              | `/v1/market`, `/v1/instruments?q=`            | Instruments, daily returns, fund flows              |
| GET              | `/v1/headlines?limit=`                        | Stored headlines and feed status                    |
| GET              | `/v1/health`                                  | Is it up                                            |

## Accounts

- **Joining needs an invite code**, the secret `SITE_PASSWORD`. To change it, open the Cloudflare dashboard: **Workers & Pages → portfolio-optimizer → Settings → Variables and Secrets**. Existing accounts keep working.
- **No email is sent.** A one-time recovery code, shown at sign-up, resets a forgotten password.
- The browser turns the password into a key with 600,000 rounds of PBKDF2 and sends only the key. The server stores a salted hash of it.
- Sessions last 30 days. Only a hash of each session token is stored.
- Eight wrong tries from one address, or 30 against one account, mean a 15-minute wait.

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
