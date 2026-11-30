// Supabase Edge Function: tez-legacy-export (v1) — project trxnsqpdekokqvtefxlt; source kept in zamonaviy-kasblar-crm/yba-family-platform/
// The Tez aytish students move to Super Intellekt Kids with all their results (owner, 2026-11-30). This function only
// READS and hands everything over: the students, their groups and teachers, the parents the family bot @kidscast_bot
// linked, every «Keldi», every checked attempt in class and at home, every «Barakalla». The other side (project
// zamonaviy-kasblar, function sik-teacher ?legacy=1, every hour while the old bots keep working) writes it into
// sik_legacy_students / sik_legacy_events and turns it into Super Ayiq points; nothing here is changed or deleted.
// POST only, header x-sik-legacy = sha256('sik-legacy:' + SIK_LITE_BOT_TOKEN) — the token both projects already share
// (tez-aytish-api uses it for the daily tongue twister of Super Intellekt Kids). The answer carries personal data
// (names, phones, Telegram ids): it goes only to that caller, and nothing of it goes to the logs.
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SIK_LITE_BOT_TOKEN.
import { createClient } from 'npm:@supabase/supabase-js@2.95.0';

const enc = new TextEncoder();
const TOKEN = (Deno.env.get('SIK_LITE_BOT_TOKEN') ?? '').trim();
const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
  auth: { persistSession: false, autoRefreshToken: false },
});
type Row = Record<string, unknown>;

const json = (body: Row, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function sha256Hex(v: string) {
  const x = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(v)));
  return [...x].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function constEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Every row of a table, 1000 at a time, in a stable order.
async function all(table: string, columns: string, order: string[], more?: (q: any) => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(columns);
    for (const col of order) q = q.order(col);
    if (more) q = more(q);
    const { data, error } = await q.range(from, from + 999);
    if (error) throw new Error(`${table} ${error.code}`);
    out.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) return out;
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  if (!TOKEN || !constEq(req.headers.get('x-sik-legacy') ?? '', await sha256Hex(`sik-legacy:${TOKEN}`))) return json({ ok: false, error: 'forbidden' }, 403);
  try {
    const [students, groups, teachers, attendance, attempts, bonuses, links] = await Promise.all([
      all('tez_aytish_students', 'id,group_id,first_name,last_name,age,parent_phone,active,created_at', ['created_at', 'id']),
      all('tez_aytish_groups', 'id,teacher_id,name,archived_at', ['created_at', 'id']),
      all('tez_aytish_teachers', 'telegram_user_id,name,username,status', ['telegram_user_id']),
      all('tez_aytish_attendance', 'student_id,lesson_key,status,marked_at', ['lesson_key', 'student_id'], (q) => q.eq('status', 'keldi')),
      all('tez_aytish_attempts', 'id,student_id,twister_id,stage,stars,passed,kind,lesson_key,created_at', ['created_at', 'id'], (q) => q.not('student_id', 'is', null)),
      all('tez_aytish_bonuses', 'student_id,kind,ref,season,kg,note,created_at', ['created_at', 'student_id']),
      all('tez_aytish_family_links', 'student_id,telegram_user_id,name,username,linked_at,active', ['linked_at', 'student_id'], (q) => q.eq('active', true)),
    ]);
    return json({ ok: true, at: new Date().toISOString(), students, groups, teachers, attendance, attempts, bonuses, links });
  } catch (error) {
    console.error('export failed', String(error).slice(0, 120));
    return json({ ok: false, error: 'server' }, 500);
  }
});
