// Follows one match. Keeps the last seq it has shown, and after any break reconnects with it,
// so the server replays exactly the balls that were missed.
import { useEffect, useReducer, useState } from 'react';
import { api, store } from './api.js';

const KEEP = 250; // balls held for the feed

function reduce(s, m) {
  switch (m.type) {
    case 'reset': return m.state;
    case 'match': return m.match.seq < (s.balls[0]?.seq ?? 0) ? s : { ...s, match: m.match, savedAt: Date.now() };
    case 'ball': {
      if (m.seq <= (s.balls[0]?.seq ?? 0)) return s; // already shown
      const { match, ...ball } = m;
      return { ...s, balls: [ball, ...s.balls].slice(0, KEEP), match: match ? { ...s.match, ...match, seq: m.seq, status: 'live' } : s.match, savedAt: Date.now() };
    }
    case 'commentary': return { ...s, balls: s.balls.map((b) => (b.seq === m.seq ? { ...b, commentary: m.text, commentarySource: m.source } : b)) };
    case 'chat': return s.chat.some((c) => c.id === m.message.id) ? s : { ...s, chat: [...s.chat, m.message].slice(-100) };
    case 'chats': return { ...s, chat: m.messages };
    case 'leaderboard': return { ...s, leaderboard: m.leaderboard, scoredOver: `${m.innings}.${m.over}` };
    case 'summary': return { ...s, summaries: [{ innings: m.innings, data: m.data }, ...s.summaries.filter((x) => x.innings !== m.innings)].slice(0, 6) };
    case 'summaries': return { ...s, summaries: m.summaries };
    default: return s;
  }
}
const blank = { match: null, balls: [], chat: null, leaderboard: null, summaries: [], scoredOver: null, savedAt: null };

export function useMatch(id) {
  const saved = () => ({ ...blank, chat: [], ...store.get(`match:${id}`) });
  const [state, dispatch] = useReducer(reduce, null, saved);
  const [status, setStatus] = useState('connecting'); // connecting | live | offline
  const [error, setError] = useState(null);

  useEffect(() => {
    let ws, timer, watchdog, closed = false, tries = 0;
    let last = null; // newest seq shown; null until the first load works
    dispatch({ type: 'reset', state: saved() });
    setStatus('connecting');

    const retry = () => {
      if (closed) return;
      setStatus('offline');
      clearTimeout(timer);
      // Random delays, so a million phones that lost the server do not all come back in one second.
      timer = setTimeout(connect, Math.random() * Math.min(15_000, 1000 * 2 ** tries++));
    };
    async function connect() {
      clearTimeout(timer);
      ws?.close();
      try {
        if (last === null) {
          const { match } = await api('GET', `/api/matches/${id}`);
          if (closed) return;
          last = Math.max(0, match.seq - 60);
          dispatch({ type: 'reset', state: { ...blank, chat: null, match, savedAt: Date.now() } });
        }
        setError(null);
        for (const [path, type, key] of [['chat', 'chats', 'messages'], ['leaderboard', 'leaderboard', 'leaderboard'], ['summaries', 'summaries', 'summaries']])
          api('GET', `/api/matches/${id}/${path}`).then((d) => !closed && dispatch({ type, [key]: d[key] })).catch(() => {});
      } catch (e) {
        setError(e.status === 404 ? 'This match does not exist.' : e.message);
        return retry();
      }
      if (closed) return;
      const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=${id}&since=${last}`);
      ws = socket;
      socket.onopen = () => { tries = 0; setStatus('live'); };
      socket.onmessage = (event) => {
        const m = JSON.parse(event.data);
        if (m.type === 'ball') {
          if (m.seq <= last) return;
          last = m.seq;
          // The demo bowls every few seconds, so silence means a dead connection the phone hasn't noticed.
          clearTimeout(watchdog);
          if (id === 'demo') watchdog = setTimeout(() => socket.close(), 12_000);
        }
        dispatch(m);
      };
      socket.onclose = () => { if (socket === ws) { ws = null; retry(); } };
    }
    const wake = () => { if (document.visibilityState === 'visible' && !ws) connect(); };
    const drop = () => ws?.close();
    connect();
    document.addEventListener('visibilitychange', wake);
    addEventListener('online', wake);
    addEventListener('offline', drop);
    return () => {
      closed = true;
      clearTimeout(timer); clearTimeout(watchdog);
      ws?.close();
      document.removeEventListener('visibilitychange', wake);
      removeEventListener('online', wake);
      removeEventListener('offline', drop);
    };
  }, [id]);

  // Save the scorecard for offline reading.
  useEffect(() => {
    if (state.match) store.set(`match:${id}`, { match: state.match, balls: state.balls.slice(0, 30), summaries: state.summaries, savedAt: state.savedAt });
  }, [id, state.match, state.summaries]);

  return { ...state, status, error };
}
