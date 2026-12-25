import test from 'node:test';
import assert from 'node:assert/strict';
import { newMatch, nextBall, current, points, nextOver, isOpen, publicMatch, OVERS } from '../server/engine.js';

function play(balls, seed = 'test') {
  let state = newMatch();
  const feed = [];
  for (let i = 0; i < balls; i++) {
    const step = nextBall(state, seed);
    state = step.state;
    feed.push(step.ball);
  }
  return { state, feed };
}
const force = (...outcomes) => {
  let state = newMatch();
  const balls = outcomes.map((o) => { const s = nextBall(state, 'x', o); state = s.state; return s.ball; });
  return { card: current(state), balls, state };
};

test('the scoreboard equals a recount of the balls, at every ball', () => {
  const totals = {};
  for (const b of play(5000).feed) {
    const t = (totals[b.innings] ??= { runs: 0, wickets: 0, legal: 0 });
    t.runs += b.runs;
    t.wickets += b.wicket ? 1 : 0;
    t.legal += b.legal ? 1 : 0;
    assert.equal(b.score.runs, t.runs);
    assert.equal(b.score.wickets, t.wickets);
    assert.equal(b.score.overs, `${Math.floor(t.legal / 6)}.${t.legal % 6}`);
    assert.ok(t.legal <= OVERS * 6 && t.wickets <= 10);
  }
});

test('batters plus extras add up to the total; bowlers never exceed four overs', () => {
  let state = newMatch();
  for (let i = 0; i < 3000; i++) {
    state = nextBall(state, 'sum').state;
    const c = current(state);
    assert.equal(c.batters.reduce((n, b) => n + b.runs, 0) + c.extras, c.runs);
    assert.equal(c.bowlers.reduce((n, b) => n + b.balls, 0), c.legal);
    assert.ok(c.bowlers.every((b) => b.balls <= 24));
  }
});

test('wides and no-balls add a run but not a ball', () => {
  const { card } = force('wd', 'nb', '1');
  assert.deepEqual([card.runs, card.legal, card.extras], [3, 1, 2]);
  assert.equal(card.batters[0].balls, 2, 'a no-ball is faced, a wide is not');
});

test('strike rotates on odd runs and at the end of an over', () => {
  assert.equal(force('1').card.striker, 1);
  assert.equal(force('2').card.striker, 0);
  assert.equal(force('0', '0', '0', '0', '0', '0').card.striker, 1);
  assert.equal(force('0', '0', '0', '0', '0', '1').card.striker, 0);
});

test('ten wickets end the innings and the chase gets a target', () => {
  const { state, card } = force('4', ...Array(10).fill('W'));
  assert.ok(card.done);
  const next = nextBall(state, 'x', '6');
  assert.equal(next.ball.inningsOfMatch, 2);
  assert.equal(next.ball.score.target, 5);
  assert.equal(next.ball.result, 'Chennai Cyclones won by 10 wickets');
  assert.equal(nextBall(next.state, 'x').ball.innings, 3, 'innings numbers never repeat');
});

test('the same seed replays the same match', () => assert.deepEqual(play(300).feed, play(300).feed));

test('scoring: 10 for the bucket, 3 for a neighbour, 0 otherwise', () => {
  assert.deepEqual([points('0-5', 5), points('0-5', 6), points('0-5', 11)], [10, 3, 0]);
  assert.deepEqual([points('6-10', 10), points('6-10', 11), points('11+', 0)], [10, 3, 0]);
});

test('an over locks on its first delivery, even a wide', () => {
  const start = newMatch();
  assert.deepEqual(nextOver(start), { innings: 1, over: 1 });
  assert.ok(isOpen(start, 1, 1));
  const { state } = nextBall(start, 'x', 'wd');
  assert.ok(!isOpen(state, 1, 1));
  assert.ok(isOpen(state, 1, 2));
  assert.ok(isOpen(state, 2, 1) && !isOpen(state, 3, 1) && !isOpen(state, 1, 21) && !isOpen(state, 0, 1));
});

test('public scorecard shows only batters who have come in', () => {
  const view = publicMatch(force('W').state);
  assert.equal(view.scorecard[0].batters.length, 3);
  assert.equal(view.score.overs, '0.1');
});
