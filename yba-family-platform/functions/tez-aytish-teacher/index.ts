// Supabase Edge Function: tez-aytish-teacher (v8) — project trxnsqpdekokqvtefxlt; source kept in zamonaviy-kasblar-crm/yba-family-platform/
// Teacher mode of the Tez aytish trainer. POST /tez-aytish-teacher/{action} with a JSON body and the header
// x-telegram-init-data. Roles: the owner (an active admin) sees everything and approves teachers; an active teacher sees
// only their own groups. Actions:
//   state     role, modules, the groups (the owner: all) with the current lesson and each student's progress in it
//   request   someone who is not a teacher yet asks to become one; the owner approves it. A new request sends each
//             active admin a bot message whose button opens the trainer on that request (?approve=<telegram id>).
//   teacher   owner only: { telegramId, status: 'active' | 'removed' }; an approved teacher gets a bot message too
//   group     create or edit a group { id?, name, days: [1..7] (Monday 1), teacherId? (owner) }; { id, archive: true }
//   week      the module of a week { groupId, weekStart: 'YYYY-MM-DD' (a Monday), moduleId | null }
//   open      open the group's next lesson now { groupId } (a moved class); later lessons keep to the schedule
//   student   add or edit a student { id?, groupId, firstName, lastName, age, parentPhone, consent }; { id, remove: true }
//   report    a group's results: stars per student by week, missed lessons, hard sounds, this week's summary
//   link      a student's personal link to the families' bot { studentId, rotate? } and the linked accounts
//   unlink    { studentId, telegramId }: that account stops getting the student's messages
//   attend    attendance for the group's current lesson { studentId, present, auto? }; the first «Keldi» of a lesson
//             tells the family at once; auto (the teacher started the student's lesson) marks only an unmarked student
//   praise    { studentId } «Barakalla»: once per student per lesson, the family hears the teacher's praise and the
//             wrestler gets a kilogram (the row goes to tez_aytish_bonuses, the mass is counted by tez-aytish-profile)
//   lesson-done  { studentId } after the student's lesson cards: once all are checked, the family gets the result and
//             the homework (the module's last tongue twister and the lesson's ones with 0-1 star), with the mass the
//             lesson gave the student's wrestler and a button that opens the profile (see tez-aytish-profile)
// Family messages go once per student, lesson and kind: through @kidscast_bot, or, while the setting one_bot is on,
// through @SuperIntellektBot with @kidscast_bot as the reserve (../_shared/one-bot.ts).
// A lesson opens at 00:00 Asia/Tashkent on each lesson weekday of a group and stays current until the next one opens.
// It holds the first CLASS_SIZE tongue twisters of the module picked for its week; the rest of the module is homework.
// Without a module for that week the lesson does not open. Lesson results are the attempts tez-aytish-api /check
// stores with the student's id, the group and the lesson date (one check per tongue twister, 0-3 stars).
// Testing: a request with x-selftest-token (its sha256 comes from the deploy wrapper) acts as the Telegram user in
// x-selftest-as, with no origin; it never sends bot messages.
import { createClient } from 'npm:@supabase/supabase-js@2.95.0';
import { LITE_TOKEN, oneBot, sendFamily, linkUrl } from '../_shared/one-bot.ts';

const enc = new TextEncoder();
const API = Deno.env.get('SUPABASE_URL') ?? '';
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const APP_BOT_TOKEN = (Deno.env.get('TELEGRAM_KIDS_BOT_TOKEN') ?? '').trim() || (Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '');
const STT_READY = !!(Deno.env.get('AISHA_API_KEY') ?? '').trim();
const ORIGINS = new Set(
  (Deno.env.get('TEZ_AYTISH_ORIGINS') ?? 'https://platform770uz-dev.github.io').split(',').map((s) => s.trim()).filter(Boolean),
);
// the hashes the deploy wrapper hands over in globalThis.__TEZ_SELFTEST_SHA256 (the public repository keeps none)
const SELFTEST_SHA256 = [...(Array.isArray((globalThis as any).__TEZ_SELFTEST_SHA256) ? (globalThis as any).__TEZ_SELFTEST_SHA256 : []), Deno.env.get('TEZ_AYTISH_SELFTEST_SHA256') ?? '']
  .map((x: unknown) => String(x).trim().toLowerCase()).filter((x: string) => /^[0-9a-f]{64}$/.test(x));
const TRAINER_URL = 'https://platform770uz-dev.github.io/yba-public-miniapp/tez-aytish/';
const FAMILY_BOT_TOKEN = (Deno.env.get('KIDSCAST_BOT_TOKEN') ?? '').trim();
const CODE_ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const TZ_MS = 5 * 3600_000; // Asia/Tashkent is UTC+5 all year
const CLASS_SIZE = 4; // tongue twisters done in class; the rest of the week's module is homework
const REPORT_WEEKS = 6;
// What a lesson adds to the mass of the student's wrestler: the same numbers as in tez-aytish-profile, which counts it.
const MASS = { came: 2, said: 0.5, star: 0.5 };
const PRAISE_KG = 1; // what one «Barakalla» adds, the same number tez-aytish-profile reads back from the row
const MAX_BODY = 16_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const db = createClient(API, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
function fail(status: number, message: string): never { throw new HttpError(status, message); }

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') ?? '';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== 'POST') return reply(origin, { error: 'method_not_allowed' }, 405);
  if (!API || !KEY || !APP_BOT_TOKEN) return reply(origin, { error: 'server_not_configured' }, 500);
  const action = new URL(req.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) fail(413, 'body_too_large');
    let user = await selftestUser(req);
    if (!user) {
      if (!ORIGINS.has(origin)) fail(403, 'origin_not_allowed');
      const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
      if (!await limit(`tezt-ip:${ip}`, 90, 60)) fail(429, 'rate_limited');
      user = await verifyInitData(req.headers.get('x-telegram-init-data') ?? '');
      if (!user) fail(401, 'invalid_or_expired_init_data');
      if (!await limit(`tezt-tg:${user.id}`, 60, 60)) fail(429, 'rate_limited');
    }
    const body = await readJson(req);
    const me = await whoAmI(user);
    if (action === 'state') return reply(origin, await state(me));
    if (action === 'request') return reply(origin, await requestAccess(me));
    if (action === 'teacher') return reply(origin, await setTeacher(me, body));
    if (action === 'group') return reply(origin, await saveGroup(me, body));
    if (action === 'week') return reply(origin, await setWeek(me, body));
    if (action === 'open') return reply(origin, await openNow(me, body));
    if (action === 'student') return reply(origin, await saveStudent(me, body));
    if (action === 'report') return reply(origin, await report(me, body));
    if (action === 'link') return reply(origin, await studentLink(me, body));
    if (action === 'unlink') return reply(origin, await unlinkFamily(me, body));
    if (action === 'attend') return reply(origin, await attend(me, body));
    if (action === 'praise') return reply(origin, await praise(me, body));
    if (action === 'lesson-done') return reply(origin, await lessonDone(me, body));
    fail(404, 'not_found');
  } catch (e) {
    if (e instanceof HttpError) return reply(origin, { error: e.message }, e.status);
    const message = e instanceof Error ? e.message : String(e);
    console.error('tez-aytish-teacher', action, message);
    return reply(origin, { error: message || 'request_failed' }, 500);
  }
});

// ---------- who is asking ----------

type TgUser = { id: number; name: string; username: string | null; selftest?: boolean };
type Me = TgUser & { owner: boolean; teacher: boolean; status: string | null };

async function whoAmI(user: TgUser): Promise<Me> {
  const [admin, teacher] = await Promise.all([
    db.from('admins').select('id').eq('telegram_user_id', user.id).eq('active', true).maybeSingle(),
    db.from('tez_aytish_teachers').select('status').eq('telegram_user_id', user.id).maybeSingle(),
  ]);
  const status = (teacher.data?.status as string | undefined) ?? null;
  return { ...user, owner: !admin.error && !!admin.data, teacher: status === 'active', status };
}
function needStaff(me: Me) { if (!me.owner && !me.teacher) fail(403, 'not_a_teacher'); }
function needOwner(me: Me) { if (!me.owner) fail(403, 'owner_only'); }

// ---------- dates (Tashkent calendar days as 'YYYY-MM-DD') ----------

const dayOf = (ms: number) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const todayKey = () => dayOf(Date.now());
function addDays(key: string, n: number) {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(key: string) { const w = new Date(`${key}T00:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; } // Monday 1 ... Sunday 7
const weekStart = (key: string) => addDays(key, 1 - weekday(key));
const opensAt = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) - TZ_MS).toISOString();
function lastLessonDate(days: number[], key: string) {
  for (let i = 0; i < 7; i++) { const k = addDays(key, -i); if (days.includes(weekday(k))) return k; }
  return null;
}
function nextLessonDate(days: number[], key: string) {
  for (let i = 1; i <= 7; i++) { const k = addDays(key, i); if (days.includes(weekday(k))) return k; }
  return null;
}

// ---------- loading ----------

type Module = { id: string; title: string; badge: string; ids: number[] };
type Group = { id: string; teacher_id: number; name: string; lesson_days: number[]; created_at: string; archived_at: string | null };
type Student = { id: string; group_id: string; first_name: string; last_name: string; age: number | null; parent_phone: string | null; consent: boolean; created_at: string };

async function loadModules() {
  const { data, error } = await db.from('tez_aytish_modules').select('id,title,badge,twister_ids').eq('active', true).order('sort');
  if (error) throw new Error('modules_query_failed');
  return new Map<string, Module>((data ?? []).map((m) => [m.id, { id: m.id, title: m.title, badge: m.badge, ids: (m.twister_ids ?? []).map(Number) }]));
}
async function visibleGroups(me: Me) {
  let q = db.from('tez_aytish_groups').select('id,teacher_id,name,lesson_days,created_at,archived_at').is('archived_at', null).order('created_at');
  if (!me.owner) q = q.eq('teacher_id', me.id);
  const { data, error } = await q;
  if (error) throw new Error('groups_query_failed');
  return (data ?? []).map((g) => ({ ...g, lesson_days: (g.lesson_days ?? []).map(Number) })) as Group[];
}
async function groupFor(me: Me, id: unknown) {
  if (typeof id !== 'string' || !UUID.test(id)) fail(400, 'bad_group');
  const { data } = await db.from('tez_aytish_groups').select('id,teacher_id,name,lesson_days,created_at,archived_at').eq('id', id).maybeSingle();
  if (!data || data.archived_at || (!me.owner && data.teacher_id !== me.id)) fail(404, 'group_not_found');
  return { ...data, lesson_days: (data.lesson_days ?? []).map(Number) } as Group;
}
type StudentRow = { id: string; group_id: string; first_name: string; last_name: string; consent: boolean; link_code: string | null; group: Group };
async function studentFor(me: Me, id: unknown) {
  if (typeof id !== 'string' || !UUID.test(id)) fail(400, 'bad_student');
  const { data } = await db.from('tez_aytish_students').select('id,group_id,first_name,last_name,consent,active,link_code').eq('id', id).maybeSingle();
  if (!data || !data.active) fail(404, 'student_not_found');
  const group = await groupFor(me, data.group_id);
  return { ...data, group } as StudentRow;
}
async function loadStudents(gids: string[]) {
  if (!gids.length) return [] as Student[];
  const { data, error } = await db.from('tez_aytish_students').select('id,group_id,first_name,last_name,age,parent_phone,consent,created_at')
    .in('group_id', gids).eq('active', true).order('first_name').order('last_name');
  if (error) throw new Error('students_query_failed');
  return (data ?? []) as Student[];
}
async function loadWeeks(gids: string[], from: string) {
  const out = new Map<string, string>();
  if (!gids.length) return out;
  const { data, error } = await db.from('tez_aytish_group_weeks').select('group_id,week_start,module_id').in('group_id', gids).gte('week_start', from);
  if (error) throw new Error('weeks_query_failed');
  for (const w of data ?? []) out.set(`${w.group_id}|${w.week_start}`, w.module_id);
  return out;
}
async function loadEarly(gids: string[], from: string) {
  const out = new Map<string, string[]>();
  if (!gids.length) return out;
  const { data, error } = await db.from('tez_aytish_early_opens').select('group_id,lesson_date').in('group_id', gids).gte('lesson_date', from);
  if (error) throw new Error('early_query_failed');
  for (const e of data ?? []) out.set(e.group_id, [...(out.get(e.group_id) ?? []), e.lesson_date]);
  return out;
}

// ---------- lessons ----------

type Lesson = {
  key: string | null; early: boolean; status: 'open' | 'no_module' | 'none'; moduleId: string | null;
  ids: number[]; homework: number[]; next: string | null; nextOpensAt: string | null; nextModuleId: string | null;
};
// The group's current lesson: the last lesson day up to today (not before the group existed), or the next one if the
// teacher opened it early; it stays current until the next lesson opens.
function currentLesson(g: Group, weeks: Map<string, string>, early: string[], modules: Map<string, Module>, today: string): Lesson {
  const days = g.lesson_days;
  let key = days.length ? lastLessonDate(days, today) : null;
  let next = days.length ? nextLessonDate(days, today) : null;
  let opened = false;
  if (next && early.includes(next)) { key = next; next = nextLessonDate(days, next); opened = true; }
  if (key && !opened && key < dayOf(Date.parse(g.created_at))) key = null;
  const moduleId = key ? weeks.get(`${g.id}|${weekStart(key)}`) ?? null : null;
  const mod = moduleId ? modules.get(moduleId) : undefined;
  return {
    key, early: opened, status: !key ? 'none' : mod ? 'open' : 'no_module', moduleId: mod ? moduleId : null,
    ids: mod ? mod.ids.slice(0, CLASS_SIZE) : [], homework: mod ? mod.ids.slice(CLASS_SIZE) : [],
    next, nextOpensAt: next ? opensAt(next) : null, nextModuleId: next ? weeks.get(`${g.id}|${weekStart(next)}`) ?? null : null,
  };
}
type Result = { student_id: string; lesson_key: string; twister_id: number; stars: number | null; words: unknown; created_at: string };
// The first clear check of each tongue twister in each lesson counts (one chance per tongue twister). An unclear one
// (the speech service heard nothing: NoMatch) does not use up the chance, as on the page, so it is left out here.
async function lessonResults(gids: string[], filter: { keys?: string[]; from?: string }) {
  const out = new Map<string, Result>();
  if (!gids.length || (filter.keys && !filter.keys.length)) return out;
  let q = db.from('tez_aytish_attempts').select('student_id,lesson_key,twister_id,stars,words,created_at')
    .in('group_id', gids).eq('stage', 'tez').eq('stt_status', 'Success').not('student_id', 'is', null).order('created_at');
  if (filter.keys) q = q.in('lesson_key', filter.keys);
  if (filter.from) q = q.gte('lesson_key', filter.from);
  const { data, error } = await q;
  if (error) throw new Error('results_query_failed');
  for (const r of (data ?? []) as Result[]) {
    const k = `${r.student_id}|${r.lesson_key}|${r.twister_id}`;
    if (!out.has(k)) out.set(k, r);
  }
  return out;
}

// ---------- actions ----------

async function state(me: Me) {
  const modules = await loadModules();
  const today = todayKey();
  const base = {
    ok: true, role: me.owner ? 'owner' : me.teacher ? 'teacher' : 'none', status: me.status, name: me.name,
    sttReady: STT_READY, today, now: new Date().toISOString(), classSize: CLASS_SIZE, modules: [...modules.values()],
  };
  if (!me.owner && !me.teacher) return base;
  const groups = await visibleGroups(me);
  const gids = groups.map((g) => g.id);
  const thisWeek = weekStart(today);
  const [weeks, early, students, teachers] = await Promise.all([
    loadWeeks(gids, addDays(thisWeek, -7)), loadEarly(gids, addDays(today, -14)), loadStudents(gids), me.owner ? teacherList() : Promise.resolve(null),
  ]);
  const lessons = new Map(groups.map((g) => [g.id, currentLesson(g, weeks, early.get(g.id) ?? [], modules, today)]));
  const keys = [...new Set([...lessons.values()].map((l) => l.key).filter((k): k is string => !!k))];
  const [results, attendance, families, praised] = await Promise.all([lessonResults(gids, { keys }), loadAttendance(gids, keys),
    familyCounts(students.map((s) => s.id)), loadPraise(students.map((s) => s.id), keys)]);
  const names = new Map((teachers ?? []).map((t) => [t.telegramId, t.name]));
  return {
    ...base,
    teachers,
    groups: groups.map((g) => {
      const l = lessons.get(g.id)!;
      return {
        id: g.id, name: g.name, days: g.lesson_days, teacherId: g.teacher_id, teacherName: names.get(g.teacher_id) ?? null, mine: g.teacher_id === me.id,
        lesson: l,
        weeks: {
          thisStart: thisWeek, thisModule: weeks.get(`${g.id}|${thisWeek}`) ?? null,
          nextStart: addDays(thisWeek, 7), nextModule: weeks.get(`${g.id}|${addDays(thisWeek, 7)}`) ?? null,
        },
        students: students.filter((s) => s.group_id === g.id).map((s) => ({
          id: s.id, firstName: s.first_name, lastName: s.last_name, age: s.age, parentPhone: s.parent_phone, consent: s.consent,
          attended: l.key ? attendance.get(`${s.id}|${l.key}`) ?? null : null, family: families.get(s.id) ?? 0,
          praised: !!l.key && praised.has(`${s.id}|${l.key}`),
          done: l.key ? l.ids.filter((id) => results.has(`${s.id}|${l.key}|${id}`)).map((id) => ({ id, stars: results.get(`${s.id}|${l.key}|${id}`)!.stars ?? 0 })) : [],
        })),
      };
    }),
  };
}

async function teacherList() {
  const { data, error } = await db.from('tez_aytish_teachers').select('telegram_user_id,name,username,status,requested_at,approved_at').order('requested_at');
  if (error) throw new Error('teachers_query_failed');
  return (data ?? []).map((t) => ({ telegramId: Number(t.telegram_user_id), name: t.name, username: t.username, status: t.status, requestedAt: t.requested_at, approvedAt: t.approved_at }));
}

async function requestAccess(me: Me) {
  if (me.owner || me.teacher) return { ok: true, status: 'active' };
  if (!me.status) {
    const { error } = await db.from('tez_aytish_teachers').insert({ telegram_user_id: me.id, name: me.name, username: me.username, status: 'pending' });
    if (error && error.code !== '23505') throw new Error('request_failed');
    // The owner hears about a new request in the bot (not about a repeat, and never from the self-test).
    const notified = !error && !me.selftest ? await notifyOwners(me) : 0;
    return { ok: true, status: 'pending', notified };
  }
  return { ok: true, status: me.status };
}

async function setTeacher(me: Me, b: any) {
  needOwner(me);
  const id = Number(b?.telegramId);
  const status = b?.status;
  if (!Number.isSafeInteger(id) || id <= 0 || (status !== 'active' && status !== 'removed')) fail(400, 'bad_teacher');
  const { data: before } = await db.from('tez_aytish_teachers').select('status').eq('telegram_user_id', id).maybeSingle();
  const now = new Date().toISOString();
  const patch = status === 'active' ? { status, approved_at: now, approved_by: me.id, updated_at: now } : { status, updated_at: now };
  const { data, error } = await db.from('tez_aytish_teachers').update(patch).eq('telegram_user_id', id).select('telegram_user_id');
  if (error) throw new Error('teacher_update_failed');
  if (!data?.length) fail(404, 'teacher_not_found');
  // A newly approved teacher learns it from the bot, with a button that opens teacher mode.
  const notified = status === 'active' && before?.status !== 'active' && !me.selftest && id !== me.id
    ? await notify(id, '✅ Siz Tez aytish trenajyorida oʻqituvchi sifatida tasdiqlandingiz!\n\nPastdagi tugma bilan trenajyorni oching: guruhlaringiz va oʻquvchilaringiz shu yerda boʻladi.')
    : false;
  return { ok: true, telegramId: id, status, notified };
}

// ---------- bot messages ----------

async function notifyOwners(me: Me) {
  const { data } = await db.from('admins').select('telegram_user_id').eq('active', true);
  const who = `${me.name || 'Ismsiz'}${me.username ? ` (@${me.username})` : ''}`;
  const text = `🧑‍🏫 Oʻqituvchi boʻlish soʻrovi\n${who}\n\n«✅ Tasdiqlash» tugmasini bosing: trenajyor shu soʻrov bilan ochiladi.`;
  // The button opens the trainer straight on this request: the page shows the owner its «Tasdiqlash» / «Rad etish».
  const button = { text: '✅ Tasdiqlash', url: `${TRAINER_URL}?approve=${me.id}` };
  let sent = 0;
  for (const a of data ?? []) if (await notify(Number(a.telegram_user_id), text, button)) sent++;
  return sent;
}
// A plain-text bot message with a web_app button to the trainer (such a button hands the page signed initData).
// A failure (the person never started the bot, Telegram is slow) is logged and never fails the action.
async function notify(chatId: number, text: string, button = { text: '🎙 Tez aytish', url: TRAINER_URL }) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${APP_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: ac.signal,
      body: JSON.stringify({ chat_id: chatId, text, reply_markup: { inline_keyboard: [[{ text: button.text, web_app: { url: button.url } }]] } }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!j?.ok) console.error('tez-aytish-teacher notify failed', res.status, String(j?.description ?? '').slice(0, 120));
    return !!j?.ok;
  } catch (e) {
    console.error('tez-aytish-teacher notify error', e instanceof Error ? e.message : String(e));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// The owner may run groups too; that needs an active teacher row.
async function ensureOwnerTeacher(me: Me) {
  if (me.status === 'active') return;
  const now = new Date().toISOString();
  const { error } = await db.from('tez_aytish_teachers').upsert({ telegram_user_id: me.id, name: me.name, username: me.username, status: 'active', approved_at: now, approved_by: me.id, updated_at: now });
  if (error) throw new Error('owner_teacher_failed');
}

async function saveGroup(me: Me, b: any) {
  needStaff(me);
  const now = new Date().toISOString();
  if (b?.id && b.archive === true) {
    const g = await groupFor(me, b.id);
    const { error } = await db.from('tez_aytish_groups').update({ archived_at: now, updated_at: now }).eq('id', g.id);
    if (error) throw new Error('group_archive_failed');
    return { ok: true, id: g.id, archived: true };
  }
  const name = clean(b?.name, 60);
  if (!name) fail(400, 'name_required');
  const days = Array.isArray(b?.days) ? [...new Set(b.days.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))].sort() : [];
  if (!days.length) fail(400, 'days_required');
  let teacherId = me.id;
  if (me.owner && b?.teacherId != null && Number(b.teacherId) !== me.id) {
    teacherId = Number(b.teacherId);
    const { data: t } = await db.from('tez_aytish_teachers').select('status').eq('telegram_user_id', teacherId).maybeSingle();
    if (t?.status !== 'active') fail(400, 'teacher_not_found');
  } else if (me.owner) await ensureOwnerTeacher(me);
  if (b?.id) {
    const g = await groupFor(me, b.id);
    const patch: Record<string, unknown> = { name, lesson_days: days, updated_at: now };
    if (me.owner && b?.teacherId != null) patch.teacher_id = teacherId;
    const { error } = await db.from('tez_aytish_groups').update(patch).eq('id', g.id);
    if (error) throw new Error('group_update_failed');
    return { ok: true, id: g.id };
  }
  const { data, error } = await db.from('tez_aytish_groups').insert({ teacher_id: teacherId, name, lesson_days: days }).select('id').single();
  if (error) throw new Error('group_insert_failed');
  return { ok: true, id: data.id };
}

async function setWeek(me: Me, b: any) {
  needStaff(me);
  const g = await groupFor(me, b?.groupId);
  const ws = String(b?.weekStart ?? '');
  if (!DATE.test(ws) || weekday(ws) !== 1) fail(400, 'bad_week');
  if (ws < weekStart(todayKey())) fail(400, 'past_week');
  if (b?.moduleId === null) {
    const { error } = await db.from('tez_aytish_group_weeks').delete().eq('group_id', g.id).eq('week_start', ws);
    if (error) throw new Error('week_clear_failed');
    return { ok: true, weekStart: ws, moduleId: null };
  }
  const moduleId = String(b?.moduleId ?? '');
  if (!(await loadModules()).has(moduleId)) fail(400, 'bad_module');
  const { error } = await db.from('tez_aytish_group_weeks').upsert({ group_id: g.id, week_start: ws, module_id: moduleId, set_by: me.id, set_at: new Date().toISOString() });
  if (error) throw new Error('week_save_failed');
  return { ok: true, weekStart: ws, moduleId };
}

async function openNow(me: Me, b: any) {
  needStaff(me);
  const g = await groupFor(me, b?.groupId);
  const next = g.lesson_days.length ? nextLessonDate(g.lesson_days, todayKey()) : null;
  if (!next) fail(400, 'days_required');
  const { error } = await db.from('tez_aytish_early_opens').upsert({ group_id: g.id, lesson_date: next, opened_by: me.id }, { ignoreDuplicates: true });
  if (error) throw new Error('open_failed');
  return { ok: true, lessonDate: next };
}

async function saveStudent(me: Me, b: any) {
  needStaff(me);
  const now = new Date().toISOString();
  if (b?.id && b.remove === true) {
    const s = await studentFor(me, b.id);
    const { error } = await db.from('tez_aytish_students').update({ active: false, updated_at: now }).eq('id', s.id);
    if (error) throw new Error('student_remove_failed');
    return { ok: true, id: s.id, removed: true };
  }
  const firstName = clean(b?.firstName, 40);
  if (!firstName) fail(400, 'first_name_required');
  const lastName = clean(b?.lastName, 40);
  const age = b?.age === null || b?.age === undefined || b?.age === '' ? null : Number(b.age);
  if (age !== null && (!Number.isInteger(age) || age < 3 || age > 18)) fail(400, 'bad_age');
  const phone = typeof b?.parentPhone === 'string' ? b.parentPhone.replace(/[^\d+]/g, '').slice(0, 20) : '';
  const consent = b?.consent === true;
  const g = await groupFor(me, b?.groupId);
  const row: Record<string, unknown> = { group_id: g.id, first_name: firstName, last_name: lastName, age, parent_phone: phone || null, consent, updated_at: now };
  if (b?.id) {
    const s = await studentFor(me, b.id);
    if (consent && !s.consent) Object.assign(row, { consent_at: now, consent_by: me.id });
    if (!consent) Object.assign(row, { consent_at: null, consent_by: null });
    const { error } = await db.from('tez_aytish_students').update(row).eq('id', s.id);
    if (error) throw new Error('student_update_failed');
    return { ok: true, id: s.id };
  }
  if (consent) Object.assign(row, { consent_at: now, consent_by: me.id });
  const { data, error } = await db.from('tez_aytish_students').insert(row).select('id').single();
  if (error) throw new Error('student_insert_failed');
  return { ok: true, id: data.id };
}

// Hard sounds of a word the student got wrong or left out (a rough guide for the teacher).
const SOUNDS: [string, RegExp][] = [
  ['gʻ', /g'/], ['oʻ', /o'/], ['q', /q/], ['x', /x/], ['sh', /sh/], ['ch', /ch/], ['r', /r/], ['s', /s(?!h)/], ['k', /k/],
];
function soundsOf(word: string) { return SOUNDS.filter(([, re]) => re.test(word)).map(([s]) => s); }
function badWords(words: unknown) {
  return Array.isArray(words) ? words.filter((w: any) => w && (w.v === 'wrong' || w.v === 'missing')).map((w: any) => String(w.t ?? '')) : [];
}

async function report(me: Me, b: any) {
  needStaff(me);
  const g = await groupFor(me, b?.groupId);
  const today = todayKey();
  const thisWeek = weekStart(today);
  const from = addDays(thisWeek, -7 * (REPORT_WEEKS - 1));
  const [modules, weeks, early, students] = await Promise.all([loadModules(), loadWeeks([g.id], from), loadEarly([g.id], from), loadStudents([g.id])]);
  const current = currentLesson(g, weeks, early.get(g.id) ?? [], modules, today).key;
  const [results, attended] = await Promise.all([lessonResults([g.id], { from }), loadAttendance([g.id], null, from)]);
  // The group's lesson dates in the window: lesson weekdays from the group's first day up to the current lesson,
  // plus lessons opened early.
  const created = dayOf(Date.parse(g.created_at));
  const dates = new Set<string>();
  for (let k = from > created ? from : created; current && k <= current; k = addDays(k, 1)) if (g.lesson_days.includes(weekday(k))) dates.add(k);
  for (const k of early.get(g.id) ?? []) if (!current || k <= current) dates.add(k);
  for (const r of results.values()) dates.add(r.lesson_key);
  const lessonDates = [...dates].sort();
  const weekStarts = Array.from({ length: REPORT_WEEKS }, (_, i) => addDays(from, 7 * i));
  const byStudent = new Map<string, Result[]>();
  for (const r of results.values()) byStudent.set(r.student_id, [...(byStudent.get(r.student_id) ?? []), r]);
  const out = students.map((s) => {
    const rs = byStudent.get(s.id) ?? [];
    const keys = new Set(rs.map((r) => r.lesson_key));
    for (const k of lessonDates) if (attended.get(`${s.id}|${k}`) === 'keldi') keys.add(k); // marked «Keldi»: not missed
    const joined = dayOf(Date.parse(s.created_at));
    const missed = lessonDates.filter((k) => k >= joined && k < (current ?? '9999') && !keys.has(k));
    const sounds = new Map<string, number>();
    for (const r of rs) for (const w of badWords(r.words)) for (const snd of soundsOf(w)) sounds.set(snd, (sounds.get(snd) ?? 0) + 1);
    return {
      id: s.id,
      weeks: weekStarts.map((ws) => {
        const inWeek = rs.filter((r) => weekStart(r.lesson_key) === ws);
        const lessons = lessonDates.filter((k) => weekStart(k) === ws && k >= joined);
        return { start: ws, stars: inWeek.reduce((a, r) => a + (r.stars ?? 0), 0), max: lessons.length * CLASS_SIZE * 3, lessons: lessons.length, done: new Set(inWeek.map((r) => r.lesson_key)).size };
      }),
      missed: { count: missed.length, dates: missed.slice(-5) },
      sounds: [...sounds].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([s, n]) => ({ s, n })),
    };
  });
  // This week: how many students finished each lesson, the average stars and the tongue twisters with most mistakes.
  const weekRs = [...results.values()].filter((r) => weekStart(r.lesson_key) === thisWeek);
  const perTwister = new Map<number, { errors: number; stars: number; n: number }>();
  for (const r of weekRs) {
    const t = perTwister.get(r.twister_id) ?? { errors: 0, stars: 0, n: 0 };
    t.errors += badWords(r.words).length; t.stars += r.stars ?? 0; t.n += 1;
    perTwister.set(r.twister_id, t);
  }
  const lessonsThisWeek = lessonDates.filter((k) => weekStart(k) === thisWeek).map((k) => {
    const rs = weekRs.filter((r) => r.lesson_key === k);
    const perStudent = new Map<string, number>();
    for (const r of rs) perStudent.set(r.student_id, (perStudent.get(r.student_id) ?? 0) + 1);
    return { key: k, finished: [...perStudent.values()].filter((n) => n >= CLASS_SIZE).length, started: perStudent.size, students: students.length };
  });
  return {
    ok: true, groupId: g.id, today, current, weeks: weekStarts, students: out,
    summary: {
      weekStart: thisWeek, lessons: lessonsThisWeek,
      avgStars: weekRs.length ? Math.round((weekRs.reduce((a, r) => a + (r.stars ?? 0), 0) / weekRs.length) * 10) / 10 : null,
      hardest: [...perTwister].map(([id, t]) => ({ id, errors: t.errors, avg: Math.round((t.stars / t.n) * 10) / 10 }))
        .sort((a, b) => b.errors - a.errors || a.avg - b.avg).slice(0, 3),
    },
  };
}

// ---------- families ----------

const fullName = (s: { first_name: string; last_name: string }) => `${s.first_name}${s.last_name ? ` ${s.last_name}` : ''}`;
const newCode = () => [...crypto.getRandomValues(new Uint8Array(12))].map((x) => CODE_ABC[x % CODE_ABC.length]).join('');
const dateLabel = (key: string) => { const d = new Date(`${key}T00:00:00Z`); return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}`; };
const clock = () => new Date(Date.now() + TZ_MS).toISOString().slice(11, 16);
const starsLabel = (n: number) => (n > 0 ? '⭐'.repeat(n) : '0 ⭐');

async function familyOf(studentId: string) {
  const { data, error } = await db.from('tez_aytish_family_links').select('telegram_user_id,name,username,linked_at,ack_at')
    .eq('student_id', studentId).eq('active', true).order('linked_at');
  if (error) throw new Error('family_query_failed');
  return (data ?? []).map((f) => ({ telegramId: Number(f.telegram_user_id), name: f.name, username: f.username, linkedAt: f.linked_at, ack: !!f.ack_at }));
}
// Which students already heard a «Barakalla» for one of these lessons.
async function loadPraise(sids: string[], keys: string[]) {
  const out = new Set<string>();
  if (!sids.length || !keys.length) return out;
  const { data, error } = await db.from('tez_aytish_bonuses').select('student_id,ref').in('student_id', sids).eq('kind', 'praise').in('ref', keys);
  if (error) throw new Error('praise_query_failed');
  for (const r of data ?? []) out.add(`${r.student_id}|${r.ref}`);
  return out;
}

async function familyCounts(sids: string[]) {
  const out = new Map<string, number>();
  if (!sids.length) return out;
  const { data, error } = await db.from('tez_aytish_family_links').select('student_id').in('student_id', sids).eq('active', true);
  if (error) throw new Error('family_query_failed');
  for (const f of data ?? []) out.set(f.student_id, (out.get(f.student_id) ?? 0) + 1);
  return out;
}
async function loadAttendance(gids: string[], keys: string[] | null, from?: string) {
  const out = new Map<string, string>();
  if (!gids.length || (keys && !keys.length)) return out;
  let q = db.from('tez_aytish_attendance').select('student_id,lesson_key,status').in('group_id', gids);
  if (keys) q = q.in('lesson_key', keys);
  if (from) q = q.gte('lesson_key', from);
  const { data, error } = await q;
  if (error) throw new Error('attendance_query_failed');
  for (const a of data ?? []) out.set(`${a.student_id}|${a.lesson_key}`, a.status);
  return out;
}
async function lessonOf(g: Group) {
  const today = todayKey();
  const [modules, weeks, early] = await Promise.all([loadModules(), loadWeeks([g.id], addDays(weekStart(today), -7)), loadEarly([g.id], addDays(today, -14))]);
  return currentLesson(g, weeks, early.get(g.id) ?? [], modules, today);
}
async function twisterTexts(ids: number[]) {
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const { data } = await db.from('tez_aytish_twisters').select('id,text').in('id', ids);
  for (const t of data ?? []) out.set(Number(t.id), t.text);
  return out;
}
function badDisplay(words: unknown) {
  return Array.isArray(words)
    ? words.filter((w: any) => w && (w.v === 'wrong' || w.v === 'missing')).map((w: any) => String(w.d ?? w.t ?? '')).filter(Boolean).slice(0, 6)
    : [];
}

// The student's personal link to the families' bot, made on first use; { rotate: true } replaces it (the old link stops
// working). With it come the accounts linked through it.
async function studentLink(me: Me, b: any) {
  needStaff(me);
  const s = await studentFor(me, b?.studentId);
  let code = s.link_code;
  if (!code || b?.rotate === true) {
    let saved: string | null = null;
    for (let i = 0; i < 3 && !saved; i++) {
      const next = newCode();
      const { error } = await db.from('tez_aytish_students').update({ link_code: next, link_rotated_at: code ? new Date().toISOString() : null }).eq('id', s.id);
      if (!error) saved = next;
      else if (error.code !== '23505') throw new Error('link_save_failed');
    }
    if (!saved) throw new Error('link_save_failed');
    code = saved;
  }
  const one = await oneBot(db);
  return { ok: true, studentId: s.id, url: linkUrl(code, one), family: await familyOf(s.id), botReady: one ? !!LITE_TOKEN : !!FAMILY_BOT_TOKEN };
}

async function unlinkFamily(me: Me, b: any) {
  needStaff(me);
  const s = await studentFor(me, b?.studentId);
  const tid = Number(b?.telegramId);
  if (!Number.isSafeInteger(tid) || tid <= 0) fail(400, 'bad_family');
  const { data, error } = await db.from('tez_aytish_family_links').update({ active: false, unlinked_at: new Date().toISOString(), unlinked_by: me.id })
    .eq('student_id', s.id).eq('telegram_user_id', tid).eq('active', true).select('telegram_user_id');
  if (error) throw new Error('unlink_failed');
  if (!data?.length) fail(404, 'family_not_found');
  return { ok: true, family: await familyOf(s.id) };
}

// «Keldi» for the group's current lesson (the lesson date even without a module picked). Unmarking deletes the mark.
async function attend(me: Me, b: any) {
  needStaff(me);
  const s = await studentFor(me, b?.studentId);
  const l = await lessonOf(s.group);
  if (!l.key) fail(400, 'no_lesson');
  if (b?.present === false) {
    const { error } = await db.from('tez_aytish_attendance').delete().eq('student_id', s.id).eq('lesson_key', l.key);
    if (error) throw new Error('attend_failed');
    return { ok: true, lessonKey: l.key, attended: false, sent: 0, recipients: 0 };
  }
  const { data: old } = await db.from('tez_aytish_attendance').select('status').eq('student_id', s.id).eq('lesson_key', l.key).maybeSingle();
  if (!(b?.auto === true && old)) {
    const { error } = await db.from('tez_aytish_attendance').upsert({
      student_id: s.id, lesson_key: l.key, group_id: s.group.id, status: 'keldi', source: b?.auto === true ? 'auto' : 'teacher', marked_by: me.id, marked_at: new Date().toISOString(),
    });
    if (error) throw new Error('attend_failed');
  }
  const out = await familyOnce(me, s.id, l.key, 'keldi', `✅ ${fullName(s)} darsga keldi.\n${s.group.name} · ${dateLabel(l.key)}, ${clock()}`);
  return { ok: true, lessonKey: l.key, attended: true, ...out };
}

// After the student's lesson: once every card of the lesson has a clear check, the family gets the stars, the words
// with mistakes and the homework (the module's tongue twisters not done in class, plus the lesson's ones with 0-1 star).
async function lessonDone(me: Me, b: any) {
  needStaff(me);
  const s = await studentFor(me, b?.studentId);
  const l = await lessonOf(s.group);
  if (l.status !== 'open' || !l.key) return { ok: true, complete: false, sent: 0, recipients: 0 };
  const results = await lessonResults([s.group.id], { keys: [l.key] });
  const mine = l.ids.map((id) => results.get(`${s.id}|${l.key}|${id}`));
  if (mine.some((r) => !r)) return { ok: true, complete: false, sent: 0, recipients: 0 };
  const stars = mine.map((r) => r!.stars ?? 0);
  const homework = [...new Set([...l.homework, ...l.ids.filter((_, i) => stars[i] <= 1)])];
  const texts = await twisterTexts([...l.ids, ...l.homework]);
  const total = stars.reduce((a, n) => a + n, 0);
  const mass = Math.round((MASS.came + MASS.said * l.ids.length + MASS.star * total) * 10) / 10;
  const lines = l.ids.map((id, i) => {
    const bad = badDisplay(mine[i]!.words);
    return `${i + 1}. ${texts.get(id) ?? `№${id}`} — ${starsLabel(stars[i])}${bad.length ? `\n    xato: ${bad.join(', ')}` : ''}`;
  });
  const text = `📘 ${fullName(s)} · ${dateLabel(l.key)} darsi\nGuruh: ${s.group.name}\n\n${lines.join('\n')}\n\nJami: ${total} / ${l.ids.length * 3} ⭐\n💪 Massa: +${String(mass).replace('.', ',')} kg`
    + (homework.length ? `\n\n🏠 Uyga vazifa (keyingi darsgacha):\n${homework.map((id) => `• ${texts.get(id) ?? `№${id}`}`).join('\n')}\n\nUyda avval sekin, keyin tez, ovoz chiqarib ayting.` : '');
  const button = { inline_keyboard: [[{ text: '💪 Profilni koʻrish', web_app: { url: `${TRAINER_URL}?kc=1&s=${s.id}` } }]] };
  const out = await familyOnce(me, s.id, l.key, 'lesson', text, button);
  return { ok: true, complete: true, mass, ...out };
}

// «Barakalla»: the teacher praises one student of the lesson going on. The row is written first and only once per
// student and lesson, so a second tap neither doubles the kilogram nor writes to the family again.
async function praise(me: Me, b: any) {
  needStaff(me);
  const s = await studentFor(me, b?.studentId);
  const l = await lessonOf(s.group);
  if (!l.key) fail(400, 'no_lesson');
  const season = `${l.key.slice(0, 7)}-01`;
  const { data: fresh, error } = await db.from('tez_aytish_bonuses')
    .upsert({ student_id: s.id, season, kind: 'praise', ref: l.key, kg: PRAISE_KG, note: 'Barakalla', given_by: me.id }, { onConflict: 'student_id,kind,ref', ignoreDuplicates: true })
    .select('kind');
  if (error) throw new Error('praise_failed');
  if (!fresh?.length) return { ok: true, lessonKey: l.key, already: true, sent: 0, recipients: 0 };
  const text = `👏 Barakalla, ${fullName(s)}!\n${s.group.name} · ${dateLabel(l.key)} darsida oʻqituvchi seni maqtadi.\n\n💪 Kurashchi +${PRAISE_KG} kg oldi.`;
  const button = { inline_keyboard: [[{ text: '💪 Profilni koʻrish', web_app: { url: `${TRAINER_URL}?kc=1&s=${s.id}` } }]] };
  const out = await familyOnce(me, s.id, l.key, 'praise', text, button);
  return { ok: true, lessonKey: l.key, kg: PRAISE_KG, ...out };
}

// A family message is sent once per student, lesson and kind: the log row is written first, so a repeat sends nothing.
// While nobody is linked nothing is logged, so a later call can still send. The self-test never sends: it gets the text.
async function familyOnce(me: Me, studentId: string, lessonKey: string, kind: string, text: string, markup?: unknown) {
  const family = await familyOf(studentId);
  if (!family.length) return { sent: 0, recipients: 0 };
  const { data: fresh, error } = await db.from('tez_aytish_notifications')
    .upsert({ student_id: studentId, lesson_key: lessonKey, kind, recipients: family.length }, { onConflict: 'student_id,lesson_key,kind', ignoreDuplicates: true })
    .select('kind');
  if (error) throw new Error('notify_log_failed');
  if (!fresh?.length) return { sent: 0, recipients: family.length, already: true };
  if (me.selftest) return { sent: 0, recipients: family.length, preview: text };
  const one = await oneBot(db);
  let sent = 0;
  for (const f of family) if (await sendFamily(FAMILY_BOT_TOKEN, one, f.telegramId, text, markup)) sent++;
  await db.from('tez_aytish_notifications').update({ sent }).eq('student_id', studentId).eq('lesson_key', lessonKey).eq('kind', kind);
  return { sent, recipients: family.length };
}

// ---------- helpers ----------

function clean(v: unknown, max: number) { return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''; }
async function readJson(req: Request) {
  const text = await req.text();
  if (text.length > MAX_BODY) fail(413, 'body_too_large');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { fail(400, 'bad_json'); }
}
async function selftestUser(req: Request): Promise<TgUser | null> {
  const token = req.headers.get('x-selftest-token') ?? '';
  if (!token) return null;
  const sha = await sha256Hex(token);
  if (!SELFTEST_SHA256.some((s) => constantTimeEqual(sha, s))) fail(403, 'forbidden');
  const id = Number(req.headers.get('x-selftest-as'));
  if (!Number.isSafeInteger(id) || id <= 0) fail(400, 'selftest_as_required');
  return { id, name: 'Selftest', username: null, selftest: true };
}
// Same check as tez-aytish-api: Telegram WebApp initData valid for 1 hour, signed by the kids' bot or by
// @SuperIntellektBot, whose «Boshqaruv» opens teacher mode too.
async function verifyInitData(raw: string): Promise<TgUser | null> {
  if (!raw || raw.length > 8192 || !APP_BOT_TOKEN) return null;
  const params = new URLSearchParams(raw);
  const supplied = params.get('hash') ?? '';
  const authDate = Number(params.get('auth_date'));
  const userText = params.get('user');
  if (!/^[a-f0-9]{64}$/i.test(supplied) || !Number.isFinite(authDate) || Date.now() / 1000 - authDate > 3600 || authDate > Date.now() / 1000 + 30 || !userText) return null;
  params.delete('hash');
  const checkString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  let signed = false;
  for (const token of [APP_BOT_TOKEN, LITE_TOKEN]) {
    if (!token || signed) continue;
    const secret = await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc.encode(token));
    const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(checkString)));
    signed = constantTimeEqual([...digest].map((x) => x.toString(16).padStart(2, '0')).join(''), supplied.toLowerCase());
  }
  if (!signed) return null;
  try {
    const u = JSON.parse(userText);
    if (!Number.isSafeInteger(u.id) || u.id <= 0) return null;
    const name = [u.first_name, u.last_name].filter((x: unknown) => typeof x === 'string' && x.trim()).join(' ').trim().slice(0, 80);
    return { id: u.id, name, username: typeof u.username === 'string' ? u.username.slice(0, 64) : null };
  } catch { return null; }
}
async function limit(key: string, max: number, seconds: number) {
  const { data, error } = await db.rpc('yba_consume_rate_limit_internal', { p_bucket_hash: await sha256Hex(key), p_max_requests: max, p_window_seconds: seconds });
  return !error && data === true;
}
function constantTimeEqual(a: string, b: string) {
  const aa = enc.encode(a), bb = enc.encode(b);
  let d = aa.length ^ bb.length;
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) d |= (aa[i] ?? 0) ^ (bb[i] ?? 0);
  return d === 0;
}
async function sha256Hex(v: string) {
  const x = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(v)));
  return [...x].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function cors(origin: string) {
  return {
    'access-control-allow-origin': ORIGINS.has(origin) ? origin : 'null',
    'access-control-allow-headers': 'content-type,x-telegram-init-data',
    'access-control-allow-methods': 'POST,OPTIONS',
    'access-control-max-age': '600',
    'vary': 'Origin',
  };
}
function reply(origin: string, data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors(origin), 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
