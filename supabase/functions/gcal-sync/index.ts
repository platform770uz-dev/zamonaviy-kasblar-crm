// gcal-sync — собеседования из раздела «Вакансии» CRM → Google Календарь владельца.
// Решение владельца (2026-12-01): «календарь мой личный, поэтому только по вакансиям: назначил встречу — она должна
// показаться». Консультации лидов сюда не идут.
//
// Кто вызывает: триггеры базы через net.http_post с x-crm-secret = crm_maxfiy.tg_ichki (миграция …_gcal_sync.sql):
//   hr_calls_gcal — новый звонок кандидату с результатом «собеседование» или отказного вида;
//   custom_records_gcal — у кандидата с событием в календаре сменился этап или его удалили.
// Тело {"candidate": "c:<id записи>" | "m:<meta_lead_id>"}: функция сама сверяет календарь с базой —
//   последний значимый звонок «Пригласили на собеседование» → событие (создать или перенести на новое время);
//   «Отказался», «Не подходит», «Неверный номер», «Не пришёл», кандидат удалён или на полке «Отказ» → будущее событие
//   удаляется (прошедшее остаётся в календаре как история); «Принят» → событие не трогаем;
//   «Не ответил» и «Перезвонить» не меняют ничего — решает звонок раньше них.
// {"backfill": true} — то же для всех кандидатов с будущим собеседованием (после настройки ключа).
// {"selftest": true} — создать и сразу удалить пробное событие: проверка ключа и доступа к календарю.
// Заголовок x-selftest-dry: 1 — ничего не пишет ни в календарь, ни в базу; {"sample": true} в таком запросе
// показывает событие для выдуманного кандидата (проверка без персональных данных).
//
// {"digest": true} — утренний список собеседований на сегодня в @teachnova_bot (cron hr-interview-digest, 9:00 Ташкент),
// см. «Утренний список» ниже; с x-selftest-dry: 1 только показывает текст и получателей ({"sample": true} — выдуманные
// кандидаты, {"now": "…"} — другой день). Список не зависит от ключа Google.
//
// Доступ к календарю — служебный аккаунт Google в проекте super-ayiq-crm: секрет GOOGLE_CALENDAR_SA = JSON-ключ целиком.
// Владелец открывает ему свой календарь с правом «Внесение изменений в мероприятия». Какой календарь: секрет
// GOOGLE_CALENDAR_ID, без него — основной календарь владельца CRM (его Google-адрес в crm_staff, role owner).
// Пока ключа нет, функция отвечает {ok:false, error:"not_configured"} и ничего не делает.
import { createClient } from "npm:@supabase/supabase-js@2";

const VACANCY_TAB = "5631f830-18bd-41dd-9fac-dc7c21baff7b"; // вкладка CRM «Вакансии Facebook»
const CRM_SITE = "https://crm.superayiq.uz/";
const TZ = "Asia/Tashkent";
const INTERVIEW_MIN = 30; // длительность события
const COLOR_ID = "6"; // «мандарин» в Google Календаре — события CRM отличаются от личных
const CANCEL = new Set(["refused", "not_fit", "wrong_number", "no_show"]);
// Формы старого пути (Make) — как hrVacancies в app.js.
const META_VACANCIES: Record<string, string> = {
  "1978722713097224": "Sotuv agenti · Farg'ona",
  "1116743630843921": "Водитель-координатор",
  "1471428244799477": "Administrator Qirg‘uli",
  "zamonaviy-kasb-vakansiya": "B2B-представитель",
};

// Первые запросы к REST только что запущенного экземпляра иногда получают 401 (PGRST303): отклонённый запрос
// не выполнялся, поэтому один повтор безопасен (как в operator-api).
const retry401: typeof fetch = async (input, init) => {
  const r = await fetch(input, init);
  if (r.status !== 401) return r;
  await r.body?.cancel();
  await new Promise((ok) => setTimeout(ok, 400));
  return await fetch(input, init);
};
const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: retry401 },
});

type Row = Record<string, any>;
type Call = { id: number; result: string; next_at: string | null; note: string | null; created_by_name: string | null; created_at: string };
type Person = { gone: boolean; rejected: boolean; changedAt: number; name: string; phone: string; vacancy: string; vacancyFull: string; test: string };
type Sa = { client_email: string; private_key: string; token_uri?: string };

const enc = new TextEncoder();
const json = (body: Row, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
function constEq(a: string, b: string) {
  const x = enc.encode(a), y = enc.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
// Секрет кэшируется только прочитанным; неудачное чтение повторится при следующем вызове.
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

// ---------- Google: токен служебного аккаунта и Calendar API ----------
function readSa(): Sa | null {
  const raw = (Deno.env.get("GOOGLE_CALENDAR_SA") ?? "").trim();
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw);
    return sa?.client_email && sa?.private_key ? sa : null;
  } catch {
    console.error("GOOGLE_CALENDAR_SA is not JSON");
    return null;
  }
}
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function pemToDer(pem: string) {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0));
}
let token = { value: "", until: 0, email: "" };
async function accessToken(sa: Sa) {
  if (token.value && token.email === sa.client_email && Date.now() < token.until - 60_000) return token.value;
  const now = Math.floor(Date.now() / 1000);
  const aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(enc.encode(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/calendar.events", aud, iat: now, exp: now + 3600 })));
  const key = await crypto.subtle.importKey("pkcs8", pemToDer(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(head + "." + claims)));
  const r = await fetch(aud, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + claims + "." + b64url(sig) }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error("google token " + r.status + " " + String(data.error ?? ""));
  token = { value: data.access_token, until: Date.now() + Number(data.expires_in ?? 3600) * 1000, email: sa.client_email };
  return token.value;
}
async function gapi(sa: Sa, method: string, calendarId: string, eventId: string, body?: Row) {
  const url = "https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(calendarId) + "/events" + (eventId ? "/" + encodeURIComponent(eventId) : "");
  const r = await fetch(url, {
    method,
    headers: { Authorization: "Bearer " + (await accessToken(sa)), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data: Row = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  return { status: r.status, data };
}
const gerr = (step: string, res: { status: number; data: Row }) =>
  new Error("google " + step + " " + res.status + " " + String(res.data?.error?.message ?? "").slice(0, 160));

// Календарь: секрет GOOGLE_CALENDAR_ID или Google-адрес единственного владельца CRM.
async function calendarId(): Promise<string> {
  const set = (Deno.env.get("GOOGLE_CALENDAR_ID") ?? "").trim();
  if (set) return set;
  const { data, error } = await db.from("crm_staff").select("email").eq("role", "owner").eq("status", "approved");
  if (error) throw new Error("db crm_staff " + error.code);
  const emails = (data ?? []).map((row) => String(row.email ?? "").trim()).filter(Boolean);
  if (emails.length !== 1) throw new Error("calendar: owners " + emails.length + ", set GOOGLE_CALENDAR_ID");
  return emails[0];
}

// ---------- Кандидат и его звонки ----------
const keyOf = (value: unknown) => String(value ?? "").toLowerCase().replace(/[‘’ʻʼ`']/g, "").replace(/[_\s]+/g, " ").trim();
// «SUPER AYIQ | Haydovchi-menejer | Farg'ona | Ishga ariza | Dec 2026» → «Haydovchi-menejer · Farg'ona».
function vacancyTitle(name: string) {
  const parts = name.replace(/\s*\(авто\)\s*$/, "").split(/\s*\|\s*/).map((part) => part.trim()).filter(Boolean)
    .filter((part) => !/^super ayiq$/i.test(part) && !/^(ishga ariza|ishga|ariza|vakansiya|hajm|lead|leads|test|form)$/i.test(keyOf(part)) && !/20\d\d$/.test(part) && !/\.[a-z]{2,}$/i.test(part));
  return parts.slice(0, 2).join(" · ");
}
async function loadPerson(candidate: string): Promise<Person> {
  const [kind, ref] = [candidate.slice(0, 1), candidate.slice(2)];
  const empty: Person = { gone: true, rejected: false, changedAt: 0, name: "", phone: "", vacancy: "", vacancyFull: "", test: "" };
  if (kind === "c") {
    if (!/^[0-9a-f-]{36}$/i.test(ref)) return empty;
    const { data, error } = await db.from("custom_records").select("id,tab_id,values,updated_at").eq("id", ref).maybeSingle();
    if (error) throw new Error("db custom_records " + error.code);
    if (!data || data.tab_id !== VACANCY_TAB) return empty;
    const values = (data.values ?? {}) as Row;
    let answers: Row = {};
    try { answers = JSON.parse(String(values["Ответы формы"] ?? "{}")) || {}; } catch { answers = {}; }
    const full = String(values["Вакансия"] ?? "").replace(/\s*\(авто\)\s*$/, "").trim();
    return {
      gone: false, rejected: /^(rad|отказ|rejected)/.test(keyOf(values.Holat)), changedAt: Date.parse(String(data.updated_at ?? "")) || 0,
      name: String(values["Имя"] ?? "").trim(), phone: String(values["Телефон"] ?? "").trim(),
      vacancy: vacancyTitle(full), vacancyFull: full, test: String(answers["Тест сайта"] ?? "").trim(),
    };
  }
  const { data, error } = await db.from("meta_admin_leads").select("full_name,phone,meta_form_id,pipeline_status").eq("meta_lead_id", ref).maybeSingle();
  if (error) throw new Error("db meta_admin_leads " + error.code);
  if (!data) return empty;
  // Этап кандидата старого пути не смотрим: времени его смены нет, а отказ приходит звонком (hr_calls).
  const vacancy = META_VACANCIES[String(data.meta_form_id ?? "")] ?? "";
  return { gone: false, rejected: false, changedAt: 0, name: String(data.full_name ?? "").trim(), phone: String(data.phone ?? "").trim(), vacancy, vacancyFull: vacancy, test: "" };
}
async function loadCalls(candidate: string): Promise<Call[]> {
  const { data, error } = await db.from("hr_calls").select("id,result,next_at,note,created_by_name,created_at")
    .eq("candidate", candidate).order("created_at", { ascending: false }).limit(50);
  if (error) throw new Error("db hr_calls " + error.code);
  return (data ?? []) as Call[];
}
// Какое собеседование должно стоять в календаре: идём от последнего звонка к первому.
function currentInterview(calls: Call[]): { want: "event" | "none" | "keep"; call: Call | null } {
  for (const call of calls) {
    if (call.result === "interview" && call.next_at) return { want: "event", call };
    if (CANCEL.has(call.result)) return { want: "none", call: null };
    if (call.result === "hired") return { want: "keep", call: null };
  }
  return { want: "none", call: null };
}
const when = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
function eventBody(person: Person, call: Call, candidate: string) {
  const start = new Date(call.next_at as string);
  const end = new Date(start.getTime() + INTERVIEW_MIN * 60_000);
  const lines = [
    person.phone ? "Телефон: " + person.phone : "",
    person.vacancyFull ? "Вакансия: " + person.vacancyFull : "",
    person.test ? "Тест сайта: " + person.test : "",
    call.note ? "Заметка: " + call.note : "",
    "Кто назначил: " + (call.created_by_name || "CRM") + ", " + when(call.created_at),
    "Открыть CRM: " + CRM_SITE,
  ].filter(Boolean);
  return {
    summary: "Собеседование: " + (person.name || "кандидат") + (person.vacancy ? " · " + person.vacancy : ""),
    description: lines.join("\n"),
    start: { dateTime: start.toISOString(), timeZone: TZ },
    end: { dateTime: end.toISOString(), timeZone: TZ },
    colorId: COLOR_ID,
    reminders: { useDefault: true },
    source: { title: "SUPER AYIQ CRM", url: CRM_SITE },
    extendedProperties: { private: { crm: "hr", candidate, call: String(call.id) } },
  };
}
// Свой id события (только 0-9 и a-v): повторный вызов по тому же звонку не создаст второе событие.
const eventIdOf = (candidate: string, callId: number) => "crmhr" + candidate.replace(/[^0-9a-f]/gi, "").toLowerCase() + "k" + callId;

// ---------- Сверка одного кандидата ----------
async function reconcile(candidate: string, sa: Sa | null, dry: boolean): Promise<Row> {
  const person = await loadPerson(candidate);
  let { want, call } = currentInterview(await loadCalls(candidate));
  // Полка «Отказ» отменяет встречу, только если её поставили позже звонка: после звонка «Пригласили на собеседование»
  // CRM сначала пишет звонок и лишь потом меняет полку, и функция может прочитать карточку ещё со старой полкой.
  const rejectedLater = person.rejected && (!call || person.changedAt > Date.parse(call.created_at));
  if (person.gone || rejectedLater) { want = "none"; call = null; }
  const { data: row, error: rowError } = await db.from("gcal_events").select("*").eq("candidate", candidate).maybeSingle();
  if (rowError) throw new Error("db gcal_events " + rowError.code);
  const active = row?.status === "active" && row?.event_id;
  if (want === "keep") return { candidate, action: "keep" };

  if (want === "none") {
    if (!active) return { candidate, action: "nothing" };
    // Прошедшее собеседование остаётся в календаре как история — просто перестаём за ним следить.
    if (Date.parse(row.starts_at) <= Date.now()) {
      if (!dry) await saveRow({ ...row, status: "done", last_error: null });
      return { candidate, action: "past" };
    }
    if (dry) return { candidate, action: "delete" };
    const res = await gapi(sa as Sa, "DELETE", row.calendar_id, row.event_id);
    if (res.status >= 300 && res.status !== 404 && res.status !== 410) throw gerr("delete", res);
    await saveRow({ ...row, status: "cancelled", last_error: null });
    return { candidate, action: "delete" };
  }

  const c = call as Call;
  const startMs = Date.parse(c.next_at as string);
  // Прошедшие собеседования задним числом не создаём (например, при backfill).
  if (!startMs || startMs < Date.now() - 2 * 3600_000) return { candidate, action: "old" };
  const body = eventBody(person, c, candidate);
  if (active && row.call_id === c.id && Date.parse(row.starts_at) === startMs) return { candidate, action: "same" };
  if (dry) return { candidate, action: active ? "move" : "create", event: body };
  const calendar = active ? row.calendar_id : await calendarId();
  let eventId = active ? row.event_id : eventIdOf(candidate, c.id);
  let action = active ? "move" : "create";
  let res = active ? await gapi(sa as Sa, "PATCH", calendar, eventId, body) : { status: 404, data: {} };
  if (res.status === 404 || res.status === 410) {
    // Событие удалили в самом календаре или его ещё нет — ставим заново.
    const cal = active ? await calendarId() : calendar;
    eventId = eventIdOf(candidate, c.id);
    action = "create";
    res = await gapi(sa as Sa, "POST", cal, "", { ...body, id: eventId });
    // Событие с этим id уже было (удалено или создано параллельным вызовом) — возвращаем его с новыми данными.
    if (res.status === 409) res = await gapi(sa as Sa, "PATCH", cal, eventId, { ...body, status: "confirmed" });
    if (res.status >= 300) throw gerr("insert", res);
    await saveRow({ candidate, calendar_id: cal, event_id: eventId, call_id: c.id, starts_at: new Date(startMs).toISOString(), status: "active", last_error: null });
    return { candidate, action };
  }
  if (res.status >= 300) throw gerr("patch", res);
  await saveRow({ candidate, calendar_id: calendar, event_id: eventId, call_id: c.id, starts_at: new Date(startMs).toISOString(), status: "active", last_error: null });
  return { candidate, action };
}
async function saveRow(row: Row) {
  const { error } = await db.from("gcal_events").upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "candidate" });
  if (error) throw new Error("db gcal_events save " + error.code);
}
async function noteError(candidate: string, message: string) {
  await db.from("gcal_events").update({ last_error: message.slice(0, 300), updated_at: new Date().toISOString() }).eq("candidate", candidate);
}

// ---------- Утренний список собеседований (с 2026-12-02) ----------
// Просьба владельца: «утром в 9:00 каждый день в @teachnova_bot мне и Шохруху — сколько сегодня собеседований
// и с кем; если нет — то нет». Кому: владельцы из tg_chatlar и одобренные Google-сотрудники CRM с разделом
// «Вакансии» и привязанным Telegram (crm_staff.tg_chat_id; привязка — кнопка «🔗 Telegram’ini ulash» в боте).
// Собеседований нет — сообщения нет. Какие собеседования — то же правило, что у календаря: последний значимый
// звонок кандидата «Пригласили на собеседование» на сегодня; кандидат не удалён и не на полке «Отказ» после звонка.
const TZ_OFFSET = 5 * 3600_000; // Ташкент — UTC+5, без летнего времени
const UZ_MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentyabr", "oktyabr", "noyabr", "dekabr"];
const UZ_DAYS = ["yakshanba", "dushanba", "seshanba", "chorshanba", "payshanba", "juma", "shanba"];
const UZ_LEVEL: Record<string, string> = { "подходит": "Mos keladi", "под вопросом": "Aniqlash kerak", "не подходит": "Mos kelmaydi" };
type Meeting = { at: string; person: Person; call: Call };
function tashkentDay(now: number) {
  const local = new Date(now + TZ_OFFSET);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - TZ_OFFSET;
  return { start, end: start + 86400_000, title: local.getUTCDate() + "-" + UZ_MONTHS[local.getUTCMonth()] + ", " + UZ_DAYS[local.getUTCDay()] };
}
const pad2 = (n: number) => String(n).padStart(2, "0");
function hhmm(iso: string) {
  const local = new Date(Date.parse(iso) + TZ_OFFSET);
  return pad2(local.getUTCHours()) + ":" + pad2(local.getUTCMinutes());
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// +998XXXXXXXXX слитно: такой номер Telegram сам делает ссылкой для звонка.
function phoneText(raw: string) {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 9) digits = "998" + digits;
  return /^998\d{9}$/.test(digits) ? "+" + digits : raw.trim();
}
// «Подходит · 92% (55 из 60)» → «Mos keladi · 92%».
function testText(test: string) {
  const m = test.match(/^\s*(Подходит|Под вопросом|Не подходит)\s*·\s*(\d+)%/i);
  return m ? UZ_LEVEL[m[1].toLowerCase()] + " · " + m[2] + "%" : test;
}
async function todaysInterviews(start: number, end: number): Promise<Meeting[]> {
  const { data, error } = await db.from("hr_calls").select("candidate").eq("result", "interview")
    .gte("next_at", new Date(start).toISOString()).lt("next_at", new Date(end).toISOString()).limit(500);
  if (error) throw new Error("db hr_calls " + error.code);
  const out: Meeting[] = [];
  for (const candidate of [...new Set((data ?? []).map((row) => String(row.candidate)))]) {
    const { want, call } = currentInterview(await loadCalls(candidate));
    if (want !== "event" || !call) continue;
    const at = Date.parse(call.next_at as string);
    if (!(at >= start && at < end)) continue; // перенесли на другой день
    const person = await loadPerson(candidate);
    if (person.gone || (person.rejected && person.changedAt > Date.parse(call.created_at))) continue;
    out.push({ at: call.next_at as string, person, call });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
function digestText(title: string, list: Meeting[]) {
  const lines = ["📅 <b>Bugun " + list.length + " ta suhbat</b> — " + title];
  for (const m of list) {
    lines.push("", "🕐 <b>" + hhmm(m.at) + "</b> — <b>" + esc(m.person.name || "Nomzod") + "</b>");
    if (m.person.vacancy) lines.push("💼 " + esc(m.person.vacancy));
    if (m.person.phone) lines.push("📞 " + esc(phoneText(m.person.phone)));
    if (m.person.test) lines.push("🌐 Sayt testi: " + esc(testText(m.person.test)));
    if (m.call.note) lines.push("📝 " + esc(m.call.note.slice(0, 160)));
  }
  return lines.join("\n");
}
async function digestRecipients(): Promise<{ chat: number; name: string }[]> {
  const out = new Map<number, string>();
  const { data: owners, error } = await db.from("tg_chatlar").select("chat_id,ism").eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false);
  if (error) throw new Error("db tg_chatlar " + error.code);
  for (const row of owners ?? []) out.set(Number(row.chat_id), String(row.ism ?? "").trim());
  const { data: staff, error: staffError } = await db.from("crm_staff").select("tg_chat_id,full_name,role,sections").eq("status", "approved").not("tg_chat_id", "is", null);
  if (staffError) throw new Error("db crm_staff " + staffError.code);
  for (const row of staff ?? []) {
    const chat = Number(row.tg_chat_id);
    if (chat && !out.has(chat) && (row.role === "owner" || (row.sections ?? []).includes("vacancies"))) out.set(chat, String(row.full_name ?? "").trim());
  }
  return [...out].map(([chat, name]) => ({ chat, name }));
}
async function telegram(method: string, payload: Row) {
  const bot = Deno.env.get("TEACHNOVA_BOT_TOKEN") ?? "";
  if (!bot) return { ok: false, error: "TEACHNOVA_BOT_TOKEN missing" };
  const r = await fetch("https://api.telegram.org/bot" + bot + "/" + method, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const data = await r.json().catch(() => ({}));
  return { ok: !!data.ok, error: data.ok ? "" : String(data.description ?? r.status).slice(0, 160) };
}
function sampleMeetings(start: number): Meeting[] {
  const person = (name: string, test: string): Person => ({ gone: false, rejected: false, changedAt: 0, name, phone: "+998000000000", vacancy: "Haydovchi-menejer", vacancyFull: "SUPER AYIQ | Haydovchi-menejer | hr.superayiq.uz", test });
  const call = (id: number, hour: number, note: string | null): Call => ({ id, result: "interview", next_at: new Date(start + hour * 3600_000).toISOString(), note, created_by_name: "CRM", created_at: new Date(start).toISOString() });
  return [
    { at: new Date(start + 11 * 3600_000).toISOString(), person: person("Test Nomzod", "Подходит · 90% (54 из 60)"), call: call(1, 11, "hujjatlar bilan keladi") },
    { at: new Date(start + 15.5 * 3600_000).toISOString(), person: person("Test Ikkinchi", ""), call: call(2, 15.5, null) },
  ];
}
async function digest(dry: boolean, body: Row) {
  const now = dry && body.now ? Date.parse(String(body.now)) : Date.now();
  if (!now) return json({ ok: false, error: "now" }, 400);
  const day = tashkentDay(now);
  const list = dry && body.sample ? sampleMeetings(day.start) : await todaysInterviews(day.start, day.end);
  if (!list.length) return json({ ok: true, dry, day: day.title, count: 0, sent: 0 }); // «если нет — то нет»
  const text = digestText(day.title, list);
  const recipients = await digestRecipients();
  if (dry) {
    // getChat ничего не отправляет: отвечает «chat not found», если человек ни разу не нажал Start в @teachnova_bot.
    const to: Row[] = [];
    for (const r of recipients) to.push({ name: r.name, reachable: (await telegram("getChat", { chat_id: r.chat })).ok });
    return json({ ok: true, dry, day: day.title, count: list.length, to, text });
  }
  const results: Row[] = [];
  for (const r of recipients) {
    const res = await telegram("sendMessage", {
      chat_id: r.chat, text, parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "📊 CRM’da ochish", url: CRM_SITE }]] },
    });
    results.push({ name: r.name, ...res });
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) console.error("gcal-sync digest", JSON.stringify(failed));
  return json({ ok: true, day: day.title, count: list.length, sent: results.length - failed.length, failed });
}

// Выдуманный кандидат для проверки вида события (x-selftest-dry + {"sample": true}).
function sample() {
  const person: Person = { gone: false, rejected: false, changedAt: 0, name: "Test Nomzod", phone: "+998000000000", vacancy: "Haydovchi-menejer", vacancyFull: "SUPER AYIQ | Haydovchi-menejer | hr.superayiq.uz", test: "Подходит · 90% (54 из 60)" };
  const call: Call = { id: 1, result: "interview", next_at: new Date(Date.now() + 86400_000).toISOString(), note: "придёт с документами", created_by_name: "CRM", created_at: new Date().toISOString() };
  return eventBody(person, call, "c:00000000-0000-0000-0000-000000000000");
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  if (!(await isInternal(req))) return json({ ok: false, error: "forbidden" }, 403);
  const dry = req.headers.get("x-selftest-dry") === "1";
  let body: Row = {};
  try { body = await req.json(); } catch { body = {}; }
  if (body.digest) {
    try {
      return await digest(dry, body);
    } catch (e) {
      console.error("gcal-sync digest", String((e as Error).message));
      return json({ ok: false, error: String((e as Error).message) }, 502);
    }
  }
  const sa = readSa();
  if (dry && body.sample) return json({ ok: true, dry: true, configured: !!sa, event: sample() });
  if (!sa && !dry) return json({ ok: false, error: "not_configured" });
  try {
    if (body.selftest) {
      if (dry) return json({ ok: true, dry: true, configured: !!sa });
      const cal = await calendarId();
      const start = new Date(Date.now() + 3600_000);
      const made = await gapi(sa as Sa, "POST", cal, "", {
        summary: "SUPER AYIQ CRM — проверка связи", description: "Пробное событие: CRM сразу его удалит.",
        start: { dateTime: start.toISOString(), timeZone: TZ }, end: { dateTime: new Date(start.getTime() + 15 * 60_000).toISOString(), timeZone: TZ },
      });
      if (made.status >= 300) throw gerr("selftest insert", made);
      const gone = await gapi(sa as Sa, "DELETE", cal, String(made.data.id));
      if (gone.status >= 300 && gone.status !== 410) throw gerr("selftest delete", gone);
      return json({ ok: true, selftest: "created and deleted" });
    }
    if (body.backfill) {
      const { data, error } = await db.from("hr_calls").select("candidate").eq("result", "interview").gt("next_at", new Date().toISOString()).limit(500);
      if (error) throw new Error("db hr_calls " + error.code);
      const out: Row[] = [];
      for (const candidate of [...new Set((data ?? []).map((row) => String(row.candidate)))]) {
        try { out.push(await reconcile(candidate, sa, dry)); } catch (e) { out.push({ candidate, error: String((e as Error).message) }); }
      }
      return json({ ok: true, dry, results: out.map(({ event: _e, ...rest }) => rest) });
    }
    const candidate = String(body.candidate ?? "");
    if (!/^(c:[0-9a-f-]{36}|m:[\w-]{1,80})$/i.test(candidate)) return json({ ok: false, error: "candidate" }, 400);
    try {
      return json({ ok: true, dry, ...(await reconcile(candidate, sa, dry)) });
    } catch (e) {
      const message = String((e as Error).message);
      console.error("gcal-sync", candidate, message);
      if (!dry) await noteError(candidate, message);
      return json({ ok: false, candidate, error: message }, 502);
    }
  } catch (e) {
    console.error("gcal-sync", String((e as Error).message));
    return json({ ok: false, error: String((e as Error).message) }, 502);
  }
});
