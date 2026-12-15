// Session 05 · Exercise 02 — "Give your agent a reference file".
//
// "Check with agent" on a close-approach record (Level 3 detail) calls this route. The server re-reads the
// record's fields from Supabase (never from the browser), sends them to n8n, where an AI Agent reads the
// project guide (public/guides/close-approach-review.md) with a read tool and applies its named rule.
// The route returns the rule ID, the result and the supporting evidence, plus the exact fields it sent.
//
// Server settings (Vercel → Project "orbit-watch" → Settings → Environment Variables):
//   N8N_ASSESS_WEBHOOK_URL  PRODUCTION URL of the agent webhook (second Webhook node in the same workflow)
//   N8N_WEBHOOK_SECRET      same Header Auth secret as Exercise 01 (optional N8N_WEBHOOK_HEADER as well)
//
// GET  /api/n8n-assess                     → redacted settings check + guide URL
// POST /api/n8n-assess { conjunction_id }  → { rule_id, result, evidence, selection, guide, request_id, … }

import { n8nCfg, requestId, isTestUrl, callN8n } from './_n8n.js';

const SB_URL = process.env.VITE_SUPABASE_URL || 'https://xglluiuymeqzlykvauft.supabase.co';
const SB_KEY = process.env.VITE_SUPABASE_KEY || 'sb_publishable_NHMHR3WqfGaFKCE1jzLSfw_2vfhDDHM'; // public, read-only
const GUIDE_PATH = '/guides/close-approach-review.md';
const PUBLIC_ORIGIN = 'https://orbit-watch-rosy.vercel.app'; // stable URL the n8n tool reads

const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const sb = async (path) => {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
  if (!r.ok) throw new Error(`Supabase HTTP ${r.status}`);
  return r.json();
};
const empty = (v) => v == null || v === '';

// The selection, read from the database. Order matters only for readability; the guide sets the check order.
async function selectionFor(id) {
  const [rows, man] = await Promise.all([
    sb(`v_conjunction?conjunction_id=eq.${id}&select=conjunction_id,satellite_name,plane,object_name,object_type,tca_utc,miss_distance_m,relative_velocity_kms,pc,risk_tier,combined_sigma_m,hard_body_radius_m,status,revision`),
    sb(`fact_maneuver?conjunction_id=eq.${id}&maneuver_type=eq.Collision%20avoidance&select=maneuver_id,status&order=maneuver_id`),
  ]);
  const c = rows[0];
  if (!c) return null;
  return {
    conjunction_id: c.conjunction_id,
    satellite: `${c.satellite_name} (plane ${c.plane})`,
    other_object: c.object_name,
    other_object_type: c.object_type,
    tca_utc: c.tca_utc,
    miss_distance_m: c.miss_distance_m,
    pc: c.pc,
    risk_tier: c.risk_tier,
    combined_sigma_m: c.combined_sigma_m,
    relative_velocity_kms: c.relative_velocity_kms,
    status: c.status,
    maneuver_id: man[0]?.maneuver_id ?? null,
  };
}

const selectionText = (s) => Object.entries(s).map(([k, v]) => `${k}: ${empty(v) ? '(empty)' : v}`).join('\n');

// What the app itself sees in the published guide right now (shown beside the agent's answer, so a
// before/after screenshot quotes the rule that was live). The agent reads the same URL with its own tool.
async function guideNow() {
  try {
    const r = await fetch(`${PUBLIC_ORIGIN}${GUIDE_PATH}`, { cache: 'no-store' });
    if (!r.ok) return { url: `${PUBLIC_ORIGIN}${GUIDE_PATH}`, readable: false };
    const t = await r.text();
    const version = (t.match(/^Version:\s*(.+)$/m) || [])[1]?.trim() || '?';
    const rules = [...t.matchAll(/^## (R\d+)\s*·\s*(.+)$/gm)].map((m) => ({ id: m[1], name: m[2].trim() }));
    const r1Fields = ((t.split(/^## R1.*$/m)[1] || '').split(/^## /m)[0].match(/^\d+\.\s+([a-z_]+)/gm) || []).map((x) => x.replace(/^\d+\.\s+/, ''));
    return { url: `${PUBLIC_ORIGIN}${GUIDE_PATH}`, readable: true, version, rules, r1_fields: r1Fields };
  } catch {
    return { url: `${PUBLIC_ORIGIN}${GUIDE_PATH}`, readable: false };
  }
}

// The agent is asked for JSON; accept it inside code fences or with text around it.
function parseAnswer(text) {
  const s = String(text || '').trim();
  const m = s.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]);
      const rule_id = String(j.rule_id ?? j.rule ?? '').trim();
      const result = String(j.result ?? '').trim();
      const evidence = typeof j.evidence === 'string' ? j.evidence.trim() : JSON.stringify(j.evidence ?? '');
      if (rule_id || result) return { rule_id, result, evidence, parsed: true };
    } catch { /* fall through */ }
  }
  return { rule_id: (s.match(/\bR\d+\b/) || [''])[0], result: s, evidence: '', parsed: false };
}

async function post(req, res) {
  const c = n8nCfg('N8N_ASSESS_WEBHOOK_URL');
  const missing = [!c.url && 'N8N_ASSESS_WEBHOOK_URL', !c.secret && 'N8N_WEBHOOK_SECRET'].filter(Boolean);
  if (missing.length) return send(res, 503, { error: 'not_configured', message: `The agent check is not set up yet: add ${missing.join(' and ')} in Vercel (Settings → Environment Variables), then redeploy.` });

  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const id = String(b.conjunction_id || '');
  if (!/^C\d{6}$/.test(id)) return send(res, 400, { error: 'bad_request', message: 'Select a close-approach record first.' });

  let selection;
  try { selection = await selectionFor(id); } catch (err) { return send(res, 502, { error: 'db_failed', message: `Could not read the record from the database (${err.message}).` }); }
  if (!selection) return send(res, 404, { error: 'not_found', message: `Record ${id} was not found.` });

  const request_id = requestId();
  const sent_at = new Date().toISOString();
  const selection_text = selectionText(selection);
  const [r, guide] = await Promise.all([
    callN8n(c, { task: 'assess', request_id, sent_at, source: 'orbit-watch', conjunction_id: id, selection, selection_text }),
    guideNow(),
  ]);
  const base = { request_id, sent_at, selection, selection_text, guide };
  if (!r.ok) return send(res, 502, { ...base, error: r.code, n8n_status: r.status, ms: r.ms, message: r.message });

  const j = r.body;
  const raw = j && (typeof j.message === 'string' ? j.message : typeof j.output === 'string' ? j.output : null);
  if (raw == null) {
    return send(res, 502, { ...base, error: 'no_message', n8n_status: r.status, ms: r.ms,
      message: j ? `n8n answered without a "message" field (fields received: ${Object.keys(j).slice(0, 8).join(', ') || 'none'}). In Respond to Webhook, return { "message": $json.output, … }.`
        : 'n8n answered, but not with JSON. Set Respond to Webhook to "JSON".' });
  }
  const a = parseAnswer(raw);
  const unavailable = /unavailable/i.test(a.result) || (!a.parsed && /unavailable/i.test(raw));
  return send(res, 200, { ...base, ...a, unavailable, raw, n8n_status: r.status, ms: r.ms });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const c = n8nCfg('N8N_ASSESS_WEBHOOK_URL');
      return send(res, 200, {
        configured: !!(c.url && c.secret),
        webhook_url: c.url ? `set (hidden)${isTestUrl(c.url) ? ', but it is the TEST URL' : ''}` : 'missing',
        secret: c.secret ? 'set (value hidden)' : 'missing',
        header_name: c.header,
        guide_url: `${PUBLIC_ORIGIN}${GUIDE_PATH}`,
      });
    }
    if (req.method === 'POST') return await post(req, res);
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    return send(res, 500, { error: 'server_error', message: `Something went wrong (${err.message}).` });
  }
}
