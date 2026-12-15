// Session 05 · Exercise 03 — "Route a decision and read it back from Supabase".
//
// "Route & save" on a close-approach record calls this route. The server reads the record's fields from Supabase and
// sends them to the n8n decision webhook. In n8n: AI Agent (reads the guide with its tool, structured output
// status/rule_id/reason/question) → Switch on status → ready branch inserts a final row, needs_info branch inserts a
// draft with the follow-up question → Respond to Webhook with the new row's id. Invalid status or a failed tool →
// error response, nothing saved.
//
// This route returns only what n8n confirmed (result_id, status). The app then reads the saved row in a SEPARATE
// call (GET /api/agent-result?id=…), so what you see is the database row, not the webhook's reply.
//
// Server settings (Vercel → Project "orbit-watch" → Settings → Environment Variables):
//   N8N_DECIDE_WEBHOOK_URL  PRODUCTION URL of the decision webhook (third Webhook node in the same workflow)
//   N8N_WEBHOOK_SECRET      same Header Auth secret as Exercises 01-02

import { n8nCfg, requestId, isTestUrl, callN8n } from './_n8n.js';
import { selectionFor, selectionText, isRecordId } from './_selection.js';

const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function post(req, res) {
  const c = n8nCfg('N8N_DECIDE_WEBHOOK_URL');
  const missing = [!c.url && 'N8N_DECIDE_WEBHOOK_URL', !c.secret && 'N8N_WEBHOOK_SECRET'].filter(Boolean);
  if (missing.length) return send(res, 503, { error: 'not_configured', message: `Route & save is not set up yet: add ${missing.join(' and ')} in Vercel (Settings → Environment Variables), then redeploy.` });

  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const id = String(b.conjunction_id || '');
  if (!isRecordId(id)) return send(res, 400, { error: 'bad_request', message: 'Select a close-approach record first.' });

  let selection;
  try { selection = await selectionFor(id); } catch (err) { return send(res, 502, { error: 'db_failed', message: `Could not read the record from the database (${err.message}).` }); }
  if (!selection) return send(res, 404, { error: 'not_found', message: `Record ${id} was not found.` });

  const request_id = requestId();
  const sent_at = new Date().toISOString();
  const r = await callN8n(c, { task: 'decide', request_id, sent_at, source: 'orbit-watch', conjunction_id: id, selection, selection_text: selectionText(selection) });
  const base = { request_id, sent_at, conjunction_id: id };
  if (!r.ok) return send(res, 502, { ...base, error: r.code, n8n_status: r.status, ms: r.ms, message: r.message });

  const j = r.body || {};
  // The workflow's own error branch (invalid status / guide unreadable) answers { ok:false, error:"…" }.
  if (j.ok === false || (j.error && !j.result_id)) {
    return send(res, 422, { ...base, error: 'workflow_rejected', ms: r.ms, message: `The workflow did not save a result: ${String(j.error || j.message || 'no reason given').slice(0, 300)}` });
  }
  const result_id = String(j.result_id ?? j.id ?? '');
  if (!UUID.test(result_id)) {
    return send(res, 502, { ...base, error: 'no_result_id', ms: r.ms,
      message: `n8n answered without a saved row id (fields received: ${Object.keys(j).slice(0, 8).join(', ') || 'none'}). In each branch's Respond to Webhook, return { "ok": true, "result_id": "{{ $json.id }}", "status": "{{ $json.status }}" }.` });
  }
  return send(res, 200, { ...base, result_id, status: j.status ?? null, ms: r.ms, n8n_status: r.status });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const c = n8nCfg('N8N_DECIDE_WEBHOOK_URL');
      return send(res, 200, {
        configured: !!(c.url && c.secret),
        webhook_url: c.url ? `set (hidden)${isTestUrl(c.url) ? ', but it is the TEST URL' : ''}` : 'missing',
        secret: c.secret ? 'set (value hidden)' : 'missing',
        header_name: c.header,
      });
    }
    if (req.method === 'POST') return await post(req, res);
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    return send(res, 500, { error: 'server_error', message: `Something went wrong (${err.message}).` });
  }
}
