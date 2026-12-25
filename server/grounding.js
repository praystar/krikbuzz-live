// The guardrail for text a model writes: every number and every player it mentions must be in the
// facts it was given. Text that fails is thrown away and a plain sentence built by code is used.
import { FIXTURES, roster } from './engine.js';

const WORDS = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  double: 2, twice: 2, brace: 2, hat: 3, thrice: 3, century: 100, dozen: 12,
};
const TEAMS = [...new Set(FIXTURES.flat())];
const NAMES = new Set(TEAMS.flatMap(roster).flatMap((n) => n.toLowerCase().split(' ')));

const words = (text) => text.toLowerCase().match(/\p{L}+/gu) ?? [];
function numbers(text) {
  const found = (text.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  for (const w of words(text)) if (Object.hasOwn(WORDS, w.replace(/s$|es$/, ''))) found.push(WORDS[w.replace(/s$|es$/, '')]);
    else if (Object.hasOwn(WORDS, w)) found.push(WORDS[w]);
  return found;
}

export function grounded(text, facts) {
  if (typeof text !== 'string' || !text.trim() || text.length > 240 || /[<>{}]|https?:/.test(text)) return false;
  const source = typeof facts === 'string' ? facts : Object.values(facts).filter((v) => v != null).join(' ; ');
  const known = new Set(numbers(source));
  const allowed = new Set(words(source));
  return numbers(text).every((n) => known.has(n)) && words(text).every((w) => !NAMES.has(w) || allowed.has(w));
}
