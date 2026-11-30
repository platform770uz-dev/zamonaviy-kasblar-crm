// hr.superayiq.uz — приём теста кандидата (вакансия «Haydovchi-menejer», Фергана).
// Сайт присылает выбранные варианты и время ответов; баллы считаются здесь по ключу из hr_test_config
// (ключа нет ни на сайте, ни в этом публичном репозитории). Итог пишется во вкладку CRM «Вакансии Facebook» —
// в ту же папку раздела «Вакансии», что и кандидаты из лид-формы. Если кандидат с тем же телефоном там уже есть
// (пришёл из лид-формы), тест дописывается в его карточку. Владельцу в Telegram — только «Подходит» и «Под вопросом».
// Проверка: запрос с localhost и телефоном +998 000000000 возвращает расчёт (preview) и ничего не пишет;
// с localhost и +998 00000xxxx (кроме 000000000) запись идёт как «TEST …», без Telegram и без ограничения частоты.
import { createClient } from "npm:@supabase/supabase-js@2";

const CANDIDATES_TAB_ID = "5631f830-18bd-41dd-9fac-dc7c21baff7b"; // вкладка CRM «Вакансии Facebook»
const CRM_SITE = "https://crm.superayiq.uz/";
const ORIGINS = new Set(["https://hr.superayiq.uz", "https://platform770uz-dev.github.io"]);
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const MAX_BODY = 64_000;
const PER_HOUR = 6; // отправок с одного адреса в час

type Rules = { good_pct: number; bad_pct: number; trait_min: number; honest_min: number; fast_ms: number; lessons_min_ms: number };
type Config = { title: string; traits: Record<string, string[]>; scores: Record<string, Record<string, number>>; rules: Rules };
type Answer = { q: string; o: string; ms: number };

// Анкета: вопрос — ключ в «Ответы формы» (по нему CRM даёт подписи и цвета: своё авто, полный день, возраст…),
// варианты — короткий текст ответа. stop — ответы жёсткого отсева (сайт с ними дальше не пускает).
const ANKETA: Record<string, { q: string; o: Record<string, string>; stop?: string[] }> = {
  car: { q: "shaxsiy avtomobilingiz bormi?", o: { own: "ha, o‘zimniki", family: "oilamizniki, doim o‘zi haydaydi", sometimes: "yo‘q, ba’zan qarindoshlarinikini oladi", no: "yo‘q" }, stop: ["sometimes", "no"] },
  license: { q: "haydovchilik guvohnomangiz bormi?", o: { "1plus": "ha, 1 yildan ko‘p", less: "ha, 1 yildan kam", no: "yo‘q" }, stop: ["less", "no"] },
  schedule: { q: "dushanbadan shanbagacha to‘liq kun ishlay olasizmi?", o: { full: "ha, haftasiga 5–6 kun", half: "faqat yarim kun", weekend: "faqat dam olish kunlari", side: "boshqa ishi bor" }, stop: ["half", "weekend", "side"] },
  age: { q: "yoshingiz nechada?", o: { "18": "18–20", "21": "21–25", "26": "26–30", "31": "31–40", "41": "41–50", "51": "51 va undan katta" } },
  place: { q: "qayerda yashaysiz?", o: { fargona: "Farg‘ona shahri", margilon: "Marg‘ilon", quvasoy: "Quvasoy", fargona_t: "Farg‘ona tumani", toshloq: "Toshloq tumani", oltiariq: "Oltiariq tumani", qoshtepa: "Qo‘shtepa tumani", other: "boshqa joy" } },
  fuel: { q: "avtomobilingiz qaysi yoqilg‘ida yuradi?", o: { benzin: "benzin", metan: "metan", propan: "propan", elektr: "elektr yoki gibrid" } },
  exp: { q: "sotuv yoki mijozlar bilan ishlash tajribangiz bormi?", o: { no: "yo‘q, o‘rganmoqchi", lt1: "1 yilgacha", "1to3": "1–3 yil", gt3: "3 yildan ko‘p" } },
  uz: { q: "o‘zbek tilida qanday gaplashasiz?", o: { free: "erkin", good: "yaxshi", mid: "o‘rtacha" } },
  ru: { q: "rus tilida qanday gaplashasiz?", o: { free: "erkin", good: "yaxshi", mid: "o‘rtacha", none: "bilmayman" } },
};
const TIMES: Record<string, string> = { morning: "ertalab", afternoon: "tushdan keyin", evening: "kechqurun", any: "farqi yo‘q" };
const TRAIT_RU: Record<string, string> = {
  plan: "план под клиента", learn: "учится, принимает критику", grit: "после отказа", people: "разные люди",
  talk: "общение", terms: "условия", honest: "честность",
};

function cors(origin: string) {
  const allowed = ORIGINS.has(origin) || LOCAL.test(origin);
  return {
    "Access-Control-Allow-Origin": allowed ? origin : "https://hr.superayiq.uz",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
const reply = (origin: string, body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json; charset=utf-8" } });

const esc = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const clean = (value: unknown, max: number) => String(value ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const keyOf = (value: string) => value.toLowerCase().replace(/[‘’ʻʼ`']/g, "").replace(/[_\s]+/g, " ").trim();
const last9 = (value: unknown) => String(value ?? "").replace(/\D/g, "").slice(-9);

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Баллы по чертам: у каждой черты свои вопросы; максимум — лучший вариант каждого вопроса.
function scoreTest(cfg: Config, test: Answer[]) {
  const chosen = new Map(test.map((t) => [t.q, t.o]));
  const per: Record<string, number> = {};
  const max: Record<string, number> = {};
  let total = 0;
  let maxTotal = 0;
  for (const [trait, qs] of Object.entries(cfg.traits)) {
    per[trait] = 0;
    max[trait] = 0;
    for (const q of qs) {
      const s = cfg.scores[q] ?? {};
      const best = Math.max(...Object.values(s));
      const got = s[chosen.get(q) ?? ""] ?? 0;
      per[trait] += got;
      max[trait] += best;
      total += got;
      maxTotal += best;
    }
  }
  const termsRight = (cfg.traits.terms ?? []).filter((q) => {
    const s = cfg.scores[q] ?? {};
    return (s[chosen.get(q) ?? ""] ?? -1) === Math.max(...Object.values(s));
  }).length;
  const times = test.map((t) => t.ms).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)] : 0;
  const testMs = test.reduce((sum, t) => sum + t.ms, 0);
  return { per, max, total, maxTotal, pct: maxTotal ? Math.round((total / maxTotal) * 100) : 0, termsRight, median, testMs };
}

// Уровень: «Не подходит» — не понял условия (≤1 из 3) или меньше bad_pct; «Подходит» — от good_pct, все условия поняты,
// ни одна черта не ниже trait_min, ответы о себе не «идеальные», отвечал не слишком быстро; остальное — «Под вопросом».
function levelOf(cfg: Config, r: ReturnType<typeof scoreTest>, lessonsMs: number) {
  const R = cfg.rules;
  const core = ["plan", "learn", "grit", "people", "talk"].filter((t) => t in r.per);
  const weak = core.filter((t) => r.per[t] < R.trait_min);
  const fast = r.median > 0 && r.median < R.fast_ms;
  const honestLow = "honest" in r.per && r.per.honest < R.honest_min;
  const skim = lessonsMs < R.lessons_min_ms;
  const notes: string[] = [];
  if (weak.length) notes.push("слабо: " + weak.map((t) => `${TRAIT_RU[t]} ${r.per[t]}/${r.max[t]}`).join(", "));
  if (r.termsRight < 3) notes.push(`условия поняты не все (${r.termsRight} из 3)`);
  if (honestLow) notes.push("слишком «идеальные» ответы о себе");
  if (fast) notes.push(`отвечал очень быстро (${(r.median / 1000).toFixed(1)} с на вопрос)`);
  if (skim) notes.push(`уроки пролистаны (${Math.round(lessonsMs / 1000)} с на три урока)`);
  let level: "Подходит" | "Под вопросом" | "Не подходит" = "Под вопросом";
  if (r.termsRight <= 1 || r.pct < R.bad_pct) level = "Не подходит";
  else if (r.pct >= R.good_pct && r.termsRight === 3 && !weak.length && !honestLow && !fast) level = "Подходит";
  return { level, notes };
}

const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60000))} мин`;

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(origin, { ok: false, error: "POST only" }, 405);
  const local = LOCAL.test(origin);
  if (!ORIGINS.has(origin) && !local) return reply(origin, { ok: false, error: "origin" }, 403);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return reply(origin, { ok: false, error: "too large" }, 413);
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("payload");
    body = parsed as Record<string, unknown>;
  } catch {
    return reply(origin, { ok: false, error: "json" }, 400);
  }

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !serviceKey) return reply(origin, { ok: false, error: "config" }, 503);
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

  const vacancy = clean(body.vacancy, 60);
  const { data: cfgRow } = await db.from("hr_test_config").select("config").eq("vacancy", vacancy).maybeSingle();
  const cfg = cfgRow?.config as Config | undefined;
  if (!cfg?.scores || !cfg?.traits || !cfg?.rules) return reply(origin, { ok: false, error: "vacancy" }, 400);

  // ---- проверка присланного ----
  const anketa = (body.anketa && typeof body.anketa === "object" ? body.anketa : {}) as Record<string, unknown>;
  let stopped = "";
  for (const [id, def] of Object.entries(ANKETA)) {
    const v = String(anketa[id] ?? "");
    if (!(v in def.o)) return reply(origin, { ok: false, error: `anketa ${id}` }, 400);
    if (def.stop?.includes(v)) stopped ||= id;
  }
  const model = clean(anketa.model, 60);
  if (model.length < 2) return reply(origin, { ok: false, error: "anketa model" }, 400);
  const qIds = Object.keys(cfg.scores).sort();
  const testRaw = Array.isArray(body.test) ? body.test : [];
  const test: Answer[] = [];
  const seen = new Set<string>();
  for (const item of testRaw) {
    const t = item as Record<string, unknown>;
    const q = String(t?.q ?? "");
    const o = String(t?.o ?? "");
    if (!(q in cfg.scores) || !(o in cfg.scores[q]) || seen.has(q)) return reply(origin, { ok: false, error: "test" }, 400);
    seen.add(q);
    test.push({ q, o, ms: Math.max(0, Math.min(600_000, Math.round(Number(t?.ms) || 0))) });
  }
  if (test.length !== qIds.length) return reply(origin, { ok: false, error: "test length" }, 400);
  const contact = (body.contact && typeof body.contact === "object" ? body.contact : {}) as Record<string, unknown>;
  const name = clean(contact.name, 80);
  const phone9 = last9(contact.phone);
  if (name.length < 2 || phone9.length !== 9 || /^(\d)\1{8}$/.test(phone9) && phone9 !== "000000000") return reply(origin, { ok: false, error: "contact" }, 400);
  if (phone9.startsWith("00000") && !local) return reply(origin, { ok: false, error: "contact" }, 400);
  if (body.consent !== true) return reply(origin, { ok: false, error: "consent" }, 400);
  const lessonsMs = (Array.isArray(body.lessonsMs) ? body.lessonsMs : []).slice(0, 5).reduce((s: number, v) => s + Math.max(0, Math.min(3_600_000, Number(v) || 0)), 0);
  const dryRun = local && phone9 === "000000000";
  const isTest = local && phone9.startsWith("00000");

  // ---- расчёт ----
  const r = scoreTest(cfg, test);
  const verdict = stopped ? { level: "Не подходит" as const, notes: [`жёсткий отсев: ${ANKETA[stopped].q}`] } : levelOf(cfg, r, lessonsMs);
  const core = ["plan", "learn", "grit", "people"];
  const flex = core.reduce((s, t) => s + (r.per[t] ?? 0), 0);
  const flexMax = core.reduce((s, t) => s + (r.max[t] ?? 0), 0);
  const testKeys: Record<string, string> = {
    "Тест сайта": `${verdict.level} · ${r.pct}% (${r.total} из ${r.maxTotal})`,
    "Гибкость": `${flex}/${flexMax} — ` + core.map((t) => `${TRAIT_RU[t]} ${r.per[t]}/${r.max[t]}`).join(" · "),
    "Общение": `${r.per.talk ?? 0}/${r.max.talk ?? 0}`,
    "Условия поняты": `${r.termsRight} из 3`,
  };
  if (verdict.notes.length) testKeys["Замечания по тесту"] = verdict.notes.join("; ");
  const placeText = ANKETA.place.o[String(anketa.place)] + (clean(anketa.mahalla, 60) ? ` · ${clean(anketa.mahalla, 60)}` : "");
  const siteAnswers: Record<string, string> = {};
  for (const id of ["age", "car", "license", "schedule"]) siteAnswers[ANKETA[id].q] = ANKETA[id].o[String(anketa[id])];
  siteAnswers[ANKETA.place.q] = placeText;
  siteAnswers["avtomobilingiz markasi va yili?"] = model;
  siteAnswers[ANKETA.fuel.q] = ANKETA.fuel.o[String(anketa.fuel)];
  siteAnswers[ANKETA.exp.q] = ANKETA.exp.o[String(anketa.exp)];
  const lastJob = clean(anketa.lastjob, 120);
  if (lastJob) siteAnswers["oxirgi ish joyi va lavozimi"] = lastJob;
  siteAnswers[ANKETA.uz.q] = ANKETA.uz.o[String(anketa.uz)];
  siteAnswers[ANKETA.ru.q] = ANKETA.ru.o[String(anketa.ru)];
  const time = TIMES[String(contact.time ?? "")];
  if (time) siteAnswers["qo‘ng‘iroq uchun qulay vaqt"] = time;
  const src = (body.src && typeof body.src === "object" ? body.src : {}) as Record<string, unknown>;
  const srcText = ["hr.superayiq.uz", clean(src.utm_source, 40), clean(src.utm_campaign, 60), src.fbclid ? "реклама Meta" : "", body.script === "cyrl" ? "кириллица" : ""].filter(Boolean).join(" · ");
  const meta: Record<string, string> = { "Время прохождения": `уроки ${minutes(lessonsMs)} · тест ${minutes(r.testMs)}`, "Источник анкеты": srcText };

  if (dryRun) {
    return reply(origin, { ok: true, preview: { level: verdict.level, pct: r.pct, total: r.total, per: r.per, max: r.max, termsRight: r.termsRight, medianMs: r.median, notes: verdict.notes, crm: { ...testKeys, ...siteAnswers, ...meta } } });
  }

  // ---- ограничения: частота с адреса, повторная попытка ----
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "";
  const ipHash = ip ? await sha256(`hr-test|${ip}`) : null;
  if (ipHash && !isTest) {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const { count } = await db.from("hr_test_submissions").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", since);
    if ((count ?? 0) >= PER_HOUR) return reply(origin, { ok: false, error: "rate" }, 429);
  }
  const { data: earlier } = await db.from("hr_test_submissions").select("id").eq("vacancy", vacancy).eq("phone9", phone9).eq("repeat", false).limit(1);
  const repeat = !!earlier?.length;
  const payload = { ...body, contact: { name, phone: "+998" + phone9, time: contact.time ?? "" } };
  if (repeat) {
    await db.from("hr_test_submissions").insert({ vacancy, ip_hash: ipHash, phone9, level: verdict.level, score: r.total, repeat: true, payload });
    return reply(origin, { ok: true, repeat: true });
  }

  // ---- запись в CRM ----
  const { data: tab } = await db.from("custom_tabs").select("created_by").eq("id", CANDIDATES_TAB_ID).maybeSingle();
  if (!tab?.created_by) return reply(origin, { ok: false, error: "crm" }, 503);
  const { data: rows, error: rowsError } = await db.from("custom_records").select("id,values").eq("tab_id", CANDIDATES_TAB_ID).limit(5000);
  if (rowsError) return reply(origin, { ok: false, error: "crm" }, 503);
  const existing = isTest ? null : (rows ?? []).find((row) => last9((row.values as Record<string, unknown> | null)?.["Телефон"]) === phone9);
  const shownName = isTest ? `TEST ${name}` : name;
  let recordId = "";
  let merged = false;
  if (existing) {
    // Кандидат уже есть (лид-форма): тест — первым, затем ответы сайта, затем прежние ответы формы без повторов.
    const values = { ...(existing.values as Record<string, unknown>) };
    let old: Record<string, unknown> = {};
    try { old = JSON.parse(String(values["Ответы формы"] ?? "{}")) || {}; } catch { old = {}; }
    const answers: Record<string, unknown> = { ...testKeys, ...siteAnswers, ...meta };
    const have = new Set(Object.keys(answers).map(keyOf));
    for (const [k, v] of Object.entries(old)) if (!have.has(keyOf(k))) answers[k] = v;
    values["Ответы формы"] = JSON.stringify(answers).slice(0, 8000);
    if (!String(values["Имя"] ?? "").trim() || values["Имя"] === "Без имени") values["Имя"] = shownName;
    const { error } = await db.from("custom_records").update({ values, updated_at: new Date().toISOString() }).eq("id", existing.id);
    if (error) return reply(origin, { ok: false, error: "crm" }, 503);
    recordId = String(existing.id);
    merged = true;
  } else {
    const values = {
      "Имя": shownName,
      "Телефон": "+998" + phone9,
      "Вакансия": cfg.title,
      "Ответы формы": JSON.stringify({ ...testKeys, ...siteAnswers, ...meta }).slice(0, 8000),
      "Holat": "Yangi",
      form_id: `hr-site:${vacancy}`,
    };
    const { data: inserted, error } = await db.from("custom_records").insert({
      tab_id: CANDIDATES_TAB_ID, external_id: `hr-site:${vacancy}:${phone9}${isTest ? ":" + Date.now() : ""}`, values, created_by: tab.created_by,
    }).select("id").maybeSingle();
    if (error || !inserted) return reply(origin, { ok: false, error: "crm" }, 503);
    recordId = String(inserted.id);
  }
  await db.from("hr_test_submissions").insert({ vacancy, ip_hash: ipHash, phone9, record_id: recordId, level: verdict.level, score: r.total, repeat: false, payload });

  // ---- Telegram владельцу: только «Подходит» и «Под вопросом» ----
  if (!isTest && verdict.level !== "Не подходит") {
    const botToken = Deno.env.get("TEACHNOVA_BOT_TOKEN") ?? "";
    const { data: owners } = await db.from("tg_chatlar").select("chat_id").eq("rol", "owner").eq("tasdiqlangan", true).eq("bloklangan", false);
    const mark = verdict.level === "Подходит" ? "✅" : "🤔";
    const text = [
      `🧑‍💼 <b>Кандидат прошёл тест · hr.superayiq.uz</b>`,
      `👤 ${esc(shownName)}`,
      `📞 +998${phone9}`,
      `${mark} <b>${verdict.level}</b> · ${r.pct}%`,
      `Гибкость ${flex}/${flexMax} · общение ${r.per.talk ?? 0}/${r.max.talk ?? 0} · условия ${r.termsRight}/3`,
      `🚗 ${esc(model)} · ${esc(ANKETA.fuel.o[String(anketa.fuel)])} · ${esc(ANKETA.age.o[String(anketa.age)])} · ${esc(placeText)}`,
      ...(verdict.notes.length ? [`⚠️ ${esc(verdict.notes.join("; "))}`] : []),
      ...(merged ? ["ℹ️ Раньше оставлял заявку через лид-форму — тест добавлен в его карточку"] : []),
      "",
      `<a href="${CRM_SITE}">Открыть CRM</a> → «Вакансии»`,
    ].join("\n");
    for (const owner of owners ?? []) {
      try {
        await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: owner.chat_id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
          signal: AbortSignal.timeout(10000),
        });
      } catch (error) {
        console.error("hr-test telegram failed", String(error).replaceAll(botToken, "***").slice(0, 160));
      }
    }
  }
  return reply(origin, { ok: true });
});
