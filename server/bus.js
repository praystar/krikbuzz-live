// Carries events between instances. With REDIS_URL every event goes through Redis, so all
// instances (this one included) hear it. Without it, events stay inside this process.
import { EventEmitter } from 'node:events';
import { createClient } from 'redis';

const CHANNEL = 'krik';
const local = new EventEmitter();
let redis;

export async function connectBus(url) {
  if (!url) return;
  redis = createClient({ url });
  const sub = redis.duplicate();
  for (const c of [redis, sub]) c.on('error', (e) => console.error('redis:', e.message));
  await Promise.all([redis.connect(), sub.connect()]);
  await sub.subscribe(CHANNEL, (m) => local.emit('event', JSON.parse(m)));
}

export const onEvent = (fn) => local.on('event', fn);

export function publish(event) {
  if (!redis?.isReady) return void local.emit('event', event);
  redis.publish(CHANNEL, JSON.stringify(event)).catch(() => local.emit('event', event));
}
