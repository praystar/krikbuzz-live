process.env.DATABASE_URL ??= 'postgres://postgres@127.0.0.1:5432/krik_test';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { newMatch, nextBall, current } from '../server/engine.js';
const { grounded } = await import('../server/grounding.js');
const { factsOf, keyOf, templateLine, lineOk } = await import('../server/commentary.js');
const { answer, byRules, clean } = await import('../server/ask.js');
const { listBlocks } = await import('../server/moderation.js');
const { sentences } = await import('../server/summary.js');
const { pool } = await import('../server/db.js');
after(() => pool.end());

let state = newMatch();
const feed = [];
for (let i = 0; i < 190; i++) { const s = nextBall(state, 'unit'); state = s.state; feed.push(s.ball); }
const ask = (q) => answer(clean(byRules(q, state), state), state);

test('grounding rejects numbers and players that are not in the facts', () => {
  const facts = 'Dev Pathare top-scored with 45 off 30 balls, hitting 4 fours and 2 sixes.';
  assert.ok(grounded('Dev Pathare lit it up: 45 off 30, with two sixes!', facts));
  assert.ok(!grounded('Dev Pathare made 46 off 30.', facts));
  assert.ok(!grounded('A fifty for Dev Pathare!', facts));
  assert.ok(!grounded('Kabir Sawant made 45 off 30.', facts));
  assert.ok(!grounded('See https://x.test', facts));
});

test('commentary can only claim a four, six or wicket that happened', () => {
  const f = factsOf(feed.find((b) => b.outcome === '1'));
  assert.ok(lineOk(`${f.batter} nudges it away and they jog through.`, f));
  assert.ok(!lineOk(`${f.batter} smashes it for six!`, f));
  assert.ok(!lineOk(`Gone! ${f.batter} departs.`, f));
});

test('every ball has a plain fallback line that passes its own guardrail', () => {
  for (const b of feed) assert.ok(lineOk(templateLine(factsOf(b)), factsOf(b)), templateLine(factsOf(b)));
});

test('the commentary key depends only on ball facts', () => {
  const again = nextBall(newMatch(), 'unit').ball;
  assert.equal(keyOf(factsOf(again)), keyOf(factsOf({ ...feed[0], seq: 999 })));
});

test('ask: top scorer matches a recount of the balls', () => {
  const runs = {};
  for (const b of feed) runs[b.striker] = (runs[b.striker] ?? 0) + b.batRuns;
  const [name, total] = Object.entries(runs).sort((a, b) => b[1] - a[1])[0];
  const said = ask('Who is the top scorer?');
  assert.ok(said.includes(name) && said.includes(`with ${total}.`), said);
});

test('ask: common questions are answered', () => {
  for (const q of ['what is the score', 'best bowler?', 'How many runs did Dev Pathare make', 'what is the target', 'last wicket?', 'who hit the most sixes', 'runs in over 3', 'most expensive over', 'run rate', 'who is batting now'])
    assert.ok(ask(q), q);
});

test('ask: anything the data cannot answer is refused', () => {
  for (const q of ['Who will win?', 'What is the weather?', 'How many runs did Sachin Tendulkar score?', 'top scorer in IPL history', 'Who is the captain?', 'Tell me a joke', 'What is the best score of his career?'])
    assert.equal(ask(q), null, q);
});

test('ask: a query invented by the model is refused', () => {
  for (const spec of [null, {}, { intent: 'sql' }, { intent: 'player', players: ['Virat Kohli'] }, { intent: 'team', team: 'India', metric: 'runs' }, { intent: 'top', metric: 'constructor' }, { intent: 'top', metric: 'hundreds' }])
    assert.equal(answer(clean(spec, state), state), null, JSON.stringify(spec));
});

test('chat word list catches disguises and leaves cricket talk alone', () => {
  for (const t of ['fuck off', 'F.U.C.K this', 'fuuuck', 'sh1t', 'you b!tch', 'bhenchod', 'madarchod', 'chutiya umpire', 'i will kill you']) assert.ok(listBlocks(t), t);
  for (const t of ['What a shot!', 'Drop him, worst over ever', 'He killed it 4 4 6', 'Scunthorpe', 'sixer!!!', 'class act', 'shift the field', 'need 14 off 6', '100* loading']) assert.ok(!listBlocks(t), t);
});

test('summary sentences come from the scorecard and pass the guardrail', () => {
  const { headline, facts } = sentences(state);
  assert.ok(headline.includes(`${current(state).runs}/${current(state).wickets}`));
  assert.ok(facts.length >= 3 && facts.every((f) => grounded(f, f)));
});
