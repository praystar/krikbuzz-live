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
