// Wicket alerts by web push. A subscription lasts for the match it was made in, so nobody is
// buzzed for ever by a demo that never ends.
import * as webpush from 'web-push';
import { query, setting } from './db.js';

// Only real browser push services, or a "subscription" could make this server call any address.
const SERVICES = /^https:\/\/([\w-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;
let publicKey;

export async function initPush() {
  const keys = await setting('vapid', () => webpush.generateVAPIDKeys());
  webpush.setVapidDetails(process.env.PUSH_CONTACT || 'mailto:admin@example.com', keys.publicKey, keys.privateKey);
  publicKey = keys.publicKey;
}
export const pushKey = () => publicKey;

export async function subscribe(matchId, state, sub) {
  if (!SERVICES.test(sub?.endpoint ?? '') || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') return false;
  const lastInnings = state.innings + (state.cards.length === 1 ? 1 : 0);
  await query('insert into push_subs values ($1, $2, $3, $4) on conflict (endpoint) do update set match_id = $2, keys = $3, until_innings = $4',
    [sub.endpoint, matchId, { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, lastInnings]);
  return true;
}
export const unsubscribe = (endpoint) => query('delete from push_subs where endpoint = $1', [String(endpoint)]);

export async function pushWicket(matchId, ball) {
  await query('delete from push_subs where match_id = $1 and until_innings < $2', [matchId, ball.innings]);
  const subs = await query('select endpoint, keys from push_subs where match_id = $1', [matchId]);
  const payload = JSON.stringify({
    title: `Wicket! ${ball.batting} ${ball.score.runs}/${ball.score.wickets}`,
    body: `${ball.wicket.player} ${ball.wicket.kind}, ${ball.wicket.runs} off ${ball.wicket.balls}. Bowler: ${ball.bowler}.`,
  });
  await Promise.all(subs.map((s) => webpush.sendNotification(s, payload, { TTL: 60 }).catch((e) => {
    if (e.statusCode === 404 || e.statusCode === 410) return unsubscribe(s.endpoint); // the browser dropped it
  })));
}
