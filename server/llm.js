// One small client for any OpenAI-compatible chat API (Gemini's compatible endpoint, Groq, OpenRouter...).
import { createHash } from 'node:crypto';
import { query } from './db.js';

const BASE = (process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '');
const KEY = process.env.LLM_API_KEY;
const MODELS = (process.env.LLM_MODELS || 'gemini-3.1-flash-lite,gemini-3.6-flash').split(',').map((m) => m.trim());
const restingUntil = new Map(); // model -> time its rate limit lifts

export const llmEnabled = Boolean(KEY);
export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** Asks for a JSON object. Tries each model in turn and throws if none answers in time. */
export async function askJson(system, data, { timeout = 6000, maxTokens = 2000 } = {}) {
  if (!llmEnabled) throw new Error('no LLM key');
  const signal = AbortSignal.timeout(timeout);
  let failure = new Error('every model is rate-limited');
  for (const model of MODELS) {
    if ((restingUntil.get(model) ?? 0) > Date.now()) continue;
    try {
      const res = await fetch(`${BASE}/chat/completions`, {
        method: 'POST', signal,
        headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          // Reasoning tokens count towards max_tokens, so keep reasoning low and the ceiling generous.
          model, max_tokens: maxTokens, reasoning_effort: 'low', temperature: 0.7, response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(data) }],
        }),
      });
      if (res.status === 429) restingUntil.set(model, Date.now() + (Number(res.headers.get('retry-after')) || 60) * 1000);
      if (!res.ok) throw new Error(`${model} answered ${res.status}`);
      return JSON.parse((await res.json()).choices[0].message.content);
    } catch (e) {
      failure = e;
      if (signal.aborted) break;
    }
  }
  throw failure;
}

export const cacheGet = async (key) => (await query('select value from llm_cache where key = $1', [key]))[0]?.value;
export const cachePut = (key, value) => query('insert into llm_cache values ($1, $2) on conflict (key) do update set value = excluded.value', [key, JSON.stringify(value)]);
