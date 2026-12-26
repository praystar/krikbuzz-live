// The WebSocket hub: sends every ball to every connected fan, in order, with no gaps.
import { WebSocketServer } from 'ws';
import { ballsSince, getRow, matchView } from './matches.js';
import { onEvent } from './bus.js';

const MAX_BUFFER = 1_000_000; // a fan this far behind is dropped, then reconnects and replays

export function attachHub(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  const rooms = new Map(); // matchId -> { clients: Set, seq: newest seq this instance has heard }
  const loading = new Map(); // reads in progress, shared by fans who need the same thing

  const share = (key, read) => {
    if (!loading.has(key)) loading.set(key, read().finally(() => loading.delete(key)));
    return loading.get(key);
  };
  const load = (id, since) => share(`${id}:${since}`, async () => (await ballsSince(id, since)).map((b) => [b.seq, JSON.stringify(b)]));
  const row = (id) => share(id, () => getRow(id));
  const send = (ws, text) => {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFER) return ws.terminate();
    ws.send(text);
  };

  // Replays from the database until this fan has the newest ball. Live balls that arrive meanwhile are
  // not sent directly: they raise room.seq, so the loop reads them too. That is why order holds.
  async function catchUp(ws, room) {
    if (ws.busy) return;
    ws.busy = true;
    try {
      while (ws.last < room.seq && ws.readyState === ws.OPEN) {
        const balls = await load(ws.matchId, ws.last);
        if (!balls.length) break;
        for (const [seq, text] of balls) if (seq > ws.last) { ws.send(text); ws.last = seq; }
      }
    } catch (e) {
      console.error('replay failed:', e.message);
      ws.terminate(); // the client reconnects with its last seq
    } finally {
      ws.busy = false;
    }
  }

  onEvent((event) => {
    const room = rooms.get(event.matchId);
    if (!room) return;
    const text = JSON.stringify(event); // once, not once per fan
    if (event.type !== 'ball') return room.clients.forEach((ws) => send(ws, text));
    room.seq = Math.max(room.seq, event.seq);
    for (const ws of room.clients) {
      if (ws.busy || event.seq <= ws.last) continue;
      if (event.seq === ws.last + 1) { ws.last = event.seq; send(ws, text); }
      else catchUp(ws, room); // a ball went missing between instances
    }
  });

  wss.on('connection', async (ws, req) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    const params = new URL(req.url, 'http://x').searchParams;
    const id = params.get('matchId') ?? 'demo';
    const since = params.get('since');
    try {
      const match = await row(id);
      if (!match) return ws.close(4404, 'No such match');
      const room = rooms.get(id) ?? { clients: new Set(), seq: 0 };
      rooms.set(id, room);
      room.seq = Math.max(room.seq, match.seq);
      ws.matchId = id;
      // No usable "since" means live only. So does a seq well past ours, which means the database was reset.
      // A seq just past ours is fine: a shared read can be a ball behind.
      ws.last = /^\d+$/.test(since ?? '') && Number(since) <= room.seq + 5 ? Number(since) : room.seq;
      ws.on('close', () => { room.clients.delete(ws); if (!room.clients.size) rooms.delete(id); });
      if (ws.readyState !== ws.OPEN) return;
      room.clients.add(ws);
      await catchUp(ws, room);
      send(ws, JSON.stringify({ type: 'match', matchId: id, match: matchView(await row(id)) }));
    } catch (e) {
      console.error('connect failed:', e.message);
      ws.close(1011, 'Try again');
    }
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 25_000);
  return () => { clearInterval(heartbeat); for (const ws of wss.clients) ws.close(1012, 'Restarting'); wss.close(); };
}
