// AI commentary, one line per ball, written from that ball's facts and nothing else.
//
// The live feed never waits for a model. bowl() looks the line up by a hash of the ball's facts and
// falls back to a plain sentence. Because the engine is deterministic, prepare() can work out the
// coming balls and have their lines written, 20 to a request, before they are bowled. The demo cycles
// through six fixtures, so each line is paid for once: about 75 requests in all, not 33,000 a day.
import { query, pool } from './db.js';
import { publish } from './bus.js';
import { askJson, cachePut, hash, llmEnabled } from './llm.js';
import { grounded } from './grounding.js';
import { nextBall } from './engine.js';

const RESULT = { 0: 'no run', 1: '1 run', 2: '2 runs', 3: '3 runs', 4: 'four', 6: 'six', W: 'wicket', wd: 'wide', nb: 'no-ball', lb: 'leg bye' };

export const factsOf = (b) => ({
  result: RESULT[b.outcome], batter: b.striker, bowler: b.bowler, delivery: b.length, shot: b.wicket ? null : b.shot,
  dismissal: b.wicket && [b.wicket.kind, b.wicket.fielder && `by ${b.wicket.fielder}`].filter(Boolean).join(' '),
  batterScore: `${b.batter.runs} off ${b.batter.balls}`, teamScore: `${b.score.runs}/${b.score.wickets}`,
});
export const keyOf = (facts) => hash(['commentary', facts]);

export function templateLine(f) {
  const start = `${f.bowler} to ${f.batter}, ${f.delivery}`;
  if (f.dismissal) return `${start}. Wicket! ${f.dismissal[0].toUpperCase()}${f.dismissal.slice(1)}. ${f.batter} goes for ${f.batterScore}.`;
  if (f.result === 'wide' || f.result === 'no-ball') return `${start}. Called a ${f.result}.`;
  return `${start}, ${f.shot ?? 'off the pads'}. ${f.result[0].toUpperCase()}${f.result.slice(1)}.`;
}

const SYSTEM = `You are a lively cricket commentator. The user message is a JSON list of deliveries.
Write one line for each: at most 22 words, plain text, present tense, no two lines alike.
Use only that delivery's facts. Never add a number, score, name, record, crowd detail or history that is not in them.
Mention a four, a six or a wicket only if "result" says so. Copy numbers as digits.
Reply with JSON: {"lines":[{"i":0,"text":"..."}]}`;

const CLAIMS = [[/\b(four|boundary)\b/i, 'four'], [/\b(six|maximum)\b/i, 'six'], [/\b(wicket|dismissed|caught|lbw|departs)\b/i, 'wicket']];
export const lineOk = (text, facts) =>
  grounded(text, facts) && CLAIMS.every(([claim, result]) => !claim.test(text) || facts.result === result);

let preparing = false;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); });

/** Writes lines for the missed ball, the rest of this innings and all of the next. */
export async function prepare(matchId, before, seed, missed, pause = Number(process.env.LLM_PAUSE_MS ?? 20_000)) {
  if (!llmEnabled || preparing) return;
  preparing = true;
  const lock = await pool.connect().catch(() => null);
  try {
    // Only one instance prepares at a time.
    if (!lock || !(await lock.query('select pg_try_advisory_lock(4243) as ok')).rows[0].ok) return;
    let state = before;
    const facts = new Map([[keyOf(factsOf(missed)), factsOf(missed)]]);
    for (let ends = 0; ends < 2;) {
      const step = nextBall(state, seed);
      state = step.state;
      const f = factsOf(step.ball);
      facts.set(keyOf(f), f);
      if (step.ball.inningsEnd) ends++;
    }
    const have = await query('select key from llm_cache where key = any($1)', [[...facts.keys()]]);
    for (const { key } of have) facts.delete(key);
    const todo = [...facts];
    for (let i = 0; i < todo.length; i += 20) {
      if (i) await wait(pause); // stay under free-tier tokens per minute
      await writeLines(matchId, todo.slice(i, i + 20));
    }
  } catch (e) {
    console.warn('commentary paused:', e.message);
    await wait(pause);
  } finally {
    await lock?.query('select pg_advisory_unlock(4243)').catch(() => {});
    lock?.release();
    preparing = false;
  }
}

async function writeLines(matchId, batch) {
  const { lines } = await askJson(SYSTEM, batch.map(([, f], i) => ({ i, ...f })), { timeout: 45_000, maxTokens: 8000 });
  if (!Array.isArray(lines)) throw new Error('bad reply');
  for (const { i, text } of lines) {
    const [key, facts] = batch[i] ?? [];
    if (!key || !lineOk(text, facts)) continue;
    await cachePut(key, text.trim());
    // Balls bowled while this was being written get their line now.
    const late = await query(`update balls set commentary = $3, commentary_source = 'ai'
      where match_id = $1 and ckey = $2 and commentary_source = 'auto' returning seq`, [matchId, key, text.trim()]);
    for (const { seq } of late) publish({ type: 'commentary', matchId, seq, text: text.trim(), source: 'ai' });
  }
}
