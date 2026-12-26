import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import compression from 'compression';
import { migrate, pool, warmUp } from './db.js';
import { connectBus } from './bus.js';
import { requireUser, signup, login, seedUser } from './auth.js';
import * as matches from './matches.js';
import * as chat from './chat.js';
import { attachHub } from './hub.js';
import { askMatch } from './ask.js';
import { prepare } from './commentary.js';
import { summarise } from './summary.js';
import { initPush, pushKey, pushWicket, subscribe, unsubscribe } from './push.js';
import { BUCKETS, OUTCOMES, OVERS } from './engine.js';

await migrate();
await warmUp();
await matches.seedMatches();
await seedUser('fan@example.com', 'fan-demo-123', 'Test Fan', 'fan'); // public on purpose: see the README
await seedUser(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, 'Admin', 'admin');
await initPush();
await connectBus(process.env.REDIS_URL);

const app = express();
app.set('trust proxy', 1); // one proxy in front (Render), so req.ip is the caller
app.disable('x-powered-by');
app.use(compression());
app.use(express.json({ limit: '10kb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'",
  });
  next();
});

/** A per-instance limit on costly or guessable routes. Chat has its own exact limit in the database. */
function limit(max, seconds, key = (req) => req.ip) {
  let hits = new Map();
  setInterval(() => { hits = new Map(); }, seconds * 1000).unref();
  return (req, res, next) => {
    const k = key(req);
    hits.set(k, (hits.get(k) ?? 0) + 1);
    if (hits.get(k) > max) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again' });
    next();
  };
}
const bad = (res, error, status = 400) => res.status(status).json({ error });
const str = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.length <= max;

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

app.post('/api/auth/signup', limit(300, 3600), async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (!str(email, 3, 200) || !/^[^\s@]+@[^\s@]+$/.test(email)) return bad(res, 'Enter a valid email address');
  if (!str(password, 6, 200)) return bad(res, 'Use a password of at least 6 characters');
  if (!str(name, 1, 40)) return bad(res, 'Enter a name of up to 40 characters');
  const session = await signup({ email, password, name: name.trim() });
  return session ? res.status(201).json(session) : bad(res, 'That email already has an account. Log in instead', 409);
});
app.post('/api/auth/login', limit(20, 60, (req) => `${req.ip} ${req.body?.email}`), async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!str(email, 1, 200) || !str(password, 1, 200)) return bad(res, 'Enter your email and password');
  const session = await login({ email, password });
  return session ? res.json(session) : bad(res, 'Wrong email or password', 401);
});
app.get('/api/auth/me', requireUser(), (req, res) => res.json({ user: req.user }));

app.param('id', async (req, res, next, id) => {
  req.match = await matches.getRow(id);
  return req.match ? next() : bad(res, 'No such match', 404);
});

app.get('/api/matches', async (req, res) => res.json({ matches: await matches.listMatches() }));
app.get('/api/matches/:id', async (req, res) => res.json({ match: await matches.getMatch(req.params.id) }));
app.get('/api/matches/:id/balls', async (req, res) => {
  const since = req.query.since ?? '0';
  if (!/^\d{1,9}$/.test(since)) return bad(res, '"since" must be a whole number, 0 or more');
  res.json({ balls: await matches.ballsSince(req.params.id, Number(since)) });
});
app.get('/api/matches/:id/summaries', async (req, res) => res.json({ summaries: await matches.summaries(req.params.id) }));

app.get('/api/matches/:id/leaderboard', async (req, res) => res.json({ leaderboard: await matches.leaderboard(req.params.id) }));
app.get('/api/matches/:id/predictions', requireUser(), async (req, res) => res.json({ predictions: await matches.myPredictions(req.params.id, req.user.id) }));
app.post('/api/matches/:id/predictions', requireUser(), async (req, res) => {
  const { innings, over, bucket } = req.body ?? {};
  if (!Number.isInteger(innings) || !Number.isInteger(over) || over < 1 || over > OVERS) return bad(res, `"innings" and "over" must be whole numbers, over 1 to ${OVERS}`);
  if (!BUCKETS.includes(bucket)) return bad(res, `"bucket" must be one of ${BUCKETS.join(', ')}`);
  const result = await matches.predict(req.params.id, req.user.id, { innings, over, bucket });
  if (result === 'locked') return res.status(409).json({ error: `Over ${over} is locked`, code: 'locked' });
  if (result === 'duplicate') return res.status(409).json({ error: `You have already predicted over ${over}`, code: 'duplicate' });
  res.status(201).json({ prediction: { innings, over, bucket, points: null } });
});

app.get('/api/matches/:id/chat', async (req, res) => res.json({ messages: await chat.recent(req.params.id) }));
app.post('/api/matches/:id/chat', requireUser(), async (req, res) => {
  if (!str(req.body?.text, 1, 300)) return bad(res, 'Write a message of up to 300 characters');
  const result = await chat.post(req.params.id, req.user, req.body.text.trim());
  if (result === 'limited') return res.set('Retry-After', '10').status(429).json({ error: 'You can send 5 messages every 10 seconds. Wait a moment' });
  if (result === 'blocked') return bad(res, 'That message breaks the chat rules, so it was not posted', 422);
  res.status(201).json({ message: result });
});

app.post('/api/matches/:id/ask', requireUser(), limit(20, 60, (req) => req.user.id), async (req, res) => {
  if (!str(req.body?.question, 1, 300)) return bad(res, 'Ask a question of up to 300 characters');
  res.json({ ...(await askMatch(req.body.question.trim(), req.match.state)), asOfSeq: req.match.seq });
});

app.post('/api/matches/:id/simulate', requireUser('admin'), limit(60, 60, (req) => req.user.id), async (req, res) => {
  const { outcome, balls = 1 } = req.body ?? {};
  if (outcome !== undefined && !OUTCOMES.includes(String(outcome))) return bad(res, `"outcome" must be one of ${OUTCOMES.join(', ')}`);
  if (!Number.isInteger(balls) || balls < 1 || balls > 12) return bad(res, '"balls" must be 1 to 12');
  const bowled = [];
  for (let i = 0; i < balls; i++) {
    const done = await matches.bowl(req.params.id, { outcome: outcome === undefined ? undefined : String(outcome) });
    afterBall(req.params.id, done);
    bowled.push(done.ball);
  }
  res.json({ balls: bowled });
});

app.get('/api/push/key', (req, res) => res.json({ key: pushKey() }));
app.post('/api/matches/:id/push', limit(30, 60), async (req, res) =>
  (await subscribe(req.params.id, req.match.state, req.body)) ? res.status(201).json({ ok: true }) : bad(res, 'That is not a valid push subscription'));
app.delete('/api/push', limit(30, 60), async (req, res) => { await unsubscribe(req.body?.endpoint); res.json({ ok: true }); });

app.use('/api', (req, res) => bad(res, 'Not found', 404));

const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
app.use(express.static(dist, { setHeaders: (res, path) => res.set('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache') }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status >= 400 && err.status < 500) return bad(res, 'The request body is not valid JSON or is too large', err.status);
  console.error(err);
  bad(res, 'Something went wrong on our side. Try again', 500);
});

/** Slow work that follows a ball. None of it is awaited, so the feed never waits for it. */
function afterBall(matchId, { state, ball }) {
  const log = (e) => console.error('after ball:', e.message);
  if (ball.commentarySource !== 'ai') prepare(matchId, state, matches.SEED, ball).catch(log);
  if (ball.wicket) pushWicket(matchId, ball).catch(log);
  if (ball.inningsEnd) summarise(matchId, state).catch(log);
}

const server = http.createServer(app);
const closeHub = attachHub(server);
const stopDemo = process.env.DEMO === 'off' ? () => {} : matches.runDemo((done) => afterBall('demo', done));
server.listen(process.env.PORT ?? 3000, () => console.log(`Krikbuzz Live on port ${server.address().port}`));

for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  stopDemo();
  closeHub();
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
});
