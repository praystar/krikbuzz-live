import { useEffect, useState } from 'react';
import { api } from './api.js';

const LABEL = { W: 'W', wd: 'wd', nb: 'nb', lb: 'lb' };
const Chip = ({ ball }) => <span className={`chip o${ball.outcome}`}>{LABEL[ball.outcome] ?? ball.outcome}</span>;
const said = (b) => ({ W: 'Wicket', 4: 'Four', 6: 'Six', wd: 'Wide', nb: 'No-ball', lb: 'Leg bye', 0: 'No run' })[b.outcome] ?? `${b.outcome} run${b.outcome === '1' ? '' : 's'}`;

/** A number on hanging tin plates. A plate turns when its digit changes. */
function Plates({ value }) {
  return <span className="plates" aria-hidden="true">{[...String(value)].map((d, i, all) => <span key={`${all.length - i}${d}`} className="plate">{d}</span>)}</span>;
}

export function Board({ match, balls }) {
  const { score, chase, result } = match;
  const card = match.scorecard.at(-1);
  const pair = card.batters.filter((b) => !b.out);
  const now = balls[0];
  const over = now ? balls.filter((b) => b.innings === now.innings && b.over === now.over).reverse() : [];
  const bowler = now && card.bowlers.find((b) => b.name === now.bowler);
  const big = now && (now.wicket || now.batRuns >= 4 || now.inningsEnd);
  return (
    <section className="board" aria-label="Scoreboard">
      <h2>{score.batting}</h2>
      <p className="versus">v {match.teams.find((t) => t !== score.batting)}</p>
      <p className="total">
        <span className="sr">{score.runs} for {score.wickets}</span>
        <Plates value={score.runs} /><span className="for" aria-hidden="true">/</span><Plates value={score.wickets} />
      </p>
      <dl className="rates">
        <div><dt>Overs</dt><dd>{score.overs}</dd></div>
        <div><dt>Run rate</dt><dd>{score.runRate.toFixed(2)}</dd></div>
        {score.target && <div><dt>Target</dt><dd>{score.target}</dd></div>}
        {chase && <div><dt>Required</dt><dd>{chase.requiredRate.toFixed(2)}</dd></div>}
      </dl>
      {result ? <p className="state">{result}</p> : chase ? <p className="state">{chase.needed} needed from {chase.balls} balls</p> : card.done && <p className="state">Innings over</p>}
      <ul className="pair">
        {!card.done && pair.map((b) => (
          <li key={b.name} className={b.onStrike ? 'strike' : ''}><span>{b.name}{b.onStrike && <span className="sr"> (on strike)</span>}</span><b>{b.runs}</b><i>({b.balls})</i></li>
        ))}
        {!card.done && bowler && <li className="bowler"><span>{bowler.name}</span><b>{bowler.wickets}/{bowler.runs}</b><i>({bowler.overs})</i></li>}
      </ul>
      {over.length > 0 && <div className="over"><span>Over {now.over}</span>{over.map((b) => <Chip key={b.seq} ball={b} />)}</div>}
      <p className="sr" role="status">{big ? `${said(now)}. ${score.batting} ${score.runs} for ${score.wickets}.` : ''}</p>
    </section>
  );
}

export function Feed({ balls, match, matchId }) {
  if (!balls.length) return <p className="blank">{match.status === 'upcoming' ? 'No balls yet. This match moves only when an admin bowls. Switch to the demo match for live action.' : 'Loading the latest balls…'}</p>;
  return (
    <>
      <WicketAlerts matchId={matchId} game={Math.ceil(match.innings / 2)} />
      <ol className="feed" aria-label="Ball by ball, newest first">
        {balls.map((b) => (
          <li key={b.seq} className={b.wicket ? 'fell' : ''}>
            <span className="at">{b.over - 1}.{b.ball}</span>
            <Chip ball={b} />
            <p>
              <span className="sr">{said(b)}. </span>{b.commentary}
              {b.overEnd && <small>End of over {b.over}: {b.overRuns} run{b.overRuns === 1 ? '' : 's'}. {b.batting} {b.score.runs}/{b.score.wickets}</small>}
              {b.result && <strong>{b.result}</strong>}
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}

function WicketAlerts({ matchId, game }) {
  const [state, setState] = useState('off'); // off | on | busy | error text
  useEffect(() => {
    if (!('PushManager' in window)) return;
    // The server forgets subscriptions when a match ends, so a fan who left alerts on is signed up again.
    navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription()).then((s) => s && api('POST', `/api/matches/${matchId}/push`, s.toJSON()).then(() => setState('on'))).catch(() => {});
  }, [matchId, game]);
  if (!('PushManager' in window) || !('Notification' in window)) return null;

  async function toggle() {
    const was = state;
    setState('busy');
    try {
      const reg = await navigator.serviceWorker.ready;
      if (was === 'on') {
        const sub = await reg.pushManager.getSubscription();
        if (sub) { await api('DELETE', '/api/push', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
        return setState('off');
      }
      if ((await Notification.requestPermission()) !== 'granted') return setState('Notifications are blocked. Allow them for this site in your browser settings.');
      const { key } = await api('GET', '/api/push/key');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await api('POST', `/api/matches/${matchId}/push`, sub.toJSON());
      setState('on');
    } catch {
      setState('Wicket alerts could not be turned on in this browser.');
    }
  }
  return (
    <div className="alerts">
      <button className="quiet" onClick={toggle} disabled={state === 'busy'} aria-pressed={state === 'on'}>{state === 'on' ? 'Stop wicket alerts' : 'Alert me when a wicket falls'}</button>
      {state === 'on' && <span>On until this match ends</span>}
      {!['on', 'off', 'busy'].includes(state) && <span role="alert">{state}</span>}
    </div>
  );
}

export function Summary({ summary, match }) {
  if (!summary || match.innings - summary.innings > 1) return null;
  return (
    <article className="summary">
      <h3>{summary.data.headline}</h3>
      <ul>{summary.data.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
      {summary.data.source === 'ai' && <small>Written by AI from the scorecard</small>}
    </article>
  );
}

export function Scorecard({ match, summaries }) {
  return [...match.scorecard].reverse().map((c) => (
    <article key={c.innings} className="card">
      <h3>{c.batting} <span>{c.runs}/{c.wickets} ({c.overs})</span></h3>
      <div className="scroll" tabIndex={0} role="region" aria-label={`${c.batting} batting`}>
        <table>
          <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
          <tbody>{c.batters.map((b) => (
            <tr key={b.name}><th scope="row">{b.name}<small>{b.out ?? 'not out'}</small></th><td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(1)}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <p>Extras {c.extras}.{c.yetToBat.length > 0 && ` ${c.done ? 'Did not bat' : 'Yet to bat'}: ${c.yetToBat.join(', ')}.`}</p>
      {c.fow.length > 0 && <p>Fall of wickets: {c.fow.map((w) => `${w.runs}/${w.wicket} (${w.player}, ${w.overs})`).join(', ')}.</p>}
      {c.bowlers.length > 0 && (
        <div className="scroll" tabIndex={0} role="region" aria-label={`${c.bowling} bowling`}>
          <table>
            <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Dots</th><th scope="col">Econ</th></tr></thead>
            <tbody>{c.bowlers.map((b) => <tr key={b.name}><th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{b.dots}</td><td>{b.economy.toFixed(2)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <Summary summary={summaries.find((s) => s.innings === c.innings)} match={match} />
    </article>
  ));
}
