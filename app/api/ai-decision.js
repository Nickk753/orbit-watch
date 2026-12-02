// Session 04 · Ex 03 "AI proposes, you approve" — step 2: a person approves or rejects the proposal.
//
// POST /api/ai-decision { proposal, sig, decision: "approve" | "reject", decided_by, lab_phrase }
//   - checks the signature (the draft is exactly what the AI proposed), the lab phrase, and that the proposal
//     was not decided before;
//   - reject: runs nothing, only records the decision;
//   - approve: FIRST records who approved, when and which action in Supabase (ai_decision_log, result "running").
//     If that record cannot be written, nothing runs. Then it runs the EXISTING Session 3 action code
//     (share-finding / assign-investigation / report-issue) and stores the result on the same record.
//   - after the record is complete, a copy is added as a Trello card (TRELLO_* settings); Supabase stays the source of truth.
// GET /api/ai-decision → the last 10 recorded decisions (public read).

import { createHash, timingSafeEqual } from 'node:crypto';
import { sign } from './ai-suggest.js';
import shareFinding from './share-finding.js';
import assignInvestigation from './assign-investigation.js';
import reportIssue from './report-issue.js';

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

// Copy of a recorded decision as a Trello card (same list as Session 3 "Assign investigation").
// Supabase ai_decision_log stays the source of truth; this mirror runs only AFTER the record exists,
// and if Trello fails the decision and the action are unaffected.
async function mirrorToTrello(entry) {
  const key = process.env.TRELLO_API_KEY, token = process.env.TRELLO_TOKEN, list = process.env.TRELLO_LIST_ID;
  if (!key || !token || !list || !entry) return { status: 'skipped', message: 'Trello not configured or nothing recorded.' };
  const name = `[AI decision #${entry.decision_id}] ${entry.decision} · ${entry.action} · by ${entry.decided_by}`.slice(0, 200);
  const desc = [
    `Decision: ${entry.decision} by ${entry.decided_by}`,
    `When (UTC): ${entry.decided_at}`,
    `Action proposed: ${entry.action}`,
    `Draft: ${entry.draft_title}`,
    `Result: ${entry.result_status || ''}${entry.result_ref ? ` (${entry.result_ref})` : ''}`,
    `Rule: ${entry.rule}`,
    `Model: ${entry.model || ''}`,
    `Proposal ID: ${entry.proposal_id}`,
    '',
    `Copy of the decision log. Source of truth: Supabase ai_decision_log #${entry.decision_id}. ${APP}`,
  ].join('\n');
  try {
    const r = await fetch(`https://api.trello.com/1/cards?key=${encodeURIComponent(key)}&token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idList: list, name, desc, pos: 'top' }),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { status: 'copied', url: j.shortUrl || j.url || null } : { status: 'failed', message: j.message || `HTTP ${r.status}` };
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
    const trello = l.status === 'logged' ? await mirrorToTrello(l.entry) : { status: 'skipped' };
    return send(res, l.status === 'logged' ? 200 : 502, { decision: 'rejected', ran: false, log: l, trello });
  }
  // Record the approval before anything runs: no record, no action.
  const l = await log(p, 'approved', by, { status: 'running', ref: null });
  if (l.status !== 'logged') return send(res, l.status === 'duplicate' ? 409 : 502, { error: 'not_logged', message: `The approval could not be recorded (${l.message || l.status}). Nothing was run.`, log: l });
  const result = await run(p, b.lab_phrase);
  const f = await finish(p, result);
  const final = f.status === 'logged' ? f : l;
  const trello = await mirrorToTrello(final.entry);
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
