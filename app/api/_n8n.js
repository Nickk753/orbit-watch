// Shared helper for the Session 05 n8n routes. Calls an n8n webhook with the header secret and turns
// every failure into a sentence that says what to check. The URL and the secret never leave the server.

export const DEFAULT_HEADER = 'X-Orbit-Watch-Secret';
const TIMEOUT_MS = 25000;

export const n8nCfg = (urlVar = 'N8N_WEBHOOK_URL') => ({
  urlVar,
  url: (process.env[urlVar] || '').trim(),
  secret: process.env.N8N_WEBHOOK_SECRET || '',
  header: (process.env.N8N_WEBHOOK_HEADER || DEFAULT_HEADER).trim(),
});

export function requestId() {
  const t = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15); // 20261215T003012
  return `ow-${t}-${Math.random().toString(36).slice(2, 6)}`;
}

export const isTestUrl = (url) => /\/webhook-test\//.test(url);

export function explainStatus(status, url, varName = 'N8N_WEBHOOK_URL') {
  if (status === 401 || status === 403) return 'n8n refused the request: the header secret does not match. Check that N8N_WEBHOOK_SECRET in Vercel equals the Header Auth credential value, and that the header name matches.';
  if (status === 404) return isTestUrl(url)
    ? `n8n could not find the webhook: ${varName} is the TEST URL (/webhook-test/). Use the production URL (/webhook/) and publish the workflow.`
    : `n8n could not find the webhook. Is the workflow published (active) since you added this webhook? Is ${varName} the production URL and the method POST?`;
  if (status >= 500) return `n8n returned an error (HTTP ${status}). Open the execution in n8n to see which node failed (often the model credential or the agent's tool).`;
  return `n8n answered with HTTP ${status}.`;
}

// → { ok:true, status, ms, body } (body = parsed JSON object, first item if n8n sent a list, or null) | { ok:false, code, status?, message, ms }
export async function callN8n(cfg, payload) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let r;
  try {
    r = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [cfg.header]: cfg.secret },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  } catch (err) {
    return {
      ok: false, code: 'unreachable', ms: Date.now() - started,
      message: err.name === 'AbortError'
        ? `n8n did not answer within ${TIMEOUT_MS / 1000} seconds. Check the execution in n8n (the model or the agent's tool may be slow or stuck).`
        : `Could not reach n8n. Check that ${cfg.urlVar} is a full https:// address.`,
    };
  } finally {
    clearTimeout(timer);
  }
  const ms = Date.now() - started;
  const text = await r.text();
  if (!r.ok) return { ok: false, code: 'n8n_status', status: r.status, ms, message: explainStatus(r.status, cfg.url, cfg.urlVar) };
  let body;
  try { body = JSON.parse(text); } catch { body = null; }
  if (Array.isArray(body)) body = body[0] ?? null;
  return { ok: true, status: r.status, ms, body };
}
