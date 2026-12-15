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
  document.getElementById('agent-open-form')?.addEventListener('submit', (e) => { e.preventDefault(); openResult(document.getElementById('agent-open-id').value.trim()); });
  document.getElementById('agent-saved-refresh')?.addEventListener('click', loadRecent);
  document.getElementById('agent-saved-list')?.addEventListener('click', (e) => { const b = e.target.closest('[data-rid]'); if (b) openResult(b.dataset.rid); });
  document.querySelector('.tabs button[data-t="agent"]')?.addEventListener('click', () => { if (!recentLoaded) loadRecent(); });
  // A reload with ?result=<id> reopens that saved result from Supabase.
  const rid = new URLSearchParams(location.search).get('result');
  if (rid) {
    document.querySelector('.tabs button[data-t="agent"]')?.click();
    openResult(rid);
  }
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
  const btn = box?.querySelector('[data-act="check"]');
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
  const b = document.getElementById('agent-check')?.querySelector('[data-act="check"]');
  if (b) b.disabled = false;
}

export function renderAgentCheck(c) {
  const box = document.getElementById('agent-check');
  if (!box) return;
  box.dataset.c = c.conjunction_id;
  box.innerHTML = `<div class="agent-check-head"><b>Guide check</b><span class="agent-btns"><button type="button" class="ai-btn" data-act="check">✦ Check with agent</button><button type="button" class="ai-btn" data-act="decide">Route &amp; save</button></span></div>
    <p class="agent-meta">An n8n agent reads the project guide (rules R1, R2). <b>Check</b> shows its answer; <b>Route &amp; save</b> sorts the record into ready or needs_info and saves the result in Supabase.</p>
    <div class="agent-check-out" aria-live="polite"></div>
    <div class="agent-decide-out" aria-live="polite"></div>`;
  box.querySelector('[data-act="check"]').onclick = (e) => { e.stopPropagation(); runCheck(c.conjunction_id); };
  box.querySelector('[data-act="decide"]').onclick = (e) => { e.stopPropagation(); runDecide(c.conjunction_id); };
  paintCheck(c.conjunction_id);
  paintDecide(c.conjunction_id);
}


// ---------- Exercise 03: route a decision, save it in Supabase (n8n), read the saved row back here ----------
const lastDecide = new Map(); // conjunction_id → { step, sent?, row?, error? }
let decideTicket = 0;
let recentLoaded = false;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function setResultParam(id) {
  const q = new URLSearchParams(location.search);
  if (id) q.set('result', id); else q.delete('result');
  history.replaceState(history.state, '', `${location.pathname}?${q}${location.hash}`);
}

async function readResult(id) {
  const r = await fetch(`/api/agent-result?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
  const j = await r.json().catch(() => ({ message: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return j;
}

export function savedCard(row, readAt) {
  const ready = row.status === 'ready';
  return `<div class="saved-card ${ready ? 'ready' : 'needs'}">
    <div class="saved-top"><span class="saved-status">${esc(row.status)}</span><span class="agent-rule">${esc(row.rule_id)}</span>
      <span class="saved-kind">${ready ? 'Final record' : 'Draft · needs information'}</span></div>
    <dl class="saved-dl">
      <dt>Record</dt><dd>${esc(row.source_record_id)}</dd>
      <dt>Reason</dt><dd>${esc(row.reason)}</dd>
      ${row.question ? `<dt>Question</dt><dd><b>${esc(row.question)}</b></dd>` : ''}
      <dt>Saved</dt><dd>${esc(when(row.created_at))}${row.guide_version ? ` · guide ${esc(row.guide_version)}` : ''}</dd>
      <dt>Result ID</dt><dd><code>${esc(row.id)}</code></dd>
    </dl>
    <p class="agent-meta">Read from Supabase (agent_result) at ${esc(time(readAt))}${row.request_id ? ` · request <code>${esc(row.request_id)}</code>` : ''}</p>
  </div>`;
}

function paintDecide(id) {
  const box = document.getElementById('agent-check');
  if (!box || box.dataset.c !== id) return;
  const out = box.querySelector('.agent-decide-out');
  const d = lastDecide.get(id);
  if (!d) { out.innerHTML = ''; return; }
  if (d.step === 'sending') { out.innerHTML = '<p class="ai-loading">n8n is reading the guide, routing the record and saving the result…</p>'; return; }
  const sent = d.sent ? `<p class="agent-meta">① n8n saved row <code>${esc(d.sent.result_id)}</code> via the <b>${esc(d.sent.status || '?')}</b> branch · request <code>${esc(d.sent.request_id)}</code> · ${d.sent.ms} ms</p>` : '';
  if (d.step === 'reading') { out.innerHTML = `${sent}<p class="ai-loading">② Reading the saved row from Supabase…</p>`; return; }
  if (d.error) { out.innerHTML = `${sent}<p class="ai-err">${d.sent ? 'Saved, but the read-back failed' : 'Route & save failed'}: ${esc(d.error)}</p>${d.request_id ? `<p class="agent-meta">Request <code>${esc(d.request_id)}</code></p>` : ''}`; return; }
  out.innerHTML = `${sent}<p class="agent-meta">② Saved row, read back separately:</p>${savedCard(d.row, d.read_at)}`;
}

async function runDecide(id) {
  const t = ++decideTicket;
  const btn = document.querySelector('#agent-check [data-act="decide"]');
  if (btn) btn.disabled = true;
  lastDecide.set(id, { step: 'sending' }); paintDecide(id);
  try {
    const r = await fetch('/api/n8n-decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conjunction_id: id }) });
    const j = await r.json().catch(() => ({ message: `The app's server answered with HTTP ${r.status} and no details.` }));
    if (!r.ok) { lastDecide.set(id, { step: 'done', error: j.message || `HTTP ${r.status}`, request_id: j.request_id }); return; }
    lastDecide.set(id, { step: 'reading', sent: j }); paintDecide(id);
    // Separate read: the app shows the database row, not the webhook's reply.
    try {
      const rr = await readResult(j.result_id);
      lastDecide.set(id, { step: 'done', sent: j, row: rr.row, read_at: rr.read_at });
      setResultParam(j.result_id);
      recentLoaded = false;
    } catch (e) { lastDecide.set(id, { step: 'done', sent: j, error: e.message }); }
  } catch (e) {
    lastDecide.set(id, { step: 'done', error: e.message });
  } finally {
    if (t === decideTicket) {
      paintDecide(id);
      const b = document.querySelector('#agent-check [data-act="decide"]');
      if (b) b.disabled = false;
    }
  }
}

async function openResult(id) {
  const out = document.getElementById('agent-saved-out');
  if (!out) return;
  if (!UUID.test(id)) { out.innerHTML = '<p class="ai-err">That is not a result ID. IDs look like 3f2a…-…-…-…-… (36 characters).</p>'; return; }
  out.innerHTML = '<p class="ai-loading">Reading the saved result from Supabase…</p>';
  try {
    const j = await readResult(id);
    out.innerHTML = savedCard(j.row, j.read_at);
    document.getElementById('agent-open-id').value = id;
    setResultParam(id);
  } catch (e) {
    out.innerHTML = `<p class="ai-err">Could not open result: ${esc(e.message)}</p>`;
  }
  if (!recentLoaded) loadRecent();
}

async function loadRecent() {
  const el = document.getElementById('agent-saved-list');
  if (!el) return;
  recentLoaded = true;
  el.innerHTML = '<p class="ai-loading">Loading…</p>';
  try {
    const r = await fetch('/api/agent-result', { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
    el.innerHTML = j.rows.length
      ? j.rows.map((x) => `<button type="button" class="saved-row" data-rid="${esc(x.id)}">
          <span class="saved-status sm ${x.status === 'ready' ? 'ready' : 'needs'}">${esc(x.status)}</span>
          <span class="saved-main">${esc(x.source_record_id)} · ${esc(x.rule_id)}<small>${esc(when(x.created_at))} · ${esc(x.id.slice(0, 8))}…</small></span></button>`).join('')
      : '<p class="agent-meta">No saved decisions yet. Select a record and click Route &amp; save.</p>';
  } catch (e) {
    recentLoaded = false;
    el.innerHTML = `<p class="ai-err">${esc(e.message)}</p>`;
  }
}
