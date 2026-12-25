// Starts real server processes for the tests, against a real Postgres.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import pg from 'pg';

const ROOT = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/krik_test';

export async function freshDatabase() {
  if (!/test/.test(new URL(ROOT).pathname)) throw new Error('TEST_DATABASE_URL must name a database with "test" in it: it is wiped');
  const c = new pg.Client(ROOT);
  await c.connect();
  await c.query('drop schema public cascade; create schema public');
  await c.end();
}
export async function start(port, env = {}) {
  const child = spawn(process.execPath, ['server/index.js'], {
    env: { PATH: process.env.PATH, DATABASE_URL: ROOT, PORT: port, JWT_SECRET: 'test-secret-test-secret', ADMIN_EMAIL: 'admin@test.dev', ADMIN_PASSWORD: 'admin-pass', BALL_MS: 700, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('server did not start'); })]);
  return { base: `http://127.0.0.1:${port}`, stop: async () => { child.kill('SIGTERM'); await once(child, 'exit'); } };
}
export const client = (base) => async (method, path, body, token) => {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
let n = 0;
export async function fan(api) {
  const { body } = await api('POST', '/api/auth/signup', { email: `fan${Date.now()}-${n++}@test.dev`, password: 'secret12', name: `Fan ${n}` });
  return body;
}
/** Collects messages from a WebSocket. */
export function listen(base, query) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?${query}`);
  const got = [];
  ws.onmessage = (m) => got.push({ ...JSON.parse(m.data), heardAt: Date.now() });
  return { ws, got, balls: () => got.filter((m) => m.type === 'ball'), close: () => ws.close() };
}
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
export async function until(check, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = await check(); if (v) return v; }
  throw new Error(`timed out waiting for ${what}`);
}
