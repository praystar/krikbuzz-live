# Krikbuzz Live

A real-time cricket match centre for phones. Every ball reaches every fan in well under a second, a fan who loses network gets each missed ball in order, and the AI cannot make up a number.

An always-on demo match bowls a ball every 2.4 seconds. Teams and players are invented.

## What it does

- **Live scoreboard and ball-by-ball feed** over WebSocket, with replay after a reconnect
- **Predictions**: pick the runs range for the next over (0-5, 6-10, 11+). 10 points for the right one, 3 for the one next to it, live leaderboard
- **Fan chat**: 5 messages per 10 seconds, abuse blocked by a word list and an LLM
- **AI**: commentary for each ball, "Ask the match", and an innings summary with 3 highlights
- **Extras**: runs on several instances with Redis, wicket push notifications, installable and readable offline, voice questions

How it works, and why: [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

You need Node 22 and Postgres.

```bash
npm install
cp .env.example .env    # set DATABASE_URL and a JWT_SECRET of 16+ characters
npm run build
npm run dev             # http://localhost:3000
```

Tables are created at first start. `LLM_API_KEY` is optional: without it, commentary, answers and summaries come from code, and chat uses the word list. To work on the web client, also run `npm run dev:web`.

Two instances with Redis: `docker compose up --build`, then open ports 3001 and 3002.

## Test logins

| Role | Email | Password |
| --- | --- | --- |
| Fan | `fan@example.com` | `fan-demo-123` |
| Admin | Shared with the submission | An admin can bowl balls, so its password is not in this public repo |

Both are created at start. The admin comes from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. You can also sign up, which always makes a fan.

## Feature status

| Feature | Status | How it was checked |
| --- | --- | --- |
| M1 Auth and roles | Done | Contract tests |
| M2 Live feed and scorecard | Done | Recount of 5,000 balls, contract tests |
| M3 Realtime and replay | Done | Contract tests, 50-client check run locally and on the live site |
| M4 Predictions and leaderboard | Done | Contract tests, including races |
| M5 Chat, rate limit, moderation | Done | Contract tests, fake LLM |
| M6 Commentary and Ask the match | Done | Unit tests, fake LLM that lies, stalls and fails |
| M7 Mobile UI, states, accessibility basics | Done | Browser run at 320, 390 and 1280 px |
| G1 Two instances with Redis | Done, not used on the free deployment | Two-instance tests |
| G2 Innings summary | Done | Fake LLM |
| Bonus: offline scorecard | Done | Browser run with the network off |
| Bonus: wicket notifications | Built | Not yet checked on a real phone |
| Bonus: voice questions | Built | Not yet checked on a real phone |

## Test it

```bash
createdb krik_test
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/krik_test \
TEST_REDIS_URL=redis://localhost:6379 npm test

BASE_URL=http://localhost:3000 CLIENTS=50 npm run load
```

The tests wipe the `krik_test` database. They start real servers and cover the API contract, races (parallel predictions, joining mid-burst), two instances, and a fake LLM that lies, stalls and fails.

## API

Send `Authorization: Bearer <token>` where marked. Errors are `{ "error": "..." }`.

| Method and path | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup` `{email, password, name}` | `{ token, user }`. Always a fan |
| `POST /api/auth/login` `{email, password}` | `{ token, user }` |
| `GET /api/matches`, `GET /api/matches/:id` | Score, scorecard, and `nextOver` to predict |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls }` after that seq |
| `WS /ws?matchId=<id>&since=<seq>` | Missed balls, then live. Leave out `since` for live only |
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` | Token. 409 if locked or already made |
| `GET /api/matches/:id/leaderboard` | `{ leaderboard }` |
| `GET`, `POST /api/matches/:id/chat` `{text}` | Token to post. 422 for abuse, 429 over the limit |
| `POST /api/matches/:id/ask` `{question}` | Token. `{ answer, answered, via }` |
| `GET /api/matches/:id/summaries` | Innings summaries |
| `POST /api/matches/:id/simulate` `{outcome?, balls?}` | Admin. `outcome` is 0, 1, 2, 3, 4, 6, W, wd, nb or lb |

`over` counts from 1, so ball 4.3 is in over 5. `innings` keeps counting up as the demo loops, so an innings and over pair never repeats.

## Deploy

[render.yaml](render.yaml) sets up the web service on Render. For the database use Supabase's **session pooler** address. Render's free Postgres expires after 30 days. A free Render service sleeps after 15 quiet minutes, so point an uptime monitor at `/api/health` or use a paid plan.

## AI usage log

**AI that helped build this.** An AI coding assistant was used throughout, on 25 and 26 December 2026.

| Part | What the AI did |
| --- | --- |
| Design | Proposed the row lock, the replay rule, the "LLM picks a query" approach to Ask, and cached commentary |
| Code | Wrote the server, web client and simulator |
| Tests | Wrote and ran the tests, and fixed what they found: a crash on an invented metric name, and a flaky test |
| Docs | Wrote this README and ARCHITECTURE.md |
| GitHub | Opened the issues and pull requests, and merged them |

**AI inside the app.** Gemini, through its OpenAI-compatible API, writes commentary and innings summaries, turns questions into queries, and moderates chat. The prompts are in `server/commentary.js`, `summary.js`, `ask.js` and `moderation.js`.
