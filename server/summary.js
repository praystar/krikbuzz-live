// The AI innings summary. Code writes true sentences; the model picks three and rewrites them.
// Each rewrite is checked against its own sentence, so a real number can't be pinned on the wrong player.
import { query } from './db.js';
import { publish } from './bus.js';
import { askJson, cacheGet, cachePut, hash } from './llm.js';
import { grounded } from './grounding.js';
import { publicMatch } from './engine.js';

export function sentences(state) {
  const m = publicMatch(state);
  const c = m.scorecard.at(-1);
  const bat = [...c.batters].sort((a, b) => b.runs - a.runs);
  const bowl = [...c.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
  const over = c.overRuns.reduce((best, runs, i) => (runs > best.runs ? { runs, n: i + 1 } : best), { runs: -1 });
  const hitter = [...c.batters].sort((a, b) => b.sixes - a.sixes)[0];
  const start = c.overRuns.slice(0, 6).reduce((a, b) => a + b, 0);
  return {
    headline: `${c.batting} made ${c.runs}/${c.wickets} in ${c.overs} overs.${m.result ? ` ${m.result}.` : ''}`,
    facts: [
      `${bat[0].name} top-scored with ${bat[0].runs} off ${bat[0].balls} balls, hitting ${bat[0].fours} fours and ${bat[0].sixes} sixes.`,
      `${bowl[0].name} was the pick of the ${c.bowling} bowlers with ${bowl[0].wickets}/${bowl[0].runs} in ${bowl[0].overs} overs.`,
      `The biggest over was over ${over.n}, which went for ${over.runs} runs.`,
      bat[1] && `${bat[1].name} added ${bat[1].runs} off ${bat[1].balls} balls.`,
      hitter.sixes > 0 && hitter !== bat[0] && `${hitter.name} hit ${hitter.sixes} sixes.`,
      c.overRuns.length >= 6 && `${c.batting} scored ${start} runs in the first 6 overs.`,
      `${c.bowling} gave away ${c.extras} extras.`,
    ].filter(Boolean),
  };
}

const SYSTEM = `You write the innings summary for a live cricket app. You get a headline and numbered facts.
Reply with JSON: {"headline":"...","highlights":[{"fact":0,"text":"..."},{"fact":1,"text":"..."},{"fact":2,"text":"..."}]}
Rewrite the headline in one lively sentence. Pick the 3 most interesting facts and rewrite each in one lively sentence of at most 25 words.
Each sentence may use only the names and numbers in its own fact, as digits. Add nothing else.`;

export async function summarise(matchId, state) {
  const { headline, facts } = sentences(state);
  const key = hash(['summary', headline, facts]);
  let data = await cacheGet(key);
  if (!data) {
    data = { headline, highlights: facts.slice(0, 3), source: 'auto' };
    try {
      const ai = await askJson(SYSTEM, { headline, facts }, { timeout: 20_000, maxTokens: 3000 });
      const good = (ai.highlights ?? []).filter((h, i, all) => facts[h.fact] && grounded(h.text, facts[h.fact]) && all.findIndex((x) => x.fact === h.fact) === i);
      if (good.length >= 3) {
        data = { headline: grounded(ai.headline, headline) ? ai.headline : headline, highlights: good.slice(0, 3).map((h) => h.text), source: 'ai' };
        await cachePut(key, data);
      }
    } catch (e) {
      console.warn('summary written without AI:', e.message);
    }
  }
  await query('insert into summaries values ($1, $2, $3) on conflict do nothing', [matchId, state.innings, data]);
  await query('delete from summaries where match_id = $1 and innings < $2', [matchId, state.innings - 20]);
  publish({ type: 'summary', matchId, innings: state.innings, data });
}
