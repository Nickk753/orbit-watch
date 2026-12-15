// The selection sent to the n8n agent (Session 05 Ex02, Ex03): one close-approach record, read by the server from
// Supabase, never taken from the browser. maneuver_id is the linked collision-avoidance maneuver, or null.

export const SB_URL = process.env.VITE_SUPABASE_URL || 'https://xglluiuymeqzlykvauft.supabase.co';
export const SB_KEY = process.env.VITE_SUPABASE_KEY || 'sb_publishable_NHMHR3WqfGaFKCE1jzLSfw_2vfhDDHM'; // public, read-only

export async function sb(path) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
  if (!r.ok) {
    const e = new Error(`Supabase HTTP ${r.status}`); e.status = r.status; e.body = await r.text().catch(() => ''); throw e;
  }
  return r.json();
}

const empty = (v) => v == null || v === '';
export const isRecordId = (id) => /^C\d{6}$/.test(String(id || ''));

export async function selectionFor(id) {
  const [rows, man] = await Promise.all([
    sb(`v_conjunction?conjunction_id=eq.${id}&select=conjunction_id,satellite_name,plane,object_name,object_type,tca_utc,miss_distance_m,relative_velocity_kms,pc,risk_tier,combined_sigma_m,status`),
    sb(`fact_maneuver?conjunction_id=eq.${id}&maneuver_type=eq.Collision%20avoidance&select=maneuver_id&order=maneuver_id`),
  ]);
  const c = rows[0];
  if (!c) return null;
  return {
    conjunction_id: c.conjunction_id,
    satellite: `${c.satellite_name} (plane ${c.plane})`,
    other_object: c.object_name,
    other_object_type: c.object_type,
    tca_utc: c.tca_utc,
    miss_distance_m: c.miss_distance_m,
    pc: c.pc,
    risk_tier: c.risk_tier,
    combined_sigma_m: c.combined_sigma_m,
    relative_velocity_kms: c.relative_velocity_kms,
    record_status: c.status,
    maneuver_id: man[0]?.maneuver_id ?? null,
  };
}

export const selectionText = (s) => Object.entries(s).map(([k, v]) => `${k}: ${empty(v) ? '(empty)' : v}`).join('\n');
