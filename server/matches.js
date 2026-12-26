// Everything that reads or changes a match in the database.
import { query, transaction } from './db.js';
import { publish, onEvent } from './bus.js';
import { newMatch, nextBall, publicMatch, isOpen, points } from './engine.js';
import { factsOf, keyOf, templateLine } from './commentary.js';

export const SEED = process.env.SIM_SEED ?? 'demo';
const KEEP_INNINGS = 10; // the demo never ends, so older innings are deleted

export async function seedMatches() {
  for (const [id, title, fixture] of [['demo', 'Demo match', 0], ['exhibition', 'Exhibition match', 2]])
    await query('insert into matches (id, title, state) values ($1, $2, $3) on conflict do nothing', [id, title, newMatch(1, fixture)]);
}

export const matchView = (m) => ({
  id: m.id, title: m.title, status: m.last_ball_at ? 'live' : 'upcoming', seq: m.seq, lastBallAt: m.last_ball_at, ...publicMatch(m.state),
});
export const listMatches = async () => (await query("select * from matches order by id <> 'demo', id")).map(matchView);
export const getRow = async (id) => (await query('select * from matches where id = $1', [id]))[0];
export const getMatch = async (id) => { const m = await getRow(id); return m && matchView(m); };

const wire = (r) => ({ matchId: r.match_id, seq: r.seq, ...r.data, commentary: r.commentary, commentarySource: r.commentary_source });
export const ballsSince = async (id, since) =>
  (await query('select * from balls where match_id = $1 and seq > $2 order by seq', [id, since])).map(wire);

const latest = new Map(); // match -> { seq, state } after the last ball bowled here

/**
 * Bowls one ball. The row lock on the match is what keeps this correct:
 *  - seq has no gaps or repeats, even if two instances call this together;
 *  - minGapMs is checked under the lock, so only one instance bowls each demo ball;
 *  - predictions share the lock (see predict), so an over cannot start halfway through one.
 * The ball is announced only after it is committed.
 */
export async function bowl(id, { outcome, minGapMs = 0 } = {}) {
  const done = await transaction(async (q) => {
    const [m] = await q(
      `select seq, clock_timestamp() as now, coalesce(extract(epoch from clock_timestamp() - last_ball_at) * 1000, 1e9)::float8 as gap
       from matches where id = $1 for update`, [id]);
    if (!m || m.gap < minGapMs) return null;
    // Reading the state back for every ball costs over 2 GB a month, much of a free database's
    // allowance, so reuse our copy unless another instance has bowled since.
    const copy = latest.get(id);
    const before = copy?.seq === m.seq ? copy.state : (await q('select state from matches where id = $1', [id]))[0].state;
    const { state, ball } = nextBall(before, SEED, outcome);
    ball.at = new Date().toISOString();
    const facts = factsOf(ball);
    const key = keyOf(facts);
    const [cached] = await q('select value from llm_cache where key = $1', [key]);
    const row = { match_id: id, seq: m.seq + 1, data: ball, commentary: cached?.value ?? templateLine(facts), commentary_source: cached ? 'ai' : 'auto' };
    await q('insert into balls values ($1, $2, $3, $4, $5, $6, $7)', [id, row.seq, ball.innings, ball, row.commentary, row.commentary_source, key]);
    await q('update matches set state = $2, seq = seq + 1, last_ball_at = $3 where id = $1', [id, state, m.now]);
    let scored = false;
    if (ball.overEnd) scored = await scoreOver(q, id, ball);
    if (ball.inningsEnd) await q('delete from balls where match_id = $1 and innings <= $2', [id, ball.innings - KEEP_INNINGS]);
    return { state, ball: wire(row), scored };
  });
  if (!done) return null;
  latest.set(id, { seq: done.ball.seq, state: done.state });
  publish({ ...done.ball, match: publicMatch(done.state) });
  if (done.scored) publish({ type: 'leaderboard', matchId: id, innings: done.ball.innings, over: done.ball.over, runs: done.ball.overRuns, leaderboard: await leaderboard(id) });
  return done;
}

/** Runs in the same transaction as the ball that ends the over, so points can't be lost or doubled. */
async function scoreOver(q, id, { innings, over, overRuns, inningsEnd }) {
  const open = await q('select user_id, bucket from predictions where match_id = $1 and innings = $2 and over = $3 and points is null', [id, innings, over]);
  for (const bucket of new Set(open.map((p) => p.bucket)))
    await q('update predictions set points = $5, over_runs = $6 where match_id = $1 and innings = $2 and over = $3 and bucket = $4 and points is null',
      [id, innings, over, bucket, points(bucket, overRuns), overRuns]);
  // An innings can end early. Predictions for overs that were never bowled score nothing.
  if (inningsEnd) await q('update predictions set points = 0 where match_id = $1 and innings = $2 and points is null', [id, innings]);
  return open.length > 0;
}

/** Returns 'ok', 'locked' or 'duplicate'. */
export const predict = (id, userId, { innings, over, bucket }) => transaction(async (q) => {
  // "for share" waits for a ball in progress and holds off the next one until this commits.
  const [m] = await q('select state from matches where id = $1 for share', [id]);
  if (!isOpen(m.state, innings, over)) return 'locked';
  const rows = await q('insert into predictions (match_id, user_id, innings, over, bucket) values ($1, $2, $3, $4, $5) on conflict do nothing returning 1',
    [id, userId, innings, over, bucket]);
  return rows.length ? 'ok' : 'duplicate';
});

export const myPredictions = (id, userId) =>
  query('select innings, over, bucket, points, over_runs as "overRuns" from predictions where match_id = $1 and user_id = $2 order by created_at desc limit 20', [id, userId]);

export const leaderboard = (id) => query(
  `select rank() over (order by sum(p.points) desc)::int as rank, u.id::text as "userId", u.name, sum(p.points)::int as points,
          count(*)::int as predictions, count(*) filter (where p.points = 10)::int as exact
   from predictions p join users u on u.id = p.user_id
   where p.match_id = $1 and p.points is not null
   group by u.id order by points desc, exact desc, min(p.created_at) limit 50`, [id]);

export const summaries = (id) => query('select innings, data from summaries where match_id = $1 order by innings desc limit 6', [id]);

/**
 * Keeps the demo match moving. Safe to run on every instance: minGapMs lets only one of them bowl.
 * Time runs from the start of one ball to the start of the next, so a slow database does not slow the match.
 */
export function runDemo(onBall, gap = Number(process.env.BALL_MS ?? 2400)) {
  let busy = false;
  let last = 0;
  // A ball bowled by another instance: wait our turn instead of asking the database again and again.
  onEvent((e) => { if (e.type === 'ball' && e.matchId === 'demo' && latest.get('demo')?.seq !== e.seq) last = Math.max(last, Date.parse(e.at)); });
  const timer = setInterval(async () => {
    const now = Date.now();
    if (busy || now - last < gap) return;
    busy = true;
    try {
      // The check under the lock is a little shorter than the gap, to allow for network jitter.
      const done = await bowl('demo', { minGapMs: gap * 0.9 });
      last = done ? now : Date.now() - gap + 300;
      if (done) onBall(done);
    } catch (e) {
      console.error('demo ball failed, retrying:', e.message);
      last = Date.now() - gap + 300;
    } finally {
      busy = false;
    }
  }, 50);
  return () => clearInterval(timer);
}
