// Black-box tests of the required contract, over HTTP and WebSocket.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase, start, client, fan, listen, until, sleep } from './server.js';

let server, api, admin;
const demo = async () => (await api('GET', '/api/matches/demo')).body.match;
before(async () => {
  await freshDatabase();
  server = await start(4101);
  api = client(server.base);
  admin = (await api('POST', '/api/auth/login', { email: 'admin@test.dev', password: 'admin-pass' })).body;
});
after(() => server.stop());
const inOrder = (balls, from) => balls.every((b, i) => b.seq === from + i);

test('health', async () => assert.deepEqual((await api('GET', '/api/health')).body, { status: 'ok' }));

test('sign up, log in, and the ways they fail', async () => {
  const user = { email: 'Asha@test.dev', password: 'secret12', name: 'Asha', role: 'admin' };
  const made = await api('POST', '/api/auth/signup', user);
  assert.equal(made.status, 201);
  assert.equal(made.body.user.role, 'fan', 'a role in the request is ignored');
  assert.ok(made.body.token && !('pass' in made.body.user));
  assert.equal((await api('POST', '/api/auth/signup', user)).status, 409);
  assert.equal((await api('POST', '/api/auth/login', { ...user, email: 'asha@TEST.dev' })).status, 200);
  assert.equal((await api('POST', '/api/auth/login', { ...user, password: 'wrong-one' })).status, 401);
  assert.equal((await api('POST', '/api/auth/signup', { email: 'nope', password: 'x' })).status, 400);
  assert.equal((await api('POST', '/api/auth/login', { email: { $ne: 1 }, password: 1 })).status, 400);
});

test('the test login in the README works, and is only a fan', async () => {
  const { status, body } = await api('POST', '/api/auth/login', { email: 'fan@example.com', password: 'fan-demo-123' });
  assert.deepEqual([status, body.user.role], [200, 'fan']);
});

test('roles are enforced on the server', async () => {
  const { token } = await fan(api);
  assert.equal((await api('POST', '/api/matches/demo/simulate', {})).status, 401);
  assert.equal((await api('POST', '/api/matches/demo/simulate', {}, token)).status, 403);
  assert.equal((await api('POST', '/api/matches/demo/simulate', {}, `${token}x`)).status, 401);
  const done = await api('POST', '/api/matches/demo/simulate', { outcome: '6' }, admin.token);
  assert.equal(done.status, 200);
  assert.equal(done.body.balls[0].runs, 6);
});

test('balls since a seq, and a scoreboard that matches a recount', async () => {
  await until(async () => (await demo()).seq > 8, 'some balls');
  const { balls } = (await api('GET', '/api/matches/demo/balls?since=0')).body;
  assert.ok(inOrder(balls, 1));
  const after5 = (await api('GET', '/api/matches/demo/balls?since=5')).body.balls;
  assert.equal(after5[0].seq, 6);
  const last = balls.at(-1);
  const innings = balls.filter((b) => b.innings === last.innings);
  assert.equal(last.score.runs, innings.reduce((n, b) => n + b.runs, 0));
  const legal = innings.filter((b) => b.legal).length;
  assert.equal(last.score.overs, `${Math.floor(legal / 6)}.${legal % 6}`);
  assert.ok(balls.every((b) => b.type === 'ball' && b.commentary.length > 10));
  assert.equal((await api('GET', '/api/matches/demo/balls?since=abc')).status, 400);
  assert.equal((await api('GET', '/api/matches/nope/balls')).status, 404);
});

test('a reconnecting fan gets every missed ball, in order, before live ones', async () => {
  const first = listen(server.base, 'matchId=demo&since=0');
  await until(() => first.balls().length > 5, 'first balls');
  first.close();
  await sleep(50);
  const last = first.balls().at(-1).seq;
  await sleep(2500);
  const second = listen(server.base, `matchId=demo&since=${last}`);
  await until(() => second.balls().length > 8, 'replay and live balls');
  second.close();
  assert.ok(inOrder(second.balls(), last + 1), second.balls().map((b) => b.seq).join());
});

test('fans joining during a burst of balls miss none and see none twice', async () => {
  const from = (await demo()).seq;
  const burst = api('POST', '/api/matches/demo/simulate', { balls: 12 }, admin.token);
  const fans = [];
  for (let i = 0; i < 30; i++) { fans.push(listen(server.base, `matchId=demo&since=${from}`)); await sleep(3); }
  await burst;
  await until(() => fans.every((f) => f.balls().length >= 13), 'the burst');
  fans.forEach((f) => { f.close(); assert.ok(inOrder(f.balls(), from + 1)); });
});

test('predictions: open, one per over, locked, and scored', async () => {
  const [a, b] = [await fan(api), await fan(api)];
  // The exhibition match only moves when an admin bowls, so timing is exact here.
  const at = '/api/matches/exhibition';
  const bowl = (outcome) => api('POST', `${at}/simulate`, { outcome }, admin.token);
  const say = (who, innings, over, bucket) => api('POST', `${at}/predictions`, { innings, over, bucket }, who?.token);
  assert.equal((await say(null, 1, 1, '0-5')).status, 401);
  assert.equal((await say(a, 1, 1, '7-9')).status, 400);
  assert.equal((await say(a, 1, 1, '6-10')).status, 201);
  assert.equal((await say(a, 1, 1, '0-5')).body.code, 'duplicate');
  const racing = await Promise.all(Array.from({ length: 8 }, () => say(b, 1, 1, '11+')));
  assert.equal(racing.filter((r) => r.status === 201).length, 1, 'parallel requests cannot double up');
  const live = listen(server.base, 'matchId=exhibition');
  await until(() => live.got.length, 'the match snapshot');
  await bowl('wd');
  assert.equal((await say(await fan(api), 1, 1, '0-5')).body.code, 'locked');
  for (const o of ['1', '1', '4', '0', '0', '0']) await bowl(o); // 7 in the over
  const { body } = await api('GET', `${at}/leaderboard`);
  assert.deepEqual(body.leaderboard.map((r) => [r.userId, r.points, r.rank]), [[a.user.id, 10, 1], [b.user.id, 3, 2]]);
  const pushed = await until(() => live.got.find((m) => m.type === 'leaderboard'), 'live leaderboard');
  assert.equal(pushed.runs, 7);
  live.close();
  const mine = (await api('GET', `${at}/predictions`, null, a.token)).body.predictions;
  assert.deepEqual(mine, [{ innings: 1, over: 1, bucket: '6-10', points: 10, overRuns: 7 }]);
});

test('a prediction is never accepted after its over has started, even in a race', async () => {
  for (let round = 0; round < 6; round++) {
    const { nextOver } = (await api('GET', '/api/matches/exhibition')).body.match;
    const fans = await Promise.all(Array.from({ length: 4 }, () => fan(api)));
    const [bowled, ...said] = await Promise.all([
      api('POST', '/api/matches/exhibition/simulate', { outcome: '1' }, admin.token),
      ...fans.map((f) => api('POST', '/api/matches/exhibition/predictions', { ...nextOver, bucket: '0-5' }, f.token)),
    ]);
    assert.equal(bowled.body.balls[0].over, nextOver.over);
    assert.ok(said.every((r) => [201, 409].includes(r.status)));
    assert.equal((await api('POST', '/api/matches/exhibition/predictions', { ...nextOver, bucket: '0-5' }, (await fan(api)).token)).body.code, 'locked');
    await api('POST', '/api/matches/exhibition/simulate', { outcome: '0', balls: 5 }, admin.token);
  }
});

test('chat: live to everyone, 422 for abuse, 429 for the sixth in 10 seconds', async () => {
  const [a, b] = [await fan(api), await fan(api)];
  const live = listen(server.base, 'matchId=demo');
  await until(() => live.got.length, 'connection');
  const say = (who, text) => api('POST', '/api/matches/demo/chat', { text }, who?.token);
  assert.equal((await say(null, 'hi')).status, 401);
  assert.equal((await say(a, '   ')).status, 400);
  assert.equal((await say(a, 'What a shot!')).status, 201);
  await until(() => live.got.find((m) => m.type === 'chat' && m.message.text === 'What a shot!'), 'the chat message');
  assert.equal((await say(a, 'you are a bastard')).status, 422);
  const { messages } = (await api('GET', '/api/matches/demo/chat')).body;
  assert.ok(!messages.some((m) => m.text.includes('bastard')));
  const flood = await Promise.all(Array.from({ length: 9 }, (_, i) => say(b, `run ${i}`)));
  assert.equal(flood.filter((r) => r.status === 201).length, 5);
  assert.equal(flood.filter((r) => r.status === 429).length, 4);
  live.close();
});

test('ask: answers from the data and refuses the rest', async () => {
  const { token } = await fan(api);
  const ask = (question) => api('POST', '/api/matches/demo/ask', { question }, token);
  assert.match((await ask('Who is the top scorer?')).body.answer, /Most runs in this match: .+\d/);
  const no = (await ask('How many centuries does Virat Kohli have?')).body;
  assert.equal(no.answered, false);
  assert.ok(!/\d/.test(no.answer));
  assert.equal((await ask('')).status, 400);
});

test('bad requests get clean JSON errors', async () => {
  const res = await fetch(`${server.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
  assert.equal((await api('GET', '/api/nothing')).status, 404);
});
