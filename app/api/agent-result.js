// Session 05 · Exercise 03 — the app's separate read of a saved agent decision.
//   GET /api/agent-result?id=<uuid>          → that one row from Supabase (agent_result), or 404
//   GET /api/agent-result?record=C000185     → the latest 10 rows for one close-approach record
//   GET /api/agent-result                    → the latest 10 rows
// Reads through the server with the read-only key; the table's RLS allows select only (n8n writes with its own credential).

import { sb, isRecordId } from './_selection.js';

const send = (res, code, body) => { res.status(code).setHeader('Cache-Control', 'no-store'); res.json(body); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = 'id,source_record_id,status,rule_id,reason,question,guide_version,request_id,created_at';

export default async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(res, 405, { error: 'method_not_allowed' }); }
  const { id, record } = req.query || {};
  try {
    if (id != null) {
      if (!UUID.test(String(id))) return send(res, 400, { error: 'bad_id', message: 'That is not a saved result id (expected a UUID).' });
      const rows = await sb(`agent_result?id=eq.${id}&select=${COLS}`);
      if (!rows.length) return send(res, 404, { error: 'not_found', message: `No saved result with id ${id}.` });
      return send(res, 200, { row: rows[0], read_at: new Date().toISOString() });
    }
    const filter = record != null ? (isRecordId(record) ? `source_record_id=eq.${record}&` : null) : '';
    if (filter == null) return send(res, 400, { error: 'bad_record', message: 'Record ids look like C000185.' });
    const rows = await sb(`agent_result?${filter}select=${COLS}&order=created_at.desc&limit=10`);
    return send(res, 200, { rows, read_at: new Date().toISOString() });
  } catch (err) {
    if (err.status === 404 || /agent_result/.test(err.body || '')) {
      return send(res, 503, { error: 'no_table', message: 'The results table does not exist yet: run 009_agent_result.sql in the Supabase SQL Editor.' });
    }
    return send(res, 502, { error: 'db_failed', message: `Could not read saved results (${err.message}).` });
  }
}
