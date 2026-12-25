// Load check: N fans on one match. Every ball must reach every fan, in order, within a second.
// Usage: BASE_URL=https://your-app CLIENTS=50 SECONDS=30 npm run load
const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const CLIENTS = Number(process.env.CLIENTS ?? 50);
const SECONDS = Number(process.env.SECONDS ?? 30);
const url = (since) => `${BASE.replace('http', 'ws')}/ws?matchId=demo&since=${since}`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const { match } = await (await fetch(`${BASE}/api/matches/demo`)).json();
const fans = await Promise.all(Array.from({ length: CLIENTS }, () => new Promise((resolve, reject) => {
  const fan = { seen: new Map(), order: [] };
  const ws = new WebSocket(url(match.seq));
  ws.onopen = () => resolve(fan);
  ws.onerror = () => reject(new Error('could not connect'));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'ball') { fan.seen.set(m.seq, { at: Date.now(), sent: Date.parse(m.at) }); fan.order.push(m.seq); }
  };
})));
const ready = Date.now();
console.log(`${CLIENTS} fans connected`);
await sleep(SECONDS * 1000);

const newest = Math.min(...fans.map((f) => f.order.at(-1) ?? 0));
let missing = 0;
const spreads = [], delays = [], gaps = [];
let before;
for (let seq = match.seq + 1; seq <= newest; seq++) {
  const got = fans.map((f) => f.seen.get(seq));
  missing += got.filter((g) => !g).length;
  const at = got.filter(Boolean).map((g) => g.at);
  if (got[0]?.sent < ready) continue; // replayed, not live
  spreads.push(Math.max(...at) - Math.min(...at));
  delays.push(Math.max(...at) - got[0].sent);
  if (before) gaps.push(got[0].sent - before);
  before = got[0].sent;
}
const disordered = fans.filter((f) => f.order.some((s, i) => i && s !== f.order[i - 1] + 1)).length;
const max = (list) => Math.max(0, ...list);
console.log({ balls: spreads.length, missing, disordered, 'slowest fan after server time, ms': max(delays), 'first to last fan, ms': max(spreads), 'longest wait between balls, ms': max(gaps) });
const ok = spreads.length > 0 && !missing && !disordered && max(spreads) < 1000 && max(gaps) < 3000;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
