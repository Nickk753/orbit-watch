// Session 04 · Block 01 — "Explain with AI" for the High-risk share KPI.
//
// Runs on Vercel as a server function, so the Groq key stays on the server and never reaches the browser.
// Server setting (enter it yourself in Vercel → Project "orbit-watch" → Settings → Environment Variables):
//   GROQ_API_KEY   your free key from console.groq.com → API Keys
//
// GET  /api/explain-kpi   → redacted connection check (never returns the key)
// POST /api/explain-kpi   → { period, plane, objType } → the server re-reads the KPI for the current filters
//                           (this period, the previous period, the change), sends only those figures to Groq,
//                           and returns the answer together with the exact figures it was given.

const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = 'openai/gpt-oss-20b';
const SB_URL = process.env.VITE_SUPABASE_URL || 'https://xglluiuymeqzlykvauft.supabase.co';
const SB_KEY = process.env.VITE_SUPABASE_KEY || 'sb_publishable_NHMHR3WqfGaFKCE1jzLSfw_2vfhDDHM'; // public, read-only

// Same windows as the dashboard (app/src/main.js), so the AI sees the numbers the tile shows.
const PERIODS = {
  next30: { start: '2026-11-10', end: '2026-12-09', label: 'Next 30 days (10 Nov – 9 Dec 2026, forecast)', cmpStart: '2026-10-11', cmpEnd: '2026-11-09', cmpLabel: 'last 30 days (11 Oct – 9 Nov 2026)' },
  last30: { start: '2026-10-11', end: '2026-11-09', label: 'Last 30 days (11 Oct – 9 Nov 2026)', cmpStart: '2026-09-11', cmpEnd: '2026-10-10', cmpLabel: 'previous 30 days (11 Sep – 10 Oct 2026)' },
};
const OBJ = ['Debris', 'Payload', 'Rocket body'];

// The class instruction, verbatim.
const INSTRUCTION = 'You explain dashboard figures to a business reader. Use only the figures provided and keep their units. In up to three sentences, describe what changed and suggest one possible reason, clearly labelled as a hypothesis. End with one thing the reader could check.';

const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const r2 = (x) => Math.round(Number(x) * 100) / 100;

async function kpi(start, end, plane, objType) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/kpi_summary`, {
    method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_start: start, p_end: end, p_plane: plane, p_object_type: objType }),
  });
  if (!r.ok) throw new Error(`kpi_summary HTTP ${r.status}`);
  return (await r.json())[0];
}

// Build the figures on the server from the database, never from text the browser sends.
export async function figuresFor(scope) {
  const p = PERIODS[scope.period];
  const [cur, prev] = await Promise.all([kpi(p.start, p.end, scope.plane, scope.objType), kpi(p.cmpStart, p.cmpEnd, scope.plane, scope.objType)]);
  const filters = `${scope.plane ? `orbital plane ${scope.plane}` : 'all 6 orbital planes'}, ${scope.objType ? `other object type: ${scope.objType}` : 'all other object types'}`;
  return {
    metric: 'High-risk share of close approaches',
    unit: '%',
    definition: 'close approaches with probability of collision (Pc) of 1 in 10,000 or higher ÷ all close approaches (under 2 km)',
    period: p.label,
    previous_period: p.cmpLabel,
    filters,
    this_value: r2(cur.high_risk_share_pct),
    previous_value: r2(prev.high_risk_share_pct),
    change_pp: r2(cur.high_risk_share_pct - prev.high_risk_share_pct),
    high_risk_events: { this: Number(cur.high_risk), previous: Number(prev.high_risk) },
    close_approaches: { this: Number(cur.conjunctions), previous: Number(prev.conjunctions) },
    satellites_in_scope: Number(cur.satellites_in_scope),
  };
}

function figuresText(f) {
  return [
    `Metric: ${f.metric} (${f.unit}). Definition: ${f.definition}.`,
    `Fleet: Iridium NEXT satellites. Filters: ${f.filters}. Satellites in scope: ${f.satellites_in_scope}.`,
    `This period, ${f.period}: ${f.this_value}% (${f.high_risk_events.this} high-risk of ${f.close_approaches.this} close approaches).`,
    `Previous period, ${f.previous_period}: ${f.previous_value}% (${f.high_risk_events.previous} high-risk of ${f.close_approaches.previous} close approaches).`,
    `Change: ${f.change_pp > 0 ? '+' : ''}${f.change_pp} percentage points.`,
    'Data note: orbits are real (CelesTrak); close approaches are synthetic data for a course project.',
  ].join('\n');
}

async function post(req, res) {
  const key = process.env.GROQ_API_KEY || '';
  if (!key) return send(res, 503, { error: 'not_configured', message: 'Explain with AI is not connected yet: add GROQ_API_KEY in Vercel (Settings → Environment Variables), then redeploy.' });
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const scope = {
    period: PERIODS[b.period] ? b.period : 'next30',
    plane: Number.isInteger(b.plane) && b.plane >= 1 && b.plane <= 6 ? b.plane : null,
    objType: OBJ.includes(b.objType) ? b.objType : null,
  };

  let f;
  try { f = await figuresFor(scope); } catch (err) { return send(res, 502, { error: 'figures_failed', message: `Could not read the dashboard figures (${err.message}).` }); }
  if (!f.close_approaches.this) return send(res, 422, { error: 'no_data', message: 'No close approaches match these filters, so there is nothing to explain.', figures: f });
  const prompt = figuresText(f);

  const r = await fetch(GROQ, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: INSTRUCTION }, { role: 'user', content: prompt }],
      temperature: 0.2,
      reasoning_effort: 'low',
      max_completion_tokens: 700,
    }),
    signal: AbortSignal.timeout(20000),
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: { message: err.name === 'TimeoutError' ? 'timed out' : err.message } }) }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const why = r.status === 401 ? 'the key was rejected' : r.status === 429 ? 'the free rate limit was reached, try again in a minute' : (j.error?.message || `HTTP ${r.status}`);
    return send(res, 502, { error: 'provider_error', message: `The AI service did not answer (${why}).` });
  }
  const answer = String(j.choices?.[0]?.message?.content || '').trim();
  if (!answer) return send(res, 502, { error: 'empty_answer', message: 'The AI service returned an empty answer. Try again.' });
  return send(res, 200, { answer, figures: f, prompt, model: j.model || MODEL, usage: j.usage || null, at: new Date().toISOString() });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') return send(res, 200, { configured: !!process.env.GROQ_API_KEY, key: process.env.GROQ_API_KEY ? 'set (value hidden)' : 'missing', model: MODEL, instruction: INSTRUCTION });
    if (req.method === 'POST') return post(req, res);
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    return send(res, 500, { error: 'server_error', message: `Something went wrong (${err.message}).` });
  }
}
