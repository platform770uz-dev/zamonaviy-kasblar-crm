// crm-b2b-link — кнопка «Приложение B2B» в CRM (с 2026-12-10): владелец CRM открывает рабочую панель бота
// @superayiqb2b_bot (репозиторий platform770uz-dev/superayiq-b2b) в обычном браузере, сразу под собой.
//
// Приложение B2B пускает только с Telegram initData, подписанным токеном бота (b2b-bot, verifyInit: HMAC по правилам
// Telegram, auth_date не старше 24 часов). Эта функция по входу в CRM проверяет, что это владелец, и подписывает такой
// initData токеном B2B_BOT_TOKEN от имени владельца из tg_chatlar. Страница CRM открывает приложение с ним во фрагменте
// адреса (#tgWebAppData=…): telegram-web-app.js берёт initData оттуда так же, как в Telegram (проверено 2026-12-10), а
// фрагмент на сервер не уходит. auth_date ставится на (24 − LINK_HOURS) часов раньше, поэтому b2b-bot принимает ссылку
// LINK_HOURS часов; потом приложение просит открыть его заново — владелец снова нажимает кнопку в CRM.
// Ни b2b-bot, ни само приложение B2B для этого не менялись.
//
// POST {lang?: "ru" | "uz"} с заголовком Authorization: Bearer <JWT входа в CRM> → {ok: true, url, expires_at}.
// Доступ — только владелец CRM: crm_staff (role owner, approved) или tg_chatlar (rol owner) с этим входом, как
// private.is_crm_owner(). Чей Telegram: привязанный к этому аккаунту (crm_staff.tg_chat_id или tg_chatlar.auth_user_id),
// если он владелец в tg_chatlar; иначе единственный владелец в tg_chatlar; несколько владельцев без привязки — 409.
// Проверка: x-crm-secret (= crm_maxfiy.tg_ichki) + x-selftest-as: <uuid владельца> — функция подписывает initData и сама
// спрашивает b2b-bot /api/me; в ответе код и роль, ссылки нет. Вызов — через net.http_post из базы, чтобы секрет не
// попадал в чат.
import { createClient } from "npm:@supabase/supabase-js@2.117.2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CRM_ORIGINS = ["https://crm.superayiq.uz", "https://platform770uz-dev.github.io"];
const B2B_APP = "https://platform770uz-dev.github.io/superayiq-b2b/";
const B2B_ORIGIN = "https://platform770uz-dev.github.io"; // b2b-bot пускает /api/ только с адресов из своего ORIGINS
const INIT_MAX_AGE_H = 24; // b2b-bot: INIT_MAX_AGE_S = 86400
const LINK_HOURS = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = new TextEncoder();

type Json = Record<string, any>;
type Who = { uid: string; test: boolean };

// ---------- доступ (как в crm-assistant) ----------

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function isInternal(req: Request) {
  const secret = req.headers.get("x-crm-secret") ?? "";
  if (!secret) return false;
  const { data } = await sb.from("crm_maxfiy").select("qiymat").eq("kalit", "tg_ichki").maybeSingle();
  return !!data?.qiymat && safeEqual(secret, String(data.qiymat));
}

async function isOwner(uid: string) {
  const [staff, tg] = await Promise.all([
    sb.from("crm_staff").select("user_id").eq("user_id", uid).eq("role", "owner").eq("status", "approved").maybeSingle(),
    sb.from("tg_chatlar").select("auth_user_id").eq("auth_user_id", uid).eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false).limit(1),
  ]);
  return Boolean(staff.data) || Boolean(tg.data?.length);
}

async function who(req: Request): Promise<Who | { error: string; status: number }> {
  const as = req.headers.get("x-selftest-as") ?? "";
  if (as) {
    if (!await isInternal(req)) return { error: "unauthorized", status: 401 };
    if (!UUID.test(as)) return { error: "bad_user", status: 400 };
    if (!await isOwner(as)) return { error: "owner_only", status: 403 };
    return { uid: as, test: true };
  }
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return { error: "no_token", status: 401 };
  const { data, error } = await sb.auth.getUser(jwt);
  const uid = data?.user?.id;
  if (error || !uid) return { error: "bad_token", status: 401 };
  if (!await isOwner(uid)) return { error: "owner_only", status: 403 };
  return { uid, test: false };
}

// Владелец в Telegram, от чьего имени входить в B2B: b2b-bot (staffOwner) считает владельцем chat_id из tg_chatlar
// с rol owner, tasdiqlangan и не bloklangan.
async function ownerTelegram(uid: string): Promise<Json | null> {
  const [owners, staff] = await Promise.all([
    sb.from("tg_chatlar").select("chat_id,ism,username,auth_user_id,bloklangan").eq("rol", "owner").eq("tasdiqlangan", true),
    sb.from("crm_staff").select("tg_chat_id").eq("user_id", uid).maybeSingle(),
  ]);
  if (owners.error) throw new Error("tg_chatlar " + owners.error.code);
  const list: Json[] = (owners.data ?? []).filter((r: Json) => !r.bloklangan && Number(r.chat_id) > 0);
  const linked = staff.data?.tg_chat_id;
  return list.find((r) => linked != null && Number(r.chat_id) === Number(linked))
    ?? list.find((r) => r.auth_user_id === uid)
    ?? (list.length === 1 ? list[0] : null);
}

// ---------- initData по правилам Telegram (так его проверяет b2b-bot verifyInit) ----------

async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

// Строки key=value (без hash) по алфавиту через \n; ключ подписи — HMAC-SHA256 с ключом "WebAppData" от токена бота.
async function signedInitData(token: string, user: Json, authDate: number): Promise<string> {
  const fields: Record<string, string> = { auth_date: String(authDate), user: JSON.stringify(user) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), enc.encode(token));
  const hash = hex(await hmac(secret, enc.encode(check)));
  return new URLSearchParams({ ...fields, hash }).toString();
}

// ---------- HTTP ----------

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": CRM_ORIGINS.includes(origin) ? origin : CRM_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req);
  const reply = (body: Json, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply({ ok: false, error: "method" }, 405);
  try {
    const w = await who(req);
    if ("error" in w) return reply({ ok: false, error: w.error }, w.status);
    const body: Json = await req.json().catch(() => ({}));
    const token = Deno.env.get("B2B_BOT_TOKEN") ?? "";
    if (!token) return reply({ ok: false, error: "bot_token_missing" }, 503);
    const owner = await ownerTelegram(w.uid);
    if (!owner) return reply({ ok: false, error: "no_telegram_owner" }, 409);
    const lang = body?.lang === "ru" ? "ru" : "uz";
    const authDate = Math.floor(Date.now() / 1000) - (INIT_MAX_AGE_H - LINK_HOURS) * 3600;
    const user: Json = { id: Number(owner.chat_id), first_name: String(owner.ism ?? "").trim().slice(0, 64) || "SUPER AYIQ", language_code: lang };
    const username = String(owner.username ?? "").replace(/^@/, "").trim();
    if (/^[A-Za-z0-9_]{3,32}$/.test(username)) user.username = username;
    const initData = await signedInitData(token, user, authDate);
    const expiresAt = new Date((authDate + INIT_MAX_AGE_H * 3600) * 1000).toISOString();
    if (w.test) {
      // проверка: ссылку не отдаём, а сами входим в b2b-bot так же, как приложение
      const res = await fetch(`${SUPABASE_URL}/functions/v1/b2b-bot/api/me`, {
        method: "POST", headers: { "content-type": "application/json", "origin": B2B_ORIGIN, "x-telegram-init-data": initData }, body: "{}",
      });
      const out: Json | null = await res.json().catch(() => null);
      return reply({ ok: true, selftest: true, b2b_status: res.status, b2b_ok: out?.ok === true, b2b_role: out?.me?.role ?? null, b2b_error: out?.error ?? null, expires_at: expiresAt });
    }
    console.log("b2b link issued");
    return reply({ ok: true, url: `${B2B_APP}#tgWebAppData=${encodeURIComponent(initData)}`, expires_at: expiresAt });
  } catch (error) {
    console.error("crm-b2b-link failed", String(error).slice(0, 200));
    return reply({ ok: false, error: "server" }, 500);
  }
});
