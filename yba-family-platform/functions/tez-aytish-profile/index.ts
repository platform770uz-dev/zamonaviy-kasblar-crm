// Supabase Edge Function: tez-aytish-profile (v3) — project trxnsqpdekokqvtefxlt; source kept in zamonaviy-kasblar-crm/yba-family-platform/
// functions/tez-aytish-profile (from 2026-12-12; deployed as a wrapper pinned to a commit, as tez-aytish-api).
// The student «Profil» of the Tez aytish trainer (a hologram kurash wrestler that gains mass) and the homework the
// child says at home. POST /tez-aytish-profile/{action} with a JSON body and the header x-telegram-init-data. The
// trainer page opens from two bots, so the initData may be signed by the kids' bot (teachers; a family account that
// uses that bot too) or by the family bot @kidscast_bot. A student is shown to the owner (an active admin), to the
// teacher of the student's group and to every account linked to the student in the family bot; classmates never see
// each other. Actions:
//   me        who is asking and their linked children with the current mass
//   get       { studentId, lessonKey? } one profile: mass, title, the season's history, finished seasons, how the
//             figure looks, the mass this viewer saw last and whether homework is waiting; with lessonKey also what
//             that lesson gave
//   homework  { studentId } the tongue twisters to say at home now, with what the lesson gave each one and what the
//             child has already said at home (the page checks them through tez-aytish-api /check with home: true)
//   seen      { studentId, kg } this viewer has watched the figure grow to kg, so the animation is not repeated
//   obuna     { studentId } whether the family has paid for the child (owner, 2026-12-25); with plan: 'oy' | 'yarim' also
//             the Payme page for that payment. The rule and the payments live in project zamonaviy-kasblar and are asked
//             through sik-lite (?obuna=1). A closed child answers 402 obuna_closed to a family everywhere else; the
//             teacher and the owner are never stopped, and lessons in the class do not depend on it
//   set       { studentId, figure?: 'm' | 'f', color? } how the figure looks
//   group     { groupId } staff only: the mass and the title of every student of a group
//   lite      @SuperIntellektBot (function sik-lite, header x-sik-tez = sha256('sik-tez:' + its token)) links an account by
//             the student's personal link { do: 'code', code, tg, name, username }, or an account that already holds the child
//             there { do: 'child', studentId, tg, … }, and records «Tushunarli» { do: 'ack', studentId, tg }
//   cron      pg_cron calls this through pg_net with the secret kept in tez_aytish_settings: { job: 'homework' } is
//             the 18:00 reminder on the eve of a lesson, { job: 'absent' } the 20:00 message to a family whose child
//             was not at today's lesson, { job: 'week' } the Monday 9:00 summary of the week just gone; { job: 'notice',
//             id, day, text, send } is called by hand for one message of the owner to every linked family: without
//             send: true it only counts who would get it. Each message
//             goes out once (tez_aytish_notifications).
// Mass rules (approved by the owner on 2026-11-17; homework added 2026-11-18). A season is a calendar month in
// Asia/Tashkent and starts at 30 kg.
//   coming to a lesson («Keldi», or a lesson result on that day)        +2 kg
//   each tongue twister said in the lesson with a clear check           +0.5 kg (CLASS_SIZE per lesson)
//   each star                                                           +0.5 kg
//   each tongue twister of the homework said at home                    +0.5 kg
//   each star at home above the one the same tongue twister got in class +0.5 kg
//   the whole homework said at home                                     +1 kg
//   a week (Monday-Sunday) with no missed lesson and no missed homework +3 kg on the next Monday
//   each badge (BADGES; they are earned again every season)           +2 kg
//   the homework done 2 weeks in a row +1 kg, 3 weeks +2, 4 or more   +3 kg on that Monday
//   the teacher's «Barakalla», one per lesson (tez_aytish_bonuses)    +1 kg
// The homework of a lesson = the module's tongue twisters left out of the lesson, plus those of the lesson the
// student said with 0 or 1 star (one never said counts as 0, so a missed lesson leaves the whole module). It opens
// once the student's lesson is over and closes when the group's next lesson opens. A homework whose deadline falls
// before HOMEWORK_FROM is not asked for in the week bonus, so no one loses a bonus earned before this existed.
// The extra set (owner, 2026-12-22, a New Year gift): two days after the week's last lesson the whole of a second module
// opens at home until the next lesson (public.tez_aytish_extra_of picks and keeps it; the switch is the row 'extra_home'
// of tez_aytish_settings). Each of its tongue twisters gives +0.5 kg and +0.5 per star. It is a gift: it is never
// counted in the week bonus, the streak or the whole homework, and no reminder is sent for it.
// Mass is never taken away.
// A lesson took place if at least one student of the group came. Lessons before a student joined the group are not
// counted against them. Titles start at 30 / 35 / 45 / 60 / 80 / 100 kg. The mass of the running season is counted on
// every request from the lesson and home results (tez_aytish_attempts) and the «Keldi» marks
// (tez_aytish_attendance); a finished season is written once to tez_aytish_seasons the first time someone opens a
// profile of that group in a later month.
// Testing: a request with x-selftest-token (sha256 below) acts as the Telegram user in x-selftest-as, with no origin;
// x-selftest-today: YYYY-MM-DD then sets the day the mass is counted for, and /cron answers with what it would send.
import { createClient } from 'npm:@supabase/supabase-js@2.95.0';
import { oneBot, sendFamily } from '../_shared/one-bot.ts';

const enc = new TextEncoder();
const API = Deno.env.get('SUPABASE_URL') ?? '';
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const KIDS_BOT_TOKEN = (Deno.env.get('TELEGRAM_KIDS_BOT_TOKEN') ?? '').trim() || (Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '');
const FAMILY_BOT_TOKEN = (Deno.env.get('KIDSCAST_BOT_TOKEN') ?? '').trim();
const ORIGINS = new Set(
  (Deno.env.get('TEZ_AYTISH_ORIGINS') ?? 'https://platform770uz-dev.github.io').split(',').map((s) => s.trim()).filter(Boolean),
);
// sha256 of the selftest token: the TEZ_AYTISH_SELFTEST_SHA256 secret, plus those the deploy wrapper hands over in
// globalThis.__TEZ_SELFTEST_SHA256 (the public repository keeps no hashes).
const SELFTEST_SHA256 = [...(Array.isArray((globalThis as any).__TEZ_SELFTEST_SHA256) ? (globalThis as any).__TEZ_SELFTEST_SHA256 : []), Deno.env.get('TEZ_AYTISH_SELFTEST_SHA256') ?? '']
  .map((x: unknown) => String(x).trim().toLowerCase()).filter((x: string) => /^[0-9a-f]{64}$/.test(x));
const LITE_BOT_TOKEN = (Deno.env.get('SIK_LITE_BOT_TOKEN') ?? '').trim();
const OBUNA_URL = 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/sik-lite?obuna=1';
const TRAINER_URL = 'https://platform770uz-dev.github.io/yba-public-miniapp/tez-aytish/';
const TZ_MS = 5 * 3600_000; // Asia/Tashkent is UTC+5 all year
const CLASS_SIZE = 4; // tongue twisters of one lesson, as in tez-aytish-teacher
const HOME_TRIES = 5; // the same limit as in tez-aytish-api (2026-12-12)
const KG = { start: 30, came: 2, said: 0.5, star: 0.5, week: 3, home: 0.5, homeStar: 0.5, homeAll: 1, badge: 2, praise: 1 };
// Weeks in a row with the whole homework done, from the second one on; a longer run gives no more than 3 kg.
const STREAK_KG = [0, 0, 1, 2, 3];
// Badges are earned again every season. They are worked out from the results themselves, so nothing is stored.
const BADGES: { kind: string; name: string; note: string }[] = [
  { kind: 'first3', name: 'Birinchi 3 yulduz', note: 'Mavsumda birinchi marta 3 yulduz' },
  { kind: 'perfect', name: 'Toʻliq dars', note: 'Bir darsdagi hamma tez aytish 3 yulduzga' },
  { kind: 'module', name: 'Modul ustasi', note: 'Haftaning barcha tez aytishlari 3 yulduzga (darsda yoki uyda)' },
  { kind: 'week_star', name: 'Hafta yulduzi', note: 'Guruhda hafta davomida eng koʻp yulduz' },
  { kind: 'no_miss', name: 'Darssiz oy', note: 'Oy davomida bironta dars qoldirilmadi' },
];
const BONUS_NAME: Record<string, string> = { ...Object.fromEntries(BADGES.map((b) => [b.kind, b.name])),
  streak: 'Uyga vazifa seriyasi', praise: 'Oʻqituvchidan: Barakalla!', extra: 'Qoʻshimcha tez aytishlar' };
// Home checks outside the lesson's module are the extra set; it exists for lessons from this day on.
const EXTRA_FROM = '2026-12-20';
// Homework in the trainer went live on 2026-11-18, but a week bonus is only asked to include it once every family
// has had a week to see it: the first deadline that counts is the one of the lesson on 2026-11-22.
const HOMEWORK_FROM = '2026-11-23';
const TITLES = [
  { from: 30, name: 'Yangi kurashchi' }, { from: 35, name: 'Havaskor' }, { from: 45, name: 'Sportchi' },
  { from: 60, name: 'Polvon' }, { from: 80, name: 'Chempion' }, { from: 100, name: 'Afsona' },
];
const COLORS = ['moviy', 'yashil', 'binafsha', 'oltin'];
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const DAYS = ['dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba', 'yakshanba'];
const PAGE = 1000;
const MAX_BODY = 4_000;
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
  if (!API || !KEY || (!KIDS_BOT_TOKEN && !FAMILY_BOT_TOKEN)) return reply(origin, { error: 'server_not_configured' }, 500);
  const action = new URL(req.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) fail(413, 'body_too_large');
    let user = await selftestUser(req);
    let today = todayKey();
    if (user) {
      const asOf = req.headers.get('x-selftest-today') ?? '';
      if (DATE.test(asOf)) today = asOf;
    }
    if (action === 'cron') {
      const body = await readJson(req);
      if (!user && !await cronAllowed(req)) fail(403, 'forbidden');
      return reply(origin, await cron(body, today, !!user));
    }
    if (action === 'lite') {
      if (!LITE_BOT_TOKEN || !constantTimeEqual(req.headers.get('x-sik-tez') ?? '', await sha256Hex(`sik-tez:${LITE_BOT_TOKEN}`))) fail(403, 'forbidden');
      return reply(origin, await liteDoor(await readJson(req)));
    }
    if (!user) {
      if (!ORIGINS.has(origin)) fail(403, 'origin_not_allowed');
      const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
      if (!await limit(`tezp-ip:${ip}`, 120, 60)) fail(429, 'rate_limited');
      user = await verifyInitData(req.headers.get('x-telegram-init-data') ?? '');
      if (!user) fail(401, 'invalid_or_expired_init_data');
      if (!await limit(`tezp-tg:${user.id}`, 90, 60)) fail(429, 'rate_limited');
    }
    const body = await readJson(req);
    const me = await whoAmI(user);
    if (action === 'me') return reply(origin, await mine(me, today));
    if (action === 'get') return reply(origin, await profile(me, body, today));
    if (action === 'homework') return reply(origin, await homeworkNow(me, body, today));
    if (action === 'obuna') return reply(origin, await obunaAction(me, body));
    if (action === 'seen') return reply(origin, await markSeen(me, body, today));
    if (action === 'set') return reply(origin, await setLook(me, body));
    if (action === 'group') return reply(origin, await groupMass(me, body, today));
    if (action === 'unit' && me.via === 'selftest') return reply(origin, unitCheck());
    fail(404, 'not_found');
  } catch (e) {
    if (e instanceof HttpError) return reply(origin, { error: e.message }, e.status);
    const message = e instanceof Error ? e.message : String(e);
    console.error('tez-aytish-profile', action, message);
    return reply(origin, { error: message || 'request_failed' }, 500);
  }
});

// ---------- who is asking ----------

type TgUser = { id: number; name: string; via: 'kids' | 'family' | 'lite' | 'selftest' };
type Me = TgUser & { owner: boolean; teacher: boolean };

async function whoAmI(user: TgUser): Promise<Me> {
  const [admin, teacher] = await Promise.all([
    db.from('admins').select('id').eq('telegram_user_id', user.id).eq('active', true).maybeSingle(),
    db.from('tez_aytish_teachers').select('status').eq('telegram_user_id', user.id).maybeSingle(),
  ]);
  return { ...user, owner: !admin.error && !!admin.data, teacher: teacher.data?.status === 'active' };
}

// ---------- dates (Tashkent calendar days as 'YYYY-MM-DD') ----------

const dayOf = (ms: number) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const todayKey = () => dayOf(Date.now());
function addDays(key: string, n: number) {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function addMonths(season: string, n: number) {
  const d = new Date(`${season}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(key: string) { const w = new Date(`${key}T00:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; } // Monday 1 ... Sunday 7
const weekStart = (key: string) => addDays(key, 1 - weekday(key));
const seasonOf = (key: string) => `${key.slice(0, 7)}-01`;
const dayLabel = (key: string) => `${DAYS[weekday(key) - 1]}, ${Number(key.slice(8, 10))}-${MONTHS[Number(key.slice(5, 7)) - 1]}`;
// After 18:00 Tashkent a lesson day counts as over, so a child who was not there can start the homework the same
// evening (that is when the bot writes to the family) instead of waiting for midnight.
const lateHour = () => Number(new Date(Date.now() + TZ_MS).toISOString().slice(11, 13)) >= 18;
function lastLessonDate(days: number[], key: string) {
  for (let i = 0; i < 7; i++) { const k = addDays(key, -i); if (days.includes(weekday(k))) return k; }
  return null;
}
function nextLessonDate(days: number[], key: string) {
  for (let i = 1; i <= 7; i++) { const k = addDays(key, i); if (days.includes(weekday(k))) return k; }
  return null;
}

// ---------- lessons, modules and homework ----------

type Module = { id: string; ids: number[] };
type Plan = { ids: number[]; classIds: number[]; rest: number[] };
type GroupRow = { id: string; teacher_id: number; name: string; lesson_days: number[] };

const planOf = (m: Module | undefined): Plan | null =>
  (m ? { ids: m.ids, classIds: m.ids.slice(0, CLASS_SIZE), rest: m.ids.slice(CLASS_SIZE) } : null);

// What the student still has to say at home for one lesson: the module's tongue twisters left out of the lesson plus
// those of the lesson with 0 or 1 star. A tongue twister the student never said counts as 0, so a missed lesson
// leaves the whole module. Nothing is asked for until the student's lesson is over (all of its cards checked) or the
// lesson day itself has passed.
function homeworkSet(plan: Plan, lesson: Map<number, number> | undefined, over: boolean) {
  const got = lesson ?? new Map<number, number>();
  if (got.size < plan.classIds.length && !over) return [];
  return plan.ids.filter((id) => plan.rest.includes(id) || (got.get(id) ?? 0) <= 1);
}

// ---------- the mass of a season ----------

type Res = { student_id: string; lesson_key: string; twister_id: number; stars: number | null; kind: string | null; created_at: string };
type Att = { student_id: string; lesson_key: string; status: string };
type Kid = { id: string; joined: string };
type HomeDone = { stars: number; day: string };
type Praise = { student_id: string; kind: string; ref: string; kg: number; created_at: string };
type Bonus = { kind: string; day: string; kg: number; n?: number };
type Mass = {
  kg: number; stars: number; dim: boolean; missed: string[]; bonuses: Bonus[];
  lessons: { key: string; said: number; stars: number; kg: number }[];
  homework: { key: string; day: string; said: number; of: number; stars: number; whole: boolean; kg: number }[];
  weeks: { day: string; kg: number }[];
  extras: { key: string; day: string; said: number; stars: number; kg: number }[];
};

const round1 = (n: number) => Math.round(n * 10) / 10;
function titleIndex(kg: number) {
  let i = 0;
  for (let k = 0; k < TITLES.length; k++) if (kg >= TITLES[k].from) i = k;
  return i;
}

// The students of one group. `results` are clear checks in the order they were made (lesson and home), `attendance`
// the «Keldi» marks; both may reach back before the season (the first Monday of a season rewards the week before it,
// and homework of the month before may be said at home in this one).
function seasonMass(season: string, today: string, kids: Kid[], results: Res[], attendance: Att[], plans: Map<string, Plan>, days: number[], late = false, praise: Praise[] = []) {
  const end = addMonths(season, 1);
  const ids = new Set(kids.map((k) => k.id));
  const done = new Map<string, Map<number, number>>(); // student|lesson -> tongue twister -> stars said in class
  const home = new Map<string, Map<number, HomeDone>>(); // student|lesson -> tongue twister -> what home gave
  const came = new Set<string>(); // student|lesson
  for (const r of results) {
    if (!ids.has(r.student_id)) continue;
    const k = `${r.student_id}|${r.lesson_key}`;
    if (r.kind === 'home') {
      const day = dayOf(Date.parse(r.created_at));
      if (day > today) continue;
      let tw = home.get(k);
      if (!tw) { tw = new Map(); home.set(k, tw); }
      // a tongue twister may be tried again until it is passed (2026-12-12): the best try counts
      const id = Number(r.twister_id), st = Number(r.stars) || 0, was = tw.get(id);
      if (!was || st > was.stars) tw.set(id, { stars: st, day });
      continue;
    }
    if (r.lesson_key > today) continue;
    let tw = done.get(k);
    if (!tw) { tw = new Map(); done.set(k, tw); }
    if (!tw.has(Number(r.twister_id)) && tw.size < CLASS_SIZE) tw.set(Number(r.twister_id), Number(r.stars) || 0);
    came.add(k);
  }
  for (const a of attendance) if (ids.has(a.student_id) && a.status === 'keldi' && a.lesson_key <= today) came.add(`${a.student_id}|${a.lesson_key}`);
  const held = [...new Set([...came].map((k) => k.split('|')[1]))].sort(); // the lessons that took place
  // Stars of each day, lesson and home alike: the week's leader is found with them.
  const starsOn = new Map<string, Map<string, number>>();
  const addStars = (kid: string, day: string, n: number) => {
    if (!n) return;
    let byDay = starsOn.get(kid);
    if (!byDay) { byDay = new Map(); starsOn.set(kid, byDay); }
    byDay.set(day, (byDay.get(day) ?? 0) + n);
  };
  for (const [k, tw] of done) { const [kid, key] = k.split('|'); addStars(kid, key, [...tw.values()].reduce((a, n) => a + n, 0)); }
  for (const [k, tw] of home) { const kid = k.split('|')[0]; for (const h of tw.values()) addStars(kid, h.day, h.stars); }
  const weekStars = (kid: string, from: string, to: string) => {
    let n = 0;
    for (const [day, st] of starsOn.get(kid) ?? []) if (day >= from && day < to) n += st;
    return n;
  };
  const out = new Map<string, Mass>();
  for (const kid of kids) {
    const lessons: Mass['lessons'] = [], homework: Mass['homework'] = [], weeks: Mass['weeks'] = [], missed: string[] = [], extras: Mass['extras'] = [];
    for (const key of held) {
      if (key < season || key >= end) continue;
      const tw = done.get(`${kid.id}|${key}`);
      if (came.has(`${kid.id}|${key}`)) {
        const said = tw ? tw.size : 0, stars = tw ? [...tw.values()].reduce((a, n) => a + n, 0) : 0;
        lessons.push({ key, said, stars, kg: round1(KG.came + KG.said * said + KG.star * stars) });
      } else if (key >= kid.joined) missed.push(key);
    }
    // Homework is counted on the day it was said, so work done after the month turned belongs to the new season.
    for (const key of plans.keys()) {
      if (key < kid.joined || key > today) continue;
      const hw = homeworkSet(plans.get(key)!, done.get(`${kid.id}|${key}`), key < today || late);
      const mine = home.get(`${kid.id}|${key}`);
      if (mine && key >= EXTRA_FROM) {
        const plus = [...mine].filter(([id]) => !plans.get(key)!.ids.includes(id)).map(([, h]) => h);
        const last = plus.reduce((a, h) => (h.day > a ? h.day : a), '');
        const st = plus.reduce((a, h) => a + h.stars, 0);
        if (plus.length && last >= season && last < end) extras.push({ key, day: last, said: plus.length, stars: st, kg: round1(KG.home * plus.length + KG.homeStar * st) });
      }
      if (!hw.length || !mine) continue;
      const lesson = done.get(`${kid.id}|${key}`);
      let kg = 0, stars = 0, said = 0, day = '';
      for (const id of hw) {
        const h = mine.get(id);
        if (!h) continue;
        const gain = Math.max(0, h.stars - (lesson?.get(id) ?? 0));
        said += 1; stars += gain; kg += KG.home + KG.homeStar * gain;
        if (h.day > day) day = h.day;
      }
      if (!said || day < season || day >= end) continue;
      const whole = said >= hw.length;
      if (whole) kg += KG.homeAll;
      homework.push({ key, day, said, of: hw.length, stars, whole, kg: round1(kg) });
    }
    // Monday: a full week of lessons and of homework whose deadline fell in it.
    for (let d = season; d < end && d <= today; d = addDays(d, 1)) {
      if (weekday(d) !== 1) continue;
      const from = addDays(d, -7);
      const week = held.filter((k) => k >= from && k < d && k >= kid.joined);
      if (!week.length || !week.every((k) => came.has(`${kid.id}|${k}`))) continue;
      const due = [...plans.keys()].filter((k) => {
        if (k < kid.joined || k >= d) return false;
        const by = nextLessonDate(days, k);
        return !!by && by >= from && by < d && by >= HOMEWORK_FROM;
      });
      const kept = due.every((k) => {
        const hw = homeworkSet(plans.get(k)!, done.get(`${kid.id}|${k}`), true);
        const mine = home.get(`${kid.id}|${k}`);
        return hw.every((id) => mine?.has(id));
      });
      if (kept) weeks.push({ day: d, kg: KG.week });
    }
    // ---- badges, the homework streak and what the teacher gave ----
    const bonuses: Bonus[] = [];
    const mineLesson = (key: string) => done.get(`${kid.id}|${key}`);
    const mineHome = (key: string) => home.get(`${kid.id}|${key}`);
    const inSeason = (d: string) => d >= season && d < end && d <= today;
    const addBonus = (kind: string, day: string, kg: number, n?: number) => { if (inSeason(day) && day >= kid.joined) bonuses.push({ kind, day, kg, n }); };
    const myKeys = new Set<string>();
    for (const k of done.keys()) if (k.startsWith(`${kid.id}|`)) myKeys.add(k.split('|')[1]);
    for (const k of home.keys()) if (k.startsWith(`${kid.id}|`)) myKeys.add(k.split('|')[1]);
    // the first 3 stars of the season, a whole lesson at 3 stars, a whole module at 3 stars
    let first3 = '', perfect = '', module = '';
    for (const key of [...myKeys].sort()) {
      const tw = mineLesson(key), hm = mineHome(key), plan = plans.get(key);
      if (tw) for (const st of tw.values()) if (st === 3 && (!first3 || key < first3)) first3 = key;
      if (hm) for (const h of hm.values()) if (h.stars === 3 && (!first3 || h.day < first3)) first3 = h.day;
      if (!plan) continue;
      if (!perfect && tw && plan.classIds.every((id) => tw.get(id) === 3)) perfect = key;
      const bestOf = (id: number) => Math.max(tw?.get(id) ?? 0, hm?.get(id)?.stars ?? 0);
      if (!module && plan.ids.every((id) => bestOf(id) === 3)) {
        let day = key;
        for (const id of plan.ids) { const h = hm?.get(id); if (h && h.stars === 3 && h.day > day) day = h.day; }
        module = day;
      }
    }
    if (first3) addBonus('first3', first3, KG.badge);
    if (perfect) addBonus('perfect', perfect, KG.badge);
    if (module) addBonus('module', module, KG.badge);
    // the week's leader of the group, counted on the Monday after it
    for (let d = season; d < end && d <= today; d = addDays(d, 1)) {
      if (weekday(d) !== 1) continue;
      const from = addDays(d, -7);
      const mine = weekStars(kid.id, from, d);
      if (!mine) continue;
      if (kids.every((other) => weekStars(other.id, from, d) <= mine)) addBonus('week_star', d, KG.badge, mine);
    }
    // a season that ended with no missed lesson (only once its last lesson day has passed)
    let lastOfSeason = '';
    for (let d = season; d < end; d = addDays(d, 1)) if (days.includes(weekday(d))) lastOfSeason = d;
    if (lastOfSeason && today > lastOfSeason && !missed.length && lessons.length >= 2) addBonus('no_miss', lastOfSeason, KG.badge);
    // weeks in a row with the whole homework done before the deadline
    let run = 0;
    for (let d = weekStart(addDays(season, -35)); d <= today; d = addDays(d, 7)) {
      const from = addDays(d, -7);
      const due = [...plans.keys()].filter((k) => {
        if (k < kid.joined || k >= d) return false;
        const by = nextLessonDate(days, k);
        return !!by && by >= from && by < d && by >= HOMEWORK_FROM;
      });
      if (!due.length) continue; // a week with no deadline neither breaks nor extends the run
      const kept = due.every((k) => {
        const hw = homeworkSet(plans.get(k)!, mineLesson(k), true);
        return hw.every((id) => mineHome(k)?.has(id));
      });
      run = kept ? run + 1 : 0;
      if (run >= 2) addBonus('streak', d, STREAK_KG[Math.min(run, STREAK_KG.length - 1)], run);
    }
    // what the teacher gave by hand: the kilograms are taken as they were written down
    for (const p of praise) {
      if (p.student_id !== kid.id) continue;
      const day = DATE.test(p.ref) ? p.ref : dayOf(Date.parse(p.created_at));
      addBonus(p.kind, day, Number(p.kg) || 0);
    }
    const own = held.filter((k) => k >= kid.joined);
    const last = own.length ? own[own.length - 1] : null;
    out.set(kid.id, {
      kg: round1(KG.start + lessons.reduce((a, l) => a + l.kg, 0) + homework.reduce((a, h) => a + h.kg, 0)
        + weeks.reduce((a, w) => a + w.kg, 0) + bonuses.reduce((a, x) => a + x.kg, 0) + extras.reduce((a, x) => a + x.kg, 0)),
      stars: lessons.reduce((a, l) => a + l.stars, 0) + homework.reduce((a, h) => a + h.stars, 0) + extras.reduce((a, x) => a + x.stars, 0),
      dim: !!last && !came.has(`${kid.id}|${last}`), // missed the group's latest lesson: the hologram is "discharged"
      missed, lessons, homework, weeks, bonuses, extras,
    });
  }
  return out;
}

// ---------- loading ----------

type StudentRow = { id: string; group_id: string; first_name: string; last_name: string; created_at: string; figure: string | null; holo_color: string | null };
const STUDENT_COLS = 'id,group_id,first_name,last_name,active,created_at,figure,holo_color';
const GROUP_COLS = 'id,teacher_id,name,lesson_days,archived_at';
const asGroup = (g: any): GroupRow => ({ id: g.id, teacher_id: Number(g.teacher_id), name: g.name, lesson_days: (g.lesson_days ?? []).map(Number) });

async function all<T>(make: () => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make().range(from, from + PAGE - 1);
    if (error) throw new Error('query_failed');
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < PAGE) return out;
  }
}
async function loadModules() {
  const { data, error } = await db.from('tez_aytish_modules').select('id,twister_ids').eq('active', true);
  if (error) throw new Error('modules_query_failed');
  return new Map<string, Module>((data ?? []).map((m) => [m.id, { id: m.id, ids: (m.twister_ids ?? []).map(Number) }]));
}
async function loadWeeks(gid: string, from: string) {
  const { data, error } = await db.from('tez_aytish_group_weeks').select('week_start,module_id').eq('group_id', gid).gte('week_start', from);
  if (error) throw new Error('weeks_query_failed');
  return new Map<string, string>((data ?? []).map((w) => [w.week_start, w.module_id]));
}
async function loadEarly(gid: string, from: string) {
  const { data, error } = await db.from('tez_aytish_early_opens').select('lesson_date').eq('group_id', gid).gte('lesson_date', from);
  if (error) throw new Error('early_query_failed');
  return (data ?? []).map((e) => e.lesson_date as string);
}
async function groupStudents(groupId: string) {
  const { data, error } = await db.from('tez_aytish_students').select(STUDENT_COLS).eq('group_id', groupId).eq('active', true).order('first_name').order('last_name');
  if (error) throw new Error('students_query_failed');
  return (data ?? []) as StudentRow[];
}
// The group's current lesson: the last lesson day up to today, or one the teacher opened early; it stays current
// until the next lesson opens, and the homework of that lesson is due by then.
function currentLesson(g: GroupRow, weeks: Map<string, string>, early: string[], modules: Map<string, Module>, today: string) {
  const days = g.lesson_days;
  let key = days.length ? lastLessonDate(days, today) : null;
  let next = days.length ? nextLessonDate(days, today) : null;
  if (next && early.includes(next)) { key = next; next = nextLessonDate(days, next); }
  const plan = key ? planOf(modules.get(weeks.get(weekStart(key)) ?? '')) : null;
  return { key, next, plan };
}
// The mass of every student of a group in one season, counted as of `today`.
async function groupSeason(g: GroupRow, students: StudentRow[], season: string, today: string) {
  const sids = students.map((s) => s.id);
  if (!sids.length) return new Map<string, Mass>();
  const end = addMonths(season, 1), to = today < end ? today : addDays(end, -1);
  const back = addDays(season, -45); // homework of the month before can be said at home in this one
  const [results, attendance, weeks, modules, early] = await Promise.all([
    all<Res>(() => db.from('tez_aytish_attempts').select('student_id,lesson_key,twister_id,stars,kind,created_at').in('student_id', sids)
      .eq('stage', 'tez').eq('stt_status', 'Success').gte('lesson_key', back).lte('lesson_key', to).order('created_at').order('id')),
    all<Att>(() => db.from('tez_aytish_attendance').select('student_id,lesson_key,status').in('student_id', sids).gte('lesson_key', back).lte('lesson_key', to)
      .order('lesson_key').order('student_id')),
    loadWeeks(g.id, weekStart(back)), loadModules(), loadEarly(g.id, back),
  ]);
  const { data: praise, error: praiseError } = await db.from('tez_aytish_bonuses').select('student_id,kind,ref,kg,created_at').in('student_id', sids).gte('season', seasonOf(back));
  if (praiseError) throw new Error('bonuses_query_failed');
  const keys = new Set<string>([...results.map((r) => r.lesson_key), ...attendance.map((a) => a.lesson_key), ...early]);
  for (let k = back; k <= to; k = addDays(k, 1)) if (g.lesson_days.includes(weekday(k))) keys.add(k);
  const plans = new Map<string, Plan>();
  for (const k of keys) {
    if (!k || k > to) continue;
    const p = planOf(modules.get(weeks.get(weekStart(k)) ?? ''));
    if (p) plans.set(k, p);
  }
  return seasonMass(season, to, students.map((s) => ({ id: s.id, joined: dayOf(Date.parse(s.created_at)) })), results, attendance, plans, g.lesson_days, lateHour(), (praise ?? []) as Praise[]);
}
// ---------- «Obuna»: is the child paid for ----------
type Obuna = { phase: string; open: boolean; until?: string | null; [k: string]: unknown };
let obunaSecret = '';
async function askObuna(body: Record<string, unknown>): Promise<any> {
  if (!LITE_BOT_TOKEN) return null;
  try {
    if (!obunaSecret) obunaSecret = await sha256Hex(`sik-dz:${LITE_BOT_TOKEN}`);
    const r = await fetch(OBUNA_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sik-dz': obunaSecret }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) });
    return await r.json().catch(() => null);
  } catch { return null; }
}
// No answer leaves the child in: a failure of ours must not lock a family that has paid.
async function obunaOf(ids: string[]): Promise<Record<string, Obuna>> {
  if (!ids.length) return {};
  const r = await askObuna({ legacy: ids });
  if (!r?.ok) console.error('tez-aytish-profile obuna', String(r?.error ?? 'no_answer'));
  return r?.states ?? {};
}
async function obunaAction(me: Me, b: any) {
  const { student: s } = await accessTo(me, b?.studentId, true);
  if (b?.plan !== undefined) {
    const r = await askObuna({ legacy: [s.id], plan: String(b.plan), tg: me.id });
    if (!r?.ok) fail(r?.error ? 409 : 503, String(r?.error ?? 'obuna_unavailable'));
    return { ok: true, url: r.url, order: r.order, som: r.som, days: r.days };
  }
  return { ok: true, obuna: (await obunaOf([s.id]))[s.id] ?? null };
}
async function accessTo(me: Me, id: unknown, evenClosed = false) {
  if (typeof id !== 'string' || !UUID.test(id)) fail(400, 'bad_student');
  const { data: s } = await db.from('tez_aytish_students').select(STUDENT_COLS).eq('id', id).maybeSingle();
  if (!s || !s.active) fail(404, 'student_not_found');
  const { data: g } = await db.from('tez_aytish_groups').select(GROUP_COLS).eq('id', s.group_id).maybeSingle();
  if (!g || g.archived_at) fail(404, 'student_not_found');
  const staff = me.owner || (me.teacher && Number(g.teacher_id) === me.id);
  if (!staff) {
    const { data: f } = await db.from('tez_aytish_family_links').select('student_id').eq('student_id', s.id).eq('telegram_user_id', me.id).eq('active', true).maybeSingle();
    if (!f) fail(404, 'student_not_found');
    if (!evenClosed && (await obunaOf([s.id]))[s.id]?.open === false) fail(402, 'obuna_closed');
  }
  return { student: s as StudentRow, group: asGroup(g), staff: !!staff };
}

// ---------- actions ----------

const fullName = (s: { first_name: string; last_name: string }) => `${s.first_name}${s.last_name ? ` ${s.last_name}` : ''}`;
const look = (s: StudentRow) => ({ figure: s.figure === 'f' ? 'f' : 'm', figureSet: !!s.figure, color: COLORS.includes(s.holo_color ?? '') ? s.holo_color : COLORS[0] });
function brief(s: StudentRow, m: Mass | undefined) {
  const kg = m ? m.kg : KG.start, i = titleIndex(kg);
  return { id: s.id, kg, title: i, titleName: TITLES[i].name, dim: !!m?.dim, ...look(s) };
}

async function mine(me: Me, today: string) {
  const season = seasonOf(today);
  const base = { ok: true, role: me.owner ? 'owner' : me.teacher ? 'teacher' : 'none', via: me.via, season, today, titles: TITLES };
  const { data: links, error } = await db.from('tez_aytish_family_links').select('student_id').eq('telegram_user_id', me.id).eq('active', true);
  if (error) throw new Error('family_query_failed');
  const ids = (links ?? []).map((l) => l.student_id);
  if (!ids.length) return { ...base, kids: [] };
  const { data: rows } = await db.from('tez_aytish_students').select(STUDENT_COLS).in('id', ids);
  const live = ((rows ?? []) as (StudentRow & { active: boolean })[]).filter((s) => s.active);
  const gids = [...new Set(live.map((s) => s.group_id))];
  const { data: groups } = gids.length ? await db.from('tez_aytish_groups').select(GROUP_COLS).in('id', gids) : { data: [] };
  const open = ((groups ?? []) as any[]).filter((g) => !g.archived_at).map(asGroup);
  const kids = [];
  for (const g of open) {
    const students = await groupStudents(g.id);
    const mass = await groupSeason(g, students, season, today);
    for (const s of live.filter((x) => x.group_id === g.id)) kids.push({ ...brief(s, mass.get(s.id)), name: fullName(s), firstName: s.first_name, group: g.name });
  }
  kids.sort((a, b) => a.name.localeCompare(b.name));
  const paid = me.owner || me.teacher ? {} : await obunaOf(kids.map((k) => k.id));
  return { ...base, kids: kids.map((k) => ({ ...k, obuna: paid[k.id] ?? null })) };
}

async function profile(me: Me, b: any, today: string) {
  const { student: s, group: g, staff } = await accessTo(me, b?.studentId);
  const season = seasonOf(today);
  const students = await groupStudents(g.id);
  const [mass, seen, medals, hw] = await Promise.all([
    groupSeason(g, students, season, today),
    db.from('tez_aytish_profile_seen').select('season,kg').eq('student_id', s.id).eq('telegram_user_id', me.id).maybeSingle(),
    finishedSeasons(s, g, students, season),
    homeworkState(s, g, today),
  ]);
  const m = mass.get(s.id) ?? { kg: KG.start, stars: 0, dim: false, missed: [], lessons: [], homework: [], weeks: [], bonuses: [], extras: [] };
  // Newest first; within one day the homework comes after the lesson in time, so it is listed above it.
  const rank: Record<string, number> = { bonus: 0, homework: 1, week: 2, lesson: 3, missed: 4 };
  const history = [
    ...m.lessons.map((l) => ({ type: 'lesson', day: l.key, kg: l.kg, said: l.said, stars: l.stars })),
    ...m.homework.map((h) => ({ type: 'homework', day: h.day, kg: h.kg, said: h.said, of: h.of, stars: h.stars, whole: h.whole })),
    ...m.weeks.map((w) => ({ type: 'week', day: w.day, kg: w.kg })),
    ...m.bonuses.map((x) => ({ type: 'bonus', day: x.day, kg: x.kg, kind: x.kind, name: BONUS_NAME[x.kind] ?? x.kind, n: x.n })),
    ...m.extras.map((x) => ({ type: 'bonus', day: x.day, kg: x.kg, kind: 'extra', name: BONUS_NAME.extra, n: x.said })),
    ...m.missed.map((day) => ({ type: 'missed', day, kg: 0 })),
  ].sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : rank[x.type] - rank[y.type]));
  const lesson = typeof b?.lessonKey === 'string' && DATE.test(b.lessonKey) ? m.lessons.find((l) => l.key === b.lessonKey) ?? null : null;
  // What home gave for that lesson: its homework and, on top, its extra set.
  const homeHw = typeof b?.lessonKey === 'string' && DATE.test(b.lessonKey) ? m.homework.find((h) => h.key === b.lessonKey) ?? null : null;
  const homePlus = typeof b?.lessonKey === 'string' ? m.extras.find((x) => x.key === b.lessonKey) ?? null : null;
  const homeGain = homePlus ? { key: homePlus.key, kg: round1((homeHw?.kg ?? 0) + homePlus.kg), said: (homeHw?.said ?? 0) + homePlus.said,
    of: (homeHw?.of ?? 0) + hw.extra.length, stars: (homeHw?.stars ?? 0) + homePlus.stars, whole: !!homeHw?.whole } : homeHw;
  const open = withExtra(hw);
  const end = addDays(addMonths(season, 1), -1);
  return {
    ok: true, staff, today,
    student: { ...brief(s, m), name: fullName(s), firstName: s.first_name, group: g.name },
    season: { start: season, end, daysLeft: Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000) },
    kg: m.kg, startKg: KG.start, stars: m.stars, titles: TITLES, colors: COLORS,
    seenKg: seen.data && seen.data.season === season ? Number(seen.data.kg) : null,
    lesson: lesson ? { key: lesson.key, kg: lesson.kg, before: round1(m.kg - lesson.kg), said: lesson.said, stars: lesson.stars } : null,
    home: homeGain ? { key: homeGain.key, kg: homeGain.kg, before: round1(m.kg - homeGain.kg), said: homeGain.said, of: homeGain.of, stars: homeGain.stars, whole: homeGain.whole } : null,
    homework: { state: open.state, left: open.left, total: open.total, due: hw.due, dueLabel: hw.due ? dayLabel(hw.due) : null, missed: hw.missed },
    badges: BADGES.map((b) => {
      const got = m.bonuses.filter((x) => x.kind === b.kind);
      return { ...b, got: got.length, day: got.length ? got[got.length - 1].day : null, kg: got.reduce((a, x) => a + x.kg, 0) };
    }),
    streak: m.bonuses.filter((x) => x.kind === 'streak').reduce((a, x) => Math.max(a, x.n ?? 0), 0),
    week: weekBoard(students, mass, today),
    history, medals,
  };
}

// The group's stars this week: the top three and everybody's own number. Only names and stars are shown, never
// another child's figure or mass.
function weekBoard(students: StudentRow[], mass: Map<string, Mass>, today: string) {
  const from = weekStart(today);
  const rows = students.map((s) => {
    const m = mass.get(s.id);
    const stars = (m?.lessons ?? []).filter((l) => l.key >= from).reduce((a, l) => a + l.stars, 0)
      + (m?.homework ?? []).filter((h) => h.day >= from).reduce((a, h) => a + h.stars, 0)
      + (m?.extras ?? []).filter((x) => x.day >= from).reduce((a, x) => a + x.stars, 0);
    return { id: s.id, name: s.first_name, stars };
  }).sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
  return { from, top: rows.filter((r) => r.stars > 0).slice(0, 3), all: rows };
}

// The seasons this student has finished, newest first. The month before the running one is closed here for the whole
// group the first time it is asked for: its result is counted once and never rewritten.
async function finishedSeasons(s: StudentRow, g: GroupRow, students: StudentRow[], season: string) {
  const read = async () => {
    const { data, error } = await db.from('tez_aytish_seasons').select('season,kg,title,lessons,stars').eq('student_id', s.id).order('season', { ascending: false }).limit(12);
    if (error) throw new Error('seasons_query_failed');
    return (data ?? []) as { season: string; kg: number; title: number; lessons: number; stars: number }[];
  };
  let rows = await read();
  const prev = addMonths(season, -1);
  if (dayOf(Date.parse(s.created_at)) < season && !rows.some((r) => r.season === prev)) {
    const old = students.filter((x) => dayOf(Date.parse(x.created_at)) < season);
    const mass = await groupSeason(g, old, prev, addDays(season, -1));
    const closing = old.map((x) => {
      const m = mass.get(x.id);
      return { student_id: x.id, season: prev, kg: m ? m.kg : KG.start, title: titleIndex(m ? m.kg : KG.start), lessons: m ? m.lessons.length : 0, stars: m ? m.stars : 0 };
    });
    if (prev < seasonOf(todayKey())) {
      const { error } = await db.from('tez_aytish_seasons').upsert(closing, { onConflict: 'student_id,season', ignoreDuplicates: true });
      if (error) throw new Error('season_close_failed');
      rows = await read();
    } else {
      // a self-test that looks ahead of the calendar: the month is still running, so it is shown but not written
      const own = closing.find((x) => x.student_id === s.id);
      if (own) rows = [own, ...rows];
    }
  }
  return rows.filter((r) => r.lessons > 0).map((r) => ({ season: r.season, kg: Number(r.kg), title: r.title, titleName: TITLES[r.title]?.name ?? '', lessons: r.lessons, stars: r.stars }));
}

// ---------- homework ----------

type HwState = {
  state: 'none' | 'waiting' | 'open' | 'done'; key: string | null; due: string | null; missed: boolean;
  total: number; left: number; ids: number[]; extra: number[]; lesson: Map<number, number>; home: Map<number, HomeDone>;
};
const EMPTY_HW: HwState = { state: 'none', key: null, due: null, missed: false, total: 0, left: 0, ids: [], extra: [], lesson: new Map(), home: new Map() };

// What this student has to say at home right now: the homework of the group's current lesson, due when the next
// lesson opens. Nothing before the student's lesson is over; the whole module when the lesson was missed.
async function homeworkState(s: StudentRow, g: GroupRow, today: string): Promise<HwState> {
  const [modules, weeks, early] = await Promise.all([loadModules(), loadWeeks(g.id, addDays(weekStart(today), -14)), loadEarly(g.id, addDays(today, -14))]);
  const l = currentLesson(g, weeks, early, modules, today);
  if (!l.key || !l.plan || l.key < dayOf(Date.parse(s.created_at))) return EMPTY_HW;
  const [rows, att] = await Promise.all([
    all<Res>(() => db.from('tez_aytish_attempts').select('student_id,lesson_key,twister_id,stars,kind,created_at')
      .eq('student_id', s.id).eq('lesson_key', l.key).eq('stage', 'tez').eq('stt_status', 'Success').order('created_at').order('id')),
    db.from('tez_aytish_attendance').select('status').eq('student_id', s.id).eq('lesson_key', l.key).maybeSingle(),
  ]);
  const lesson = new Map<number, number>(), home = new Map<number, HomeDone>();
  const best = new Map<number, HomeDone>(), tries = new Map<number, number>();
  for (const r of rows) {
    const id = Number(r.twister_id);
    if (r.kind === 'home') {
      const st = Number(r.stars) || 0, was = best.get(id);
      tries.set(id, (tries.get(id) ?? 0) + 1);
      if (!was || st > was.stars) best.set(id, { stars: st, day: dayOf(Date.parse(r.created_at)) });
    }
    else if (!lesson.has(id) && lesson.size < CLASS_SIZE) lesson.set(id, Number(r.stars) || 0);
  }
  // done at home: passed, or the tries are used up (tez-aytish-api lets a tongue twister be said HOME_TRIES times)
  for (const [id, h] of best) if (h.stars > 0 || (tries.get(id) ?? 0) >= HOME_TRIES) home.set(id, h);
  const over = l.key < today || lateHour();
  const ids = homeworkSet(l.plan, lesson, over);
  const came = att.data?.status === 'keldi' || lesson.size > 0;
  const extra = over ? (await extraSet(g.id, l.key, today)).filter((id) => !l.plan!.ids.includes(id)) : [];
  const base = { key: l.key, due: l.next, missed: !came, ids, extra, lesson, home, total: ids.length };
  if (!ids.length) return { ...EMPTY_HW, ...base, state: over || lesson.size >= l.plan.classIds.length ? 'done' : 'waiting', left: 0 };
  const left = ids.filter((id) => !home.has(id)).length;
  return { ...base, state: left ? 'open' : 'done', left };
}

// The extra set open now for a lesson (empty before it opens). It is a gift on top: without it the homework still works.
async function extraSet(gid: string, lessonKey: string, today: string): Promise<number[]> {
  const { data, error } = await db.rpc('tez_aytish_extra_of', { p_group: gid, p_lesson: lessonKey, p_today: today });
  if (error) { console.error('tez-aytish-profile extra set', error.message); return []; }
  return (Array.isArray(data) ? data : []).map(Number);
}
// What the child can say at home now, for the page: the homework and then the extra set.
function withExtra(hw: HwState) {
  const plus = hw.extra.filter((id) => !hw.home.has(id)).length;
  return { state: plus && hw.state === 'done' ? 'open' as const : hw.state, left: hw.left + plus, total: hw.total + hw.extra.length };
}

async function homeworkNow(me: Me, b: any, today: string) {
  const { student: s, group: g, staff } = await accessTo(me, b?.studentId);
  const hw = await homeworkState(s, g, today);
  const open = withExtra(hw);
  return {
    ok: true, staff, today, studentId: s.id, name: fullName(s), firstName: s.first_name, group: g.name,
    state: open.state, lessonKey: hw.key, lessonLabel: hw.key ? dayLabel(hw.key) : null,
    due: hw.due, dueLabel: hw.due ? dayLabel(hw.due) : null, missed: hw.missed, total: open.total, left: open.left,
    twisters: [...hw.ids, ...hw.extra].map((id) => ({ id, extra: hw.extra.includes(id), lessonStars: hw.lesson.has(id) ? hw.lesson.get(id)! : null, stars: hw.home.get(id)?.stars ?? null, done: hw.home.has(id) })),
    kg: { said: KG.home, star: KG.homeStar, whole: KG.homeAll },
  };
}

async function markSeen(me: Me, b: any, today: string) {
  const { student: s } = await accessTo(me, b?.studentId);
  const kg = Number(b?.kg);
  if (!Number.isFinite(kg) || kg < 0 || kg >= 1000) fail(400, 'bad_kg');
  const { error } = await db.from('tez_aytish_profile_seen').upsert({ student_id: s.id, telegram_user_id: me.id, season: seasonOf(today), kg: round1(kg), seen_at: new Date().toISOString() });
  if (error) throw new Error('seen_failed');
  return { ok: true };
}

async function setLook(me: Me, b: any) {
  const { student: s } = await accessTo(me, b?.studentId);
  const patch: Record<string, unknown> = {};
  if (b?.figure !== undefined) { if (b.figure !== 'm' && b.figure !== 'f') fail(400, 'bad_figure'); patch.figure = b.figure; }
  if (b?.color !== undefined) { if (!COLORS.includes(b.color)) fail(400, 'bad_color'); patch.holo_color = b.color; }
  if (!Object.keys(patch).length) fail(400, 'nothing_to_set');
  const { error } = await db.from('tez_aytish_students').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', s.id);
  if (error) throw new Error('set_failed');
  return { ok: true, ...look({ ...s, figure: (patch.figure as string) ?? s.figure, holo_color: (patch.holo_color as string) ?? s.holo_color }) };
}

async function groupMass(me: Me, b: any, today: string) {
  if (!me.owner && !me.teacher) fail(403, 'not_a_teacher');
  if (typeof b?.groupId !== 'string' || !UUID.test(b.groupId)) fail(400, 'bad_group');
  const { data: g } = await db.from('tez_aytish_groups').select(GROUP_COLS).eq('id', b.groupId).maybeSingle();
  if (!g || g.archived_at || (!me.owner && Number(g.teacher_id) !== me.id)) fail(404, 'group_not_found');
  const group = asGroup(g);
  const students = await groupStudents(group.id);
  const season = seasonOf(today);
  const mass = await groupSeason(group, students, season, today);
  const hw = await Promise.all(students.map((s) => homeworkState(s, group, today)));
  return {
    ok: true, groupId: group.id, season, today, titles: TITLES,
    students: students.map((s, i) => ({ ...brief(s, mass.get(s.id)), homework: { state: hw[i].state, left: hw[i].left, total: hw[i].total } })),
  };
}

// ---------- the door of @SuperIntellektBot ----------

// The same linking as in @kidscast_bot: one account per row, several accounts per child, «Tushunarli» kept in ack_at.
async function liteDoor(b: any) {
  if (!await oneBot(db)) fail(409, 'off');
  const tg = Number(b?.tg);
  if (!Number.isSafeInteger(tg) || tg <= 0) fail(400, 'bad_tg');
  const byCode = b?.do === 'code';
  if (byCode ? !/^[A-Za-z0-9]{12}$/.test(String(b?.code ?? '')) : !UUID.test(String(b?.studentId ?? ''))) return { ok: false, error: 'link' };
  const { data: s, error } = await db.from('tez_aytish_students').select('id,first_name,last_name,group_id,active').eq(byCode ? 'link_code' : 'id', byCode ? b.code : b.studentId).maybeSingle();
  if (error) throw new Error('student_query_failed');
  const { data: g } = s?.active ? await db.from('tez_aytish_groups').select('name,archived_at').eq('id', s.group_id).maybeSingle() : { data: null };
  if (!s || !g || g.archived_at) return { ok: false, error: 'link' };
  const at = new Date().toISOString();
  if (b.do === 'ack') {
    const { data: rows, error: bad } = await db.from('tez_aytish_family_links').update({ ack_at: at }).eq('student_id', s.id).eq('telegram_user_id', tg).eq('active', true).select('student_id');
    if (bad) throw new Error('ack_failed');
    return { ok: !!rows?.length, studentId: s.id, name: fullName(s) };
  }
  if (!byCode && b.do !== 'child') fail(400, 'bad_do');
  const { data: old } = await db.from('tez_aytish_family_links').select('active,ack_at').eq('student_id', s.id).eq('telegram_user_id', tg).maybeSingle();
  if (!old?.active) {
    const { error: bad } = await db.from('tez_aytish_family_links').upsert({ student_id: s.id, telegram_user_id: tg, name: String(b?.name ?? '').slice(0, 80),
      username: b?.username ? String(b.username).slice(0, 64) : null, active: true, unlinked_at: null, unlinked_by: null, linked_at: at, ack_at: null });
    if (bad) throw new Error('link_failed');
  }
  return { ok: true, studentId: s.id, name: fullName(s), group: g.name, ack: !!(old?.active && old.ack_at), linked: !old?.active };
}

// ---------- the messages pg_cron asks for ----------

async function cronAllowed(req: Request) {
  const given = req.headers.get('x-cron-secret') ?? '';
  if (!given) return false;
  const { data } = await db.from('tez_aytish_settings').select('value').eq('key', 'cron_secret').maybeSingle();
  const want = String(data?.value ?? '');
  return want.length >= 16 && constantTimeEqual(given, want);
}

// job 'homework': on the eve of a lesson day, every family whose child still has homework left.
// job 'absent':   in the evening of a lesson day, every family whose child was not there.
// job 'week':     Monday morning, the week just gone.
// A message is logged per student, lesson and kind, so a second run sends nothing. The self-test only previews.
async function cron(b: any, today: string, preview: boolean) {
  if (b?.job === 'notice') return await notice(b, preview);
  const job = ['absent', 'homework', 'week'].includes(b?.job) ? String(b.job) : null;
  if (!job) fail(400, 'bad_job');
  const { data: groups, error } = await db.from('tez_aytish_groups').select(GROUP_COLS).is('archived_at', null);
  if (error) throw new Error('groups_query_failed');
  const out: { student: string; kind: string; text: string; recipients: number; sent: number }[] = [];
  for (const row of (groups ?? []) as any[]) {
    const g = asGroup(row);
    if (!g.lesson_days.length) continue;
    const [modules, weeks, early] = await Promise.all([loadModules(), loadWeeks(g.id, addDays(weekStart(today), -14)), loadEarly(g.id, addDays(today, -14))]);
    const l = currentLesson(g, weeks, early, modules, today);
    if (job === 'week') { out.push(...await weekMessages(g, today, preview)); continue; }
    if (!l.key) continue;
    if (job === 'homework' && l.next !== addDays(today, 1)) continue; // only on the eve of the next lesson
    if (job === 'absent' && l.key !== today) continue;
    const students = await groupStudents(g.id);
    const texts = await twisterTexts(l.plan ? l.plan.ids : []);
    const paid = await obunaOf(students.map((s) => s.id)); // homework at home is closed, so no reminder about it
    for (const s of students) {
      if (paid[s.id]?.open === false) continue;
      if (l.key < dayOf(Date.parse(s.created_at))) continue;
      const hw = await homeworkState(s, g, today);
      let kind = '', text = '';
      if (job === 'homework') {
        // A child who was not at the lesson is written to in the evening of that day instead, with its own text.
        if (hw.state !== 'open' || hw.missed) continue;
        const left = hw.ids.filter((id) => !hw.home.has(id));
        kind = 'homework_due';
        text = `🏠 ${fullName(s)}ning uyga vazifasi hali bajarilmagan.\nErtaga dars: ${dayLabel(l.next!)}.\n\n`
          + `Qolgan tez aytishlar (${left.length} ta):\n${left.map((id) => `• ${texts.get(id) ?? `№${id}`}`).join('\n')}\n\n`
          + 'Pastdagi tugmani bosing: bola uyda aytadi, tekshiruv shu yerda boʻladi. Har bir tez aytish uchun kurashchi massa oladi.';
      } else {
        if (!hw.missed || hw.state === 'done') continue; // came, or has already said everything at home
        kind = 'absent';
        text = `${fullName(s)} bugungi darsga kelmadi (${g.name} · ${dayLabel(l.key)}).\n\n`
          + `Darsni uyda bajarish mumkin: ${hw.total || (l.plan ? l.plan.ids.length : 0)} ta tez aytish, keyingi darsgacha (${l.next ? dayLabel(l.next) : 'keyingi dars'}) vaqt bor.\n\n`
          + 'Kurashchi uyda ham massa oladi.';
      }
      const res = await sendOnce(s.id, l.key, kind, text, s.id, preview);
      if (res) out.push({ student: s.id, kind, text, ...res });
    }
  }
  return { ok: true, job, today, preview, messages: out.length, sent: out.reduce((a, x) => a + x.sent, 0), details: out.slice(0, 20) };
}

// One message of the owner to every family linked in the bot. It goes out once per student (the log row of `day` and
// `id`), and only with send: true; otherwise the answer says who would get it and nothing is written.
async function notice(b: any, preview: boolean) {
  const id = String(b?.id ?? ''), day = String(b?.day ?? ''), text = typeof b?.text === 'string' ? b.text.trim() : '';
  if (!/^[a-z_]{2,20}$/.test(id) || ['absent', 'homework_due', 'week', 'keldi', 'lesson'].includes(id) || !DATE.test(day)) fail(400, 'bad_notice');
  if (!text || text.length > 3000) fail(400, 'bad_text');
  const send = b?.send === true && !preview;
  const { data: groups, error } = await db.from('tez_aytish_groups').select(GROUP_COLS).is('archived_at', null);
  if (error) throw new Error('groups_query_failed');
  let students = 0, recipients = 0, sent = 0;
  for (const g of (groups ?? []) as any[]) for (const s of await groupStudents(g.id)) {
    if (send) {
      const res = await sendOnce(s.id, day, id, text, s.id, false);
      if (res) { students++; recipients += res.recipients; sent += res.sent; }
      continue;
    }
    const { count } = await db.from('tez_aytish_family_links').select('student_id', { count: 'exact', head: true }).eq('student_id', s.id).eq('active', true);
    if (count) { students++; recipients += count; }
  }
  return { ok: true, job: 'notice', id, day, send, students, recipients, sent };
}

// Monday morning: what the week just gone brought, for every family of the group. The week is Monday to Sunday,
// so on a Monday it is the seven days before today.
async function weekMessages(g: GroupRow, today: string, preview: boolean) {
  const out: { student: string; kind: string; text: string; recipients: number; sent: number }[] = [];
  const from = addDays(today, -7);
  const students = await groupStudents(g.id);
  if (!students.length) return out;
  const season = seasonOf(today);
  const mass = await groupSeason(g, students, season, today);
  const board = weekBoard(students, mass, addDays(today, -1));
  const top = board.top.map((r, i) => `${i + 1}. ${r.name} — ${r.stars} ⭐`).join('\n');
  for (const s of students) {
    const m = mass.get(s.id);
    if (!m) continue;
    const lessons = m.lessons.filter((x) => x.key >= from && x.key < today);
    const homework = m.homework.filter((x) => x.day >= from && x.day < today);
    const bonuses = m.bonuses.filter((x) => x.day >= from && x.day < today);
    const weeksKg = m.weeks.filter((x) => x.day >= from && x.day <= today).reduce((a, x) => a + x.kg, 0);
    const missed = m.missed.filter((x) => x >= from && x < today);
    const extras = m.extras.filter((x) => x.day >= from && x.day < today);
    // a week with nothing in it needs no message
    if (!lessons.length && !homework.length && !missed.length && !extras.length) continue;
    const gained = round1(lessons.reduce((a, x) => a + x.kg, 0) + homework.reduce((a, x) => a + x.kg, 0)
      + bonuses.reduce((a, x) => a + x.kg, 0) + extras.reduce((a, x) => a + x.kg, 0) + weeksKg);
    const stars = lessons.reduce((a, x) => a + x.stars, 0) + homework.reduce((a, x) => a + x.stars, 0) + extras.reduce((a, x) => a + x.stars, 0);
    const place = board.all.findIndex((r) => r.id === s.id) + 1;
    const text = `📅 ${fullName(s)} · haftalik natija\n${g.name} · ${dayLabel(from)} — ${dayLabel(addDays(today, -1))}\n\n`
      + `Darslar: ${lessons.length} ta${missed.length ? `, qoldirilgan: ${missed.length} ta` : ''}\n`
      + `Yulduzlar: ${stars} ⭐\n`
      + (homework.length ? `Uyga vazifa: ${homework.map((h) => `${h.said}/${h.of}`).join(', ')}${homework.every((h) => h.whole) ? ' ✅' : ''}\n`
        : today >= HOMEWORK_FROM ? 'Uyga vazifa: bajarilmadi\n' : '')
      + (bonuses.length ? `Bonuslar: ${bonuses.map((x) => BONUS_NAME[x.kind] ?? x.kind).join(', ')}\n` : '')
      + `\n💪 Massa: ${String(m.kg).replace('.', ',')} kg · ${TITLES[titleIndex(m.kg)].name} (+${String(gained).replace('.', ',')} kg bu hafta)\n`
      + (top ? `\n🏅 Hafta yulduzlari:\n${top}\n${place ? `Sizning oʻrningiz: ${place}-oʻrin` : ''}` : '');
    const res = await sendOnce(s.id, from, 'week', text, s.id, preview);
    if (res) out.push({ student: s.id, kind: 'week', text, ...res });
  }
  return out;
}

async function twisterTexts(ids: number[]) {
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const { data } = await db.from('tez_aytish_twisters').select('id,text').in('id', ids);
  for (const t of data ?? []) out.set(Number(t.id), t.text as string);
  return out;
}
// One message per student, lesson and kind: the log row is written first, so a repeat sends nothing.
async function sendOnce(studentId: string, lessonKey: string, kind: string, text: string, forStudent: string, preview: boolean) {
  const { data: links, error } = await db.from('tez_aytish_family_links').select('telegram_user_id').eq('student_id', studentId).eq('active', true);
  if (error) throw new Error('family_query_failed');
  const family = (links ?? []).map((f) => Number(f.telegram_user_id));
  if (!family.length) return null;
  const { data: fresh, error: logError } = await db.from('tez_aytish_notifications')
    .upsert({ student_id: studentId, lesson_key: lessonKey, kind, recipients: family.length }, { onConflict: 'student_id,lesson_key,kind', ignoreDuplicates: true })
    .select('kind');
  if (logError) throw new Error('notify_log_failed');
  if (!fresh?.length) return null;
  if (preview) return { recipients: family.length, sent: 0 };
  const markup = { inline_keyboard: [[{ text: '🏠 Uyda aytish', web_app: { url: `${TRAINER_URL}?kc=1&hw=1&s=${forStudent}` } }]] };
  let sent = 0;
  const one = await oneBot(db);
  for (const chat of family) if (await sendFamily(FAMILY_BOT_TOKEN, one, chat, text, markup)) sent++;
  await db.from('tez_aytish_notifications').update({ sent }).eq('student_id', studentId).eq('lesson_key', lessonKey).eq('kind', kind);
  return { recipients: family.length, sent };
}

// Canned cases of the mass rules, to run after every deploy (self-test only).
function unitCheck() {
  const A = 'a', B = 'b';
  const rows = (sid: string, day: string, stars: number[], kind = 'lesson', at = day) =>
    stars.map((st, i) => ({ student_id: sid, lesson_key: day, twister_id: i + 1, stars: st, kind, created_at: `${at}T10:00:00Z` }));
  const kids = [{ id: A, joined: '2026-11-01' }, { id: B, joined: '2026-11-01' }];
  const days = [6, 7]; // Saturday and Sunday
  const plan: Plan = { ids: [1, 2, 3, 4, 5], classIds: [1, 2, 3, 4], rest: [5] };
  const plans = new Map<string, Plan>();
  const rs: Res[] = [];
  for (const d of ['05', '06', '12', '13', '19', '20', '26', '27'].map((x) => `2026-12-${x}`)) {
    plans.set(d, plan);
    rs.push(...rows(A, d, [3, 2, 0, 0]));
    if (d !== '2026-12-12') rs.push(...rows(B, d, [0, 0, 0, 0]));
  }
  // the part of the mass that lessons and homework give, without the badges on top
  const plain = (m: Mass) => round1(m.kg - m.bonuses.reduce((a, b) => a + b.kg, 0));
  const bare = new Map<string, Plan>(); // no module picked for those weeks: no homework is asked for
  const full = seasonMass('2026-12-01', '2026-12-31', kids, rs, [], bare, days);
  const asked = seasonMass('2026-12-01', '2026-12-31', kids, rs, [], plans, days);
  const mid = seasonMass('2026-12-01', '2026-12-12', kids, rs.filter((r) => r.lesson_key <= '2026-12-12'), [], bare, days);
  const mark = seasonMass('2026-12-01', '2026-12-05', kids, [], [{ student_id: A, lesson_key: '2026-12-05', status: 'keldi' }], bare, days);
  // the homework of 5 Dec: the module's 5th plus the two said with 0 stars; all three at home with 3 stars each
  const hw = [...rows(A, '2026-12-05', [3, 2, 0, 0]), ...rows(A, '2026-12-05', [0, 0, 3, 3, 3], 'home', '2026-12-05').filter((r) => r.twister_id >= 3)];
  const one = seasonMass('2026-12-01', '2026-12-05', [{ id: A, joined: '2026-11-01' }], hw, [], new Map([['2026-12-05', plan]]), days);
  // badges: the lesson of 5 Dec said with all 3 stars, and the module finished at home the same day
  const aces = [...rows(A, '2026-12-05', [3, 3, 3, 3]), ...rows(A, '2026-12-05', [0, 0, 0, 0, 3], 'home', '2026-12-05').filter((r) => r.twister_id === 5)];
  const badged = seasonMass('2026-12-01', '2026-12-07', [{ id: A, joined: '2026-11-01' }], aces, [], new Map([['2026-12-05', plan]]), days);
  const kinds = (x: string) => badged.get(A)!.bonuses.filter((b) => b.kind === x).length;
  const praised = seasonMass('2026-12-01', '2026-12-05', [{ id: A, joined: '2026-11-01' }], rows(A, '2026-12-05', [3, 2, 0, 0]), [], new Map(), days, false,
    [{ student_id: A, kind: 'praise', ref: '2026-12-05', kg: 1, created_at: '2026-12-05T10:00:00Z' }]);
  // the extra set of the lesson of 20 Dec: two tongue twisters of another module said on the 22nd with 3 and 0 stars
  const gift = (sets: Res[]) => seasonMass('2026-12-01', '2026-12-22', [{ id: A, joined: '2026-11-01' }], sets, [], new Map([['2026-12-20', plan]]), days).get(A)!;
  const base20 = [...rows(A, '2026-12-20', [3, 3, 3, 3]), ...rows(A, '2026-12-20', [0, 0, 0, 0, 2], 'home', '2026-12-20').filter((r) => r.twister_id === 5)];
  const more = [{ student_id: A, lesson_key: '2026-12-20', twister_id: 9, stars: 3, kind: 'home', created_at: '2026-12-22T10:00:00Z' },
    { student_id: A, lesson_key: '2026-12-20', twister_id: 10, stars: 0, kind: 'home', created_at: '2026-12-22T10:01:00Z' }];
  const g0 = gift(base20), g1 = gift([...base20, ...more]);
  const cases: [string, unknown, unknown][] = [
    ['the extra set: 2 said (1) + 3 stars (1.5)', round1(g1.kg - g0.kg), 2.5], ['the extra set leaves the homework as it was', JSON.stringify(g1.homework), JSON.stringify(g0.homework)],
    ['8 lessons with 5 stars', plain(full.get(A)!), 94], ['4 good weeks', full.get(A)!.weeks.length, 4], ['one lesson missed, no stars', plain(full.get(B)!), 67],
    ['the missed day', full.get(B)!.missed.join(), '2026-12-12'], ['dim after a missed lesson', mid.get(B)!.dim, true], ['not dim', mid.get(A)!.dim, false],
    ['a mark alone', plain(mark.get(A)!), 32], ['title of 99.5 kg', TITLES[titleIndex(99.5)].name, 'Chempion'], ['title of 100 kg', TITLES[titleIndex(100)].name, 'Afsona'],
    ['homework left undone takes the week bonuses away', plain(asked.get(A)!), 82], ['and no week is counted', asked.get(A)!.weeks.length, 0],
    ['homework: 3 said (1.5) + 9 new stars (4.5) + whole (1)', one.get(A)!.homework[0]?.kg, 7],
    ['the lesson and the homework of one day', plain(one.get(A)!), 30 + 6.5 + 7],
    ['homework of a lesson that is not over yet is not asked for', homeworkSet(plan, new Map([[1, 3]]), false).length, 0],
    ['a missed lesson leaves the whole module', homeworkSet(plan, undefined, true).join(), '1,2,3,4,5'],
    ['3 stars everywhere leaves the 5th', homeworkSet(plan, new Map([[1, 3], [2, 3], [3, 3], [4, 2]]), false).join(), '5'],
    ['the first 3 stars, a whole lesson and a whole module: 3 badges', kinds('first3') + kinds('perfect') + kinds('module'), 3],
    ['alone in the group: the week star of 7 Dec too', kinds('week_star'), 1],
    ['the badges are 2 kg each', badged.get(A)!.bonuses.reduce((a, b) => a + b.kg, 0), 8],
    ['a lesson at 12 stars, the 5th at home, a full week and 4 badges', badged.get(A)!.kg, 30 + 10 + 3 + 3 + 8],
    ['Barakalla is taken as the teacher gave it', praised.get(A)!.bonuses.filter((b) => b.kind === 'praise').map((b) => b.kg).join(), '1'],
  ];
  const results = cases.map(([name, got, want]) => ({ name, got, want, ok: got === want }));
  return { ok: results.every((r) => r.ok), total: results.length, results };
}

// ---------- helpers ----------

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
  if (!Number.isSafeInteger(id) || id <= 0) return { id: 1, name: 'Selftest', via: 'selftest' };
  return { id, name: 'Selftest', via: 'selftest' };
}
// Telegram WebApp initData, valid for 1 hour, signed with the token of the bot the page was opened from.
async function verifyInitData(raw: string): Promise<TgUser | null> {
  if (!raw || raw.length > 8192) return null;
  const params = new URLSearchParams(raw);
  const supplied = (params.get('hash') ?? '').toLowerCase();
  const authDate = Number(params.get('auth_date'));
  const userText = params.get('user');
  if (!/^[a-f0-9]{64}$/.test(supplied) || !Number.isFinite(authDate) || Date.now() / 1000 - authDate > 3600 || authDate > Date.now() / 1000 + 30 || !userText) return null;
  params.delete('hash');
  const checkString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  let via: TgUser['via'] | null = null;
  for (const [name, token] of [['kids', KIDS_BOT_TOKEN], ['family', FAMILY_BOT_TOKEN], ['lite', LITE_BOT_TOKEN]] as ['kids' | 'family' | 'lite', string][]) {
    if (!token || via) continue;
    const secret = await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc.encode(token));
    const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(checkString)));
    if (constantTimeEqual([...digest].map((x) => x.toString(16).padStart(2, '0')).join(''), supplied)) via = name;
  }
  if (!via) return null;
  try {
    const u = JSON.parse(userText);
    if (!Number.isSafeInteger(u.id) || u.id <= 0) return null;
    const name = [u.first_name, u.last_name].filter((x: unknown) => typeof x === 'string' && x.trim()).join(' ').trim().slice(0, 80);
    return { id: u.id, name, via };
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
