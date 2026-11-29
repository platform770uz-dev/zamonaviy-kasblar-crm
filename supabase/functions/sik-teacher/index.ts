// sik-teacher — the teacher's profile of Super Intellekt Kids: the Mini App «Ustoz profili» of @SuperIntellektBot
// (page yba-public-miniapp/sik-lite/ustoz/). The owner's decision of 2026-11-30: a teacher gets 20% from each of his
// students, sees his balance the way an operator does, and sees his students.
//
// The money is counted by the database, not here. The trigger sik_money_teacher_share on the families' so'm ledger
// (sik_money) remembers every started month of a child who has a teacher (sik_teacher_months) and credits the
// teacher's share for the part of the month the family has really paid (sik_teacher_commissions): a month started on
// credit waits for the parents' payment, money given back takes the share back. This function shows the numbers and
// the students, tells the teacher about new so'm, and gives the owner his tools: who teaches whom, «To‘landi», a
// correction, the share in percent.
//
// Doors: /api/<action> — the Mini App; header x-telegram-init-data signed with SIK_LITE_BOT_TOKEN; an active member of
// sik_staff (teacher or admin) or an owner (tg_chatlar). ?tick=1 — pg_cron job sik-teacher-tick, x-crm-secret =
// crm_maxfiy.tg_ichki: tells the teachers about the rows credited since the last run (8:00–21:00), sends each teacher
// the evening list of his students without homework for two days (20:00), and on the 1st of the month gives the
// owners the list of what each teacher is owed (from 10:00). The owner confirmed these rules in a survey on 2026-11-30.
// Tests: x-crm-secret + x-selftest-as: <telegram id> acts as a teacher with that id (x-selftest-role: owner | admin
// gives the other roles); x-selftest-dry: 1 changes nothing and returns what would be written or sent.
// Personal data never goes to the logs.
import { createClient } from "npm:@supabase/supabase-js@2";
import { AsyncLocalStorage } from "node:async_hooks";

const BOT_TOKEN = (Deno.env.get("SIK_LITE_BOT_TOKEN") ?? "").trim();
const SUPA_URL = Deno.env.get("SUPABASE_URL") ?? "";
const APP_URL = "https://platform770uz-dev.github.io/yba-public-miniapp/sik-lite/ustoz/";
const BOT = "SuperIntellektBot";
const ORIGINS = new Set(["https://platform770uz-dev.github.io", "http://localhost:8766", "http://127.0.0.1:8766"]);
const HOUR = 3600_000, DAY = 24 * HOUR;
const TZ_MS = 5 * HOUR; // Asia/Tashkent, UTC+5 all year
const INIT_MAX_AGE_S = 2 * 86400; // the Mini App must have been opened within two days
const NEWS_FROM = 8, NEWS_TO = 21; // new so'm is told to a teacher between these hours
const DZ_HOUR = 20; // the evening list of students without homework, after the parents' own reminder at 19:00
const LIST_DAY = 1, LIST_HOUR = 10; // the owner's list of what the teachers are owed: the 1st of each month, from 10:00
const MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"];
const LIVE = ["pending_payment", "check_sent", "paid", "attended", "no_show", "converted"]; // a booking that holds a seat (as in sik-lite)

// The first REST calls of a freshly started instance are sometimes refused with 401 (PGRST303). A refused call
// never ran, so one retry is safe for reads and writes alike.
const retry401: typeof fetch = async (input, init) => {
  const r = await fetch(input, init);
  if (r.status !== 401) return r;
  await r.body?.cancel();
  await new Promise((ok) => setTimeout(ok, 400));
  return await fetch(input, init);
};
const db = createClient(SUPA_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: retry401 },
});

type Row = Record<string, any>;
type Who = { id: number; role: "teacher" | "admin" | "owner"; name: string };
type Money = { balance: number; month: number; pending: number; paid: number };
class HttpError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}
// A test call (x-selftest-dry with the internal secret) writes nothing and sends nothing: it collects what it would do.
const dryStore = new AsyncLocalStorage<Row[] | null>();
const dryOut = (): Row[] | null => dryStore.getStore() ?? null;
const enc = new TextEncoder();

// ---------- helpers ----------
const iso = (ms: number) => new Date(ms).toISOString();
const text = (v: unknown, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const tday = (ms: number) => new Date(ms + TZ_MS).toISOString().slice(0, 10); // the Tashkent day
const monthStart = (ms: number) => { const d = new Date(ms + TZ_MS); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - TZ_MS; }; // the Tashkent month, in UTC ms
const isUuid = (v: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(v ?? ""));
const som = (n: number) => String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, " "); // 96000 → «96 000»
const signed = (n: number) => `${n < 0 ? "−" : "+"}${som(n)}`;
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const share = (amount: number, pct: number) => Math.round(amount * pct / 100);
async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
function constEq(a: string, b: string) {
  const x = enc.encode(a), y = enc.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
// PostgREST returns at most 1000 rows a call: read a list page by page.
async function pages(make: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: Row | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await make(from, from + 999);
    if (error) throw new Error(`db ${error.code}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}
// PostgREST puts an «in» list into the address of the request: a long list goes in parts.
async function byIds(table: string, columns: string, column: string, ids: (string | number)[], more?: (q: any) => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    let q = db.from(table).select(columns).in(column, ids.slice(i, i + 80));
    if (more) q = more(q);
    const { data, error } = await q.limit(1000);
    if (error) throw new Error(`${table} ${error.code}`);
    out.push(...(data ?? []));
  }
  return out;
}

// ---------- HTTP ----------
const cors = (origin: string): Record<string, string> => ORIGINS.has(origin)
  ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, x-telegram-init-data", "Access-Control-Max-Age": "86400", "Vary": "Origin" }
  : { "Vary": "Origin" };
const json = (body: Row, status = 200, origin = "") =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors(origin) } });

// The secret is cached only once read; a failed read is retried on the next call.
let internalSecret = "";
async function isInternal(req: Request) {
  const got = req.headers.get("x-crm-secret") ?? "";
  if (!got) return false;
  if (!internalSecret) {
    const { data, error } = await db.from("crm_maxfiy").select("qiymat").eq("kalit", "tg_ichki").maybeSingle();
    if (error) console.error("internal secret read failed", error.code);
    internalSecret = String(data?.qiymat ?? "");
  }
  return !!internalSecret && constEq(got, internalSecret);
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: ORIGINS.has(origin) ? 204 : 403, headers: cors(origin) });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405, origin);
  const dry = req.headers.get("x-selftest-dry") === "1" && (await isInternal(req)) ? [] : null;
  return await dryStore.run(dry, () => route(req, url, origin));
});
async function route(req: Request, url: URL, origin: string): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean);
  const apiAt = parts.indexOf("api");
  try {
    if (url.searchParams.has("tick")) {
      if (!(await isInternal(req))) throw new HttpError(403, "forbidden");
      const body = await req.json().catch(() => ({}));
      const nowMs = dryOut() && Number.isFinite(Date.parse(String(body?.now ?? ""))) ? Date.parse(String(body.now)) : Date.now();
      const result = await tick(nowMs);
      const out = dryOut();
      return json({ ...result, ...(out ? { out } : {}) });
    }
    if (apiAt >= 0) return await api(req, parts[apiAt + 1] ?? "", origin);
    throw new HttpError(404, "not_found");
  } catch (error) {
    if (error instanceof HttpError) return json({ ok: false, error: error.code }, error.status, origin);
    console.error("sik-teacher failed", String(error).slice(0, 200));
    const out = dryOut();
    return json({ ok: false, error: "server", ...(out ? { detail: String(error).slice(0, 300) } : {}) }, 500, origin);
  }
}

// ---------- Telegram (the Super Intellekt Kids bot) ----------
async function tg(method: string, body: Row): Promise<Row> {
  const out = dryOut();
  if (out) { out.push({ method, ...body }); return { ok: true, result: { message_id: out.length } }; }
  if (!BOT_TOKEN) return { ok: false, description: "no_token" };
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({ ok: false, description: `http ${r.status}` }));
    if (!j.ok) console.error("telegram", method, String(j.description ?? "").slice(0, 120));
    return j;
  } catch {
    console.error("telegram failed", method);
    return { ok: false, description: "network" };
  }
}
const profileButton = (label: string, tab = "") => ({ inline_keyboard: [[{ text: label, web_app: { url: tab ? `${APP_URL}?tab=${tab}` : APP_URL } }]] });
const say = (chatId: number, lines: string[], label: string, tab = "") =>
  tg("sendMessage", { chat_id: chatId, text: lines.filter(Boolean).join("\n"), parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: profileButton(label, tab) });

// ---------- who is asking ----------
// The Mini App data Telegram signed for the Super Intellekt Kids bot (the same check as in sik-lite).
async function verifyInit(initData: string): Promise<Row | null> {
  if (!BOT_TOKEN || !initData || initData.length > 8192) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash") ?? "";
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const pairs: [string, string][] = [];
  params.forEach((v, k) => { if (k !== "hash") pairs.push([k, v]); });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const secret = await hmac(enc.encode("WebAppData"), enc.encode(BOT_TOKEN));
  const sign = async (skip: string[]) => hex(await hmac(secret, enc.encode(pairs.filter((p) => !skip.includes(p[0])).map((p) => `${p[0]}=${p[1]}`).join("\n"))));
  if (!constEq(await sign([]), hash) && !constEq(await sign(["signature"]), hash)) return null;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || Date.now() / 1000 - authDate > INIT_MAX_AGE_S) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null");
    return user && Number.isSafeInteger(Number(user.id)) && Number(user.id) > 0 ? user : null;
  } catch {
    return null;
  }
}
// An owner (tg_chatlar) or an active member of the staff (sik_staff). Anyone else gets the status of his request.
async function whoIs(id: number): Promise<{ who: Who | null; status: string }> {
  const [{ data: boss }, { data: staff }] = await Promise.all([
    db.from("tg_chatlar").select("rol,ism,tasdiqlangan,bloklangan").eq("chat_id", id).maybeSingle(),
    db.from("sik_staff").select("role,name,username,status").eq("telegram_id", id).maybeSingle(),
  ]);
  if (boss && boss.tasdiqlangan && !boss.bloklangan && boss.rol === "owner") return { who: { id, role: "owner", name: text(boss.ism, 80) || "Rahbar" }, status: "active" };
  if (staff?.status === "active") {
    return { who: { id, role: staff.role === "admin" ? "admin" : "teacher", name: text(staff.name, 80) || (staff.username ? `@${text(staff.username, 60)}` : "Ustoz") }, status: "active" };
  }
  return { who: null, status: String(staff?.status ?? "none") };
}

// ---------- the Mini App API ----------
async function api(req: Request, action: string, origin: string): Promise<Response> {
  const internal = await isInternal(req);
  if (!internal && !ORIGINS.has(origin)) throw new HttpError(403, "origin");
  const raw = await req.text();
  if (raw.length > 20000) throw new HttpError(413, "size");
  let me: Who;
  const as = Number(req.headers.get("x-selftest-as"));
  if (internal && Number.isSafeInteger(as) && as > 0) {
    const role = req.headers.get("x-selftest-role");
    me = { id: as, role: role === "owner" ? "owner" : role === "admin" ? "admin" : "teacher", name: "Selftest" };
  } else {
    const user = await verifyInit(req.headers.get("x-telegram-init-data") ?? "");
    if (!user) throw new HttpError(401, "init_data");
    const found = await whoIs(Number(user.id));
    if (!found.who) return json({ ok: false, error: "no_access", status: found.status }, 403, origin);
    me = found.who;
  }
  let body: Row = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
  const owner = () => { if (me.role !== "owner") throw new HttpError(403, "forbidden"); };
  const ACTIONS: Record<string, () => Promise<Row>> = {
    state: () => apiState(me),
    income: () => apiIncome(me),
    student: () => apiStudent(me, body),
    // the owner: every teacher, who teaches whom, payouts, corrections, the share
    teachers: async () => { owner(); return await apiTeachers(); },
    teacher: async () => { owner(); return await apiTeacher(body); },
    assign: async () => { owner(); return await apiAssign(me, body); },
    payout: async () => { owner(); return await apiPayout(me, body); },
    manual: async () => { owner(); return await apiManual(me, body); },
    pct: async () => { owner(); return await apiPct(me, body); },
  };
  const fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) throw new HttpError(404, "action");
  const result = await fn();
  const out = dryOut();
  return json({ ok: true, ...result, ...(out ? { out } : {}) }, 200, origin);
}

// ---------- money ----------
const NO_MONEY: Money = { balance: 0, month: 0, pending: 0, paid: 0 };
// balance = credited and not yet paid out; month = credited this calendar month; pending = the share of started months
// the parents have not paid yet; paid = paid out by the owner so far.
const moneyRow = (r: Row | null | undefined): Money => ({ balance: Number(r?.balance) || 0, month: Number(r?.month) || 0, pending: Number(r?.pending) || 0, paid: Number(r?.paid) || 0 });
async function moneyOf(id: number, nowMs: number): Promise<Money> {
  const { data, error } = await db.rpc("sik_teacher_money", { p_teachers: [id], p_month_start: iso(monthStart(nowMs)) });
  if (error) throw new Error(`money ${error.code}`);
  return moneyRow((data ?? [])[0]);
}
async function pctNow(): Promise<number> {
  const { data, error } = await db.rpc("sik_teacher_pct");
  if (error) throw new Error(`pct ${error.code}`);
  return Number(data) || 20;
}
// A month of the course of one child: its price, what the family has paid of it, the teacher's so'm credited and
// still waiting.
const feeView = (m: Row) => {
  const amount = Number(m.amount) || 0, credited = Number(m.credited) || 0;
  return { amount, covered: Number(m.covered) || 0, mine: credited, wait: Math.max(0, share(amount, Number(m.pct) || 0) - credited), at: String(m.created_at) };
};
const rowView = (c: Row) => ({
  id: Number(c.id), kind: String(c.kind), child: text(c.child_name, 80), base: Number(c.base) || 0, pct: Number(c.pct) || 0, amount: Number(c.amount) || 0,
  note: text(c.note, 200), at: String(c.created_at), paid: c.payout_id !== null && c.payout_id !== undefined,
});
async function incomeOf(id: number) {
  const [{ data: rows, error: e1 }, { data: months, error: e2 }, { data: pays, error: e3 }] = await Promise.all([
    db.from("sik_teacher_commissions").select("id,kind,child_name,base,pct,amount,note,created_at,payout_id").eq("teacher_id", id).order("id", { ascending: false }).limit(300),
    db.from("sik_teacher_months").select("child_name,amount,covered,credited,pct,created_at").eq("teacher_id", id).order("created_at", { ascending: false }).limit(1000),
    db.from("sik_teacher_payouts").select("id,amount,paid_at,note").eq("teacher_id", id).order("id", { ascending: false }).limit(60),
  ]);
  const failed = e1 ?? e2 ?? e3;
  if (failed) throw new Error(`income ${failed.code}`);
  return {
    rows: (rows ?? []).map(rowView),
    pending: (months ?? []).filter((m: Row) => Number(m.covered) < Number(m.amount)).map((m: Row) => {
      const f = feeView(m);
      return { child: text(m.child_name, 80), amount: f.amount, covered: f.covered, wait: f.wait, at: f.at };
    }),
    payouts: (pays ?? []).map((p: Row) => ({ id: Number(p.id), amount: Number(p.amount) || 0, at: String(p.paid_at), note: text(p.note, 200) })),
  };
}

// ---------- students ----------
// What a teacher sees of his student: the parent's name and phone, the latest month of the course started while the
// child was his, and the homework of the last 7 days (one tongue twister a day, table sik_dz).
async function studentViews(links: Row[], nowMs: number): Promise<Row[]> {
  if (!links.length) return [];
  const ids = links.map((l) => String(l.child_id));
  const today = tday(nowMs), from = tday(nowMs - 6 * DAY);
  const [kids, months, dz] = await Promise.all([
    byIds("sik_children", "id,parent_id,name,age,status", "id", ids),
    byIds("sik_teacher_months", "id,child_id,teacher_id,amount,covered,credited,pct,created_at", "child_id", ids, (q) => q.order("created_at", { ascending: false }).order("id", { ascending: false })),
    byIds("sik_dz", "child_id,day", "child_id", ids, (q) => q.gte("day", from)),
  ]);
  const parents = await byIds("sik_parents", "telegram_id,parent_name,tg_name,phone", "telegram_id", [...new Set(kids.map((k) => Number(k.parent_id)))]);
  const kidById = new Map<string, Row>(kids.map((k) => [String(k.id), k]));
  const parentById = new Map<number, Row>(parents.map((p) => [Number(p.telegram_id), p]));
  const out: Row[] = [];
  for (const l of links) {
    const k = kidById.get(String(l.child_id));
    if (!k) continue;
    const p = parentById.get(Number(k.parent_id)) ?? {};
    // the lists come newest first, so the first match is the latest month
    const fee = months.find((m) => String(m.child_id) === String(l.child_id) && Number(m.teacher_id) === Number(l.teacher_id));
    const days = new Set(dz.filter((d) => String(d.child_id) === String(l.child_id)).map((d) => String(d.day)));
    out.push({
      id: String(k.id), name: text(k.name, 80) || "Ismsiz", age: k.age === null || k.age === undefined || !Number.isFinite(Number(k.age)) ? null : Number(k.age),
      status: text(k.status, 20) || "new", since: String(l.since), parent: text(p.parent_name || p.tg_name, 80), phone: text(p.phone, 40),
      fee: fee ? feeView(fee) : null, dz7: days.size, dz_today: days.has(today), teacher_id: Number(l.teacher_id),
    });
  }
  return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
const linksOf = async (teacher: number): Promise<Row[]> => {
  const { data, error } = await db.from("sik_teacher_students").select("child_id,teacher_id,since").eq("teacher_id", teacher).order("since").limit(1000);
  if (error) throw new Error(`students ${error.code}`);
  return data ?? [];
};
// The trial lessons this teacher is going to give, with the seats taken.
async function lessonsOf(teacher: number, nowMs: number) {
  const { data: lessons, error } = await db.from("sik_lessons").select("id,starts_at,title,seats").eq("teacher_id", teacher).eq("status", "open").gte("starts_at", iso(nowMs - 3 * HOUR)).order("starts_at").limit(12);
  if (error) throw new Error(`lessons ${error.code}`);
  if (!lessons?.length) return [];
  const bookings = await byIds("sik_bookings", "lesson_id,status,hold_until", "lesson_id", lessons.map((l: Row) => String(l.id)));
  const holds = (b: Row) => LIVE.includes(b.status) && (b.status !== "pending_payment" || (!!b.hold_until && Date.parse(b.hold_until) > nowMs));
  return lessons.map((l: Row) => ({
    id: String(l.id), starts_at: String(l.starts_at), title: text(l.title, 120), seats: Number(l.seats) || 0,
    booked: bookings.filter((b) => String(b.lesson_id) === String(l.id) && holds(b)).length,
  }));
}

async function apiState(me: Who) {
  const nowMs = Date.now();
  const mine = { id: me.id, name: me.name, role: me.role };
  if (me.role === "owner") return { me: mine, pct: await pctNow(), money: { ...NO_MONEY }, students: [], lessons: [], bot: BOT, now: iso(nowMs) };
  const [links, money, pct, lessons] = await Promise.all([linksOf(me.id), moneyOf(me.id, nowMs), pctNow(), lessonsOf(me.id, nowMs)]);
  return { me: mine, pct, money, students: await studentViews(links, nowMs), lessons, bot: BOT, now: iso(nowMs) };
}
async function apiIncome(me: Who) {
  const nowMs = Date.now();
  const [money, pct, lists] = await Promise.all([moneyOf(me.id, nowMs), pctNow(), incomeOf(me.id)]);
  return { money, pct, ...lists };
}
// One student: the months of the course and the homework of the last 14 days. A teacher opens only his own student.
async function apiStudent(me: Who, body: Row) {
  const id = String(body.id ?? "");
  if (!isUuid(id)) throw new HttpError(400, "child");
  const nowMs = Date.now();
  const { data: link, error } = await db.from("sik_teacher_students").select("child_id,teacher_id,since").eq("child_id", id).maybeSingle();
  if (error) throw new Error(`student ${error.code}`);
  if (!link || (me.role !== "owner" && Number(link.teacher_id) !== me.id)) throw new HttpError(404, "child");
  const [views, { data: months, error: e1 }, { data: dz, error: e2 }] = await Promise.all([
    studentViews([link], nowMs),
    db.from("sik_teacher_months").select("amount,covered,credited,pct,created_at").eq("child_id", id).eq("teacher_id", Number(link.teacher_id)).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(36),
    db.from("sik_dz").select("day").eq("child_id", id).gte("day", tday(nowMs - 13 * DAY)).order("day").limit(40),
  ]);
  const failed = e1 ?? e2;
  if (failed) throw new Error(`student ${failed.code}`);
  if (!views.length) throw new HttpError(404, "child");
  return { student: views[0], months: (months ?? []).map(feeView), dz: [...new Set((dz ?? []).map((d: Row) => String(d.day)))], today: tday(nowMs) };
}

// ---------- the owner ----------
const teacherView = (r: Row) => ({
  id: Number(r.teacher_id), name: text(r.name, 80) || (r.username ? `@${text(r.username, 60)}` : `Ustoz ${r.teacher_id}`), username: text(r.username, 60),
  role: r.role === "admin" ? "admin" : "teacher", active: r.active === true, students: Number(r.students) || 0, money: moneyRow(r),
});
async function teacherRows(): Promise<Row[]> {
  const { data, error } = await db.rpc("sik_teacher_list", { p_month_start: iso(monthStart(Date.now())) });
  if (error) throw new Error(`teachers ${error.code}`);
  return data ?? [];
}
const teacherId = (v: unknown) => { const id = Number(v); if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "teacher"); return id; };
// Every teacher with his numbers, and every child with the teacher it has.
async function apiTeachers() {
  const [rows, pct, kids, links, requests] = await Promise.all([
    teacherRows(), pctNow(),
    pages((from, to) => db.from("sik_children").select("id,parent_id,name,age,status").order("created_at").order("id").range(from, to)),
    pages((from, to) => db.from("sik_teacher_students").select("child_id,teacher_id").order("child_id").range(from, to)),
    db.from("sik_staff").select("telegram_id", { count: "exact", head: true }).eq("status", "pending").then((r: Row) => r.count ?? 0),
  ]);
  const parents = await byIds("sik_parents", "telegram_id,parent_name,tg_name", "telegram_id", [...new Set(kids.map((k) => Number(k.parent_id)))]);
  const parentById = new Map<number, Row>(parents.map((p) => [Number(p.telegram_id), p]));
  const teacherOf = new Map<string, number>(links.map((l) => [String(l.child_id), Number(l.teacher_id)]));
  const order: Record<string, number> = { student: 0, trial: 1, new: 2 };
  const children = kids.map((k) => {
    const p = parentById.get(Number(k.parent_id)) ?? {};
    return {
      id: String(k.id), name: text(k.name, 80) || "Ismsiz", age: k.age === null || k.age === undefined || !Number.isFinite(Number(k.age)) ? null : Number(k.age),
      status: text(k.status, 20) || "new", parent: text(p.parent_name || p.tg_name, 80), teacher_id: teacherOf.get(String(k.id)) ?? null,
    };
  }).sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.name.localeCompare(b.name));
  return { pct, teachers: rows.map(teacherView), children, requests };
}
async function teacherCard(id: number) {
  const row = (await teacherRows()).find((r) => Number(r.teacher_id) === id);
  if (!row) throw new HttpError(404, "teacher");
  const [students, lists] = await Promise.all([linksOf(id).then((links) => studentViews(links, Date.now())), incomeOf(id)]);
  return { teacher: teacherView(row), students, ...lists };
}
async function apiTeacher(body: Row) {
  return await teacherCard(teacherId(body.id));
}
// Whose student the child is. teacher: null takes the child away from its teacher. The share of the months already
// started stays with the teacher who had the child then.
async function apiAssign(me: Who, body: Row) {
  const child = String(body.child ?? "");
  if (!isUuid(child)) throw new HttpError(400, "child");
  const teacher = body.teacher === null || body.teacher === undefined || body.teacher === "" ? null : teacherId(body.teacher);
  const [{ data: kid, error }, { data: link }, { data: staff }] = await Promise.all([
    db.from("sik_children").select("id,name,age").eq("id", child).maybeSingle(),
    db.from("sik_teacher_students").select("teacher_id").eq("child_id", child).maybeSingle(),
    teacher === null ? Promise.resolve({ data: null }) : db.from("sik_staff").select("telegram_id,status").eq("telegram_id", teacher).maybeSingle(),
  ]);
  if (error) throw new Error(`assign ${error.code}`);
  if (!kid) throw new HttpError(404, "child");
  if (teacher !== null && staff?.status !== "active") throw new HttpError(404, "teacher");
  const before = link ? Number(link.teacher_id) : null;
  if (before === teacher) return { child, teacher_id: teacher };
  const out = dryOut();
  if (out) out.push({ method: "assign", child, teacher, before });
  else if (teacher === null) {
    const { error: failed } = await db.from("sik_teacher_students").delete().eq("child_id", child);
    if (failed) throw new Error(`assign ${failed.code}`);
  } else {
    const { error: failed } = await db.from("sik_teacher_students").upsert({ child_id: child, teacher_id: teacher, since: iso(Date.now()), set_by: me.id }, { onConflict: "child_id" });
    if (failed) throw new Error(`assign ${failed.code}`);
  }
  if (teacher !== null) {
    const age = Number(kid.age);
    await say(teacher, [
      `🎒 <b>Yangi o‘quvchi: ${esc(text(kid.name, 80))}</b>${Number.isFinite(age) && age > 0 ? `, ${age} yosh` : ""}`,
      `Rahbar uni sizga biriktirdi. O‘qish oyi boshlanganda uning to‘lovidan ${await pctNow()}% sizga yoziladi.`,
    ], "👤 O‘quvchilarim", "students");
  }
  return { child, teacher_id: teacher };
}
// «To‘landi»: the owner paid the teacher everything on his balance.
async function apiPayout(me: Who, body: Row) {
  const id = teacherId(body.teacher);
  const note = text(body.note, 200);
  // the sum the owner saw on the screen: a balance that changed meanwhile is not paid out
  const expect = body.expect === undefined || body.expect === null || body.expect === "" ? null : Math.round(Number(body.expect));
  if (expect !== null && !Number.isSafeInteger(expect)) throw new HttpError(400, "amount");
  const out = dryOut();
  if (out) { out.push({ method: "sik_teacher_pay_out", teacher: id, note, expect }); return { amount: 0, rows: 0 }; }
  const { data, error } = await db.rpc("sik_teacher_pay_out", { p_teacher: id, p_by: me.id, p_note: note || null, p_expect: expect });
  if (error) throw new Error(`payout ${error.code}`);
  if (!data?.ok) throw new HttpError(409, data?.error === "balance_changed" ? "balance_changed" : "nothing");
  await say(id, [`💸 <b>${som(Number(data.amount))} so‘m to‘landi</b>`, "Rahbar balansingizdagi pulni to‘langan deb belgiladi.", note ? `Izoh: ${esc(note)}` : ""], "👤 Profilni ochish", "income");
  return { amount: Number(data.amount) || 0, rows: Number(data.rows) || 0 };
}
// A correction of a teacher's balance by the owner: so'm of either sign, with the reason.
async function apiManual(me: Who, body: Row) {
  const id = teacherId(body.teacher);
  const amount = Math.round(Number(body.amount));
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 1_000_000_000) throw new HttpError(400, "amount");
  const note = text(body.note, 200);
  if (note.length < 2) throw new HttpError(400, "note");
  const { data: staff, error } = await db.from("sik_staff").select("telegram_id").eq("telegram_id", id).maybeSingle();
  if (error) throw new Error(`manual ${error.code}`);
  if (!staff) throw new HttpError(404, "teacher");
  const out = dryOut();
  if (out) { out.push({ method: "manual", teacher: id, amount, note }); return { money: await moneyOf(id, Date.now()) }; }
  const { error: failed } = await db.from("sik_teacher_commissions").insert({ teacher_id: id, kind: "manual", base: amount, pct: 100, amount, note, created_by: me.id, notified_at: iso(Date.now()) });
  if (failed) throw new Error(`manual ${failed.code}`);
  await say(id, [`${amount > 0 ? "➕" : "➖"} <b>${signed(amount)} so‘m</b> — rahbar tuzatishi`, esc(note)], "👤 Profilni ochish", "income");
  return { money: await moneyOf(id, Date.now()) };
}
// The teachers' share in percent. It works for the months started after the change.
async function apiPct(me: Who, body: Row) {
  const pct = Number(body.pct);
  if (!Number.isInteger(pct) || pct < 1 || pct > 90) throw new HttpError(400, "pct");
  const out = dryOut();
  if (out) { out.push({ method: "pct", pct }); return { pct }; }
  const { error } = await db.from("sik_settings").upsert({ key: "teacher", value: { pct }, updated_at: iso(Date.now()), updated_by: me.id }, { onConflict: "key" });
  if (error) throw new Error(`pct ${error.code}`);
  return { pct };
}

// ---------- tick (pg_cron, every 10 minutes while something waits) ----------
// New so'm: each teacher gets one message about the rows credited to him since the last run — a started month, a
// payment of the parents, money that went back. A correction by the owner was told at once. The rows are marked
// first, so a second run never tells the same row twice.
const KIND_TEXT: Record<string, string> = { month: "o‘qish oyi", paid: "ota-onasi to‘ladi", reversal: "pul qaytarildi", manual: "tuzatish" };
async function tick(nowMs: number) {
  const result: Record<string, number> = { rows: 0, teachers: 0, homework: 0, list: 0 };
  const local = new Date(nowMs + TZ_MS), hour = local.getUTCHours();
  if (hour >= NEWS_FROM && hour < NEWS_TO) await tellNewMoney(nowMs, result);
  if (hour === DZ_HOUR) await tellHomework(nowMs, result);
  if (local.getUTCDate() === LIST_DAY && hour >= LIST_HOUR && hour < NEWS_TO) await tellOwnersList(nowMs, result);
  return { ok: true, ...result };
}
async function tellNewMoney(nowMs: number, result: Record<string, number>) {
  const { data: fresh, error } = await db.from("sik_teacher_commissions").select("id,teacher_id,kind,child_name,amount").is("notified_at", null).order("id").limit(300);
  if (error) throw new Error(`tick ${error.code}`);
  const byTeacher = new Map<number, Row[]>();
  for (const c of fresh ?? []) {
    const id = Number(c.teacher_id);
    if (!byTeacher.has(id)) byTeacher.set(id, []);
    byTeacher.get(id)!.push(c);
  }
  for (const [teacher, list] of byTeacher) {
    let rows = list;
    if (!dryOut()) {
      const { data: mine } = await db.from("sik_teacher_commissions").update({ notified_at: iso(nowMs) }).in("id", list.map((c) => Number(c.id))).is("notified_at", null).select("id");
      const got = new Set((mine ?? []).map((m: Row) => Number(m.id)));
      rows = list.filter((c) => got.has(Number(c.id)));
    }
    rows = rows.filter((c) => Number(c.amount) !== 0);
    if (!rows.length) continue;
    const total = rows.reduce((s, c) => s + Number(c.amount), 0);
    const lines = rows.slice(0, 12).map((c) => `• ${esc(text(c.child_name, 60) || "—")} — ${KIND_TEXT[String(c.kind)] ?? ""}: ${signed(Number(c.amount))}`);
    if (rows.length > 12) lines.push(`… va yana ${rows.length - 12} ta`);
    await say(teacher, [total >= 0 ? `💰 <b>Balansingizga ${signed(total)} so‘m</b>` : `↩️ <b>Balansingizdan ${signed(total)} so‘m</b>`, ...lines], "👤 Daromadim", "income");
    result.rows += rows.length;
    result.teachers++;
  }
}

// A message that goes once a day or once a month: the mark is written first, so another run of the tick in the same
// hour does not send it again. A dry run reads the mark but does not write it.
async function onceFor(key: string, at: string): Promise<boolean> {
  const { data, error } = await db.from("sik_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`mark ${error.code}`);
  if (data?.value?.at === at) return false;
  if (!dryOut()) {
    const { error: failed } = await db.from("sik_settings").upsert({ key, value: { at }, updated_at: iso(Date.now()) }, { onConflict: "key" });
    if (failed) throw new Error(`mark ${failed.code}`);
  }
  return true;
}

// The evening list for each teacher (owner, 2026-11-30): his students who have not done the homework — one tongue
// twister a day — today and yesterday. It comes after the parents' own reminder at 19:00, so the teacher can call them.
// Homework is open to a student, and to a trial child while his Super Ayiq is open.
async function tellHomework(nowMs: number, result: Record<string, number>) {
  const today = tday(nowMs), todayMs = Date.parse(`${today}T00:00:00Z`);
  const links = await pages((from, to) => db.from("sik_teacher_students").select("child_id,teacher_id,since").order("child_id").range(from, to));
  if (!links.length || !(await onceFor("teacher_dz", today))) return;
  const staff = await byIds("sik_staff", "telegram_id,status", "telegram_id", [...new Set(links.map((l) => Number(l.teacher_id)))]);
  const active = new Set<number>(staff.filter((s) => s.status === "active").map((s) => Number(s.telegram_id)));
  const mine = links.filter((l) => active.has(Number(l.teacher_id)));
  if (!mine.length) return;
  const ids = mine.map((l) => String(l.child_id));
  const [kids, dz] = await Promise.all([
    byIds("sik_children", "id,name,status,access_until", "id", ids),
    byIds("sik_dz", "child_id,day", "child_id", ids, (q) => q.gte("day", tday(nowMs - 60 * DAY))),
  ]);
  const lastDay = new Map<string, string>();
  for (const d of dz) {
    const k = String(d.child_id), day = String(d.day);
    if (!lastDay.has(k) || day > lastDay.get(k)!) lastDay.set(k, day);
  }
  const kidById = new Map<string, Row>(kids.map((k) => [String(k.id), k]));
  const byTeacher = new Map<number, string[]>();
  for (const l of mine) {
    const k = kidById.get(String(l.child_id));
    if (!k) continue;
    const open = k.status === "student" || (k.status === "trial" && !!k.access_until && Date.parse(k.access_until) > nowMs);
    if (!open) continue;
    const last = lastDay.get(String(k.id));
    let line = "";
    if (last) {
      const days = Math.round((todayMs - Date.parse(`${last}T00:00:00Z`)) / DAY); // days since the last homework, today counted
      if (days >= 2) line = `• ${esc(text(k.name, 60))} — ${days} kun`;
    } else {
      const sinceMs = Date.parse(`${tday(Date.parse(String(l.since)) || nowMs)}T00:00:00Z`);
      if (Math.round((todayMs - sinceMs) / DAY) >= 2) line = `• ${esc(text(k.name, 60))} — hali qilmagan`;
    }
    if (!line) continue;
    const teacher = Number(l.teacher_id);
    if (!byTeacher.has(teacher)) byTeacher.set(teacher, []);
    byTeacher.get(teacher)!.push(line);
  }
  for (const [teacher, lines] of byTeacher) {
    const shown = lines.slice(0, 25);
    if (lines.length > shown.length) shown.push(`… va yana ${lines.length - shown.length} ta`);
    await say(teacher, ["📚 <b>Uy vazifasi</b>: 2 kundan beri qilinmagan", ...shown, "", "Ota-onasiga eslatib qo‘ying 🙏"], "👤 O‘quvchilarim", "students");
    result.homework++;
  }
}

// The 1st of the month (owner, 2026-11-30: payouts once a month, a list on the 1st): the owners hear what each teacher
// is owed, pay him and press «To‘landi» in the profile. Nobody is owed anything — no message.
async function tellOwnersList(nowMs: number, result: Record<string, number>) {
  const local = new Date(nowMs + TZ_MS);
  const month = `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, "0")}`;
  const owed = (await teacherRows()).map(teacherView).filter((t) => t.money.balance > 0);
  if (!owed.length || !(await onceFor("teacher_list", month))) return;
  const total = owed.reduce((s, t) => s + t.money.balance, 0);
  const lines = [
    `📋 <b>Ustozlarga to‘lov</b> — ${MONTHS[(local.getUTCMonth() + 11) % 12]} uchun`,
    ...owed.slice(0, 30).map((t) => `• ${esc(t.name)} — ${som(t.money.balance)} so‘m`),
    `Jami: <b>${som(total)} so‘m</b>`,
    "",
    "To‘lagach, «Ustozlar»da ustozni ochib «To‘landi»ni bosing.",
  ];
  const { data: owners, error } = await db.from("tg_chatlar").select("chat_id").eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false);
  if (error) throw new Error(`owners ${error.code}`);
  for (const o of owners ?? []) {
    const id = Number(o.chat_id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    await say(id, lines, "👩‍🏫 Ustozlar");
    result.list++;
  }
}
