// Session 04 · "Ask your data" chat. The browser sends the question, the recent chat and the filters;
// the server (api/ask.js) reads the data for those filters and asks Groq to answer from it only.
import { state, PERIODS, scopeText } from './main.js';
import { checkBadge } from './explain.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Light formatting for the model's answer: **bold**, bullet lines, line breaks. Text is escaped first.
const fmt = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^\s*[-*•]\s+/gm, '• ').replace(/\n/g, '<br>');
const SUGGEST = [
  'Which satellites need a maneuver decision first?',
  'Why did the high-risk share change?',
  'Which debris source drives the most risk?',
  'Which plane has the most high-risk close approaches?',
  'How much fuel did collision-avoidance burns use?',
  'What does probability of collision mean?',
];
const history = []; // [{role, content}]
// Plain-language version of a query spec, so anyone can see what the AI asked the database.
function describe(sp) {
  const f = (sp.filters || []).map((x) => `${x.column} ${x.op} ${Array.isArray(x.value) ? x.value.join('/') : x.value}`).join(', ');
  const m = (sp.metrics || []).map((x) => (x.column ? `${x.fn}(${x.column})` : x.fn)).join(', ');
  return `${sp.table}${f ? ` where ${f}` : ''}${sp.group_by?.length ? ` by ${sp.group_by.join(', ')}` : ''}${m ? ` → ${m}` : ''}`;
}
let busy = false;

const scopeNow = () => `${PERIODS[state.period].label}, ${scopeText()}`;
function bubble(role, html, extra = '') {
  const d = document.createElement('div');
  d.className = `msg ${role} ${extra}`;
  d.innerHTML = html;
  $('ask-log').appendChild(d);
  d.scrollIntoView({ block: 'nearest' });
  return d;
}
function renderSuggest() {
  $('ask-suggest').innerHTML = history.length ? '' : SUGGEST.map((q) => `<button type="button" class="chip-q">${esc(q)}</button>`).join('');
}

async function ask(q) {
  q = q.trim();
  if (!q || busy) return;
  busy = true; $('ask-send').disabled = true;
  bubble('user', esc(q));
  $('ask-input').value = '';
  renderSuggest();
  const wait = bubble('bot', 'Thinking and querying the data…', 'pending');
  try {
    const r = await fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: q, history, period: state.period, plane: state.plane, objType: state.objType }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
    wait.classList.remove('pending');
    const general = j.kind === 'general';
    const qs = (j.queries || []).filter((x) => x.spec);
    const used = qs.length ? `<details class="msg-data"><summary>Data used: ${qs.length} quer${qs.length === 1 ? 'y' : 'ies'}</summary>${qs.map((x) => `<code>${esc(describe(x.spec))}</code> → ${x.error ? `error: ${esc(x.error)}` : `${Number(x.rows_matched).toLocaleString()} rows`}`).join('<br>')}</details>` : '';
    if (general) wait.classList.add('general');
    wait.innerHTML = `${j.withheld ? '' : fmt(j.answer)}${general ? '' : checkBadge(j, esc)}${used}<div class="msg-foot">${general ? 'General knowledge, not checked against your data' : `Scope: ${esc(j.scope)}`} · ${esc(j.model)}</div>`;
    if (!j.withheld) history.push({ role: 'user', content: q }, { role: 'assistant', content: j.answer });
  } catch (e) {
    wait.classList.remove('pending'); wait.classList.add('error');
    wait.textContent = `Could not answer: ${e.message}`;
  } finally {
    busy = false; $('ask-send').disabled = false; $('ask-input').focus();
  }
}

export function refreshAskScope() { const el = $('ask-scope'); if (el) el.textContent = scopeNow(); }

export function bindAsk() {
  renderSuggest(); refreshAskScope();
  $('ask-form').addEventListener('submit', (e) => { e.preventDefault(); ask($('ask-input').value); });
  $('ask-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask($('ask-input').value); } });
  $('ask-suggest').addEventListener('click', (e) => { const b = e.target.closest('.chip-q'); if (b) ask(b.textContent); });
  $('ask-clear').addEventListener('click', () => { history.length = 0; $('ask-log').innerHTML = ''; renderSuggest(); });
}
