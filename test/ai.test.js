// The AI features against a fake model that is sometimes right, sometimes lying, and sometimes down.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { freshDatabase, start, client, fan, listen, until, sleep } from './server.js';

let mode = 'down'; // until a test is listening, or the first lines would be written unseen
let calls = 0;
const model = http.createServer(async (req, res) => {
  calls++;
  let raw = '';
  for await (const part of req) raw += part;
  const [system, user] = JSON.parse(raw).messages.map((m) => m.content);
  const data = JSON.parse(user);
  if (mode === 'down') return res.writeHead(500).end();
  if (mode === 'slow') await sleep(4000);
  let out;
  if (Array.isArray(data)) out = { lines: data.map((d) => ({ i: d.i, text: mode === 'lying' ? `${d.batter} moves to 999!` : `AI: ${d.bowler} to ${d.batter}, now on ${d.batterScore}.` })) };
  else if (data.message) out = { block: /loser/.test(data.message) };
  else if (data.facts) out = { headline: `Done! ${data.headline}`, highlights: data.facts.slice(0, 3).map((f, i) => ({ fact: i, text: `AI: ${f}` })) };
  else out = mode === 'lying' ? { intent: 'player', players: ['Virat Kohli'], answer: 'He made 183' } : { intent: 'top', metric: 'wickets', order: 'best' };
  assert.ok(system.length > 50);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
});

let server, api, user, admin;
before(async () => {
  await freshDatabase();
  await new Promise((r) => { model.listen(4199, r); });
  server = await start(4121, { LLM_API_KEY: 'test', LLM_BASE_URL: 'http://127.0.0.1:4199', LLM_MODELS: 'fake', LLM_PAUSE_MS: 150 });
  api = client(server.base);
  user = await fan(api);
  admin = (await api('POST', '/api/auth/login', { email: 'admin@test.dev', password: 'admin-pass' })).body;
});
after(async () => { await server.stop(); model.close(); });
const ask = async (question) => (await api('POST', '/api/matches/demo/ask', { question }, user.token)).body;

test('commentary: the first line is upgraded in place, later balls arrive with theirs', async () => {
  const live = listen(server.base, 'matchId=demo&since=0');
  await until(() => live.balls().length, 'a ball');
  assert.equal(live.balls()[0].commentarySource, 'auto', 'with the model down, balls still have a line');
  mode = 'good';
  await until(() => live.got.find((m) => m.type === 'commentary' && m.text.startsWith('AI:')), 'an upgraded line');
  await until(() => live.balls().filter((b) => b.commentarySource === 'ai').length > 3, 'balls that arrive with AI lines');
  live.close();
});

test('ask: the model picks the query, the stored data gives the answer', async () => {
  const reply = await ask('best with the ball so far, please');
  assert.equal(reply.via, 'ai');
  assert.match(reply.answer, /wickets/i);
});

test('ask: a lying model cannot get a number into an answer', async () => {
  mode = 'lying';
  const reply = await ask('how is Kohli doing');
  assert.equal(reply.answered, false);
  assert.ok(!reply.answer.includes('183'));
  mode = 'good';
});

test('ask: with the model down, common questions still work', async () => {
  mode = 'down';
  const reply = await ask('Who is the top scorer?');
  assert.equal(reply.via, 'rules');
  assert.match(reply.answer, /Most runs/);
  mode = 'good';
});

test('chat: the model catches what the word list misses', async () => {
  const say = (text) => api('POST', '/api/matches/demo/chat', { text }, user.token);
  assert.equal((await say('you absolute loser')).status, 422);
  assert.equal((await say('great over')).status, 201);
});

test('innings summary: three highlights, sent live', async () => {
  const live = listen(server.base, 'matchId=exhibition');
  await until(() => live.got.length, 'connection');
  for (let i = 0; i < 2; i++) await api('POST', '/api/matches/exhibition/simulate', { outcome: i ? 'W' : '4', balls: i ? 10 : 7 }, admin.token);
  const { data } = await until(() => live.got.find((m) => m.type === 'summary'), 'the summary');
  live.close();
  assert.equal(data.highlights.length, 3);
  assert.equal(data.source, 'ai');
  assert.equal((await api('GET', '/api/matches/exhibition/summaries')).body.summaries.length, 1);
});

test('a slow or lying model never delays a ball or puts a false line on it', async () => {
  mode = 'slow';
  const t = Date.now();
  await api('POST', '/api/matches/exhibition/simulate', { outcome: '6' }, admin.token);
  assert.ok(Date.now() - t < 1000);
  mode = 'lying';
  const { balls } = (await api('GET', '/api/matches/demo/balls?since=0')).body;
  assert.ok(balls.every((b) => !b.commentary.includes('999')));
  assert.ok(calls > 0);
});
