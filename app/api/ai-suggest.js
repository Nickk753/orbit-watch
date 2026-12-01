// Session 04 · Ex 03 "AI proposes, you approve" — step 1: check the rule and let the AI propose one action.
//
// Rule (checked every time the dashboard loads): fleet-wide High-risk share for the next 30 days is at least
// RULE_FACTOR × the last 30 days (default 1.5, i.e. +50 %). Override for a test with ?factor=… (e.g. 3 to see "no alert").
// When the rule is met, the server sends Groq the exact figures (computed here from Supabase) and the list of
// Session 3 actions; Groq picks ONE and writes a short draft. Every number in the draft is checked against the figures.
// Nothing is executed here: the proposal is signed and returned; only /api/ai-decision runs it, after a person approves.
//
// Server settings: GROQ_API_KEY, LAB_ACCESS_KEY (signs proposals so the approved draft is exactly the proposed one).
// GET /api/ai-suggest[?factor=1.5]

import { createHmac, randomUUID } from 'node:crypto';
import { figuresFor } from './explain-kpi.js';
import { groqChat, unverifiedNumbers, MODEL } from './_grounding.js';
import { runQuery } from './_query.js';

const DEFAULT_FACTOR = Number(process.env.AI_RULE_FACTOR) || 1.5;
const NEXT = { start: '2026-11-10', end: '2026-12-09' };
const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
export const sign = (obj) => createHmac('sha256', process.env.LAB_ACCESS_KEY || '').update(JSON.stringify(obj)).digest('hex');

const ACTIONS = `Actions you can choose from (choose exactly one):
- "email": email the finding to the operations team (Session 3 "Share finding", sent with Resend).
- "trello": create an investigation task card for ONE orbital plane (Session 3 "Assign investigation", Trello). Needs "plane" (1-6).
- "github": open a data-issue ticket about ONE close-approach record (Session 3 "Report data issue", GitHub issue). Needs "conjunction_id" from the list.
(Changing a number in the data is not offered: data changes need documented evidence and a person.)`;

const SYSTEM = `You help the operations lead of the Iridium NEXT satellite fleet. An alert rule fired on the Orbit Watch dashboard.
Choose the ONE action from the list that best helps the lead act on it, and write a short draft for it.
Rules: use only the figures given, copied exactly (no new numbers, no calculations, no rounding). Say why in one sentence. Any cause is a guess: label it "Hypothesis:". Mention that close approaches are synthetic course data.
Reply with JSON only, no other text: {"action":"email|trello|github","why":"…","title":"…","body":"…","plane":<1-6 or null>,"conjunction_id":"<id or null>"}
Title at most 90 characters. Body at most 120 words, plain text, may use "- " bullets.`;

export async function ruleCheck(factor) {
  const f = await figuresFor({ period: 'next30', plane: null, objType: null });
  const prev = Number(f.previous_value), cur = Number(f.this_value);
  const ratio = prev > 0 ? Math.round((cur / prev) * 100) / 100 : null;
  const triggered = prev > 0 ? cur >= prev * factor : cur > 0;
  return { f, ratio, triggered, text: `High-risk share, next 30 days vs last 30 days (whole fleet) ≥ ${factor}× (${Math.round((factor - 1) * 100)} % higher)` };
}

async function facts(f, ratio) {
  const range = [{ column: 'tca_date', op: 'gte', value: NEXT.start }, { column: 'tca_date', op: 'lte', value: NEXT.end }];
  const [byPlane, bySource, awaiting] = await Promise.all([
    runQuery({ table: 'conjunctions', filters: [...range, { column: 'risk_tier', op: 'eq', value: 'High' }], group_by: ['plane'], metrics: [{ fn: 'count' }], order_by: { column: 'count', desc: true } }),
    runQuery({ table: 'conjunctions', filters: [...range, { column: 'risk_tier', op: 'eq', value: 'High' }], group_by: ['source_group'], metrics: [{ fn: 'count' }], order_by: { column: 'count', desc: true } }),
    runQuery({ table: 'conjunctions', filters: [...range, { column: 'risk_tier', op: 'eq', value: 'High' }, { column: 'status', op: 'eq', value: 'Awaiting decision' }], columns: ['conjunction_id', 'tca_date', 'satellite_name', 'plane', 'object_name', 'pc'], order_by: { column: 'tca_date' }, limit: 50 }),
  ]);
  const text = [
    `What happened: High-risk share of close approaches (whole fleet, 80 satellites) is ${f.this_value}% for the next 30 days (10 Nov – 9 Dec 2026), vs ${f.previous_value}% in the last 30 days (11 Oct – 9 Nov 2026): ${f.high_risk_events.this} high-risk of ${f.close_approaches.this} close approaches vs ${f.high_risk_events.previous} of ${f.close_approaches.previous}. Ratio ${ratio}×, change +${f.change_pp} percentage points.`,
    `High-risk close approaches next 30 days by plane: ${byPlane.rows.map((r) => `plane ${r.plane}: ${r.count}`).join(', ')}.`,
    `By debris source / object group: ${bySource.rows.map((r) => `${r.source_group}: ${r.count}`).join(', ')}.`,
    `High-risk close approaches awaiting a maneuver decision (${awaiting.rows.length}, earliest first): ${awaiting.rows.map((r) => `${r.conjunction_id} ${r.tca_date} ${r.satellite_name} (plane ${r.plane}) vs ${r.object_name}, Pc ${r.pc}`).join('; ')}.`,
    'Data: orbits real (CelesTrak); close approaches synthetic (seed 20261110), course project.',
  ].join('\n');
  return { text, planes: byPlane.rows.map((r) => r.plane), ids: awaiting.rows.map((r) => r.conjunction_id) };
}

function parse(s) {
  const m = String(s || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in answer');
  return JSON.parse(m[0]);
}

function validate(p, fx) {
  const errs = [];
  if (!['email', 'trello', 'github'].includes(p.action)) errs.push('action must be email, trello or github');
  if (!p.title || !p.body || !p.why) errs.push('title, body and why are required');
  if (p.action === 'trello' && !fx.planes.includes(Number(p.plane))) errs.push(`plane must be one of ${fx.planes.join(', ')}`);
  if (p.action === 'github' && !fx.ids.includes(String(p.conjunction_id))) errs.push(`conjunction_id must be one of ${fx.ids.join(', ')}`);
  const bad = unverifiedNumbers(`${p.title}\n${p.body}\n${p.why}`, fx.text, 'Iridium NEXT 80 30 Session 3');
  if (bad.length) errs.push(`these numbers are not in the figures: ${bad.join(', ')}`);
  return errs;
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(res, 405, { error: 'method_not_allowed' }); }
    const key = process.env.GROQ_API_KEY || '';
    const lab = process.env.LAB_ACCESS_KEY || '';
    const qf = Number(req.query?.factor);
    const factor = qf >= 1 && qf <= 20 ? qf : DEFAULT_FACTOR;
    const rule = await ruleCheck(factor);
    const base = { rule: rule.text, factor, values: { this: rule.f.this_value, previous: rule.f.previous_value, ratio: rule.ratio }, triggered: rule.triggered, checked_at: new Date().toISOString() };
    if (!rule.triggered) return send(res, 200, base);
    if (!key || lab.length < 32) return send(res, 503, { ...base, error: 'not_configured', message: `AI suggestions need ${[!key && 'GROQ_API_KEY', lab.length < 32 && 'LAB_ACCESS_KEY'].filter(Boolean).join(' and ')} in Vercel.` });

    const fx = await facts(rule.f, rule.ratio);
    const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: `${fx.text}\n\n${ACTIONS}` }];
    let p, errs = ['not tried'], model = MODEL;
    for (let attempt = 0; attempt < 2 && errs.length; attempt++) {
      const out = await groqChat(key, messages, { maxTokens: 900 });
      model = out.model;
      try { p = parse(out.message.content); errs = validate(p, fx); } catch (e) { errs = [e.message]; }
      if (errs.length) messages.push({ role: 'assistant', content: String(out.message.content || '') }, { role: 'user', content: `Fix this and reply with JSON only: ${errs.join('; ')}.` });
    }
    if (errs.length) return send(res, 502, { ...base, error: 'no_valid_proposal', message: `The AI could not produce a proposal that passes the checks (${errs.join('; ')}). Nothing was proposed.` });

    const proposal = {
      proposal_id: randomUUID(), created_at: new Date().toISOString(), rule: `${rule.text}: ${rule.f.this_value}% vs ${rule.f.previous_value}% (${rule.ratio}×)`,
      action: p.action, why: String(p.why).slice(0, 400), title: String(p.title).slice(0, 120), body: String(p.body).slice(0, 2000),
      plane: p.action === 'trello' ? Number(p.plane) : null, conjunction_id: p.action === 'github' ? String(p.conjunction_id) : null, model,
    };
    return send(res, 200, { ...base, proposal, sig: sign(proposal), facts: fx.text });
  } catch (err) {
    return send(res, err.status || 500, { error: 'server_error', message: err.message });
  }
}
