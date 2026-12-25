// sik-teacher — the teachers of Super Intellekt Kids: their own Telegram bot and its Mini App «Ustoz profili» (page
// yba-public-miniapp/sik-lite/ustoz/). The owner's decisions of 2026-11-30: a teacher gets 20% from each of his
// students, sees his balance the way an operator does, and sees his students; then — a bot of their own for the
// teachers, with the profile, the lessons and «Keldi»; a teacher presses Start and sends his phone, the owner accepts
// him with a button in the same bot; the owner manages the teachers there too.
//
// The teachers' bot (secret SIK_TEACHER_BOT_TOKEN; webhook = this function, ?setup=1 sets it up): /start, the phone,
// the request to the owners with «Tasdiqlash / Rad etish», the profile button. The page also opens from «Boshqaruv» of
// @SuperIntellektBot (SIK_LITE_BOT_TOKEN), so the Mini App data of both bots is accepted. Until the teachers' bot has
// a token, the messages go through @SuperIntellektBot as before. The lessons, «Keldi» and the teacher's report stay in
// sik-lite (they award points, write the CRM and message the parent): the page asks them through here, and this
// function calls sik-lite as that teacher by its internal door (x-crm-secret + x-selftest-as).
//
// The money is counted by the database, not here. The trigger sik_money_teacher_share on the families' so'm ledger
// (sik_money) remembers every started month of a child who has a teacher (sik_teacher_months) and credits the
// teacher's share for the part of the month the family has really paid (sik_teacher_commissions): a month started on
// credit waits for the parents' payment, money given back takes the share back. This function shows the numbers and
// the students, tells the teacher about new so'm, and gives the owner his tools: who teaches whom, «To‘landi», a
// correction, the share in percent.
//
// Doors: /api/<action> — the Mini App; header x-telegram-init-data signed by either bot; an active member of
// sik_staff (teacher or admin) or an owner (tg_chatlar). A POST without ?tick, ?setup or /api/ is the bot's webhook
// (header x-telegram-bot-api-secret-token). ?setup=1|0 — set up the bot (0 only reports). ?tick=1 — pg_cron job sik-teacher-tick, x-crm-secret =
// crm_maxfiy.tg_ichki: tells the teachers about the rows credited since the last run (8:00–21:00), sends each teacher
// the evening list of his students without homework for two days (20:00), and on the 1st of the month gives the
// owners the list of what each teacher is owed (from 10:00). The owner confirmed these rules in a survey on 2026-11-30.
// A teacher adds students himself (owner, 2026-11-30): «+ O‘quvchi» takes a child of @SuperIntellektBot that has no
// teacher yet, or makes an invitation link for a family that is not in the bot (sik_invites.teacher_id; sik-lite makes
// the child his student when the parent comes). The owners get a message; only the owner takes a student away.
// The Tez aytish students (the old project trxnsqpdekokqvtefxlt) move here with their results: ?legacy=1 (pg_cron job
// sik-legacy-sync, every hour while the old bots keep working, x-crm-secret) reads tez-legacy-export there (header
// x-sik-legacy = sha256('sik-legacy:' + SIK_LITE_BOT_TOKEN)) and hands it to sik_legacy_import, which attaches the
// students whose parent is known and turns the history into points. The teacher sees the students still waiting for
// their parents and invites them with a link; the tick tells him and the owners about every new student.
// Tests: x-crm-secret + x-selftest-as: <telegram id> acts as a teacher with that id (x-selftest-role: owner | admin
// gives the other roles); x-selftest-dry: 1 changes nothing and returns what would be written or sent (?legacy=1 dry
// only reads the old project and counts).
// Personal data never goes to the logs.
import { createClient } from "npm:@supabase/supabase-js@2";
import { AsyncLocalStorage } from "node:async_hooks";

const SIK_TOKEN = (Deno.env.get("SIK_LITE_BOT_TOKEN") ?? "").trim(); // @SuperIntellektBot: its «Boshqaruv» opens the same page
const TEACHER_TOKEN = (Deno.env.get("SIK_TEACHER_BOT_TOKEN") ?? "").trim(); // the teachers' own bot
// Messages go through the teachers' bot once its token is set; until then through @SuperIntellektBot, as before.
const BOT_TOKEN = TEACHER_TOKEN || SIK_TOKEN;
const SUPA_URL = Deno.env.get("SUPABASE_URL") ?? "";
const FN_URL = `${SUPA_URL}/functions/v1/sik-teacher`;
const SIK_API = `${SUPA_URL}/functions/v1/sik-lite/api/`;
const APP_URL = "https://platform770uz-dev.github.io/yba-public-miniapp/sik-lite/ustoz/";
const BOT = "SuperIntellektBot"; // the parents' bot
const ORIGINS = new Set(["https://platform770uz-dev.github.io", "http://localhost:8766", "http://127.0.0.1:8766"]);
const HOUR = 3600_000, DAY = 24 * HOUR;
const TZ_MS = 5 * HOUR; // Asia/Tashkent, UTC+5 all year
const INIT_MAX_AGE_S = 2 * 86400; // the Mini App must have been opened within two days
const NEWS_FROM = 8, NEWS_TO = 21; // new so'm is told to a teacher between these hours
const DZ_HOUR = 20; // the evening list of students without homework, after the parents' own reminder at 19:00
const LIST_DAY = 1, LIST_HOUR = 10; // the owner's list of what the teachers are owed: the 1st of each month, from 10:00
const MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"];
const LIVE = ["pending_payment", "check_sent", "paid", "attended", "no_show", "converted"]; // a booking that holds a seat (as in sik-lite)
const LEGACY_URL = "https://trxnsqpdekokqvtefxlt.supabase.co/functions/v1/tez-legacy-export"; // the old Tez aytish project, read only
const INVITE_DAYS = 14; // an invitation works 14 days (as in sik-lite)
const OPEN_INVITES_MAX = 30; // a teacher's invitations nobody has taken yet, at most
const NAME_RE = /^[\p{L}][\p{L}\p{M} '‘’ʻʼ`.-]{1,39}$/u; // a child's name as sik-lite takes it from an invitation
const STATUS_TEXT: Record<string, string> = { student: "o‘quvchi", trial: "sinov", new: "yangi", left: "ketgan" };
const HOW_TEXT: Record<string, string> = { invite: "taklif bilan keldi", legacy: "Tez aytishdan ko‘chirildi", teacher: "ustoz o‘zi qo‘shdi", owner: "rahbar biriktirdi" };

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
    if (url.searchParams.has("setup")) {
      if (!(await isInternal(req))) throw new HttpError(403, "forbidden");
      const result = await setup(url.searchParams.get("setup") === "1");
      const out = dryOut();
      return json({ ...result, ...(out ? { out } : {}) });
    }
    if (url.searchParams.has("legacy")) {
      if (!(await isInternal(req))) throw new HttpError(403, "forbidden");
      return json(await legacySync());
    }
    if (apiAt >= 0) return await api(req, parts[apiAt + 1] ?? "", origin);
    return await webhook(req);
  } catch (error) {
    if (error instanceof HttpError) return json({ ok: false, error: error.code }, error.status, origin);
    console.error("sik-teacher failed", String(error).slice(0, 200));
    const out = dryOut();
    return json({ ok: false, error: "server", ...(out ? { detail: String(error).slice(0, 300) } : {}) }, 500, origin);
  }
}

// ---------- Telegram ----------
// tg() speaks as the teachers' bot (as @SuperIntellektBot until that bot has a token); tgWith() picks the bot.
const tg = (method: string, body: Row) => tgWith(BOT_TOKEN, method, body);
async function tgWith(token: string, method: string, body: Row): Promise<Row> {
  const out = dryOut();
  if (out) { out.push({ method, ...(token !== BOT_TOKEN ? { via: "sik" } : {}), ...body }); return { ok: true, result: { message_id: out.length } }; }
  if (!token) return { ok: false, description: "no_token" };
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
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
const sayRaw = (token: string, chatId: number, lines: string[], label: string, tab = "") =>
  tgWith(token, "sendMessage", { chat_id: chatId, text: lines.filter(Boolean).join("\n"), parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: profileButton(label, tab) });
const say = (chatId: number, lines: string[], label: string, tab = "") => sayRaw(BOT_TOKEN, chatId, lines, label, tab);
// An owner hears it in the teachers' bot; one who has not pressed Start there yet, in @SuperIntellektBot (the same
// page opens from both).
async function sayOwner(chatId: number, lines: string[], label: string, tab = ""): Promise<boolean> {
  const r = await say(chatId, lines, label, tab);
  if (r.ok || !TEACHER_TOKEN || !SIK_TOKEN) return !!r.ok;
  const t = await teacherBot();
  const hint = t ? `\n\n<i>Bu xabarlar endi @${esc(t)} botida — u yerda bir marta Start bosing.</i>` : "";
  return !!(await sayRaw(SIK_TOKEN, chatId, [...lines, hint], label, tab)).ok;
}
// The teachers' bot's username, written by ?setup (null until the bot is set up).
let botMemo: { at: number; name: string | null } | null = null;
async function teacherBot(): Promise<string | null> {
  if (botMemo && Date.now() - botMemo.at < 60000) return botMemo.name;
  const { data } = await db.from("sik_settings").select("value").eq("key", "teacher_bot").maybeSingle();
  botMemo = { at: Date.now(), name: TEACHER_TOKEN && data?.value?.username ? String(data.value.username) : null };
  return botMemo.name;
}

// ---------- who is asking ----------
// The Mini App data Telegram signed for one of the two bots (the same check as in sik-lite): the user and the bot.
async function verifyInit(initData: string): Promise<{ user: Row; from: "teacher_bot" | "sik" } | null> {
  if (TEACHER_TOKEN) { const user = await verifyWith(TEACHER_TOKEN, initData); if (user) return { user, from: "teacher_bot" }; }
  if (SIK_TOKEN) { const user = await verifyWith(SIK_TOKEN, initData); if (user) return { user, from: "sik" }; }
  return null;
}
async function verifyWith(token: string, initData: string): Promise<Row | null> {
  if (!token || !initData || initData.length > 8192) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash") ?? "";
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const pairs: [string, string][] = [];
  params.forEach((v, k) => { if (k !== "hash") pairs.push([k, v]); });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const secret = await hmac(enc.encode("WebAppData"), enc.encode(token));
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
  // a child's phone in class: the key of the QR code instead of Telegram (level_open, level_put); nothing else opens by it
  if (action === "level_open" || action === "level_put") {
    let b: Row = {};
    try { b = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json"); }
    return json({ ok: true, ...(await levelByKey(action, b && typeof b === "object" ? b : {})) }, 200, origin);
  }
  let me: Who;
  let from: "teacher_bot" | "sik" = TEACHER_TOKEN ? "teacher_bot" : "sik"; // which bot opened the page
  const as = Number(req.headers.get("x-selftest-as"));
  if (internal && Number.isSafeInteger(as) && as > 0) {
    const role = req.headers.get("x-selftest-role");
    me = { id: as, role: role === "owner" ? "owner" : role === "admin" ? "admin" : "teacher", name: "Selftest" };
    if (req.headers.get("x-selftest-from") === "sik") from = "sik";
  } else {
    const signed = await verifyInit(req.headers.get("x-telegram-init-data") ?? "");
    if (!signed) throw new HttpError(401, "init_data");
    from = signed.from;
    const found = await whoIs(Number(signed.user.id));
    if (!found.who) return json({ ok: false, error: "no_access", status: found.status, bot: await teacherBot() }, 403, origin);
    me = found.who;
  }
  let body: Row = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
  const owner = () => { if (me.role !== "owner") throw new HttpError(403, "forbidden"); };
  const teacher = () => { if (me.role === "owner") throw new HttpError(403, "owner"); }; // the owner assigns in «Biriktirish»
  const ACTIONS: Record<string, () => Promise<Row>> = {
    state: () => apiState(me, from),
    income: () => apiIncome(me),
    student: () => apiStudent(me, body),
    // a teacher adds students himself: a child of the bot without a teacher, or an invitation for a family
    free_kids: async () => { teacher(); return await apiFreeKids(body); },
    take_kid: async () => { teacher(); return await apiTakeKid(me, body); },
    // the owner may invite a waiting Tez aytish student too (for the student's teacher); new families are the teachers'
    invite_kid: async () => { if (me.role === "owner" && !text(body.legacy, 40)) teacher(); return await apiInviteKid(me, body); },
    // «Daraja testi»: blogging, math and IQ of every student
    levels: async () => ({ kids: await levelKids(me) }),
    level_save: () => apiLevelSave(me, body),
    level_link: () => apiLevelLink(me),
    // the lessons, «Keldi» and the report after a trial lesson: sik-lite does them, asked as this teacher
    lessons: () => sikProxy(me, "lessons", {}),
    lesson: () => sikProxy(me, "lesson", { id: String(body.id ?? "") }),
    attend: () => sikProxy(me, "attend", { code: String(body.code ?? ""), present: body.present === true }),
    report: () => sikProxy(me, "report", { code: String(body.code ?? ""), ratings: body.ratings, comment: String(body.comment ?? "").slice(0, 600) }),
    // the owner: every teacher, who teaches whom, payouts, corrections, the share, the requests
    teachers: async () => { owner(); return await apiTeachers(); },
    staff_decide: async () => { owner(); return await apiStaffDecide(me, body); },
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

// from = the bot that opened the page; bot = where a new teacher presses Start (the teachers' bot once it is set up).
async function apiState(me: Who, from: string) {
  const nowMs = Date.now();
  const mine = { id: me.id, name: me.name, role: me.role };
  const bots = { from, bot: (await teacherBot()) ?? BOT, teacher_bot: await teacherBot(), parents_bot: BOT };
  const levels = await levelsOn();
  if (me.role === "owner") return { levels, me: mine, pct: await pctNow(), money: { ...NO_MONEY }, students: [], lessons: [], waiting: [], invites: [], ...bots, now: iso(nowMs) };
  const [links, money, pct, lessons, waiting, invites] = await Promise.all([linksOf(me.id), moneyOf(me.id, nowMs), pctNow(), lessonsOf(me.id, nowMs), legacyWaiting(me.id), invitesOf(me.id, nowMs)]);
  return {
    levels, me: mine, pct, money, students: await studentViews(links, nowMs), lessons,
    waiting: await withInvites(waiting, nowMs), invites, ...bots, now: iso(nowMs),
  };
}
// The Tez aytish students whose parents are not in @SuperIntellektBot yet, with what they bring (sik_legacy_summary:
// lessons, class stars, homework days, «Barakalla» and the points they get when attached). A teacher sees the active
// ones of his group and invites them; the owner (teacher = null) sees all of them, those who left the group too.
async function legacyWaiting(teacher: number | null): Promise<Row[]> {
  let q = db.from("sik_legacy_students").select("legacy_id,name,age,phone,group_name,teacher_id,active").is("child_id", null).order("name").limit(300);
  if (teacher !== null) q = q.eq("teacher_id", teacher).eq("active", true);
  const [{ data, error }, sums] = await Promise.all([q, legacySums()]);
  if (error) throw new Error(`legacy ${error.code}`);
  return (data ?? []).map((l: Row) => {
    const s = sums.get(String(l.legacy_id)) ?? {};
    return {
      id: String(l.legacy_id), name: text(l.name, 80) || "Ismsiz", age: Number.isFinite(Number(l.age)) && l.age !== null ? Number(l.age) : null,
      phone: text(l.phone, 40), group: text(l.group_name, 80), teacher_id: l.teacher_id === null || l.teacher_id === undefined ? null : Number(l.teacher_id),
      active: l.active !== false, lessons: Number(s.lessons) || 0, stars: Number(s.stars) || 0, home: Number(s.home) || 0,
      praise: Number(s.praise) || 0, points: Number(s.points) || 0,
    };
  });
}
async function legacySums(): Promise<Map<string, Row>> {
  const { data, error } = await db.rpc("sik_legacy_summary");
  if (error) throw new Error(`legacy summary ${error.code}`);
  return new Map((data ?? []).map((r: Row) => [String(r.legacy_id), r]));
}
// The open invitation of each waiting student, whoever made it (the teacher or the owner).
async function withInvites(list: Row[], nowMs: number): Promise<Row[]> {
  if (!list.length) return list;
  const { data, error } = await db.from("sik_invites").select("code,legacy_id,created_at").in("legacy_id", list.map((w) => String(w.id))).is("used_by", null)
    .gte("created_at", iso(nowMs - INVITE_DAYS * DAY)).order("created_at", { ascending: false }).limit(1000);
  if (error) throw new Error(`invites ${error.code}`);
  const by = new Map<string, Row>();
  for (const i of data ?? []) {
    if (!by.has(String(i.legacy_id))) by.set(String(i.legacy_id), { code: String(i.code), link: inviteLink(String(i.code)), until: iso(Date.parse(String(i.created_at)) + INVITE_DAYS * DAY) });
  }
  return list.map((w) => ({ ...w, invite: by.get(String(w.id)) ?? null }));
}
// This teacher's invitations of the last 14 days, taken or not.
async function invitesOf(teacher: number, nowMs: number): Promise<Row[]> {
  const { data, error } = await db.from("sik_invites").select("code,children,legacy_id,created_at,used_at").eq("teacher_id", teacher).gte("created_at", iso(nowMs - INVITE_DAYS * DAY)).order("created_at", { ascending: false }).limit(60);
  if (error) throw new Error(`invites ${error.code}`);
  return (data ?? []).map((i: Row) => ({
    code: String(i.code), link: inviteLink(String(i.code)), legacy: i.legacy_id ? String(i.legacy_id) : null,
    names: (Array.isArray(i.children) ? i.children : []).map((c: Row) => text(c?.name, 60)).filter(Boolean).join(", "),
    at: String(i.created_at), until: iso(Date.parse(String(i.created_at)) + INVITE_DAYS * DAY), used: !!i.used_at, used_at: i.used_at ? String(i.used_at) : null,
  }));
}
const inviteLink = (code: string) => `https://t.me/${BOT}?start=f_${code}`;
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
  const { data: link, error } = await db.from("sik_teacher_students").select("child_id,teacher_id,since,how").eq("child_id", id).maybeSingle();
  if (error) throw new Error(`student ${error.code}`);
  if (!link || (me.role !== "owner" && Number(link.teacher_id) !== me.id)) throw new HttpError(404, "child");
  const [views, { data: months, error: e1 }, { data: dz, error: e2 }, legacy, points] = await Promise.all([
    studentViews([link], nowMs),
    db.from("sik_teacher_months").select("amount,covered,credited,pct,created_at").eq("child_id", id).eq("teacher_id", Number(link.teacher_id)).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(36),
    db.from("sik_dz").select("day").eq("child_id", id).gte("day", tday(nowMs - 13 * DAY)).order("day").limit(40),
    legacyOf(id),
    pointsOf([id]),
  ]);
  const failed = e1 ?? e2;
  if (failed) throw new Error(`student ${failed.code}`);
  if (!views.length) throw new HttpError(404, "child");
  return {
    student: { ...views[0], points: points.get(id) ?? 0, how: text(link.how, 20) || null }, months: (months ?? []).map(feeView),
    dz: [...new Set((dz ?? []).map((d: Row) => String(d.day)))], today: tday(nowMs), legacy,
  };
}
// What a child moved from Tez aytish brought with him: lessons with «Keldi», the stars of the class tongue twisters
// (the best of each twister of a lesson), the days of homework and the «Barakalla».
async function legacyOf(childId: string): Promise<Row | null> {
  const { data: l, error } = await db.from("sik_legacy_students").select("legacy_id,group_name,attached_at,attached_by,age_guessed").eq("child_id", childId).maybeSingle();
  if (error) throw new Error(`legacy ${error.code}`);
  if (!l) return null;
  const events = await pages((from, to) => db.from("sik_legacy_events").select("kind,day,stars,twister_id").eq("legacy_id", l.legacy_id).order("ref").range(from, to));
  const best = new Map<string, number>();
  for (const e of events) {
    if (e.kind !== "lesson" || e.stars === null || e.stars === undefined) continue;
    const k = `${e.day}:${e.twister_id}`;
    best.set(k, Math.max(best.get(k) ?? 0, Number(e.stars) || 0));
  }
  const days = events.map((e) => String(e.day)).sort();
  return {
    group: text(l.group_name, 80), from: days[0] ?? null, to: days[days.length - 1] ?? null, at: String(l.attached_at ?? ""), by: text(l.attached_by, 20),
    lessons: new Set(events.filter((e) => e.kind === "attend").map((e) => String(e.day))).size,
    stars: [...best.values()].reduce((s, n) => s + n, 0),
    home: new Set(events.filter((e) => e.kind === "home").map((e) => String(e.day))).size,
    praise: events.filter((e) => e.kind === "praise").length,
    age_guessed: l.age_guessed === true,
  };
}
// A child's points of all time (the same sum as the Super Ayiq app shows).
async function pointsOf(ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const { data, error } = await db.rpc("sik_totals", { p_ids: ids, p_since: iso(monthStart(Date.now())) });
  if (error) throw new Error(`totals ${error.code}`);
  return new Map((data ?? []).map((r: Row) => [String(r.child_id), Number(r.points) || 0]));
}

// ---------- «Daraja testi» ----------
// The owner, 2026-12-25: the teacher tests every student in his cabinet (blogging, math, IQ). The page is mashq/daraja.js of
// the Mini App, the results are sik_levels; it all works while sik_settings.levels.on. A teacher sees his own students and
// the Tez aytish students of his group who wait for their parents, the owner sees everybody with the teacher's name.
const LEVEL_HOURS = 4, LEVEL_PAGE = "https://platform770uz-dev.github.io/yba-public-miniapp/daraja/";
let levelMemo: { at: number; on: boolean } | null = null;
async function levelsOn(): Promise<boolean> {
  if (levelMemo && Date.now() - levelMemo.at < 15000) return levelMemo.on;
  const { data } = await db.rpc("sik_levels_on"); // no answer or no such function = off: the page is as before
  levelMemo = { at: Date.now(), on: data === true };
  return levelMemo.on;
}
const sha = async (s: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
type LevelKid = { id: string; legacy: boolean; name: string; age: number | null; levels: Row; teacher?: string };
async function levelKids(me: { id: number; role: string }): Promise<LevelKid[]> {
  if (!(await levelsOn())) throw new HttpError(400, "off");
  const boss = me.role === "owner";
  let ql = db.from("sik_teacher_students").select("child_id,teacher_id").limit(1000);
  let qw = db.from("sik_legacy_students").select("legacy_id,name,age,age_guessed,teacher_id").is("child_id", null).eq("active", true).limit(300);
  if (!boss) { ql = ql.eq("teacher_id", me.id); qw = qw.eq("teacher_id", me.id); }
  const [{ data: links, error: e1 }, { data: wait, error: e2 }, { data: staff }] = await Promise.all([ql, qw, boss ? db.from("sik_staff").select("telegram_id,name") : Promise.resolve({ data: [] as Row[] })]);
  if (e1 ?? e2) throw new Error(`levels ${(e1 ?? e2)!.code}`);
  const ids = (links ?? []).map((l: Row) => String(l.child_id));
  const [kids, guessed] = await Promise.all([byIds("sik_children", "id,name,age,status", "id", ids), byIds("sik_legacy_students", "child_id,age_guessed", "child_id", ids)]);
  const noAge = new Set(guessed.filter((g) => g.age_guessed === true).map((g) => String(g.child_id)));
  const teacherOf = new Map((links ?? []).map((l: Row) => [String(l.child_id), Number(l.teacher_id)])), names = new Map((staff ?? []).map((s: Row) => [Number(s.telegram_id), text(s.name, 60)]));
  const age = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const list: LevelKid[] = [
    ...kids.filter((k) => k.status !== "left").map((k) => ({ id: String(k.id), legacy: false, name: text(k.name, 80) || "Ismsiz", age: noAge.has(String(k.id)) ? null : age(k.age), levels: {}, ...(boss ? { teacher: names.get(teacherOf.get(String(k.id))!) || "" } : {}) })),
    ...(wait ?? []).map((k: Row) => ({ id: String(k.legacy_id), legacy: true, name: text(k.name, 80) || "Ismsiz", age: k.age_guessed === true ? null : age(k.age), levels: {}, ...(boss ? { teacher: names.get(Number(k.teacher_id)) || "" } : {}) })),
  ];
  if (!list.length) return list;
  const { data, error } = await db.rpc("sik_levels_of", { p_ids: list.map((k) => k.id) });
  if (error) throw new Error(`levels ${error.code}`);
  for (const k of list) k.levels = (data ?? {})[k.id] ?? {};
  // the students of the course first, those who wait for their parents after them
  return list.sort((a, b) => Number(a.legacy) - Number(b.legacy) || a.name.localeCompare(b.name));
}
async function levelPut(kid: LevelKid, body: Row, by: number): Promise<Row> {
  const part = String(body.part ?? ""), step = Number(body.step);
  const p = {
    p_child: kid.legacy ? null : kid.id, p_legacy: kid.legacy ? kid.id : null, p_part: part, p_step: Number.isInteger(step) ? step : null,
    p_detail: part === "blog" ? { marks: body.marks ?? null, note: text(body.note, 200) } : { items: body.items ?? null, gaps: body.gaps ?? [], sec: body.sec ?? 0 }, p_place: "class", p_by: by,
  };
  const out = dryOut();
  if (out) { out.push({ method: "level", ...p }); return { levels: kid.levels }; }
  const { data, error } = await db.rpc("sik_level_put", p);
  if (error) throw new Error(`level ${error.code}`);
  if (data !== "ok") throw new HttpError(data === "limit" ? 429 : 400, String(data));
  const { data: now } = await db.rpc("sik_levels_of", { p_ids: [kid.id] });
  return { levels: (now ?? {})[kid.id] ?? {} };
}
async function apiLevelSave(me: Who, body: Row): Promise<Row> {
  const id = String(body.child ?? body.legacy ?? ""), kid = (await levelKids(me)).find((k) => k.id === id);
  if (!kid) throw new HttpError(404, "child"); // not his student
  return await levelPut(kid, body, me.id);
}
// The key of one lesson for the children's phones: 32 letters, kept only as a hash, a few hours long.
async function apiLevelLink(me: Who): Promise<Row> {
  if (!(await levelsOn())) throw new HttpError(400, "off");
  const key = hex(crypto.getRandomValues(new Uint8Array(16)));
  if (!dryOut()) {
    await db.from("sik_level_links").delete().lt("expires_at", iso(Date.now() - DAY));
    const { error } = await db.from("sik_level_links").insert({ key_hash: await sha(key), teacher_id: me.id, expires_at: iso(Date.now() + LEVEL_HOURS * HOUR) });
    if (error) throw new Error(`level link ${error.code}`);
  }
  return { url: `${LEVEL_PAGE}#k=${key}`, hours: LEVEL_HOURS };
}
// A child's phone: first names only (with the first letter of the surname when two are the same), no results, no blogging marks.
async function levelByKey(action: string, body: Row): Promise<Row> {
  const key = String(body.k ?? "");
  if (!/^[0-9a-f]{32}$/.test(key) || !(await levelsOn())) throw new HttpError(403, "link");
  const { data: l, error } = await db.from("sik_level_links").select("teacher_id,expires_at").eq("key_hash", await sha(key)).maybeSingle();
  if (error) throw new Error(`level key ${error.code}`);
  if (!l || Date.parse(String(l.expires_at)) < Date.now()) throw new HttpError(403, "link");
  const { who } = await whoIs(Number(l.teacher_id)); // a teacher who was removed takes his codes with him
  if (!who) throw new HttpError(403, "link");
  const kids = await levelKids(who);
  if (action === "level_open") {
    const first = (k: LevelKid) => k.name.split(" ")[0];
    return { kids: kids.map((k) => ({ id: k.id, name: kids.filter((x) => first(x) === first(k)).length > 1 ? `${first(k)} ${(k.name.split(" ")[1] ?? "").slice(0, 1)}`.trim() : first(k), age: k.age, done: !!(k.levels.math?.class && k.levels.iq?.class) })) };
  }
  const kid = kids.find((k) => k.id === String(body.kid ?? ""));
  if (!kid) throw new HttpError(404, "kid");
  if (!["math", "iq"].includes(String(body.part))) throw new HttpError(400, "part");
  await levelPut(kid, body, who.id);
  return { saved: true };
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
  const [rows, pct, kids, links, requests, legacy, waitingRaw] = await Promise.all([
    teacherRows(), pctNow(),
    pages((from, to) => db.from("sik_children").select("id,parent_id,name,age,status").order("created_at").order("id").range(from, to)),
    pages((from, to) => db.from("sik_teacher_students").select("child_id,teacher_id").order("child_id").range(from, to)),
    db.from("sik_staff").select("telegram_id,name,username,phone,created_at").eq("status", "pending").order("created_at").limit(50).then((r: Row) => r.data ?? []),
    pages((from, to) => db.from("sik_legacy_students").select("legacy_id,active,child_id,synced_at").order("legacy_id").range(from, to)),
    legacyWaiting(null),
  ]);
  const waiting = await withInvites(waitingRaw, Date.now());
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
  // the people who pressed Start in the teachers' bot (or sent /ustoz) and wait for the owner
  const pending = (requests as Row[]).map((s) => ({
    id: Number(s.telegram_id), name: text(s.name, 80) || (s.username ? `@${text(s.username, 60)}` : `№${s.telegram_id}`),
    username: text(s.username, 60), phone: text(s.phone, 40), at: String(s.created_at),
  }));
  // the Tez aytish students: moved with their results, and the active ones still waiting for their parents
  const moved = legacy.length ? {
    moved: legacy.filter((l) => l.child_id).length, waiting: legacy.filter((l) => !l.child_id && l.active).length,
    synced: legacy.map((l) => String(l.synced_at)).sort().pop() ?? null,
  } : null;
  // every Tez aytish student still waiting for his parent is in the owner's lists too (owner, 2026-11-30)
  const teachers = rows.map(teacherView).map((t) => ({ ...t, waiting: waiting.filter((w) => w.active && w.teacher_id === t.id).length }));
  return { pct, teachers, children, requests: pending.length, pending, legacy: moved, waiting, bot: (await teacherBot()) ?? BOT };
}
async function teacherCard(id: number) {
  const row = (await teacherRows()).find((r) => Number(r.teacher_id) === id);
  if (!row) throw new HttpError(404, "teacher");
  const [students, lists, waiting] = await Promise.all([linksOf(id).then((links) => studentViews(links, Date.now())), incomeOf(id), legacyWaiting(id)]);
  return { teacher: teacherView(row), students, waiting: await withInvites(waiting, Date.now()), ...lists };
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
    const { error: failed } = await db.from("sik_teacher_students").upsert({ child_id: child, teacher_id: teacher, since: iso(Date.now()), set_by: me.id, how: "owner", told_at: iso(Date.now()) }, { onConflict: "child_id" });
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

// ---------- a teacher adds students himself (owner, 2026-11-30) ----------
// Survey answers: from the children of @SuperIntellektBot and by an invitation; no approval, the owners get a message;
// only a child without a teacher; only the owner takes a student away (apiAssign).
const cleanName = (raw: unknown) => { const s = String(raw ?? "").replace(/\s+/g, " ").trim(); return NAME_RE.test(s) ? s : ""; };
const intIn = (v: unknown, lo: number, hi: number): number | null => {
  const n = Number(v);
  return v !== null && v !== "" && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};
const ageText = (age: unknown) => { const n = Number(age); return age !== null && Number.isFinite(n) && n > 0 ? `, ${n} yosh` : ""; };
async function tellOwners(lines: string[], label: string, tab = "") {
  for (const id of await ownerIds()) await sayOwner(id, lines, label, tab);
}
// The children of the bot nobody teaches yet (a child who left is not offered), students first; q looks in the
// child's and the parent's name.
async function apiFreeKids(body: Row) {
  const q = text(body.q, 60).toLowerCase();
  const [kids, links] = await Promise.all([
    pages((from, to) => db.from("sik_children").select("id,parent_id,name,age,status,created_at").neq("status", "left").order("created_at", { ascending: false }).order("id").range(from, to)),
    pages((from, to) => db.from("sik_teacher_students").select("child_id").order("child_id").range(from, to)),
  ]);
  const taken = new Set(links.map((l) => String(l.child_id)));
  const free = kids.filter((k) => !taken.has(String(k.id)));
  const parents = await byIds("sik_parents", "telegram_id,parent_name,tg_name", "telegram_id", [...new Set(free.map((k) => Number(k.parent_id)))]);
  const parentById = new Map<number, Row>(parents.map((p) => [Number(p.telegram_id), p]));
  const order: Record<string, number> = { student: 0, trial: 1, new: 2 };
  const list = free.map((k) => {
    const p = parentById.get(Number(k.parent_id)) ?? {};
    return {
      id: String(k.id), name: text(k.name, 80) || "Ismsiz", age: k.age === null || k.age === undefined || !Number.isFinite(Number(k.age)) ? null : Number(k.age),
      status: text(k.status, 20) || "new", parent: text(p.parent_name || p.tg_name, 80), at: String(k.created_at),
    };
  }).filter((k) => !q || k.name.toLowerCase().includes(q) || k.parent.toLowerCase().includes(q))
    .sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.name.localeCompare(b.name));
  return { kids: list.slice(0, 100), total: list.length };
}
// «Olish»: the child becomes this teacher's student, if nobody teaches him yet. The owners hear it at once.
async function apiTakeKid(me: Who, body: Row) {
  const child = String(body.child ?? "");
  if (!isUuid(child)) throw new HttpError(400, "child");
  const { data: kid, error } = await db.from("sik_children").select("id,name,age,status").eq("id", child).maybeSingle();
  if (error) throw new Error(`take ${error.code}`);
  if (!kid || kid.status === "left") throw new HttpError(404, "child");
  const busy = async () => {
    const { data: link } = await db.from("sik_teacher_students").select("teacher_id").eq("child_id", child).maybeSingle();
    return link ? new HttpError(409, Number(link.teacher_id) === me.id ? "mine" : "taken") : null;
  };
  const out = dryOut();
  if (out) {
    const no = await busy();
    if (no) throw no;
    out.push({ method: "take_kid", child, teacher: me.id });
  } else {
    const now = iso(Date.now());
    const { data: got, error: failed } = await db.from("sik_teacher_students")
      .upsert({ child_id: child, teacher_id: me.id, since: now, set_by: me.id, how: "teacher", told_at: now }, { onConflict: "child_id", ignoreDuplicates: true }).select("child_id");
    if (failed) throw new Error(`take ${failed.code}`);
    if (!got?.length) throw (await busy()) ?? new HttpError(409, "taken");
  }
  await tellOwners([
    `👩‍🏫 <b>${esc(me.name)}</b> o‘quvchi qo‘shdi: <b>${esc(text(kid.name, 80))}</b>${ageText(kid.age)}${kid.status !== "student" ? ` (${STATUS_TEXT[String(kid.status)] ?? esc(kid.status)})` : ""}`,
    "Noto‘g‘ri bo‘lsa — «Biriktirish»da o‘zgartiring.",
  ], "👩‍🏫 Ustozlar", "assign");
  return { child, teacher_id: me.id };
}
// An invitation link for a family that is not in the bot: the child becomes this teacher's student when the parent
// opens it (sik-lite, redeemInvite). For a Tez aytish student still waiting (legacy) the name and age are his, and he
// comes with his results. Inviting the same child again gives the same code.
async function apiInviteKid(me: Who, body: Row) {
  const legacy = text(body.legacy, 40);
  let name = cleanName(body.name), age = intIn(body.age, 3, 18);
  let forTeacher = me.id; // whose student the child becomes: the teacher himself, or the Tez aytish student's teacher
  if (legacy) {
    if (!isUuid(legacy)) throw new HttpError(400, "legacy");
    const { data: l, error } = await db.from("sik_legacy_students").select("legacy_id,name,age,active,teacher_id,child_id").eq("legacy_id", legacy).maybeSingle();
    if (error) throw new Error(`invite ${error.code}`);
    if (!l || !l.active || (me.role !== "owner" && Number(l.teacher_id) !== me.id)) throw new HttpError(404, "legacy");
    if (l.child_id) throw new HttpError(409, "attached");
    forTeacher = Number(l.teacher_id);
    if (!Number.isSafeInteger(forTeacher) || forTeacher <= 0) throw new HttpError(409, "no_teacher");
    name = cleanName(l.name) || cleanName(String(l.name ?? "").split(" ")[0]) || "O‘quvchi";
    age = intIn(l.age, 3, 18) ?? 10;
  }
  if (!name) throw new HttpError(400, "name");
  if (age === null) throw new HttpError(400, "age");
  const nowMs = Date.now();
  const { data: open, error: e1 } = await db.from("sik_invites").select("code,legacy_id,children,created_at").eq("teacher_id", forTeacher).is("used_by", null)
    .gte("created_at", iso(nowMs - INVITE_DAYS * DAY)).order("created_at", { ascending: false }).limit(OPEN_INVITES_MAX + 1);
  if (e1) throw new Error(`invite ${e1.code}`);
  const same = (open ?? []).find((i: Row) => legacy
    ? String(i.legacy_id ?? "") === legacy
    : !i.legacy_id && Array.isArray(i.children) && i.children.length === 1 && String(i.children[0]?.name ?? "").toLowerCase() === name.toLowerCase() && Number(i.children[0]?.age) === age);
  if (same) return { code: String(same.code), link: inviteLink(String(same.code)), name, age, until: iso(Date.parse(String(same.created_at)) + INVITE_DAYS * DAY), again: true };
  if ((open ?? []).length >= OPEN_INVITES_MAX) throw new HttpError(429, "too_many");
  const row = { children: [{ name, age }], paid: false, note: me.role === "owner" ? "Rahbar taklifi (ustoz o‘quvchisi)" : "Ustoz taklifi", created_by: me.id, teacher_id: forTeacher, legacy_id: legacy || null };
  const until = iso(nowMs + INVITE_DAYS * DAY);
  const out = dryOut();
  if (out) { out.push({ method: "invite_kid", ...row }); return { code: "000000", link: inviteLink("000000"), name, age, until }; }
  for (let i = 0; i < 6; i++) {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const { error } = await db.from("sik_invites").insert({ ...row, code });
    if (!error) return { code, link: inviteLink(code), name, age, until };
    if (error.code !== "23505") throw new Error(`invite ${error.code}`);
  }
  throw new HttpError(500, "code");
}

// ---------- the Tez aytish students: the old project, every hour ----------
// Reads everything tez-legacy-export gives and hands it to sik_legacy_import (it writes only what is new and attaches
// the students whose parent is known). A dry call only reads and counts.
async function legacySync(): Promise<Row> {
  if (!SIK_TOKEN) return { ok: false, error: "SIK_LITE_BOT_TOKEN is not set" };
  const key = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`sik-legacy:${SIK_TOKEN}`))));
  let r: Response;
  try {
    r = await fetch(LEGACY_URL, { method: "POST", headers: { "Content-Type": "application/json", "x-sik-legacy": key }, body: "{}", signal: AbortSignal.timeout(40000) });
  } catch {
    throw new HttpError(502, "legacy_unreachable");
  }
  const data = await r.json().catch(() => null);
  if (!r.ok || data?.ok !== true) throw new HttpError(502, `legacy_${r.status}`);
  const list = (k: string) => (Array.isArray(data[k]) ? data[k] : []) as Row[];
  const counts = Object.fromEntries(["students", "groups", "teachers", "attendance", "attempts", "bonuses", "links"].map((k) => [k, list(k).length]));
  if (dryOut()) return { ok: true, dry: true, at: String(data.at ?? ""), counts };
  const payload = Object.fromEntries(["students", "groups", "teachers", "attendance", "attempts", "bonuses", "links"].map((k) => [k, list(k)]));
  const { data: result, error } = await db.rpc("sik_legacy_import", { p_data: payload });
  if (error) throw new Error(`legacy import ${error.code}`);
  return { ok: true, counts, result };
}

// ---------- the lessons: asked from sik-lite as this teacher ----------
// sik-lite keeps the lessons, «Keldi» and the report after a trial lesson (points for the child, the CRM, the report to
// the parent in @SuperIntellektBot). The page asks here; this function calls sik-lite by its internal door as the
// teacher (x-crm-secret + x-selftest-as), and sik-lite checks his role in sik_staff itself. A dry call stays dry there.
async function internalKey(): Promise<string> {
  if (!internalSecret) {
    const { data, error } = await db.from("crm_maxfiy").select("qiymat").eq("kalit", "tg_ichki").maybeSingle();
    if (error) throw new Error(`secret ${error.code}`);
    internalSecret = String(data?.qiymat ?? "");
  }
  if (!internalSecret) throw new Error("no internal secret");
  return internalSecret;
}
async function sikProxy(me: Who, action: string, payload: Row): Promise<Row> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "x-crm-secret": await internalKey(), "x-selftest-as": String(me.id) };
  if (dryOut()) headers["x-selftest-dry"] = "1";
  let r: Response;
  try {
    r = await fetch(SIK_API + action, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(25000) });
  } catch {
    throw new HttpError(502, "sik");
  }
  const j = await r.json().catch(() => ({ ok: false, error: `http ${r.status}` }));
  if (!j || j.ok !== true) throw new HttpError(r.status >= 400 && r.status < 500 ? r.status : 502, text(j?.error ?? "sik", 40));
  const { ok: _ok, out, ...rest } = j;
  if (Array.isArray(out)) dryOut()?.push(...out.map((o: Row) => ({ via: "sik-lite", ...o })));
  return rest;
}

// ---------- the teachers' bot: Start, the phone, the owner's decision ----------
const DESCRIPTION = "Super Intellekt Kids ustozlari uchun: o‘quvchilaringiz, darslar va «Keldi», daromadingiz (har bir o‘qish oyidan ulush).\n\nStart bosing va raqamingizni yuboring — rahbar tasdiqlagach, profil ochiladi.";
const SHORT_DESCRIPTION = "Super Intellekt Kids ustozlari boti: o‘quvchilar, darslar, daromad.";
const phoneKeyboard = { keyboard: [[{ text: "📱 Raqamni yuborish", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
const decideButtons = (id: number, prefix = "T") => ({ inline_keyboard: [[{ text: "✅ Tasdiqlash", callback_data: `${prefix}:OK:${id}` }, { text: "❌ Rad etish", callback_data: `${prefix}:NO:${id}` }]] });
const hookSecret = async () => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`sik-teacher-webhook:${TEACHER_TOKEN}`))));
function requestText(s: Row) {
  const name = esc(text(s.name, 80) || "Ismsiz") + (s.username ? ` (@${esc(text(s.username, 60))})` : "");
  return ["👩‍🏫 <b>Yangi ustoz so‘rovi</b>", name, s.phone ? `📞 ${esc(text(s.phone, 40))}` : "", "", "Tasdiqlasangiz, u o‘quvchilari, darslari va daromadini ko‘radi."].join("\n");
}
async function ownerIds(): Promise<number[]> {
  const { data, error } = await db.from("tg_chatlar").select("chat_id").eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false);
  if (error) throw new Error(`owners ${error.code}`);
  return (data ?? []).map((r: Row) => Number(r.chat_id)).filter((n: number) => Number.isSafeInteger(n) && n > 0);
}
// The Telegram webhook of the teachers' bot (the secret header is derived from its token).
async function webhook(req: Request): Promise<Response> {
  if (!(await isInternal(req))) {
    const got = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!TEACHER_TOKEN || !constEq(got, await hookSecret())) return new Response("forbidden", { status: 403 });
  }
  const update = await req.json().catch(() => null);
  if (update && typeof update === "object") {
    try {
      await onUpdate(update);
    } catch (error) {
      console.error("update failed", String(error).slice(0, 200));
      dryOut()?.push({ error: String(error).slice(0, 300) });
    }
  }
  const out = dryOut();
  return json(out ? { ok: true, out } : { ok: true });
}
async function onUpdate(u: Row) {
  if (u.callback_query) return await onCallback(u.callback_query);
  const m = u.message;
  if (!m?.from || m.chat?.type !== "private" || m.from.is_bot) return;
  const id = Number(m.from.id);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const found = await whoIs(id);
  if (found.who?.role === "owner") return await welcomeOwner(id);
  if (found.who) return await welcomeTeacher(id, false);
  if (m.contact) return await onContact(m);
  if (found.status === "pending") return await tg("sendMessage", { chat_id: id, text: "So‘rovingiz rahbarga yuborilgan — tasdiqlashini kuting 🙏" });
  const first = text(m.from.first_name, 40);
  return await tg("sendMessage", {
    chat_id: id, parse_mode: "HTML", reply_markup: phoneKeyboard,
    text: `Assalomu alaykum${first ? `, ${esc(first)}` : ""}! 👋\nBu — <b>Super Intellekt Kids</b> ustozlari boti: o‘quvchilaringiz, darslar va «Keldi», daromadingiz.\n\nKirish uchun pastdagi «📱 Raqamni yuborish» tugmasini bosing — so‘rovingiz rahbarga boradi.`,
  });
}
// The profile for a teacher: a message with the button, and the same page in the menu button of his chat.
async function welcomeTeacher(id: number, fresh: boolean) {
  await tg("sendMessage", {
    chat_id: id, parse_mode: "HTML", reply_markup: profileButton("👤 Profil"),
    text: fresh
      ? "✅ <b>Tasdiqlandi!</b> Endi siz Super Intellekt Kids ustozisiz.\nO‘quvchilaringiz, darslar va «Keldi», daromadingiz — «👤 Profil» tugmasida."
      : "👤 <b>Ustoz profili</b>: o‘quvchilaringiz, darslar va «Keldi», daromadingiz — pastdagi tugmada.",
  });
  if (TEACHER_TOKEN) await tg("setChatMenuButton", { chat_id: id, menu_button: { type: "web_app", text: "Profil", web_app: { url: APP_URL } } });
}
// The owner: the management page, and the requests that wait for him.
async function welcomeOwner(id: number) {
  await tg("sendMessage", {
    chat_id: id, parse_mode: "HTML", reply_markup: profileButton("👩‍🏫 Ustozlar"),
    text: "👩‍🏫 <b>Ustozlar boshqaruvi</b>\nUstozlar, o‘quvchilarni biriktirish, ulush va to‘lovlar — pastdagi tugmada. Ustozlarning so‘rovlari va har oyning 1-sanasidagi to‘lov ro‘yxati shu botga keladi.",
  });
  if (TEACHER_TOKEN) await tg("setChatMenuButton", { chat_id: id, menu_button: { type: "web_app", text: "Ustozlar", web_app: { url: APP_URL } } });
  const { data } = await db.from("sik_staff").select("telegram_id,name,username,phone").eq("status", "pending").order("created_at").limit(10);
  for (const s of data ?? []) await tg("sendMessage", { chat_id: id, parse_mode: "HTML", text: requestText(s), reply_markup: decideButtons(Number(s.telegram_id)) });
}
// The teacher's own phone: his request is written (sik_staff, pending) and goes to the owners.
async function onContact(m: Row) {
  const from = m.from, c = m.contact;
  if (c.user_id && Number(c.user_id) !== Number(from.id)) return await tg("sendMessage", { chat_id: from.id, text: "Iltimos, o‘zingizning raqamingizni yuboring — pastdagi tugma orqali.", reply_markup: phoneKeyboard });
  const digits = String(c.phone_number ?? "").replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) return await tg("sendMessage", { chat_id: from.id, text: "Raqamni o‘qib bo‘lmadi — pastdagi tugma orqali yana yuboring.", reply_markup: phoneKeyboard });
  const row = { telegram_id: Number(from.id), name: text([from.first_name, from.last_name].filter(Boolean).join(" "), 80) || null, username: text(from.username, 60) || null, phone: `+${digits}` };
  const { data: had, error } = await db.from("sik_staff").select("telegram_id").eq("telegram_id", row.telegram_id).maybeSingle();
  if (error) throw new Error(`staff ${error.code}`);
  if (dryOut()) dryOut()!.push({ method: "staff_request", ...row, again: !!had });
  else {
    const { error: failed } = had
      ? await db.from("sik_staff").update({ ...row, status: "pending", decided_at: null, decided_by: null }).eq("telegram_id", row.telegram_id)
      : await db.from("sik_staff").insert({ ...row, role: "teacher", status: "pending" });
    if (failed) throw new Error(`staff ${failed.code}`);
  }
  let told = 0;
  for (const owner of await ownerIds()) if (await sendRequest(owner, row)) told++;
  if (!told) console.error("teacher request: no owner reached");
  await tg("sendMessage", { chat_id: from.id, text: "✅ So‘rov yuborildi. Rahbar tasdiqlagach, shu yerda xabar beramiz.", reply_markup: { remove_keyboard: true } });
}
// The request with «Tasdiqlash / Rad etish» in the teachers' bot. An owner who has not pressed Start there yet gets it
// in @SuperIntellektBot, with the buttons sik-lite already takes (ST:OK / ST:NO).
async function sendRequest(ownerId: number, s: Row): Promise<boolean> {
  const r = await tg("sendMessage", { chat_id: ownerId, parse_mode: "HTML", text: requestText(s), reply_markup: decideButtons(Number(s.telegram_id)) });
  if (r.ok || !TEACHER_TOKEN || !SIK_TOKEN) return !!r.ok;
  const t = await teacherBot();
  const hint = t ? `\n\n<i>Ustozlar so‘rovlari endi @${esc(t)} botiga keladi — u yerda bir marta Start bosing.</i>` : "";
  return !!(await tgWith(SIK_TOKEN, "sendMessage", { chat_id: ownerId, parse_mode: "HTML", text: requestText(s) + hint, reply_markup: decideButtons(Number(s.telegram_id), "ST") })).ok;
}
// The owner accepts or rejects a request (a button in the bot or in the page). A request decided before stays as it is.
async function decideStaff(by: number, id: number, ok: boolean): Promise<{ status: string; changed: boolean }> {
  const { data: s, error } = await db.from("sik_staff").select("telegram_id,status").eq("telegram_id", id).maybeSingle();
  if (error) throw new Error(`staff ${error.code}`);
  if (!s) throw new HttpError(404, "teacher");
  if (s.status !== "pending") return { status: String(s.status), changed: false };
  const status = ok ? "active" : "removed";
  if (dryOut()) dryOut()!.push({ method: "staff_decide", id, status });
  else {
    const { error: failed } = await db.from("sik_staff").update({ status, decided_at: iso(Date.now()), decided_by: by }).eq("telegram_id", id).eq("status", "pending");
    if (failed) throw new Error(`staff ${failed.code}`);
  }
  if (ok) await welcomeTeacher(id, true);
  else await tg("sendMessage", { chat_id: id, text: "So‘rovingiz rad etildi. Savol bo‘lsa, rahbarga murojaat qiling." });
  return { status, changed: true };
}
async function onCallback(cq: Row) {
  const answer = (t = "") => tg("answerCallbackQuery", { callback_query_id: cq.id, text: t });
  const m = /^T:(OK|NO):(\d{1,15})$/.exec(String(cq.data ?? ""));
  if (!m) return await answer();
  const by = Number(cq.from?.id);
  if ((await whoIs(by)).who?.role !== "owner") return await answer("Faqat rahbar");
  const r = await decideStaff(by, Number(m[2]), m[1] === "OK");
  const mark = r.status === "active" ? (r.changed ? "✅ Tasdiqlandi" : "✅ Tasdiqlangan") : r.status === "removed" ? (r.changed ? "❌ Rad etildi" : "❌ Rad etilgan") : "Ko‘rib chiqilgan";
  if (cq.message) await tg("editMessageText", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, parse_mode: "HTML", text: `${esc(String(cq.message.text ?? ""))}\n\n${mark}` });
  return await answer(mark);
}
async function apiStaffDecide(me: Who, body: Row) {
  const id = teacherId(body.id);
  const r = await decideStaff(me.id, id, body.ok === true);
  return { id, status: r.status, changed: r.changed };
}
// ?setup=1: the webhook, commands, description, and the profile in the menu button of every teacher and owner (the
// others get it on Start). ?setup=0 only reports. The bot's username is kept in sik_settings.teacher_bot.
async function setup(apply: boolean) {
  if (!TEACHER_TOKEN) return { ok: false, error: "SIK_TEACHER_BOT_TOKEN is not set" };
  const own = (method: string, body: Row) => tgWith(TEACHER_TOKEN, method, body);
  const me = await own("getMe", {});
  const info = await own("getWebhookInfo", {});
  if (me.ok && me.result?.username && !dryOut()) {
    const { error } = await db.from("sik_settings").upsert({ key: "teacher_bot", value: { username: me.result.username, name: me.result.first_name ?? "" }, updated_at: iso(Date.now()) }, { onConflict: "key" });
    if (error) throw new Error(`settings ${error.code}`);
    botMemo = null;
  }
  const status: Row = {
    ok: !!me.ok, username: me.result?.username ?? null, webhook: info.result?.url ?? null, webhookOk: info.result?.url === FN_URL,
    pending: info.result?.pending_update_count ?? null, lastError: info.result?.last_error_message ?? null,
  };
  if (!apply || !me.ok) return status;
  const hook = await own("setWebhook", { url: FN_URL, secret_token: await hookSecret(), allowed_updates: ["message", "callback_query"], max_connections: 20 });
  const cmds = await own("setMyCommands", { commands: [{ command: "start", description: "Boshlash" }, { command: "menu", description: "Profil" }] });
  const desc = await own("setMyDescription", { description: DESCRIPTION });
  const short = await own("setMyShortDescription", { short_description: SHORT_DESCRIPTION });
  const [{ data: staff }, owners] = await Promise.all([db.from("sik_staff").select("telegram_id").eq("status", "active"), ownerIds()]);
  let menus = 0;
  for (const id of [...new Set([...(staff ?? []).map((s: Row) => Number(s.telegram_id)), ...owners])]) {
    const r = await own("setChatMenuButton", { chat_id: id, menu_button: { type: "web_app", text: owners.includes(id) ? "Ustozlar" : "Profil", web_app: { url: APP_URL } } });
    if (r.ok) menus++;
  }
  return { ...status, setWebhook: !!hook.ok, commands: !!cmds.ok, description: !!desc.ok, shortDescription: !!short.ok, menus };
}

// ---------- tick (pg_cron, every 10 minutes while something waits) ----------
// New so'm: each teacher gets one message about the rows credited to him since the last run — a started month, a
// payment of the parents, money that went back. A correction by the owner was told at once. The rows are marked
// first, so a second run never tells the same row twice.
const KIND_TEXT: Record<string, string> = { month: "o‘qish oyi", paid: "ota-onasi to‘ladi", reversal: "pul qaytarildi", manual: "tuzatish" };
async function tick(nowMs: number) {
  const result: Record<string, number> = { rows: 0, teachers: 0, homework: 0, list: 0, students: 0 };
  const local = new Date(nowMs + TZ_MS), hour = local.getUTCHours();
  if (hour >= NEWS_FROM && hour < NEWS_TO) await tellNewStudents(nowMs, result);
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

// New students linked outside the page — a family that came by the teacher's invitation, the students moved from
// Tez aytish: the teacher hears who they are, the owners hear who got whom. The links are marked first (told_at).
async function tellNewStudents(nowMs: number, result: Record<string, number>) {
  const { data: fresh, error } = await db.from("sik_teacher_students").select("child_id,teacher_id,how,since").is("told_at", null).order("since").limit(200);
  if (error) throw new Error(`tick ${error.code}`);
  if (!fresh?.length) return;
  let rows: Row[] = fresh;
  if (!dryOut()) {
    const { data: mine } = await db.from("sik_teacher_students").update({ told_at: iso(nowMs) }).in("child_id", fresh.map((r: Row) => String(r.child_id))).is("told_at", null).select("child_id");
    const got = new Set((mine ?? []).map((m: Row) => String(m.child_id)));
    rows = fresh.filter((r: Row) => got.has(String(r.child_id)));
  }
  if (!rows.length) return;
  const ids = rows.map((r) => String(r.child_id));
  const [kids, legacy, staff, points, pct] = await Promise.all([
    byIds("sik_children", "id,name,age", "id", ids),
    byIds("sik_legacy_students", "child_id,age_guessed", "child_id", ids),
    byIds("sik_staff", "telegram_id,name,username", "telegram_id", [...new Set(rows.map((r) => Number(r.teacher_id)))]),
    pointsOf(ids), pctNow(),
  ]);
  const kidById = new Map<string, Row>(kids.map((k) => [String(k.id), k]));
  const guessed = new Set(legacy.filter((l) => l.age_guessed === true).map((l) => String(l.child_id)));
  const teacherName = new Map<number, string>(staff.map((s) => [Number(s.telegram_id), text(s.name, 80) || (s.username ? `@${text(s.username, 60)}` : `Ustoz ${s.telegram_id}`)]));
  const line = (r: Row) => {
    const k = kidById.get(String(r.child_id)) ?? {};
    const pts = points.get(String(r.child_id)) ?? 0;
    return `${esc(text(k.name, 60) || "Ismsiz")}${guessed.has(String(r.child_id)) ? " (yoshi noma’lum)" : ageText(k.age)} — ${HOW_TEXT[String(r.how)] ?? "biriktirildi"}${r.how === "legacy" && pts ? `, ${pts} ball` : ""}`;
  };
  const byTeacher = new Map<number, Row[]>();
  for (const r of rows) {
    const id = Number(r.teacher_id);
    if (!byTeacher.has(id)) byTeacher.set(id, []);
    byTeacher.get(id)!.push(r);
  }
  for (const [teacher, list] of byTeacher) {
    const shown = list.slice(0, 25).map((r) => `• ${line(r)}`);
    if (list.length > 25) shown.push(`… va yana ${list.length - 25} ta`);
    await say(teacher, [
      list.length === 1 ? "🎒 <b>Yangi o‘quvchi</b>" : `🎒 <b>Yangi o‘quvchilar: ${list.length} ta</b>`, ...shown,
      `O‘qish oyi boshlanganda to‘lovidan ${pct}% sizga yoziladi.`,
    ], "👤 O‘quvchilarim", "students");
    result.students += list.length;
  }
  const forOwners = rows.filter((r) => r.how !== "owner" && r.how !== "teacher"); // those two were told when they were made
  if (!forOwners.length) return;
  const shown = forOwners.slice(0, 30).map((r) => `• ${line(r)} → ${esc(teacherName.get(Number(r.teacher_id)) ?? "ustoz")}`);
  if (forOwners.length > 30) shown.push(`… va yana ${forOwners.length - 30} ta`);
  await tellOwners([forOwners.length === 1 ? "👩‍🏫 <b>Ustozga yangi o‘quvchi</b>" : `👩‍🏫 <b>Ustozlarga yangi o‘quvchilar: ${forOwners.length} ta</b>`, ...shown, "", "Noto‘g‘ri bo‘lsa — «Biriktirish»da o‘zgartiring."], "👩‍🏫 Ustozlar", "assign");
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
    await sayOwner(id, lines, "👩‍🏫 Ustozlar");
    result.list++;
  }
}
