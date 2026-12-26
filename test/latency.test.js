// The first live deployment had 180 ms between the app and its database, and balls slipped to 3.5 s apart.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase, start, listen, until, client, sleep } from './server.js';
import { slowLink } from './slow-link.js';

const direct = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/krik_test');
let link, server;
before(async () => {
  await freshDatabase();
  link = await slowLink(4198, { host: direct.hostname, port: Number(direct.port) }, 90, 700);
  const slow = new URL(direct);
  slow.port = 4198;
  server = await start(4131, { DATABASE_URL: slow.href, BALL_MS: undefined });
});
after(async () => { await server.stop(); link.close(); });

test('with a distant database, balls still come at least every 3 seconds', async () => {
  const live = listen(server.base, 'matchId=demo&since=0');
  await until(() => live.balls().length >= 8, 'eight balls', 30_000);
  live.close();
  const heard = live.balls().slice(1).map((b) => b.heardAt); // the first may be a replay
  const gaps = heard.slice(1).map((t, i) => t - heard[i]);
  assert.ok(Math.max(...gaps) < 3000, gaps.join());
});

test('no database connection is opened in the middle of a match', async () => {
  // Opening one takes about a second here, and made one live ball in seventeen late.
  let opened = 0;
  link.on('connection', () => opened++);
  const api = client(server.base);
  await sleep(11_000); // long enough for the pool to drop idle connections, if it did that
  for (const end = Date.now() + 4000; Date.now() < end;) await Promise.all([api('GET', '/api/matches'), api('GET', '/api/matches/demo/chat')]);
  assert.equal(opened, 0);
});

test('with a distant database, 50 fans connect together quickly', async () => {
  const t = Date.now();
  const fans = Array.from({ length: 50 }, () => listen(server.base, 'matchId=demo'));
  await until(() => fans.every((f) => f.got.length), 'every fan to get the match');
  fans.forEach((f) => f.close());
  assert.ok(Date.now() - t < 2500, `${Date.now() - t} ms`);
});
