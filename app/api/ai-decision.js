// Session 04 · Ex 03 "AI proposes, you approve" — step 2: a person approves or rejects the proposal.
//
// POST /api/ai-decision { proposal, sig, decision: "approve" | "reject", decided_by, lab_phrase }
//   - checks the signature (the draft is exactly what the AI proposed), the lab phrase, and that the proposal
//     was not decided before;
//   - reject: runs nothing, only records the decision;
//   - approve: FIRST records who approved, when and which action in Supabase (ai_decision_log, result "running").
//     If that record cannot be written, nothing runs. Then it runs the EXISTING Session 3 action code
//     (share-finding / assign-investigation / report-issue) and stores the result on the same record.
//   - after the record is complete, Trello gets a card (TRELLO_* settings): approved → the concrete task (which maneuver
//     decisions to make, from the database); rejected → a record that nothing ran. Supabase stays the source of truth.
// GET /api/ai-decision → the last 10 recorded decisions (public read).

import { createHash, timingSafeEqual } from 'node:crypto';
import { sign } from './ai-suggest.js';
import shareFinding from './share-finding.js';
import assignInvestigation from './assign-investigation.js';
import reportIssue from './report-issue.js';
import { runQuery } from './_query.js';

const SB_URL = process.env.VITE_SUPABASE_URL || 'https://xglluiuymeqzlykvauft.supabase.co';
const SB_KEY = process.env.VITE_SUPABASE_KEY || 'sb_publishable_NHMHR3WqfGaFKCE1jzLSfw_2vfhDDHM'; // public
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' };
const APP = 'https://orbit-watch-rosy.vercel.app/?period=next30';
const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const sha = (t) => createHash('sha256').update(String(t)).digest();
const lab = () => process.env.LAB_ACCESS_KEY || '';
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Call an existing Vercel handler in-process with a POST body, and capture its answer.
function invoke(handler, body) {
  return new Promise((resolve, reject) => {
    let code = 200;
    const res = { status(c) { code = c; return this; }, setHeader() { return this; }, json(b) { resolve({ code, body: b }); } };
    Promise.resolve(handler({ method: 'POST', body, query: {} }, res)).catch(reject);
  });
}

async function log(p, decision, by, result) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/log_ai_decision`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ p_key: lab(), p_proposal_id: p.proposal_id, p_decision: decision, p_decided_by: by, p_action: p.action, p_rule: p.rule, p_draft_title: p.title, p_result_status: result.status, p_result_ref: result.ref, p_model: p.model }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { status: 'error', message: j.message || `HTTP ${r.status}` };
  return j;
}

async function finish(p, result) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/finish_ai_decision`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ p_key: lab(), p_proposal_id: p.proposal_id, p_result_status: result.status, p_result_ref: result.ref }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { status: 'error', message: j.message || `HTTP ${r.status}` };
  return j;
}

// After a decision is recorded, put it on the Trello list (same list as Session 3 "Assign investigation").
// Approved → an actionable TASK card: decide the maneuver for each high-risk close approach still awaiting a
//   decision (next 30 days), earliest first, as a checklist, due on the earliest time of closest approach.
//   Every satellite, object, date and Pc is read from the database here, not written by the AI.
// Rejected → a short record card ("nothing was run").
// Supabase ai_decision_log stays the source of truth; if Trello fails, the decision and the action are unaffected.
const NEXT30 = { start: '2026-11-10', end: '2026-12-09' };

async function openDecisions(plane) {
  const filters = [
    { column: 'tca_date', op: 'gte', value: NEXT30.start }, { column: 'tca_date', op: 'lte', value: NEXT30.end },
    { column: 'risk_tier', op: 'eq', value: 'High' }, { column: 'status', op: 'eq', value: 'Awaiting decision' },
    ...(plane ? [{ column: 'plane', op: 'eq', value: plane }] : []),
  ];
  const q = await runQuery({ table: 'conjunctions', filters, columns: ['conjunction_id', 'tca_date', 'satellite_name', 'plane', 'object_name', 'pc', 'miss_distance_m'], order_by: { column: 'tca_date' }, limit: 50 });
  return q.rows;
}

async function trelloPost(path, body) {
  const key = process.env.TRELLO_API_KEY, token = process.env.TRELLO_TOKEN;
  const r = await fetch(`https://api.trello.com/1${path}?key=${encodeURIComponent(key)}&token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return j;
}

const item = (r) => `${r.conjunction_id}: ${r.satellite_name} (plane ${r.plane}) vs ${r.object_name}, closest approach ${r.tca_date}, Pc ${r.pc}, miss ${r.miss_distance_m} m. Decide: maneuver or monitor.`;

async function mirrorToTrello(entry, p) {
  if (!process.env.TRELLO_API_KEY || !process.env.TRELLO_TOKEN || !process.env.TRELLO_LIST_ID || !entry) return { status: 'skipped', message: 'Trello not configured or nothing recorded.' };
  const footer = `Decision #${entry.decision_id}: ${entry.decision} by ${entry.decided_by} at ${entry.decided_at} (UTC). AI action: ${entry.action} → ${entry.result_status || ''}${entry.result_ref ? ` (${entry.result_ref})` : ''}.\nRule: ${entry.rule}\nSource of truth: Supabase ai_decision_log #${entry.decision_id}. Close approaches are synthetic course data. ${APP}`;
  try {
    if (entry.decision !== 'approved') {
      const c = await trelloPost('/cards', { idList: process.env.TRELLO_LIST_ID, pos: 'top', name: `[Rejected, nothing run] AI proposal: ${entry.draft_title}`.slice(0, 200), desc: footer });
      return { status: 'copied', url: c.shortUrl || c.url || null };
    }
    const rows = await openDecisions(p.plane);
    if (!rows.length) {
      const c = await trelloPost('/cards', { idList: process.env.TRELLO_LIST_ID, pos: 'top', name: `Check: no high-risk close approach awaits a decision${p.plane ? ` in plane ${p.plane}` : ''} (next 30 days)`, desc: footer });
      return { status: 'copied', url: c.shortUrl || c.url || null, tasks: 0 };
    }
    const first = rows[0];
    const name = `Decide maneuver for ${first.satellite_name} vs ${first.object_name} by ${first.tca_date}${rows.length > 1 ? ` (+${rows.length - 1} more high-risk awaiting decision)` : ''}`.slice(0, 200);
    const desc = [
      `Task: decide maneuver or monitor for each high-risk close approach (Pc >= 1e-4) still "Awaiting decision" in the next 30 days${p.plane ? `, plane ${p.plane}` : ''}, earliest first. Tick each item in the checklist when decided, and update its status in Orbit Watch.`,
      '',
      ...rows.map((r, i) => `${i + 1}. ${item(r)}`),
      '',
      `Why: ${p.why || ''}`,
      '',
      footer,
    ].join('\n');
    const c = await trelloPost('/cards', { idList: process.env.TRELLO_LIST_ID, pos: 'top', name, desc: desc.slice(0, 16000), due: `${first.tca_date}T00:00:00.000Z` });
    const cl = await trelloPost(`/cards/${c.id}/checklists`, { name: 'Maneuver decisions (earliest first)' });
    for (const r of rows) await trelloPost(`/checklists/${cl.id}/checkItems`, { name: item(r).slice(0, 300) });
    return { status: 'copied', url: c.shortUrl || c.url || null, tasks: rows.length };
  } catch (e) { return { status: 'failed', message: e.message }; }
}

async function already(id) {
  const r = await fetch(`${SB_URL}/rest/v1/ai_decision_log?proposal_id=eq.${id}&select=decision,decided_by,decided_at`, { headers: H });
  if (!r.ok) throw new Error(`decision log not readable (HTTP ${r.status}); run migration 007 first`);
  return (await r.json())[0] || null;
}

async function run(p, phrase) {
  const common = { confirm: true, request_id: p.proposal_id, lab_phrase: phrase, link: APP };
  const footer = `\n\nProposed by AI (${p.model}) because: ${p.rule}. Approved in Orbit Watch.`;
  if (p.action === 'email') {
    const to = (process.env.LAB_EMAIL_TO || '').split(',')[0].trim();
    const { code, body } = await invoke(shareFinding, { ...common, to, subject: p.title, message: p.body + footer, scope: { period: 'next30', plane: null, objType: null } });
    return { ok: code === 200, code, status: code === 200 ? 'sent' : 'failed', ref: body.id ? `resend:${body.id}` : null, detail: body };
  }
  if (p.action === 'trello') {
    const { code, body } = await invoke(assignInvestigation, { ...common, title: p.title, description: p.body + footer, segment: { kind: 'plane', value: p.plane, period: 'next30', objType: null } });
    return { ok: code === 200, code, status: code === 200 ? 'created' : 'failed', ref: body.url || null, detail: body };
  }
  const { code, body } = await invoke(reportIssue, { ...common, conjunction_id: p.conjunction_id, title: p.title, body: p.body + footer });
  return { ok: code === 200, code, status: code === 200 ? 'opened' : 'failed', ref: body.url || null, detail: body };
}

async function post(req, res) {
  if (lab().length < 32) return send(res, 503, { error: 'not_configured', message: 'LAB_ACCESS_KEY is not set in Vercel. Nothing was run.' });
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const p = b.proposal || {};
  if (!same(String(b.sig || ''), sign(p))) return send(res, 400, { error: 'bad_signature', message: 'This proposal was changed after the AI made it, or it is not from this server. Nothing was run.' });
  if (Date.now() - Date.parse(p.created_at) > 2 * 3600 * 1000) return send(res, 400, { error: 'expired', message: 'This proposal is older than 2 hours. Reload for a fresh one. Nothing was run.' });
  if (!['approve', 'reject'].includes(b.decision)) return send(res, 400, { error: 'bad_decision', message: 'Choose Approve or Reject.' });
  const by = String(b.decided_by || '').trim().slice(0, 80);
  if (by.length < 2) return send(res, 400, { error: 'no_name', message: 'Type your name so the decision records who made it. Nothing was run.' });
  if (typeof b.lab_phrase !== 'string' || !timingSafeEqual(sha(b.lab_phrase), sha(lab()))) return send(res, 401, { error: 'bad_lab_phrase', message: 'The lab phrase is not correct. Nothing was run.' });

  let prior;
  try { prior = await already(p.proposal_id); } catch (e) { return send(res, 503, { error: 'log_unavailable', message: `${e.message}. Nothing was run.` }); }
  if (prior) return send(res, 409, { error: 'already_decided', message: `Already ${prior.decision} by ${prior.decided_by} at ${prior.decided_at}. Nothing was run.` });

  if (b.decision === 'reject') {
    const l = await log(p, 'rejected', by, { status: 'not run', ref: null });
    const trello = l.status === 'logged' ? await mirrorToTrello(l.entry, p) : { status: 'skipped' };
    return send(res, l.status === 'logged' ? 200 : 502, { decision: 'rejected', ran: false, log: l, trello });
  }
  // Record the approval before anything runs: no record, no action.
  const l = await log(p, 'approved', by, { status: 'running', ref: null });
  if (l.status !== 'logged') return send(res, l.status === 'duplicate' ? 409 : 502, { error: 'not_logged', message: `The approval could not be recorded (${l.message || l.status}). Nothing was run.`, log: l });
  const result = await run(p, b.lab_phrase);
  const f = await finish(p, result);
  const final = f.status === 'logged' ? f : l;
  const trello = await mirrorToTrello(final.entry, p);
  return send(res, result.ok ? 200 : result.code || 502, { decision: 'approved', ran: true, result, log: final, result_saved: f.status === 'logged', trello });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const r = await fetch(`${SB_URL}/rest/v1/ai_decision_log?select=*&order=decided_at.desc&limit=10`, { headers: H });
      return send(res, r.ok ? 200 : 503, r.ok ? { decisions: await r.json() } : { error: 'log_unavailable', message: 'Decision log not found: run migration 007 in Supabase.' });
    }
    if (req.method === 'POST') return post(req, res);
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    return send(res, 500, { error: 'server_error', message: `${err.message}. Check the decision log before retrying.` });
  }
}
