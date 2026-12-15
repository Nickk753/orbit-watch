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

// ---------- Exercise 02: "Check with agent" on a close-approach record ----------
// The browser sends only the record id. The server reads the fields from Supabase, n8n's AI Agent reads the
// project guide with its read tool and applies the named rule; the answer is shown beside the selection.
const lastCheck = new Map(); // conjunction_id → last response, so a re-render keeps the answer visible
let checkTicket = 0;


function checkHtml(j) {
  const g = j.guide || {};
  const meta = `<p class="agent-meta">Request id <code>${esc(j.request_id)}</code> · sent ${esc(time(j.sent_at))}${j.ms != null ? ` · ${j.ms} ms` : ''}</p>`;
  const guideLine = g.readable
    ? `<p class="agent-meta">Guide published now: <b>${esc(g.version)}</b> · R1 checks ${g.r1_fields.map((f) => `<code>${esc(f)}</code>`).join(', ')} · <a href="${esc(g.url)}" target="_blank" rel="noopener">open guide</a></p>`
    : `<p class="agent-meta">The app could not read the guide right now${g.url ? ` (<a href="${esc(g.url)}" target="_blank" rel="noopener">guide</a>)` : ''}.</p>`;
  const sent = `<details class="agent-sent"><summary>Fields sent to the agent</summary><pre>${esc(j.selection_text || '')}</pre></details>`;
  if (j.error) return `<p class="ai-err">Agent check failed: ${esc(j.message)}</p>${meta}${guideLine}${sent}`;
  const kind = j.unavailable ? 'warn' : /^incomplete/i.test(j.result) ? 'bad' : /^complete/i.test(j.result) ? 'good' : '';
  return `<div class="agent-verdict ${kind}">
      <span class="agent-rule">${esc(j.rule_id || '?')}</span>
      <div><b>${esc(j.unavailable ? 'Assessment unavailable' : j.result || '(no result)')}</b>${j.evidence ? `<p>${esc(j.evidence)}</p>` : ''}</div>
    </div>
    ${j.parsed ? '' : '<p class="agent-meta">The agent did not reply in the requested JSON format; its full reply is shown above.</p>'}
    ${guideLine}${meta}${sent}
    <p class="ai-foot">AI agent in n8n (Groq). It read the guide with its tool on this run; check its answer against the fields above. Close approaches are synthetic.</p>`;
}

function paintCheck(id) {
  const box = document.getElementById('agent-check');
  if (!box || box.dataset.c !== id) return;
  const j = lastCheck.get(id);
  box.querySelector('.agent-check-out').innerHTML = j ? checkHtml(j) : '';
}

async function runCheck(id) {
  const t = ++checkTicket;
  const box = document.getElementById('agent-check');
  const btn = box?.querySelector('button');
  if (btn) btn.disabled = true;
  box.querySelector('.agent-check-out').innerHTML = '<p class="ai-loading">The agent is reading the guide and checking this record…</p>';
  let j;
  try {
    const r = await fetch('/api/n8n-assess', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conjunction_id: id }) });
    j = await r.json().catch(() => ({ error: 'bad_reply', message: `The app's server answered with HTTP ${r.status} and no details.` }));
    if (!r.ok && !j.error) j.error = `HTTP ${r.status}`;
  } catch (e) {
    j = { error: 'network', message: e.message };
  }
  if (t !== checkTicket) return;
  lastCheck.set(id, j);
  paintCheck(id);
  const b = document.getElementById('agent-check')?.querySelector('button');
  if (b) b.disabled = false;
}

export function renderAgentCheck(c) {
  const box = document.getElementById('agent-check');
  if (!box) return;
  box.dataset.c = c.conjunction_id;
  box.innerHTML = `<div class="agent-check-head"><b>Guide check</b><button type="button" class="ai-btn">✦ Check with agent</button></div>
    <p class="agent-meta">An n8n agent reads the project guide (rules R1, R2) and says whether this record is complete for a maneuver review.</p>
    <div class="agent-check-out" aria-live="polite"></div>`;
  box.querySelector('button').onclick = (e) => { e.stopPropagation(); runCheck(c.conjunction_id); };
  paintCheck(c.conjunction_id);
}
