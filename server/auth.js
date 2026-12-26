import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { query } from './db.js';

const derive = promisify(scrypt);
const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) throw new Error('Set JWT_SECRET to a random string of 16 or more characters');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt, 64)).toString('hex')}`;
}
export async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return timingSafeEqual(hash, await derive(password, salt, 64));
}
// Checked when the email is unknown, so both failures take the same time.
const DUMMY = await hashPassword(randomBytes(16).toString('hex'));

const publicUser = ({ id, email, name, role }) => ({ id: String(id), email, name, role });
const session = (u) => ({ token: jwt.sign({}, SECRET, { subject: String(u.id), expiresIn: '7d' }), user: publicUser(u) });

/** Returns null if the email is taken. Always a fan: any role in the request is ignored. */
export async function signup({ email, password, name }) {
  const [u] = await query('insert into users (email, name, pass) values ($1, $2, $3) on conflict do nothing returning *',
    [email.toLowerCase(), name, await hashPassword(password)]);
  return u && session(u);
}
export async function login({ email, password }) {
  const [u] = await query('select * from users where email = $1', [email.toLowerCase()]);
  const ok = await checkPassword(password, u?.pass ?? DUMMY);
  return u && ok ? session(u) : null;
}
/** Creates or resets a known account at boot: the admin, and the public test fan in the README. */
export async function seedUser(email, password, name, role) {
  if (!email || !password) return;
  await query(`insert into users (email, name, pass, role) values ($1, $2, $3, $4)
    on conflict (email) do update set role = excluded.role, pass = excluded.pass`, [email.toLowerCase(), name, await hashPassword(password), role]);
}

/** Middleware. The role is read from the database each time, never trusted from the token. */
export const requireUser = (role) => async (req, res, next) => {
  let id;
  try {
    id = jwt.verify((req.headers.authorization ?? '').replace(/^Bearer /i, ''), SECRET, { algorithms: ['HS256'] }).sub;
  } catch {
    return res.status(401).json({ error: 'Log in to do that' });
  }
  const [u] = await query('select * from users where id = $1', [id]);
  if (!u) return res.status(401).json({ error: 'Log in to do that' });
  if (role && u.role !== role) return res.status(403).json({ error: `Only an ${role} can do that` });
  req.user = publicUser(u);
  next();
};
