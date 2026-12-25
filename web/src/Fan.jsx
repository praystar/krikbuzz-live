import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const BUCKETS = ['0-5', '6-10', '11+'];

export function Predict({ match, matchId, user, needUser, onError, board, scoredOver }) {
  const [mine, setMine] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const next = match.nextOver;
  const team = next.innings === match.innings ? match.score.batting : null;
  const picked = mine.find((p) => p.innings === next.innings && p.over === next.over);

  // Load again after each scored over, to show the points.
  useEffect(() => {
    if (user) api('GET', `/api/matches/${matchId}/predictions`).then((d) => setMine(d.predictions)).catch(onError);
    else setMine([]);
  }, [user?.id, matchId, scoredOver, match.innings]);

  async function choose(bucket) {
    if (!user) return needUser();
    setBusy(true);
    setError(null);
    try {
      const { prediction } = await api('POST', `/api/matches/${matchId}/predictions`, { ...next, bucket });
      setMine((all) => [prediction, ...all]);
    } catch (e) {
      setError(e.message);
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <article className="predict">
        <h3>How many runs in over {next.over}{team ? '' : ' of the next innings'}?</h3>
        <p>{picked ? `You picked ${picked.bucket}. Points come in when the over ends.` : 'Pick before its first ball. 10 points for the right range, 3 for the one next to it.'}</p>
        <div className="buckets" role="group" aria-label="Runs in the over">
          {BUCKETS.map((b) => <button key={b} disabled={busy || Boolean(picked)} aria-pressed={picked?.bucket === b} onClick={() => choose(b)}>{b}<span className="sr"> runs</span></button>)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </article>
      {mine.some((p) => p.points !== null) && (
        <article>
          <h3>Your last overs</h3>
          <ul className="past">{mine.filter((p) => p.points !== null).slice(0, 5).map((p) => (
            <li key={`${p.innings}.${p.over}`}><span>Over {p.over}: you said {p.bucket}, {p.overRuns === null ? 'not bowled' : `it went for ${p.overRuns}`}</span><b>+{p.points}</b></li>
          ))}</ul>
        </article>
      )}
      <article>
        <h3>Leaderboard</h3>
        {!board ? <p role="status">Loading the leaderboard…</p> : !board.length ? <p className="blank">No points yet. Predict the next over to get on the board.</p> : (
          <ol className="ranks">{board.slice(0, 20).map((r) => (
            <li key={r.userId} className={r.userId === user?.id ? 'me' : ''}><span className="rank">{r.rank}</span><span>{r.name}{r.userId === user?.id && ' (you)'}</span><small>{r.exact} of {r.predictions} exact</small><b>{r.points}</b></li>
          ))}</ol>
        )}
      </article>
    </>
  );
}

export function Chat({ matchId, user, needUser, onError, messages, offline }) {
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const list = useRef();
  const pinned = useRef(true); // stay at the newest message unless the fan has scrolled up
  useEffect(() => { if (pinned.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [messages]);

  async function send(e) {
    e.preventDefault();
    if (!user) return needUser();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/matches/${matchId}/chat`, { text });
      setText('');
    } catch (err) {
      setError(err.message);
      onError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="chat">
      <ol ref={list} role="log" aria-label="Fan chat" tabIndex={0} onScroll={(e) => { const l = e.target; pinned.current = l.scrollHeight - l.scrollTop - l.clientHeight < 60; }}>
        {!messages ? <li className="blank">Loading the chat…</li> : !messages.length ? <li className="blank">Nobody has said anything yet. Start the conversation.</li> : messages.map((c) => (
          <li key={c.id} className={c.userId === user?.id ? 'me' : ''}><b>{c.name}</b><p>{c.text}</p></li>
        ))}
      </ol>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={send} className="say">
        <label className="sr" htmlFor="message">Message</label>
        <input id="message" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Say something about the match" autoComplete="off" enterKeyHint="send" />
        <button className="main" disabled={busy || offline}>Send</button>
      </form>
    </div>
  );
}

const Speech = window.SpeechRecognition ?? window.webkitSpeechRecognition;
const IDEAS = ['Who is the top scorer?', 'Who is the best bowler?', 'How many runs are needed?', 'Which over was the most expensive?'];

export function Ask({ matchId, user, needUser, onError }) {
  const [log, setLog] = useState([]);
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [error, setError] = useState(null);
  const heard = useRef(null);
  useEffect(() => () => { heard.current?.abort(); window.speechSynthesis?.cancel(); }, []);

  async function ask(question, aloud = false) {
    if (!question.trim()) return;
    if (!user) return needUser();
    const id = Date.now();
    setError(null);
    setText('');
    setLog((l) => [{ id, question }, ...l]);
    try {
      const { answer } = await api('POST', `/api/matches/${matchId}/ask`, { question });
      setLog((l) => l.map((x) => (x.id === id ? { ...x, answer } : x)));
      if (aloud && window.speechSynthesis) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(answer), { lang: 'en-IN' }));
    } catch (e) {
      setLog((l) => l.filter((x) => x.id !== id));
      setText(question);
      setError(e.message);
      onError(e);
    }
  }
  function listen() {
    if (!user) return needUser();
    if (listening) return heard.current.stop();
    const mic = new Speech();
    heard.current = mic;
    mic.lang = 'en-IN';
    mic.onresult = (e) => ask(e.results[0][0].transcript, true); // spoken question, spoken answer
    mic.onerror = (e) => e.error !== 'aborted' && setError(e.error === 'not-allowed' ? 'Microphone access is blocked. Allow it for this site, or type your question.' : "Didn't catch that. Try again, or type your question.");
    mic.onend = () => setListening(false);
    setError(null);
    setListening(true);
    mic.start();
  }
  return (
    <div className="ask">
      <h3>Ask the match</h3>
      <p>Answers come only from this match's stored balls.</p>
      <form className="say" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <label className="sr" htmlFor="question">Question</label>
        <input id="question" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Who is the top scorer?" autoComplete="off" enterKeyHint="search" />
        {Speech && <button type="button" className="mic" aria-pressed={listening} onClick={listen}>{listening ? 'Listening…' : 'Speak'}</button>}
        <button className="main">Ask</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {!log.length && <div className="ideas">{IDEAS.map((q) => <button key={q} className="quiet" onClick={() => ask(q)}>{q}</button>)}</div>}
      <dl aria-live="polite">{log.map((x) => <div key={x.id}><dt>{x.question}</dt><dd>{x.answer ?? 'Checking the scorecard…'}</dd></div>)}</dl>
    </div>
  );
}

export function AdminTools({ matchId, onError }) {
  const [note, setNote] = useState('');
  const bowl = async (outcome) => {
    try {
      const { balls } = await api('POST', `/api/matches/${matchId}/simulate`, { outcome });
      setNote(`Bowled ball ${balls[0].seq}`);
    } catch (e) {
      setNote(e.message);
      onError(e);
    }
  };
  return (
    <article className="admin">
      <h3>Bowl the next ball</h3>
      <div role="group" aria-label="Outcome">{[undefined, '0', '1', '2', '4', '6', 'W', 'wd', 'nb'].map((o) => <button key={o ?? 'any'} className="quiet" onClick={() => bowl(o)}>{o ?? 'Any'}</button>)}</div>
      <p role="status">{note}</p>
    </article>
  );
}
