// A safe, deterministic query tool for the chat (files starting with "_" are helpers, not Vercel routes).
// The AI never writes SQL. It fills in a small JSON spec (table, filters, group by, metrics, order, limit);
// this code checks every name against an allowlist, reads the rows through the read-only Supabase API,
// and does the counting/summing itself. Same inputs → same numbers, every time.

const SB_URL = process.env.VITE_SUPABASE_URL || 'https://xglluiuymeqzlykvauft.supabase.co';
const SB_KEY = process.env.VITE_SUPABASE_KEY || 'sb_publishable_NHMHR3WqfGaFKCE1jzLSfw_2vfhDDHM'; // public, read-only
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` };

export const TABLES = {
  conjunctions: {
    source: 'v_conjunction', key: 'conjunction_id',
    about: 'one row per predicted close approach (under 2 km) between an Iridium NEXT satellite and another object',
    columns: {
      conjunction_id: 'id, e.g. C000428', satellite_id: 'NORAD id of our satellite', satellite_name: 'e.g. Iridium 109', plane: 'orbital plane 1-6',
      role: 'Operational or Spare / drifting', object_id: 'NORAD id of the other object', object_name: 'e.g. FENGYUN 1C DEB', object_type: 'Debris, Payload or Rocket body',
      source_group: 'FENGYUN 1C debris, COSMOS 2251 debris, IRIDIUM 33 debris, Active payloads', tca_date: 'date of closest approach YYYY-MM-DD',
      miss_distance_m: 'predicted miss distance in metres', relative_velocity_kms: 'relative speed km/s', crossing_angle_deg: 'degrees',
      pc: 'probability of collision (0-1)', risk_tier: 'High (Pc >= 1e-4), Medium (1e-5 to 1e-4), Low', status: 'Awaiting decision, Maneuver planned, Monitoring, Mitigated, Cleared by tracking, Closed - no action',
      month: 'month number', iso_week: 'ISO week number', period: 'History or Forecast',
    },
  },
  maneuvers: {
    source: 'fact_maneuver', key: 'maneuver_id',
    about: 'one row per satellite burn (collision avoidance or station keeping)',
    columns: { maneuver_id: 'id', satellite_id: 'NORAD id of our satellite', maneuver_date: 'YYYY-MM-DD', maneuver_type: 'Collision avoidance or Station keeping', conjunction_id: 'close approach it avoids (if any)', delta_v_cm_s: 'burn size cm/s', fuel_kg: 'fuel used kg', status: 'e.g. Planned, Executed' },
  },
  satellites: {
    source: 'dim_satellite', key: 'satellite_id',
    about: 'one row per Iridium NEXT satellite (80)',
    columns: { satellite_id: 'NORAD id', name: 'e.g. Iridium 109', plane: '1-6', role: 'Operational or Spare / drifting', launch_year: 'year', mean_altitude_km: 'km', perigee_km: 'km', apogee_km: 'km', inclination_deg: 'deg' },
  },
  objects: {
    source: 'dim_object', key: 'object_id',
    about: 'one row per tracked object crossing 600-900 km (debris, payloads, rocket bodies)',
    columns: { object_id: 'NORAD id', name: 'name', object_type: 'Debris, Payload or Rocket body', source_group: 'debris source', perigee_km: 'km', apogee_km: 'km', inclination_deg: 'deg' },
  },
};

const OPS = { eq: 'eq', neq: 'neq', gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte', in: 'in', contains: 'ilike' };
const FNS = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'];

export const TOOL = {
  type: 'function',
  function: {
    name: 'query_data',
    description: 'Read Orbit Watch data. Returns exact rows or exact aggregates computed by the server. Use it for every number you report.',
    parameters: {
      type: 'object',
      properties: {
        table: { type: 'string', enum: Object.keys(TABLES) },
        filters: { type: 'array', items: { type: 'object', properties: { column: { type: 'string' }, op: { type: 'string', enum: Object.keys(OPS) }, value: {} }, required: ['column', 'op', 'value'] } },
        group_by: { type: 'array', items: { type: 'string' }, description: 'columns to group by (optional)' },
        metrics: { type: 'array', items: { type: 'object', properties: { fn: { type: 'string', enum: FNS }, column: { type: 'string' } }, required: ['fn'] }, description: 'aggregates, e.g. [{fn:"count"},{fn:"sum",column:"pc"}]. Omit to list rows.' },
        columns: { type: 'array', items: { type: 'string' }, description: 'columns to return when listing rows' },
        order_by: { type: 'object', properties: { column: { type: 'string', description: 'a column, or a metric name like count or sum_pc' }, desc: { type: 'boolean' } } },
        limit: { type: 'integer', description: 'max rows returned, default 20, max 50' },
      },
      required: ['table'],
    },
  },
};

export function schemaText() {
  return Object.entries(TABLES).map(([t, d]) => `- ${t}: ${d.about}. Columns: ${Object.entries(d.columns).map(([c, a]) => `${c} (${a})`).join('; ')}`).join('\n');
}

const enc = (v) => encodeURIComponent(String(v));
function filterParam(f, cols) {
  if (!cols[f.column]) throw new Error(`unknown column "${f.column}"`);
  const op = OPS[f.op];
  if (!op) throw new Error(`unknown operator "${f.op}"`);
  if (f.op === 'in') {
    const vals = (Array.isArray(f.value) ? f.value : String(f.value).split(',')).map((x) => `"${String(x).trim().replace(/"/g, '')}"`);
    return `${f.column}=in.(${vals.map(enc).join(',')})`;
  }
  if (f.op === 'contains') return `${f.column}=ilike.${enc(`*${String(f.value).replace(/[*%]/g, '')}*`)}`;
  return `${f.column}=${op}.${enc(f.value)}`;
}

const r6 = (x) => (Number.isInteger(x) ? x : Number(Number(x).toPrecision(6)));

export async function runQuery(spec) {
  const t = TABLES[spec.table];
  if (!t) throw new Error(`unknown table "${spec.table}"`);
  const cols = t.columns;
  const groupBy = (spec.group_by || []).filter(Boolean);
  const metrics = (spec.metrics || []).filter(Boolean);
  for (const c of groupBy) if (!cols[c]) throw new Error(`unknown column "${c}"`);
  for (const m of metrics) { if (!FNS.includes(m.fn)) throw new Error(`unknown metric "${m.fn}"`); if (m.fn !== 'count' && !cols[m.column]) throw new Error(`metric ${m.fn} needs a valid column`); }
  const listCols = (spec.columns && spec.columns.length ? spec.columns : Object.keys(cols).slice(0, 8)).filter((c) => cols[c]);
  const need = new Set([...groupBy, ...metrics.map((m) => m.column).filter(Boolean), ...(metrics.length || groupBy.length ? [] : listCols)]);
  if (spec.order_by?.column && cols[spec.order_by.column]) need.add(spec.order_by.column);
  if (!need.size) need.add(Object.keys(cols)[0]);

  // stable order so pages never overlap or skip
  const q = [`select=${[...need].join(',')}`, `order=${t.key}`, ...(spec.filters || []).map((f) => filterParam(f, cols))];
  const rows = [];
  for (let from = 0; from < 20000; from += 1000) {
    const r = await fetch(`${SB_URL}/rest/v1/${t.source}?${q.join('&')}`, { headers: { ...H, Range: `${from}-${from + 999}` } });
    if (!r.ok) throw new Error(`data read failed (HTTP ${r.status}): ${(await r.text()).slice(0, 160)}`);
    const page = await r.json();
    rows.push(...page);
    if (page.length < 1000) break;
  }

  const limit = Math.min(Math.max(Number(spec.limit) || 20, 1), 50);
  let out;
  if (metrics.length || groupBy.length) {
    const ms = metrics.length ? metrics : [{ fn: 'count' }];
    const groups = new Map();
    for (const row of rows) {
      const key = JSON.stringify(groupBy.map((c) => row[c]));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    out = [...groups.entries()].map(([key, rs]) => {
      const o = Object.fromEntries(groupBy.map((c, i) => [c, JSON.parse(key)[i]]));
      for (const m of ms) {
        const name = m.fn === 'count' ? 'count' : `${m.fn}_${m.column}`;
        const vals = m.column ? rs.map((x) => Number(x[m.column])).filter((x) => Number.isFinite(x)) : [];
        o[name] = m.fn === 'count' ? rs.length
          : m.fn === 'count_distinct' ? new Set(rs.map((x) => x[m.column])).size
          : !vals.length ? null
          : m.fn === 'sum' ? r6(vals.reduce((a, b) => a + b, 0))
          : m.fn === 'avg' ? r6(vals.reduce((a, b) => a + b, 0) / vals.length)
          : m.fn === 'min' ? r6(Math.min(...vals)) : r6(Math.max(...vals));
      }
      return o;
    });
  } else {
    out = rows.map((row) => Object.fromEntries(listCols.map((c) => [c, row[c]])));
  }
  if (spec.order_by?.column) {
    const k = spec.order_by.column, d = spec.order_by.desc ? -1 : 1;
    out.sort((a, b) => (a[k] > b[k] ? d : a[k] < b[k] ? -d : 0));
  }
  return { rows_matched: rows.length, groups_or_rows_total: out.length, returned: Math.min(out.length, limit), rows: out.slice(0, limit) };
}
