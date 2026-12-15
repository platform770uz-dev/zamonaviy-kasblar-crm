// operator-api — the call-centre operator's work panel: the Mini App «Profil» of @eduteachuz_bot
// (page operator-skript/profil/). The owner's decisions: survey of 2026-11-29; this is stage 1, leads and calls.
// With the panel on, the bot is only this panel: the call script that used to live in the bot is removed.
//
// A lead of the CRM list («Загрузка лидов через Excel», shown as «Лиды») belongs to the operator who took it from the
// shared queue (table operator_lead_claims). He sees the free leads without their phones and takes any, at most 10
// he has not called yet. He records his calls here exactly as «Записать звонок» of the CRM does (the same fields of
// the lead, note, journal, callback reminder and archive), so the owner keeps seeing everything in the CRM, and the
// trigger lead_call_result_notify still tells the owner and asks the AI for a tip. A lead that is not called within
// 24 hours after its time (Sunday is not counted) goes back to the queue: ?tick=1, pg_cron job operator-api-tick.
//
// Earnings (owner, 2026-11-30): an operator gets 10% of the first month a family really paid in the Super Intellekt
// Kids bot. The database counts it — trigger sik_money_operator_commission on the families' so'm ledger, tables
// operator_commissions and operator_payouts — so this function only shows the numbers, tells the operator about a new
// deal, and lets the owner mark a payout or add a past deal by hand.
//
// «Yangi lidlar» (owner, 2026-12-09: the CRM column «Свежие лиды» in this panel too): applications nobody has called
// yet, or left again after the last call — freshOf, the same rule as freshLeadInfo in the CRM's app.js. state returns
// the free ones (names and sources only, as the queue does) and marks the operator's own leads with `fresh`.
//
// «B2B» (owner, 2026-12-15: the B2B leads of the 50 000 ad — a separate column in the operator's panel): businesses that
// ordered a video, CRM tab «B2B заказы». Not pupils, so none of the lead rules above apply to them: no queue, no 24
// hours, no archive, no AI. The operator takes a free one («Olish», the phone opens then), calls and writes the result;
// everything is kept in the record itself, so the owner sees it in the CRM: «Holat», «Оператор», «Результат звонка».
// The holder is values.operator_id while «Оператор» is filled: the owner frees a lead by clearing «Оператор» in the CRM.
//
// Doors: /api/<action> — the Mini App; header x-telegram-init-data signed with EDUTEACH_BOT_TOKEN; only an operator the
// owner accepted (skript_operatorlar.holat = 'faol') or an owner. ?tick=1 — the cron, x-crm-secret = crm_maxfiy.tg_ichki.
// Tests: x-crm-secret + x-selftest-as: <telegram id> acts as an operator with that id; x-selftest-dry: 1 changes
// nothing and returns what would be written or sent.
// The switch operator_settings.profile.live: false = the operators still work the old way (see operator-notify and
// eduteach-bot) and the profile opens only for owners and tests.
// Personal data never goes to the logs.
import { createClient } from "npm:@supabase/supabase-js@2";
import { AsyncLocalStorage } from "node:async_hooks";

const BOT_TOKEN = (Deno.env.get("EDUTEACH_BOT_TOKEN") ?? "").trim();
const SUPA_URL = Deno.env.get("SUPABASE_URL") ?? "";
const APP_URL = "https://platform770uz-dev.github.io/operator-skript/profil/";
const LEADS_TAB = "20b419be-7a75-4051-9993-6c755c4a5d68"; // the CRM tab «Загрузка лидов через Excel»
const ORIGINS = new Set(["https://platform770uz-dev.github.io", "http://localhost:8771", "http://127.0.0.1:8771"]);
const HOUR = 3600_000, DAY = 24 * HOUR;
const TZ_MS = 5 * HOUR; // Asia/Tashkent, UTC+5 all year
const TAKE_LIMIT = 10; // leads an operator may hold without having called them
const OVERDUE_MS = 24 * HOUR; // a lead not called this long after its time goes back to the queue (Sunday not counted)
const INIT_MAX_AGE_S = 2 * 86400; // the Mini App must have been opened within two days
const WORK_FROM = 13, WORK_TO = 19; // the operators' working hours, Mon–Sat (as in operator-notify and the CRM)
const CALL_LOG_LIMIT = 30, NO_ANSWER_LIMIT = 3; // as in the CRM (app.js: callLogLimit, noAnswerLimit)
const COMMISSION_PCT = 10; // the operator's share of a deal (the same number as in the trigger sik_money_operator_commission)
const SIK_BOT = "SuperIntellektBot"; // the parents' bot: an operator's personal link leads there
const NEWS_FROM = 9, NEWS_TO = 21; // a new deal is told to the operator between these hours, any day
const FRESH_MAX = 100; // «Yangi lidlar»: the free fresh leads sent in one answer, the newest first
const B2B_TAB = "b2b50000-2c41-4d7a-9a5e-3f0c8d1e7a21"; // the CRM tab «B2B заказы» (meta-yba-webhook, route 'b2b')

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
type Who = { id: number; role: "operator" | "owner"; name: string };
type Lead = { id: string; values: Row; created_at: string; updated_at: string };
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
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (ms: number) => new Date(ms).toISOString();
const text = (v: unknown, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const fmtShort = (t: string) => {
  const d = new Date(Date.parse(t) + TZ_MS);
  return Number.isNaN(d.getTime()) ? "" : `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
const dayStart = (ms: number) => Math.floor((ms + TZ_MS) / DAY) * DAY - TZ_MS; // the start of the Tashkent day, in UTC ms
const tday = (ms: number) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const isUuid = (v: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(v ?? ""));
const monthStart = (ms: number) => { const d = new Date(ms + TZ_MS); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - TZ_MS; }; // the Tashkent month, in UTC ms
const som = (n: number) => String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, " "); // 96000 → «96 000»
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
    console.error("operator-api failed", String(error).slice(0, 200));
    const out = dryOut();
    return json({ ok: false, error: "server", ...(out ? { detail: String(error).slice(0, 300) } : {}) }, 500, origin);
  }
}

// ---------- Telegram (the operators' bot) ----------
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

// ---------- who is asking ----------
// The Mini App data Telegram signed for the operators' bot (the same check as in eduteach-bot ?access=1).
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
// An owner (tg_chatlar) or an operator the owner accepted (skript_operatorlar). Anyone else gets his request status.
async function whoIs(id: number): Promise<{ who: Who | null; status: string }> {
  const [{ data: staff }, { data: op }] = await Promise.all([
    db.from("tg_chatlar").select("rol,ism,tasdiqlangan,bloklangan").eq("chat_id", id).maybeSingle(),
    db.from("skript_operatorlar").select("ism,username,holat").eq("chat_id", id).maybeSingle(),
  ]);
  if (staff && staff.tasdiqlangan && !staff.bloklangan && staff.rol === "owner") return { who: { id, role: "owner", name: text(staff.ism, 80) || "Rahbar" }, status: "faol" };
  if (op?.holat === "faol") return { who: { id, role: "operator", name: text(op.ism, 80) || (op.username ? `@${text(op.username, 60)}` : `Operator ${id}`) }, status: "faol" };
  return { who: null, status: String(op?.holat ?? "yangi") };
}
let settingsMemo: { at: number; live: boolean } | null = null;
async function profileLive(): Promise<boolean> {
  if (settingsMemo && Date.now() - settingsMemo.at < 15000) return settingsMemo.live;
  const { data, error } = await db.from("operator_settings").select("value").eq("key", "profile").maybeSingle();
  if (error) throw new Error(`settings ${error.code}`);
  settingsMemo = { at: Date.now(), live: data?.value?.live === true };
  return settingsMemo.live;
}

// <queue-rules> Правила очереди звонков. Блок одинаков в app.js и в supabase/functions/lead-queue/index.ts (там у
// параметров дописан тип any) — менять обе стороны вместе.
const LEAD_QUEUE_GROUPS = ["callback", "new", "meeting", "no_show", "attended", "idle"];
const LEAD_QUEUE_DAY_MS = 24 * 60 * 60 * 1000;
const leadQueueDay = (ms: any) => Math.floor((ms + 5 * 60 * 60 * 1000) / LEAD_QUEUE_DAY_MS); // номер дня по Ташкенту (UTC+5)
// Строка ИИ-подсказки по метке: «Xulosa», «Ayting», «Holat».
function leadTipLine(tip: any, label: any) {
  for (const raw of String(tip || "").split(/\n+/)) {
    const line = raw.replace(/\*/g, "").trim();
    if (line.toLowerCase().startsWith(label.toLowerCase() + ":")) return line.slice(label.length + 1).trim();
  }
  return "";
}
// Что сейчас делать с лидом. null — в очереди ему не место: ученик или ждёт назначенного времени.
function leadQueueItem(record: any, nowMs: any, isStudent: any) {
  const values = record.values || {};
  const status = String(values["Статус консультации"] || "new");
  if (isStudent || status === "student") return null;
  const survey = values["Опрос"] && typeof values["Опрос"] === "object" ? values["Опрос"] : {};
  const note = String(values["Результат последнего звонка"] || "").trim();
  const tip = String(values["ИИ-комментарий"] || "");
  const log = Array.isArray(values["Звонки"]) ? values["Звонки"] : [];
  const updatedMs = Date.parse(record.updated_at || record.created_at || "") || 0;
  const lastLogMs = log.length ? Date.parse(String(log[log.length - 1].at || "")) || 0 : 0;
  const lastCallMs = lastLogMs || (note ? updatedMs : 0);
  const appliedMs = Date.parse(String(values.latest_submission_time || values.created_time || "")) || Date.parse(record.created_at || "") || 0;
  const applications = Math.max(1, Math.floor(Number(values.submission_count) || 1));
  const callbackMs = Date.parse(String(values["Время повторной связи"] || ""));
  const meetingMs = Date.parse(String(survey.meetingAt || ""));
  const heat = /^(issiq|iliq|sovuq)/i.exec(leadTipLine(tip, "Holat"));
  const item = (group: any, at: any, extra: any) => ({ group, at, hot: heat ? heat[1].toLowerCase() : "", say: leadTipLine(tip, "Ayting"), applications, ...(extra || {}) });
  // 1. Подошло время перезвона: обещанный звонок, повтор после недозвона, «думает».
  if (Number.isFinite(callbackMs) && callbackMs <= nowMs) return item("callback", callbackMs, null);
  // 2. Заявка: ещё ни разу не звонили — или человек оставил заявку ещё раз после последнего звонка.
  if (!note && status === "new") return item("new", appliedMs, null);
  if (note && applications >= 2 && (lastLogMs ? appliedMs > lastLogMs : appliedMs >= updatedMs - 15 * 60 * 1000)) return item("new", appliedMs, { repeat: true });
  // Звонок назначен на потом — лид ждёт своего времени.
  if (Number.isFinite(callbackMs)) return null;
  if (status === "booked") {
    if (Number.isFinite(meetingMs)) {
      // 3. Консультация сегодня — напомнить. Если сегодня уже звонили, второй раз не дёргаем.
      if (meetingMs > nowMs) return leadQueueDay(meetingMs) === leadQueueDay(nowMs) && !(lastLogMs && leadQueueDay(lastLogMs) === leadQueueDay(nowMs)) ? item("meeting", meetingMs, null) : null;
      // 4. Время консультации прошло больше часа назад, а приход не отмечен.
      return nowMs - meetingMs > 60 * 60 * 1000 ? item("no_show", meetingMs, null) : null;
    }
    // Записан без времени встречи (старые записи): через сутки спрашиваем, пришёл ли.
    return nowMs - lastCallMs > LEAD_QUEUE_DAY_MS ? item("no_show", lastCallMs, { noTime: true }) : null;
  }
  // 5. Был на консультации, но ещё не ученик.
  if (status === "attended") return item("attended", lastCallMs, null);
  // 6. Разговор был, а следующего шага нет: позвонить ещё раз или отправить в архив.
  return item("idle", lastCallMs || updatedMs, null);
}
// Порядок очереди: группы — по списку LEAD_QUEUE_GROUPS, внутри группы — как удобнее звонить.
function leadQueueOrder(a: any, b: any, nowMs: any) {
  const byGroup = LEAD_QUEUE_GROUPS.indexOf(a.group) - LEAD_QUEUE_GROUPS.indexOf(b.group);
  if (byGroup) return byGroup;
  if (a.group === "callback") {
    // Сначала обещанные на сегодня — по времени; за ними просроченные с прошлых дней — самые недавние первыми.
    const aToday = leadQueueDay(a.at) === leadQueueDay(nowMs), bToday = leadQueueDay(b.at) === leadQueueDay(nowMs);
    if (aToday !== bToday) return aToday ? -1 : 1;
    return aToday ? a.at - b.at : b.at - a.at;
  }
  if (a.group === "meeting") return a.at - b.at; // ближайшая консультация первой
  if (a.group === "idle") {
    // Внутри «нет следующего шага» — по оценке ИИ: горячие, тёплые, без оценки, холодные.
    const heat: any = { issiq: 0, iliq: 1, "": 2, sovuq: 3 };
    if (heat[a.hot] !== heat[b.hot]) return heat[a.hot] - heat[b.hot];
  }
  return b.at - a.at; // заявки, пропущенные консультации и остальные — самые свежие первыми
}
// </queue-rules>

// <call-rules> What a call result writes into the lead — the same rules as «Записать звонок» of the CRM (app.js:
// callResults, refusalReasons, noAnswerStreak, nextWorkingTime, autoCallbackTime, composeCallNote, callOutcome).
// Change both sides together. An operator has no «paid» and no «came / did not come»: payments are confirmed in the
// Super Intellekt Kids bot, and the visit is marked in the centre.
const CALL_RESULTS: Record<string, string> = {
  no_answer: "Javob bermadi", callback: "Qayta aloqa", thinking: "O‘ylab ko‘radi", booked: "Uchrashuv belgilandi", paid: "To‘lov qildi",
  refused: "Rad etdi", wrong_number: "Noto‘g‘ri raqam", attended: "Konsultatsiyaga keldi", no_show: "Konsultatsiyaga kelmadi",
};
const OPERATOR_RESULTS = ["no_answer", "callback", "thinking", "booked", "refused", "wrong_number"];
const REFUSAL_REASONS = ["Narx", "Uzoq", "Vaqt yo‘q", "Oila qarshi", "Qiziqmaydi", "Boshqa"];
const surveyOf = (values: Row): Row => (values["Опрос"] && typeof values["Опрос"] === "object" && !Array.isArray(values["Опрос"]) ? values["Опрос"] : {});
const callLog = (values: Row): Row[] => (Array.isArray(values["Звонки"]) ? values["Звонки"] : []);
function noAnswerStreak(values: Row): number {
  const log = callLog(values), last = log[log.length - 1];
  if (last) return last.result === "no_answer" ? Math.max(1, Number(last.attempt) || 1) : 0;
  return String(values["Статус консультации"] || "") === "no_answer" ? 1 : 0;
}
// A callback the system sets itself lands in the working hours: a late evening or a Sunday moves to 13:30 of the
// next working day.
function nextWorkingTime(fromMs: number): number {
  let t = fromMs + TZ_MS; // «local» milliseconds: getUTC* reads Tashkent time
  for (let i = 0; i < 9; i++) {
    const d = new Date(t);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const open = start + WORK_FROM * HOUR + HOUR / 2, lastCall = start + WORK_TO * HOUR - HOUR / 2;
    if (d.getUTCDay() !== 0) {
      if (t < open) { t = open; break; }
      if (t <= lastCall) break;
    }
    t = start + DAY + WORK_FROM * HOUR + HOUR / 2;
    if (new Date(t).getUTCDay() !== 0) break;
  }
  return t - TZ_MS;
}
// soon — in 3 hours (the first unanswered call), tomorrow — the next day (the second), later — in two days («thinking»).
function autoCallbackTime(kind: "soon" | "tomorrow" | "later", nowMs: number): number {
  if (kind === "soon") return nextWorkingTime(nowMs + 3 * HOUR);
  const local = new Date(nowMs + TZ_MS);
  const minutes = Math.min(Math.max(local.getUTCHours() * 60 + local.getUTCMinutes(), WORK_FROM * 60 + 30), WORK_TO * 60 - 30);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + (kind === "tomorrow" ? 1 : 2) * DAY;
  return nextWorkingTime(start + minutes * 60000 - TZ_MS);
}
// The operator's note about the call: only what is known.
function composeCallNote(entry: Row): string {
  const glue = (parts: string[], separator: string) => parts.filter(Boolean).join(separator);
  const line = (label: string, value: string) => (value ? label + ": " + value + "." : "");
  const uz = (code: string) => CALL_RESULTS[code] || "";
  const deal = (code: string) => line("Kelishuv", glue([uz(code), code === "booked" ? (entry.meeting ? fmtShort(entry.meeting) : "") : ""], " — "));
  const lines: string[] = [];
  if (entry.result === "no_answer") lines.push("Javob bermadi" + (entry.attempt > 1 ? " (" + entry.attempt + "-urinish)" : "") + ".");
  else if (entry.result === "wrong_number") lines.push("Noto‘g‘ri raqam.");
  else if (entry.result === "attended" || entry.result === "no_show") lines.push(uz(entry.result) + ".", entry.then ? deal(entry.then) : "");
  else lines.push(deal(entry.result));
  lines.push(line("E’tiroz", (entry.reasons || []).join(", ")), line("Keyingi qo‘ng‘iroq", entry.next ? fmtShort(entry.next) : ""), entry.note ? "Izoh: " + entry.note : "");
  return glue(lines, "\n");
}
// What the result does to the lead: a new status or the archive with a reason.
function callOutcome(entry: Row, currentStatus: string): { status?: string; archive?: string; student?: boolean } {
  const kind = entry.then || entry.result;
  const visited = entry.result === "attended";
  if (kind === "refused") return { archive: "Отказ" };
  if (kind === "wrong_number") return { archive: "Неверный номер" };
  if (kind === "no_answer") return entry.giveUp ? { archive: "Не дозвонились" } : { status: "no_answer" };
  if (kind === "booked") return { status: "booked" };
  if (kind === "paid") return { status: visited ? "attended" : currentStatus || "new", student: true };
  if (kind === "callback" || kind === "thinking") return { status: visited ? "attended" : "callback" };
  return { status: visited ? "attended" : currentStatus || "new" };
}
// </call-rules>

// ---------- the 24 hours of a lead ----------
// When the holder has to call: the moment the lead's turn came by the queue rules, but not before he took it.
// A consultation today is only a reminder, and a lead waiting for its time has no deadline.
function dueOf(item: Row | null, claim: Row): number | null {
  if (!item || item.group === "meeting") return null;
  const takenMs = Date.parse(String(claim.taken_at)) || 0;
  const turnMs = item.group === "no_show" && !item.noTime ? Number(item.at) + HOUR : Number(item.at) || 0;
  return Math.max(takenMs, turnMs);
}
// 24 hours for the call, Sundays (Tashkent days) not counted: a lead taken on Saturday evening is due on Monday evening.
function deadlineOf(dueMs: number): number {
  let end = dueMs + OVERDUE_MS;
  for (let guard = 0; guard < 6; guard++) {
    let sunday = 0;
    for (let start = dayStart(dueMs); start < end; start += DAY) {
      if (new Date(start + TZ_MS).getUTCDay() === 0) sunday += Math.max(0, Math.min(end, start + DAY) - Math.max(dueMs, start));
    }
    if (dueMs + OVERDUE_MS + sunday === end) break;
    end = dueMs + OVERDUE_MS + sunday;
  }
  return end;
}

// ---------- reading the leads ----------
async function loadLeads(): Promise<Map<string, Lead>> {
  const rows = await pages((from, to) => db.from("custom_records").select("id,values,created_at,updated_at").eq("tab_id", LEADS_TAB).order("created_at").order("id").range(from, to));
  return new Map(rows.map((r) => [String(r.id), r as Lead]));
}
async function studentIds(): Promise<Set<string>> {
  const rows = await pages((from, to) => db.from("lead_students").select("record_id").eq("tab_id", LEADS_TAB).order("record_id").range(from, to));
  return new Set(rows.map((r) => String(r.record_id)));
}
async function openClaims(): Promise<Row[]> {
  return await pages((from, to) => db.from("operator_lead_claims").select("*").eq("tab_id", LEADS_TAB).is("released_at", null).order("id").range(from, to));
}
const isStudent = (lead: Lead, students: Set<string>) => students.has(lead.id) || String(lead.values?.["Статус консультации"] || "") === "student";

// <fresh-rules> «Yangi lidlar» = the CRM column «Свежие лиды» (owner, 2026-12-09): an application nobody has called
// yet, or one the person left again after the last call. The same rule as freshLeadInfo in app.js of the CRM — change
// both sides together. at — the time of the (latest) application.
function freshOf(lead: Lead): { at: number; repeat: boolean } | null {
  const v = lead.values || {};
  const status = String(v["Статус консультации"] || "new");
  if (status === "student") return null;
  const note = String(v["Результат последнего звонка"] || "").trim();
  const appliedMs = Date.parse(String(v.latest_submission_time || v.created_time || "")) || Date.parse(lead.created_at || "") || 0;
  if (!note && status === "new") return { at: appliedMs, repeat: false };
  const applications = Math.max(1, Math.floor(Number(v.submission_count) || 1));
  if (!note || applications < 2) return null;
  const log = callLog(v);
  const lastLogMs = log.length ? Date.parse(String(log[log.length - 1]?.at || "")) || 0 : 0;
  const updatedMs = Date.parse(lead.updated_at || lead.created_at || "") || 0;
  const again = lastLogMs ? appliedMs > lastLogMs : appliedMs >= updatedMs - 15 * 60 * 1000;
  return again ? { at: appliedMs, repeat: true } : null;
}
// </fresh-rules>

// A lead for the lists: no phone here (the free queue shows it), the holder's deadline when it is his.
function leadItem(lead: Lead, nowMs: number, claim: Row | null) {
  const v = lead.values || {};
  const q = leadQueueItem(lead, nowMs, false);
  const fresh = freshOf(lead);
  const status = text(v["Статус консультации"], 20) || "new";
  const nextMs = Date.parse(String(v["Время повторной связи"] || ""));
  const meetingMs = Date.parse(String(surveyOf(v).meetingAt || ""));
  const log = callLog(v);
  const visit = status === "attended" ? [...log].reverse().find((e) => e?.result === "attended") : null;
  const due = claim ? dueOf(q, claim) : null;
  return {
    id: lead.id, name: text(v["Имя"], 80) || "Ismsiz", status,
    source: text(v["Источник"], 40), form: text(v["Форма Facebook"], 80),
    group: q ? String(q.group) : "", at: q && q.at ? iso(Number(q.at)) : null, repeat: !!q?.repeat,
    applications: Math.max(1, Math.floor(Number(v.submission_count) || 1)),
    applied_at: text(v.latest_submission_time || v.created_time, 40) || lead.created_at,
    hot: q ? String(q.hot || "") : "", say: q ? text(q.say, 300) : "",
    next: Number.isFinite(nextMs) ? iso(nextMs) : null,
    meeting: status === "booked" && Number.isFinite(meetingMs) ? iso(meetingMs) : null,
    visited_at: visit && Number.isFinite(Date.parse(String(visit.at))) ? String(visit.at) : null,
    calls: log.length,
    fresh: fresh ? { at: fresh.at ? iso(fresh.at) : null, repeat: fresh.repeat } : null,
    ...(claim ? {
      taken_at: String(claim.taken_at), my_calls: Number(claim.calls) || 0,
      due: due === null ? null : iso(due), deadline: due === null ? null : iso(deadlineOf(due)),
    } : {}),
    _q: q, _wait: Number.isFinite(nextMs) ? nextMs : Number.isFinite(meetingMs) ? meetingMs : Number.MAX_SAFE_INTEGER, _updated: Date.parse(lead.updated_at) || 0,
  };
}
// Leads to call now come first, in the order of the CRM queue; then the waiting ones, the nearest time first.
function sortItems(items: Row[], nowMs: number, waiting: "time" | "fresh") {
  items.sort((a, b) => {
    if (a._q && b._q) return leadQueueOrder(a._q, b._q, nowMs);
    if (a._q) return -1;
    if (b._q) return 1;
    return waiting === "time" ? a._wait - b._wait : b._updated - a._updated;
  });
  return items.map(({ _q, _wait, _updated, ...rest }) => rest);
}
// «Yangi lidlar»: the newest application first, as in the CRM column.
function sortFresh(items: Row[]) {
  const at = (x: Row) => Date.parse(String(x.fresh?.at || "")) || 0;
  items.sort((a, b) => at(b) - at(a));
  return items.map(({ _q, _wait, _updated, ...rest }) => rest);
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
    me = { id: as, role: req.headers.get("x-selftest-role") === "owner" ? "owner" : "operator", name: "Selftest" };
  } else {
    const user = await verifyInit(req.headers.get("x-telegram-init-data") ?? "");
    if (!user) throw new HttpError(401, "init_data");
    const found = await whoIs(Number(user.id));
    if (!found.who) return json({ ok: false, error: "no_access", status: found.status }, 403, origin);
    me = found.who;
    // Before the launch the panel is open to owners only; an operator sees «the panel opens soon».
    if (me.role !== "owner" && !(await profileLive())) return json({ ok: false, error: "not_live" }, 403, origin);
  }
  let body: Row = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
  const owner = () => { if (me.role !== "owner") throw new HttpError(403, "forbidden"); };
  const ACTIONS: Record<string, () => Promise<Row>> = {
    state: () => apiState(me),
    queue: () => apiQueue(me),
    take: () => apiTake(me, body),
    lead: () => apiLead(me, body),
    call: () => apiCall(me, body),
    deals: () => apiDeals(me),
    // «B2B»: businesses from the 50 000 ad
    b2b_take: () => apiB2bTake(me, body),
    b2b_lead: () => apiB2bLead(me, body),
    b2b_call: () => apiB2bCall(me, body),
    // the owner: every operator's earnings, payouts, a deal added by hand
    operators: async () => { owner(); return await apiOperators(); },
    operator: async () => { owner(); return await apiOperator(body); },
    payout: async () => { owner(); return await apiPayout(me, body); },
    deal_add: async () => { owner(); return await apiDealAdd(me, body); },
  };
  const fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) throw new HttpError(404, "action");
  const result = await fn();
  const out = dryOut();
  return json({ ok: true, ...result, ...(out ? { out } : {}) }, 200, origin);
}

async function apiState(me: Who) {
  const nowMs = Date.now();
  const [leads, students, claims, live, callsToday, money, b2b] = await Promise.all([
    loadLeads(), studentIds(), openClaims(), profileLive(),
    db.from("operator_calls").select("id", { count: "exact", head: true }).eq("operator_id", me.id).gte("at", iso(dayStart(nowMs))).then((r: Row) => r.count ?? 0),
    me.role === "operator" ? moneyOf(me.id, nowMs) : Promise.resolve({ ...NO_MONEY }),
    b2bState(me, nowMs),
  ]);
  const taken = new Set(claims.map((c) => String(c.record_id)));
  const mineClaims = claims.filter((c) => Number(c.operator_id) === me.id);
  const mine: Row[] = [];
  for (const c of mineClaims) {
    const lead = leads.get(String(c.record_id));
    if (lead && !isStudent(lead, students)) mine.push(leadItem(lead, nowMs, c));
  }
  let free = 0;
  const freshFree: Row[] = []; // «Yangi lidlar»: the free leads nobody has called yet
  for (const lead of leads.values()) {
    if (taken.has(lead.id) || isStudent(lead, students)) continue;
    free++;
    if (freshOf(lead)) freshFree.push(leadItem(lead, nowMs, null));
  }
  if (!dryOut() && me.role === "operator") await db.from("skript_operatorlar").update({ oxirgi_kirish: iso(nowMs) }).eq("chat_id", me.id).eq("holat", "faol");
  return {
    me: { id: me.id, name: me.name, role: me.role }, live,
    mine: sortItems(mine, nowMs, "time"), free,
    fresh_free: sortFresh(freshFree).slice(0, FRESH_MAX), fresh_free_total: freshFree.length,
    limit: TAKE_LIMIT, uncalled: mineClaims.filter((c) => !(Number(c.calls) > 0)).length,
    calls_today: callsToday, work: { from: WORK_FROM, to: WORK_TO }, now: iso(nowMs),
    money, pct: COMMISSION_PCT, link: linkOf(me), b2b,
  };
}

// ---------- earnings: the operator's 10% ----------
const NO_MONEY = { unpaid: 0, month: 0, paid: 0, deals: 0 };
// A parent who starts the Super Intellekt Kids bot by this link is the operator's: sik-lite keeps the start word as
// the parent's source, and the trigger reads op<telegram id> from it. An owner earns no 10%, so he has no link.
const linkOf = (me: Who) => (me.role === "operator" ? `https://t.me/${SIK_BOT}?start=op${me.id}` : null);
const moneyRow = (r: Row | null | undefined) => ({ unpaid: Number(r?.unpaid) || 0, month: Number(r?.month) || 0, paid: Number(r?.paid) || 0, deals: Number(r?.deals) || 0 });
async function moneyOf(id: number, nowMs: number) {
  const { data, error } = await db.rpc("operator_money", { p_operators: [id], p_month_start: iso(monthStart(nowMs)) });
  if (error) throw new Error(`money ${error.code}`);
  return moneyRow((data ?? [])[0]);
}
// payment = 10% of a family's payment; reversal = money went back to the family; manual = added by the owner.
const dealView = (c: Row) => ({
  id: Number(c.id), kind: String(c.kind), payer: text(c.payer, 80), base: Number(c.base) || 0, pct: Number(c.pct) || 0, amount: Number(c.amount) || 0,
  via: text(c.via, 20), note: text(c.note, 200), at: String(c.created_at), paid: c.payout_id !== null && c.payout_id !== undefined,
});
async function dealsOf(id: number) {
  const [{ data: rows, error }, { data: pays, error: failed }] = await Promise.all([
    db.from("operator_commissions").select("id,kind,payer,base,pct,amount,via,note,created_at,payout_id").eq("operator_id", id).order("id", { ascending: false }).limit(200),
    db.from("operator_payouts").select("id,amount,rows,paid_at,note").eq("operator_id", id).order("id", { ascending: false }).limit(60),
  ]);
  if (error || failed) throw new Error(`deals ${(error ?? failed)?.code}`);
  return {
    rows: (rows ?? []).map(dealView),
    payouts: (pays ?? []).map((p: Row) => ({ id: Number(p.id), amount: Number(p.amount) || 0, rows: Number(p.rows) || 0, at: String(p.paid_at), note: text(p.note, 200) })),
  };
}
async function apiDeals(me: Who) {
  const nowMs = Date.now();
  const [money, lists] = await Promise.all([moneyOf(me.id, nowMs), dealsOf(me.id)]);
  return { money, pct: COMMISSION_PCT, link: linkOf(me), ...lists };
}
const operatorView = (r: Row) => ({
  id: Number(r.operator_id), name: text(r.name, 80) || (r.username ? `@${text(r.username, 60)}` : `Operator ${r.operator_id}`), username: text(r.username, 60),
  active: r.active === true, leads: Number(r.leads) || 0, money: moneyRow(r),
});
async function apiOperators() {
  const { data, error } = await db.rpc("operator_money_all", { p_month_start: iso(monthStart(Date.now())) });
  if (error) throw new Error(`operators ${error.code}`);
  return { pct: COMMISSION_PCT, live: await profileLive(), operators: (data ?? []).map(operatorView) };
}
const operatorId = (v: unknown) => { const id = Number(v); if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "operator"); return id; };
async function operatorCard(id: number) {
  const [{ data: all, error }, lists] = await Promise.all([db.rpc("operator_money_all", { p_month_start: iso(monthStart(Date.now())) }), dealsOf(id)]);
  if (error) throw new Error(`operator ${error.code}`);
  const row = (all ?? []).find((r: Row) => Number(r.operator_id) === id);
  if (!row) throw new HttpError(404, "operator");
  return { operator: operatorView(row), ...lists };
}
async function apiOperator(body: Row) {
  return await operatorCard(operatorId(body.id));
}
const profileButton = (label: string, tab = "") => ({ inline_keyboard: [[{ text: label, web_app: { url: tab ? `${APP_URL}?tab=${tab}` : APP_URL } }]] });
// «To‘landi»: the owner paid the operator everything on his balance.
async function apiPayout(me: Who, body: Row) {
  const id = operatorId(body.id);
  const note = text(body.note, 200);
  // the sum the owner saw on the screen: a balance that changed meanwhile is not paid out
  const expect = body.expect === undefined || body.expect === null || body.expect === "" ? null : Math.round(Number(body.expect));
  if (expect !== null && !Number.isSafeInteger(expect)) throw new HttpError(400, "amount");
  const out = dryOut();
  if (out) { out.push({ method: "operator_pay_out", operator: id, note, expect }); return { amount: 0, paid_rows: 0 }; }
  const { data, error } = await db.rpc("operator_pay_out", { p_operator: id, p_by: me.id, p_note: note || null, p_expect: expect });
  if (error) throw new Error(`payout ${error.code}`);
  if (!data?.ok) throw new HttpError(409, data?.error === "balance_changed" ? "balance_changed" : "nothing");
  await tg("sendMessage", {
    chat_id: id, parse_mode: "HTML", reply_markup: profileButton("👤 Profilni ochish", "deals"),
    text: [`💸 <b>${som(Number(data.amount))} so‘m to‘landi</b>`, "Rahbar ishlab topgan pulingizni to‘langan deb belgiladi.", note ? `Izoh: ${esc(note)}` : ""].filter(Boolean).join("\n"),
  });
  return { amount: Number(data.amount) || 0, paid_rows: Number(data.rows) || 0, ...(await operatorCard(id)) };
}
// A deal from before the launch, or a correction: the owner gives the payment (base), the 10% is counted from it.
// A minus takes so'm back.
async function apiDealAdd(me: Who, body: Row) {
  const id = operatorId(body.id);
  const base = Math.round(Number(body.base));
  if (!Number.isSafeInteger(base) || base === 0 || Math.abs(base) > 1_000_000_000) throw new HttpError(400, "amount");
  const amount = Math.round(base * COMMISSION_PCT / 100);
  if (amount === 0) throw new HttpError(400, "amount");
  const payer = text(body.payer, 80), note = text(body.note, 200);
  if (!payer && !note) throw new HttpError(400, "note");
  const out = dryOut();
  if (out) { out.push({ method: "deal_add", operator: id, base, amount, payer, note }); return { amount }; }
  const { error } = await db.from("operator_commissions").insert({
    operator_id: id, kind: "manual", base, pct: COMMISSION_PCT, amount, via: "owner", payer: payer || null, note: note || null, created_by: me.id, notified_at: iso(Date.now()),
  });
  if (error) throw new Error(`deal ${error.code}`);
  const about = [payer, note].filter(Boolean).map(esc).join(" · ");
  await tg("sendMessage", {
    chat_id: id, parse_mode: "HTML", reply_markup: profileButton("👤 Bitimlarim", "deals"),
    text: amount > 0 ? `➕ <b>+${som(amount)} so‘m</b> — rahbar bitim qo‘shdi\n${about}` : `➖ <b>−${som(amount)} so‘m</b> — rahbar tuzatishi\n${about}`,
  });
  return { amount, ...(await operatorCard(id)) };
}

// The shared queue: every lead nobody holds. Names and sources only — the phone opens when the lead is taken.
async function apiQueue(me: Who) {
  const nowMs = Date.now();
  const [leads, students, claims] = await Promise.all([loadLeads(), studentIds(), openClaims()]);
  const taken = new Set(claims.map((c) => String(c.record_id)));
  const free: Row[] = [];
  for (const lead of leads.values()) if (!taken.has(lead.id) && !isStudent(lead, students)) free.push(leadItem(lead, nowMs, null));
  return {
    free: sortItems(free, nowMs, "fresh").slice(0, 150), total: free.length,
    limit: TAKE_LIMIT, uncalled: claims.filter((c) => Number(c.operator_id) === me.id && !(Number(c.calls) > 0)).length,
  };
}

async function apiTake(me: Who, body: Row) {
  const id = String(body.id ?? "");
  if (!isUuid(id)) throw new HttpError(400, "lead");
  const via = body.via === "message" ? "message" : "list";
  const out = dryOut();
  if (out) { out.push({ method: "operator_take_lead", record: id, via }); return { taken: false }; }
  const { data, error } = await db.rpc("operator_take_lead", { p_record: id, p_tab: LEADS_TAB, p_operator: me.id, p_name: me.name, p_via: via, p_limit: TAKE_LIMIT });
  if (error) throw new Error(`take ${error.code}`);
  if (!data?.ok) throw new HttpError(data?.error === "gone" ? 404 : 409, String(data?.error ?? "taken")); // taken | limit | student | gone
  return { taken: true, already: data.already === true, lead: await leadCard(me, id) };
}

// The whole card of a lead the operator holds: the phone, what is known, the call journal, the AI tip.
async function leadCard(me: Who, id: string) {
  const nowMs = Date.now();
  const [{ data: rec, error }, { data: claim }] = await Promise.all([
    db.from("custom_records").select("id,values,created_at,updated_at").eq("id", id).eq("tab_id", LEADS_TAB).maybeSingle(),
    db.from("operator_lead_claims").select("*").eq("record_id", id).is("released_at", null).maybeSingle(),
  ]);
  if (error) throw new Error(`lead ${error.code}`);
  if (!rec) throw new HttpError(404, "gone");
  if (!claim || Number(claim.operator_id) !== me.id) throw new HttpError(403, "not_yours");
  const lead = rec as Lead, v = lead.values || {}, survey = surveyOf(v);
  const { _q, _wait, _updated, ...item } = leadItem(lead, nowMs, claim);
  const tip = String(v["ИИ-комментарий"] || "");
  let answers: Row | null = null;
  try {
    const parsed = typeof v["Ответы формы"] === "string" ? JSON.parse(v["Ответы формы"]) : v["Ответы формы"];
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) answers = Object.fromEntries(Object.entries(parsed).slice(0, 12).map(([k, a]) => [text(k, 160), text(String(a).replace(/_/g, " "), 200)]));
  } catch { answers = null; }
  const attempt = noAnswerStreak(v) + 1;
  return {
    ...item,
    phone: text(v["Телефон"], 40),
    answers,
    child: { name: text(survey.childName, 60), age: text(survey.childAge, 10) },
    goal: text(survey.goalText || survey.goal, 200), decider: text(survey.decider, 80),
    last_result: String(v["Результат последнего звонка"] || "").trim().slice(0, 1500),
    ai: { xulosa: text(leadTipLine(tip, "Xulosa"), 400), ayting: text(leadTipLine(tip, "Ayting"), 400), holat: text(leadTipLine(tip, "Holat"), 120) },
    log: callLog(v).slice(-12).reverse().map((e) => ({
      at: text(e?.at, 40), by: text(e?.by, 60), result: text(e?.result, 20), then: text(e?.then, 20), attempt: Number(e?.attempt) || 0,
      next: text(e?.next, 40), meeting: text(e?.meeting, 40), reasons: Array.isArray(e?.reasons) ? e.reasons.map((x: unknown) => text(x, 40)).slice(0, 6) : [], note: text(e?.note, 600),
    })),
    attempt, no_answer_limit: NO_ANSWER_LIMIT,
    suggest: { no_answer: iso(autoCallbackTime(attempt === 1 ? "soon" : "tomorrow", nowMs)), thinking: iso(autoCallbackTime("later", nowMs)) },
    results: OPERATOR_RESULTS, reasons: REFUSAL_REASONS,
  };
}
async function apiLead(me: Who, body: Row) {
  const id = String(body.id ?? "");
  if (!isUuid(id)) throw new HttpError(400, "lead");
  return { lead: await leadCard(me, id) };
}

// «Qo‘ng‘iroqni yozish»: the result of a call, written into the lead as the CRM writes it.
async function apiCall(me: Who, body: Row) {
  const id = String(body.id ?? "");
  if (!isUuid(id)) throw new HttpError(400, "lead");
  const kind = String(body.result ?? "");
  if (!OPERATOR_RESULTS.includes(kind)) throw new HttpError(400, "result");
  const nowMs = Date.now();
  const [{ data: rec, error }, { data: claim }] = await Promise.all([
    db.from("custom_records").select("id,values,created_at,updated_at").eq("id", id).eq("tab_id", LEADS_TAB).maybeSingle(),
    db.from("operator_lead_claims").select("id,operator_id").eq("record_id", id).is("released_at", null).maybeSingle(),
  ]);
  if (error) throw new Error(`lead ${error.code}`);
  if (!rec) throw new HttpError(404, "gone");
  if (!claim || Number(claim.operator_id) !== me.id) throw new HttpError(403, "not_yours");
  const values: Row = rec.values || {};
  const status = String(values["Статус консультации"] || "new");
  if (status === "student") throw new HttpError(409, "student");
  const oldSurvey = surveyOf(values);
  const attempt = noAnswerStreak(values) + 1;
  const stamp = (v: unknown) => { const ms = Date.parse(String(v ?? "")); return Number.isFinite(ms) ? iso(ms) : ""; };
  const giveUp = kind === "no_answer" && attempt >= NO_ANSWER_LIMIT && body.give_up === true;
  const needsWhen = kind === "callback" || kind === "thinking" || (kind === "no_answer" && !giveUp);
  const next = needsWhen ? stamp(body.when) : "";
  if (needsWhen && !next) throw new HttpError(400, "when");
  if (next && (Date.parse(next) < nowMs + 30000 || Date.parse(next) > nowMs + 370 * DAY)) throw new HttpError(400, "when_past");
  const meeting = kind === "booked" ? stamp(body.meeting) : "";
  if (kind === "booked" && !meeting) throw new HttpError(400, "meeting");
  if (meeting && (Date.parse(meeting) < nowMs + 30000 || Date.parse(meeting) > nowMs + 370 * DAY)) throw new HttpError(400, "meeting_past");
  const reasons = kind === "refused" && Array.isArray(body.reasons) ? REFUSAL_REASONS.filter((r) => body.reasons.includes(r)) : [];
  if (kind === "refused" && !reasons.length) throw new HttpError(400, "reasons");
  const note = String(body.note ?? "").trim().slice(0, 600);

  const at = iso(nowMs), by = me.name;
  const entry: Row = { at, by, result: kind };
  if (kind === "no_answer") { entry.attempt = attempt; if (giveUp) entry.giveUp = true; }
  if (next) entry.next = next;
  if (meeting) entry.meeting = meeting;
  if (kind === "refused") entry.reasons = reasons.slice();
  if (note) entry.note = note;
  const outcome = callOutcome(entry, status);
  // «Опрос» keeps what is known about the lead; a call updates its result and the times of the next call and meeting —
  // the queue rules read them.
  const survey: Row = { ...oldSurvey, outcome: CALL_RESULTS[kind], nextCallAt: next, meetingAt: kind === "booked" ? meeting : outcome.status === "booked" ? oldSurvey.meetingAt || "" : "", note, at, by };
  if (kind === "refused") survey.objection = reasons.slice();
  const nextValues: Row = { ...values, "Опрос": survey, "Результат последнего звонка": composeCallNote(entry), "Звонки": [...callLog(values), entry].slice(-CALL_LOG_LIMIT), "Последний изменивший": by };
  if (outcome.status) nextValues["Статус консультации"] = outcome.status;
  if (next) nextValues["Время повторной связи"] = next; else delete nextValues["Время повторной связи"];

  const out = dryOut();
  if (out) {
    out.push({ method: outcome.archive ? "operator_archive_lead" : "operator_save_call", record: id, result: kind, next: next || null, meeting: meeting || null, archive: outcome.archive ?? null, values: nextValues });
    return { archived: !!outcome.archive, status: outcome.status ?? null, next: next || null };
  }
  if (outcome.archive) {
    const detail = [reasons.join(", "), note].filter(Boolean).join(" — ");
    const { data, error: failed } = await db.rpc("operator_archive_lead", {
      p_record: id, p_tab: LEADS_TAB, p_operator: me.id, p_reason: outcome.archive, p_note: detail || null, p_values: nextValues, p_result: kind, p_by_name: by, p_seen: rec.updated_at,
    });
    if (failed) throw new Error(`archive ${failed.code}`);
    if (!data?.ok) throw new HttpError(data?.error === "gone" ? 404 : 409, String(data?.error ?? "changed"));
    return { archived: true, status: null, next: null };
  }
  const { data, error: failed } = await db.rpc("operator_save_call", {
    p_record: id, p_tab: LEADS_TAB, p_operator: me.id, p_values: nextValues, p_result: kind, p_next: next || null, p_meeting: meeting || null, p_seen: rec.updated_at,
  });
  if (failed) throw new Error(`call ${failed.code}`);
  if (!data?.ok) throw new HttpError(data?.error === "gone" ? 404 : 409, String(data?.error ?? "changed"));
  return { archived: false, status: outcome.status ?? null, next: next || null, lead: await leadCard(me, id) };
}

// ---------- «B2B»: businesses from the 50 000 ad ----------
// The result of a call to a business. Its label becomes «Holat» of the record; agreed / refused / wrong_number end the
// work with the business (it stays in the operator's list, below the open ones).
const B2B_RESULTS: Record<string, string> = {
  agreed: "Kelishildi", meeting: "Uchrashuv belgilandi", callback: "Qayta aloqa", thinking: "O‘ylab ko‘radi",
  no_answer: "Javob bermadi", refused: "Rad etdi", wrong_number: "Noto‘g‘ri raqam",
};
const B2B_DONE = new Set(["agreed", "refused", "wrong_number"]);
const B2B_REASONS = ["Narx qimmat", "Hozir kerak emas", "Boshqa agentlik bor", "Farg‘onada emas", "Boshqa"];
const TEACHNOVA_TOKEN = (Deno.env.get("TEACHNOVA_BOT_TOKEN") ?? "").trim(); // the owner's bot: he hears every B2B call result
const b2bHolder = (v: Row): number | null => {
  const id = Number(v.operator_id);
  return text(v["Оператор"]) && Number.isSafeInteger(id) && id > 0 ? id : null;
};
const b2bLast = (v: Row): Row | null => { const log = callLog(v); return log.length ? log[log.length - 1] : null; };
async function loadB2b(): Promise<Lead[]> {
  return (await pages((from, to) => db.from("custom_records").select("id,values,created_at,updated_at").eq("tab_id", B2B_TAB).order("created_at").order("id").range(from, to))) as Lead[];
}
// A business for the lists: no phone here, as in the leads queue.
function b2bItem(rec: Lead, nowMs: number) {
  const v = rec.values || {}, last = b2bLast(v);
  const nextMs = Date.parse(String(v.next_call_at || ""));
  const meetMs = Date.parse(String(v.meeting_at || ""));
  const result = last ? text(last.result, 20) : "";
  return {
    id: rec.id, name: text(v["Имя"], 80) || "Ismsiz", holat: text(v["Holat"], 40) || "Yangi",
    applied_at: text(v.created_time, 40) || rec.created_at, form: text(v["Форма Facebook"], 120),
    business: text(v["Бизнес в Фергане"], 120), discount: text(v["Скидка 50 000"], 120),
    calls: callLog(v).length, result, done: B2B_DONE.has(result),
    next: Number.isFinite(nextMs) ? iso(nextMs) : null, due: Number.isFinite(nextMs) && nextMs <= nowMs,
    meeting: Number.isFinite(meetMs) ? iso(meetMs) : null,
    holder: text(v["Оператор"], 80) || null, taken_at: text(v.operator_at, 40) || null,
  };
}
// The operator's own: not called yet and due callbacks first, then the waiting ones by time, the finished ones last.
function b2bRank(x: Row): number { return x.done ? 3 : !x.calls || x.due ? 0 : x.next || x.meeting ? 1 : 2; }
function b2bSort(items: Row[]) {
  return items.sort((a, b) => b2bRank(a) - b2bRank(b) || (Date.parse(a.next || a.meeting || "") || 0) - (Date.parse(b.next || b.meeting || "") || 0) || Date.parse(b.applied_at) - Date.parse(a.applied_at));
}
async function b2bState(me: Who, nowMs: number) {
  const rows = await loadB2b();
  const mine: Row[] = [], free: Row[] = [], others: Row[] = [];
  for (const rec of rows) {
    const holder = b2bHolder(rec.values || {});
    const item = b2bItem(rec, nowMs);
    if (holder === me.id) mine.push(item);
    else if (holder) others.push(item);
    else if (!item.done) free.push(item); // a business the owner closed in the CRM by hand is nobody's work
  }
  free.sort((a, b) => Date.parse(b.applied_at) - Date.parse(a.applied_at));
  return {
    mine: b2bSort(mine), free, limit: TAKE_LIMIT, uncalled: mine.filter((x) => !x.calls).length,
    // the owner sees who works with which business; an operator — only how many are taken
    others: me.role === "owner" ? b2bSort(others) : [], others_total: others.length,
  };
}
async function b2bRecord(id: string): Promise<Lead> {
  if (!isUuid(id)) throw new HttpError(400, "lead");
  const { data, error } = await db.from("custom_records").select("id,values,created_at,updated_at").eq("id", id).eq("tab_id", B2B_TAB).maybeSingle();
  if (error) throw new Error(`b2b ${error.code}`);
  if (!data) throw new HttpError(404, "gone");
  return data as Lead;
}
// The record is written only if nobody changed it since it was read: two operators never take the same business.
async function b2bWrite(rec: Lead, values: Row): Promise<void> {
  const { data, error } = await db.from("custom_records").update({ values, updated_at: iso(Date.now()) }).eq("id", rec.id).eq("tab_id", B2B_TAB).eq("updated_at", rec.updated_at).select("id");
  if (error) throw new Error(`b2b write ${error.code}`);
  if (!data?.length) throw new HttpError(409, "changed");
}
function b2bCard(rec: Lead, nowMs: number) {
  const v = rec.values || {};
  let answers: Row | null = null;
  try {
    const parsed = typeof v["Ответы формы"] === "string" ? JSON.parse(v["Ответы формы"]) : v["Ответы формы"];
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) answers = Object.fromEntries(Object.entries(parsed).slice(0, 12).map(([k, a]) => [text(k, 160), text(String(a).replace(/_/g, " "), 200)]));
  } catch { answers = null; }
  const last = b2bLast(v);
  const attempt = (last?.result === "no_answer" ? Math.max(1, Number(last.attempt) || 1) : 0) + 1;
  return {
    ...b2bItem(rec, nowMs), phone: text(v["Телефон"], 40), answers,
    last_result: String(v["Результат звонка"] || "").trim().slice(0, 1500),
    log: callLog(v).slice(-12).reverse().map((e) => ({
      at: text(e?.at, 40), by: text(e?.by, 60), result: text(e?.result, 20), attempt: Number(e?.attempt) || 0,
      next: text(e?.next, 40), meeting: text(e?.meeting, 40), reasons: Array.isArray(e?.reasons) ? e.reasons.map((x: unknown) => text(x, 40)).slice(0, 6) : [], note: text(e?.note, 600),
    })),
    attempt, suggest: { no_answer: iso(autoCallbackTime(attempt === 1 ? "soon" : "tomorrow", nowMs)), thinking: iso(autoCallbackTime("later", nowMs)) },
    results: Object.keys(B2B_RESULTS), reasons: B2B_REASONS,
  };
}
async function apiB2bTake(me: Who, body: Row) {
  const nowMs = Date.now();
  const rec = await b2bRecord(String(body.id ?? ""));
  const v = rec.values || {}, holder = b2bHolder(v);
  if (holder === me.id) return { taken: true, already: true, lead: b2bCard(rec, nowMs) };
  if (holder) throw new HttpError(409, "taken");
  const uncalled = (await loadB2b()).filter((r) => b2bHolder(r.values || {}) === me.id && !callLog(r.values || {}).length).length;
  if (uncalled >= TAKE_LIMIT) throw new HttpError(409, "limit");
  const values = { ...v, "Оператор": me.name, operator_id: me.id, operator_at: iso(nowMs) };
  const out = dryOut();
  if (out) { out.push({ method: "b2b_take", record: rec.id, operator: me.id }); return { taken: false }; }
  await b2bWrite(rec, values).catch((e) => { throw e instanceof HttpError ? new HttpError(409, "taken") : e; });
  return { taken: true, already: false, lead: b2bCard({ ...rec, values }, nowMs) };
}
async function apiB2bLead(me: Who, body: Row) {
  const rec = await b2bRecord(String(body.id ?? ""));
  if (b2bHolder(rec.values || {}) !== me.id) throw new HttpError(403, "not_yours");
  return { lead: b2bCard(rec, Date.now()) };
}
// What the owner and the CRM read about a call to a business, in the same words as composeCallNote of the leads.
function b2bNote(entry: Row): string {
  const first = entry.result === "no_answer" ? `Javob bermadi${entry.attempt > 1 ? ` (${entry.attempt}-urinish)` : ""}.` : `${B2B_RESULTS[entry.result]}.`;
  return [
    first,
    entry.meeting ? `Uchrashuv: ${fmtShort(entry.meeting)}.` : "",
    entry.reasons?.length ? `E’tiroz: ${entry.reasons.join(", ")}.` : "",
    entry.next ? `Keyingi qo‘ng‘iroq: ${fmtShort(entry.next)}.` : "",
    entry.note ? `Izoh: ${entry.note}` : "",
  ].filter(Boolean).join("\n");
}
// «Natijani yozish» for a business: the record gets the new «Holat», «Результат звонка» and the journal «Звонки».
async function apiB2bCall(me: Who, body: Row) {
  const nowMs = Date.now();
  const rec = await b2bRecord(String(body.id ?? ""));
  const v: Row = rec.values || {};
  if (b2bHolder(v) !== me.id) throw new HttpError(403, "not_yours");
  const kind = String(body.result ?? "");
  if (!Object.prototype.hasOwnProperty.call(B2B_RESULTS, kind)) throw new HttpError(400, "result");
  const stamp = (x: unknown) => { const ms = Date.parse(String(x ?? "")); return Number.isFinite(ms) ? iso(ms) : ""; };
  const future = (t: string) => Date.parse(t) >= nowMs + 30000 && Date.parse(t) <= nowMs + 370 * DAY;
  // callback — the time is a must; no answer and «thinking» — a time is offered, the operator may clear it
  const next = ["callback", "thinking", "no_answer"].includes(kind) ? stamp(body.when) : "";
  if (kind === "callback" && !next) throw new HttpError(400, "when");
  if (next && !future(next)) throw new HttpError(400, "when_past");
  const meeting = kind === "meeting" ? stamp(body.meeting) : "";
  if (kind === "meeting" && !meeting) throw new HttpError(400, "meeting");
  if (meeting && !future(meeting)) throw new HttpError(400, "meeting_past");
  const reasons = kind === "refused" && Array.isArray(body.reasons) ? B2B_REASONS.filter((r) => body.reasons.includes(r)) : [];
  if (kind === "refused" && !reasons.length) throw new HttpError(400, "reasons");
  const note = String(body.note ?? "").trim().slice(0, 600);
  const last = b2bLast(v);
  const entry: Row = { at: iso(nowMs), by: me.name, result: kind };
  if (kind === "no_answer") entry.attempt = (last?.result === "no_answer" ? Math.max(1, Number(last.attempt) || 1) : 0) + 1;
  if (next) entry.next = next;
  if (meeting) entry.meeting = meeting;
  if (reasons.length) entry.reasons = reasons;
  if (note) entry.note = note;
  const values: Row = {
    ...v, "Holat": B2B_RESULTS[kind], "Результат звонка": b2bNote(entry),
    "Звонки": [...callLog(v), entry].slice(-CALL_LOG_LIMIT), "Последний изменивший": me.name,
  };
  if (next) values.next_call_at = next; else delete values.next_call_at;
  if (meeting) values.meeting_at = meeting; else if (B2B_DONE.has(kind)) delete values.meeting_at;
  const text_ = [
    `🏢 <b>B2B qo‘ng‘iroq: ${esc(B2B_RESULTS[kind])}</b>`,
    `👤 ${esc(text(v["Имя"], 80) || "Ismsiz")} · ${esc(text(v["Телефон"], 40))}`,
    esc(b2bNote(entry).split("\n").slice(1).join("\n")),
    `🎧 ${esc(me.name)}`,
  ].filter(Boolean).join("\n");
  const out = dryOut();
  if (out) { out.push({ method: "b2b_call", record: rec.id, values, owner_message: text_ }); return { status: B2B_RESULTS[kind], next: next || null }; }
  await b2bWrite(rec, values);
  await tellOwners(text_);
  return { status: B2B_RESULTS[kind], next: next || null, lead: b2bCard({ ...rec, values }, nowMs) };
}
// The owner hears every B2B call result in @teachnova_bot, as he hears the results of the leads.
async function tellOwners(html: string) {
  if (!TEACHNOVA_TOKEN) return;
  const { data } = await db.from("tg_chatlar").select("chat_id").eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false);
  for (const o of data ?? []) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TEACHNOVA_TOKEN}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ chat_id: o.chat_id, text: html, parse_mode: "HTML", disable_web_page_preview: true }),
      });
      if (!r.ok) console.error("b2b owner message", r.status);
      await r.body?.cancel();
    } catch {
      console.error("b2b owner message failed");
    }
  }
}

// ---------- tick (pg_cron, every 10 minutes) ----------
async function release(claim: Row, reason: string, nowMs: number): Promise<boolean> {
  const out = dryOut();
  if (out) { out.push({ method: "release", claim: claim.id, record: claim.record_id, operator: claim.operator_id, reason }); return true; }
  const { data } = await db.from("operator_lead_claims").update({ released_at: iso(nowMs), release_reason: reason }).eq("id", claim.id).is("released_at", null).select("id");
  return !!data?.length;
}
async function tick(nowMs: number) {
  const result: Record<string, number> = { claims: 0, overdue: 0, students: 0, gone: 0, daily: 0, deals: 0 };
  const [leads, students, claims, live] = await Promise.all([loadLeads(), studentIds(), openClaims(), profileLive()]);
  result.claims = claims.length;
  for (const c of claims) {
    const lead = leads.get(String(c.record_id));
    if (!lead) { if (await release(c, "archived", nowMs)) result.gone++; continue; }
    if (isStudent(lead, students)) { if (await release(c, "student", nowMs)) result.students++; continue; }
    const due = dueOf(leadQueueItem(lead, nowMs, false), c);
    if (due !== null && nowMs > deadlineOf(due) && (await release(c, "overdue", nowMs))) result.overdue++;
  }

  // A new deal: the operator hears about the so'm credited to him, and about so'm taken back after a refund — in the
  // daytime only. A row the owner added by hand was told at once. The row is marked first, so a second run of the
  // tick never tells the same deal twice.
  const local = new Date(nowMs + TZ_MS);
  if (local.getUTCHours() >= NEWS_FROM && local.getUTCHours() < NEWS_TO) {
    const { data: fresh } = await db.from("operator_commissions").select("id,operator_id,kind,payer,base,amount").is("notified_at", null).order("id").limit(40);
    for (const c of fresh ?? []) {
      if (!dryOut()) {
        const { data: mine } = await db.from("operator_commissions").update({ notified_at: iso(nowMs) }).eq("id", c.id).is("notified_at", null).select("id");
        if (!mine?.length) continue;
      }
      const amount = Number(c.amount) || 0, who = text(c.payer, 80);
      if (!amount) continue;
      await tg("sendMessage", {
        chat_id: Number(c.operator_id), parse_mode: "HTML", reply_markup: profileButton("👤 Bitimlarim", "deals"),
        text: amount > 0
          ? `🎉 <b>Yangi bitim: +${som(amount)} so‘m</b>\n${who ? `${esc(who)} · ` : ""}to‘lov ${som(Number(c.base))} so‘m, sizga ${COMMISSION_PCT}%`
          : `↩️ <b>−${som(amount)} so‘m</b>\n${who ? `${esc(who)} · ` : ""}oilaga pul qaytarildi — hisobingizdan chiqarildi`,
      });
      result.deals++;
    }
  }

  // The working day starts: each operator hears how many calls and meetings he has (instead of the old list of
  // twenty leads with phones that went to everyone). Once a day, Mon–Sat, at 13:00.
  if (live && local.getUTCDay() !== 0 && local.getUTCHours() === WORK_FROM) {
    const today = tday(nowMs);
    const { data: sent } = await db.from("operator_settings").select("value").eq("key", "daily").maybeSingle();
    if (sent?.value?.day !== today) {
      if (!dryOut()) await db.from("operator_settings").upsert({ key: "daily", value: { day: today }, updated_at: iso(nowMs) }, { onConflict: "key" });
      const { data: ops } = await db.from("skript_operatorlar").select("chat_id").eq("holat", "faol");
      const held = new Set(claims.map((c) => String(c.record_id)));
      let free = 0;
      for (const lead of leads.values()) if (!held.has(lead.id) && !isStudent(lead, students)) free++;
      for (const op of ops ?? []) {
        const id = Number(op.chat_id);
        if (!Number.isSafeInteger(id)) continue;
        let calls = 0, meetings = 0;
        for (const c of claims) {
          if (Number(c.operator_id) !== id) continue;
          const lead = leads.get(String(c.record_id));
          if (!lead || isStudent(lead, students)) continue;
          const q = leadQueueItem(lead, nowMs, false);
          if (q && q.group !== "meeting") calls++;
          const meetingMs = Date.parse(String(surveyOf(lead.values || {}).meetingAt || ""));
          if (String(lead.values?.["Статус консультации"] || "") === "booked" && Number.isFinite(meetingMs) && tday(meetingMs) === today) meetings++;
        }
        const lines = ["☀️ <b>Bugungi ish</b>", `📞 Qo‘ng‘iroq qilish kerak: <b>${calls} ta</b>`, `📅 Bugungi uchrashuvlar: <b>${meetings} ta</b>`, `📋 Navbatda bo‘sh lidlar: <b>${free} ta</b>`];
        await tg("sendMessage", { chat_id: id, text: lines.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "👤 Profilni ochish", web_app: { url: APP_URL } }]] } });
        result.daily++;
      }
    }
  }
  return { ok: true, ...result };
}
