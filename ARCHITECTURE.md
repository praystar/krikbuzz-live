# Architecture

One Node process serves the web app, the API and the WebSocket hub. Postgres holds everything. Redis is needed only for two or more instances.

```mermaid
flowchart LR
  fan[Fan's phone] -- HTTPS --> api[API]
  hub[WebSocket hub] -- every ball --> fan
  timer[Demo timer] --> bowl["bowl()"]
  admin[Admin simulate] --> bowl
  bowl -- one transaction --> pg[(Postgres)]
  bowl -- after commit --> bus[Event bus, Redis if set]
  api --> pg
  api -- chat --> bus
  bus --> hub
  hub -- missed balls --> pg
  bowl -. not awaited .-> ai[LLM]
  ai -- cached lines --> pg
```

| File | Job |
| --- | --- |
| `server/engine.js` | Cricket rules and simulator. Pure functions |
| `server/matches.js` | `bowl()`, predictions, leaderboard, demo timer |
| `server/hub.js` | WebSocket fan-out and replay |
| `server/bus.js` | Events between instances |
| `server/commentary.js`, `ask.js`, `summary.js`, `moderation.js` | AI features |
| `server/grounding.js` | The check on text an LLM writes |
| `web/src/useMatch.js` | Client connection, reconnect and offline copy |

## Data model

```mermaid
erDiagram
  matches ||--o{ balls : has
  matches ||--o{ predictions : has
  matches ||--o{ chat : has
  matches ||--o{ summaries : has
  users ||--o{ predictions : makes
  users ||--o{ chat : writes
  users { bigint id PK
    text email UK
    text pass "scrypt hash"
    text role "fan or admin" }
  matches { text id PK
    int seq "newest ball"
    jsonb state "full scorecard" }
  balls { text match_id PK
    int seq PK
    int innings
    jsonb data
    text commentary }
  predictions { text match_id PK
    bigint user_id PK
    int innings PK
    int over PK
    text bucket
    int points "null until scored" }
  chat { bigint id PK
    text text
    text status "pending, ok or blocked" }
  summaries { text match_id PK
    int innings PK
    jsonb data }
```

Three small tables stand alone: `llm_cache` (written lines and queries), `push_subs` (wicket alerts) and `settings` (push keys).

`matches.state` repeats what the balls already say. It saves replaying an innings to bowl the next ball or show a score, and both are written in one transaction, so they cannot disagree.

## A ball, start to finish

`bowl()` runs one transaction: lock the match row, work out the ball, insert it as `seq + 1`, save the new state, and if the over ended, score its predictions. After the commit it publishes the ball.

That row lock does four jobs:

1. `seq` has no gaps and no repeats.
2. Every instance runs the demo timer, but the time since the last ball is checked under the lock, so only one bowls. If an instance dies, another carries on. There is no leader to elect.
3. A prediction takes a shared lock on the same row, so an over cannot start halfway through one.
4. Points are saved with the ball that earned them, so they cannot be lost or added twice.

"One prediction per fan per over" is the primary key of the table, so parallel requests cannot beat it.

## How a reconnecting fan gets missed balls

The client keeps the last `seq` it showed and reconnects with `since=<seq>`. The hub notes that number for the socket and follows one rule: **send a live ball only if it is exactly `last + 1`.** Otherwise it reads the missing balls from Postgres and repeats until the socket has the newest one.

A live ball that arrives during a replay is not sent directly. It raises the room's newest `seq`, so the replay loop picks it up from the database, in order. The same rule repairs a ball lost between instances, because the next ball exposes the gap.

The client ignores any `seq` it already has. It waits a random, growing time before reconnecting, and treats 12 seconds of silence as a dead connection.

The demo never ends, so only its last 10 innings of balls are kept, about 50 minutes. A fan away longer gets what is left, plus the full current scorecard.

## How the AI is kept from inventing stats

**Ask the match.** The LLM never writes the answer. It turns the question into a query such as `{"intent":"top","metric":"runs"}`. Code checks that query against a fixed list of intents, metrics, teams and players, runs it on the scorecard, and writes the sentence. An invented number has no route into an answer. The LLM can still pick the wrong query, which gives a true answer to a different question, so each answer says what it is about. Unknown or out-of-scope questions are refused. If the LLM is down, simple rules pick the query.

**Commentary and summaries** are written by the LLM, so they are checked. Every number and every player named must be in the facts it was given. Commentary may claim a four, six or wicket only if one happened. Each summary highlight is checked against its own source sentence, so a real number cannot be moved to another player. Text that fails is dropped for a plain sentence written by code. The check does not catch a wrong adjective.

## Commentary without holding up the feed

At one LLM call per ball the demo would need 36,000 a day, far past any free quota, and each would take longer than a fan should wait.

The simulator is deterministic, so the server can work out the coming balls and have their lines written 20 at a time, before they are bowled. Lines are cached by a hash of the ball's facts. `bowl()` only does a cache lookup. On a miss the ball goes out at once with a plain line, and the AI line replaces it when ready. Those upcoming balls are never exposed by the API.

The demo cycles through six fixtures, so about 75 requests cover all of it. The cost is that the matches repeat after roughly 55 minutes, so a patient fan could learn the results. Set `SIM_SEED` to a private value so they cannot be worked out from this code.

## Chat

The rate limit is a count in Postgres under a per-user lock, so it holds across instances and parallel requests. Blocked messages count. Moderation runs a word list first (English and romanised Hindi, with common disguises), then the LLM. If the LLM fails, the list alone decides: chat stays up, with weaker moderation.

## Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Postgres row lock, not a queue or an elected leader | One mechanism gives order, locking and failover | Every ball and prediction for a match waits on one row |
| Ask the match uses fixed queries | Numbers cannot be invented | Questions outside those queries are refused |
| A repeatable simulator with six fixtures | Commentary fits a free LLM quota | Matches repeat |
| Each live ball carries the scorecard | Simple client that corrects itself | About 3 KB a ball, the first limit at scale |
| Moderation falls back to the word list | Chat survives an LLM failure | Subtle abuse can get through meanwhile |
| Only 10 innings of balls are kept | Fits a free database | A fan away for an hour cannot replay it all |
| One service for web, API and WebSocket | One thing to deploy, no cross-origin setup | They cannot be scaled separately |

## Security

- Passwords use scrypt with a salt. Log-in attempts are limited, and take the same time for an unknown email.
- The token holds only the user's id. The role is read from the database on each request. Sign-up always makes a fan. The one admin comes from environment variables.
- Push subscriptions are accepted only for known browser push services, so the server cannot be made to call other addresses.
- The database connection is encrypted, but its certificate is not verified.

## What breaks first at 100,000 fans

1. **Outgoing bandwidth.** A live ball is about 3 KB because it carries the scorecard. For 100,000 fans that is 300 MB per ball, or about 1 Gbit/s at the demo's pace. Fix first: send only the ball, let clients work out the scorecard, and turn on compression.
2. **Sockets per instance.** One event loop writes to every socket in turn. 1,000 local clients all got a ball within about 30 ms, but that says little about 100,000 real ones. Fix: run many instances behind a load balancer. The hub already supports this through Redis.
3. **A reconnect storm.** If an instance dies, its fans all come back at once. Random client delays and shared replay reads help. Fix: keep the last few hundred balls in memory or Redis, so replays never reach Postgres.
4. **Predictions.** 100,000 writes in the few seconds before an over, each touching the locked match row, would delay the next ball. Fix: queue them and check the lock by time received. The leaderboard would move to a Redis sorted set.

Bowling itself does not get harder with more fans: it is one transaction per ball.
