// Session 04 · Ex 03 "AI proposes, you approve": the AI suggestions card.
// On load the server checks the rule; if it fires, the AI proposes ONE Session 3 action with a draft.
// Approve runs it (after your name + lab phrase); Reject runs nothing. Both are recorded.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LABEL = { email: 'Email the finding (Resend)', trello: 'Create an investigation task (Trello)', github: 'Open a data-issue ticket (GitHub)' };
let current = null; // { proposal, sig }

const factorParam = () => { const f = new URLSearchParams(location.search).get('rule_factor'); return f ? `?factor=${encodeURIComponent(f)}` : ''; };

async function loadLog() {
  const el = $('ai-log');
  try {
    const j = await (await fetch('/api/ai-decision')).json();
    if (!j.decisions) { el.innerHTML = `<p class="hint">${esc(j.message || 'Decision log unavailable.')}</p>`; return; }
    el.innerHTML = j.decisions.length ? `<table class="ai-log"><thead><tr><th>When (UTC)</th><th>Who</th><th>Decision</th><th>Action</th><th>Result</th></tr></thead><tbody>${j.decisions.map((d) => `<tr><td>${esc(d.decided_at.slice(0, 16).replace('T', ' '))}</td><td>${esc(d.decided_by)}</td><td class="${d.decision}">${esc(d.decision)}</td><td>${esc(d.action)}</td><td>${d.result_ref && d.result_ref.startsWith('http') ? `<a href="${esc(d.result_ref)}" target="_blank" rel="noopener">${esc(d.result_status)}</a>` : esc(d.result_status || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">No decisions recorded yet.</p>';
  } catch { el.innerHTML = '<p class="hint">Decision log unavailable.</p>'; }
}

async function load() {
  const box = $('ai-suggest');
  box.innerHTML = '<p class="hint">Checking the alert rule…</p>';
  current = null;
  try {
    const r = await fetch(`/api/ai-suggest${factorParam()}`);
    const j = await r.json();
    const ruleLine = `<p class="hint">Rule: ${esc(j.rule || '')}. Now: ${esc(j.values?.this)}% vs ${esc(j.values?.previous)}% (${esc(j.values?.ratio)}×) → <b>${j.triggered ? 'met' : 'not met'}</b>.</p>`;
    if (!r.ok) { box.innerHTML = `${ruleLine}<p class="ai-err">${esc(j.message || `HTTP ${r.status}`)}</p><button type="button" class="link" id="ai-again">Try again</button>`; return; }
    if (!j.triggered) { box.innerHTML = `${ruleLine}<p>No alert, so no suggestion. Nothing needs your attention from this rule.</p>`; return; }
    const p = j.proposal; current = { proposal: p, sig: j.sig };
    box.innerHTML = `${ruleLine}
      <div class="ai-prop">
        <div class="ai-prop-head"><span class="chip">${esc(LABEL[p.action])}${p.plane ? ` · plane ${p.plane}` : ''}${p.conjunction_id ? ` · ${esc(p.conjunction_id)}` : ''}</span></div>
        <p class="ai-why"><b>Why:</b> ${esc(p.why)}</p>
        <p class="ai-title">${esc(p.title)}</p>
        <p class="ai-body">${esc(p.body).replace(/\n/g, '<br>')}</p>
        <p class="ai-foot">Drafted by ${esc(p.model)} via Groq · every number checked against the database · nothing runs until you approve.</p>
      </div>
      <div class="ai-actions"><button type="button" class="ai-btn" data-d="approve">Approve</button><button type="button" class="ai-btn ghost" data-d="reject">Reject</button><button type="button" class="link" id="ai-again">New proposal</button></div>
      <form id="ai-confirm" class="ai-confirm hidden">
        <label>Your name <input id="ai-name" autocomplete="name" maxlength="80" required></label>
        <label>Lab phrase <input id="ai-phrase" type="password" autocomplete="off" required></label>
        <button type="submit" class="ai-btn" id="ai-go">Confirm</button> <button type="button" class="link" id="ai-cancel">Cancel</button>
      </form>
      <div id="ai-result" aria-live="polite"></div>`;
  } catch (e) { box.innerHTML = `<p class="ai-err">AI suggestions could not load (${esc(e.message)}).</p>`; }
}

let pending = null;
async function decide(e) {
  e.preventDefault();
  if (!current || !pending) return;
  $('ai-go').disabled = true;
  $('ai-result').innerHTML = `<p class="hint">${pending === 'approve' ? 'Running the approved action…' : 'Recording the rejection…'}</p>`;
  try {
    const r = await fetch('/api/ai-decision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...current, decision: pending, decided_by: $('ai-name').value, lab_phrase: $('ai-phrase').value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || j.result?.detail?.message || `HTTP ${r.status}`);
    const entry = j.log?.entry;
    $('ai-result').innerHTML = j.ran
      ? `<p class="ai-ok">✓ Approved and run: ${esc(j.result.status)}${j.result.ref?.startsWith('http') ? ` · <a href="${esc(j.result.ref)}" target="_blank" rel="noopener">open it</a>` : j.result.ref ? ` · ${esc(j.result.ref)}` : ''}.</p>`
      : '<p class="ai-ok">✓ Rejected. Nothing was sent or created.</p>';
    $('ai-result').innerHTML += entry ? `<p class="hint">Recorded #${entry.decision_id}: ${esc(entry.decision)} by ${esc(entry.decided_by)} at ${esc(entry.decided_at)}.</p>` : `<p class="ai-err">Decision log: ${esc(j.log?.message || j.log?.status)}</p>`;
    if (j.trello?.status === 'copied') $('ai-result').innerHTML += `<p class="hint">${j.trello.tasks ? `Task added to Trello (${j.trello.tasks} maneuver decision${j.trello.tasks === 1 ? '' : 's'} to make)` : 'Added to Trello'}${j.trello.url ? `: <a href="${esc(j.trello.url)}" target="_blank" rel="noopener">open card</a>` : ''}.</p>`;
    else if (j.trello?.status === 'failed') $('ai-result').innerHTML += `<p class="hint">Trello copy failed (${esc(j.trello.message)}); the decision is still recorded in the log.</p>`;
    else if (j.trello?.status === 'skipped') $('ai-result').innerHTML += '<p class="hint">Not copied to Trello: Trello settings are missing in Vercel (see /api/assign-investigation). The decision is still recorded in the log.</p>';
    document.querySelectorAll('#ai-suggest [data-d]').forEach((b) => { b.disabled = true; });
    $('ai-confirm').classList.add('hidden');
    current = null;
    loadLog();
  } catch (err) {
    $('ai-result').innerHTML = `<p class="ai-err">${esc(err.message)}</p>`;
    $('ai-go').disabled = false;
  }
}

export function bindSuggest() {
  const box = $('ai-suggest');
  box.addEventListener('click', (e) => {
    const d = e.target.closest('[data-d]');
    if (d && current) { pending = d.dataset.d; $('ai-confirm').classList.remove('hidden'); $('ai-go').textContent = pending === 'approve' ? 'Confirm approve' : 'Confirm reject'; $('ai-name').focus(); }
    if (e.target.closest('#ai-again')) load();
    if (e.target.closest('#ai-cancel')) { pending = null; $('ai-confirm').classList.add('hidden'); }
  });
  box.addEventListener('submit', decide);
  load(); loadLog();
}
