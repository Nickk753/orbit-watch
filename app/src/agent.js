// Session 05 — Agent tab. Exercise 01: the Test connection button sends a project name to the n8n workflow
// through the server route api/n8n-hello.js and shows the returned greeting (or a clear error).
// The request id shown under the answer is also in the n8n execution input, so a click can be matched to its run.

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function out(html, kind = '') {
  const el = document.getElementById('agent-out');
  el.className = `agent-out ${kind}`;
  el.innerHTML = html;
}

async function testConnection(e) {
  e.preventDefault();
  const btn = document.getElementById('agent-test');
  const name = document.getElementById('agent-name').value.trim() || 'Orbit Watch';
  btn.disabled = true;
  out(`<p class="ai-loading">Sending “${esc(name)}” to n8n…</p>`);
  try {
    const r = await fetch('/api/n8n-hello', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project_name: name }) });
    const j = await r.json().catch(() => ({ message: `The app's server answered with HTTP ${r.status} and no details.` }));
    const meta = j.request_id ? `<p class="agent-meta">Request id <code>${esc(j.request_id)}</code> · sent ${esc(time(j.sent_at))}${j.ms != null ? ` · ${j.ms} ms` : ''}${j.n8n_status ? ` · n8n HTTP ${j.n8n_status}` : ''}</p>` : '';
    if (!r.ok) throw Object.assign(new Error(j.message || `HTTP ${r.status}`), { meta });
    out(`<p class="agent-ok">✓ Connected. n8n replied:</p>
      <blockquote class="agent-msg">${esc(j.message)}</blockquote>
      <p class="agent-meta">Project name sent: <b>${esc(j.project_name)}</b></p>${meta}
      <p class="ai-foot">The greeting is AI-generated in n8n. Find the run in n8n → Executions with the same request id.</p>`, 'ok');
  } catch (err) {
    out(`<p class="ai-err">Connection failed: ${esc(err.message)}</p>${err.meta || ''}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

export function bindAgent() {
  document.getElementById('agent-form')?.addEventListener('submit', testConnection);
}
