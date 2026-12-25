import { query, transaction } from './db.js';
import { publish } from './bus.js';
import { isAbusive } from './moderation.js';

const LIMIT = 5;
const WINDOW = '10 seconds';

/** Posts a message. Returns 'limited', 'blocked' or the message. */
export async function post(matchId, user, text) {
  // Counted in the database under a per-user lock, so two instances or parallel requests can't beat the
  // limit. Blocked messages count too.
  const id = await transaction(async (q) => {
    await q('select pg_advisory_xact_lock(7, $1::int)', [user.id]);
    const [{ n }] = await q(`select count(*)::int as n from chat where user_id = $1 and created_at > clock_timestamp() - interval '${WINDOW}'`, [user.id]);
    if (n >= LIMIT) return null;
    return (await q('insert into chat (match_id, user_id, text, created_at) values ($1, $2, $3, clock_timestamp()) returning id', [matchId, user.id, text]))[0].id;
  });
  if (!id) return 'limited';
  const blocked = await isAbusive(text);
  const [row] = await query('update chat set status = $2 where id = $1 returning created_at', [id, blocked ? 'blocked' : 'ok']);
  if (blocked) return 'blocked';
  const message = { id: String(id), userId: user.id, name: user.name, text, at: row.created_at };
  publish({ type: 'chat', matchId, message });
  return message;
}

export const recent = async (matchId) => (await query(
  `select c.id::text, u.id::text as "userId", u.name, c.text, c.created_at as at
   from chat c join users u on u.id = c.user_id where c.match_id = $1 and c.status = 'ok' order by c.id desc limit 50`, [matchId])).reverse();
