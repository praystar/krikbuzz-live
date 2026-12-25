import { useEffect, useRef, useState } from 'react';
import { api, store } from './api.js';
import { useMatch } from './useMatch.js';
import { Board, Feed, Scorecard, Summary } from './Match.jsx';
import { Predict, Chat, Ask, AdminTools } from './Fan.jsx';

const TABS = [['live', 'Live'], ['card', 'Scorecard'], ['predict', 'Predict'], ['chat', 'Chat'], ['ask', 'Ask']];

export default function App() {
  const [matchId, setMatchId] = useState('demo');
  const [tab, setTab] = useState('live');
  const [session, setSession] = useState(() => store.get('session'));
  const [signIn, setSignIn] = useState(false);
  const m = useMatch(matchId);

  const save = (s) => { store.set('session', s); setSession(s); };
  // A token that has expired or been rejected: drop it and ask again.
  const onError = (e) => { if (e.status === 401) { save(null); setSignIn(true); } };
  useEffect(() => { if (session) api('GET', '/api/auth/me').catch((e) => e.status === 401 && save(null)); }, []);

  const fan = { user: session?.user, needUser: () => setSignIn(true), onError, matchId };
  const pickTab = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = TABS[(TABS.findIndex(([id]) => id === tab) + step + TABS.length) % TABS.length][0];
    setTab(next);
    document.getElementById(`tab-${next}`).focus();
  };

  return (
    <>
      <header className="top">
        <h1>Krikbuzz Live</h1>
        <select aria-label="Match" value={matchId} onChange={(e) => setMatchId(e.target.value)}>
          <option value="demo">Demo match</option>
          <option value="exhibition">Exhibition match</option>
        </select>
        {session
          ? <button className="quiet" onClick={() => save(null)}>Log out<span className="sr"> {session.user.name}</span></button>
          : <button className="quiet" onClick={() => setSignIn(true)}>Log in</button>}
      </header>

      {m.status === 'offline' && (
        <p className="notice" role="status">
          {m.match ? `Connection lost. Showing the score from ${new Date(m.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Reconnecting…` : m.error}
        </p>
      )}

      {!m.match ? <Loading error={m.error} /> : (
        <main data-tab={tab}>
          <Board match={m.match} balls={m.balls} />
          <div className="panel">
            <div role="tablist" aria-label="Match views" className="tabs" onKeyDown={pickTab}>
              {TABS.map(([id, label]) => (
                <button key={id} id={`tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="view" tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}</button>
              ))}
            </div>
            <section id="view" role="tabpanel" aria-labelledby={`tab-${tab}`}>
              {tab === 'live' && <>
                {session?.user.role === 'admin' && <AdminTools {...fan} />}
                <Summary summary={m.summaries[0]} match={m.match} />
                <Feed balls={m.balls} match={m.match} matchId={matchId} />
              </>}
              {tab === 'card' && <Scorecard match={m.match} summaries={m.summaries} />}
              {tab === 'predict' && <Predict key={matchId} {...fan} match={m.match} board={m.leaderboard} scoredOver={m.scoredOver} />}
              {tab === 'chat' && <Chat {...fan} messages={m.chat} offline={m.status === 'offline'} />}
              {tab === 'ask' && <Ask key={matchId} {...fan} />}
            </section>
          </div>
        </main>
      )}
      {signIn && <SignIn onClose={() => setSignIn(false)} onDone={(s) => { save(s); setSignIn(false); }} />}
    </>
  );
}

function Loading({ error }) {
  return (
    <main aria-busy={!error}>
      <div className="board empty">{error ? <p role="alert">{error}. Retrying…</p> : <p role="status">Loading the match…</p>}</div>
    </main>
  );
}

function SignIn({ onClose, onDone }) {
  const dialog = useRef();
  const [isNew, setNew] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current.showModal(); }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await api('POST', `/api/auth/${isNew ? 'signup' : 'login'}`, Object.fromEntries(new FormData(e.target))));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="sign-in">
      <form onSubmit={submit}>
        <h2 id="sign-in">{isNew ? 'Create an account' : 'Log in'}</h2>
        <p>You need an account to predict, chat and ask.</p>
        {isNew && <label>Name<input name="name" required maxLength={40} autoComplete="nickname" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={6} autoComplete={isNew ? 'new-password' : 'current-password'} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="main" disabled={busy}>{isNew ? 'Create account' : 'Log in'}</button>
        <button type="button" className="quiet" onClick={() => { setNew(!isNew); setError(null); }}>{isNew ? 'I already have an account' : 'Create an account instead'}</button>
        <button type="button" className="quiet" onClick={() => dialog.current.close()}>Close</button>
      </form>
    </dialog>
  );
}
