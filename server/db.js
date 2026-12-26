import pg from 'pg';

const local = /@(localhost|127\.0\.0\.1|postgres)[:/]/.test(process.env.DATABASE_URL ?? '');
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  // Two instances overlap during a deploy, and Supabase's free session pooler allows 15 connections.
  max: Number(process.env.DB_POOL ?? 6),
  // Opening a connection to a database in another region takes about a second, which is enough to make
  // a ball late. So connections are opened at start (see warmUp) and kept.
  idleTimeoutMillis: 0,
  keepAlive: true,
  connectionTimeoutMillis: 8000,
  // Hosted Postgres is encrypted. Its certificate is not checked, because Supabase signs with its own CA.
  ssl: local || process.env.DB_SSL === 'off' ? false : { rejectUnauthorized: false },
});
pool.on('error', (e) => console.error('idle database client failed:', e.message)); // the pool replaces it

export const query = async (sql, params) => (await pool.query(sql, params)).rows;

/** Opens every connection in the pool, so that no fan's request or ball waits for one. */
export const warmUp = () => Promise.all(Array.from({ length: pool.options.max }, () => pool.query('select pg_sleep(0.3)')));

export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const SCHEMA = `
create table if not exists users (
  id bigint generated always as identity primary key,
  email text not null unique, name text not null, pass text not null,
  role text not null default 'fan' check (role in ('fan','admin')),
  created_at timestamptz not null default now());
create table if not exists matches (
  id text primary key, title text not null, seq int not null default 0,
  state jsonb not null, last_ball_at timestamptz);
create table if not exists balls (
  match_id text not null references matches, seq int not null, innings int not null,
  data jsonb not null, commentary text not null, commentary_source text not null, ckey text not null,
  created_at timestamptz not null default now(),
  primary key (match_id, seq));
create table if not exists predictions (
  match_id text not null references matches, user_id bigint not null references users,
  innings int not null, over int not null, bucket text not null check (bucket in ('0-5','6-10','11+')),
  points int, over_runs int, created_at timestamptz not null default now(),
  primary key (match_id, user_id, innings, over));
create index if not exists predictions_over on predictions (match_id, innings, over);
create table if not exists chat (
  id bigint generated always as identity primary key,
  match_id text not null references matches, user_id bigint not null references users,
  text text not null, status text not null default 'pending' check (status in ('pending','ok','blocked')),
  created_at timestamptz not null default now());
create index if not exists chat_match on chat (match_id, id);
create index if not exists chat_user on chat (user_id, created_at);
create table if not exists summaries (
  match_id text not null references matches, innings int not null, data jsonb not null, primary key (match_id, innings));
create table if not exists llm_cache (key text primary key, value jsonb not null);
create table if not exists push_subs (endpoint text primary key, match_id text not null, keys jsonb not null, until_innings int not null);
create table if not exists settings (key text primary key, value jsonb not null);
-- Supabase serves the public schema over its own REST API. With row level security on and no
-- policies, that API can read nothing; this server connects as the owner and is unaffected.
${['users', 'matches', 'balls', 'predictions', 'chat', 'summaries', 'llm_cache', 'push_subs', 'settings']
  .map((t) => `alter table ${t} enable row level security;`).join('\n')}`;

/** Creates tables on first boot. The advisory lock stops two instances from racing. */
export const migrate = () => transaction(async (q) => {
  await q('select pg_advisory_xact_lock(4242)');
  await q(SCHEMA);
});

/** Reads a setting, creating it once if it does not exist. */
export async function setting(key, create) {
  await query('insert into settings values ($1, $2) on conflict do nothing', [key, JSON.stringify(create())]);
  return (await query('select value from settings where key = $1', [key]))[0].value;
}
