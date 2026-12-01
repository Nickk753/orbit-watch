// Deterministic guard for AI answers (files starting with "_" are helpers, not Vercel routes).
// Every number in the AI's answer must appear in the figures the server computed (or in the user's question).
// If one does not, the answer is not trusted: the route retries once with a correction, then shows a warning.

const NUM = /-?\d[\d,]*(?:\.\d+)?(?:e-?\d+)?/gi;
const norm = (s) => {
  const x = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(x) ? Math.abs(x) : null;
};

export function numbersIn(text) {
  return (String(text).match(NUM) || []).map(norm).filter((x) => x != null);
}

// Returns the numbers in `answer` that are not found in any of the `sources` texts.
export function unverifiedNumbers(answer, ...sources) {
  const allowed = new Set(sources.flatMap(numbersIn).map((x) => +x.toPrecision(6)));
  const bad = [];
  for (const raw of String(answer).match(NUM) || []) {
    const x = norm(raw);
    if (x == null) continue;
    if (allowed.has(+x.toPrecision(6))) continue;
    bad.push(raw);
  }
  return [...new Set(bad)];
}

export const RETRY_NOTE = (bad) => `Your previous answer contained numbers that are not in the fact sheet: ${bad.join(', ')}. Rewrite the answer using only numbers that appear exactly in the fact sheet. Do not calculate new numbers (no sums, differences, ratios or rounding). If the fact sheet does not contain the number needed, say that the data shown does not answer it.`;

const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
export const MODEL = 'openai/gpt-oss-20b';

async function groq(key, messages, maxTokens) {
  const r = await fetch(GROQ, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages, temperature: 0, seed: 7, reasoning_effort: 'low', max_completion_tokens: maxTokens }),
    signal: AbortSignal.timeout(25000),
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: { message: err.name === 'TimeoutError' ? 'timed out' : err.message } }) }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const why = r.status === 401 ? 'the key was rejected' : r.status === 429 ? 'the free rate limit was reached, try again in a minute' : (j.error?.message || `HTTP ${r.status}`);
    const e = new Error(`The AI service did not answer (${why}).`); e.status = 502; throw e;
  }
  const answer = String(j.choices?.[0]?.message?.content || '').trim();
  if (!answer) { const e = new Error('The AI returned an empty answer. Try again.'); e.status = 502; throw e; }
  return { answer, model: j.model || MODEL };
}

// Ask, check every number against the server's figures, retry once with a correction if needed.
// Returns { answer, model, check: { verified, unverified, retried } }.
export async function groundedAnswer({ key, messages, sources, maxTokens = 800 }) {
  let out = await groq(key, messages, maxTokens);
  let bad = unverifiedNumbers(out.answer, ...sources);
  let retried = false;
  if (bad.length) {
    retried = true;
    out = await groq(key, [...messages, { role: 'assistant', content: out.answer }, { role: 'user', content: RETRY_NOTE(bad) }], maxTokens);
    bad = unverifiedNumbers(out.answer, ...sources);
  }
  const check = { verified: bad.length === 0, unverified: bad, retried, numbers_checked: numbersIn(out.answer).length };
  // Never show an answer with numbers the data does not contain: withhold it and say why.
  if (!check.verified) return { answer: null, withheld: true, rejected_answer: out.answer, model: out.model, check };
  return { ...out, withheld: false, check };
}

// Raw call with optional tools; returns the assistant message object ({ content, tool_calls }).
export async function groqChat(key, messages, { tools, maxTokens = 900 } = {}) {
  const r = await fetch(GROQ, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages, temperature: 0, seed: 7, reasoning_effort: 'low', max_completion_tokens: maxTokens, ...(tools ? { tools, tool_choice: 'auto' } : {}) }),
    signal: AbortSignal.timeout(25000),
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: { message: err.name === 'TimeoutError' ? 'timed out' : err.message } }) }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const why = r.status === 401 ? 'the key was rejected' : r.status === 429 ? 'the free rate limit was reached, try again in a minute' : (j.error?.message || `HTTP ${r.status}`);
    const e = new Error(`The AI service did not answer (${why}).`); e.status = 502; throw e;
  }
  return { message: j.choices?.[0]?.message || {}, model: j.model || MODEL };
}
