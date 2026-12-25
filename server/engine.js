// The cricket engine. Pure functions only: no clock, no database, no network.
// nextBall(state, seed) -> { state, ball }. The same state and seed always give the same ball,
// which is what lets the AI commentary be prepared before a ball is bowled (see commentary.js).

export const OVERS = 20;
export const BUCKETS = ['0-5', '6-10', '11+'];

// Teams and players are invented, so no real person gets made-up statistics.
const TEAMS = {
  'Mumbai Monsoons': 'Aarav Kelkar,Dev Pathare,Ishaan Rane,Kabir Sawant,Nikhil Bhosle,Rohan Tambe,Omkar Jadhavrao,Sameer Lokhande,Tejas Gaikwar,Vihaan Mhatre,Yash Dalvi',
  'Delhi Dhruvs': 'Arnav Sehrawat,Bhuvan Malik,Chirag Tanwar,Daksh Bidhuri,Gagan Khari,Harsh Lohia,Jatin Rawal,Keshav Dabas,Lakshay Nagar,Mohit Sangwan,Parth Gulia',
  'Chennai Cyclones': 'Adhavan Selvam,Bharath Murugan,Charan Velu,Dinesh Ilango,Ezhil Kumaran,Gokul Raman,Hari Shankaran,Karthi Nathan,Madhan Arul,Naveen Pugazh,Surya Thangam',
  'Kolkata Comets': 'Abhik Sanyal,Biswajit Dhara,Debayan Kundu,Indranil Maity,Joydeep Pakrashi,Kaushik Bagchi,Mainak Hazra,Neel Samaddar,Prosenjit Guin,Rudra Lahiri,Sagnik Pyne',
  'Bengaluru Banyans': 'Anirudh Hegde,Chetan Gowdru,Darshan Pai,Ganesh Shenoy,Jeevan Rao,Kiran Bhat,Likhith Urs,Manoj Kamath,Nandan Shetty,Pranav Acharya,Tarun Belur',
  'Jaipur Jaguars': 'Ajay Shekhawat,Bhanu Rathi,Devraj Bishnoi,Govind Solanki,Hemant Charan,Jaideep Khangarot,Kuldeep Meena,Lokesh Poonia,Mahendra Godara,Ranveer Hada,Udai Naruka',
};
export const roster = (team) => TEAMS[team].split(',');
export const FIXTURES = [
  ['Mumbai Monsoons', 'Chennai Cyclones'],
  ['Delhi Dhruvs', 'Kolkata Comets'],
  ['Bengaluru Banyans', 'Jaipur Jaguars'],
  ['Chennai Cyclones', 'Delhi Dhruvs'],
  ['Kolkata Comets', 'Bengaluru Banyans'],
  ['Jaipur Jaguars', 'Mumbai Monsoons'],
];

// Outcome weights per delivery, out of 1000. Averages roughly 8 an over.
const WEIGHTS = { 0: 315, 1: 360, 2: 72, 3: 5, 4: 112, 6: 55, W: 45, wd: 24, nb: 6, lb: 6 };
export const OUTCOMES = Object.keys(WEIGHTS);
const SHOTS = {
  0: ['defended to point', 'played and missed outside off', 'pushed straight to cover', 'blocked back to the bowler', 'left alone'],
  1: ['tucked off the pads to square leg', 'worked to deep midwicket', 'dropped into the covers', 'driven to long-off', 'glided to third man'],
  2: ['flicked into the gap at deep midwicket', 'driven wide of long-on', 'cut behind point'],
  3: ['driven through extra cover, hauled in short of the rope'],
  4: ['cover drive', 'square cut', 'pull through midwicket', 'straight drive', 'late cut past third man', 'sweep behind square'],
  6: ['lofted over long-on', 'slog sweep over deep midwicket', 'hooked over fine leg', 'driven inside-out over extra cover', 'launched straight back over the bowler'],
};
const LENGTHS = ['yorker', 'full ball', 'good-length ball', 'back-of-a-length ball', 'short ball', 'slower ball'];
const DISMISSALS = ['caught', 'caught', 'caught', 'bowled', 'bowled', 'lbw', 'run out'];

// Seeded random numbers: hash the key to 32 bits, then mulberry32.
export function rng(key) {
  let h = 2166136261;
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
function pickOutcome(rand) {
  let r = rand() * 1000;
  return OUTCOMES.find((o) => (r -= WEIGHTS[o]) < 0) ?? '1';
}

export const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
export const runRate = (runs, legal) => (legal ? Number(((runs * 6) / legal).toFixed(2)) : 0);
export const bucketOf = (runs) => (runs <= 5 ? 0 : runs <= 10 ? 1 : 2);
/** 10 for the right bucket, 3 for a neighbouring one, otherwise 0. */
export const points = (guess, runs) => [10, 3, 0][Math.abs(BUCKETS.indexOf(guess) - bucketOf(runs))];

function newInnings(batting, bowling, target = null) {
  return {
    batting, bowling, target,
    runs: 0, wickets: 0, legal: 0, extras: 0, done: false,
    overRuns: 0, overStarted: false, overs: [],
    batters: roster(batting).map((name) => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, in: false, out: null })),
    bowlers: roster(bowling).slice(6).map((name) => ({ name, balls: 0, runs: 0, wickets: 0, dots: 0 })),
    fow: [], striker: 0, nonStriker: 1,
  };
}

/** `innings` counts up for ever (1, 2, 3...), so (innings, over) never repeats when the demo loops. */
export function newMatch(innings = 1, fixture = 0) {
  const [home, away] = FIXTURES[fixture];
  const first = newInnings(home, away);
  first.batters[0].in = first.batters[1].in = true;
  return { fixture, teams: [home, away], innings, cards: [first], result: null };
}

export const current = (state) => state.cards.at(-1);

function startNext(state) {
  if (state.cards.length === 2) return newMatch(state.innings + 1, (state.fixture + 1) % FIXTURES.length);
  const first = current(state);
  const second = newInnings(first.bowling, first.batting, first.runs + 1);
  second.batters[0].in = second.batters[1].in = true;
  return { ...state, innings: state.innings + 1, cards: [first, second] };
}

export function nextBall(prev, seed = 'demo', forced) {
  const state = structuredClone(current(prev).done ? startNext(prev) : prev);
  const card = current(state);
  const rand = rng(`${seed}:${state.fixture}:${state.cards.length}:${card.legal}:${card.extras}:${card.runs}`);
  const outcome = forced ?? pickOutcome(rand);
  const over = Math.floor(card.legal / 6) + 1;
  const striker = card.batters[card.striker];
  const nonStriker = card.batters[card.nonStriker];
  const bowler = card.bowlers[(over - 1) % 5]; // five bowlers in rotation: four overs each, never two in a row

  const legal = outcome !== 'wd' && outcome !== 'nb';
  const batRuns = Number(outcome) || 0;
  const extra = ['wd', 'nb', 'lb'].includes(outcome) ? 1 : 0;
  const runs = batRuns + extra;
  const ballNo = (card.legal % 6) + 1;

  card.runs += runs;
  card.extras += extra;
  card.overRuns += runs;
  card.overStarted = true;
  if (legal) card.legal++;
  if (outcome !== 'wd') striker.balls++;
  striker.runs += batRuns;
  if (batRuns === 4) striker.fours++;
  if (batRuns === 6) striker.sixes++;
  if (legal) bowler.balls++;
  if (outcome !== 'lb') bowler.runs += runs; // leg byes are not charged to the bowler
  if (runs === 0) bowler.dots++;

  const length = pick(rand, LENGTHS);
  let shot = SHOTS[outcome] ? pick(rand, SHOTS[outcome]) : null;
  let wicket = null;
  if (outcome === 'W') {
    const kind = pick(rand, DISMISSALS);
    const fielder = kind === 'caught' || kind === 'run out' ? pick(rand, roster(card.bowling).filter((n) => n !== bowler.name)) : null;
    card.wickets++;
    if (kind !== 'run out') bowler.wickets++;
    striker.out = { caught: `c ${fielder} b ${bowler.name}`, bowled: `b ${bowler.name}`, lbw: `lbw b ${bowler.name}`, 'run out': `run out (${fielder})` }[kind];
    wicket = { player: striker.name, kind, fielder, runs: striker.runs, balls: striker.balls };
    card.fow.push({ wicket: card.wickets, runs: card.runs, overs: oversText(card.legal), player: striker.name });
    const next = card.batters.findIndex((b) => !b.in);
    if (next !== -1) {
      card.batters[next].in = true;
      card.striker = next;
    }
  }
  if (batRuns % 2 || outcome === 'lb') [card.striker, card.nonStriker] = [card.nonStriker, card.striker];

  const overRuns = card.overRuns;
  let overEnd = legal && card.legal % 6 === 0;
  card.done = card.wickets === 10 || card.legal === OVERS * 6 || (card.target !== null && card.runs >= card.target);
  if (overEnd || card.done) {
    overEnd = true;
    card.overs.push(card.overRuns);
    card.overRuns = 0;
    card.overStarted = false;
    [card.striker, card.nonStriker] = [card.nonStriker, card.striker];
  }
  if (card.done && state.cards.length === 2) state.result = resultText(state);

  const ball = {
    type: 'ball', innings: state.innings, inningsOfMatch: state.cards.length, over, ball: ballNo, legal,
    outcome, runs, batRuns, extras: extra ? { type: outcome, runs: extra } : null, wicket,
    batting: card.batting, bowling: card.bowling,
    striker: striker.name, nonStriker: nonStriker.name, bowler: bowler.name,
    batter: { runs: striker.runs, balls: striker.balls }, length, shot,
    score: { runs: card.runs, wickets: card.wickets, overs: oversText(card.legal), runRate: runRate(card.runs, card.legal), target: card.target },
    overEnd, overRuns: overEnd ? overRuns : undefined, inningsEnd: card.done, result: card.done ? state.result : null,
  };
  return { state, ball };
}

function resultText({ cards: [a, b] }) {
  if (b.runs >= b.target) return `${b.batting} won by ${10 - b.wickets} wicket${b.wickets === 9 ? '' : 's'}`;
  if (b.runs === a.runs) return 'Match tied';
  return `${a.batting} won by ${a.runs - b.runs} run${a.runs - b.runs === 1 ? '' : 's'}`;
}

/** The next over that has not started: the one the app offers for predictions. */
export function nextOver(state) {
  const card = current(state);
  const over = Math.floor(card.legal / 6) + (card.overStarted ? 2 : 1);
  return card.done || over > OVERS ? { innings: state.innings + 1, over: 1 } : { innings: state.innings, over };
}

/** A prediction is open until the first delivery of its over, wides included. */
export function isOpen(state, innings, over) {
  const next = nextOver(state);
  if (over < 1 || over > OVERS) return false;
  return innings === next.innings ? over >= next.over : innings === state.innings + 1;
}

/** What clients see: the scorecard with derived figures, without the engine's internals. */
export function publicMatch(state) {
  const card = current(state);
  const ballsLeft = OVERS * 6 - card.legal;
  return {
    teams: state.teams, innings: state.innings, inningsOfMatch: state.cards.length,
    score: { batting: card.batting, runs: card.runs, wickets: card.wickets, overs: oversText(card.legal), runRate: runRate(card.runs, card.legal), target: card.target },
    chase: card.target && !card.done ? { needed: card.target - card.runs, balls: ballsLeft, requiredRate: runRate(card.target - card.runs, ballsLeft) } : null,
    result: state.result,
    nextOver: nextOver(state),
    scorecard: state.cards.map((c, i) => ({
      innings: state.innings - state.cards.length + 1 + i,
      batting: c.batting, bowling: c.bowling, runs: c.runs, wickets: c.wickets, overs: oversText(c.legal),
      runRate: runRate(c.runs, c.legal), extras: c.extras, target: c.target, done: c.done, overRuns: c.overs, fow: c.fow,
      batters: c.batters.filter((b) => b.in).map(({ in: _, ...b }) => ({
        ...b, strikeRate: b.balls ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0,
        onStrike: !c.done && !b.out && b.name === c.batters[c.striker].name,
      })),
      yetToBat: c.batters.filter((b) => !b.in).map((b) => b.name),
      bowlers: c.bowlers.filter((b) => b.balls || b.runs).map(({ balls, ...b }) => ({ ...b, overs: oversText(balls), economy: runRate(b.runs, balls) })),
    })),
  };
}
