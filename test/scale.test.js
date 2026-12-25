// Two instances, one Postgres, one Redis: fans on either must see one identical feed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase, start, client, fan, listen, until } from './server.js';

const REDIS_URL = process.env.TEST_REDIS_URL;
const options = { skip: !REDIS_URL && 'set TEST_REDIS_URL to run' };
let a, b;
before(async () => {
  if (!REDIS_URL) return;
  await freshDatabase();
  [a, b] = await Promise.all([start(4111, { REDIS_URL }), start(4112, { REDIS_URL })]);
});
after(() => Promise.all([a?.stop(), b?.stop()]));

test('both instances run the demo, but each ball is bowled once and reaches both', options, async () => {
  const fans = [listen(a.base, 'matchId=demo&since=0'), listen(b.base, 'matchId=demo&since=0')];
  await until(() => fans.every((f) => f.balls().length > 12), 'balls on both', 15_000);
  fans.forEach((f) => f.close());
  const [x, y] = fans.map((f) => f.balls().slice(0, 12));
  assert.deepEqual(x.map((m) => m.seq), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual(x.map((m) => [m.seq, m.score]), y.map((m) => [m.seq, m.score]));
  const gaps = x.slice(1).map((m, i) => Date.parse(m.at) - Date.parse(x[i].at));
  assert.ok(Math.min(...gaps) >= 600, `the two never bowl at double speed: ${gaps}`);
});

test('chat crosses instances, and the rate limit counts across them', options, async () => {
  const [apiA, apiB] = [client(a.base), client(b.base)];
  const { token } = await fan(apiA);
  const live = listen(b.base, 'matchId=demo');
  await until(() => live.got.length, 'connection');
  const sent = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? apiA : apiB)('POST', '/api/matches/demo/chat', { text: `hello ${i}` }, token)));
  assert.equal(sent.filter((r) => r.status === 201).length, 5);
  await until(() => live.got.filter((m) => m.type === 'chat').length === 5, 'all five messages');
  live.close();
});

test('when one instance stops, the other keeps the match going with no gap', options, async () => {
  const live = listen(b.base, 'matchId=demo&since=0');
  await a.stop();
  a = null;
  const from = await until(() => live.balls().at(-1)?.seq, 'a ball');
  await until(() => live.balls().at(-1).seq > from + 5, 'balls from the survivor', 10_000);
  live.close();
  assert.ok(live.balls().every((m, i) => m.seq === i + 1));
});
