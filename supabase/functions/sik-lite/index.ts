// sik-lite — Super Intellekt Kids: the parents' bot @SuperIntellektBot, its Mini App API and the 5-minute tick
// (project zamonaviy-kasblar). One bot with access levels: guest → signed up → paid trial (Lite) → student.
//
// The parent's Mini App is a small fintech-style screen: the living polar bear «Super Ayiq» grows from the child's
// points (ball), a wallet of coins (tanga, only from B2B orders, referrals and prizes; 1 tanga = 100 so'm; the academy
// never holds money), and ONE button for the child: today's DZ, one tongue twister with the voice check. The check runs
// in the Tez aytish trainer (tez-aytish-api, project yba-family-platform), which reports the result here (?dz=1).
//
// Doors:
//   POST /sik-lite              Telegram webhook (X-Telegram-Bot-Api-Secret-Token = sha256('sik-lite-webhook:'+token));
//   POST /sik-lite/api/<action> the Mini App (X-Telegram-Init-Data signed by the bot);
//   POST /sik-lite?dz=1         tez-aytish-api reports a checked DZ (x-sik-dz = sha256('sik-dz:'+token));
//   POST /sik-lite?obuna=1      the Tez aytish functions ask whether a student is paid for and order a payment (x-sik-dz too);
//   POST /sik-lite?tick=1       pg_cron every 5 minutes (holds, reminders, offers, evening DZ nudge, Monday summary);
//   POST /sik-lite?setup=1|0    webhook, commands and menu button (1) or only the status (0).
// tick and setup need x-crm-secret = crm_maxfiy.tg_ichki. With that header the webhook and the API also take test
// calls: x-selftest-dry: 1 returns the outgoing Telegram calls instead of sending them; x-selftest-as: <telegram id>
// acts as that user in the API.
//
// Ways in: (1) a parent from an ad signs up in the bot (phone, names, a lesson, card transfer + receipt the owner
// confirms); (2) the administrator enters the family at a meeting and shows a QR of t.me/<bot>?start=f_<code>; the
// parent can also open the link sent in Telegram or type the 6-digit code to the bot.
// Secrets: SIK_LITE_BOT_TOKEN (the owner pastes it, the same token also goes to yba-family-platform for
// tez-aytish-api), TEACHNOVA_BOT_TOKEN (owner alerts), SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Personal data never goes to the logs.
import { createClient } from "npm:@supabase/supabase-js@2";
import { AsyncLocalStorage } from "node:async_hooks";

const TOKEN = (Deno.env.get("SIK_LITE_BOT_TOKEN") ?? "").trim();
const TEACHNOVA = (Deno.env.get("TEACHNOVA_BOT_TOKEN") ?? "").trim();
const SUPA_URL = Deno.env.get("SUPABASE_URL") ?? "";
const FN_URL = `${SUPA_URL}/functions/v1/sik-lite`;
const APP_URL = "https://platform770uz-dev.github.io/yba-public-miniapp/sik-lite/";
const CRM_SITE = "https://platform770uz-dev.github.io/zamonaviy-kasblar-crm/";
const CRM_TAB = "a7c4e2f1-5b3d-4c8e-9f21-6d0b8e3a4c57";
const ORIGINS = new Set(["https://platform770uz-dev.github.io", "http://localhost:8768", "http://127.0.0.1:8768"]);
const TZ_MS = 5 * 3600_000; // Asia/Tashkent, UTC+5 all year
const HOLD_MIN = 120; // an unpaid seat is held this long
const BOOK_BEFORE_MIN = 60; // a lesson can be booked until an hour before it starts
const MOVE_BEFORE_MIN = 180; // the free reschedule: at least 3 hours before the lesson
const AFTER_MS = 48 * 3600_000; // Lite and the 99 000 credit: until 48 hours after the lesson
const OPEN_PAID_MS = 48 * 3600_000; // the trial paid before a lesson day is chosen opens Super Ayiq at once, for 48 hours
const LESSON_DEFAULT = { title: "Kamera oldida birinchi qadam", duration_min: 60, seats: 8 }; // the owner's trial lesson, 2026-11-29
const LEVELS = [0, 150, 350, 600, 900]; // points needed for levels 1..5 (a diligent child reaches 5 in ~3 months)
const LEVEL_NAMES = ["Gapiradi", "Hisoblaydi", "Video oladi", "Bloger", "Buyurtma oladi"];
const DZ_BASE = 5, STREAK_DAYS = 7, STREAK_BONUS = 20, ATTEND_POINTS = 10, WELCOME_POINTS = 10, ORDER_POINTS = 30;
const B2B_POINTS = 300; // monthly points that open B2B orders (plus the teacher's decision)
const COIN_SOM = 100, DISCOUNT_MAX_PCT = 10, PRIZE_SOM = 100000;
const CODE_TRIES = 10, INVITE_DAYS = 14; // wrong invite codes a day per parent; an unused invite lives two weeks
const SETTING_KEYS = ["card", "center", "prices", "discounts", "referral", "bot"];
const CHECK_MAX_BYTES = 4_000_000, PENDING_MAX = 5; // a check photo from the Mini App; open checks a parent may have
// Receipts go to the academy's Kvitansiya book; its purposes, the verification page and the footer of its receipts.
const KV_TRIAL = "Sinov mashgʻuloti", KV_OTHER = "Boshqa", KV_PREPAY = "Oʻqish uchun oldindan toʻlov (Super Intellekt Kids)";
const KV_VERIFY = "https://platform770uz-dev.github.io/yba-kvitansiya/v.html?c=";
const KV_FOOTER = "Bu toʻlov kvitansiyasi. Davlat soliq xizmatining fiskal cheki emas.";
const LIVE = ["pending_payment", "check_sent", "paid", "attended", "no_show", "converted"];
const PAID = ["paid", "attended", "no_show", "converted"];
const SHORT_DESCRIPTION = "Super Intellekt Kids: bloging, matematika va tez aytish. Super Ayiq har kuni o‘sadi!";
const DESCRIPTION = "Farzandingizning Super Ayiq’i: har kuni 1 ta tez aytish — ayiqcha o‘sadi, ball yig‘iladi. Sinov paketi 99 000 so‘m: markazda ochiq dars + 48 soat ilova. Ro‘yxatdan o‘tish 1 daqiqa.";
// The official face of the bot (owner, 2026-12-25): the text over START, the line in the profile and the logo of SUPER AYIQ
const FACE = {
  short: "SUPER AYIQ rasmiy boti. Farg‘ona, Qirgulidagi bolalar uchun blogerlik va matematika kursi. superayiq.uz",
  about: (som: string) => `SUPER AYIQ rasmiy boti 🐻\n\nFarg‘ona, Qirgulidagi 7–15 yoshli bolalar uchun blogerlik va matematika kursi.\n\n1 oy ${som} so‘m:\n🎬 blogerlik video darslari\n➗ har kuni 5 daqiqa matematika\n🎙 tez aytish mashqlari\n🏫 markazda 1 ta demo dars\n\nBoshlash uchun START ni bosing 👇`,
  logo: APP_URL.replace("sik-lite/", "yol/logo.jpg"),
};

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
type Settings = {
  card: { number: string; holder: string };
  center: { address: string; landmark: string; map_url: string };
  prices: { price: number; course_price: number };
  discounts: { until: string; pct: number; name: string }[];
  first: { som: number; until: string | null; show: boolean } | null; // the first month's price for new families; until null = no last day (obuna_settings)
  tez: boolean; // Tez aytish opens inside this bot (since obuna_settings.one_bot_from)
  link: boolean; // ?start=tolov leads straight to the payment of the online month (obuna_settings.start_link)
  way: boolean; // «Yo‘l»: the tasks before the payment and the child's step after it (obuna_settings.start_way)
  reels: number; // «Oyning eng yaxshi roligi»: its prize in so'm, 0 = off (obuna_settings.start_reels, reel_som)
  look: { students: number } | null; // «Yagona ko‘rinish» and the math of the day (obuna_settings.start_look); the pupils of obuna_free get them from that moment on
  start: { som: number; days: number; free: boolean } | null; // «Onlayn oy»: what a new family is offered at once (obuna_settings.start_som)
  operator: string; // the Telegram username behind «O‘z vaqtim»
  referral: { inviter_coins: number; friend_discount: number };
  bot: { username?: string; name?: string };
};
class HttpError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}
// A test call (x-selftest-dry with the internal secret) collects its outgoing Telegram calls instead of sending them
// and skips CRM, operator and ledger writes. Kept per request: concurrent real requests must still send.
const dryStore = new AsyncLocalStorage<Row[] | null>();
const dryOut = (): Row[] | null => dryStore.getStore() ?? null;
const enc = new TextEncoder();

// ---------- helpers ----------
const pad = (n: number) => String(n).padStart(2, "0");
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sum = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const iso = (ms: number) => new Date(ms).toISOString();
const MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"];
const DAYS = ["Yakshanba", "Dushanba", "Seshanba", "Chorshanba", "Payshanba", "Juma", "Shanba"];
const loc = (t: string | number) => new Date((typeof t === "number" ? t : Date.parse(t)) + TZ_MS);
const fmtDay = (t: string) => { const d = loc(t); return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}`; };
const fmtTime = (t: string) => { const d = loc(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const fmtWhen = (t: string) => `${fmtDay(t)}, ${fmtTime(t)}`;
const fmtShort = (t: string) => { const d = loc(t); return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const tday = (ms = Date.now()) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const lessonEnd = (l: Row) => Date.parse(l.starts_at) + Number(l.duration_min || 45) * 60000;
const stars5 = (n: number) => "★".repeat(n) + "☆".repeat(Math.max(0, 5 - n));
const intIn = (v: unknown, lo: number, hi: number): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};
function phoneKey(raw: unknown): string {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("998") && d.length === 12) d = d.slice(3);
  return /^[2-9]\d{8}$/.test(d) ? d : "";
}
const NAME_RE = /^[\p{L}][\p{L}\p{M} '‘’ʻʼ`.-]{1,39}$/u;
const cleanName = (raw: unknown) => { const s = String(raw ?? "").replace(/\s+/g, " ").trim(); return NAME_RE.test(s) ? s : ""; };
async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (s: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
function constEq(a: string, b: string) {
  const x = enc.encode(a), y = enc.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
const randCode = (n: number, abc = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ") =>
  [...crypto.getRandomValues(new Uint8Array(n))].map((x) => abc[x % abc.length]).join("");
const levelOf = (pts: number) => { let l = 1; for (let i = 0; i < LEVELS.length; i++) if (pts >= LEVELS[i]) l = i + 1; return l; };

// ---------- HTTP ----------
const cors = (origin: string): Record<string, string> => ORIGINS.has(origin)
  ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, x-telegram-init-data", "Access-Control-Max-Age": "86400", "Vary": "Origin" }
  : { "Vary": "Origin" };
const json = (body: Row, status = 200, origin = "") =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) } });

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
    if (url.searchParams.has("dz")) return await dzHook(req);
    if (url.searchParams.has("obuna")) return await obunaHook(req);
    if (url.searchParams.has("tick") || url.searchParams.has("setup")) {
      if (!(await isInternal(req))) throw new HttpError(403, "forbidden");
      const result = url.searchParams.has("tick") ? await tick() : url.searchParams.has("face") ? await face(url.searchParams.get("face") === "1") : await setup(url.searchParams.get("setup") === "1");
      const out = dryOut();
      return json({ ...result, ...(out ? { out } : {}) });
    }
    if (apiAt >= 0) return await api(req, parts[apiAt + 1] ?? "", origin);
    return await webhook(req);
  } catch (error) {
    if (error instanceof HttpError) return json({ ok: false, error: error.code }, error.status, origin);
    console.error("sik-lite failed", String(error).slice(0, 200));
    const out = dryOut();
    return json({ ok: false, error: "server", ...(out ? { detail: String(error).slice(0, 300), out } : {}) }, 500, origin);
  }
}

// ---------- Telegram ----------
async function tg(method: string, body: Row, token = TOKEN): Promise<Row> {
  const out = dryOut();
  if (out) { out.push({ method, ...body }); return { ok: true, result: { message_id: out.length } }; }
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
const send = (chatId: number, text: string, extra: Row = {}) =>
  tg("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
const inline = (rows: Row[][]) => ({ reply_markup: { inline_keyboard: rows } });
const cb = (text: string, data: string) => ({ text, callback_data: data });
// A button that opens the Mini App on a given screen: app("…", "#wallet") → …/sik-lite/?go=wallet. The screen travels
// as a query parameter, not as the URL fragment: Telegram writes its own launch data into the fragment.
const appUrl = (go = "") => { const screen = go.replace(/^#/, ""); return screen ? `${APP_URL}?go=${encodeURIComponent(screen)}` : APP_URL; };
const app = (text: string, go = "") => ({ text, web_app: { url: appUrl(go) } });
const answer = (cq: Row, text = "") => tg("answerCallbackQuery", { callback_query_id: cq.id, text });

// ---------- settings and people ----------
let settingsMemo: { at: number; v: Settings } | null = null;
async function settings(): Promise<Settings> {
  if (settingsMemo && Date.now() - settingsMemo.at < 15000) return settingsMemo.v;
  const [{ data }, { data: ob }] = await Promise.all([
    db.from("sik_settings").select("key,value").in("key", SETTING_KEYS),
    db.from("obuna_settings").select("first_som,first_until,first_show,start_som,start_days,start_free,start_way,start_link,one_bot_from,start_look,look_students_from,start_reels,reel_som,operator,enabled,new_window").eq("id", 1).maybeSingle(),
  ]);
  const m: Row = Object.fromEntries((data ?? []).map((r: Row) => [r.key, r.value]));
  const v: Settings = {
    card: { number: String(m.card?.number ?? ""), holder: String(m.card?.holder ?? "") },
    center: { address: String(m.center?.address ?? ""), landmark: String(m.center?.landmark ?? ""), map_url: String(m.center?.map_url ?? "") },
    prices: { price: Number(m.prices?.price) || 99000, course_price: Number(m.prices?.course_price) || 600000 },
    discounts: Array.isArray(m.discounts) ? m.discounts : [],
    first: Number(ob?.first_som) > 0 ? { som: Number(ob.first_som), until: ob.first_until ? String(ob.first_until) : null, show: ob.first_show === true } : null, // until null: no last day, until the owner ends it
    start: ob?.enabled && ob?.new_window && Number(ob?.start_som) > 0 ? { som: Number(ob.start_som), days: Number(ob.start_days) || 30, free: ob.start_free === true } : null,
    way: ob?.start_way === true,
    link: ob?.start_link === true,
    tez: (globalThis as Row).__ONE_BOT === true || (!!ob?.one_bot_from && Date.parse(ob.one_bot_from) <= Date.now()), // __ONE_BOT: only the wrapper of the canary sets it
    reels: ob?.start_reels === true ? Number(ob.reel_som) || 0 : 0,
    look: ob?.start_look === true ? { students: ob.look_students_from ? Date.parse(ob.look_students_from) : 0 } : null,
    operator: /^\w{1,32}$/.test(String(ob?.operator ?? "")) ? String(ob?.operator) : "",
    referral: { inviter_coins: Number(m.referral?.inviter_coins ?? 500), friend_discount: Number(m.referral?.friend_discount ?? 20000) },
    bot: m.bot && typeof m.bot === "object" ? m.bot : {},
  };
  settingsMemo = { at: Date.now(), v };
  return v;
}
async function setSetting(key: string, value: unknown, by: number | null = null) {
  const { error } = await db.from("sik_settings").upsert({ key, value, updated_at: new Date().toISOString(), updated_by: by });
  if (error) throw new HttpError(500, "db");
  settingsMemo = null;
}
let ownersMemo: { at: number; ids: number[] } | null = null;
async function ownerIds(): Promise<number[]> {
  if (ownersMemo && Date.now() - ownersMemo.at < 60000) return ownersMemo.ids;
  const { data } = await db.from("tg_chatlar").select("chat_id").eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false);
  const ids = (data ?? []).map((r: Row) => Number(r.chat_id)).filter((n: number) => Number.isSafeInteger(n) && n > 0);
  ownersMemo = { at: Date.now(), ids };
  return ids;
}
async function roleOf(id: number): Promise<"owner" | "admin" | "teacher" | null> {
  if ((await ownerIds()).includes(id)) return "owner";
  const { data } = await db.from("sik_staff").select("status,role").eq("telegram_id", id).maybeSingle();
  return data?.status === "active" ? (data.role === "admin" ? "admin" : "teacher") : null;
}
async function touchParent(from: Row): Promise<Row> {
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ").slice(0, 80) || null;
  const username = from.username ? String(from.username).slice(0, 64) : null;
  const { data: found } = await db.from("sik_parents").select("*").eq("telegram_id", from.id).maybeSingle();
  if (found) {
    if (found.tg_name !== name || found.username !== username) await db.from("sik_parents").update({ tg_name: name, username }).eq("telegram_id", from.id);
    return { ...found, tg_name: name, username, state_data: found.state_data ?? {} };
  }
  const row = { telegram_id: from.id, tg_name: name, username, state_data: {} };
  const { data } = await db.from("sik_parents").upsert(row, { onConflict: "telegram_id" }).select("*").single();
  return data ?? row;
}
async function saveParent(p: Row, patch: Row) {
  Object.assign(p, patch);
  await db.from("sik_parents").update({ ...patch, updated_at: new Date().toISOString() }).eq("telegram_id", p.telegram_id);
}
async function parentOf(id: number): Promise<Row | null> {
  const { data } = await db.from("sik_parents").select("*").eq("telegram_id", id).maybeSingle();
  return data ?? null;
}
const parentName = (p: Row) => String(p?.parent_name ?? p?.tg_name ?? "").trim() || "Ismsiz";
async function refCodeOf(p: Row): Promise<string> {
  if (p.ref_code) return p.ref_code;
  for (let i = 0; i < 4; i++) {
    const code = randCode(6);
    const { error } = await db.from("sik_parents").update({ ref_code: code }).eq("telegram_id", p.telegram_id).is("ref_code", null);
    if (!error) { const fresh = await parentOf(p.telegram_id); p.ref_code = fresh?.ref_code ?? code; return p.ref_code; }
  }
  return "";
}

// ---------- children, points, coins ----------
const childOpen = (c: Row, now = Date.now()) => c.status === "student" || (c.status === "trial" && !!c.access_until && Date.parse(c.access_until) > now);
// ---------- «Obuna»: paid access (owner, 2026-12-25; SQL functions obuna_*) ----------
// A student without a paid period sees only the payment window once the free time is over. If the database does not
// answer, the child stays in: a failure of ours must not lock a family that has paid.
async function obunaStates(children: string[], legacy: string[] = []): Promise<Record<string, Row>> {
  if (!children.length && !legacy.length) return {};
  const { data, error } = await db.rpc("obuna_states", { p_children: children, p_legacy: legacy });
  if (error) { console.error("obuna states", error.code); return {}; }
  return data ?? {};
}
const obunaClosed = (st: Row | undefined) => st?.open === false;
// Said to a family whose child has just become a student: open now, or open once the month is paid.
const studentLine = async (id: string | null | undefined) => (id && obunaClosed((await obunaStates([id]))[id])
  ? "Oy uchun to‘lov qilingach, Super Ayiq va Tez aytish ochiladi: to‘lov oynasi ilovada." : "Super Ayiq ochiq: har kuni 1 ta tez aytish (30 soniya).");
// The Payme page of an order (the bank cards and the Payme app); the way back is the bot the family came from.
async function obunaPay(child: string | null, legacy: string | null, plan: unknown, tgId: number, back: string) {
  const { data, error } = await db.rpc("obuna_order", { p_child: child, p_legacy: legacy, p_plan: String(plan ?? ""), p_tg: tgId });
  if (error || !data) throw new Error(`obuna order ${error?.code}`);
  if (data.error) throw new HttpError(data.error === "tries" ? 429 : 409, String(data.error));
  const params = `m=${data.merchant};ac.order_id=${data.order};a=${Number(data.som) * 100};l=uz;c=${back}`;
  return { order: data.order, som: Number(data.som), days: Number(data.days), url: `https://checkout.paycom.uz/${btoa(params)}` };
}
async function obunaHook(req: Request): Promise<Response> {
  if (!TOKEN || !constEq(req.headers.get("x-sik-dz") ?? "", await sha256Hex(`sik-dz:${TOKEN}`))) return json({ ok: false, error: "forbidden" }, 403);
  const body = await req.json().catch(() => null);
  const ids = (Array.isArray(body?.legacy) ? body.legacy : [body?.legacy]).map(String).filter((x: string) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 100);
  if (!ids.length) return json({ ok: false, error: "bad" }, 400);
  if (body.plan === undefined) {
    const { data, error } = await db.rpc("obuna_states", { p_children: [], p_legacy: ids });
    return error ? json({ ok: false, error: "db" }, 500) : json({ ok: true, states: data ?? {} });
  }
  const tgId = Number(body.tg);
  if (!Number.isSafeInteger(tgId) || tgId <= 0) return json({ ok: false, error: "bad" }, 400);
  return json({ ok: true, ...(await obunaPay(null, ids[0], body.plan, tgId, "https://t.me/kidscast_bot")) });
}
async function apiObunaOrder(user: Row, body: Row) {
  const c = await ownChild(user, body.child, true);
  const s = await settings();
  return await obunaPay(c.id, null, body.plan, user.id, `https://t.me/${s.bot.username ?? "SuperIntellektBot"}`);
}
async function apiObunaState(user: Row, body: Row) {
  const c = await ownChild(user, body.child, true);
  const st = (await obunaStates([c.id]))[c.id] ?? null;
  // a paid online month: the child is on a trial, outside the rules above, and the window waits for this answer
  const { data: now } = st?.phase === "off" ? await db.from("sik_children").select("status,online_until").eq("id", c.id).maybeSingle() : { data: null };
  if (now?.status === "trial" && now.online_until && Date.parse(now.online_until) > Date.now()) {
    if (await liveBookingOf(c.id)) { // a seat chosen before the payment becomes his at once, not at the next round
      const p = await parentOf(user.id), cfg = await settings();
      const used = p ? await useBalance(p, cfg) : null;
      if (p && used?.paid.length) await balanceNews(p, used, cfg);
    }
    return { obuna: { phase: "paid", open: true, until: now.online_until, start: true } };
  }
  return { obuna: st };
}
// Staff: who is paid up to when.
async function apiObunaList() {
  const [{ data, error }, { data: set }] = await Promise.all([db.rpc("obuna_list", {}), db.from("obuna_settings").select("enabled,free_until,free_rule,plans,defer_days,operator").eq("id", 1).maybeSingle()]);
  if (error) throw new Error(`obuna list ${error.code}`);
  return { people: data ?? [], settings: set };
}
const obunaWho = (body: Row) => {
  const uuid = (v: unknown) => (/^[0-9a-f-]{36}$/.test(String(v ?? "")) ? String(v) : null);
  const child = uuid(body.child), legacy = uuid(body.legacy);
  if (!child && !legacy) throw new HttpError(400, "child");
  return { p_child: child, p_legacy: legacy };
};
// The operator's deferral: opens the family's children for some days, once per family; then the full price is due.
async function apiObunaDefer(user: Row, body: Row) {
  const who = obunaWho(body);
  if (!dryOut()) {
    const { data, error } = await db.rpc("obuna_defer", { ...who, p_by: user.id });
    if (error || !data) throw new Error(`obuna defer ${error?.code}`);
    if (data.error) throw new HttpError(409, String(data.error));
  }
  return await apiObunaList();
}
// Opens a child at once for money already taken in cash or on the card, also at a price of the operator's own (free only by the owner).
async function apiObunaGrant(user: Row, body: Row, role: string | null) {
  const who = obunaWho(body), days = intIn(body.days, 1, 90), source = ["cash", "card", "gift"].includes(body.source) ? body.source : null;
  const som = source === "gift" ? 0 : intIn(body.som, 1000, 10_000_000);
  if (!days) throw new HttpError(400, "days");
  if (!source || (!som && source !== "gift")) throw new HttpError(400, "som");
  if (source === "gift" && role !== "owner") throw new HttpError(403, "owner_only");
  if (dryOut()) return {};
  const { error } = await db.rpc("obuna_open", { ...who, p_plan: "qolda", p_days: days, p_amount: som, p_source: source, p_order: null, p_by: user.id, p_note: null });
  if (error) throw new HttpError(409, "child");
  return await apiObunaList();
}
async function apiObunaUndo(body: Row) {
  const id = intIn(body.id, 1, Number.MAX_SAFE_INTEGER);
  const { data: o } = id ? await db.from("obuna_periods").select("source").eq("id", id).maybeSingle() : { data: null };
  if (!o || o.source === "payme") throw new HttpError(409, "status"); // money that came through Payme is returned in Payme
  if (!dryOut()) { const { error } = await db.rpc("obuna_cancel", { p_period: id }); if (error) throw new Error(`obuna undo ${error.code}`); }
  return await apiObunaList();
}
async function childrenOf(parentId: number): Promise<Row[]> {
  const { data } = await db.from("sik_children").select("*").eq("parent_id", parentId).neq("status", "left").order("created_at");
  return data ?? [];
}
// «Bitta bot» (owner, 2026-12-28): a student of Tez aytish may have several accounts (sik_legacy_students.links), a child
// here has one (parent_id). Since one_bot_from every linked account sees the same child, with the same bear, points and
// payment; the child, its money and the bot's messages stay with parent_id. _by: who the child belongs to.
async function linkedTo(tgId: number): Promise<Row[]> {
  const ask = () => db.from("sik_legacy_students").select("legacy_id,name,child_id,parent_id,links").eq("active", true).not("child_id", "is", null).limit(10);
  const [a, b] = await Promise.all([ask().eq("parent_id", tgId), ask().contains("links", JSON.stringify([{ telegram_id: tgId }]))]);
  if (a.error || b.error) console.error("legacy links", (a.error ?? b.error).code);
  return [...new Map([...(a.data ?? []), ...(b.data ?? [])].map((l: Row) => [l.legacy_id, l])).values()];
}
async function kidsFor(tgId: number, s?: Settings): Promise<Row[]> {
  const kids = await childrenOf(tgId);
  if (!(s ?? await settings()).tez || await roleOf(tgId)) return kids;
  const links = await linkedTo(tgId), own = new Set(kids.map((c) => String(c.id)));
  const more = links.filter((l) => !own.has(String(l.child_id)));
  for (const c of kids) { const l = links.find((x) => String(x.child_id) === String(c.id)); if (l) c._tez = l.legacy_id; }
  if (!more.length) return kids;
  const { data } = await db.from("sik_children").select("*").in("id", more.map((l) => l.child_id)).neq("status", "left");
  const shared = (data ?? []).map((c: Row): Row => ({ ...c, _by: Number(c.parent_id), _tez: more.find((l) => String(l.child_id) === String(c.id))?.legacy_id }));
  return [...shared, ...kids]; // the student first: the page opens on him, not on a second «new» child of the same family
}
// Whose so'm the wallet shows: a second account of a student's family sees the student's.
const payerOf = (tgId: number, kids: Row[]) => (kids[0]?._by && !kids.some((k) => !k._by && k.status !== "new") ? Number(kids[0]._by) : tgId);
async function childById(id: string): Promise<Row | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const { data } = await db.from("sik_children").select("*").eq("id", id).maybeSingle();
  return data ?? null;
}
async function newChild(parentId: number, name: string, age: number): Promise<Row> {
  const { data, error } = await db.from("sik_children").insert({ parent_id: parentId, name, age }).select("*").single();
  if (error || !data) throw new Error(`child insert ${error?.code}`);
  return data;
}
// Opens Lite for a child until the given moment (never shortens it; a student stays a student).
async function openTrial(child: Row, until: number) {
  if (child.status === "student") return;
  const cur = child.access_until ? Date.parse(child.access_until) : 0;
  const patch = { status: "trial", access_until: iso(Math.max(cur, until)), updated_at: new Date().toISOString() };
  await db.from("sik_children").update(patch).eq("id", child.id);
  Object.assign(child, patch);
  await award(child.id, "welcome", WELCOME_POINTS, "welcome", "Xush kelibsiz");
}
async function award(childId: string, kind: string, points: number, ref: string, note = "", by: number | null = null): Promise<boolean> {
  if (dryOut()) return true;
  const { error } = await db.from("sik_points").insert({ child_id: childId, kind, points, ref, note: note.slice(0, 120), created_by: by });
  if (error && error.code !== "23505") console.error("points insert", error.code);
  return !error;
}
// ---------- the bell, the so'm balance, receipts ----------
// A notice in the parent's bell (the Mini App); the Telegram message, if any, is sent by the caller.
async function notice(parentId: number, kind: string, title: string, body = "", data: Row = {}, childId: string | null = null) {
  const out = dryOut();
  if (out) { out.push({ method: "notice", parent_id: parentId, kind, title, body }); return; }
  const { error } = await db.from("sik_notices").insert({ parent_id: parentId, child_id: childId, kind, title: title.slice(0, 120), body: body.slice(0, 600) || null, data });
  if (error) console.error("notice failed", error.code);
}
async function moneyBalance(parentId: number): Promise<number> {
  const { data, error } = await db.rpc("sik_money_balance", { p_parent: parentId });
  if (error) throw new Error(`balance ${error.code}`);
  return Number(data) || 0;
}
// One line of the family's so'm ledger; false when a line with that ref exists already.
async function moneyLine(row: Row): Promise<boolean> {
  if (dryOut()) return true;
  const { error } = await db.from("sik_money").insert(row);
  if (error && error.code !== "23505") throw new Error(`money ${error.code}`);
  return !error;
}
type Receipt = { id: string; number: number; code: string; view: Row };
const kvNo = (n: number) => String(n).padStart(6, "0");
// An official receipt in the academy's Kvitansiya book (the same numbering and verification code as the Kvitansiya
// app), and what the Mini App shows of it. null when the book refuses it (the payment itself still counts).
async function kvReceipt(o: { payer: string; child: string; phone: string | null; trial: boolean; amount: number; method: "Karta" | "Naqd"; paidAt: string }): Promise<Receipt | null> {
  const name = (s: string, fallback: string) => (s && s.trim().length >= 2 ? s.trim().slice(0, 160) : fallback);
  const payer = name(o.payer, "Ota-ona"), child = name(o.child, "Farzand");
  const view = (number: number, code: string) => ({ no: kvNo(number), code, url: KV_VERIFY + code, paid_at: o.paidAt, payer, child, purpose: o.trial ? KV_TRIAL : KV_PREPAY, amount: o.amount, method: o.method, footer: KV_FOOTER });
  if (dryOut()) return { id: "dry", number: 0, code: "DRYRUN0000", view: view(0, "DRYRUN0000") };
  const { data, error } = await db.rpc("sik_kv_receipt", {
    p_payer_name: payer, p_child_name: child, p_phone: o.phone && o.phone.length >= 7 ? o.phone : null,
    p_purpose: o.trial ? KV_TRIAL : KV_OTHER, p_purpose_other: o.trial ? null : KV_PREPAY, p_amount: o.amount, p_method: o.method, p_paid_at: o.paidAt,
  });
  const r = Array.isArray(data) ? data[0] : data;
  if (error || !r) { console.error("receipt failed", error?.code); return null; }
  return { id: String(r.receipt_id), number: Number(r.receipt_number), code: String(r.receipt_code), view: view(Number(r.receipt_number), String(r.receipt_code)) };
}
const realReceiptId = (r: Receipt | null) => (r && r.id !== "dry" ? r.id : null);
const receiptOut = (k: Row) => ({
  no: kvNo(k.number), code: k.code, url: KV_VERIFY + k.code, paid_at: k.paid_at, payer: k.payer_name, child: k.child_name,
  purpose: k.purpose === KV_OTHER ? k.purpose_other : k.purpose, amount: Number(k.amount), method: k.method, status: k.status, footer: KV_FOOTER,
});
// The family's so'm statement, newest first, with the receipt of each payment.
async function moneyLines(parentId: number, n = 50) {
  const { data } = await db.from("sik_money").select("id,kind,amount,note,child_id,receipt_id,created_at").eq("parent_id", parentId).order("created_at", { ascending: false }).limit(n);
  const rids = [...new Set((data ?? []).map((r: Row) => r.receipt_id).filter(Boolean))];
  const { data: rs } = rids.length ? await db.from("kv_receipts").select("id,number,code,paid_at,payer_name,child_name,purpose,purpose_other,amount,method,status").in("id", rids) : { data: [] };
  const byId = new Map<string, Row>((rs ?? []).map((r: Row) => [String(r.id), r]));
  return (data ?? []).map((r: Row) => {
    const k = r.receipt_id ? byId.get(String(r.receipt_id)) : null;
    return { kind: r.kind, amount: Number(r.amount), note: r.note, at: r.created_at, child_id: r.child_id, receipt: k ? receiptOut(k) : null };
  });
}

// Ledger sums come from the database (PostgREST returns at most 1000 rows per request).
type Totals = { points: number; period: number; coins: number };
async function totals(ids: string[], since = leagueStart(true)): Promise<Record<string, Totals>> {
  if (!ids.length) return {};
  const { data, error } = await db.rpc("sik_totals", { p_ids: ids, p_since: since });
  if (error) throw new Error(`totals ${error.code}`);
  return Object.fromEntries((data ?? []).map((r: Row) => [r.child_id, { points: Number(r.points) || 0, period: Number(r.period_points) || 0, coins: Number(r.coins) || 0 }]));
}
const pointsOf = async (id: string) => (await totals([id]))[id]?.points ?? 0;
const coinsOf = async (id: string) => (await totals([id]))[id]?.coins ?? 0;
async function streakOf(childId: string, today = tday()): Promise<number> {
  const { data } = await db.from("sik_dz").select("day").eq("child_id", childId).order("day", { ascending: false }).limit(120);
  const days = new Set((data ?? []).map((r: Row) => String(r.day)));
  let n = 0, t = Date.parse(today + "T00:00:00Z");
  while (days.has(new Date(t).toISOString().slice(0, 10))) { n++; t -= 86400000; }
  return n;
}
// Rating: students compete over the Tashkent month (the top one gets the 100 000 prize), trial children over the week.
function leagueStart(student: boolean, now = Date.now()): string {
  const d = loc(now);
  if (student) return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - TZ_MS);
  const back = (d.getUTCDay() + 6) % 7;
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back) - TZ_MS);
}
// The rating board from the database: the top places plus the given child's own place.
type Place = { place: number; id: string; name: string; points: number };
async function board(student: boolean, o: { child?: string | null; top?: number; since?: string; until?: string | null } = {}, now = Date.now()): Promise<Place[]> {
  const { data, error } = await db.rpc("sik_rating", {
    p_student: student, p_since: o.since ?? leagueStart(student, now), p_until: o.until ?? null, p_child: o.child ?? null, p_top: o.top ?? 10,
  });
  if (error) throw new Error(`rating ${error.code}`);
  return (data ?? []).map((r: Row) => ({ place: Number(r.place), id: String(r.child_id), name: String(r.name ?? ""), points: Number(r.points) || 0 }));
}
const prevMonth = (now = Date.now()) => {
  const until = leagueStart(true, now), since = leagueStart(true, Date.parse(until) - 86400000), d = loc(since);
  return { since, until, label: MONTHS[d.getUTCMonth()], key: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}` };
};
async function childView(c: Row, s: Settings, now = Date.now(), obuna?: Row) {
  const student = c.status === "student";
  const [t, streak, dzToday, mine] = await Promise.all([
    totals([c.id], leagueStart(true, now)), streakOf(c.id, tday(now)),
    db.from("sik_dz").select("stars,points").eq("child_id", c.id).eq("day", tday(now)).maybeSingle().then((r: Row) => r.data),
    board(student, { child: c.id, top: 0 }, now),
  ]);
  const { points, period, coins } = t[c.id] ?? { points: 0, period: 0, coins: 0 };
  const level = levelOf(points);
  const discount = Math.min(Math.max(0, coins) * COIN_SOM, Math.round(s.prices.course_price * DISCOUNT_MAX_PCT / 100));
  return {
    id: c.id, name: c.name, age: c.age, bear: c.bear_name, status: c.status, open: childOpen(c, now) && !obunaClosed(obuna), obuna: obuna ?? null, access_until: c.access_until,
    online_until: c.status === "trial" ? c.online_until ?? null : null,
    points, level, level_name: LEVEL_NAMES[level - 1], next: LEVELS[level] ?? null, prev: LEVELS[level - 1],
    streak, dz_today: dzToday ? { stars: dzToday.stars, points: dzToday.points } : null,
    month_points: period, b2b_points: B2B_POINTS,
    coins, coins_som: coins * COIN_SOM, discount, rank: mine[0]?.place ?? null, league: student ? "month" : "week",
  };
}

// ---------- lessons and bookings ----------
async function lessonsById(ids: unknown[]): Promise<Record<string, Row>> {
  const uniq = [...new Set(ids.filter(Boolean).map(String))];
  if (!uniq.length) return {};
  const { data } = await db.from("sik_lessons").select("*").in("id", uniq);
  return Object.fromEntries((data ?? []).map((l: Row) => [l.id, l]));
}
const holds = (b: Row, now: number) => b.status !== "pending_payment" || (!!b.hold_until && Date.parse(b.hold_until) > now);
async function seatsTaken(ids: string[]): Promise<Record<string, number>> {
  if (!ids.length) return {};
  const { data } = await db.from("sik_bookings").select("lesson_id,status,hold_until").in("lesson_id", ids).in("status", LIVE);
  const now = Date.now(), out: Record<string, number> = {};
  for (const b of data ?? []) if (holds(b, now)) out[b.lesson_id] = (out[b.lesson_id] ?? 0) + 1;
  return out;
}
async function openLessons(exceptId: string | null = null): Promise<Row[]> {
  const { data } = await db.from("sik_lessons").select("*").eq("status", "open").gt("starts_at", iso(Date.now() + BOOK_BEFORE_MIN * 60000)).order("starts_at").limit(15);
  const lessons = (data ?? []).filter((l: Row) => l.id !== exceptId);
  const taken = await seatsTaken(lessons.map((l: Row) => l.id));
  return lessons.map((l: Row) => ({ ...l, free: l.seats - (taken[l.id] ?? 0) })).filter((l: Row) => l.free > 0).slice(0, 8);
}
async function parentBookings(id: number): Promise<Row[]> {
  const { data } = await db.from("sik_bookings").select("*").eq("parent_id", id).neq("status", "cancelled").order("created_at", { ascending: false }).limit(10);
  const lessons = await lessonsById((data ?? []).map((b: Row) => b.lesson_id));
  return (data ?? []).map((b: Row) => ({ ...b, lesson: lessons[b.lesson_id] ?? null }));
}
async function bookingByCode(code: string, parentId: number | null = null): Promise<Row | null> {
  if (!/^[A-Z0-9]{5}$/.test(code)) return null;
  let q = db.from("sik_bookings").select("*").eq("code", code);
  if (parentId !== null) q = q.eq("parent_id", parentId);
  const { data } = await q.maybeSingle();
  if (!data) return null;
  return { ...data, lesson: (await lessonsById([data.lesson_id]))[data.lesson_id] ?? null };
}
// A child's booking that still holds a seat in a lesson that has not ended (one trial per child at a time).
async function liveBookingOf(childId: string): Promise<Row | null> {
  const { data } = await db.from("sik_bookings").select("*").eq("child_id", childId).in("status", ["pending_payment", "check_sent", "paid"]).order("created_at", { ascending: false }).limit(5);
  const now = Date.now();
  const list = (data ?? []).filter((b: Row) => holds(b, now));
  if (!list.length) return null;
  const lessons = await lessonsById(list.map((b: Row) => b.lesson_id));
  return list.map((b: Row) => ({ ...b, lesson: lessons[b.lesson_id] ?? null })).find((b: Row) => !b.lesson || lessonEnd(b.lesson) > now) ?? null;
}
function canMove(b: Row, now = Date.now()) {
  if (!["pending_payment", "check_sent", "paid"].includes(b.status) || !b.lesson) return false;
  if (Date.parse(b.lesson.starts_at) - now < MOVE_BEFORE_MIN * 60000) return false;
  return b.status !== "paid" || (b.reschedules ?? 0) < 1;
}
async function createBooking(row: Row): Promise<Row> {
  for (let i = 0; i < 4; i++) {
    const { data, error } = await db.from("sik_bookings").insert({ ...row, code: randCode(5) }).select("*").single();
    if (!error && data) return data;
    if (error?.code !== "23505") throw new Error(`booking insert ${error?.code}`);
  }
  throw new Error("booking code");
}
async function claim(id: string, kind: string) {
  if (dryOut()) return true;
  const { error } = await db.from("sik_sent").insert({ booking_id: id, kind });
  return !error;
}
async function claimChild(id: string, kind: string) {
  if (dryOut()) return true;
  const { error } = await db.from("sik_child_sent").insert({ child_id: id, kind });
  return !error;
}
// How long the trial's money counts toward the first month: 48 hours after the lesson, and while the lower first month
// of obuna_settings runs (owner, 2026-12-25: 201 000 instead of 381 000), until its end.
// The first month's price runs without a last day: the 99 000 then counts at any time, not only for 48 hours.
// With a last day (owner, 2026-12-28: until 31 December) it is the same for who paid the 99 000 in time: b.first_kept, put
// on the bookings by markKept. When the question fails nobody loses his price or his money: the answer is «in time».
const noLastDay = (s: Settings, b: Row | null = null) => !!s.first && (!s.first.until || b?.first_kept === true);
// Paid after that last day: the 99 000 is the price of the online month and the demo lesson only, it is not taken off the
// course (owner, 2026-12-28: «Не вычитать»), so nothing the family reads may promise it. b must have been through markKept.
const offerOver = (s: Settings, now = Date.now()) => !!s.first?.until && Date.parse(s.first.until) <= now;
const ownPrice = (s: Settings, b: Row, now = Date.now()) => offerOver(s, now) && b.first_kept !== true;
async function markKept(bs: Row[], s: Settings): Promise<Row[]> {
  const ids = [...new Set(bs.filter((b) => b.child_id).map((b) => String(b.child_id)))];
  if (!s.first?.until || !ids.length) return bs;
  const { data, error } = await db.rpc("obuna_first_kept_of", { p_children: ids });
  if (error) console.error("first kept failed", error.code);
  const kept = new Set((data ?? []).map((x: unknown) => String(x)));
  for (const b of bs) b.first_kept = !!b.child_id && (!!error || kept.has(String(b.child_id)));
  return bs;
}
async function creditEnd(until: number): Promise<string> {
  const { first } = await settings();
  return iso(first?.until && Date.parse(first.until) > Date.now() ? Math.max(until, Date.parse(first.until)) : until);
}
// The end of what a paid trial lesson opens; a paid online month (sik_children.online_until) is longer and stays whole.
const accessEnd = (until: number, c: Row | null) => Math.max(until, c?.online_until ? Date.parse(c.online_until) || 0 : 0);
// A booking became paid: Lite opens for its child until the lesson end + 48 h, and a friend's invitation pays off.
// The price paid for it stays on the family's so'm balance until then and pays for the first month, or for the trial.
async function bookingPaid(b: Row, l: Row | null, by: number | null, amount: number | null = null, paymentId: string | null = null) {
  const until = l ? lessonEnd(l) + AFTER_MS : Date.now() + AFTER_MS;
  const child = b.child_id ? await childById(b.child_id) : null;
  const patch = {
    status: "paid", paid_at: new Date().toISOString(), confirmed_by: by, access_until: iso(accessEnd(until, child)), credit_until: await creditEnd(until), updated_at: new Date().toISOString(),
    ...(amount ? { paid_amount: amount } : {}), ...(paymentId ? { payment_id: paymentId } : {}),
  };
  await db.from("sik_bookings").update(patch).eq("id", b.id);
  Object.assign(b, patch);
  if (child) await openTrial(child, until);
  await rewardReferral(b.parent_id);
}

// ---------- the trial paid before a lesson day (owner, 2026-11-29) ----------
// Parents pay the trial at the center or with «To‘ldirish» even when no lesson day exists yet; that money waits on the
// so'm balance. A paid trial holds its price there until it is spent (48 h after the lesson) or goes to the course; a
// child whom a payment opened before choosing a day holds the price too, so that his lesson day is paid from it later.
async function trialHolds(parentId: number, price: number, kids: Row[]): Promise<{ held: number; open: Map<string, number> }> {
  const { data: bs } = await db.from("sik_bookings").select("id,child_id,status,paid_amount").eq("parent_id", parentId).in("status", PAID);
  const live = (bs ?? []).filter((b: Row) => b.status !== "converted" && Number(b.paid_amount) > 0);
  const { data: spent } = live.length ? await db.from("sik_money").select("ref").in("ref", live.map((b: Row) => `trial:${b.id}`)) : { data: [] };
  const gone = new Set((spent ?? []).map((r: Row) => r.ref));
  let held = live.filter((b: Row) => !gone.has(`trial:${b.id}`)).reduce((a: number, b: Row) => a + Number(b.paid_amount), 0);
  const booked = new Set((bs ?? []).map((b: Row) => String(b.child_id)));
  const open = new Map<string, number>();
  for (const c of kids) if (c.status === "trial" && !booked.has(c.id)) { open.set(c.id, price); held += price; }
  return { held, open };
}
// The owner's rule: the trial's money opens Super Ayiq at once. The family's free money first pays the seats held for
// its children (the lesson counts as paid, as after a check), then opens Super Ayiq for 48 hours for each child who
// never had it and has no lesson day yet. A child opened that way gets his lesson day paid from his own price.
async function useBalance(p: Row, s: Settings): Promise<{ paid: Row[]; opened: Row[]; lessons: Record<string, Row>; balance: number }> {
  const id = Number(p.telegram_id), now = Date.now();
  const dry = !!dryOut(); // a dry run only tells what it would do: real families are read, nothing is written
  const price = await priceFor(p, s);
  const kids = await childrenOf(id);
  const [balance, h] = await Promise.all([moneyBalance(id), trialHolds(id, price, kids)]);
  const paid: Row[] = [], opened: Row[] = [];
  if (!(price > 0)) return { paid, opened, lessons: {}, balance };
  let free = balance - h.held;
  const { data: seats } = await db.from("sik_bookings").select("*").eq("parent_id", id).eq("status", "pending_payment").order("created_at");
  const held = (seats ?? []).filter((b: Row) => holds(b, now));
  const lessons = await lessonsById(held.map((b: Row) => b.lesson_id));
  for (const b of held) {
    const own = h.open.get(String(b.child_id)) ?? 0;
    if (own < price && free < price - own) continue;
    if (!dry) {
      const { data: got } = await db.from("sik_bookings").update({ status: "paid", hold_until: null, updated_at: iso(now) }).eq("id", b.id).eq("status", "pending_payment").select("id");
      if (!got?.length) continue;
    }
    free -= Math.max(0, price - own);
    h.open.delete(String(b.child_id));
    const l = lessons[b.lesson_id] ?? null;
    if (dry) Object.assign(b, { status: "paid", paid_amount: price, access_until: iso((l ? lessonEnd(l) : now) + AFTER_MS) });
    else { await bookingPaid(b, l, null, price); await crmBooking(b, p, l); }
    paid.push(b);
  }
  for (const c of kids) {
    if (free < price) break;
    if (c.status !== "new" || paid.some((b) => b.child_id === c.id) || await liveBookingOf(c.id)) continue;
    const until = now + OPEN_PAID_MS;
    if (dry) Object.assign(c, { status: "trial", access_until: iso(until) });
    else {
      const { data: got } = await db.from("sik_children").update({ status: "trial", access_until: iso(until), updated_at: iso(now) }).eq("id", c.id).eq("status", "new").select("id");
      if (!got?.length) continue;
      await openTrial(c, until);
    }
    free -= price;
    opened.push(c);
  }
  if (opened.length && !dry) await crmProspect(p, "To‘lagan — dars kunini tanlamagan");
  return { paid, opened, lessons, balance };
}
// What the family hears when its money paid a lesson day or woke Super Ayiq (head = the payment lines, if any).
async function balanceNews(p: Row, r: { paid: Row[]; opened: Row[]; lessons: Record<string, Row> }, s: Settings, head: string[] = []) {
  const lines = [...head];
  const anyDay = r.opened.length > 0 && (await openLessons()).length > 0;
  if (r.paid.length) {
    if (lines.length) lines.push("");
    lines.push("📅 <b>Sinov darsi balansdan to‘landi:</b>");
    for (const b of r.paid) { const l = r.lessons[b.lesson_id]; lines.push(`👦 ${esc(b.child_name)} — ${l ? fmtWhen(l.starts_at) : "dars kuni keyinroq aytiladi"}`); }
    lines.push(...centerLines(s));
    if (!r.opened.length && r.paid[0].access_until) lines.push("", `🐻 Super Ayiq ${fmtWhen(r.paid[0].access_until)} gacha ochiq: har kuni 1 ta tez aytish.`);
    for (const b of r.paid) { const l = r.lessons[b.lesson_id]; await notice(p.telegram_id, "lesson", "Sinov darsi balansdan to‘landi", `${b.child_name}${l ? ` — ${fmtWhen(l.starts_at)}` : ""}`, {}, b.child_id ?? null); }
  }
  if (r.opened.length) {
    if (lines.length) lines.push("");
    const until = r.opened[0].access_until;
    lines.push(`🐻 <b>Super Ayiq uyg‘ondi!</b> ${r.opened.map((c) => esc(c.name)).join(", ")} — har kuni 1 ta tez aytish, ayiqcha o‘sadi.`, `Ilova ${fmtWhen(until)} gacha ochiq.`);
    lines.push("", anyDay ? "📅 Endi sinov darsi kunini tanlang — to‘lov balansingizdan olinadi." : "📅 Sinov darsi kunlari qo‘shilishi bilan shu yerga xabar beramiz.");
    for (const c of r.opened) await notice(p.telegram_id, "open", "Super Ayiq uyg‘ondi", `${c.name}: ${fmtWhen(until)} gacha ochiq · har kuni 1 ta tez aytish`, {}, c.id);
  }
  if (!lines.length) return;
  await send(p.telegram_id, lines.join("\n"), inline([[app("🐻 Super Ayiq’ni ochish")], ...(anyDay ? [[app("📅 Kunni tanlash", "#book")]] : [])]));
}

// ---------- offer ----------
// After a trial (b is a booking) the first month has the price of obuna_settings.first_som until its date, if it has one (owner,
// 2026-12-25: 300 000, less the 99 000 paid, without a last day), and afterwards for who paid in time. When its date has passed,
// everybody else has the full course price (owner, 2026-12-28); without such an offer, the course price with the season discount.
function offer(s: Settings, b: Row, now = Date.now()) {
  const first = b.id && s.first && s.first.som < s.prices.course_price && (noLastDay(s, b) || Date.parse(s.first.until!) > now) ? s.first : null, open = !!first && noLastDay(s, b);
  const d = first || (b.id && s.first?.until) ? null : s.discounts.filter((x) => Date.parse(x.until) > now).sort((a, z) => Date.parse(a.until) - Date.parse(z.until))[0] ?? null;
  const after = first ? first.som : Math.round(s.prices.course_price * (100 - (d ? Math.max(0, Math.min(90, Number(d.pct) || 0)) : 0)) / 100);
  const pct = Math.round(100 - after * 100 / s.prices.course_price);
  const creditOk = b.status !== "converted" && PAID.includes(b.status) && !(b.id && ownPrice(s, b, now)) && (open || (!!b.credit_until && Date.parse(b.credit_until) > now)); // without a last day the 99 000 counts at any time
  const credit = creditOk ? s.prices.price : 0;
  const until = creditOk && !open ? iso(Math.min(Date.parse(b.credit_until), first?.until ? Date.parse(first.until) - 60000 : Infinity)) : null;
  return { course: s.prices.course_price, pct, season: d?.name ?? null, after, credit, final: Math.max(0, after - credit), until, first: first?.until && !open ? iso(Date.parse(first.until) - 60000) : null };
}
function offerText(o: ReturnType<typeof offer>) {
  const lines = ["🎁 <b>Asosiy kurs</b> — oyiga 8 dars (haftada 2 marta, 90 daqiqa):"];
  lines.push(o.pct ? `${sum(o.course)} → ${sum(o.after)} so‘m (−${o.pct}%${o.season ? `, «${esc(o.season)}» mavsumi` : ""})` : `${sum(o.course)} so‘m`);
  if (o.first && !o.until) lines.push(`⏳ Bu narx ${fmtShort(o.first)} gacha`);
  if (o.credit) {
    lines.push(`Sinov uchun to‘langan ${sum(o.credit)} so‘m hisobga olinadi → <b>1-oy ${sum(o.final)} so‘m</b>`);
    if (o.until) lines.push(`⏳ Taklif ${fmtWhen(o.until)} gacha amal qiladi`);
  }
  return lines.join("\n");
}
function centerLines(s: Settings) {
  const out: string[] = [];
  if (s.center.address) out.push(`📍 Manzil: ${esc(s.center.address)}`);
  if (s.center.landmark) out.push(`🧭 Mo‘ljal: ${esc(s.center.landmark)}`);
  if (/^https:\/\/\S+$/.test(s.center.map_url)) out.push(`🗺 <a href="${esc(s.center.map_url)}">Xaritada ochish</a>`);
  return out;
}

// ---------- CRM, operators, owner alerts ----------
const CRM_HOLAT: Record<string, string> = {
  pending_payment: "To‘lov kutilmoqda", check_sent: "Chek yuborildi", paid: "To‘langan", attended: "Darsga keldi",
  no_show: "Darsga kelmadi", converted: "O‘quvchi (asosiy kurs)", expired: "Bron muddati o‘tdi", cancelled: "Bekor qilindi",
};
async function crmPut(externalId: string, patch: Row) {
  if (dryOut()) return;
  const { error } = await db.rpc("sik_crm_put", { p_external_id: externalId, p_patch: patch });
  if (error) console.error("crm put failed", error.code);
}
async function crmBooking(b: Row, p: Row, l: Row | null) {
  const s = await settings();
  const r = b.report?.ratings;
  await crmPut(`sik:${b.id}`, {
    "Ota-ona ismi": parentName(p), "Telefon": p.phone ?? "", "Farzand": b.child_name, "Yoshi": String(b.child_age),
    "Dars": l ? fmtShort(l.starts_at) : "",
    "Holat": b.status !== "converted" && b.want_main_at ? "Asosiy kursga yozilmoqchi" : CRM_HOLAT[b.status] ?? b.status,
    "To‘lov": b.paid_at ? `${sum(s.prices.price)} so‘m · ${fmtShort(b.paid_at)}` : "",
    "Manba": b.source ?? "", "Natija": r ? `Nutq ${r.nutq}/5 · Kamera ${r.kamera}/5 · Matematika ${r.matematika}/5` : "",
    "Kod": b.code, "Telegram": p.username ? `@${p.username}` : String(p.telegram_id), created_time: b.created_at,
  });
}
async function crmProspect(p: Row, holat = "Anketa to‘ldirilmoqda") {
  await crmPut(`sikp:${p.telegram_id}`, {
    "Ota-ona ismi": parentName(p), "Telefon": p.phone ?? "", "Holat": holat, "Manba": p.source ?? "",
    "Telegram": p.username ? `@${p.username}` : String(p.telegram_id), created_time: new Date().toISOString(),
  });
}
async function toOperators(key: string, p: Row, form: string) {
  const out = dryOut();
  if (out) { out.push({ method: "operator_notifications", dedupe_key: key, form }); return; }
  const { error } = await db.from("operator_notifications").upsert(
    { dedupe_key: key, kind: "lead", payload: { name: parentName(p), phone: p.phone ?? "", form: form.slice(0, 160), repeat: false, at: new Date().toISOString() } },
    { onConflict: "dedupe_key", ignoreDuplicates: true },
  );
  if (error) console.error("operator queue failed", error.code);
}
async function ownersAlert(text: string, onceKey: string | null) {
  if (onceKey && !dryOut()) {
    const { error } = await db.from("sik_settings").insert({ key: `alert:${onceKey}`, value: { at: new Date().toISOString() } });
    if (error) return;
  }
  const { data: people } = await db.from("tg_chatlar").select("chat_id,rol").in("rol", ["owner", "admin"]).eq("tasdiqlangan", true).eq("bloklangan", false);
  const { data: ops } = await db.from("skript_operatorlar").select("chat_id").eq("holat", "faol");
  const operators = new Set((ops ?? []).map((r: Row) => Number(r.chat_id)));
  for (const person of people ?? []) {
    if (person.rol !== "owner" && operators.has(Number(person.chat_id))) continue;
    await tg("sendMessage", { chat_id: person.chat_id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }, TEACHNOVA);
  }
}

// ---------- referrals ----------
async function noteReferral(p: Row, code: string) {
  if (p.referred_by || !/^[A-Z0-9]{6}$/.test(code)) return;
  const { count } = await db.from("sik_bookings").select("id", { count: "exact", head: true }).eq("parent_id", p.telegram_id);
  if (count) return;
  const { data: inviter } = await db.from("sik_parents").select("telegram_id").eq("ref_code", code).maybeSingle();
  if (!inviter || Number(inviter.telegram_id) === Number(p.telegram_id)) return;
  await saveParent(p, { referred_by: inviter.telegram_id });
  await db.from("sik_referrals").upsert({ invitee: p.telegram_id, inviter: inviter.telegram_id }, { onConflict: "invitee", ignoreDuplicates: true });
}
async function rewardReferral(inviteeId: number) {
  const { data: r } = await db.from("sik_referrals").select("*").eq("invitee", inviteeId).maybeSingle();
  if (!r || r.rewarded_at) return;
  const kids = await childrenOf(r.inviter);
  const target = kids.find((c) => childOpen(c)) ?? kids[0];
  const s = await settings();
  const at = new Date().toISOString();
  await db.from("sik_referrals").update({ paid_at: r.paid_at ?? at, ...(target ? { rewarded_at: at } : {}) }).eq("invitee", inviteeId);
  if (!target || !s.referral.inviter_coins) return;
  const { error } = dryOut() ? { error: null } : await db.from("sik_coins").insert({ child_id: target.id, kind: "referral", amount: s.referral.inviter_coins, note: "Do‘st taklifi", ref: `ref:${inviteeId}` });
  if (error) return;
  await send(r.inviter, `🎁 Do‘stingiz to‘lov qildi — <b>${esc(target.name)}</b> hamyoniga <b>+${s.referral.inviter_coins} tanga</b> (${sum(s.referral.inviter_coins * COIN_SOM)} so‘m)!`, inline([[app("🐻 Hamyonni ochish", "#wallet")]]));
  await notice(r.inviter, "coins", `+${s.referral.inviter_coins} tanga`, `Do‘st taklifi: ${target.name} hamyoniga`, {}, target.id);
}
// The online month for this parent (the same rule as SQL obuna_start_plan).
const startPrice = (p: Row | null, s: Settings) => Math.max(1000, (s.start?.som ?? 0) - (p?.referred_by ? s.referral.friend_discount : 0));
async function priceFor(p: Row, s: Settings) {
  return Math.max(0, s.prices.price - (p.referred_by ? s.referral.friend_discount : 0));
}

// ---------- webhook ----------
async function webhook(req: Request): Promise<Response> {
  const internal = await isInternal(req);
  if (!internal) {
    const got = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!TOKEN || !constEq(got, await sha256Hex(`sik-lite-webhook:${TOKEN}`))) return new Response("forbidden", { status: 403 });
  }
  const update = await req.json().catch(() => null);
  const out = dryOut();
  if (update && typeof update === "object") {
    try {
      await onUpdate(update);
    } catch (error) {
      console.error("update failed", String(error).slice(0, 200));
      out?.push({ error: String(error).slice(0, 300) });
    }
  }
  return json(out ? { ok: true, out } : { ok: true });
}

async function onUpdate(u: Row) {
  if (u.callback_query) return await onCallback(u.callback_query);
  const m = u.message;
  if (m?.chat && (m.chat.type === "group" || m.chat.type === "supergroup")) return await onGroup(m);
  if (!m?.from || m.chat?.type !== "private" || m.from.is_bot) return;
  const p = await touchParent(m.from);
  const text = typeof m.text === "string" ? m.text.trim() : "";
  if (text.startsWith("/start")) return await onStart(p, text.split(/\s+/)[1] ?? "");
  if (text === "/menu") return await showMenu(p);
  if (text === "/ustoz") return await teacherRequest(p);
  if (text === "/admin") return await adminButton(p);
  if (m.contact) {
    if (m.contact.user_id && m.contact.user_id !== m.from.id) return await send(p.telegram_id, "Iltimos, o‘zingizning raqamingizni yuboring — pastdagi tugma orqali.", phoneKeyboard());
    if (p.state === "kv_phone") return await kvPhone(p, m.contact.phone_number);
    // Shared from the Mini App's «Raqamni ulash»: the app goes on by itself, the chat stays quiet.
    if (p.state === "app") { await savePhone(p, m.contact.phone_number); return; }
    if (p.state === "phone" || !p.phone) {
      const k = phoneKey(m.contact.phone_number);
      return k ? await gotPhone(p, k) : await send(p.telegram_id, "Bu raqam O‘zbekiston raqamiga o‘xshamayapti. Raqamni yozib yuboring: masalan, 90 123 45 67.");
    }
    return await showMenu(p);
  }
  if ((m.video || m.video_note || /^video\//.test(String(m.document?.mime_type ?? ""))) && await reelFamily(p)) return await onReel(p, m);
  if (m.photo || m.document) return await onCheck(p, m);
  if (/^\d{6}$/.test(text) && (p.state === "code" || !p.state || p.state === "done")) return await redeemInvite(p, text);
  if (text) return await onText(p, text);
  return await resumeOrMenu(p);
}

// ---------- квитанции в личку (решение владельца 2026-12-06) ----------
// Родители учеников курса получают квитанции в личку от этого бота: их шлёт CRM (функция crm-assistant, кнопка
// «Отправить родителю») по телефону из квитанции. Бот может написать только тому, кто сам нажал Start, поэтому
// владелец добавляет бота в группу курса, и бот пишет туда одно приглашение с кнопкой t.me/<bot>?start=kv
// (повторить — /taklif в группе, только владелец). По этой кнопке бот спрашивает только номер: это уже ученики
// курса, не новый лид — в CRM и операторам ничего не уходит, пробный урок не предлагается. Другие сообщения
// группы бот не читает и на них не отвечает.
const BOT_ID = Number(TOKEN.split(":")[0]) || 0;
const COURSE_TAB = "02b7e5fd-d4eb-46d5-a7b9-d969503c8dd4"; // вкладка CRM «Ученики блогинг-курса»
async function onGroup(m: Row) {
  const from = Number(m.from?.id);
  if (!from || m.from?.is_bot) return;
  const me = String((await settings()).bot?.username ?? "").toLowerCase();
  const added = Array.isArray(m.new_chat_members) && m.new_chat_members.some((x: Row) =>
    Number(x.id) === BOT_ID || (x.is_bot && me !== "" && String(x.username ?? "").toLowerCase() === me));
  const asked = typeof m.text === "string" && /^\/taklif(@\w+)?$/i.test(m.text.trim());
  if (!added && !asked) return;
  if ((await roleOf(from)) !== "owner") return;
  return await groupInvite(Number(m.chat.id));
}
async function groupInvite(chatId: number) {
  const user = String((await settings()).bot?.username ?? "");
  if (!user) return;
  const text = [
    "🧾 <b>Hurmatli ota-onalar!</b>",
    "To‘lov kvitansiyalari endi Telegram’da shaxsiy xabar bo‘lib keladi.",
    "Pastdagi tugmani bosing va botda raqamingizni yuboring — 1 daqiqa.",
  ].join("\n");
  return await send(chatId, text, inline([[{ text: "🧾 Kvitansiyalarni olish", url: `https://t.me/${user}?start=kv` }]]));
}
async function kvJoin(p: Row) {
  if (!p.source) await saveParent(p, { source: "kv" });
  if (p.phone) return await kvLinked(p);
  await saveParent(p, { state: "kv_phone", state_data: {} });
  return await send(p.telegram_id, "🧾 Assalomu alaykum! To‘lov kvitansiyalarini shu yerda olish uchun telefon raqamingizni yuboring: pastdagi tugmani bosing yoki raqamni yozing (masalan, 90 123 45 67).", phoneKeyboard());
}
async function kvPhone(p: Row, raw: unknown) {
  if (!phoneKey(raw)) return await send(p.telegram_id, "Raqamni tushunmadim. Masalan: 90 123 45 67 — yoki «📱 Raqamni yuborish» tugmasini bosing.", phoneKeyboard());
  await savePhone(p, raw);
  return await kvLinked(p);
}
async function kvLinked(p: Row) {
  await saveParent(p, { state: "done", state_data: {} });
  const kids = await courseKids(String(p.phone_key ?? ""));
  const text = kids.length
    ? `✅ Raqamingiz ulandi: ${kids.map((k) => `<b>${esc(k)}</b>`).join(", ")}.\nEndi to‘lov kvitansiyalari shu yerga keladi 🧾`
    : "✅ Raqamingiz saqlandi. Endi to‘lov kvitansiyalari shu yerga keladi 🧾\nFarzandingiz kursga boshqa raqam bilan yozilgan bo‘lsa, administratorga ayting.";
  return await send(p.telegram_id, text, { reply_markup: { remove_keyboard: true } });
}
// Ученики курса с этим телефоном (последние 9 цифр) — по карточкам вкладки «Ученики блогинг-курса».
async function courseKids(k: string): Promise<string[]> {
  if (!/^\d{9}$/.test(k)) return [];
  const { data } = await db.from("custom_records").select("values").eq("tab_id", COURSE_TAB);
  return (data ?? [])
    .filter((r: Row) => String(r.values?.["Телефон"] ?? "").replace(/\D/g, "").endsWith(k))
    .map((r: Row) => String(r.values?.["Ученик"] ?? "").trim()).filter(Boolean).slice(0, 5);
}

async function onStart(p: Row, payload: string) {
  if (payload === "ustoz") return await teacherRequest(p);
  if (payload === "kv") return await kvJoin(p);
  if (/^tz_[A-Za-z0-9]{12}$/.test(payload)) return await tezJoin(p, payload.slice(3));
  if (/^f_\d{6}$/.test(payload)) return await redeemInvite(p, payload.slice(2));
  if (/^r_[A-Z0-9]{6}$/.test(payload)) await noteReferral(p, payload.slice(2));
  else if (payload && /^[\w-]{1,40}$/.test(payload) && !p.source) await saveParent(p, { source: payload });
  const pay = /^tolov(?:_(\d{1,2})_([A-Za-z-]{2,30}))?$/.exec(payload);
  if (pay && await payStart(p, Number(pay[1]) || 0, cleanName((pay[2] ?? "").replace(/-/g, " ")))) return;
  const role = await roleOf(p.telegram_id);
  if (role) await send(p.telegram_id, role === "owner" ? "📋 Siz egasiz: darslar, oilalar, tangalar va sozlamalar — «Boshqaruv»da." : "📋 «Boshqaruv»: darslar, davomat va hisobotlar.", inline([[app("📋 Boshqaruv", "#staff")]]));
  return await resumeOrMenu(p);
}
// The link the owner puts into a personal chat with a parent: ?start=tolov, or ?start=tolov_9_Laylo with the child's age and
// name, so that nothing is typed. One message with the Payme button; without a child yet, the button opens the two questions
// in the app. The order is the same as in the app (obuna_order), so the month opens and the price is kept in the same way.
// false: this family has nothing to pay here (a student, a paid month, a check under review) and goes on as after /start.
async function payStart(p: Row, age: number, name: string): Promise<boolean> {
  const s = await settings();
  if (!s.link || !s.start || await roleOf(p.telegram_id)) return false;
  const kids = await kidsFor(p.telegram_id, s), fresh = kids.filter((c) => c.status === "new");
  if (kids.some((c) => c.status === "student") || (kids.length && !fresh.length)) return false;
  let c: Row | null = fresh.find((k) => name && k.name.toLowerCase() === name.toLowerCase()) ?? (fresh.length === 1 ? fresh[0] : null);
  if (!kids.length && name && age >= 5 && age <= 17) {
    c = await newChild(p.telegram_id, name, age);
    if (!p.phone) await saveParent(p, { state: "app" });
  }
  let order: Row | null = null;
  if (c) {
    try { order = await obunaPay(c.id, null, "start", p.telegram_id, `https://t.me/${s.bot.username ?? "SuperIntellektBot"}`); }
    catch (e) { if (e instanceof HttpError) return false; throw e; }
  }
  const first = s.first?.show && s.first.until && Date.parse(s.first.until) > Date.now() ? s.first : null;
  await send(p.telegram_id, [
    `💳 <b>${c ? `${esc(c.name)} uchun ` : ""}${s.start.days} kunlik onlayn mashq va markazda 1 ta demo dars</b>`,
    `Narxi: <b>${sum(order?.som ?? startPrice(p, s))} so‘m</b>, bir martalik to‘lov.`,
    ...(first ? ["", `<b>${fmtDay(iso(Date.parse(first.until!) - 60000))} kuni oxirigacha</b> to‘lasangiz, asosiy kursning birinchi oyi ${sum(s.prices.course_price)} emas, <b>${sum(first.som)} so‘m</b>.`] : []),
    "",
    order ? "To‘lov o‘tishi bilan ilova ochiladi va shu yerga xabar keladi 👇" : "Farzandingiz ismi va yoshini kiriting, keyin Payme ochiladi 👇",
  ].join("\n"), inline(order ? [[{ text: "Payme orqali to‘lash", url: order.url }], [app("Avval ko‘rib chiqish", "#pay")]] : [[app("To‘lovga o‘tish", "#pay")]]));
  return true;
}
// ---------- Tez aytish inside this bot ----------
const TEZ_URL = "https://trxnsqpdekokqvtefxlt.supabase.co/functions/v1/tez-aytish-profile/lite";
const TRAINER_URL = APP_URL.replace("sik-lite/", "tez-aytish/");
async function tezCall(body: Row): Promise<Row | null> {
  try {
    const r = await fetch(TEZ_URL, { method: "POST", headers: { "Content-Type": "application/json", "x-sik-tez": await sha256Hex(`sik-tez:${TOKEN}`) }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return await r.json().catch(() => null);
  } catch { return null; }
}
const tezButton = (id: string, text = "💪 Tez aytish: uyga vazifa va kurashchi") => ({ text, web_app: { url: `${TRAINER_URL}?kc=1&s=${id}&si=1` } });
// The new link is seen here at once, without waiting for the hourly copy.
async function noteLink(legacyId: string, tgId: number, name: string | null, username: string | null) {
  const { data: l } = await db.from("sik_legacy_students").select("links").eq("legacy_id", legacyId).maybeSingle();
  if (!l || (l.links ?? []).some((x: Row) => Number(x.telegram_id) === tgId)) return;
  await db.from("sik_legacy_students").update({ links: [...(l.links ?? []), { telegram_id: tgId, name: name ?? "", username: username ?? "", linked_at: iso(Date.now()) }] }).eq("legacy_id", legacyId);
}
// ?start=tz_<code>: the teacher's personal link of a student. Any number of accounts may open it.
async function tezJoin(p: Row, code: string) {
  if (!(await settings()).tez) return await resumeOrMenu(p);
  const r = await tezCall({ do: "code", code, tg: p.telegram_id, name: p.tg_name, username: p.username });
  if (!r) return await send(p.telegram_id, "Hozir ulab bo‘lmadi. Birozdan keyin havolani yana bir marta oching.");
  if (!r.ok) return await send(p.telegram_id, "Bu havola eskirgan yoki noto‘g‘ri. O‘qituvchidan yangi havola so‘rang.");
  await noteLink(String(r.studentId), p.telegram_id, p.tg_name, p.username);
  if (r.ack) return await send(p.telegram_id, `Siz allaqachon <b>${esc(r.name)}</b> bilan bog‘langansiz ✅`, inline([[app("🐻 Super Ayiq")], [tezButton(String(r.studentId))]]));
  return await send(p.telegram_id, [`👋 Assalomu alaykum! Siz o‘quvchi bilan bog‘landingiz: <b>${esc(r.name)}</b> (guruh: ${esc(r.group ?? "")}).`, "",
    "Tez aytish mashqida bolaning ovozi tekshirish uchun VoiceLab xizmatiga yuboriladi. U yerda ovoz tekshiruvdan keyin darhol o‘chiriladi, bizda faqat natija saqlanadi.", "",
    "Shu yerga darsga kelgani, dars natijasi va uyga vazifa haqida xabar keladi. «Tushunarli» tugmasini bosing."].join("\n"), inline([[cb("✅ Tushunarli", `TZACK:${r.studentId}`)]]));
}
async function tezAck(q: Row, id: string) {
  const r = await tezCall({ do: "ack", studentId: id, tg: q.from.id });
  await tg("answerCallbackQuery", { callback_query_id: q.id, text: r?.ok ? "Rahmat!" : "Birozdan keyin yana bosing" });
  if (!r?.ok) return;
  if (q.message?.message_id) await tg("editMessageReplyMarkup", { chat_id: q.from.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
  await send(q.from.id, `✅ Rahmat! <b>${esc(r.name)}</b> haqidagi dars xabarlari endi shu yerga keladi.`, inline([[app("🐻 Super Ayiq")], [tezButton(id)]]));
}
// The tile: an account that holds the child here but was never linked there is linked now, then the page opens.
async function apiTezOpen(user: Row, body: Row) {
  const s = await settings(), c = (await kidsFor(user.id, s)).find((k) => k.id === body.child);
  if (!s.tez || !c?._tez) throw new HttpError(404, "child");
  if (dryOut()) return { student: c._tez };
  const r = await tezCall({ do: "child", studentId: c._tez, tg: user.id, name: user.name, username: user.username });
  if (!r?.ok) throw new HttpError(503, "tez");
  if (r.linked) await noteLink(c._tez, user.id, user.name, user.username);
  return { student: c._tez };
}
async function resumeOrMenu(p: Row) {
  if (p.state && !["done", "code"].includes(p.state)) return await resume(p);
  const kids = await kidsFor(p.telegram_id);
  if (!kids.length && p.source === "kv" && p.phone) return await kvLinked(p);
  return kids.length ? await showMenu(p) : await welcome(p);
}
async function welcome(p: Row) {
  const s = await settings();
  const price = await priceFor(p, s);
  if (s.start && p.source !== "kv") {
    // The first message of a new family (owner, 2026-12-27): one question, what is free, one button. The price is in the app
    const caption = [
      "Assalomu alaykum! 👋",
      "",
      "<b>Farzandingiz kamera oldida erkin gapira oladimi?</b>",
      "",
      "Bahodir kameradan qo‘rqadi. Farzandingiz unga yordam bersin, keyin birinchi video darsni ko‘rsin.",
      "",
      "Bu qadam va birinchi dars <b>bepul</b>, ro‘yxatdan o‘tish shart emas 👇",
      "",
      "SUPER AYIQ, Farg‘ona, 7–15 yosh",
    ].join("\n"), keys = inline([[app("▶️ Bepul sinab ko‘rish")]]); // a code from the centre works when typed in the chat
    const r = await tg("sendPhoto", { chat_id: p.telegram_id, photo: APP_URL.replace("sik-lite/", "yol/salom.jpg"), caption, parse_mode: "HTML", ...keys });
    // the picture did not go: the same words without it. Not after a timeout, when the message may have arrived
    return r.ok || r.description === "network" ? r : await send(p.telegram_id, caption, keys);
  }
  const text = [
    "Assalomu alaykum! 👋",
    "<b>Super Intellekt Kids</b> — farzandingiz uchun bloging, matematika va tez aytish.",
    "",
    "🐻 Farzandingizning <b>Super Ayiq</b>i bor: har kuni 1 ta tez aytish (30 soniya) — ayiqcha o‘sadi, ball yig‘iladi.",
    `🏫 Sinov paketi — <b>${sum(price)} so‘m</b>${price < s.prices.price ? ` (do‘st taklifi bilan, odatda ${sum(s.prices.price)})` : ""}: markazda ochiq dars + 48 soat Super Ayiq ilovasi.`,
    ...(offerOver(s) ? [] : [`🎁 Asosiy kursga dars kunidan keyingi 48 soat ichida yozilsangiz, ${sum(s.prices.price)} so‘m birinchi oydan chegiriladi.`]),
    "",
    "Boshlash 1 daqiqa: farzandingiz ismi va yoshi — keyin Super Ayiq 👇",
  ].join("\n");
  return await send(p.telegram_id, text, inline([[app("🐻 Boshlash")], [cb("🔢 Menda kod bor", "CODE")]]));
}
// The parent's phone, shared with the Telegram button (the bot chat or the Mini App); a non-Uzbek number is kept as is.
async function savePhone(p: Row, raw: unknown): Promise<boolean> {
  const k = phoneKey(raw), digits = String(raw ?? "").replace(/\D/g, "");
  const phone = k ? `+998${k}` : digits.length >= 10 && digits.length <= 15 ? `+${digits}` : "";
  if (!phone) return false;
  await saveParent(p, { phone, phone_key: k || digits });
  // a parent of a course student who came for receipts (start=kv): an existing family, not a new prospect
  if (p.state === "kv_phone" || p.source === "kv") return true;
  // the phone of a Tez aytish family: the trigger on sik_parents has just given it its child with the results — an old
  // student of the centre, not a new prospect for the operators
  if ((await legacyKidsOf(p.telegram_id)).length) return true;
  const { count } = await db.from("sik_bookings").select("id", { count: "exact", head: true }).eq("parent_id", p.telegram_id);
  if (!count) await crmProspect(p);
  return true;
}

const phoneKeyboard = () => ({ reply_markup: { keyboard: [[{ text: "📱 Raqamni yuborish", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
const AGE_ROWS = [[7, 8, 9], [10, 11, 12], [13, 14, 15]].map((row) => row.map((n) => cb(String(n), `AGE:${n}`)));
async function startReg(p: Row) {
  if (!p.phone) {
    await saveParent(p, { state: "phone", state_data: {} });
    return await send(p.telegram_id, "📱 Telefon raqamingizni yuboring: pastdagi tugmani bosing yoki raqamni yozing (masalan, 90 123 45 67).", phoneKeyboard());
  }
  if (!p.parent_name) return await askParentName(p);
  return await askChild(p);
}
async function askParentName(p: Row) {
  await saveParent(p, { state: "parent_name" });
  const first = cleanName(String(p.tg_name ?? "").split(" ")[0]);
  return await send(p.telegram_id, "🙂 Ismingiz nima?", first ? inline([[cb(`✅ ${first}`, "NAME")]]) : {});
}
async function askChild(p: Row) {
  await saveParent(p, { state: "child_name", state_data: {} });
  return await send(p.telegram_id, "👦 Farzandingizning ismi?");
}
const askAge = (p: Row) => send(p.telegram_id, `🎂 ${esc(p.state_data?.child_name ?? "Farzandingiz")} necha yoshda?`, inline(AGE_ROWS));
async function gotPhone(p: Row, k: string) {
  await savePhone(p, k);
  await send(p.telegram_id, "✅ Raqam qabul qilindi.", { reply_markup: { remove_keyboard: true } });
  // a Tez aytish family: the child is already here, a student with his results — no registration
  const legacy = await legacyKidsOf(p.telegram_id);
  if (legacy.length) {
    await saveParent(p, { state: "done", state_data: {} });
    const pts = await totals(legacy.map((l: Row) => String(l.child_id)));
    const lines = legacy.map((l: Row) => `🐻 <b>${esc(l.name)}</b> — ${pts[String(l.child_id)]?.points ?? 0} ball`);
    return await send(p.telegram_id, ["🎉 Farzandingiz Tez aytishdagi natijalari bilan shu yerda:", ...lines, "", await studentLine(String(legacy[0].child_id))].join("\n"), inline([[app("🐻 Super Ayiq’ni ochish")]]));
  }
  return p.parent_name ? await askChild(p) : await askParentName(p);
}
async function gotAge(p: Row, age: number) {
  await saveParent(p, { state: "lesson", state_data: { ...(p.state_data ?? {}), child_age: age } });
  return await askLessons(p);
}
async function resume(p: Row) {
  switch (p.state) {
    case "kv_phone": return await kvJoin(p);
    case "phone": return await startReg(p);
    case "parent_name": return await askParentName(p);
    case "child_name": return await askChild(p);
    case "child_age": return await askAge(p);
    case "lesson": return await askLessons(p);
    default:
      await saveParent(p, { state: "done" });
      return await showMenu(p);
  }
}
async function onText(p: Row, text: string) {
  switch (p.state) {
    case "kv_phone": return await kvPhone(p, text);
    case "phone": {
      const k = phoneKey(text);
      return k ? await gotPhone(p, k) : await send(p.telegram_id, "Raqamni tushunmadim. Masalan: 90 123 45 67 — yoki «📱 Raqamni yuborish» tugmasini bosing.", phoneKeyboard());
    }
    case "parent_name": {
      const n = cleanName(text);
      if (!n) return await send(p.telegram_id, "Ismni harflar bilan yozing (masalan: Dilnoza).");
      await saveParent(p, { parent_name: n });
      return await askChild(p);
    }
    case "child_name": {
      const n = cleanName(text);
      if (!n) return await send(p.telegram_id, "Farzandingiz ismini harflar bilan yozing (masalan: Ali).");
      await saveParent(p, { state: "child_age", state_data: { child_name: n } });
      return await askAge(p);
    }
    case "child_age": {
      const age = intIn(text.replace(/\D/g, ""), 3, 18);
      return age ? await gotAge(p, age) : await askAge(p);
    }
    case "lesson": return await askLessons(p);
    case "code": return await send(p.telegram_id, "Kod 6 ta raqamdan iborat (masalan, 482193). Administrator bergan kodni yuboring.");
    default: return await showMenu(p);
  }
}

async function askLessons(p: Row, move: Row | null = null, intro = "") {
  const lessons = await openLessons(move ? move.lesson_id : null);
  if (!lessons.length) {
    if (move) return await send(p.telegram_id, "Hozircha boshqa bo‘sh dars yo‘q.", inline([[cb("📋 Mening yozuvlarim", "MENU")]]));
    await toOperators(`sik-nolesson:${p.telegram_id}:${tday()}`, p, "⭐ SIK: yozilmoqchi, lekin bo‘sh sinov darsi yo‘q");
    await ownersAlert("⚠️ <b>Super Intellekt Kids</b>: ota-ona yozilmoqchi, lekin bo‘sh sinov darsi yo‘q.\nBot → «Boshqaruv» → «+ Yangi dars».", `nolesson:${new Date().toISOString().slice(0, 13)}`);
    return await send(p.telegram_id, "😔 Hozircha bo‘sh sinov darsi yo‘q. Yangi kun qo‘shilishi bilan shu yerga xabar beramiz.");
  }
  const rows = lessons.map((l) => [cb(`${fmtDay(l.starts_at)}, ${fmtTime(l.starts_at)} · ${l.free} joy`, move ? `RL:${move.code}:${l.id.slice(0, 8)}` : `L:${l.id.slice(0, 8)}`)]);
  if (move) rows.push([cb("↩️ Orqaga", "MENU")]);
  const head = move ? `🔁 <b>${esc(move.child_name)}</b> uchun yangi kunni tanlang:` : "📅 Sinov darsi kunini tanlang:";
  return await send(p.telegram_id, intro ? `${intro}\n\n${head}` : head, inline(rows));
}
async function pickLesson(p: Row, id8: string) {
  const name = String(p.state_data?.child_name ?? ""), age = intIn(p.state_data?.child_age, 3, 18);
  if (p.state !== "lesson" || !name || !age) return await resumeOrMenu(p);
  const lesson = (await openLessons()).find((l) => l.id.startsWith(id8));
  if (!lesson) return await askLessons(p, null, "Bu darsda joy qolmadi yoki vaqti o‘tdi.");
  const kids = await childrenOf(p.telegram_id);
  const known = kids.find((c) => c.name.toLowerCase() === name.toLowerCase()) ?? null;
  if (known) {
    const live = known.status === "student" ? null : await liveBookingOf(known.id);
    if (known.status === "student" || live) {
      await saveParent(p, { state: "done", state_data: {} });
      return await send(p.telegram_id, known.status === "student" ? `${esc(name)} — allaqachon Super Intellekt Kids o‘quvchisi 🎉` : `${esc(name)} allaqachon yozilgan${live?.lesson ? `: ${fmtWhen(live.lesson.starts_at)}` : ""}. Kunni o‘zgartirish — «Mening yozuvlarim»da.`, inline([[cb("📋 Mening yozuvlarim", "MENU")]]));
    }
  }
  const child = known ?? await newChild(p.telegram_id, name, age);
  const b = await createBooking({
    parent_id: p.telegram_id, child_id: child.id, child_name: name, child_age: age, lesson_id: lesson.id,
    status: "pending_payment", hold_until: iso(Date.now() + HOLD_MIN * 60000), source: p.source ?? null,
  });
  await saveParent(p, { state: "done", state_data: {} });
  if (!dryOut()) await db.from("custom_records").delete().eq("tab_id", CRM_TAB).eq("external_id", `sikp:${p.telegram_id}`);
  await crmBooking(b, p, lesson);
  const s = await settings();
  const used = await useBalance(p, s);
  if (used.paid.length || used.opened.length) await balanceNews(p, used, s);
  if (used.paid.some((x) => x.id === b.id)) return;
  return await paymentInfo(p, b, lesson);
}
async function paymentInfo(p: Row, b: Row, lesson: Row | null) {
  const s = await settings();
  const price = await priceFor(p, s);
  const { data: pending } = await db.from("sik_bookings").select("id").eq("parent_id", p.telegram_id).eq("status", "pending_payment");
  const n = Math.max(1, (pending ?? []).length);
  const lines = [b.hold_until ? `✅ <b>Joy band qilindi!</b> U ${fmtTime(b.hold_until)} gacha saqlanadi.` : "✅ <b>Joy band qilindi!</b>", "", `👦 ${esc(b.child_name)}, ${b.child_age} yosh`];
  if (lesson) lines.push(`📅 ${fmtWhen(lesson.starts_at)}`);
  if (s.center.address) lines.push(`📍 ${esc(s.center.address)}`);
  lines.push("", `💳 To‘lov: <b>${sum(price)} so‘m</b>${n > 1 ? ` · ${n} ta farzand uchun jami <b>${sum(price * n)} so‘m</b>` : ""}`);
  lines.push("", "To‘lov ilovada, Payme orqali. To‘lov o‘tishi bilan joy sizniki 👇");
  return await send(p.telegram_id, lines.join("\n"), inline([[app("💳 Payme orqali to‘lash")], [cb("➕ Yana bir farzandni yozish", "NEW")], [cb("🔁 Boshqa kunni tanlash", `RS:${b.code}`)]]));
}

// ---------- card payments with a check (the Mini App or the bot chat) ----------
// Trial bookings of this parent that wait for the money: held seats, or a lapsed hold whose lesson is still ahead.
async function dueBookings(parentId: number): Promise<Row[]> {
  const { data } = await db.from("sik_bookings").select("*").eq("parent_id", parentId).in("status", ["pending_payment", "expired"]).gte("created_at", iso(Date.now() - 7 * 86400000)).order("created_at");
  const lessons = await lessonsById((data ?? []).map((b: Row) => b.lesson_id));
  const now = Date.now();
  return (data ?? []).filter((b: Row) => b.status === "pending_payment" || (lessons[b.lesson_id] && Date.parse(lessons[b.lesson_id].starts_at) > now));
}
// A reported transfer: trial = the price of every due booking (they wait as check_sent), course = the amount given.
async function newPayment(p: Row, purpose: "trial" | "course", bookings: Row[], o: Row): Promise<Row> {
  const s = await settings();
  const amount = purpose === "trial" ? (await priceFor(p, s)) * bookings.length : Number(o.amount);
  const { data, error } = await db.from("sik_payments").insert({
    parent_id: p.telegram_id, purpose, amount, booking_ids: bookings.map((b) => b.id), source: o.source, method: o.method === "cash" ? "cash" : "card",
    file_path: o.file_path ?? null, file_id: o.file_id ?? null, file_kind: o.file_kind ?? null,
  }).select("*").single();
  if (error || !data) throw new Error(`payment insert ${error?.code}`);
  if (bookings.length) {
    const at = new Date().toISOString();
    await db.from("sik_bookings").update({ status: "check_sent", check_id: data.id, payment_id: data.id, check_sent_at: at, hold_until: null, updated_at: at }).in("id", bookings.map((b) => b.id));
    const lessons = await lessonsById(bookings.map((b) => b.lesson_id));
    for (const b of bookings) await crmBooking({ ...b, status: "check_sent" }, p, lessons[b.lesson_id] ?? null);
  }
  return data;
}
async function payCaption(p: Row, pay: Row) {
  const cash = pay.method === "cash";
  const lines = [`${cash ? "💵" : "💳"} <b>Super Intellekt Kids: ${cash ? "naqd to‘lov so‘rovi" : pay.purpose === "trial" ? "sinov darsi to‘lovi" : "o‘qish uchun to‘lov"}</b>`, `👤 ${esc(parentName(p))} · ${esc(p.phone ?? "")}`];
  if (Array.isArray(pay.booking_ids) && pay.booking_ids.length) {
    const { data: bs } = await db.from("sik_bookings").select("child_name,child_age,code,lesson_id").in("id", pay.booking_ids);
    const lessons = await lessonsById((bs ?? []).map((b: Row) => b.lesson_id));
    for (const b of bs ?? []) { const l = lessons[b.lesson_id]; lines.push(`👦 ${esc(b.child_name)}, ${b.child_age} yosh${l ? ` — ${fmtShort(l.starts_at)}` : ""} · №${b.code}`); }
  }
  lines.push(`💰 Summa: <b>${sum(pay.amount)} so‘m</b>${pay.purpose === "trial" && p.referred_by ? " (do‘st taklifi chegirmasi bilan)" : ""}`, "",
    cash ? "Ota-ona markazda naqd to‘laydi. Pulni qabul qilganingizda tasdiqlang — summa uning balansiga tushadi." : "Kartaga pul tushganini tekshirib, tasdiqlang.");
  return lines.join("\n").slice(0, 900);
}
// Who may take a parent's cash: the owners and the active administrators of «Boshqaruv».
async function cashStaff(): Promise<number[]> {
  const { data } = await db.from("sik_staff").select("telegram_id").eq("status", "active").eq("role", "admin");
  return [...new Set([...(await ownerIds()), ...(data ?? []).map((r: Row) => Number(r.telegram_id))])];
}
// A parent's cash request goes to them with «Qabul qilindi / Rad etish» (also in Boshqaruv → To‘lovlar).
async function sendCashToStaff(p: Row, pay: Row) {
  const text = await payCaption(p, pay);
  const buttons = { inline_keyboard: [[cb("✅ Qabul qilindi", `PAY:OK:${pay.id}`), cb("❌ Rad etish", `PAY:NO:${pay.id}`)]] };
  const sent: Row[] = [];
  for (const chat of await cashStaff()) {
    const r = await send(chat, text, { reply_markup: buttons });
    if (r.ok && r.result?.message_id) sent.push({ chat_id: chat, message_id: r.result.message_id, text: true });
  }
  if (!dryOut()) await db.from("sik_payments").update({ messages: sent }).eq("id", pay.id);
  if (!sent.length) await ownersAlert(`💵 <b>Super Intellekt Kids</b>: naqd to‘lov so‘rovi — ${esc(parentName(p))}, ${sum(pay.amount)} so‘m. Tasdiqlash: ilovada «Boshqaruv» → «To‘lovlar».`, null);
}
const canDecide = (role: string | null, pay: Row | null) => role === "owner" || (role === "admin" && pay?.method === "cash");
// A file for Telegram as multipart (the check photo uploaded in the Mini App).
async function tgUpload(method: string, field: string, bytes: Uint8Array, filename: string, mime: string, fields: Row): Promise<Row> {
  const out = dryOut();
  if (out) { out.push({ method, ...fields, [field]: `<${bytes.length} bytes>` }); return { ok: true, result: { message_id: out.length, photo: [{ file_id: "dry" }] } }; }
  if (!TOKEN) return { ok: false, description: "no_token" };
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === "string" ? v : JSON.stringify(v));
    fd.append(field, new Blob([bytes], { type: mime }), filename);
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", body: fd, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({ ok: false, description: `http ${r.status}` }));
    if (!j.ok) console.error("telegram", method, String(j.description ?? "").slice(0, 120));
    return j;
  } catch {
    console.error("telegram upload failed", method);
    return { ok: false, description: "network" };
  }
}
// The check goes to every owner with «Tasdiqlash / Rad etish» (also in Boshqaruv → To‘lovlar).
async function sendCheckToOwners(p: Row, pay: Row, f: { fileId?: string; kind?: string; bytes?: Uint8Array; mime?: string; ext?: string }) {
  const caption = await payCaption(p, pay);
  const buttons = { inline_keyboard: [[cb("✅ Tasdiqlash", `PAY:OK:${pay.id}`), cb("❌ Rad etish", `PAY:NO:${pay.id}`)]] };
  const sent: Row[] = [];
  let fileId = f.fileId ?? null, kind = f.kind ?? "photo";
  for (const chat of await ownerIds()) {
    let r: Row;
    if (!fileId && f.bytes) {
      r = await tgUpload("sendPhoto", "photo", f.bytes, `chek.${f.ext ?? "jpg"}`, f.mime ?? "image/jpeg", { chat_id: String(chat), caption, parse_mode: "HTML", reply_markup: buttons });
      const ph = r.result?.photo;
      if (r.ok && Array.isArray(ph) && ph.length) { fileId = String(ph[ph.length - 1].file_id); kind = "photo"; }
    } else if (fileId) {
      r = await tg(kind === "photo" ? "sendPhoto" : "sendDocument", { chat_id: chat, [kind]: fileId, caption, parse_mode: "HTML", reply_markup: buttons });
    } else continue;
    if (r.ok && r.result?.message_id) sent.push({ chat_id: chat, message_id: r.result.message_id });
  }
  if (!dryOut()) await db.from("sik_payments").update({ messages: sent, ...(fileId && !pay.file_id ? { file_id: fileId, file_kind: kind } : {}) }).eq("id", pay.id);
  if (!sent.length) await ownersAlert(`💳 <b>Super Intellekt Kids</b>: to‘lov cheki (${sum(pay.amount)} so‘m) tasdiqlashni kutmoqda, lekin bot sizga yoza olmadi. Botni oching va /start bosing — yoki ilovada «Boshqaruv» → «To‘lovlar».`, null);
}
// A check photo or file sent to the bot chat covers every booking of this parent that waits for payment.
async function onCheck(p: Row, m: Row) {
  const kind = m.photo ? "photo" : "document";
  const fileId = m.photo ? m.photo[m.photo.length - 1]?.file_id : m.document?.file_id;
  if (!fileId) return;
  const due = await dueBookings(p.telegram_id);
  if (!due.length) {
    const { data: waiting } = await db.from("sik_payments").select("id").eq("parent_id", p.telegram_id).eq("status", "pending").limit(1);
    return await send(p.telegram_id, waiting?.length ? "Chekingiz tekshirilmoqda — biroz kuting 🙏" : "To‘lov faqat ilovada, Payme orqali qabul qilinadi. Chek yuborish shart emas 👇", inline([[app("💳 Ilovada to‘lash")]]));
  }
  const pay = await newPayment(p, "trial", due, { source: "chat", file_id: fileId, file_kind: kind });
  await send(p.telegram_id, "🙏 Rahmat! Chek tekshirilmoqda — odatda 30 daqiqagacha. Tasdiqlangach, shu yerga xabar keladi va Super Ayiq uyg‘onadi.");
  await sendCheckToOwners(p, pay, { fileId, kind });
}
// The owner's word on a check: confirmed = the receipt in the Kvitansiya book, the money on the family's balance,
// the trial bookings paid (Lite opens); rejected = the bookings wait for a new check (2 more hours).
async function decidePayment(id: string, ok: boolean, by: number, byName: string): Promise<{ done: boolean; status: string; receipt?: Row | null }> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return { done: false, status: "missing" };
  const at = new Date().toISOString();
  const { data: rows } = await db.from("sik_payments").update({ status: ok ? "confirmed" : "rejected", decided_by: by, decided_at: at }).eq("id", id).eq("status", "pending").select("*");
  const pay = rows?.[0];
  if (!pay) {
    const { data: was } = await db.from("sik_payments").select("status").eq("id", id).maybeSingle();
    return { done: false, status: was?.status ?? "missing" };
  }
  const known = await parentOf(pay.parent_id);
  const p = known ?? { telegram_id: pay.parent_id };
  const ids: string[] = Array.isArray(pay.booking_ids) ? pay.booking_ids : [];
  const { data: found } = ids.length ? await db.from("sik_bookings").select("*").in("id", ids) : { data: [] };
  const bs: Row[] = (found ?? []).filter((b: Row) => b.status === "check_sent" && b.check_id === pay.id);
  const lessons = await lessonsById(bs.map((b) => b.lesson_id));
  const amount = Number(pay.amount), cash = pay.method === "cash";
  let receipt: Receipt | null = null;
  if (ok) {
    const kids = bs.length ? bs.map((b) => b.child_name) : (await childrenOf(pay.parent_id)).map((c) => c.name);
    receipt = await kvReceipt({ payer: parentName(p), child: kids.join(", "), phone: p.phone ?? null, trial: pay.purpose === "trial", amount, method: cash ? "Naqd" : "Karta", paidAt: cash ? at : pay.created_at });
    if (realReceiptId(receipt)) await db.from("sik_payments").update({ receipt_id: realReceiptId(receipt) }).eq("id", pay.id);
    await moneyLine({
      parent_id: pay.parent_id, kind: cash ? "cash" : "payment", amount, ref: `pay:${pay.id}`, payment_id: pay.id, receipt_id: realReceiptId(receipt), created_by: by,
      note: `${pay.purpose === "trial" ? "Sinov darsi to‘lovi" : "O‘qish uchun to‘lov"} (${cash ? "naqd" : "karta"})`,
    });
    const each = bs.length ? Math.round(amount / bs.length) : 0;
    for (const b of bs) { await bookingPaid(b, lessons[b.lesson_id] ?? null, by, each, pay.id); await crmBooking(b, p, lessons[b.lesson_id] ?? null); }
    const balance = dryOut() ? 0 : await moneyBalance(pay.parent_id);
    if (pay.purpose === "trial" && bs.length) await paidMessage(p, bs, lessons, receipt, balance);
    else {
      // Money for the studies: if it covers a trial, Super Ayiq wakes up at once (owner, 2026-11-29).
      const head = [`✅ <b>To‘lov qabul qilindi:</b> +${sum(amount)} so‘m${cash ? " (naqd)" : ""}`, `💼 Balans: <b>${sum(balance)} so‘m</b>`, receipt ? `🧾 Kvitansiya №${kvNo(receipt.number)}` : ""].filter(Boolean);
      const s = await settings();
      const used = known ? await useBalance(known, s) : null;
      if (used && (used.paid.length || used.opened.length)) await balanceNews(known!, used, s, head);
      else await send(pay.parent_id, head.join("\n"), inline([[app("💼 Hamyon", "#wallet")]]));
    }
    await notice(pay.parent_id, "payment", pay.purpose === "trial" ? "Sinov darsi to‘lovi tasdiqlandi" : cash ? "Naqd to‘lov qabul qilindi" : "To‘lov qabul qilindi", `+${sum(amount)} so‘m · balans ${sum(balance)} so‘m`, { amount, receipt: receipt?.view ?? null });
  } else if (cash) {
    await send(pay.parent_id, `😔 Naqd to‘lov so‘rovi (${sum(amount)} so‘m) bekor qilindi. Savol bo‘lsa, administratorga murojaat qiling.`, inline([[app("💼 Hamyon", "#wallet")]]));
    await notice(pay.parent_id, "payment_rejected", "Naqd to‘lov so‘rovi bekor qilindi", `${sum(amount)} so‘m · savol bo‘lsa, administratorga murojaat qiling.`, { amount });
  } else {
    const hold = iso(Date.now() + HOLD_MIN * 60000);
    for (const b of bs) {
      const patch = { status: "pending_payment", check_id: null, hold_until: hold, rejected_count: (b.rejected_count ?? 0) + 1, updated_at: at };
      await db.from("sik_bookings").update(patch).eq("id", b.id).eq("status", "check_sent");
      Object.assign(b, patch);
      await crmBooking(b, p, lessons[b.lesson_id] ?? null);
    }
    await send(pay.parent_id, `😔 To‘lov tasdiqlanmadi — kartaga mablag‘ tushgani ko‘rinmadi. To‘lovni ilovada Payme orqali qiling.${bs.length ? " Joy yana 2 soat saqlanadi." : ""}`, inline([[app("💳 Payme orqali to‘lash")]]));
    await notice(pay.parent_id, "payment_rejected", "To‘lov tasdiqlanmadi", `${sum(amount)} so‘m: kartaga mablag‘ tushgani ko‘rinmadi. To‘lovni Payme orqali qiling.`, { amount });
  }
  const caption = `${await payCaption(p, pay)}\n\n${ok ? (cash ? "✅ Pul qabul qilindi" : "✅ Tasdiqlandi") : "❌ Rad etildi"} — ${esc(byName)}, ${fmtShort(at)}${receipt ? ` · Kvitansiya №${kvNo(receipt.number)}` : ""}`;
  await closeStaffMessages(pay, caption);
  return { done: true, status: ok ? "confirmed" : "rejected", receipt: receipt?.view ?? null };
}
// The copies the owners and administrators got (a photo with a caption, or a text for a cash request) lose their buttons.
async function closeStaffMessages(pay: Row, text: string) {
  for (const c of Array.isArray(pay.messages) ? pay.messages : []) {
    if (c.text) await tg("editMessageText", { chat_id: c.chat_id, message_id: c.message_id, text: text.slice(0, 4096), parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
    else await tg("editMessageCaption", { chat_id: c.chat_id, message_id: c.message_id, caption: text.slice(0, 1024), parse_mode: "HTML", reply_markup: { inline_keyboard: [] } });
  }
}
// An administrator took cash: the owners hear about it (the money is in the administrator's hands).
async function cashTakenAlert(byName: string, pay: Row | null, r: Row) {
  if (!pay || pay.method !== "cash" || r.status !== "confirmed") return;
  const p = await parentOf(Number(pay.parent_id));
  await ownersAlert(`💵 <b>Super Intellekt Kids</b>: administrator ${esc(byName)} naqd pul qabul qildi — ${esc(parentName(p ?? {}))}, ${sum(Number(pay.amount))} so‘m${r.receipt ? ` (Kvitansiya №${esc(r.receipt.no)})` : ""}. Pul sizga yetib kelganini tekshiring.`, null);
}

async function onCallback(cq: Row) {
  const data = String(cq.data ?? "");
  if (!cq.from) return;
  if (data.startsWith("PAY:")) { const [, d, id] = data.split(":"); return await payDecision(cq, d === "OK", id ?? ""); }
  if (/^TZACK:[0-9a-f-]{36}$/.test(data)) return await tezAck(cq, data.slice(6));
  if (data.startsWith("RJ:")) return await reelMark(cq, data.split(":").slice(1));
  if (data.startsWith("ST:")) { const [, d, id] = data.split(":"); return await staffDecision(cq, d === "OK", Number(id)); }
  await answer(cq);
  const p = await touchParent(cq.from);
  if (data.startsWith("RC:")) return await reelFor(p, data.slice(3));
  if (data === "REG") return await startReg(p);
  if (data === "CODE") { await saveParent(p, { state: "code" }); return await send(p.telegram_id, "🔢 Administrator bergan 6 xonali kodni yuboring."); }
  if (data === "NEW") return p.phone && p.parent_name ? await askChild(p) : await startReg(p);
  if (data === "MENU") return await showMenu(p);
  if (data === "NAME") {
    const n = cleanName(String(p.tg_name ?? "").split(" ")[0]);
    if (p.state !== "parent_name" || !n) return await resumeOrMenu(p);
    await saveParent(p, { parent_name: n });
    return await askChild(p);
  }
  if (data.startsWith("AGE:")) { const age = intIn(data.slice(4), 3, 18); return p.state === "child_age" && age ? await gotAge(p, age) : await resumeOrMenu(p); }
  if (data.startsWith("L:")) return await pickLesson(p, data.slice(2));
  const [kind, code, extra] = data.split(":");
  const b = code ? await bookingByCode(code, p.telegram_id) : null;
  if (!b) return await showMenu(p);
  if (kind === "RS") return await startMove(p, b);
  if (kind === "RL") return await doMove(p, b, extra ?? "");
  if (kind === "PI") return b.status === "pending_payment" ? await paymentInfo(p, b, b.lesson) : await showMenu(p);
  if (kind === "MAIN") return await wantMain(p, b);
  if (kind === "RB") return await rebook(p, b);
  return await showMenu(p);
}

// A card check: the owner only. A cash request: the owner or an administrator (who then holds the money).
async function payDecision(cq: Row, ok: boolean, id: string) {
  const role = await roleOf(cq.from.id);
  const { data: pay } = /^[0-9a-f-]{36}$/.test(id) ? await db.from("sik_payments").select("method,amount,parent_id").eq("id", id).maybeSingle() : { data: null };
  if (!canDecide(role, pay)) return await answer(cq, pay?.method === "cash" ? "Faqat administrator yoki egasi" : "Faqat egasi tasdiqlaydi");
  const who = [cq.from.first_name, cq.from.last_name].filter(Boolean).join(" ") || (role === "owner" ? "Egasi" : "Administrator");
  const r = await decidePayment(id, ok, cq.from.id, who);
  if (cq.message) await tg("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
  if (!r.done) return await answer(cq, r.status === "missing" ? "To‘lov topilmadi" : "Bu to‘lov allaqachon ko‘rib chiqilgan");
  if (role !== "owner") await cashTakenAlert(who, pay, r);
  return await answer(cq, ok ? "Tasdiqlandi ✅" : "Rad etildi");
}
async function paidMessage(p: Row, list: Row[], lessons: Record<string, Row>, receipt: Receipt | null, balance: number) {
  const s = await settings();
  const lines = ["🎉 <b>To‘lov tasdiqlandi!</b>", ""];
  for (const b of list) { const l = lessons[b.lesson_id]; lines.push(`👦 ${esc(b.child_name)} — ${l ? fmtWhen(l.starts_at) : "dars kuni keyinroq aytiladi"}`); }
  lines.push(...centerLines(s));
  if (receipt) lines.push("", `🧾 Kvitansiya №${kvNo(receipt.number)} · balans ${sum(balance)} so‘m (1-oy to‘loviga hisoblanadi)`);
  if (list[0]?.access_until) lines.push("", `🐻 Super Ayiq uyg‘ondi! Har kuni 1 ta tez aytish — ayiqcha o‘sadi. Ilova ${fmtWhen(list[0].access_until)} gacha ochiq.`);
  return await send(p.telegram_id, lines.join("\n"), inline([[app("🐻 Super Ayiq’ni ochish")]]));
}

const STATUS_LINE: Record<string, string> = {
  pending_payment: "⏳ To‘lov kutilmoqda", check_sent: "🔎 Chek tekshirilmoqda", paid: "✅ To‘langan", attended: "🎓 Darsga keldi",
  no_show: "😔 Darsga kelmadi", converted: "🎉 Asosiy kursda", expired: "⌛ Bron muddati o‘tdi",
};
async function showMenu(p: Row) {
  const [list, kids] = await Promise.all([parentBookings(p.telegram_id), kidsFor(p.telegram_id)]);
  if (!list.length && !kids.length) return await welcome(p);
  const now = Date.now();
  const lines = ["📋 <b>Yozuvlaringiz</b>", ""];
  const rows: Row[][] = [];
  let open = false, needDay = false;
  for (const c of kids) {
    const ok = childOpen(c, now);
    if (ok) open = true;
    const noDay = c.status === "trial" && !list.some((b) => b.child_id === c.id && b.status !== "expired");
    if (noDay) needDay = true;
    lines.push(`🐻 <b>${esc(c.name)}</b> — ${c.status === "student" ? "o‘quvchi" : ok ? `Super Ayiq ${fmtShort(c.access_until)} gacha ochiq${noDay ? " · sinov darsi kunini tanlang" : ""}` : noDay ? "sinov darsi kunini tanlang — ayiqcha yana uyg‘onadi" : c.status === "trial" ? "sinov muddati tugadi" : "to‘lovdan keyin ochiladi"}`);
  }
  if (needDay) rows.push([app("📅 Sinov darsi kunini tanlash", "#book")]);
  if (list.length) lines.push("");
  for (const b of list.slice(0, 6)) {
    let st = STATUS_LINE[b.status] ?? b.status;
    if (b.status === "pending_payment" && b.hold_until) st += ` (${fmtTime(b.hold_until)} gacha)`;
    if (b.want_main_at && b.status !== "converted") st += " · asosiy kursga ariza berilgan";
    lines.push(`📅 ${esc(b.child_name)}${b.lesson ? ` — ${fmtWhen(b.lesson.starts_at)}` : ""}`, `    ${st}`);
    if (b.status === "pending_payment") rows.push([app(`💳 ${b.child_name}: Payme orqali to‘lash`)]);
    if (canMove(b, now)) rows.push([cb(`🔁 ${b.child_name}: darsni ko‘chirish`, `RS:${b.code}`)]);
    if (["attended", "no_show"].includes(b.status) && !b.want_main_at) rows.push([cb(`✅ ${b.child_name}: asosiy kursga yozilish`, `MAIN:${b.code}`)]);
    if (b.status === "expired") rows.push([cb(`🔄 ${b.child_name}: qayta band qilish`, `RB:${b.code}`)]);
  }
  if (open) rows.unshift([app("🐻 Super Ayiq’ni ochish")]);
  rows.push([cb("➕ Yana bir farzandni yozish", "NEW")]);
  return await send(p.telegram_id, lines.join("\n"), inline(rows));
}
async function startMove(p: Row, b: Row) {
  if (!canMove(b)) {
    const late = b.lesson && Date.parse(b.lesson.starts_at) - Date.now() < MOVE_BEFORE_MIN * 60000;
    return await send(p.telegram_id, b.status === "paid" && !late && (b.reschedules ?? 0) >= 1 ? "Bepul ko‘chirish allaqachon ishlatilgan. Savol bo‘lsa, operatorimiz yordam beradi." : late ? "Darsga 3 soatdan kam vaqt qoldi — endi ko‘chirib bo‘lmaydi." : "Bu yozuvni ko‘chirib bo‘lmaydi.");
  }
  return await askLessons(p, b);
}
async function doMove(p: Row, b: Row, id8: string) {
  if (!canMove(b)) return await startMove(p, b);
  const lesson = (await openLessons(b.lesson_id)).find((l) => l.id.startsWith(id8));
  if (!lesson) return await askLessons(p, b, "Bu darsda joy qolmadi.");
  await moveBooking(b, lesson);
  await crmBooking(b, p, lesson);
  return await send(p.telegram_id, `✅ Dars ko‘chirildi: <b>${esc(b.child_name)}</b> — ${fmtWhen(lesson.starts_at)}${b.status === "paid" ? "\nBepul ko‘chirish ishlatildi." : ""}`, inline([[cb("📋 Mening yozuvlarim", "MENU")]]));
}
// Another lesson for a booking (the one free reschedule of a paid one moves Lite and the credit along).
async function moveBooking(b: Row, lesson: Row) {
  const patch: Row = { lesson_id: lesson.id, updated_at: new Date().toISOString() };
  if (b.status === "paid") {
    const until = lessonEnd(lesson) + AFTER_MS;
    const child = b.child_id ? await childById(b.child_id) : null;
    Object.assign(patch, { reschedules: (b.reschedules ?? 0) + 1, access_until: iso(accessEnd(until, child)), credit_until: await creditEnd(until) });
    if (child) await openTrial(child, until);
  }
  await db.from("sik_bookings").update(patch).eq("id", b.id);
  await db.from("sik_sent").delete().eq("booking_id", b.id).in("kind", ["r24", "r2"]);
  Object.assign(b, patch, { lesson });
}
async function rebook(p: Row, b: Row) {
  if (b.status !== "expired") return await showMenu(p);
  await saveParent(p, { state: "lesson", state_data: { child_name: b.child_name, child_age: b.child_age } });
  return await askLessons(p);
}
async function wantMain(p: Row, b: Row) {
  if (b.status === "converted") return await send(p.telegram_id, "Farzandingiz allaqachon asosiy kursda 🎉");
  if (!PAID.includes(b.status)) return await send(p.telegram_id, "Avval sinov paketini to‘lang — keyin asosiy kursga yozilish mumkin.");
  const s = await settings();
  await markKept([b], s);
  const o = offer(s, b);
  if (!b.want_main_at) {
    const at = new Date().toISOString();
    await db.from("sik_bookings").update({ want_main_at: at, updated_at: at }).eq("id", b.id);
    b.want_main_at = at;
    await crmBooking(b, p, b.lesson ?? null);
    await toOperators(`sik-main:${b.id}`, p, `⭐ SIK: ASOSIY KURSGA YOZILMOQCHI · ${b.child_name}, ${b.child_age} yosh · 1-oy ${sum(o.final)} so‘m`);
    await ownersAlert(["⭐ <b>Super Intellekt Kids → asosiy kurs</b>", `👤 ${esc(parentName(p))} · ${esc(p.phone ?? "")}`, `👦 ${esc(b.child_name)}, ${b.child_age} yosh`, `💰 1-oy: ${sum(o.final)} so‘m${o.credit ? " (99 000 hisobga olingan)" : ""}`, "", `<a href="${CRM_SITE}">CRM</a> → «Super Intellekt Kids»`].join("\n"), null);
  }
  return await send(p.telegram_id, `✅ Rahmat! Operatorimiz tez orada qo‘ng‘iroq qilib, guruh va vaqtni kelishib oladi.${o.credit && o.until ? `\n🎁 ${sum(o.credit)} so‘m chegirma ${fmtWhen(o.until)} gacha saqlanadi.` : ""}`);
}

// ---------- the administrator's family invite (QR / link / 6-digit code) ----------
async function redeemInvite(p: Row, code: string) {
  const day = tday();
  if (p.code_fail_day === day && Number(p.code_fails) >= CODE_TRIES) return await send(p.telegram_id, "Bugun juda ko‘p noto‘g‘ri kod yuborildi. Ertaga qayta urinib ko‘ring yoki administratordan havolani Telegram orqali yuborishni so‘rang.");
  const { data: inv } = await db.from("sik_invites").select("*").eq("code", code).maybeSingle();
  const mine = !!inv?.used_by && Number(inv.used_by) === Number(p.telegram_id);
  if (!inv || (inv.used_by && !mine)) {
    await saveParent(p, { code_fails: p.code_fail_day === day ? Number(p.code_fails || 0) + 1 : 1, code_fail_day: day });
    return await send(p.telegram_id, inv ? "Bu kod allaqachon ishlatilgan. Administratordan yangi kod so‘rang." : "Bunday kod topilmadi. Kodni tekshirib qayta yuboring yoki administratordan so‘rang.");
  }
  if (mine) return await showMenu(p);
  if (Date.parse(inv.created_at) < Date.now() - INVITE_DAYS * 86400000) return await send(p.telegram_id, "Bu kodning muddati o‘tgan. Administratordan yangi kod so‘rang.");
  const at = new Date().toISOString();
  const { data: took } = await db.from("sik_invites").update({ used_by: p.telegram_id, used_at: at }).eq("code", code).is("used_by", null).select("code");
  if (!took?.length) return await send(p.telegram_id, "Bu kod allaqachon ishlatilgan. Administratordan yangi kod so‘rang.");
  const k = phoneKey(inv.phone);
  await saveParent(p, { parent_name: p.parent_name ?? inv.parent_name ?? null, ...(k && !p.phone ? { phone: `+998${k}`, phone_key: k } : {}), source: p.source ?? (inv.teacher_id ? "teacher" : "admin"), state: "done", state_data: {} });
  // read after the phone is saved: a Tez aytish child that came with this phone is found by name, not made twice
  const kidsBefore = await childrenOf(p.telegram_id);
  const lesson = inv.lesson_id ? (await lessonsById([inv.lesson_id]))[inv.lesson_id] ?? null : null;
  const price = (await settings()).prices.price;
  const made: Row[] = [];
  let paidCount = 0;
  for (const raw of Array.isArray(inv.children) ? inv.children : []) {
    const name = cleanName(raw?.name), age = intIn(raw?.age, 3, 18);
    if (!name || !age) continue;
    const child = kidsBefore.find((c) => c.name.toLowerCase() === name.toLowerCase()) ?? await newChild(p.telegram_id, name, age);
    let b: Row | null = child.status === "student" ? null : await liveBookingOf(child.id);
    if (child.status === "student" || b) { made.push({ child, b }); continue; }
    if (lesson) {
      b = await createBooking({ parent_id: p.telegram_id, child_id: child.id, child_name: name, child_age: age, lesson_id: lesson.id, status: inv.paid ? "paid" : "pending_payment", hold_until: inv.paid ? null : iso(Date.now() + HOLD_MIN * 60000), source: "admin" });
      if (inv.paid) { await bookingPaid(b, lesson, Number(inv.created_by) || null, price); paidCount++; }
      await crmBooking(b, p, lesson);
    } else if (inv.paid) { await openTrial(child, Date.now() + AFTER_MS); paidCount++; }
    made.push({ child, b });
  }
  if (!made.length) return await showMenu(p);
  if (inv.teacher_id) return await teacherInviteTaken(p, inv, made.map((x) => x.child));
  const names = made.map((x) => esc(x.child.name)).join(", ");
  if (inv.paid) {
    // The cash the administrator took at the meeting: a receipt and the family's balance (as a card payment would).
    if (paidCount) {
      const amount = price * paidCount;
      const receipt = await kvReceipt({ payer: parentName(p), child: made.map((x) => x.child.name).join(", "), phone: p.phone ?? null, trial: true, amount, method: "Naqd", paidAt: inv.created_at });
      if (await moneyLine({ parent_id: p.telegram_id, kind: "cash", amount, note: "Sinov darsi to‘lovi (naqd)", ref: `inv:${inv.code}`, receipt_id: realReceiptId(receipt), created_by: Number(inv.created_by) || null })) {
        await notice(p.telegram_id, "payment", "Sinov darsi to‘lovi qabul qilindi", `+${sum(amount)} so‘m (naqd)`, { amount, receipt: receipt?.view ?? null });
      }
    }
    const until = made.map((x) => x.child.access_until).filter(Boolean).sort().pop();
    return await send(p.telegram_id, [`✅ Xush kelibsiz, ${esc(parentName(p))}!`, `<b>${names}</b> — Super Intellekt Kids oilasida.`, lesson ? `📅 Sinov darsi: ${fmtWhen(lesson.starts_at)}` : "", "", `🐻 Super Ayiq uyg‘ondi! Har kuni 1 ta tez aytish — ayiqcha o‘sadi.${until ? ` Ilova ${fmtWhen(until)} gacha ochiq.` : ""}`].filter((x) => x !== "").join("\n"), inline([[app("🐻 Super Ayiq’ni ochish")]]));
  }
  return await send(p.telegram_id, `✅ Xush kelibsiz, ${esc(parentName(p))}! <b>${names}</b> ro‘yxatga olindi.\n${made[0].b ? "📅 Joy band qilindi — to‘lov ilovada, Payme orqali." : "📅 Sinov darsi kuni va to‘lov — ilovada."}`, inline([[app("🐻 Super Ayiq’ni ochish")]]));
}

// A teacher's invitation (sik-teacher «+ O‘quvchi», owner 2026-11-30): the children are his students at once — Super
// Ayiq always open; a child that already has a teacher keeps him. A Tez aytish student he invited comes with his
// results (sik_legacy_attach). The teacher and the owners hear it from the sik-teacher tick (the link waits there with
// told_at empty).
async function teacherInviteTaken(p: Row, inv: Row, kids: Row[]) {
  const teacher = Number(inv.teacher_id);
  const at = new Date().toISOString();
  for (const child of kids) {
    if (!dryOut()) {
      if (child.status !== "student") await db.from("sik_children").update({ status: "student", access_until: null, updated_at: at }).eq("id", child.id);
      const { error } = await db.from("sik_teacher_students").upsert({ child_id: child.id, teacher_id: teacher, since: at, set_by: teacher, how: "invite" }, { onConflict: "child_id", ignoreDuplicates: true });
      if (error) console.error("teacher link", error.code);
    }
    child.status = "student";
    await award(child.id, "welcome", WELCOME_POINTS, "welcome", "Xush kelibsiz");
  }
  let brought = 0;
  if (inv.legacy_id && kids[0] && !dryOut()) {
    const { error } = await db.rpc("sik_legacy_attach", { p_legacy: inv.legacy_id, p_child: kids[0].id });
    if (error) console.error("legacy attach", error.code);
    else brought = await pointsOf(kids[0].id);
  }
  const { data: t } = await db.from("sik_staff").select("name,username").eq("telegram_id", teacher).maybeSingle();
  const who = t?.name ? `ustoz ${t.name}` : t?.username ? `ustoz @${t.username}` : "ustozingiz";
  const lines = [`✅ Xush kelibsiz, ${esc(parentName(p))}!`, `<b>${kids.map((c) => esc(c.name)).join(", ")}</b> — ${esc(who)} o‘quvchisi, Super Intellekt Kids oilasida 🎉`];
  if (brought) lines.push(`⭐ Tez aytishdagi natijalari saqlandi: <b>${brought} ball</b>.`);
  lines.push("", `🐻 ${await studentLine(kids[0]?.id)}`);
  return await send(p.telegram_id, lines.join("\n"), inline([[app("🐻 Super Ayiq’ni ochish")]]));
}
// The children of the old Tez aytish platform that came to this parent with their results (sik_legacy_students).
async function legacyKidsOf(parentId: number): Promise<Row[]> {
  const { data, error } = await db.from("sik_legacy_students").select("child_id,name").eq("parent_id", parentId).not("child_id", "is", null).limit(10);
  if (error) console.error("legacy kids", error.code);
  return data ?? [];
}

// ---------- staff ----------
async function teacherRequest(p: Row) {
  if (await roleOf(p.telegram_id)) return await send(p.telegram_id, "Sizda «Boshqaruv» ochiq ✅", inline([[app("📋 Boshqaruv", "#staff")]]));
  // Teachers have a bot of their own (owner, 2026-11-30; function sik-teacher): once it is set up, /ustoz leads there.
  const { data: tb } = await db.from("sik_settings").select("value").eq("key", "teacher_bot").maybeSingle();
  const teacherBot = String(tb?.value?.username ?? "");
  if (/^\w{5,64}$/.test(teacherBot)) {
    return await send(p.telegram_id, `👩‍🏫 Ustozlar uchun alohida bot bor: @${teacherBot}\nO‘sha yerda Start bosing va raqamingizni yuboring — rahbar tasdiqlagach, profilingiz ochiladi.`, inline([[{ text: "👩‍🏫 Ustozlar botini ochish", url: `https://t.me/${teacherBot}` }]]));
  }
  const { data: found } = await db.from("sik_staff").select("status").eq("telegram_id", p.telegram_id).maybeSingle();
  if (found?.status === "pending") return await send(p.telegram_id, "So‘rovingiz egasiga yuborilgan — tasdiqlashini kuting 🙏");
  await db.from("sik_staff").upsert({ telegram_id: p.telegram_id, role: "teacher", name: p.tg_name, username: p.username, status: "pending", created_at: new Date().toISOString(), decided_at: null, decided_by: null });
  const text = `👩‍🏫 <b>Super Intellekt Kids: xodim so‘rovi</b>\n${esc(p.tg_name ?? "")}${p.username ? ` (@${esc(p.username)})` : ""}\n\nTasdiqlasangiz, u darslarni ko‘rib, «Keldi» belgilab, hisobot yubora oladi. Administrator qilish — «Boshqaruv» → «Xodimlar».`;
  let delivered = 0;
  for (const chat of await ownerIds()) { const r = await send(chat, text, inline([[cb("✅ Tasdiqlash", `ST:OK:${p.telegram_id}`), cb("❌ Rad etish", `ST:NO:${p.telegram_id}`)]])); if (r.ok) delivered++; }
  if (!delivered) await ownersAlert(`${text}\n\nTasdiqlash: bot → «Boshqaruv» → «Xodimlar».`, null);
  return await send(p.telegram_id, "✅ So‘rov yuborildi. Egasi tasdiqlagach, «Boshqaruv» ochiladi.");
}
async function staffDecision(cq: Row, ok: boolean, id: number) {
  if (!(await ownerIds()).includes(cq.from.id)) return await answer(cq, "Faqat egasi");
  if (!Number.isSafeInteger(id) || id <= 0) return await answer(cq);
  await setStaff(id, ok ? "active" : "removed", null, cq.from.id);
  if (cq.message) await tg("editMessageText", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: `${esc(cq.message.text ?? "")}\n\n${ok ? "✅ Tasdiqlandi" : "❌ Rad etildi"}`, parse_mode: "HTML" });
  return await answer(cq, ok ? "Tasdiqlandi" : "Rad etildi");
}
async function setStaff(id: number, status: string, role: string | null, by: number) {
  await db.from("sik_staff").update({ status, ...(role ? { role } : {}), decided_at: new Date().toISOString(), decided_by: by }).eq("telegram_id", id);
  if (status === "active") await send(id, "✅ Siz Super Intellekt Kids xodimisiz. Darslar, «Keldi» va hisobotlar — «Boshqaruv»da.", inline([[app("📋 Boshqaruv", "#staff")]]));
}
async function adminButton(p: Row) {
  return (await roleOf(p.telegram_id)) ? await send(p.telegram_id, "📋 Boshqaruv:", inline([[app("📋 Boshqaruv", "#staff")]])) : await send(p.telegram_id, "Bu bo‘lim faqat xodimlar uchun. Xodim bo‘lsangiz, /ustoz yuboring.");
}

// ---------- the daily DZ, reported by tez-aytish-api ----------
// probe: may this Telegram user run a voice check now (an open child), and is today's DZ done?
// Otherwise a checked try: the first passed try of the Tashkent day counts (5 + stars); a better try later the same
// day adds the missing stars, so a day gives at most 8 points; every 7th day in a row adds 20.
async function dzHook(req: Request): Promise<Response> {
  if (!TOKEN || !constEq(req.headers.get("x-sik-dz") ?? "", await sha256Hex(`sik-dz:${TOKEN}`))) return json({ ok: false, error: "forbidden" }, 403);
  const body = await req.json().catch(() => null);
  const tgId = Number(body?.tg);
  if (!body || typeof body !== "object" || !Number.isSafeInteger(tgId) || tgId <= 0) return json({ ok: false, error: "bad" }, 400);
  const childId = String(body.child ?? "");
  if (body.probe === true) return json(await probeDz(tgId, childId));
  const stars = intIn(body.stars, 0, 3), twister = intIn(body.twister, 1, 100000);
  if (stars === null) return json({ ok: false, error: "bad" }, 400);
  return json(await recordDz(tgId, childId, twister, stars, body.passed === true));
}
async function openChildFor(tgId: number, childId: string, now = Date.now()): Promise<Row | null> {
  const live = (await kidsFor(tgId)).filter((c) => childOpen(c, now));
  const paid = await obunaStates(live.filter((c) => c.status === "student").map((c) => c.id));
  const kids = live.filter((c) => !obunaClosed(paid[c.id]));
  return childId ? kids.find((k) => k.id === childId) ?? null : kids[0] ?? null;
}
async function probeDz(tgId: number, childId: string) {
  const c = await openChildFor(tgId, childId);
  if (!c) return { ok: true, open: false };
  const { data: had } = await db.from("sik_dz").select("stars").eq("child_id", c.id).eq("day", tday()).maybeSingle();
  return { ok: true, open: true, child: c.id, name: c.name, age: c.age, done: had ? Number(had.stars) : null };
}
async function recordDz(tgId: number, childId: string, twister: number | null, stars: number, passed: boolean) {
  const now = Date.now();
  const c = await openChildFor(tgId, childId, now);
  if (!c) return { ok: false, error: "no_access" };
  if (stars < 1 && !passed) return { ok: true, recorded: false, retry: true, child: c.id };
  const day = tday(now);
  const before = await pointsOf(c.id);
  const { data: had } = await db.from("sik_dz").select("stars,points").eq("child_id", c.id).eq("day", day).maybeSingle();
  if (had) {
    if (stars <= Number(had.stars)) return { ok: true, recorded: false, already: true, child: c.id, stars: had.stars, total: before, level: levelOf(before) };
    const { data: up } = await db.from("sik_dz").update({ stars, points: DZ_BASE + stars, twister_id: twister }).eq("child_id", c.id).eq("day", day).lt("stars", stars).select("child_id");
    if (!up?.length) return { ok: true, recorded: false, already: true, child: c.id, total: before, level: levelOf(before) };
    const add = stars - Number(had.stars);
    await award(c.id, "dz", add, `dz:${day}:${stars}`, `Tez aytish ${stars}⭐`);
    const total = before + add, level = levelOf(total), levelUp = level > levelOf(before);
    if (levelUp) {
      await send(tgId, `🐻 ${esc(c.bear_name)} o‘sdi: <b>${level}-daraja — ${LEVEL_NAMES[level - 1]}</b>! (${esc(c.name)}, ${stars}⭐)`, inline([[app("🐻 Super Ayiq")]]));
      await notice(tgId, "level", `${level}-daraja: ${LEVEL_NAMES[level - 1]}`, `${c.bear_name} o‘sdi (${c.name})`, { level }, c.id);
    }
    return { ok: true, recorded: true, upgraded: true, child: c.id, stars, points: add, total, level, levelUp };
  }
  const pts = DZ_BASE + stars;
  const { error } = await db.from("sik_dz").insert({ child_id: c.id, day, twister_id: twister, stars, points: pts });
  if (error) return { ok: true, recorded: false, already: true, child: c.id, total: before, level: levelOf(before) };
  await award(c.id, "dz", pts, `dz:${day}`, `Tez aytish ${stars}⭐`);
  const streak = await streakOf(c.id, day);
  let bonus = 0;
  if (streak > 0 && streak % STREAK_DAYS === 0 && await award(c.id, "streak", STREAK_BONUS, `streak:${day}`, `${streak} kun ketma-ket`)) bonus = STREAK_BONUS;
  const total = before + pts + bonus, level = levelOf(total), levelUp = level > levelOf(before);
  const lines = [`🎙 <b>${esc(c.name)}</b> bugungi tez aytishni ${stars ? `${"⭐".repeat(stars)} bilan aytdi` : "aytdi"}: <b>+${pts} ball</b>`];
  if (bonus) lines.push(`🔥 ${streak} kun ketma-ket — yana <b>+${bonus} ball</b>!`);
  else if (streak > 1) lines.push(`🔥 ${streak} kun ketma-ket`);
  lines.push(levelUp ? `🐻 ${esc(c.bear_name)} o‘sdi: <b>${level}-daraja — ${LEVEL_NAMES[level - 1]}</b>!` : `🐻 ${esc(c.bear_name)}: ${level}-daraja · jami ${total} ball`);
  await send(tgId, lines.join("\n"), inline([[app("🐻 Super Ayiq")]]));
  await notice(tgId, "dz", `+${pts + bonus} ball`, `${c.name}: bugungi tez aytish ${stars ? "⭐".repeat(stars) : "aytildi"}${bonus ? ` · ${streak} kun ketma-ket +${bonus}` : ""}${levelUp ? ` · ${level}-daraja: ${LEVEL_NAMES[level - 1]}!` : ""}`, { stars, points: pts + bonus }, c.id);
  return { ok: true, recorded: true, child: c.id, stars, points: pts, bonus, streak, total, level, levelUp };
}

// ---------- tick (pg_cron, every 5 minutes) ----------
async function tick() {
  const now = Date.now();
  const out: Record<string, number> = { expired: 0, hold1: 0, r24: 0, r2: 0, offer0: 0, offer12: 0, closed: 0, abandoned: 0, evening: 0, weekly: 0, referrals: 0, prize: 0, trial: 0 };
  const s = await settings();
  const parents = new Map<number, Row | null>();
  const parent = async (id: number) => { if (!parents.has(id)) parents.set(id, await parentOf(id)); return parents.get(id) ?? null; };

  const { data: held } = await db.from("sik_bookings").select("*").eq("status", "pending_payment").lt("hold_until", iso(now + 60 * 60000)).limit(100);
  const heldLessons = await lessonsById((held ?? []).map((b: Row) => b.lesson_id));
  for (const b of held ?? []) {
    const p = await parent(b.parent_id);
    if (!p) continue;
    if (Date.parse(b.hold_until) <= now) {
      if (!dryOut()) {
        const { data: done } = await db.from("sik_bookings").update({ status: "expired", updated_at: iso(now) }).eq("id", b.id).eq("status", "pending_payment").select("id");
        if (!done?.length) continue;
      }
      b.status = "expired";
      out.expired++;
      await crmBooking(b, p, heldLessons[b.lesson_id] ?? null);
      await send(p.telegram_id, `⌛ <b>${esc(b.child_name)}</b> uchun bron muddati tugadi va joy bo‘shatildi.\nYangi joyni ilovada band qilasiz, to‘lov Payme orqali.`, inline([[app("🐻 Qayta band qilish")]]));
      await notice(p.telegram_id, "lesson", "Bron muddati tugadi", `${b.child_name}: joy bo‘shatildi. Yangi joyni ilovada band qilasiz.`, {}, b.child_id ?? null);
      await toOperators(`sik-unpaid:${b.id}`, p, `⭐ SIK: to‘lov qilmadi (bron muddati o‘tdi) · ${b.child_name}, ${b.child_age} yosh`);
    } else if (await claim(b.id, "hold1")) {
      out.hold1++;
      await send(p.telegram_id, `⏳ <b>${esc(b.child_name)}</b> uchun joy yana 1 soat saqlanadi. To‘lov ilovada, Payme orqali.`, inline([[app("💳 Payme orqali to‘lash")]]));
    }
  }

  // Paid trials whose Lite is open or closed less than a day ago (access_until = lesson end + 48 h).
  const { data: active } = await db.from("sik_bookings").select("*").in("status", ["paid", "attended", "no_show"]).gt("access_until", iso(now - 24 * 3600_000)).order("access_until").limit(500);
  const lessons = await lessonsById((active ?? []).map((b: Row) => b.lesson_id));
  await markKept(active ?? [], s);
  for (const b of active ?? []) {
    const l = lessons[b.lesson_id];
    if (!l || l.status === "cancelled") continue;
    const start = Date.parse(l.starts_at), end = lessonEnd(l);
    if (b.status === "paid" && start > now) {
      const p = await parent(b.parent_id);
      if (!p) continue;
      if (start - now <= 2 * 3600_000) {
        if (await claim(b.id, "r2")) { out.r2++; await send(p.telegram_id, [`🔔 <b>2 soatdan keyin sinov darsi!</b>`, `👦 ${esc(b.child_name)} — bugun ${fmtTime(l.starts_at)}`, ...centerLines(s), "", "Kechikmang — dars o‘z vaqtida boshlanadi 🙂"].join("\n")); }
      } else if (start - now <= 24 * 3600_000 && start - Date.parse(b.paid_at ?? b.created_at) > 26 * 3600_000) {
        if (await claim(b.id, "r24")) {
          out.r24++;
          await send(p.telegram_id, [`⏰ <b>Eslatma: sinov darsi yaqin!</b>`, `👦 ${esc(b.child_name)} — ${fmtWhen(l.starts_at)}`, ...centerLines(s), "", "Super Ayiq bilan bugungi tez aytishni ham unutmang 😉"].join("\n"), inline([[app("🐻 Super Ayiq")]]));
          await notice(p.telegram_id, "lesson", "Sinov darsi yaqin", `${b.child_name} — ${fmtWhen(l.starts_at)}${s.center.address ? ` · ${s.center.address}` : ""}`, {}, b.child_id ?? null);
        }
      }
      continue;
    }
    if (start > now) continue;
    const offerButtons = inline([...(b.want_main_at ? [] : [[cb("✅ Asosiy kursga yozilish", `MAIN:${b.code}`)]]), [app("🐻 Super Ayiq")]]);
    if (b.access_until && Date.parse(b.access_until) <= now) {
      const child = b.child_id ? await childById(b.child_id) : null;
      if (child && childOpen(child, now)) continue; // still open: a later booking or the main course
      if (await claim(b.id, "closed")) {
        const p = await parent(b.parent_id);
        if (!p) continue;
        out.closed++;
        await send(p.telegram_id, `📱 <b>${esc(b.child_name)}</b> uchun sinov muddati tugadi. Super Ayiq kutib qoladi 🐻\n\nAsosiy kursda bloging, matematika va tez aytish davom etadi — guruhlarda joy cheklangan.`, b.want_main_at ? {} : inline([[cb("✅ Asosiy kursga yozilish", `MAIN:${b.code}`)]]));
        await notice(p.telegram_id, "trial_end", "Sinov muddati tugadi", `${b.child_name}: Super Ayiq asosiy kursda davom etadi.`, {}, b.child_id ?? null);
      }
      continue;
    }
    if (b.want_main_at) continue;
    if (end + 2 * 3600_000 <= now && b.status !== "no_show" && !b.report && await claim(b.id, "offer0")) {
      const p = await parent(b.parent_id);
      if (p) { out.offer0++; await send(p.telegram_id, `${b.status === "attended" ? `🙏 ${esc(b.child_name)} sinov darsiga kelgani uchun rahmat!` : "🙏 Sinov darsi uchun rahmat!"} Taassurotlaringiz qanday?\n\n${offerText(offer(s, b))}`, offerButtons); }
    }
    const left = b.credit_until && !noLastDay(s, b) && !ownPrice(s, b, now) ? Date.parse(b.credit_until) - now : -1; // no «12 hours left» while the price has no last day
    if (end <= now && left > 0 && left <= 12 * 3600_000 && await claim(b.id, "offer12")) {
      const p = await parent(b.parent_id);
      if (p) { out.offer12++; await send(p.telegram_id, `⏳ <b>${esc(b.child_name)}</b> uchun ${sum(s.prices.price)} so‘m chegirma 12 soatdan keyin tugaydi.\n\n${offerText(offer(s, b))}`, offerButtons); }
    }
  }

  // The evening nudge (19:00 Tashkent, only without today's DZ) and the Monday summary (09:00), once per child;
  // at most 150 children a tick, the hour has 12 ticks.
  const local = loc(now), hh = local.getUTCHours(), today = tday(now);
  const evening = hh === 19, monday = hh === 9 && local.getUTCDay() === 1;
  if (evening || monday) {
    const kind = evening ? `eve:${today}` : `week:${today}`;
    const [{ data: kids }, { data: sent }, { data: doneToday }] = await Promise.all([
      db.from("sik_children").select("*").in("status", ["trial", "student"]).limit(1000),
      db.from("sik_child_sent").select("child_id").eq("kind", kind).limit(1000),
      evening ? db.from("sik_dz").select("child_id").eq("day", today).limit(1000) : Promise.resolve({ data: [] }),
    ]);
    const skip = new Set([...(sent ?? []), ...(doneToday ?? [])].map((r: Row) => r.child_id));
    // A child opened in the last 3 hours just heard «Super Ayiq uyg‘ondi» — no «uxlab qoldi» the same evening.
    const paid = await obunaStates((kids ?? []).filter((c: Row) => c.status === "student").map((c: Row) => c.id));
    const due = (kids ?? []).filter((c: Row) => childOpen(c, now) && !obunaClosed(paid[c.id]) && !skip.has(c.id) && !(evening && Date.parse(c.updated_at) > now - 3 * 3600_000)).slice(0, 150);
    const week = monday && due.length ? await totals(due.map((c: Row) => c.id), iso(now - 7 * 86400000)) : {};
    for (const c of due) {
      if (!(await claimChild(c.id, kind))) continue;
      if (evening) {
        out.evening++;
        await send(c.parent_id, `🐻 ${esc(c.bear_name)} uxlab qoldi… <b>${esc(c.name)}</b>, bugungi tez aytish atigi 30 soniya!`, inline([[app("🐻 Uyg‘otish")]]));
        continue;
      }
      const { data: dzs } = await db.from("sik_dz").select("day").eq("child_id", c.id).gte("day", tday(now - 7 * 86400000)).lt("day", today);
      const t = week[c.id] ?? { points: 0, period: 0, coins: 0 }, level = levelOf(t.points);
      out.weekly++;
      await send(c.parent_id, `📊 <b>${esc(c.name)}</b> o‘tgan haftada: <b>+${t.period} ball</b>, ${(dzs ?? []).length} kun tez aytish.\n🐻 ${esc(c.bear_name)} — ${level}-daraja (${LEVEL_NAMES[level - 1]}), jami ${t.points} ball.`, inline([[app("🐻 Super Ayiq")]]));
      await notice(c.parent_id, "weekly", "Haftalik natija", `${c.name}: +${t.period} ball, ${(dzs ?? []).length} kun tez aytish · ${level}-daraja`, {}, c.id);
    }
  }

  // The trial's price stays on the family's balance as a credit for the first month; when the course was not bought
  // with it (48 h after the lesson; 14 days more when the parent asked for the course), it pays for the trial lesson.
  const DAY = 86400000;
  const [{ data: plain }, { data: asked }] = await Promise.all([
    db.from("sik_bookings").select("id,parent_id,child_id,child_name,paid_amount,credit_until").in("status", ["paid", "attended", "no_show"]).not("paid_amount", "is", null).is("want_main_at", null).lt("credit_until", iso(now)).gt("credit_until", iso(now - 2 * DAY)).limit(200),
    db.from("sik_bookings").select("id,parent_id,child_id,child_name,paid_amount,credit_until").in("status", ["paid", "attended", "no_show"]).not("paid_amount", "is", null).not("want_main_at", "is", null).lt("credit_until", iso(now - 14 * DAY)).gt("credit_until", iso(now - 16 * DAY)).limit(200),
  ]);
  const trials: Row[] = noLastDay(s) ? [] : (await markKept([...(plain ?? []), ...(asked ?? [])], s)).filter((b) => !noLastDay(s, b));
  // Paid after the offer's last day: the money has bought the online month and the demo lesson. It leaves the balance once the
  // lesson is over (until then it pays for the seat), also when the child has gone on to the course.
  if (offerOver(s, now)) {
    const { data: late } = await db.from("sik_bookings").select("id,parent_id,child_id,child_name,paid_amount,credit_until").in("status", PAID).not("paid_amount", "is", null)
      .gte("paid_at", s.first!.until).gt("paid_at", iso(now - 60 * DAY)).lt("credit_until", iso(now + AFTER_MS)).order("paid_at", { ascending: false }).limit(200);
    const seen = new Set(trials.map((b) => b.id));
    for (const b of (await markKept(late ?? [], s)).filter((x) => ownPrice(s, x, now))) { if (seen.has(b.id)) trials.splice(trials.findIndex((x) => x.id === b.id), 1); trials.push({ ...b, own: true }); }
  }
  for (let i = 0; i < trials.length; i += 100) {
    const part = trials.slice(i, i + 100);
    const { data: done } = await db.from("sik_money").select("ref").in("ref", part.map((b: Row) => `trial:${b.id}`));
    const had = new Set((done ?? []).map((r: Row) => r.ref));
    for (const b of part) {
      if (had.has(`trial:${b.id}`) || !(Number(b.paid_amount) > 0)) continue;
      if (!(await moneyLine({ parent_id: b.parent_id, child_id: b.child_id, kind: "trial", amount: -Number(b.paid_amount), note: `Sinov darsi: ${b.child_name}`, ref: `trial:${b.id}` }))) continue;
      out.trial++;
      await notice(b.parent_id, "money", "Sinov darsi hisobdan yechildi", `${b.child_name}: −${sum(Number(b.paid_amount))} so‘m (${b.own ? "onlayn oy va demo dars uchun" : "asosiy kursga yozilmadingiz"})`, {}, b.child_id);
    }
  }

  // The trial's money waiting on a balance (paid before a lesson day, or a seat held after paying) — see useBalance.
  // Candidates: families with a child who never had Super Ayiq or with a held seat, and with any money line.
  {
    const [{ data: fresh }, { data: seatsHeld }] = await Promise.all([
      db.from("sik_children").select("parent_id").eq("status", "new").gte("created_at", iso(now - 90 * DAY)).limit(300),
      db.from("sik_bookings").select("parent_id").eq("status", "pending_payment").limit(100),
    ]);
    const cand = [...new Set([...(fresh ?? []), ...(seatsHeld ?? [])].map((r: Row) => Number(r.parent_id)))].slice(0, 150);
    if (cand.length) {
      const { data: rich } = await db.from("sik_money").select("parent_id").in("parent_id", cand).limit(1000);
      for (const id of [...new Set<number>((rich ?? []).map((r: Row) => Number(r.parent_id)))].slice(0, 30)) {
        const p = await parent(id);
        if (!p) continue;
        const r = await useBalance(p, s);
        if (!r.paid.length && !r.opened.length) continue;
        out.balance = (out.balance ?? 0) + r.paid.length + r.opened.length;
        await balanceNews(p, r, s);
      }
    }
  }
  // An online month has just been paid: the bot says so too (the parent may still be in Payme) and leads to the demo
  // lesson; the operators hear of the new family once.
  if (s.start) {
    const { data: online } = await db.from("sik_children").select("*").eq("status", "trial").gt("online_until", iso(now)).gt("updated_at", iso(now - DAY)).limit(100);
    for (const c of online ?? []) {
      if (!(await claimChild(c.id, "online_hi"))) continue;
      const p = await parent(c.parent_id);
      if (!p) continue;
      out.online = (out.online ?? 0) + 1;
      const day = !(await liveBookingOf(c.id));
      await crmProspect(p, day ? "Onlayn oy to‘langan — demo kunini tanlamagan" : "Onlayn oy to‘langan");
      await toOperators(`sik-online:${c.id}`, p, `⭐ SIK: onlayn oyni to‘ladi — demo darsga yozing · ${c.name}, ${c.age} yosh`);
      await send(c.parent_id, [`🎉 <b>To‘lov qabul qilindi!</b>`, `🐻 ${esc(c.name)}: Super Ayiq ${fmtDay(iso(Date.parse(c.online_until) - 1000))} kuni oxirigacha ochiq.`,
        ...(day ? ["", "🏫 1 ta demo dars ham sizniki: shanba yoki yakshanba, 15:30. Kunni ilovada tanlang yoki o‘z vaqtingizni operatorga yozing."] : [])].join("\n"),
        inline([[app("🐻 Super Ayiq’ni ochish")], ...(day ? [[app("📅 Demo dars kuni", "#book")]] : [])]));
    }
  }
  // Super Ayiq opened by a payment before a lesson day falls asleep after 48 hours: the parent is asked for the day,
  // which the same money pays.
  const { data: slept } = await db.from("sik_children").select("*").eq("status", "trial").lt("access_until", iso(now)).gt("access_until", iso(now - DAY)).limit(100);
  if (slept?.length) {
    const { data: withLesson } = await db.from("sik_bookings").select("child_id").in("child_id", slept.map((c: Row) => c.id)).in("status", PAID);
    const has = new Set((withLesson ?? []).map((b: Row) => b.child_id));
    const anyLesson = (await openLessons()).length > 0;
    for (const c of slept) {
      if (has.has(c.id) || await liveBookingOf(c.id) || !(await claimChild(c.id, "paid_sleep"))) continue;
      out.slept = (out.slept ?? 0) + 1;
      await send(c.parent_id, `🐻 ${esc(c.bear_name ?? "Super Ayiq")} uxlab qoldi. <b>${esc(c.name)}</b> uchun sinov darsi kunini tanlang — ayiqcha yana uyg‘onadi, to‘lov balansingizdan olinadi.${anyLesson ? "" : "\n\nHozircha bo‘sh kun yo‘q — qo‘shilishi bilan xabar beramiz."}`, inline([[anyLesson ? app("📅 Kunni tanlash", "#book") : app("🐻 Super Ayiq")]]));
      await notice(c.parent_id, "trial_end", "Super Ayiq uxlab qoldi", `${c.name}: sinov darsi kunini tanlang — ayiqcha yana uyg‘onadi.`, {}, c.id);
    }
  }

  // A cash request nobody confirmed in 14 days is closed (the parent can send a new one).
  const { data: stale } = await db.from("sik_payments").select("*").eq("status", "pending").eq("method", "cash").lt("created_at", iso(now - 14 * 86400000)).limit(50);
  for (const pay of stale ?? []) {
    if (!dryOut()) {
      const { data: done } = await db.from("sik_payments").update({ status: "rejected", decided_at: iso(now) }).eq("id", pay.id).eq("status", "pending").select("id");
      if (!done?.length) continue;
    }
    out.cash_stale = (out.cash_stale ?? 0) + 1;
    await closeStaffMessages(pay, `💵 Naqd to‘lov so‘rovi (${sum(Number(pay.amount))} so‘m) — 14 kun ichida tasdiqlanmadi, yopildi.`);
    await notice(Number(pay.parent_id), "payment_rejected", "Naqd to‘lov so‘rovi yopildi", `${sum(Number(pay.amount))} so‘m: 14 kun ichida to‘lanmadi. To‘lovni ilovada Payme orqali qilish mumkin.`, { amount: Number(pay.amount) });
  }

  // An invitation whose friend paid while the inviter had no child yet is rewarded later.
  const { data: unpaid } = await db.from("sik_referrals").select("invitee").not("paid_at", "is", null).is("rewarded_at", null).limit(20);
  for (const r of unpaid ?? []) { out.referrals++; await rewardReferral(Number(r.invitee)); }

  // On the 1st at 10:00 the owner gets last month's top students (the first place wins 100 000 so'm).
  if (local.getUTCDate() === 1 && hh === 10) {
    const pm = prevMonth(now);
    const top = await board(true, { since: pm.since, until: pm.until, top: 3 }, now);
    if (top.length && top[0].points > 0) {
      out.prize = 1;
      await ownersAlert([`🏆 <b>Super Intellekt Kids: ${pm.label} oyi reytingi</b>`, ...top.map((r) => `${r.place}. ${esc(r.name)} — ${r.points} ball`), "", `1-o‘rin sovrini — ${sum(PRIZE_SOM)} so‘m. Tanga sifatida berish: bot → «Boshqaruv» → «Tangalar» → «Sovrin».`].join("\n"), `prize:${pm.key}`);
    }
  }

  if (local.getUTCDate() === 1 && hh === 10 && (await settings()).reels) {
    const pm = prevMonth(now), top = await reelTop(pm.since, pm.until, 3), som = (await settings()).reels;
    if (top.length) {
      out.reels = 1;
      await ownersAlert([`🎬 <b>${pm.label} oyining eng yaxshi roliklari</b>`, ...top.map((r, i) => `${i + 1}. ${esc(r.name)}: ${mark1(r.avg)} (№${r.id})`), "", `G‘olibni ilovada tasdiqlang: «Boshqaruv» → «Roliklar». Sovrin ${sum(som)} so‘m.`].join("\n"), `reel:${pm.key}`);
    }
  }

  const { data: quiet } = await db.from("sik_parents").select("*").not("phone", "is", null).is("abandon_notified_at", null).neq("state", "done").neq("state", "code").lt("updated_at", iso(now - 60 * 60000)).limit(50);
  for (const p of quiet ?? []) {
    if (!dryOut()) await db.from("sik_parents").update({ abandon_notified_at: iso(now) }).eq("telegram_id", p.telegram_id);
    const { count } = await db.from("sik_bookings").select("id", { count: "exact", head: true }).eq("parent_id", p.telegram_id);
    if (count) continue;
    out.abandoned++;
    await toOperators(`sik-abandon:${p.telegram_id}`, p, `⭐ SIK: raqam qoldirdi, lekin yozilmadi${p.state === "lesson" ? " (dars tanlamadi)" : ""}`);
  }
  return { ok: true, ...out };
}

// ---------- setup ----------
async function setup(apply: boolean) {
  if (!TOKEN) return { ok: false, error: "SIK_LITE_BOT_TOKEN is not set" };
  const me = await tg("getMe", {});
  const info = await tg("getWebhookInfo", {});
  if (me.ok && me.result?.username && !dryOut()) await setSetting("bot", { username: me.result.username, name: me.result.first_name ?? "" });
  const status: Row = { ok: !!me.ok, username: me.result?.username ?? null, webhook: info.result?.url ?? null, webhookOk: info.result?.url === FN_URL, pending: info.result?.pending_update_count ?? null, lastError: info.result?.last_error_message ?? null };
  if (!apply || !me.ok) return status;
  const hook = await tg("setWebhook", { url: FN_URL, secret_token: await sha256Hex(`sik-lite-webhook:${TOKEN}`), allowed_updates: ["message", "callback_query"], max_connections: 20 });
  const cmds = await tg("setMyCommands", { commands: [{ command: "start", description: "Boshlash" }, { command: "menu", description: "Mening yozuvlarim" }] });
  const menu = await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Super Ayiq", web_app: { url: APP_URL } } });
  const desc = await tg("getMyDescription", {});
  if (desc.ok && !desc.result?.description) await tg("setMyDescription", { description: DESCRIPTION });
  const short = await tg("getMyShortDescription", {});
  if (short.ok && !short.result?.short_description) await tg("setMyShortDescription", { short_description: SHORT_DESCRIPTION });
  return { ...status, setWebhook: !!hook.ok, commands: !!cmds.ok, menuButton: !!menu.ok };
}

// What Telegram shows of the bot before START: its name, texts and picture. Read only; with apply the texts and the logo are set,
// and what stood there before is kept once in sik_settings.face_before.
async function face(apply: boolean) {
  const read = async () => {
    const [name, about, short, me] = await Promise.all([tg("getMyName", {}), tg("getMyDescription", {}), tg("getMyShortDescription", {}), tg("getMe", {})]);
    const photos = me.ok ? await tg("getUserProfilePhotos", { user_id: me.result.id, limit: 1 }) : null;
    return { username: me.result?.username ?? null, name: name.result?.name ?? null, about: about.result?.description ?? null, short: short.result?.short_description ?? null, photos: photos?.result?.total_count ?? null };
  };
  const before = await read();
  if (!apply || !TOKEN || dryOut()) return { ok: !!TOKEN, before };
  const { data: kept } = await db.from("sik_settings").select("key").eq("key", "face_before").maybeSingle();
  if (!kept) await setSetting("face_before", before);
  const s = await settings();
  const about = await tg("setMyDescription", { description: FACE.about(sum(s.start?.som ?? s.prices.price)) }), short = await tg("setMyShortDescription", { short_description: FACE.short });
  let photo: Row = { ok: false, description: "no file" };
  const img = await fetch(FACE.logo, { signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (img?.ok) {
    const f = new FormData();
    f.append("photo", JSON.stringify({ type: "static", photo: "attach://logo" }));
    f.append("logo", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "logo.jpg");
    photo = await fetch(`https://api.telegram.org/bot${TOKEN}/setMyProfilePhoto`, { method: "POST", body: f, signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => ({ ok: false, description: "network" }));
  }
  return { ok: !!about.ok && !!short.ok && !!photo.ok, about: about.description ?? "set", short: short.description ?? "set", photo: photo.description ?? "set", before, after: await read() };
}

// ---------- Mini App API ----------
// A string Telegram signed for this bot's Mini App (initData, or the answer of requestContact): its fields, or null.
async function signedParams(raw: string, maxAge = 86400): Promise<URLSearchParams | null> {
  if (!raw || raw.length > 8192 || !TOKEN) return null;
  const params = new URLSearchParams(raw);
  const hash = (params.get("hash") ?? "").toLowerCase();
  const authDate = Number(params.get("auth_date"));
  const age = Date.now() / 1000 - authDate;
  if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isFinite(authDate) || age > maxAge || age < -60) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), enc.encode(TOKEN));
  return constEq(hex(await hmac(secret, enc.encode(check))), hash) ? params : null;
}
async function verifyInit(raw: string): Promise<Row | null> {
  const params = await signedParams(raw);
  const userText = params?.get("user");
  if (!params || !userText) return null;
  try {
    const u = JSON.parse(userText);
    if (!Number.isSafeInteger(u.id) || u.id <= 0) return null;
    return { id: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(" ").slice(0, 80), username: u.username ?? null };
  } catch {
    return null;
  }
}

async function api(req: Request, action: string, origin: string): Promise<Response> {
  const internal = await isInternal(req);
  if (!internal && !ORIGINS.has(origin)) throw new HttpError(403, "origin");
  const raw = await req.text();
  if (raw.length > (action === "pay_check" ? 6_000_000 : 20000)) throw new HttpError(413, "size");
  let user: Row | null;
  const as = Number(req.headers.get("x-selftest-as"));
  if (internal && Number.isSafeInteger(as) && as > 0) {
    user = { id: as, name: "Selftest", username: null };
  } else user = await verifyInit(req.headers.get("x-telegram-init-data") ?? "");
  if (!user) throw new HttpError(401, "init_data");
  let body: Row = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
  const role = await roleOf(user.id);
  const need = (...roles: string[]) => { if (!role || !roles.includes(role)) throw new HttpError(403, "forbidden"); };
  const ACTIONS: Record<string, () => Promise<Row>> = {
    state: () => apiState(user!, role),
    history: () => apiHistory(user!, body),
    rating: () => apiRating(user!, body),
    bear_name: () => apiBearName(user!, body),
    want_main: () => apiWantMain(user!, body),
    tez_open: () => apiTezOpen(user!, body),
    video: () => apiVideo(user!, body),
    level_save: () => apiLevelSave(user!, body),
    lessons: async () => { need("owner", "admin", "teacher"); return await apiLessons(); },
    lesson: async () => { need("owner", "admin", "teacher"); return await apiLesson(body); },
    attend: async () => { need("owner", "admin", "teacher"); return await apiAttend(user!, body); },
    report: async () => { need("owner", "admin", "teacher"); return await apiReport(user!, body); },
    convert: async () => { need("owner", "admin"); return await apiConvert(body); },
    invite: async () => { need("owner", "admin"); return await apiInvite(user!, body, role); },
    invites: async () => { need("owner", "admin"); return await apiInvites(); },
    kids: async () => { need("owner", "admin"); return await apiKids(body); },
    rating_admin: async () => { need("owner", "admin"); return await apiRatingAdmin(); },
    coins_add: async () => { need("owner"); return await apiCoinsAdd(user!, body); },
    lesson_save: async () => { need("owner", "admin"); return await apiLessonSave(user!, body); },
    lesson_cancel: async () => { need("owner", "admin"); return await apiLessonCancel(body); },
    settings: async () => { need("owner"); return await apiSettings(); },
    settings_save: async () => { need("owner"); return await apiSettingsSave(user!, body); },
    staff: async () => { need("owner"); return await apiStaff(); },
    staff_set: async () => { need("owner"); return await apiStaffSet(user!, body); },
    // the parent: sign-up, booking and paying inside the Mini App, the bell, the so'm balance
    onboard: () => apiOnboard(user!, body),
    contact: () => apiContact(user!, body),
    redeem: () => apiRedeem(user!, body),
    slots: () => apiSlots(user!, role),
    book: () => apiBook(user!, body),
    move: () => apiMove(user!, body),
    pay_check: () => apiPayCheck(user!, body),
    pay_cash: () => apiPayCash(user!, body),
    pay_cancel: () => apiPayCancel(user!, body),
    notices: () => apiNotices(user!),
    notices_read: () => apiNoticesRead(user!),
    money: () => apiMoney(user!),
    coins_to_money: () => apiCoinsToMoney(user!, body),
    reel_ask: () => apiReelAsk(user!, body),
    reels: async () => { need("owner", "admin", "teacher"); return await apiReels(role!); },
    reel_next: async () => { need("owner", "admin", "teacher"); return { sent: await reelNext(user!.id) }; },
    reel_show: async () => { need("owner", "admin"); return await apiReelShow(user!, body); },
    reel_win: async () => { need("owner"); return await apiReelWin(user!, body); },
    reel_given: async () => { need("owner"); return await apiReelGiven(body); },
    way_step: () => apiWayStep(user!, body),
    way_items: () => apiWayItems(body),
    obuna_order: () => apiObunaOrder(user!, body),
    obuna_state: () => apiObunaState(user!, body),
    obuna_list: async () => { need("owner", "admin"); return await apiObunaList(); },
    obuna_defer: async () => { need("owner", "admin"); return await apiObunaDefer(user!, body); },
    obuna_grant: async () => { need("owner", "admin"); return await apiObunaGrant(user!, body, role); },
    obuna_undo: async () => { need("owner"); return await apiObunaUndo(body); },
    // staff: checks, cash, the months of the course
    payments: async () => { need("owner", "admin"); return await apiPayments(); },
    pay_decide: async () => { need("owner", "admin"); return await apiPayDecide(user!, body, role); },
    families: async () => { need("owner", "admin"); return await apiFamilies(body); },
    family: async () => { need("owner", "admin"); return await apiFamily(body); },
    cash_add: async () => { need("owner", "admin"); return await apiCashAdd(user!, body, role); },
    month_quote: async () => { need("owner", "admin"); return await apiMonthQuote(body); },
    month_charge: async () => { need("owner"); return await apiMonthCharge(user!, body); },
    money_adjust: async () => { need("owner"); return await apiMoneyAdjust(user!, body); },
  };
  const fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) throw new HttpError(404, "action");
  const result = await fn();
  const out = dryOut();
  return json({ ok: true, ...result, ...(out ? { out } : {}) }, 200, origin);
}

async function apiState(user: Row, role: string | null) {
  const s = await settings();
  const p = await parentOf(user.id);
  const now = Date.now();
  const kids = p ? await kidsFor(user.id, s) : [];
  const children = [];
  const paid = await obunaStates(kids.filter((c) => c.status === "student" || c.status === "new").map((c) => c.id)); // new: the window for who has only signed up
  for (const c of kids) children.push({ ...(await childView(c, s, now, paid[c.id])), ...(c._tez ? { tez: c._tez } : {}), ...(c._by ? { shared: true } : {}) });
  const bookings = p ? (await markKept(await parentBookings(user.id), s)).map((b) => ({
    code: b.code, child: b.child_name, child_id: b.child_id, status: b.status, hold_until: b.hold_until, access_until: b.access_until,
    lesson: b.lesson ? { starts_at: b.lesson.starts_at, duration_min: b.lesson.duration_min } : null,
    can_move: canMove(b, now), want_main: !!b.want_main_at, report: b.report?.ratings ? b.report : null,
    offer: offer(s, b, now),
  })) : [];
  let referral = null;
  if (p) {
    const code = await refCodeOf(p);
    const { data: refs } = await db.from("sik_referrals").select("paid_at").eq("inviter", user.id);
    referral = { code, link: s.bot.username ? `https://t.me/${s.bot.username}?start=r_${code}` : null, invited: (refs ?? []).length, paid: (refs ?? []).filter((r: Row) => r.paid_at).length, coins: s.referral.inviter_coins, friend_discount: s.referral.friend_discount };
  }
  const [balance, unread, pending] = p ? await Promise.all([
    moneyBalance(payerOf(user.id, kids)),
    db.from("sik_notices").select("id", { count: "exact", head: true }).eq("parent_id", user.id).is("read_at", null).then((r: Row) => r.count ?? 0),
    db.from("sik_payments").select("id,purpose,amount,method,created_at").eq("parent_id", user.id).eq("status", "pending").order("created_at").then((r: Row) => r.data ?? []),
  ]) : [0, 0, []];
  const start = s.start && !role && !kids.length && p?.source !== "kv" ? { ...s.start, som: startPrice(p, s) } : null;
  // «Yo‘l» is for the same families only: nobody signed up yet, signed up and not paid, or in the paid online month
  const onWay = s.way && !!(start || (!role && children.some((c: Row) => (c.obuna?.fresh && (c.obuna.plans ?? []).some((x: Row) => x.start)) || (c.online_until && Date.parse(c.online_until) > now))));
  const look = await hasLook(kids, s, now);
  const reels = s.reels && look && p ? await reelState(p, children, s) : null;
  return {
    level_tests: await levelTests(children),
    look: look ? 1 : 0, reels, reels_on: s.reels && look ? 1 : 0,
    way: onWay ? { ...(s.first?.show && s.first.until && Date.parse(s.first.until) > now && !children.some((c: Row) => c.online_until) ? { first: { som: s.first.som, course: s.prices.course_price, until: iso(Date.parse(s.first.until) - 60000) } } : {}), seats: (await openLessons()).slice(0, 2).map((l) => ({ starts_at: l.starts_at, seats: l.seats, free: l.free })) } : null,
    me: { id: user.id, name: parentName(p ?? { tg_name: user.name }), first: String(p?.parent_name ?? user.name ?? "").split(" ")[0], phone: !!p?.phone },
    role, ...(role && s.tez ? { one_bot: 1 } : {}), children, bookings, referral, money: { balance, own: await ownMoney(payerOf(user.id, kids), balance, kids, s) }, unread, pending,
    card: null, price: p ? await priceFor(p, s) : s.prices.price,
    // «Onlayn oy»: what a parent without a child here sees at once (staff and the parents who came for receipts do not)
    pay_start: p && s.start && !role ? { som: startPrice(p, s), days: s.start.days } : null, // the online month in Payme, also for a child with a seat waiting
    start, start_free: !!s.start?.free, operator: s.operator || null,
    center: s.center, prices: s.prices, bot: s.bot.username ?? null, levels: LEVELS, level_names: LEVEL_NAMES,
    coin_som: COIN_SOM, discount_max_pct: DISCOUNT_MAX_PCT, month_cap: Math.round(s.prices.course_price * DISCOUNT_MAX_PCT / 100),
    now: iso(now), today: tday(now),
  };
}

// ---------- the parent in the Mini App: sign-up, booking, paying, the bell, the so'm balance ----------
async function apiOnboard(user: Row, body: Row) {
  const child = cleanName(body.child_name), age = intIn(body.age, 3, 18), name = cleanName(body.parent_name);
  if (!child || !age) throw new HttpError(400, "child");
  const p = await touchParent({ id: user.id, first_name: user.name, username: user.username });
  const patch: Row = {};
  if (name) patch.parent_name = name;
  if (!p.phone) patch.state = "app"; // the phone comes next, shared with Telegram's button
  if (Object.keys(patch).length) await saveParent(p, patch);
  const kids = await childrenOf(user.id);
  const c = kids.find((k) => k.name.toLowerCase() === child.toLowerCase()) ?? await newChild(user.id, child, age);
  return { child: c.id };
}
// The answer of Telegram's requestContact, signed for this bot; without it the phone still arrives in the bot chat.
async function apiContact(user: Row, body: Row) {
  const p = await parentOf(user.id);
  if (!p) throw new HttpError(404, "parent");
  const params = await signedParams(String(body.response ?? ""), 3600);
  let saved = false;
  if (params) {
    try {
      const c = JSON.parse(params.get("contact") ?? "{}");
      if (Number(c.user_id) === Number(user.id)) saved = await savePhone(p, c.phone_number);
    } catch { /* the bot chat still gets the contact */ }
  }
  return { phone: saved || !!p.phone };
}
async function apiRedeem(user: Row, body: Row) {
  const code = String(body.code ?? "").replace(/\D/g, "");
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, "code");
  const p = await touchParent({ id: user.id, first_name: user.name, username: user.username });
  const day = tday();
  if (p.code_fail_day === day && Number(p.code_fails) >= CODE_TRIES) throw new HttpError(429, "tries");
  const { data: inv } = await db.from("sik_invites").select("code,used_by").eq("code", code).maybeSingle();
  if (!inv || (inv.used_by && Number(inv.used_by) !== Number(user.id))) {
    await saveParent(p, { code_fails: p.code_fail_day === day ? Number(p.code_fails || 0) + 1 : 1, code_fail_day: day });
    throw new HttpError(inv ? 409 : 404, inv ? "code_used" : "code");
  }
  await redeemInvite(p, code);
  return { redeemed: true };
}
// ---------- «Oyning eng yaxshi roligi» (owner, 2026-12-25): the reel comes to the bot chat, a teacher marks it there ----------
const REELS_MONTH = 4, REEL_SEC = 90, MARKS = ["Nutq", "Kadr", "Montaj"]; // the app says 60 seconds; a bit more is not turned away
const mark1 = (n: unknown) => Number(n).toFixed(1).replace(".", ",");
const reelAvg = (r: Row) => Math.round((r.speech + r.frame + r.edit) / 3 * 10) / 10;
async function reelTop(since: string, until: string, top = 10): Promise<Row[]> {
  const { data, error } = await db.rpc("sik_reel_top", { p_since: since, p_until: until, p_top: top });
  if (error) throw new Error(`reels ${error.code}`);
  return data ?? [];
}
async function reelById(n: number): Promise<Row | null> {
  const { data: r } = await db.from("sik_reels").select("*").eq("id", n).maybeSingle();
  if (!r) return null;
  const { data: c } = await db.from("sik_children").select("name").eq("id", r.child_id).maybeSingle();
  return { ...r, name: c?.name ?? "" };
}
// The new look, the math and the reels: everyone but the steady pupils of obuna_free, who get them from their own day on.
async function hasLook(kids: Row[], s: Settings, now = Date.now()): Promise<boolean> {
  return !!s.look && !(now < s.look.students && kids.length && ((await db.from("obuna_free").select("id").in("child_id", kids.map((c) => c.id)).limit(1)).data ?? []).length);
}
// A family whose video in the chat is a reel; anyone else's is treated as before.
async function reelFamily(p: Row): Promise<boolean> {
  const s = await settings();
  if (!s.reels) return false;
  const kids = await childrenOf(p.telegram_id);
  return kids.length > 0 && await hasLook(kids, s);
}
const nextMonth = (now = Date.now()) => { const d = loc(now); return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - TZ_MS); };
// The children of a parent who may send one now: the app is open (a pupil, the online month, a trial).
async function reelKids(parentId: number): Promise<Row[]> {
  const kids = (await childrenOf(parentId)).filter((c) => childOpen(c)), st = await obunaStates(kids.map((c) => c.id));
  return kids.filter((c) => !obunaClosed(st[c.id]));
}
async function reelsOf(ids: string[], now = Date.now()): Promise<Row[]> {
  if (!ids.length) return [];
  const { data } = await db.from("sik_reels").select("*").in("child_id", ids).gte("created_at", leagueStart(true, now)).order("id");
  return data ?? [];
}
async function reelState(p: Row, children: Row[], s: Settings) {
  const open = children.filter((c) => c.open).map((c) => String(c.id));
  if (!open.length) return null;
  const pm = prevMonth(), [mine, win] = await Promise.all([reelsOf(open), db.from("sik_reel_wins").select("reel_id").eq("month", `${pm.key}-01`).maybeSingle().then((r: Row) => (r.data ? reelById(Number(r.data.reel_id)) : null))]);
  return {
    som: s.reels, until: nextMonth(), max: REELS_MONTH,
    kids: Object.fromEntries(open.map((id) => [id, mine.filter((r) => r.child_id === id).map((r) => ({ n: r.id, at: r.created_at, m: r.rated_at ? [r.speech, r.frame, r.edit] : null }))])),
    last: win ? { label: pm.label, name: win.name, avg: reelAvg(win) } : null,
  };
}
// The app's «Rolik yuborish»: the bot asks for the video in its chat, where Telegram itself uploads it.
async function apiReelAsk(user: Row, body: Row) {
  const s = await settings(), p = await parentOf(user.id);
  if (!s.reels || !p) throw new HttpError(409, "off");
  const c = (await reelKids(user.id)).find((k) => String(k.id) === String(body.child));
  if (!c) throw new HttpError(403, "closed");
  if ((await reelsOf([c.id])).length >= REELS_MONTH) throw new HttpError(409, "month");
  if (!dryOut()) await saveParent(p, { state_data: { ...(p.state_data ?? {}), reel_child: c.id } });
  const r = await send(user.id, `🎬 <b>${esc(c.name)}</b>ning roligini shu chatga yuboring.\n\n60 soniyagacha, telefon tik holda. Ustoz nutq, kadr va montajga 1 dan 5 gacha baho qo‘yadi.`);
  if (!r.ok) throw new HttpError(409, "bot");
  return { asked: true };
}
async function onReel(p: Row, m: Row) {
  const kind = m.video ? "video" : m.video_note ? "video_note" : "document", f = m[kind], s = await settings();
  if (!f?.file_id) return;
  const kids = await reelKids(p.telegram_id);
  if (!kids.length) return await send(p.telegram_id, "Rolik yuborish onlayn oy va kurs o‘quvchilari uchun ochiq 👇", inline([[app("Ilovani ochish")]]));
  if (Number(f.duration) > REEL_SEC) return await send(p.telegram_id, "Rolik uzunroq chiqibdi. 60 soniyagacha qisqartirib, qayta yuboring.");
  const file = { id: f.file_id, uid: f.file_unique_id ?? f.file_id, kind, sec: Number(f.duration) || null }, asked = p.state_data?.reel_child;
  const c = kids.length === 1 ? kids[0] : kids.find((k) => k.id === asked);
  if (c) return await takeReel(p, c, file, s);
  await saveParent(p, { state_data: { ...(p.state_data ?? {}), reel_file: file } });
  await send(p.telegram_id, "Bu kimning roligi?", inline(kids.slice(0, 6).map((k) => [cb(String(k.name).slice(0, 40), `RC:${k.id}`)])));
}
async function reelFor(p: Row, id: string) {
  const c = (await reelKids(p.telegram_id)).find((k) => k.id === id), file = p.state_data?.reel_file;
  if (c && file) await takeReel(p, c, file, await settings());
}
async function takeReel(p: Row, c: Row, f: Row, s: Settings) {
  const { reel_child: _c, reel_file: _f, ...rest } = p.state_data ?? {};
  if (!s.reels) return;
  const n = (await reelsOf([c.id])).length;
  if (n >= REELS_MONTH) return await send(p.telegram_id, `${esc(c.name)} bu oy ${REELS_MONTH} ta rolik yubordi. Yangisini 1-sanadan yuborsa bo‘ladi.`);
  const { data: r, error } = await db.from("sik_reels").insert({ child_id: c.id, parent_id: p.telegram_id, file_id: f.id, file_uid: f.uid, kind: f.kind, duration: f.sec }).select("id").single();
  if (error) return await send(p.telegram_id, error.code === "23505" ? "Bu rolik allaqachon yuborilgan." : "Rolik saqlanmadi. Birozdan keyin qayta yuboring.");
  await saveParent(p, { state_data: rest });
  await send(p.telegram_id, `✅ ${esc(c.name)}ning roligi qabul qilindi, raqami №${r.id}.\n\nUstoz baholagach, shu yerga xabar keladi. Bu oy yana ${REELS_MONTH - n - 1} ta yuborsa bo‘ladi.`, inline([[app("Ilovani ochish")]]));
  // the judges hear of the first one that waits, not of each
  const { count } = await db.from("sik_reels").select("id", { count: "exact", head: true }).is("rated_at", null);
  if (count === 1) for (const chat of await judges(p.telegram_id)) await send(chat, "🎬 Yangi rolik baholashni kutmoqda.", inline([[cb("Baholash", "RJ:next")]]));
}
// The teachers; the owners when there is no teacher but the family itself.
async function judges(but: number): Promise<number[]> {
  const { data } = await db.from("sik_staff").select("telegram_id").eq("status", "active").eq("role", "teacher");
  const t = (data ?? []).map((x: Row) => Number(x.telegram_id)).filter((x: number) => x !== but);
  return t.length ? t : await ownerIds();
}
// The next reel to mark, without a name; never the judge's own child.
const reelKeys = (id: number, m: number[]) => ({ inline_keyboard: [...MARKS.map((t, i) => [1, 2, 3, 4, 5].map((v) => cb(`${v === 1 ? `${t} ` : ""}${m[i] === v ? `✅${v}` : v}`, `RJ:${id}:${m.map((x, j) => (j === i ? v : x)).join("")}`))), ...(m.every(Boolean) ? [[cb("Bahoni saqlash", `RJ:${id}:${m.join("")}:ok`)]] : [])] });
const sendReel = (chat: number, r: Row, caption: string, keys?: Row) => r.kind === "video_note"
  ? tg("sendVideoNote", { chat_id: chat, video_note: r.file_id, ...(keys ? { reply_markup: keys } : {}) })
  : tg(r.kind === "document" ? "sendDocument" : "sendVideo", { chat_id: chat, [r.kind === "document" ? "document" : "video"]: r.file_id, caption, ...(keys ? { reply_markup: keys } : {}) });
async function reelNext(judge: number): Promise<boolean> {
  const { data } = await db.from("sik_reels").select("*").is("rated_at", null).neq("parent_id", judge).order("id").limit(1);
  const r = data?.[0];
  if (!r) return false;
  const out = await sendReel(judge, r, `Rolik №${r.id}. Uchala qatorda 1 dan 5 gacha baho tanlang, keyin saqlang.`, reelKeys(r.id, [0, 0, 0]));
  if (!out.ok) throw new HttpError(409, "bot");
  return true;
}
async function reelMark(cq: Row, a: string[]) {
  const who = Number(cq.from.id);
  if (!(await roleOf(who))) return await answer(cq, "Faqat ustoz baholaydi");
  if (a[0] === "next") { await answer(cq); if (!(await reelNext(who))) await send(who, "Hozircha baholanmagan rolik yo‘q."); return; }
  const id = Number(a[0]), m = String(a[1] ?? "").split("").map(Number);
  if (!Number.isSafeInteger(id) || m.length !== 3 || m.some((x) => !(x >= 0 && x <= 5))) return await answer(cq);
  const at = cq.message ? { chat_id: cq.message.chat.id, message_id: cq.message.message_id } : null;
  if (a[2] !== "ok") { await answer(cq); if (at) await tg("editMessageReplyMarkup", { ...at, reply_markup: reelKeys(id, m) }); return; }
  if (m.some((x) => !x)) return await answer(cq, "Uchala mezonga baho bering");
  const { data: rows } = await db.from("sik_reels").update({ speech: m[0], frame: m[1], edit: m[2], rated_by: who, rated_at: new Date().toISOString() }).eq("id", id).is("rated_at", null).neq("parent_id", who).select("id");
  const r = rows?.length ? await reelById(id) : null;
  await answer(cq, r ? "Saqlandi" : "Bu rolik baholangan");
  if (at) await tg("editMessageReplyMarkup", { ...at, reply_markup: { inline_keyboard: [] } });
  if (!r) return;
  const name = r.name, line = MARKS.map((t, i) => `${t} ${m[i]}`).join(", ");
  await send(who, `№${id}: ${line}. O‘rtacha ${mark1(reelAvg(r))}.`);
  await notice(Number(r.parent_id), "reel", `${name}ning roligi baholandi: ${mark1(reelAvg(r))}`, line, { reel: id }, r.child_id);
  await send(Number(r.parent_id), `🎬 ${esc(name)}ning №${id} roligi baholandi.\n\n${line}. O‘rtacha <b>${mark1(reelAvg(r))}</b>.`, inline([[app("Ilovada ko‘rish")]]));
  if (!(await reelNext(who).catch(() => false))) await send(who, "Hammasi baholandi. Rahmat!");
}
// Staff: how many wait, the best of this month and of the last one. The names are for the owner and the administrator.
async function apiReels(role: string) {
  const s = await settings(), pm = prevMonth(), names = role !== "teacher";
  const [{ count }, now, prev, { data: win }] = await Promise.all([
    db.from("sik_reels").select("id", { count: "exact", head: true }).is("rated_at", null),
    reelTop(leagueStart(true), nextMonth()), reelTop(pm.since, pm.until),
    db.from("sik_reel_wins").select("reel_id,som,at,given_at").eq("month", `${pm.key}-01`).maybeSingle(),
  ]);
  const view = (r: Row) => ({ n: r.id, m: [r.speech, r.frame, r.edit], avg: Number(r.avg), name: names ? r.name : null });
  return { on: !!s.reels, som: s.reels, wait: count ?? 0, top: now.map(view), prev: prev.map(view), prev_label: pm.label, win: win ? { n: win.reel_id, given: !!win.given_at } : null };
}
async function apiReelShow(user: Row, body: Row) {
  const r = await reelById(intIn(body.n, 1, 1e12) ?? 0);
  if (!r) throw new HttpError(404, "reel");
  const out = await sendReel(user.id, r, `№${r.id}. ${r.name}${r.rated_at ? `. O‘rtacha ${mark1(reelAvg(r))}` : ""}`);
  if (!out.ok) throw new HttpError(409, "bot");
  return { sent: true };
}
// The owner names the winner of the month that has ended; the money itself is his to hand over.
async function apiReelWin(user: Row, body: Row) {
  const s = await settings(), pm = prevMonth(), n = intIn(body.n, 1, 1e12), r = (await reelTop(pm.since, pm.until)).find((x) => Number(x.id) === n);
  if (!s.reels || !r) throw new HttpError(404, "reel");
  const { error } = await db.from("sik_reel_wins").insert({ month: `${pm.key}-01`, reel_id: n, som: s.reels, by_id: user.id });
  if (error) throw new HttpError(409, "done");
  const { data: x } = await db.from("sik_reels").select("parent_id,child_id").eq("id", n).single();
  await notice(Number(x.parent_id), "reel", `${r.name} ${pm.label} oyining g‘olibi!`, `Eng yaxshi rolik uchun sovrin: ${sum(s.reels)} so‘m. Administrator siz bilan bog‘lanadi.`, { reel: n }, x.child_id);
  const m = await send(Number(x.parent_id), `🏆 Tabriklaymiz! <b>${esc(r.name)}</b>ning roligi ${pm.label} oyining eng yaxshisi bo‘ldi.\n\nSovrin ${sum(s.reels)} so‘m. Administrator siz bilan bog‘lanadi.`);
  return { won: true, told: !!m.ok };
}
async function apiReelGiven(_body: Row) {
  const { data } = await db.from("sik_reel_wins").update({ given_at: new Date().toISOString() }).eq("month", `${prevMonth().key}-01`).is("given_at", null).select("month");
  return { given: !!data?.length };
}
// «Yo‘l»: which steps a new family reached (once each) and how the tasks are answered (no name, no id)
const WAY_STEPS = ["open", "reel", "age", "q1", "q2", "q3", "offer", "early", "film", "name", "level"];
async function apiWayStep(user: Row, body: Row) {
  const step = String(body.step ?? "");
  if (!WAY_STEPS.includes(step)) throw new HttpError(400, "step");
  if ((await settings()).way && !dryOut()) await db.from("sik_way").upsert({ parent_id: user.id, step }, { onConflict: "parent_id,step", ignoreDuplicates: true });
  return {};
}
async function apiWayItems(body: Row) {
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 12).filter((x: unknown) => Array.isArray(x) && /^[a-e]q?\d{1,2}$/.test(String(x[0])) && Number(x[1]) >= 1 && Number(x[1]) <= 5).map((x: Row) => [String(x[0]), Math.trunc(Number(x[1])), x[2] ? 1 : 0]);
  if (items.length && (await settings()).way && !dryOut()) await db.rpc("sik_way_answers", { p_items: items });
  return {};
}
async function apiSlots(user: Row, role: string | null) {
  const slots = (await openLessons()).map((l) => ({ id: l.id, starts_at: l.starts_at, duration_min: l.duration_min, free: l.free, title: l.title }));
  const p = slots.length || role ? null : await parentOf(user.id);
  if (p) { // a parent wants a day and there is none: the owners and the operators hear it, as in the bot chat
    await toOperators(`sik-nolesson:${p.telegram_id}:${tday()}`, p, "⭐ SIK: yozilmoqchi, lekin bo‘sh sinov darsi yo‘q");
    await ownersAlert("⚠️ <b>Super Intellekt Kids</b>: ota-ona ilovada sinov darsi kunini tanlamoqchi, lekin bo‘sh dars yo‘q.\nBot → «Boshqaruv» → «+ Yangi dars».", `nolesson:${new Date().toISOString().slice(0, 13)}`);
  }
  return { slots };
}
async function apiBook(user: Row, body: Row) {
  const p = await parentOf(user.id);
  if (!p) throw new HttpError(404, "parent");
  if (!p.phone) throw new HttpError(409, "phone");
  const c = await ownChild(user, body.child);
  if (c.status === "student") throw new HttpError(409, "student");
  if (await liveBookingOf(c.id)) throw new HttpError(409, "booked");
  const lesson = (await openLessons()).find((l) => l.id === String(body.lesson ?? ""));
  if (!lesson) throw new HttpError(409, "full");
  const b = await createBooking({
    parent_id: user.id, child_id: c.id, child_name: c.name, child_age: c.age, lesson_id: lesson.id,
    status: "pending_payment", hold_until: iso(Date.now() + HOLD_MIN * 60000), source: p.source ?? "app",
  });
  if (!dryOut()) await db.from("custom_records").delete().eq("tab_id", CRM_TAB).eq("external_id", `sikp:${user.id}`);
  await crmBooking(b, p, lesson);
  // Money already on the balance (a trial paid before the day was chosen) pays the seat at once.
  const s = await settings();
  const used = await useBalance(p, s);
  if (used.paid.length || used.opened.length) await balanceNews(p, used, s);
  const paid = used.paid.some((x) => x.id === b.id);
  return { booking: { code: b.code, hold_until: paid ? null : b.hold_until, lesson: { starts_at: lesson.starts_at, duration_min: lesson.duration_min } }, price: await priceFor(p, s), paid };
}
async function apiMove(user: Row, body: Row) {
  const b = await bookingByCode(String(body.code ?? ""), user.id);
  if (!b) throw new HttpError(404, "booking");
  if (!canMove(b)) throw new HttpError(409, "move");
  const lesson = (await openLessons(b.lesson_id)).find((l) => l.id === String(body.lesson ?? ""));
  if (!lesson) throw new HttpError(409, "full");
  await moveBooking(b, lesson);
  const p = await parentOf(user.id);
  if (p) await crmBooking(b, p, lesson);
  return { lesson: { starts_at: lesson.starts_at, duration_min: lesson.duration_min } };
}
// The check photo of a card transfer, already shrunk by the page (JPEG data URL): kept privately, sent to the owner.
async function apiPayCheck(user: Row, body: Row) {
  const p = await parentOf(user.id);
  if (!p) throw new HttpError(404, "parent");
  const purpose = body.purpose === "course" ? "course" : "trial";
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image ?? ""));
  if (!m) throw new HttpError(400, "image");
  const bin = atob(m[2]);
  if (bin.length < 2000 || bin.length > CHECK_MAX_BYTES) throw new HttpError(400, "image");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const { count } = await db.from("sik_payments").select("id", { count: "exact", head: true }).eq("parent_id", user.id).eq("status", "pending");
  if ((count ?? 0) >= PENDING_MAX) throw new HttpError(429, "pending");
  let due: Row[] = [], amount = 0;
  if (purpose === "trial") {
    due = await dueBookings(user.id);
    if (!due.length) throw new HttpError(409, "nothing_due");
  } else {
    const a = intIn(body.amount, 10000, 50000000);
    if (a === null) throw new HttpError(400, "amount");
    amount = a;
  }
  const ext = m[1] === "image/png" ? "png" : m[1] === "image/webp" ? "webp" : "jpg";
  const path = `${user.id}/${crypto.randomUUID()}.${ext}`;
  if (!dryOut()) {
    const { error } = await db.storage.from("sik-checks").upload(path, bytes, { contentType: m[1], upsert: false });
    if (error) throw new HttpError(500, "upload");
  }
  const pay = await newPayment(p, purpose, due, { amount, source: "app", file_path: path, file_kind: "photo" });
  await sendCheckToOwners(p, pay, { bytes, mime: m[1], ext });
  return { payment: { id: pay.id, purpose, amount: Number(pay.amount), status: "pending" } };
}
// Cash for the studies: the parent pays at the center; an administrator or the owner confirms, and only then the
// balance grows (with a Kvitansiya receipt «Naqd»).
async function apiPayCash(user: Row, body: Row) {
  const p = await parentOf(user.id);
  if (!p) throw new HttpError(404, "parent");
  const amount = intIn(body.amount, 10000, 50000000);
  if (amount === null) throw new HttpError(400, "amount");
  const { count } = await db.from("sik_payments").select("id", { count: "exact", head: true }).eq("parent_id", user.id).eq("status", "pending");
  if ((count ?? 0) >= PENDING_MAX) throw new HttpError(429, "pending");
  const pay = await newPayment(p, "course", [], { amount, source: "app", method: "cash" });
  await sendCashToStaff(p, pay);
  return { payment: { id: pay.id, purpose: "course", method: "cash", amount, status: "pending" } };
}
// The parent withdraws a cash request that nobody confirmed yet (a card check cannot be withdrawn: the money moved).
async function apiPayCancel(user: Row, body: Row) {
  const id = String(body.id ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, "payment");
  const { data: rows } = await db.from("sik_payments").update({ status: "rejected", decided_by: user.id, decided_at: new Date().toISOString() })
    .eq("id", id).eq("parent_id", user.id).eq("status", "pending").eq("method", "cash").select("*");
  const pay = rows?.[0];
  if (!pay) throw new HttpError(409, "decided");
  await closeStaffMessages(pay, `💵 Naqd to‘lov so‘rovi (${sum(Number(pay.amount))} so‘m) — ota-ona bekor qildi.`);
  return { cancelled: true };
}
async function apiNotices(user: Row) {
  const { data } = await db.from("sik_notices").select("id,kind,title,body,data,child_id,read_at,created_at").eq("parent_id", user.id).order("created_at", { ascending: false }).limit(50);
  return { notices: data ?? [], unread: (data ?? []).filter((n: Row) => !n.read_at).length };
}
async function apiNoticesRead(user: Row) {
  if (!dryOut()) await db.from("sik_notices").update({ read_at: new Date().toISOString() }).eq("parent_id", user.id).is("read_at", null);
  return { unread: 0 };
}
// The part of the balance that the 99 000 of the online month still holds (its price is not for the course, see ownPrice).
async function ownMoney(parentId: number, balance: number, kids: Row[], s: Settings): Promise<number> {
  if (!offerOver(s) || balance <= 0) return 0;
  const on = kids.filter((c) => c.status === "trial" || c.status === "student").map((c): Row => ({ child_id: c.id }));
  if (!on.length || (await markKept(on, s)).some((x) => x.first_kept)) return 0;
  return Math.min(balance, (await trialHolds(parentId, s.prices.price, kids)).held);
}
async function apiMoney(user: Row) {
  const kids = await kidsFor(user.id), id = payerOf(user.id, kids);
  const [balance, lines, { data: pending }] = await Promise.all([
    moneyBalance(id), moneyLines(id, 50),
    db.from("sik_payments").select("id,purpose,amount,method,created_at").eq("parent_id", user.id).eq("status", "pending").order("created_at"),
  ]);
  return { balance, own: await ownMoney(id, balance, kids, await settings()), lines, pending: pending ?? [] };
}
// The parent turns a child's coins into so'm on the family balance (a discount on the studies, at most 10% of a month).
async function apiCoinsToMoney(user: Row, body: Row) {
  const c = await ownChild(user, body.child);
  const coins = intIn(body.coins, 1, 1000000);
  if (coins === null) throw new HttpError(400, "amount");
  const s = await settings();
  if (dryOut()) return { balance: 0 };
  const { data, error } = await db.rpc("sik_coins_to_money", {
    p_parent: Number(c.parent_id), p_child: c.id, p_coins: coins, p_rate: COIN_SOM, p_cap: Math.round(s.prices.course_price * DISCOUNT_MAX_PCT / 100), p_month_start: leagueStart(true),
  });
  if (error) {
    const msg = String(error.message ?? "");
    throw new HttpError(409, ["cap", "balance", "amount", "child"].find((k) => msg.includes(k)) ?? "db");
  }
  return { balance: Number(data) || 0 };
}

// ---------- staff: checks, cash, the months of the course ----------
async function apiPayments() {
  const { data } = await db.from("sik_payments").select("*").eq("status", "pending").order("created_at").limit(30);
  const ids = [...new Set((data ?? []).map((x: Row) => Number(x.parent_id)))];
  const { data: ps } = ids.length ? await db.from("sik_parents").select("telegram_id,parent_name,tg_name,phone").in("telegram_id", ids) : { data: [] };
  const byId = new Map<number, Row>((ps ?? []).map((p: Row) => [Number(p.telegram_id), p]));
  const list = [];
  for (const x of data ?? []) {
    let photo: string | null = null;
    if (x.file_path) { const { data: u } = await db.storage.from("sik-checks").createSignedUrl(x.file_path, 900); photo = u?.signedUrl ?? null; }
    const { data: bs } = Array.isArray(x.booking_ids) && x.booking_ids.length ? await db.from("sik_bookings").select("child_name,child_age,code").in("id", x.booking_ids) : { data: [] };
    const p = byId.get(Number(x.parent_id)) ?? {};
    list.push({ id: x.id, purpose: x.purpose, method: x.method, amount: Number(x.amount), created_at: x.created_at, source: x.source, photo, parent_id: Number(x.parent_id), parent: parentName(p), phone: p.phone ?? "", children: (bs ?? []).map((b: Row) => `${b.child_name} (${b.child_age})`) });
  }
  return { payments: list };
}
async function apiPayDecide(user: Row, body: Row, role: string | null) {
  const id = String(body.id ?? "");
  const { data: pay } = /^[0-9a-f-]{36}$/.test(id) ? await db.from("sik_payments").select("method,amount,parent_id").eq("id", id).maybeSingle() : { data: null };
  if (!pay) throw new HttpError(404, "payment");
  if (!canDecide(role, pay)) throw new HttpError(403, "forbidden");
  const who = user.name || (role === "owner" ? "Egasi" : "Administrator");
  const r = await decidePayment(id, body.ok === true, user.id, who);
  if (!r.done) throw new HttpError(409, r.status === "missing" ? "payment" : "decided");
  if (role !== "owner") await cashTakenAlert(who, pay, r);
  return r;
}
async function apiFamilies(body: Row) {
  const q = String(body.q ?? "").trim().toLowerCase(), digits = q.replace(/\D/g, "");
  const [{ data: ps }, { data: kids }] = await Promise.all([
    db.from("sik_parents").select("telegram_id,parent_name,tg_name,phone,created_at").order("created_at", { ascending: false }).limit(500),
    db.from("sik_children").select("id,parent_id,name,age,status").neq("status", "left").limit(1000),
  ]);
  const byParent = new Map<number, Row[]>();
  for (const c of kids ?? []) byParent.set(Number(c.parent_id), [...(byParent.get(Number(c.parent_id)) ?? []), c]);
  const list = (ps ?? []).map((p: Row) => ({ p, kids: byParent.get(Number(p.telegram_id)) ?? [] }))
    .filter(({ p, kids }: Row) => kids.length && (!q || parentName(p).toLowerCase().includes(q) || kids.some((c: Row) => c.name.toLowerCase().includes(q)) || (digits.length >= 3 && String(p.phone ?? "").includes(digits))))
    .slice(0, 25);
  const ids = list.map(({ p }: Row) => Number(p.telegram_id));
  const bal: Record<number, number> = {};
  if (ids.length) {
    const { data: m } = await db.from("sik_money").select("parent_id,amount").in("parent_id", ids).limit(1000);
    for (const r of m ?? []) bal[Number(r.parent_id)] = (bal[Number(r.parent_id)] ?? 0) + Number(r.amount);
  }
  return { families: list.map(({ p, kids }: Row) => ({ parent_id: Number(p.telegram_id), parent: parentName(p), phone: p.phone ?? "", balance: bal[Number(p.telegram_id)] ?? 0, children: kids.map((c: Row) => ({ id: c.id, name: c.name, age: c.age, status: c.status })) })) };
}
async function familyOf(body: Row): Promise<Row> {
  const id = Number(body.parent);
  const p = Number.isSafeInteger(id) && id > 0 ? await parentOf(id) : null;
  if (!p) throw new HttpError(404, "parent");
  return p;
}
async function apiFamily(body: Row) {
  const p = await familyOf(body);
  const id = Number(p.telegram_id);
  const [kids, balance, lines, { data: due }] = await Promise.all([
    childrenOf(id), moneyBalance(id), moneyLines(id, 30),
    db.from("sik_bookings").select("id").eq("parent_id", id).eq("status", "pending_payment"),
  ]);
  return { parent_id: id, parent: parentName(p), phone: p.phone ?? "", balance, lines, trial_due: (due ?? []).length, children: kids.map((c) => ({ id: c.id, name: c.name, age: c.age, status: c.status })) };
}
// Cash taken at the center: for the studies (any amount), or the trial of the family's held bookings (its price each).
async function apiCashAdd(user: Row, body: Row, role: string | null) {
  const p = await familyOf(body);
  const id = Number(p.telegram_id);
  const kids = await childrenOf(id);
  const trial = body.purpose === "trial";
  const due = trial ? await dueBookings(id) : [];
  if (trial && !due.length) throw new HttpError(409, "nothing_due");
  const s = await settings();
  const price = await priceFor(p, s);
  const amount = trial ? price * due.length : intIn(body.amount, 1000, 100000000);
  if (!amount) throw new HttpError(400, "amount");
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const at = new Date().toISOString();
  const receipt = await kvReceipt({ payer: parentName(p), child: (trial ? due.map((b) => b.child_name) : kids.map((c) => c.name)).join(", "), phone: p.phone ?? null, trial, amount, method: "Naqd", paidAt: at });
  await moneyLine({ parent_id: id, kind: "cash", amount, note: note || (trial ? "Sinov darsi to‘lovi (naqd)" : "Naqd to‘lov"), ref: `cash:${crypto.randomUUID()}`, receipt_id: realReceiptId(receipt), created_by: user.id });
  if (trial) {
    const lessons = await lessonsById(due.map((b) => b.lesson_id));
    for (const b of due) { await bookingPaid(b, lessons[b.lesson_id] ?? null, user.id, price); await crmBooking(b, p, lessons[b.lesson_id] ?? null); }
  }
  const balance = dryOut() ? 0 : await moneyBalance(id);
  const head = [`✅ <b>To‘lov qabul qilindi:</b> +${sum(amount)} so‘m (naqd)`, `💼 Balans: <b>${sum(balance)} so‘m</b>`, receipt ? `🧾 Kvitansiya №${kvNo(receipt.number)}` : "", trial ? "🐻 Super Ayiq uyg‘ondi!" : ""].filter(Boolean);
  const used = trial ? null : await useBalance(p, s);
  if (used && (used.paid.length || used.opened.length)) await balanceNews(p, used, s, head);
  else await send(id, head.join("\n"), inline([[app(trial ? "🐻 Super Ayiq’ni ochish" : "💼 Hamyon", trial ? "" : "#wallet")]]));
  await notice(id, "payment", trial ? "Sinov darsi to‘lovi qabul qilindi" : "Naqd to‘lov qabul qilindi", `+${sum(amount)} so‘m · balans ${sum(balance)} so‘m`, { amount, receipt: receipt?.view ?? null });
  if (role !== "owner") await ownersAlert(`💵 <b>Super Intellekt Kids</b>: ${esc(user.name || user.id)} naqd to‘lov kiritdi — ${esc(parentName(p))}, ${sum(amount)} so‘m${receipt ? ` (Kvitansiya №${kvNo(receipt.number)})` : ""}. Pul sizga yetib kelganini tekshiring.`, null);
  return { balance, receipt: receipt?.view ?? null };
}
// The price of a month of the course today: the course price with the running season discount.
async function apiMonthQuote(body: Row) {
  const c = await childById(String(body.child ?? ""));
  if (!c) throw new HttpError(404, "child");
  const s = await settings();
  const o = offer(s, {});
  return { child: c.id, name: c.name, status: c.status, price: o.after, course: o.course, pct: o.pct, season: o.season, balance: await moneyBalance(Number(c.parent_id)) };
}
// A month of the course started: its price comes off the family's balance (a debt shows as a minus).
async function apiMonthCharge(user: Row, body: Row) {
  const c = await childById(String(body.child ?? ""));
  if (!c) throw new HttpError(404, "child");
  if (c.status !== "student") throw new HttpError(409, "not_student");
  const amount = intIn(body.amount, 1000, 100000000);
  if (amount === null) throw new HttpError(400, "amount");
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || `O‘qish oyi: ${c.name}`;
  await moneyLine({ parent_id: c.parent_id, child_id: c.id, kind: "month", amount: -amount, note, ref: `month:${crypto.randomUUID()}`, created_by: user.id });
  const balance = dryOut() ? 0 : await moneyBalance(Number(c.parent_id));
  await send(c.parent_id, [`📚 <b>${esc(c.name)}</b>: o‘qish oyi boshlandi — −${sum(amount)} so‘m`, `💼 Balans: <b>${sum(balance)} so‘m</b>${balance < 0 ? " (to‘lov kerak)" : ""}`].join("\n"), inline([[app("💼 Hamyon", "#wallet")]]));
  await notice(c.parent_id, "money", "O‘qish oyi boshlandi", `${c.name}: −${sum(amount)} so‘m · balans ${sum(balance)} so‘m`, { amount: -amount }, c.id);
  return { balance };
}
// A refund handed back to the parent, or a correction (+ or −), on the family's balance.
async function apiMoneyAdjust(user: Row, body: Row) {
  const p = await familyOf(body);
  const id = Number(p.telegram_id);
  const refund = body.kind === "refund";
  const amount = refund ? intIn(body.amount, 1000, 100000000) : intIn(body.amount, -100000000, 100000000);
  if (!amount) throw new HttpError(400, "amount");
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || (refund ? "Pul qaytarildi" : "Tuzatish");
  await moneyLine({ parent_id: id, kind: refund ? "refund" : "adjust", amount: refund ? -amount : amount, note, ref: `adj:${crypto.randomUUID()}`, created_by: user.id });
  const balance = dryOut() ? 0 : await moneyBalance(id);
  await notice(id, "money", refund ? "Pul qaytarildi" : "Balans tuzatildi", `${refund ? "−" : amount > 0 ? "+" : "−"}${sum(Math.abs(amount))} so‘m · ${note} · balans ${sum(balance)} so‘m`, {});
  return { balance };
}
async function ownChild(user: Row, id: unknown, evenClosed = false): Promise<Row> {
  const c = await childById(String(id ?? ""));
  if (!c || (Number(c.parent_id) !== Number(user.id) && !(await kidsFor(user.id)).some((k) => k.id === c.id))) throw new HttpError(404, "child");
  if (!evenClosed && c.status === "student" && obunaClosed((await obunaStates([c.id]))[c.id])) throw new HttpError(402, "obuna");
  return c;
}
// The video lessons («Darslik»): the Mini App reports a finished film ('watch'), a finished test ('test') and, once after
// opening, what the phone remembers from before ('sync'). Nothing is given for it (no points); the CRM section
// «Видеоуроки» shows it. A child who is not this parent's is skipped; no child = the app had none then.
async function apiVideo(user: Row, body: Row) {
  const items = Array.isArray(body.items) ? body.items.slice(0, 60) : [];
  const own = new Set((await kidsFor(user.id)).map((c) => String(c.id)));
  let saved = 0;
  for (const it of items) {
    const lesson = intIn(it?.n, 1, 200), kind = String(it?.k ?? ""), pct = intIn(it?.pct, 0, 100);
    const child = it?.c ? String(it.c) : null;
    if (!lesson || !["watch", "test", "sync"].includes(kind) || (kind === "test" && pct === null) || (child && !own.has(child))) continue;
    const out = dryOut();
    if (out) { out.push({ method: "video", telegram_id: user.id, child, lesson, kind, pct }); continue; }
    const { error } = await db.rpc("sik_video_put", { p_tg: user.id, p_child: child, p_lesson: lesson, p_kind: kind, p_pct: pct, p_name: user.name || null, p_username: user.username });
    if (error) throw new Error(`video ${error.code}`);
    saved++;
  }
  return { saved };
}
// «Daraja testi»: the results of the open students of the course; null while it is off or the family has no student
async function levelTests(children: Row[]): Promise<Row | null> {
  const ids = children.filter((c) => c.status === "student" && c.open).map((c) => c.id);
  return ids.length ? (await db.rpc("sik_levels_of", { p_ids: ids })).data ?? null : null;
}
// «Daraja testi» at home: the parent's own child, math and logic only (the blogging part is the teacher's). The card in
// the app is shown while sik_settings.levels.on; the database refuses a result when it is off.
async function apiLevelSave(user: Row, body: Row) {
  const c = await ownChild(user, body.child), part = String(body.part ?? "");
  if (!["math", "iq"].includes(part)) throw new HttpError(400, "part");
  const p = { p_child: c.id, p_legacy: null, p_part: part, p_step: intIn(body.step, 1, 5), p_detail: { items: body.items, gaps: body.gaps, sec: body.sec }, p_place: "home", p_by: user.id };
  const out = dryOut();
  if (out) { out.push({ method: "level", ...p }); return { levels: {} }; }
  const { data, error } = await db.rpc("sik_level_put", p);
  if (error) throw new Error(`level ${error.code}`);
  if (data !== "ok") throw new HttpError(data === "limit" ? 429 : 400, String(data));
  return { levels: ((await db.rpc("sik_levels_of", { p_ids: [c.id] })).data ?? {})[c.id] ?? {} };
}
async function apiHistory(user: Row, body: Row) {
  const c = await ownChild(user, body.child);
  const [{ data: pts }, { data: coins }] = await Promise.all([
    db.from("sik_points").select("kind,points,note,created_at").eq("child_id", c.id).order("created_at", { ascending: false }).limit(40),
    db.from("sik_coins").select("kind,amount,note,created_at").eq("child_id", c.id).order("created_at", { ascending: false }).limit(40),
  ]);
  const items = [
    ...(pts ?? []).map((r: Row) => ({ type: "ball", kind: r.kind, amount: r.points, note: r.note, at: r.created_at })),
    ...(coins ?? []).map((r: Row) => ({ type: "tanga", kind: r.kind, amount: r.amount, note: r.note, at: r.created_at })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 50);
  return { items };
}
// Other children appear by first name only.
async function apiRating(user: Row, body: Row) {
  const c = await ownChild(user, body.child);
  const student = c.status === "student";
  const rows = await board(student, { child: c.id, top: 10 });
  const me = rows.find((r) => r.id === c.id);
  return {
    league: student ? "month" : "week", prize: student ? PRIZE_SOM : 0, me: me ? { place: me.place, points: me.points } : null,
    top: rows.filter((r) => r.place <= 10).map((r) => ({ place: r.place, name: r.name.split(" ")[0], points: r.points, me: r.id === c.id })),
  };
}
async function apiRatingAdmin() {
  const now = Date.now(), pm = prevMonth(now);
  const [month, prev, week] = await Promise.all([board(true, { top: 10 }, now), board(true, { since: pm.since, until: pm.until, top: 10 }, now), board(false, { top: 10 }, now)]);
  return { month, prev, prev_label: pm.label, week, prize: PRIZE_SOM };
}
async function apiBearName(user: Row, body: Row) {
  const c = await ownChild(user, body.child);
  const name = cleanName(body.name);
  if (!name) throw new HttpError(400, "name");
  await db.from("sik_children").update({ bear_name: name, updated_at: new Date().toISOString() }).eq("id", c.id);
  return { bear: name };
}
async function apiWantMain(user: Row, body: Row) {
  const b = await bookingByCode(String(body.code ?? ""), user.id);
  const p = await parentOf(user.id);
  if (!b || !p) throw new HttpError(404, "booking");
  if (!PAID.includes(b.status)) throw new HttpError(409, "not_paid");
  await wantMain(p, b);
  return { want_main: true };
}

const lessonView = (l: Row) => ({ id: l.id, starts_at: l.starts_at, duration_min: l.duration_min, seats: l.seats, title: l.title, teacher_id: l.teacher_id, status: l.status });
async function apiLessons() {
  const { data: lessons } = await db.from("sik_lessons").select("*").gte("starts_at", iso(Date.now() - 14 * 86400000)).order("starts_at").limit(100);
  const ids = (lessons ?? []).map((l: Row) => l.id);
  const { data: bs } = ids.length ? await db.from("sik_bookings").select("lesson_id,status,hold_until").in("lesson_id", ids) : { data: [] };
  const now = Date.now(), stats: Record<string, Row> = {};
  for (const b of bs ?? []) {
    const st = stats[b.lesson_id] ??= { booked: 0, paid: 0, came: 0 };
    if (LIVE.includes(b.status) && holds(b, now)) st.booked++;
    if (PAID.includes(b.status)) st.paid++;
    if (b.status === "attended" || b.status === "converted") st.came++;
  }
  const { data: teachers } = await db.from("sik_staff").select("telegram_id,name,username,role").eq("status", "active");
  return { lessons: (lessons ?? []).map((l: Row) => ({ ...lessonView(l), ...(stats[l.id] ?? { booked: 0, paid: 0, came: 0 }) })), teachers: teachers ?? [] };
}
async function apiLesson(body: Row) {
  const id = String(body.id ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, "id");
  const { data: l } = await db.from("sik_lessons").select("*").eq("id", id).maybeSingle();
  if (!l) throw new HttpError(404, "lesson");
  const { data: bs } = await db.from("sik_bookings").select("*").eq("lesson_id", id).in("status", LIVE).order("created_at");
  const now = Date.now();
  const list = (bs ?? []).filter((b: Row) => holds(b, now));
  const ids = [...new Set(list.map((b: Row) => b.parent_id))];
  const { data: ps } = ids.length ? await db.from("sik_parents").select("telegram_id,parent_name,tg_name,phone").in("telegram_id", ids) : { data: [] };
  const byId = new Map<number, Row>((ps ?? []).map((p: Row) => [Number(p.telegram_id), p]));
  return {
    lesson: lessonView(l), can_mark: Date.parse(l.starts_at) - now <= 30 * 60000,
    bookings: list.map((b: Row) => { const p = byId.get(b.parent_id) ?? {}; return { code: b.code, child: b.child_name, age: b.child_age, status: b.status, parent: parentName(p), phone: p.phone ?? "", report: b.report?.ratings ? b.report : null, want_main: !!b.want_main_at }; }),
  };
}
async function apiAttend(user: Row, body: Row) {
  const b = await bookingByCode(String(body.code ?? ""));
  if (!b || !["paid", "attended", "no_show"].includes(b.status)) throw new HttpError(409, "status");
  if (!b.lesson || Date.parse(b.lesson.starts_at) - Date.now() > 30 * 60000) throw new HttpError(409, "too_early");
  const present = body.present === true;
  const at = new Date().toISOString();
  const patch = { status: present ? "attended" : "no_show", attended_at: present ? at : null, marked_by: user.id, updated_at: at };
  await db.from("sik_bookings").update(patch).eq("id", b.id);
  Object.assign(b, patch);
  if (present && b.child_id) await award(b.child_id, "attend", ATTEND_POINTS, `attend:${b.id}`, "Darsga keldi", user.id);
  const p = await parentOf(b.parent_id);
  if (p) {
    await crmBooking(b, p, b.lesson);
    const s = await settings();
    if (present) await markKept([b], s);
    if (present) await toOperators(`sik-attended:${b.id}`, p, `⭐ SIK: darsga keldi — asosiy kursga taklif qiling · ${b.child_name}, ${b.child_age} yosh${b.credit_until && !noLastDay(s, b) && !ownPrice(s, b) ? ` · chegirma ${fmtShort(b.credit_until)} gacha` : ""}`);
    else if (await claim(b.id, "noshow")) {
      await send(p.telegram_id, `😔 <b>${esc(b.child_name)}</b> bugungi sinov darsida ko‘rinmadi.${b.access_until && Date.parse(b.access_until) > Date.now() ? ` Super Ayiq ${fmtWhen(b.access_until)} gacha ochiq.` : ""}\nOperatorimiz siz bilan bog‘lanadi.`);
      await notice(p.telegram_id, "lesson", "Darsda ko‘rinmadi", `${b.child_name}: bugungi sinov darsiga kelmadi. Operatorimiz bog‘lanadi.`, {}, b.child_id ?? null);
      await toOperators(`sik-noshow:${b.id}`, p, `⭐ SIK: darsga kelmadi · ${b.child_name}, ${b.child_age} yosh`);
    }
  }
  return { status: b.status };
}
function reportText(b: Row, s: Settings, again: boolean) {
  const r = b.report.ratings;
  const lines = [`📝 <b>${esc(b.child_name)} sinov darsida</b>${again ? " (yangilandi)" : ""}`, `🎤 Nutq: ${stars5(r.nutq)}`, `🎬 Kamera oldida: ${stars5(r.kamera)}`, `➗ Matematika: ${stars5(r.matematika)}`];
  if (b.report.comment) lines.push(`💬 Ustoz: «${esc(b.report.comment)}»`);
  if (!b.want_main_at && b.status !== "converted") lines.push("", offerText(offer(s, b)));
  return lines.join("\n");
}
async function apiReport(user: Row, body: Row) {
  const b = await bookingByCode(String(body.code ?? ""));
  if (!b || !["paid", "attended", "converted"].includes(b.status)) throw new HttpError(409, "status");
  if (!b.lesson || Date.parse(b.lesson.starts_at) - Date.now() > 30 * 60000) throw new HttpError(409, "too_early");
  const r = body.ratings && typeof body.ratings === "object" ? body.ratings : {};
  const ratings = { nutq: intIn(r.nutq, 1, 5), kamera: intIn(r.kamera, 1, 5), matematika: intIn(r.matematika, 1, 5) };
  if (ratings.nutq === null || ratings.kamera === null || ratings.matematika === null) throw new HttpError(400, "ratings");
  const comment = String(body.comment ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  const at = new Date().toISOString();
  const patch: Row = { report: { ratings, comment, by: user.id, at }, updated_at: at };
  const marking = b.status === "paid";
  if (marking) Object.assign(patch, { status: "attended", attended_at: at, marked_by: user.id });
  await db.from("sik_bookings").update(patch).eq("id", b.id);
  Object.assign(b, patch);
  if (b.child_id) {
    if (marking) await award(b.child_id, "attend", ATTEND_POINTS, `attend:${b.id}`, "Darsga keldi", user.id);
    await award(b.child_id, "report", ratings.nutq + ratings.kamera + ratings.matematika, `report:${b.id}`, "Ustoz bahosi", user.id);
  }
  const p = await parentOf(b.parent_id);
  if (p) {
    await crmBooking(b, p, b.lesson);
    const first = await claim(b.id, "report"), s = await settings();
    await markKept([b], s);
    await send(p.telegram_id, reportText(b, s, !first), inline([...(b.want_main_at || b.status === "converted" ? [] : [[cb("✅ Asosiy kursga yozilish", `MAIN:${b.code}`)]]), [app("🐻 Super Ayiq")]]));
    await notice(p.telegram_id, "report", `Ustoz bahosi: ${b.child_name}`, `Nutq ${ratings.nutq}/5 · kamera ${ratings.kamera}/5 · matematika ${ratings.matematika}/5${comment ? ` · «${comment}»` : ""}`, { ratings }, b.child_id ?? null);
    if (marking) await toOperators(`sik-attended:${b.id}`, p, `⭐ SIK: darsga keldi — asosiy kursga taklif qiling · ${b.child_name}, ${b.child_age} yosh`);
  }
  return { status: b.status, report: patch.report };
}
// The child moved to the main course: the bear stays open for good.
async function apiConvert(body: Row) {
  const b = await bookingByCode(String(body.code ?? ""));
  if (!b || !PAID.includes(b.status)) throw new HttpError(409, "status");
  const at = new Date().toISOString();
  await db.from("sik_bookings").update({ status: "converted", converted_at: at, updated_at: at }).eq("id", b.id);
  b.status = "converted";
  if (b.child_id) await db.from("sik_children").update({ status: "student", access_until: null, updated_at: at }).eq("id", b.child_id);
  const p = await parentOf(b.parent_id);
  if (p) {
    await crmBooking(b, p, b.lesson);
    const line = await studentLine(b.child_id);
    await send(p.telegram_id, `🎉 <b>${esc(b.child_name)}</b> — endi Super Intellekt Kids o‘quvchisi! ${line} Ballar va tangalar saqlanadi.`, inline([[app("🐻 Super Ayiq")]]));
    await notice(p.telegram_id, "student", `${b.child_name} — o‘quvchi!`, `${line} Ballar va tangalar saqlanadi.`, {}, b.child_id ?? null);
  }
  return { status: "converted" };
}
async function apiInvite(user: Row, body: Row, role: string | null) {
  const kids = (Array.isArray(body.children) ? body.children : []).slice(0, 5)
    .map((k: Row) => ({ name: cleanName(k?.name), age: intIn(k?.age, 3, 18) })).filter((k: Row) => k.name && k.age);
  if (!kids.length) throw new HttpError(400, "children");
  const k = phoneKey(body.phone);
  const lessonId = String(body.lesson_id ?? "");
  const row: Row = {
    parent_name: cleanName(body.parent_name) || null, phone: k ? `+998${k}` : null, children: kids, paid: body.paid === true,
    lesson_id: /^[0-9a-f-]{36}$/.test(lessonId) ? lessonId : null, note: String(body.note ?? "").slice(0, 200) || null, created_by: user.id,
  };
  for (let i = 0; i < 5; i++) {
    const code = randCode(6, "0123456789");
    const { error } = await db.from("sik_invites").insert({ ...row, code });
    if (!error) {
      const s = await settings();
      if (row.paid && role !== "owner") await ownersAlert(`💳 <b>Super Intellekt Kids</b>: administrator ${esc(user.name || user.id)} oilani <b>to‘langan</b> deb kiritdi — ${esc(row.parent_name ?? "")}${row.parent_name ? ", " : ""}${kids.map((x: Row) => esc(x.name)).join(", ")}. Pul sizga yetib kelganini tekshiring.`, null);
      return { code, link: s.bot.username ? `https://t.me/${s.bot.username}?start=f_${code}` : null, bot: s.bot.username ?? null };
    }
    if (error.code !== "23505") throw new HttpError(500, "db");
  }
  throw new HttpError(500, "code");
}
async function apiInvites() {
  const { data } = await db.from("sik_invites").select("code,parent_name,children,paid,created_at,used_at").order("created_at", { ascending: false }).limit(20);
  const s = await settings();
  return { invites: data ?? [], bot: s.bot.username ?? null };
}
async function apiKids(body: Row) {
  const q = String(body.q ?? "").trim().toLowerCase();
  const { data } = await db.from("sik_children").select("id,name,age,status,parent_id,bear_name").neq("status", "left").order("created_at", { ascending: false }).limit(300);
  const pids = [...new Set((data ?? []).map((c: Row) => c.parent_id))];
  const { data: ps } = pids.length ? await db.from("sik_parents").select("telegram_id,parent_name,tg_name,phone").in("telegram_id", pids) : { data: [] };
  const byId = new Map<number, Row>((ps ?? []).map((p: Row) => [Number(p.telegram_id), p]));
  const list = (data ?? []).map((c: Row) => { const p = byId.get(c.parent_id) ?? {}; return { id: c.id, name: c.name, age: c.age, status: c.status, parent: parentName(p), phone: p.phone ?? "" }; })
    .filter((c: Row) => !q || c.name.toLowerCase().includes(q) || c.parent.toLowerCase().includes(q) || String(c.phone).includes(q.replace(/\D/g, "") || "~"));
  const page = list.slice(0, 30);
  const t = await totals(page.map((c: Row) => c.id));
  return { kids: page.map((c: Row) => ({ ...c, coins: t[c.id]?.coins ?? 0, points: t[c.id]?.points ?? 0, month_points: t[c.id]?.period ?? 0 })) };
}
// Coins: credits from B2B orders and prizes, debits when the owner paid cash or counted them as a discount.
async function apiCoinsAdd(user: Row, body: Row) {
  const c = await childById(String(body.child ?? ""));
  if (!c) throw new HttpError(404, "child");
  const kind = String(body.kind ?? "");
  if (!["order", "prize", "payout", "discount", "adjust"].includes(kind)) throw new HttpError(400, "kind");
  let amount = kind === "adjust" ? intIn(body.amount, -1000000, 1000000) : intIn(body.amount, 1, 1000000);
  if (amount === null || amount === 0) throw new HttpError(400, "amount");
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const balance = await coinsOf(c.id);
  if (kind === "payout" || kind === "discount") {
    if (amount > balance) throw new HttpError(409, "balance");
    if (kind === "discount" && amount * COIN_SOM > Math.round((await settings()).prices.course_price * DISCOUNT_MAX_PCT / 100)) throw new HttpError(409, "discount_max");
    amount = -amount;
  }
  if (balance + amount < 0) throw new HttpError(409, "balance");
  const ref = crypto.randomUUID();
  const { error } = await db.from("sik_coins").insert({ child_id: c.id, kind, amount, note: note || null, ref: `${kind}:${ref}`, created_by: user.id });
  if (error) throw new HttpError(500, "db");
  if (kind === "order") await award(c.id, "order", ORDER_POINTS, `order:${ref}`, note || "B2B buyurtma", user.id);
  const nb = balance + amount;
  const label: Record<string, string> = { order: "B2B buyurtma", prize: "Sovrin", payout: "Pulga aylantirildi", discount: "Kurs to‘loviga chegirma", adjust: "Tuzatish" };
  await send(c.parent_id, `💰 <b>${esc(c.name)}</b>: ${amount > 0 ? "+" : "−"}${Math.abs(amount)} tanga — ${esc(note || label[kind])}.\nBalans: <b>${nb} tanga</b> (${sum(nb * COIN_SOM)} so‘m).`, inline([[app("🐻 Hamyon", "#wallet")]]));
  await notice(c.parent_id, "coins", `${amount > 0 ? "+" : "−"}${Math.abs(amount)} tanga`, `${c.name}: ${note || label[kind]} · balans ${nb} tanga`, { amount }, c.id);
  return { balance: nb };
}
async function apiLessonSave(user: Row, body: Row) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(body.date ?? "")), t = /^(\d{2}):(\d{2})$/.exec(String(body.time ?? ""));
  if (!d || !t || +t[1] > 23 || +t[2] > 59) throw new HttpError(400, "datetime");
  const startMs = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]) - TZ_MS;
  if (!Number.isFinite(startMs)) throw new HttpError(400, "datetime");
  const teacher = Number(body.teacher_id);
  const row = {
    starts_at: iso(startMs), duration_min: intIn(body.duration_min ?? LESSON_DEFAULT.duration_min, 15, 240) ?? LESSON_DEFAULT.duration_min,
    seats: intIn(body.seats ?? LESSON_DEFAULT.seats, 1, 200) ?? LESSON_DEFAULT.seats,
    title: String(body.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || LESSON_DEFAULT.title,
    teacher_id: Number.isSafeInteger(teacher) && teacher > 0 ? teacher : null, updated_at: new Date().toISOString(),
  };
  const id = String(body.id ?? "");
  if (id) {
    const { data: was } = await db.from("sik_lessons").select("*").eq("id", id).maybeSingle();
    if (!was) throw new HttpError(404, "lesson");
    await db.from("sik_lessons").update(row).eq("id", id);
    if (Date.parse(was.starts_at) !== startMs || was.duration_min !== row.duration_min) await lessonMoved({ ...was, ...row });
    return { id };
  }
  if (startMs < Date.now()) throw new HttpError(400, "past");
  const { data, error } = await db.from("sik_lessons").insert({ ...row, created_by: user.id }).select("id").single();
  if (error || !data) throw new HttpError(500, "db");
  return { id: data.id, told: await announceLessons() };
}
// A new lesson day: the parents still waiting for one hear about it — in the bot chat with the day buttons, in the
// Mini App with a button that opens the days (at most once in 3 hours: several lessons added in a row make one message).
async function announceLessons(): Promise<number> {
  const lessons = await openLessons();
  if (!lessons.length) return 0;
  const { data: chat } = await db.from("sik_parents").select("*").eq("state", "lesson").limit(30);
  for (const p of chat ?? []) await askLessons(p, null, "🆕 Yangi sinov darsi qo‘shildi!");
  let n = (chat ?? []).length;
  const inChat = new Set((chat ?? []).map((p: Row) => Number(p.telegram_id)));
  const now = Date.now();
  const { data: kids } = await db.from("sik_children").select("id,parent_id,name,status").in("status", ["new", "trial"]).gte("created_at", iso(now - 60 * 86400000)).limit(500);
  if (!kids?.length) return n;
  const { data: bs } = await db.from("sik_bookings").select("child_id,status,hold_until").in("child_id", kids.map((c: Row) => c.id)).in("status", LIVE);
  const busyKids = new Set((bs ?? []).filter((b: Row) => holds(b, now)).map((b: Row) => b.child_id));
  const waiting = new Map<number, Row[]>();
  for (const c of kids) {
    const pid = Number(c.parent_id);
    if (busyKids.has(c.id) || inChat.has(pid)) continue;
    waiting.set(pid, [...(waiting.get(pid) ?? []), c]);
  }
  const ids = [...waiting.keys()].slice(0, 60);
  if (!ids.length) return n;
  const { data: told } = await db.from("sik_notices").select("parent_id").eq("kind", "lesson_new").in("parent_id", ids).gt("created_at", iso(now - 3 * 3600_000));
  const recent = new Set((told ?? []).map((r: Row) => Number(r.parent_id)));
  const days = lessons.slice(0, 4).map((l) => `📅 ${fmtWhen(l.starts_at)} · ${l.free} joy`);
  for (const id of ids) {
    if (recent.has(id)) continue;
    const list = waiting.get(id) ?? [];
    const prepaid = list.some((c) => c.status === "trial");
    await send(id, ["🆕 <b>Sinov darsi kunlari:</b>", ...days, "", `${list.map((c) => esc(c.name)).join(", ")} uchun kunni ilovada tanlang${prepaid ? " — to‘lov balansingizdan olinadi" : ""}.`].join("\n"), inline([[app("📅 Kunni tanlash", "#book")]]));
    await notice(id, "lesson_new", "Sinov darsi kunlari qo‘shildi", `${fmtWhen(lessons[0].starts_at)}${lessons.length > 1 ? ` va yana ${lessons.length - 1} kun` : ""}`, {});
    n++;
  }
  return n;
}
async function lessonMoved(l: Row) {
  const { data: bs } = await db.from("sik_bookings").select("*").eq("lesson_id", l.id).in("status", ["pending_payment", "check_sent", "paid", "attended", "no_show"]);
  const until = lessonEnd(l) + AFTER_MS;
  for (const b of bs ?? []) {
    if (PAID.includes(b.status)) {
      const child = b.child_id ? await childById(b.child_id) : null;
      await db.from("sik_bookings").update({ access_until: iso(accessEnd(until, child)), credit_until: await creditEnd(until), updated_at: new Date().toISOString() }).eq("id", b.id);
      if (child) await openTrial(child, until);
    }
    await db.from("sik_sent").delete().eq("booking_id", b.id).in("kind", ["r24", "r2"]);
    if (b.status === "pending_payment" && !holds(b, Date.now())) continue;
    await send(b.parent_id, `🔔 Sinov darsi vaqti o‘zgardi: <b>${esc(b.child_name)}</b> — ${fmtWhen(l.starts_at)}`);
    await notice(b.parent_id, "lesson", "Dars vaqti o‘zgardi", `${b.child_name} — ${fmtWhen(l.starts_at)}`, {}, b.child_id ?? null);
  }
}
async function apiLessonCancel(body: Row) {
  const id = String(body.id ?? "");
  const { data: bs } = await db.from("sik_bookings").select("status,hold_until").eq("lesson_id", id).in("status", LIVE);
  if ((bs ?? []).some((b: Row) => holds(b, Date.now()))) throw new HttpError(409, "has_bookings");
  await db.from("sik_lessons").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", id);
  return { cancelled: true };
}
async function apiSettings() {
  const s = await settings();
  return { card: s.card, center: s.center, prices: s.prices, discounts: s.discounts, referral: s.referral, bot: s.bot.username ?? null };
}
// Each section is saved only when sent.
async function apiSettingsSave(user: Row, body: Row) {
  const obj = (v: unknown): Row | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Row : null);
  const line = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const c = obj(body.card), z = obj(body.center), pr = obj(body.prices), rf = obj(body.referral);
  if (c) await setSetting("card", { number: String(c.number ?? "").replace(/[^\d ]/g, "").replace(/\s+/g, " ").trim().slice(0, 23), holder: line(c.holder, 60) }, user.id);
  if (z) {
    const map = String(z.map_url ?? "").trim();
    await setSetting("center", { address: line(z.address, 200), landmark: line(z.landmark, 200), map_url: /^https:\/\/\S+$/.test(map) ? map.slice(0, 300) : "" }, user.id);
  }
  if (pr) {
    const price = intIn(pr.price, 1000, 10000000), course = intIn(pr.course_price, 1000, 100000000);
    if (price === null || course === null) throw new HttpError(400, "prices");
    await setSetting("prices", { price, course_price: course }, user.id);
  }
  if (rf) {
    const coins = intIn(rf.inviter_coins, 0, 100000), discount = intIn(rf.friend_discount, 0, 10000000);
    if (coins === null || discount === null) throw new HttpError(400, "referral");
    await setSetting("referral", { inviter_coins: coins, friend_discount: discount }, user.id);
  }
  return await apiSettings();
}
async function apiStaff() {
  const { data } = await db.from("sik_staff").select("telegram_id,name,username,status,role,created_at").in("status", ["pending", "active"]).order("created_at");
  return { staff: data ?? [] };
}
async function apiStaffSet(user: Row, body: Row) {
  const id = Number(body.telegram_id), status = String(body.status ?? "");
  const role = body.role === "admin" ? "admin" : body.role === "teacher" ? "teacher" : null;
  if (!Number.isSafeInteger(id) || id <= 0 || !["active", "removed"].includes(status)) throw new HttpError(400, "staff");
  await setStaff(id, status, role, user.id);
  return { telegram_id: id, status, role };
}
