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

const DEFAULT_HEADER = 'X-Orbit-Watch-Secret';
const TIMEOUT_MS = 25000;

const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const cfg = () => ({
  url: (process.env.N8N_WEBHOOK_URL || '').trim(),
  secret: process.env.N8N_WEBHOOK_SECRET || '',
  header: (process.env.N8N_WEBHOOK_HEADER || DEFAULT_HEADER).trim(),
});

function requestId() {
  const t = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15); // 20261215T003012
  return `ow-${t}-${Math.random().toString(36).slice(2, 6)}`;
}

function cleanName(v) {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, 60);
}

// Turn n8n's HTTP status into a sentence that says what to check.
function explainStatus(status, url) {
  const test = /\/webhook-test\//.test(url);
  if (status === 401 || status === 403) return 'n8n refused the request: the header secret does not match. Check that N8N_WEBHOOK_SECRET in Vercel equals the Header Auth credential value, and that the header name matches.';
  if (status === 404) return test
    ? 'n8n could not find the webhook: N8N_WEBHOOK_URL is the TEST URL (/webhook-test/). Use the production URL (/webhook/) and publish the workflow.'
    : 'n8n could not find the webhook. Is the workflow published (active)? Is N8N_WEBHOOK_URL the production URL and the method POST?';
  if (status >= 500) return `n8n returned an error (HTTP ${status}). Open the execution in n8n to see which node failed (often the model credential).`;
  return `n8n answered with HTTP ${status}.`;
}

async function post(req, res) {
  const c = cfg();
  const missing = [!c.url && 'N8N_WEBHOOK_URL', !c.secret && 'N8N_WEBHOOK_SECRET'].filter(Boolean);
  if (missing.length) return send(res, 503, { error: 'not_configured', message: `The n8n connection is not set up yet: add ${missing.join(' and ')} in Vercel (Settings → Environment Variables), then redeploy.` });

  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const project_name = cleanName(b.project_name) || 'Orbit Watch';
  const request_id = requestId();
  const sent_at = new Date().toISOString();
  const started = Date.now();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let r;
  try {
    r = await fetch(c.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [c.header]: c.secret },
      body: JSON.stringify({ project_name, request_id, sent_at, source: 'orbit-watch' }),
      signal: ctrl.signal,
    });
  } catch (err) {
    const msg = err.name === 'AbortError'
      ? `n8n did not answer within ${TIMEOUT_MS / 1000} seconds. Check the execution in n8n (the model may be slow or stuck).`
      : 'Could not reach n8n. Check that N8N_WEBHOOK_URL is a full https:// address.';
    return send(res, 502, { error: 'unreachable', message: msg, request_id, sent_at });
  } finally {
    clearTimeout(timer);
  }

  const ms = Date.now() - started;
  const text = await r.text();
  if (!r.ok) return send(res, 502, { error: 'n8n_status', n8n_status: r.status, message: explainStatus(r.status, c.url), request_id, sent_at, ms });

  let j;
  try { j = JSON.parse(text); } catch { j = null; }
  if (Array.isArray(j)) j = j[0]; // "Respond with all incoming items" returns a list
  const message = j && typeof j.message === 'string' ? j.message.trim() : '';
  if (!message) {
    return send(res, 502, {
      error: 'no_message', n8n_status: r.status, request_id, sent_at, ms,
      message: j
        ? `n8n answered, but without a "message" field (fields received: ${Object.keys(j).slice(0, 8).join(', ') || 'none'}). In Respond to Webhook, return JSON like { "message": "{{ $json.text }}" }.`
        : 'n8n answered, but not with JSON. Set Respond to Webhook to "JSON" and the webhook to respond "Using Respond to Webhook node".',
    });
  }
  return send(res, 200, { message, project_name, request_id, sent_at, ms, n8n_status: r.status });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const c = cfg();
      return send(res, 200, {
        configured: !!(c.url && c.secret),
        webhook_url: c.url ? `set (hidden)${/\/webhook-test\//.test(c.url) ? ', but it is the TEST URL' : ''}` : 'missing',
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
