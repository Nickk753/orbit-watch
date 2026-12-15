// Session 05 · Exercise 01 — "Trace a click from your dashboard to n8n and back".
//
// The Test connection button (Agent tab) calls this server route. The route sends the project name to an
// n8n workflow (POST Webhook → Basic LLM Chain → Respond to Webhook) and returns the workflow's `message`.
// The webhook URL and its secret never reach the browser.
//
// Server settings (enter them yourself in Vercel → Project "orbit-watch" → Settings → Environment Variables):
//   N8N_WEBHOOK_URL      the webhook's PRODUCTION URL (…/webhook/…, not …/webhook-test/…)
//   N8N_WEBHOOK_SECRET   the value of the n8n "Header Auth" credential that protects the webhook
//   N8N_WEBHOOK_HEADER   optional: the header NAME in that credential (default X-Orbit-Watch-Secret)
//
// GET  /api/n8n-hello  → redacted connection check (never returns the URL or the secret)
// POST /api/n8n-hello  → { project_name } → { message, request_id, sent_at, ms }
//
// Every call carries a fresh request_id. It is shown under the greeting in the app and appears in the
// n8n execution's webhook input, so one click can be matched to exactly one run.

import { n8nCfg, requestId, isTestUrl, callN8n } from './_n8n.js';

const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const cleanName = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

async function post(req, res) {
  const c = n8nCfg('N8N_WEBHOOK_URL');
  const missing = [!c.url && 'N8N_WEBHOOK_URL', !c.secret && 'N8N_WEBHOOK_SECRET'].filter(Boolean);
  if (missing.length) return send(res, 503, { error: 'not_configured', message: `The n8n connection is not set up yet: add ${missing.join(' and ')} in Vercel (Settings → Environment Variables), then redeploy.` });

  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const project_name = cleanName(b.project_name) || 'Orbit Watch';
  const request_id = requestId();
  const sent_at = new Date().toISOString();

  const r = await callN8n(c, { task: 'hello', project_name, request_id, sent_at, source: 'orbit-watch' });
  if (!r.ok) return send(res, 502, { error: r.code, n8n_status: r.status, message: r.message, request_id, sent_at, ms: r.ms });

  const j = r.body;
  const message = j && typeof j.message === 'string' ? j.message.trim() : '';
  if (!message) {
    return send(res, 502, {
      error: 'no_message', n8n_status: r.status, request_id, sent_at, ms: r.ms,
      message: j
        ? `n8n answered, but without a "message" field (fields received: ${Object.keys(j).slice(0, 8).join(', ') || 'none'}). In Respond to Webhook, return JSON like { "message": "{{ $json.text }}" }.`
        : 'n8n answered, but not with JSON. Set Respond to Webhook to "JSON" and the webhook to respond "Using Respond to Webhook node".',
    });
  }
  return send(res, 200, { message, project_name, request_id, sent_at, ms: r.ms, n8n_status: r.status });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const c = n8nCfg('N8N_WEBHOOK_URL');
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
