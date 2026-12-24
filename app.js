import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.3";
import { translateTree, restoreTree, startUzObserver, uzText } from "./uz-phrases.js?v=polish-54";

const config = window.SUPABASE_CONFIG || {};
const db = createClient(config.url, config.publishableKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
});
const $ = (id) => document.getElementById(id);
// Открытая папка раздела «Вакансии» переживает обновление страницы.
function readHrFolder() { try { return localStorage.getItem("crm.hrFolder.v1") || ""; } catch { return ""; } }
const state = { user: null, crmRole: null, selectedCustomRecord: null, leads: [], orders: [], promos: [], shows: [], tabs: [], selectedLead: null, selectedOrder: null, candidates: [], vacancyRecords: [], leadsWarning: "", hrFolder: readHrFolder(), hrVerdict: "all", hrClosedShelves: new Set(["rejected"]), ownerToken: "", leadAccess: false, manager: false, language: localStorage.getItem("crm-language") || "uz" };
const excelLeadsTabName = "Загрузка лидов через Excel";
// В базе вкладка называется по-старому (по этому имени её находят вебхук meta-yba-webhook и код CRM),
// а в интерфейсе — коротко «Лиды». Само имя в базе не меняем.
function tabDisplayName(tab) { return tab?.name === excelLeadsTabName ? "Лиды" : String(tab?.name || ""); }
// Этапы HR-заявки: те же подписи, что в фильтре «Все этапы» (по-узбекски — через uzPhrases).
const statuses = {
  new: "Новая",
  contacted: "Связались",
  interview: "Собеседование",
  hired: "Принята",
  rejected: "Отказ"
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}
function initials(value) {
  const parts = String(value || "?").trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] || "?").toUpperCase() + (parts[1]?.[0] || "").toUpperCase();
}
function money(value) {
  return new Intl.NumberFormat("uz-UZ").format(Number(value) || 0) + " so‘m";
}
function dateText(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n) => String(n).padStart(2, "0");
  return pad(date.getDate()) + "." + pad(date.getMonth() + 1) + "." + date.getFullYear();
}
function excelLeadDateValue(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "number" && value >= 20000 && value <= 100000 && window.XLSX?.SSF?.parse_date_code) {
    const code = XLSX.SSF.parse_date_code(value);
    if (code) return new Date(Date.UTC(code.y, code.m - 1, code.d, code.H || 0, code.M || 0, code.S || 0)).toISOString();
  }
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return text.length > 10 ? parsed.toISOString() : parsed.toISOString().slice(0, 10);
  }
  const numericDate = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (numericDate) {
    const first = Number(numericDate[1]), second = Number(numericDate[2]);
    let month = first, day = second;
    if (first > 12) { day = first; month = second; }
    let year = Number(numericDate[3]);
    if (year < 100) year += year < 70 ? 2000 : 1900;
    if (month < 1 || month > 12 || day < 1 || day > 31) return "";
    const date = new Date(Date.UTC(year, month - 1, day, Number(numericDate[4] || 0), Number(numericDate[5] || 0), Number(numericDate[6] || 0)));
    return numericDate[4] ? date.toISOString() : date.toISOString().slice(0, 10);
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}
function trackExcelLeadSubmission(values, sourceTime) {
  if (!sourceTime) return;
  const hadHistory = Array.isArray(values.lead_submission_times);
  let times = hadHistory ? [...values.lead_submission_times] : (values.created_time ? [values.created_time] : []);
  const legacySameDay = !hadHistory && values.created_time && values.created_time.length === 10 && values.created_time.slice(0, 10) === sourceTime.slice(0, 10);
  if (legacySameDay) times = [sourceTime];
  else if (!times.includes(sourceTime)) times.push(sourceTime);
  if (!times.length) times = [sourceTime];
  times = [...new Set(times)].sort();
  values.lead_submission_times = times;
  values.submission_count = Math.max(Number(values.submission_count) || 1, times.length);
  values.created_time = times[0];
  values.latest_submission_time = times[times.length - 1];
}
function leadSubmissionCountText(count) {
  const n = Math.max(1, Number(count) || 1), lastTwo = n % 100, last = n % 10;
  const unit = last === 1 && lastTwo !== 11 ? "раз" : last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? "раза" : "раз";
  return n + " " + unit;
}
function excelLeadEditedBy() {
  const user = state.user || {};
  return user.user_metadata?.full_name || user.user_metadata?.name || user.email || "Администратор";
}
function excelLeadEditFields(fields) {
  const name = (fields || []).find((field) => field.name === "Имя") || { name: "Имя", type: "text" };
  const phone = (fields || []).find((field) => field.name === "Телефон") || { name: "Телефон", type: "phone" };
  return [name, phone, { name: "Результат последнего звонка", type: "textarea" }];
}
function dateTimeText(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function telegramHref(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 9) digits = "998" + digits;
  return digits.length >= 8 && digits.length <= 15 ? "https://t.me/+" + digits : "";
}

function phoneHref(value) {
  return "tel:" + String(value || "").replace(/[^+\d]/g, "");
}
function showMessage(id, text, type) {
  const node = $(id);
  node.textContent = text || "";
  node.classList.toggle("hidden", !text);
  node.classList.toggle("error", type === "error");
  node.classList.toggle("success", type === "success");
}
function toast(text) {
  const node = $("toast");
  node.textContent = text;
  node.classList.remove("hidden");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.add("hidden"), 2600);
}
function detailRow(label, value) {
  return '<div class="detail-row"><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(value || "—") + "</b></div>";
}
function statusPill(status) {
  const key = statuses[status] ? status : "new";
  return '<span class="status ' + key + '">' + statuses[key] + "</span>";
}
// После обновления страницы (F5) возвращаем открытый раздел: запоминаем его в браузере.
const viewMemoryKey = "crm.lastView.v1";
const viewMemory = { ready: false };
const rememberablePages = new Set(["bloggers", "hr", "shows", "autopilot", "dashboard", "script", "access", "b2b", "test", "videos"]);
// ---------- Доступ по разделам (вход через Google, с 2026-11-30) ----------
// state.access — ответ crm_access_me: owner — владелец (всё); legacy — прежний вход по PIN или ссылке из бота
// (как было до разделов); иначе Google-сотрудник: status approved и разделы sections, которые отметил владелец.
function isGoogleStaff() { const a = state.access; return Boolean(a && !a.owner && !a.legacy && a.status === "approved"); }
function canSection(section) {
  const a = state.access;
  if (!a || a.owner || a.legacy) return true;
  return Array.isArray(a.sections) && a.sections.includes(section);
}
function canPage(page) {
  if (page === "dashboard") return state.manager || (isGoogleStaff() && canSection("dashboard"));
  if (page === "hr") return state.manager || (isGoogleStaff() && canSection("vacancies"));
  if (page === "script") return canSection("script");
  if (page === "videos") return state.manager || (isGoogleStaff() && canSection("students"));
  if (page === "bloggers" || page === "shows" || page === "autopilot") return canSection("archive");
  if (page === "access" || page === "b2b" || page === "test") return Boolean(state.access?.owner);
  return true;
}
function applySectionNav() {
  document.querySelectorAll(".nav-item[data-view], .mobile-nav-item[data-view]").forEach((node) => {
    if (!String(node.dataset.view).startsWith("custom-")) node.classList.toggle("hidden", !canPage(node.dataset.view));
  });
  $("navArchive")?.classList.toggle("hidden", !["bloggers", "hr", "shows", "autopilot"].some(canPage));
  if (isGoogleStaff()) { $("newCustomTab")?.classList.add("hidden"); $("newCustomTabMobile")?.classList.add("hidden"); }
}
function saveView(view) {
  if (!viewMemory.ready) return;
  try { localStorage.setItem(viewMemoryKey, JSON.stringify(view)); } catch { /* память браузера недоступна */ }
}
function readSavedView() {
  try {
    const value = JSON.parse(localStorage.getItem(viewMemoryKey) || "null");
    return value && typeof value === "object" ? value : null;
  } catch { return null; }
}
function openSavedPanel(id, attempt = 0) {
  // Панели «Bolalar tanishuvi» и «Intellekt Lab» добавляются отдельными скриптами чуть позже.
  const button = document.getElementById(id);
  if (button) { button.click(); return; }
  if (attempt < 20) setTimeout(() => openSavedPanel(id, attempt + 1), 400);
  else if (isBooting()) openDefaultView(); // панель так и не появилась (нет доступа) — не оставляем заставку
}
// Пока после входа грузятся данные, открыта заставка «Загрузка…» (bootPage), а не какой-то раздел.
function isBooting() { return Boolean($("bootPage")?.classList.contains("active")); }
// Раздел по умолчанию: главная вкладка «Лиды», без неё — дашборд руководителя, иначе «Блогеры».
async function openDefaultView() {
  const leadsTab = state.tabs.find((tab) => tab.name === excelLeadsTabName);
  if (leadsTab) await showCustomTab(leadsTab);
  else if (state.tabs[0]) await showCustomTab(state.tabs[0]);
  else setPage(["dashboard", "bloggers", "script", "access"].find(canPage) || "bloggers");
}
async function restoreLastView() {
  // Раздел уже открыт (данные обновились после сохранения или человек успел нажать пункт меню) — не трогаем.
  if (!isBooting()) { viewMemory.ready = true; return; }
  try {
    const saved = readSavedView();
    const tab = saved?.type === "tab" ? state.tabs.find((item) => item.id === saved.id) : null;
    const pageAllowed = saved?.type === "page" && rememberablePages.has(saved.page) && canPage(saved.page);
    if (pageAllowed) setPage(saved.page);
    else if (tab && isVacancyTab(tab) && canPage("hr")) setPage("hr"); // вкладку заменил раздел «Вакансии»
    else if (tab) await showCustomTab(tab);
    else if (saved?.type === "panel" && /^(ybaPublicResultsNav|intellektLabResultsNav)$/.test(String(saved.id))) openSavedPanel(saved.id);
    else await openDefaultView();
  } finally { viewMemory.ready = true; }
}
document.addEventListener("click", (event) => {
  const panelButton = event.target.closest?.("#ybaPublicResultsNav, #intellektLabResultsNav");
  if (panelButton) saveView({ type: "panel", id: panelButton.id });
});
// Если выбран раздел из «Архива», держим архив раскрытым; сам по себе при входе он свёрнут.
function openArchiveIfActive() {
  if ($("navArchiveList").querySelector(".nav-item.active")) $("navArchive").open = true;
}
function setPage(page) {
  if (!canPage(page)) {
    toast(page === "dashboard" ? "Дашборд доступен только руководителю" : page === "hr" ? "Вакансии доступны только руководителю" : "Этот раздел вам не открыт");
    const fallback = ["bloggers", "script"].find(canPage);
    if (!fallback) { openDefaultView(); return; }
    page = fallback;
  }
  const pageId = ({ bloggers: "homePage", hr: "leadsPage", shows: "ordersPage" })[page] || page + "Page";
  document.querySelectorAll(".page").forEach((node) => node.classList.toggle("active", node.id === pageId));
  document.querySelectorAll("[data-view]").forEach((node) => node.classList.toggle("active", node.dataset.view === page));
  window.scrollTo({ top: 0, behavior: "smooth" });
  openArchiveIfActive();
  saveView({ type: "page", page });
  if (page === "hr") renderLeads();
  if (page === "dashboard") renderDashboard();
  if (page === "script") renderScriptPage();
  if (page === "bloggers") renderPromos();
  if (page === "shows") renderShows();
  if (page === "autopilot") renderAutopilot();
  if (page === "access") renderAccessPage();
  if (page === "b2b") renderB2bPage(false);
  else document.body.classList.remove("b2b-max");
  if (page === "test") renderTestPage(false);
  if (page === "videos") renderVideosPage();
}
function showLogin(message, error) {
  $("sidebar").classList.add("hidden");
  $("newCustomTabMobile").classList.add("hidden");
  $("topbar").classList.remove("hidden");
  $("mobileNav").classList.add("hidden");
  $("mobileLogoutBtn").classList.add("hidden");
  $("workspace").classList.add("hidden");
  $("loginView").classList.remove("hidden");
  $("ownerPage").classList.add("hidden");
  if (message) showMessage("loginMessage", message, error ? "error" : "");
}
function showCRM() {
  $("sidebar").classList.remove("hidden");
  $("newCustomTabMobile").classList.remove("hidden");
  $("topbar").classList.remove("hidden");
  $("mobileNav").classList.remove("hidden");
  $("mobileLogoutBtn").classList.remove("hidden");
  $("loginView").classList.add("hidden");
  $("ownerPage").classList.add("hidden");
  $("workspace").classList.remove("hidden");
  // Раздел откроет restoreLastView, когда загрузятся вкладки и права: запомненный или «Лиды».
  // До этого — заставка, а не «Блогеры» из архива.
  document.querySelectorAll(".page").forEach((node) => node.classList.toggle("active", node.id === "bootPage"));
  document.querySelectorAll("[data-view]").forEach((node) => node.classList.remove("active"));
}
// ---------- Вакансии: папка на каждую кампанию (polish-31) ----------
// Кандидаты приходят двумя путями: прямой вебхук Meta (meta-yba-webhook) пишет их во вкладку «Вакансии Facebook»
// (custom_records; своего пункта меню у неё нет), а старый путь через Make и сайт вакансии — в meta_admin_leads.
// Папка = вакансия: название формы из Ads Manager без служебных частей («Ishga ariza», месяц, «hajm», «-copy»),
// поэтому копии одной формы и одна вакансия из обоих источников попадают в одну папку, а новая кампания сама
// получает свою папку. Внутри папки кандидаты лежат на полках по этапам найма.
const vacancyTabId = "5631f830-18bd-41dd-9fac-dc7c21baff7b";
const b2bOrdersTabId = "b2b50000-2c41-4d7a-9a5e-3f0c8d1e7a21";
const vacancyTabName = "Вакансии Facebook";
const isVacancyTab = (tab) => tab?.id === vacancyTabId || tab?.name === vacancyTabName;
// Формы старого пути (Make, сайт) по ID. Подписи совпадают с названиями папок Facebook, чтобы заявки сошлись.
const hrVacancies = {
  "1978722713097224": { title: "Sotuv agenti · Farg'ona" },
  "1116743630843921": { title: "Водитель-координатор" },
  "1471428244799477": { title: "Administrator Qirg‘uli" },
  "zamonaviy-kasb-vakansiya": { title: "B2B-представитель (сайт вакансии)" }
};
const hrOtherVacancy = { title: "Другая форма" };
// Для сравнения: нижний регистр, без апострофов (вебхук хранит вопросы без них), «_» и пробелы → один пробел.
const hrKey = (value) => String(value ?? "").toLowerCase().replace(/[‘’ʻʼ`']/g, "").replace(/[_\s]+/g, " ").trim();
const hrGenericPart = /^(ishga ariza|ishga|ariza|ish|vakansiya|vakansiyasi|vacancy|вакансия|form|forma|форма|hajm|lead|leads|test)$/;
const hrDatePart = /^((yanvar|fevral|mart|aprel|may|iyun|iyul|avgust|sentabr|oktabr|noyabr|dekabr|jan|feb|mar|apr|jun|jul|aug|sep|oct|okt|nov|noy|dec|dek)[a-z]*\.?\s*)?20\d\d$|^\d{1,2}[./]\d{1,2}([./]\d{2,4})?$/;
// «Sotuv agenti | Farg'ona | Ishga ariza | Nov 2026 | hajm» → «Sotuv agenti · Farg'ona».
function hrFolderTitle(name) {
  const raw = String(name ?? "").replace(/\s*\(авто\)\s*$/, "").replace(/\s+/g, " ").trim();
  const auto = raw.match(/^Новая вакансия (\d+)$/);
  if (auto) return "Новая вакансия · форма …" + auto[1].slice(-4);
  const cleaned = raw.replace(/\([^)]*\)/g, " ").replace(/[\s-]*\bcopy\b/gi, "").replace(/\s+/g, " ").trim();
  const parts = cleaned.split(/\s*\|\s*|\s+[—–]\s+/).map((part) => part.trim()).filter(Boolean);
  const keep = parts.filter((part) => {
    const key = hrKey(part);
    return !hrGenericPart.test(key.replace(/\s+20\d\d$/, "")) && !hrDatePart.test(key);
  });
  return (keep.length ? keep : parts).slice(0, 2).join(" · ") || raw || "Без названия";
}
function hrFolderIcon(title) {
  const key = hrKey(title);
  if (/haydovchi|водител|driver|kuryer|курьер/.test(key)) return "🚗";
  if (/sotuv|продаж|sales|agent|агент|b2b|представител/.test(key)) return "💼";
  if (/admin|администр/.test(key)) return "🗂";
  if (/mobilograf|montaj|video|монтаж/.test(key)) return "🎬";
  if (/brend|brand|face/.test(key)) return "⭐";
  return "📁";
}
// Этапы найма = полки внутри папки. Во вкладке «Вакансии Facebook» этап хранится в «Holat» по-узбекски.
const hrStages = ["new", "contacted", "interview", "hired", "rejected"];
const hrShelfTitles = { new: "Новые", contacted: "Связались", interview: "Собеседование", hired: "Приняты", rejected: "Отказ" };
const hrHolat = { new: "Yangi", contacted: "Bog‘lanildi", interview: "Suhbat", hired: "Qabul qilindi", rejected: "Rad etildi" };
function hrStageFromHolat(value) {
  const key = hrKey(value);
  if (/^(boglan|связал|contacted)/.test(key)) return "contacted";
  if (/^(suhbat|собесед|interview)/.test(key)) return "interview";
  if (/^(qabul|принят|hired)/.test(key)) return "hired";
  if (/^(rad|отказ|rejected)/.test(key)) return "rejected";
  return "new";
}
// Ответы Meta: ключ — текст вопроса, значение — вида «yo‘q,_faqat_tushdan_keyin». Здесь им даны короткие подписи
// и правила «подходит / уточнить / не подходит» (test — по ключу с начала, good / warn / bad — по ответу, всё через hrKey).
// verdict: false — ответ не влияет на общий вывод. Вопрос без правила показывается как есть.
const hrQuestionRules = [
  // Агент по продажам с личным авто
  { test: /^shartlarni tushundingizmi/, label: "Условия понятны", good: /^ha\b/, bad: /^yoq\b/ },
  { test: /^shaxsiy avtomobil/, label: "Своё авто", good: /^ha\b|oilam/, bad: /^yoq\b/ },
  { test: /^rus til/, label: "Русский язык", good: /erkin|ortacha|yaxshi/, bad: /olmayman|bilmayman/ },
  { test: /^sotuv yoki mijoz/, label: "Опыт продаж", good: /yil/, warn: /yoq/ },
  { test: /^belgilangan oyliksiz|faqat foizga/, label: "Работа только за %", good: /^ha\b/, warn: /avval/, bad: /^yoq\b/ },
  { test: /^dushanbadan shanbagacha toliq kun/, label: "Полный день, пн–сб", good: /^ha\b/, bad: /^yoq\b/ },
  { test: /^(necha yosh|yoshingiz)/, label: "Возраст", good: /^(21|26|31|41)\s*[–-]/, bad: /^18\s*[–-]|^51/ }, // подходит 21–50 (решение владельца, 26.11.2026)
  { test: /^avtomobilingiz.*(marka|rusum|model)/, label: "Авто (марка)" },
  { test: /^avtomobilingiz.*yoqilg/, label: "Топливо" },
  // Администратор Qirg‘uli
  { test: /^dushanbadan shanbagacha soat/, label: "График пн–сб 10–18", good: /^ha\b/, warn: /tushdan keyin/, bad: /^yoq\b/ },
  { test: /^hozir .*(oqiysiz|talaba)/, label: "Учится сейчас", good: /^yoq\b/, warn: /^ha\b/ },
  { test: /^(kirguli|qirguli|kirgili)/, label: "Живёт в Qirg‘uli или может ездить", good: /^ha\b/, bad: /^yoq\b/ },
  // Мобилограф
  { test: /^fargona .*toliq ishlay/, label: "Полный день в Qirg‘uli", good: /^ha\b/, bad: /^yoq\b/ },
  { test: /^mobilograf sifatida/, label: "Опыт мобилографа", good: /^ha\b/ },
  { test: /^yangi vazifalarga/, label: "Готов учиться", good: /^ha\b/, bad: /^yoq\b/ },
  // Сайт вакансии
  { test: /^city$/, label: "Город" },
  { test: /^license$/, label: "Права B", good: /^yes$/, bad: /^no$/ },
  { test: /^car$/, label: "Своё авто", good: /^yes$/, bad: /^no$/ },
  { test: /^fuel$/, label: "Топливо" },
  { test: /^schedule$/, label: "График", good: /^yes$/, warn: /^discuss$/, bad: /^no$/ },
  { test: /^total score$/, label: "Тест, баллов из 5" },
  { test: /^answer \d+ /, label: (full) => full.replace(/^answer \d+ /i, ""), good: /(^|— )(верно|togri)$/, bad: /неверно|notogri/, verdict: false }
];
// Вопрос новой кампании без своего правила: «…olasizmi? / tayyormisiz? / bormi? / rozimisiz?» — «ha» подходит,
// «yo‘q» нет (про опыт — «уточнить»). Подпись остаётся текстом вопроса.
function hrGenericRule(key) {
  if (!/(olasizmi|tayyormisiz|bormi|rozimisiz|bilasizmi)\??$/.test(key)) return null;
  return /tajriba/.test(key) ? { good: /^ha\b/, warn: /^yoq\b/ } : { good: /^ha\b/, bad: /^yoq\b/ };
}
// Служебные поля и контакты (они уже в шапке карточки) в анкете не показываем.
const hrHiddenKeys = /^(full name|name|first name|phone|phone number|telefon|ism|source|consent|submitted at|language|total max|communication max|flexibility max|communication score|flexibility score)$/;
const hrValueLabels = { yes: "Да", no: "Нет", discuss: "Обсудить" };
function hrValueText(value) {
  const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
  if (hrValueLabels[text]) return hrValueLabels[text];
  const clean = text.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : "";
}
function hrLabelText(key) {
  const clean = String(key ?? "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}
function hrTone(rule, value) {
  const text = hrKey(value);
  if (!rule) return "";
  if (rule.warn && rule.warn.test(text)) return "warn";
  if (rule.bad && rule.bad.test(text)) return "bad";
  if (rule.good && rule.good.test(text)) return "good";
  return "";
}
function hrAnswers(c) {
  const rows = [];
  for (const [key, raw] of Object.entries(c?.answers || {})) {
    const normalized = hrKey(key);
    if (hrHiddenKeys.test(normalized) || raw == null || (typeof raw === "object" && !Array.isArray(raw))) continue;
    const value = hrValueText(raw);
    if (!value) continue;
    const rule = hrQuestionRules.find((item) => item.test.test(normalized)) || hrGenericRule(normalized);
    const full = hrLabelText(key);
    const label = rule?.label ? (typeof rule.label === "function" ? hrLabelText(rule.label(full)) : rule.label) : full;
    rows.push({ label: label.length > 70 ? label.slice(0, 68).trimEnd() + "…" : label, full, value, tone: hrTone(rule, raw), verdict: rule?.verdict !== false });
  }
  // Ранние анкеты администратора (Make): ответы лежат в колонках, meta_answers пустой.
  if (!rows.length && c?.legacy) {
    [["Живёт в Qirg‘uli или может ездить", c.legacy.kirgili_answer, { good: /^ha\b/, bad: /^yoq\b/ }], ["Учится сейчас", c.legacy.study_answer], ["Удобное время", c.legacy.availability]]
      .forEach(([label, raw, rule]) => {
        const value = hrValueText(raw);
        if (value) rows.push({ label, full: label, value, tone: hrTone(rule, raw), verdict: true });
      });
  }
  return rows;
}
function hrVerdict(rows) {
  const counted = rows.filter((row) => row.verdict !== false);
  if (counted.some((row) => row.tone === "bad")) return { tone: "bad", mark: "✕", text: "Не проходит фильтр" };
  if (counted.some((row) => row.tone === "warn")) return { tone: "warn", mark: "?", text: "Уточнить на звонке" };
  if (counted.some((row) => row.tone === "good")) return { tone: "good", mark: "✓", text: "Подходит по анкете" };
  return null;
}
const hrMark = (tone) => (tone === "good" ? "✓" : tone === "bad" ? "✕" : tone === "warn" ? "?" : "");
function hrVerdictBadge(verdict) {
  return verdict ? '<span class="hr-verdict ' + verdict.tone + '"><i aria-hidden="true">' + verdict.mark + '</i><span>' + verdict.text + "</span></span>" : "";
}
function hrChip(row) {
  const mark = hrMark(row.tone);
  return '<span class="hr-chip ' + (row.tone || "neutral") + '" title="' + escapeHtml(row.full + ": " + row.value) + '"><span class="hr-chip-label">' + escapeHtml(row.label) +
    '</span><b>' + (mark ? '<i aria-hidden="true">' + mark + "</i>" : "") + "<span>" + escapeHtml(row.value) + "</span></b></span>";
}
// Заявка с сайта hr.superayiq.uz: функция hr-test пишет form_id «hr-site:…» и результат «Тест сайта».
// Кандидат из лид-формы, который потом прошёл тест на сайте, тоже считается заявкой с сайта: в его карточке уже тест.
const hrSiteTestKey = hrKey("Тест сайта");
function hrIsSite(c) {
  return String(c.raw?.values?.form_id || "").startsWith("hr-site:") || Object.keys(c.answers || {}).some((key) => hrKey(key) === hrSiteTestKey);
}
// Кандидат в одном виде для обоих источников. rows и verdict считаются один раз: ответы анкеты не меняются.
// Прошедшие тест на сайте — своя папка рядом с папкой лид-формы той же вакансии (просьба владельца 2026-12-01).
function hrCandidate(base) {
  const c = { search: null, ...base };
  c.site = hrIsSite(c);
  c.folderKey = (c.site ? "site:" : "") + hrKey(c.folderTitle);
  c.rows = hrAnswers(c);
  c.verdict = hrVerdict(c.rows);
  return c;
}
function hrFromLead(lead) {
  const title = (hrVacancies[lead.meta_form_id] || hrOtherVacancy).title;
  return hrCandidate({
    uid: "m:" + lead.meta_lead_id, source: "meta", raw: lead, name: lead.full_name || "", phone: lead.phone || "",
    date: lead.meta_created_at || lead.received_at, stage: statuses[lead.pipeline_status] ? lead.pipeline_status : "new",
    note: lead.crm_note || "", formName: title, folderTitle: title, answers: lead.meta_answers || {}, legacy: lead
  });
}
function hrFromRecord(record) {
  const values = record.values || {};
  let answers = {};
  try {
    const parsed = JSON.parse(values["Ответы формы"] || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) answers = parsed;
  } catch { /* ответы не в JSON — карточка покажется без них */ }
  const formName = String(values["Вакансия"] || "").replace(/\s*\(авто\)\s*$/, "").trim() || "Без названия";
  return hrCandidate({
    uid: "c:" + record.id, source: "fb", raw: record, name: String(values["Имя"] || ""), phone: String(values["Телефон"] || ""),
    date: record.created_at, stage: hrStageFromHolat(values.Holat), note: String(values["Заметка"] || ""),
    formName, folderTitle: hrFolderTitle(formName), answers, legacy: null
  });
}
function hrSearchText(c) {
  if (c.search == null) c.search = [c.name, c.phone, c.note, c.folderTitle, c.formName, ...c.rows.map((row) => row.value)].join(" ").toLowerCase();
  return c.search;
}
// Папки по свежести последней заявки; название папки — по самой свежей заявке.
function hrFolders(list) {
  const map = new Map();
  for (const c of list) {
    let folder = map.get(c.folderKey);
    if (!folder) { folder = { key: c.folderKey, title: c.folderTitle, site: c.site, items: [], forms: [], last: -1 }; map.set(c.folderKey, folder); }
    folder.items.push(c);
    if (!folder.forms.includes(c.formName)) folder.forms.push(c.formName);
    const time = Date.parse(c.date) || 0;
    if (time > folder.last) { folder.last = time; folder.title = c.folderTitle; }
  }
  for (const folder of map.values()) folder.icon = hrFolderIcon(folder.title);
  return [...map.values()].sort((a, b) => b.last - a.last);
}
function hrCandidateCard(c, withStage = true) {
  const chips = c.rows.slice(0, 5).map(hrChip).join("") + (c.rows.length > 5 ? '<span class="hr-chip more">+' + (c.rows.length - 5) + "</span>" : "");
  const phone = c.phone ? escapeHtml(c.phone) : "<span>Телефон не указан</span>";
  const note = c.note.trim() ? '<span class="hr-card-note"><i aria-hidden="true">✎</i><span>Есть заметка</span></span>' : "";
  const verdict = hrVerdictBadge(c.verdict) + hrCallBadge(c);
  return '<button type="button" class="lead-card hr-card lead-open" data-uid="' + escapeHtml(c.uid) + '"><span class="lead-card-top"><span class="mini-avatar">' +
    escapeHtml(initials(c.name)) + '</span><span class="lead-card-info"><span class="lead-card-name">' +
    (c.name ? escapeHtml(c.name) : "<span>Без имени</span>") + '</span><span class="lead-card-secondary hr-card-meta"><span>' + phone +
    '</span><span aria-hidden="true">·</span><span>' + escapeHtml(dateText(c.date)) + "</span></span></span>" +
    (withStage ? statusPill(c.stage) : "") + "</span>" + (chips ? '<span class="hr-card-chips">' + chips + "</span>" : "") +
    (verdict || note ? '<span class="hr-card-foot">' + verdict + note + "</span>" : "") + "</button>";
}
// Пометка папки и кандидата «Тест на сайте»: название папки то же, что у лид-формы, отличает их эта пометка.
const hrSiteBadge = (site) => (site ? '<span class="hr-site-badge"><i aria-hidden="true">🌐</i><span>Тест на сайте</span></span>' : "");
function hrFolderTile(folder) {
  const fresh = folder.items.filter((c) => c.stage === "new").length;
  return '<button type="button" class="hr-folder' + (folder.site ? " is-site" : "") + '" data-folder="' + escapeHtml(folder.key) + '"><span class="hr-folder-icon" aria-hidden="true">' + folder.icon +
    '</span><span class="hr-folder-body"><span class="hr-folder-title">' + escapeHtml(folder.title) + "</span>" + hrSiteBadge(folder.site) + '<span class="hr-folder-stats">' +
    '<span class="hr-folder-new' + (fresh ? "" : " is-zero") + '"><span>Новые</span><b>' + fresh + "</b></span>" +
    '<span class="hr-folder-total"><span>Всего</span><b>' + folder.items.length + "</b></span></span>" +
    '<span class="hr-folder-date"><span>Последняя заявка</span><b>' + escapeHtml(dateText(folder.last > 0 ? folder.last : null)) + "</b></span></span></button>";
}
function hrFolderView(folder, query) {
  const matches = folder.items.filter((c) => !query || hrSearchText(c).includes(query));
  const counts = { all: matches.length, good: 0, warn: 0, bad: 0 };
  matches.forEach((c) => { if (c.verdict) counts[c.verdict.tone]++; });
  const verdict = state.hrVerdict !== "all" && counts[state.hrVerdict] ? state.hrVerdict : "all";
  const shown = matches.filter((c) => verdict === "all" || c.verdict?.tone === verdict);
  const filters = [["all", "Все"], ["good", "Подходят"], ["warn", "Уточнить"], ["bad", "Не подходят"]]
    .filter(([key]) => key === "all" || counts[key] > 0)
    .map(([key, label]) => '<button type="button" class="hr-verdict-chip ' + key + (verdict === key ? " is-active" : "") + '" data-verdict="' + key + '" aria-pressed="' + (verdict === key) +
      '"><span>' + label + "</span><b>" + counts[key] + "</b></button>").join("");
  const shelves = hrStages.map((stage) => {
    const items = shown.filter((c) => c.stage === stage);
    if (!items.length) return '<div class="hr-shelf is-empty"><span class="hr-shelf-name">' + hrShelfTitles[stage] + '</span><b class="hr-shelf-count">0</b></div>';
    return '<details class="hr-shelf" data-stage="' + stage + '"' + (state.hrClosedShelves.has(stage) ? "" : " open") + '><summary class="hr-shelf-title"><span class="hr-shelf-name">' +
      hrShelfTitles[stage] + '</span><b class="hr-shelf-count">' + items.length + '</b></summary><div class="lead-list">' + items.map((c) => hrCandidateCard(c, false)).join("") + "</div></details>";
  }).join("");
  // В папке сайта вместо форм Ads Manager — адрес сайта: форма «… | hr.superayiq.uz» — это не форма Meta.
  const forms = folder.site ? [] : folder.forms.filter((name) => name && name !== folder.title && !/^Новая вакансия \d+$/.test(name));
  return '<div class="hr-folder-head"><button type="button" class="button secondary hr-back" data-hr-back>← Все папки</button>' +
    '<div class="hr-folder-heading"><span class="hr-folder-icon" aria-hidden="true">' + folder.icon + '</span><div class="hr-folder-heading-text"><h2>' + escapeHtml(folder.title) + "</h2>" + hrSiteBadge(folder.site) +
    (folder.site ? '<p class="hr-folder-forms"><span>Сайт</span><b>hr.superayiq.uz</b></p>' : "") +
    (forms.length ? '<p class="hr-folder-forms"><span>' + (forms.length > 1 ? "Формы в Ads Manager" : "Форма в Ads Manager") + "</span>" + forms.map((name) => "<b>" + escapeHtml(name) + "</b>").join("") + "</p>" : "") +
    "</div></div></div>" + (counts.all > 1 && filters ? '<div class="hr-verdict-filter" role="group" aria-label="Оценка анкеты">' + filters + "</div>" : "") +
    (shown.length ? '<div class="hr-shelves">' + shelves + "</div>" : '<div class="empty-state"><span class="empty-icon">◎</span><b>Никого не нашли</b><p class="subtle">Измените поиск.</p></div>');
}
function hrSearchView(folders, query) {
  return folders.map((folder) => ({ folder, items: folder.items.filter((c) => hrSearchText(c).includes(query)) })).filter((group) => group.items.length)
    .map(({ folder, items }) => '<section class="hr-group"><h2 class="hr-group-title"><span class="hr-group-icon" aria-hidden="true">' + folder.icon + "</span><span>" +
      escapeHtml(folder.title) + "</span>" + hrSiteBadge(folder.site) + '<span class="hr-group-count">' + items.length + '</span></h2><div class="lead-list">' + items.map((c) => hrCandidateCard(c)).join("") + "</div></section>").join("");
}
function openHrFolder(key) {
  state.hrFolder = key;
  state.hrVerdict = "all";
  try { localStorage.setItem("crm.hrFolder.v1", key); } catch { /* память браузера недоступна */ }
  $("leadSearch").value = "";
  renderLeads();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function orderCard(order, index, compact) {
  const signed = order.status === "signed";
  if (compact) {
    return '<button class="mini-row order-open" data-order-index="' + index + '"><span class="mini-avatar">▤</span><span class="mini-main"><b>' +
      escapeHtml(order.business_name || "Buyurtma") + '</b><small>' + escapeHtml(order.order_number || "") + " · " + money(order.total_amount) +
      '</small></span><span class="status ' + (signed ? "hired" : "interview") + '">' + (signed ? "Imzolangan" : "Kutilmoqda") + "</span></button>";
  }
  return '<button class="order-card order-open" data-order-index="' + index + '"><span class="order-card-top"><span class="mini-avatar">▤</span><span class="order-card-info"><span class="order-card-name">' +
    escapeHtml(order.business_name || "Buyurtma") + '</span><span class="order-card-secondary">' + escapeHtml(order.owner_name || "") +
    " · " + escapeHtml(order.order_number || "") + '</span></span><span class="status ' + (signed ? "hired" : "interview") + '">' +
    (signed ? "Imzolangan" : "Kutilmoqda") + '</span></span><span class="order-card-foot"><span class="order-amount">' +
    money(order.total_amount) + '</span><span class="order-card-secondary">' + escapeHtml(dateText(order.created_at)) + "</span></span></button>";
}
function renderHome() {
  // В меню у «Вакансий» — сколько кандидатов ещё на полке «Новые».
  $("leadCountNav").textContent = state.manager ? String(state.candidates.filter((c) => c.stage === "new").length) : "";
  $("showCountNav").textContent = String(state.shows.length);
  document.querySelectorAll('[data-view="hr"],[data-view="dashboard"]').forEach((item) => item.classList.toggle("hidden", !state.manager));
}
// Раздел «Вакансии»: без поиска — папки; в папке — полки по этапам; поиск без открытой папки — по всем папкам.
function renderLeads() {
  const list = $("leadList");
  if (!state.manager || !state.leadAccess) {
    // Пока заявки грузятся, показываем «Загрузка…», а не ошибку.
    const loading = state.manager && !state.leadsLoaded;
    $("leadsNotice").textContent = loading ? "" : state.manager ? "Не удалось загрузить заявки. Обновите страницу." : "Вакансии доступны только руководителю.";
    $("leadsNotice").classList.toggle("hidden", loading);
    list.innerHTML = loading ? '<div class="loading-row">Загрузка…</div>' : "";
    $("leadEmpty").classList.add("hidden");
    return;
  }
  $("leadsNotice").textContent = state.leadsWarning;
  $("leadsNotice").classList.toggle("hidden", !state.leadsWarning);
  const query = $("leadSearch").value.trim().toLowerCase();
  const folders = hrFolders(state.candidates);
  const folder = state.hrFolder ? folders.find((item) => item.key === state.hrFolder) : null;
  if (state.hrFolder && !folder && state.candidates.length) state.hrFolder = "";
  const html = folder ? hrFolderView(folder, query) : query ? hrSearchView(folders, query) : folders.length ? '<div class="hr-folders">' + folders.map(hrFolderTile).join("") + "</div>" : "";
  list.classList.toggle("is-folder", Boolean(folder));
  list.innerHTML = html;
  $("leadEmpty").classList.toggle("hidden", Boolean(html));
  list.querySelectorAll("[data-folder]").forEach((button) => { button.onclick = () => openHrFolder(button.dataset.folder); });
  list.querySelectorAll("[data-hr-back]").forEach((button) => { button.onclick = () => openHrFolder(""); });
  list.querySelectorAll("[data-verdict]").forEach((button) => { button.onclick = () => { state.hrVerdict = button.dataset.verdict; renderLeads(); }; });
  list.querySelectorAll("details.hr-shelf").forEach((shelf) => shelf.addEventListener("toggle", () => {
    if (shelf.open) state.hrClosedShelves.delete(shelf.dataset.stage); else state.hrClosedShelves.add(shelf.dataset.stage);
  }));
  bindOpenButtons();
}
function renderOrders() {
  const query = $("orderSearch").value.trim().toLowerCase();
  const rows = state.orders.filter((order) => [order.business_name, order.owner_name, order.order_number].join(" ").toLowerCase().includes(query));
  $("orderList").innerHTML = rows.map((order) => orderCard(order, state.orders.indexOf(order), false)).join("");
  $("orderEmpty").classList.toggle("hidden", rows.length > 0);
  bindOpenButtons();
}
const promoDate = (row) => row.published_at || row.created_at;
const isFargonaTezkorPromo = (row) => [row.blogger?.username, row.blogger?.display_name, row.blogger?.instagram_url].some((value) => String(value || "").toLowerCase().replace(/^@/, "").replace(/[^a-z0-9]+/g, " ").trim().includes("fargona tezkor"));
function sourcePromoCard(row) {
  const business = row.business || {}, blogger = row.blogger || {};
  const phone = String(business.phone || "").trim();
  return '<article class="source-record-card"><div class="source-record-header"><div><span class="source-record-kicker">БИЗНЕС</span><h3>' + escapeHtml(business.name || "Бизнес") + '</h3><p class="source-record-meta">' + escapeHtml(business.city || "Ферганская область") + (row.published_at ? ' · ' + escapeHtml(dateText(row.published_at)) : "") + '</p></div><div class="source-record-actions">' + '<a class="button primary" href="' + escapeHtml(row.permalink) + '" target="_blank" rel="noopener">Публикация ↗</a></div></div><div class="source-record-fields">' + (phone ? '<div class="source-record-field"><span>Телефон</span><a href="' + escapeHtml(phoneHref(phone)) + '">' + escapeHtml(phone) + '</a></div>' : '<div class="source-record-field"><span>Телефон</span><b class="muted-value">Не указан</b></div>') + '<div class="source-record-field"><span>Источник</span><b>' + escapeHtml(blogger.display_name || blogger.username || "Блогер") + '</b></div></div>' + (row.evidence ? '<div class="source-record-evidence"><span>ПОЧЕМУ СЧИТАЕМ РЕКЛАМОЙ</span><p>' + escapeHtml(row.evidence) + '</p></div>' : "") + '</article>';
}
function customSourceRecordCard(record, fields) {
  const entries = (fields || []).map((field) => [field.name, String(record.values?.[field.name] || "").trim()]).filter(([, value]) => value);
  const findEntry = (pattern) => entries.find(([name]) => pattern.test(name));
  const value = (pattern) => findEntry(pattern)?.[1] || "";
  const business = value(/бизнес|business|korxona/i) || "Бизнес";
  const phone = value(/телефон|phone|telefon/i);
  const instagram = value(/instagram|профиль/i);
  const city = value(/город|район|city|shahar/i);
  const publication = value(/ссылка.*(публикац|пост)|publication|permalink|post link/i);
  const date = value(/дата.*(публикац|пост)|publish.*date/i);
  const evidence = value(/подтверж|основан.*реклам|evidence|доказ/i);
  const consumed = new Set([business, phone, instagram, city, publication, date, evidence].filter(Boolean));
  const extras = entries.filter(([, item]) => !consumed.has(item)).map(([label, item]) => '<div class="source-record-field"><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(item) + '</b></div>').join("");
  const profileAction = /^https?:\/\//i.test(instagram) ? '<a class="button secondary" href="' + escapeHtml(instagram) + '" target="_blank" rel="noopener">Instagram бизнеса ↗</a>' : "";
  const postAction = /^https?:\/\//i.test(publication) ? '<a class="button primary" href="' + escapeHtml(publication) + '" target="_blank" rel="noopener">Публикация ↗</a>' : "";
  return '<article class="source-record-card"><div class="source-record-header"><div><span class="source-record-kicker">БИЗНЕС</span><h3>' + escapeHtml(business) + '</h3><p class="source-record-meta">' + [city, date ? dateText(date) : ""].filter(Boolean).map(escapeHtml).join(" · ") + '</p></div><div class="source-record-actions">' + profileAction + postAction + '</div></div><div class="source-record-fields">' + (phone ? '<div class="source-record-field"><span>Телефон</span><a href="' + escapeHtml(phoneHref(phone)) + '">' + escapeHtml(phone) + '</a></div>' : '<div class="source-record-field"><span>Телефон</span><b class="muted-value">Не указан</b></div>') + (instagram && !profileAction ? '<div class="source-record-field"><span>Instagram бизнеса</span><b>' + escapeHtml(instagram) + '</b></div>' : "") + (extras ? extras : "") + '</div>' + (evidence ? '<div class="source-record-evidence"><span>ПОЧЕМУ СЧИТАЕМ РЕКЛАМОЙ</span><p>' + escapeHtml(evidence) + '</p></div>' : "") + '</article>';
}
function promoCard(row) { return sourcePromoCard(row); }
function promoSourceGroup(name, rows) {
  const profileUrl = rows[0]?.blogger?.instagram_url || "";
  return '<section class="promo-source-group"><div class="promo-source-heading"><div><p class="eyebrow">ИСТОЧНИК</p><h2>' + escapeHtml(name) + ' <span class="autopilot-count">' + rows.length + '</span></h2></div>' + (profileUrl ? '<a class="button secondary" href="' + escapeHtml(profileUrl) + '" target="_blank" rel="noopener">Профиль источника ↗</a>' : "") + '</div><div class="crm-list">' + rows.map(promoCard).join("") + '</div></section>';
}
function renderPromos() {
  const query = $("promoSearch").value.trim().toLowerCase(), sevenDays = Date.now() - 7 * 86400000;
  const rows = state.promos.filter((row) => {
    if (isFargonaTezkorPromo(row)) return false;
    const matchesPeriod = $("promoPeriod").value === "all" || (row.published_at && new Date(row.published_at).getTime() >= sevenDays);
    const haystack = [row.business?.name, row.business?.phone, row.business?.city, row.blogger?.display_name, row.blogger?.username, row.permalink, row.evidence].join(" ").toLowerCase();
    return matchesPeriod && (!query || haystack.includes(query));
  });
  const groups = new Map();
  rows.forEach((row) => {
    const name = row.blogger?.display_name || row.blogger?.username || "Источник не указан", key = row.blogger?.id || String(name).toLowerCase();
    if (!groups.has(key)) groups.set(key, { name, rows: [] });
    groups.get(key).rows.push(row);
  });
  $("promoList").innerHTML = [...groups.values()].map((group) => promoSourceGroup(group.name, group.rows)).join("");
  $("promoEmpty").classList.toggle("hidden", rows.length > 0);
  document.querySelectorAll(".promo-review").forEach((select) => select.onchange = async () => {
    const result = await db.from("promo_observations").update({ review_status: select.value }).eq("id", select.dataset.id);
    if (result.error) { toast("Не удалось сохранить проверку"); return; }
    const row = state.promos.find((item) => item.id === select.dataset.id); if (row) row.review_status = select.value;
  });
}
const showStatusLabels = { new: "Новая", reviewed: "Просмотрена", casting: "Кастинг", chosen: "Выбрана", rejected: "Отказ" };
function renderShows() {
  const query = $("showSearch").value.trim().toLowerCase();
  const category = $("showCategory").value;
  const status = $("showStatus").value;
  const rows = state.shows.filter((row) => (category === "all" || row.category === category) && (status === "all" || row.status === status) && [row.full_name, row.phone, row.city].join(" ").toLowerCase().includes(query));
  $("showList").innerHTML = rows.map((row) => '<article class="crm-card"><div class="crm-card-main"><div class="crm-card-title"><b>' + escapeHtml(row.full_name) + '</b><span class="status ' + (row.status === "chosen" ? "hired" : row.status === "rejected" ? "rejected" : "interview") + '">' + escapeHtml(showStatusLabels[row.status] || "Новая") + '</span></div><p>' + (row.category === "brand_face" ? "Бренд-фейс" : "Мобилограф") + ' · ' + escapeHtml(row.city) + '</p><p class="crm-card-meta">' + escapeHtml(row.phone) + ' · ' + escapeHtml(dateText(row.application_date)) + (row.portfolio_url ? ' · <a href="' + escapeHtml(row.portfolio_url) + '" target="_blank" rel="noopener">Портфолио ↗</a>' : "") + '</p></div><div class="crm-card-actions"><a class="button secondary" href="' + escapeHtml(phoneHref(row.phone)) + '">☎ Позвонить</a><select class="filter-select show-stage" data-id="' + escapeHtml(row.id) + '">' + Object.entries(showStatusLabels).map(([key, label]) => '<option value="' + key + '" ' + (row.status === key ? "selected" : "") + '>' + label + '</option>').join("") + '</select></div></article>').join("");
  $("showEmpty").classList.toggle("hidden", rows.length > 0);
  document.querySelectorAll(".show-stage").forEach((select) => select.onchange = async () => {
    const result = await db.from("show_applications").update({ status: select.value }).eq("id", select.dataset.id);
    if (result.error) { toast("Не удалось сохранить этап"); return; }
    const item = state.shows.find((candidate) => candidate.id === select.dataset.id); if (item) item.status = select.value;
    renderShows();
  });
}
async function loadCoreSections() {
  const [manager, role] = await Promise.all([db.rpc("crm_is_manager"), db.rpc("crm_user_role")]);
  state.manager = !manager.error && manager.data === true;
  state.crmRole = !role.error && typeof role.data === "string" ? role.data : null;
  state.leadAccess = state.manager;
  const [promos, shows, tabs, runs] = await Promise.all([
    db.from("promo_observations").select("*,blogger:bloggers(*),business:local_businesses(*)").order("published_at", { ascending: false }).limit(300),
    db.from("show_applications").select("*").order("application_date", { ascending: false }).limit(300),
    db.from("custom_tabs").select("*").order("created_at", { ascending: true }),
    db.from("research_runs").select("started_at,finished_at,status,found_count,message").order("started_at", { ascending: false }).limit(1).maybeSingle()
  ]);
  if (!promos.error) { state.promos = promos.data || []; $("researchStatus").textContent = "Раз в две недели проведите ресерч в Chrome и загрузите сюда Excel за последние 7 дней. CRM не использует Meta API."; }
  else { state.promos = []; $("researchStatus").textContent = "Нужно применить миграцию CRM, чтобы включить этот раздел."; }
  if (!shows.error) state.shows = shows.data || [];
  else { state.shows = []; $("showList").innerHTML = '<div class="loading-row">Примените миграцию CRM в Supabase, чтобы включить заявки шоу.</div>'; }
  if (!tabs.error) {
    state.tabs = tabs.data || [];
    if (state.crmRole && !state.tabs.some((tab) => tab.name === excelLeadsTabName)) {
      const seeded = await db.from("custom_tabs").insert({
        name: excelLeadsTabName,
        icon: "⇧",
        fields: [{ name: "Имя", type: "text" }, { name: "Телефон", type: "phone" }],
        viewer_roles: ["owner", "manager", "admin"],
        editor_roles: ["owner", "manager", "admin"]
      }).select("*").single();
      if (!seeded.error && seeded.data) state.tabs.push(seeded.data);
    }
  } else state.tabs = [];
  // Google-сотрудник видит только отмеченные владельцем разделы: «Лиды и ученики», «Вакансии», «Другие вкладки».
  if (isGoogleStaff()) state.tabs = state.tabs.filter((tab) => tab.name === excelLeadsTabName ? canSection("leads") : isVacancyTab(tab) ? canSection("vacancies") : canSection("tabs"));
  if (!runs.error && runs.data) {
    const next = new Date(new Date(runs.data.started_at).getTime() + 14 * 86400000);
    $("researchLastRun").textContent = "Последняя загрузка: " + dateText(runs.data.started_at) + " · найдено строк: " + runs.data.found_count + " · следующий ресерч: " + dateText(next);
  } else $("researchLastRun").textContent = "Excel ещё не загружали · периодичность: раз в 2 недели";
  renderHome(); renderPromos(); renderShows(); renderCustomTabs(); applySectionNav();
  restoreLastView();
  if (canPage("hr")) {
    // Кандидаты из обоих источников: вкладка «Вакансии Facebook» (прямой вебхук Meta) и meta_admin_leads (Make, сайт).
    const vacancyTab = state.tabs.find(isVacancyTab);
    const [leads, records, calls] = await Promise.all([
      db.from("meta_admin_leads").select("meta_lead_id,meta_form_id,full_name,phone,kirgili_answer,study_answer,availability,meta_answers,meta_created_at,received_at,pipeline_status,crm_note").order("received_at", { ascending: false }).limit(300),
      vacancyTab ? db.from("custom_records").select("id,values,created_at").eq("tab_id", vacancyTab.id).order("created_at", { ascending: false }).limit(1000) : Promise.resolve({ data: [], error: null }),
      db.from("hr_calls").select(hrCallColumns).order("created_at", { ascending: false }).limit(3000)
    ]);
    state.hrCalls = hrCallsByCandidate(calls.error ? [] : calls.data || []);
    state.leadAccess = !leads.error || !records.error;
    state.leadsLoaded = true;
    state.leads = leads.data || [];
    state.vacancyRecords = records.data || [];
    state.candidates = [...state.leads.map(hrFromLead), ...state.vacancyRecords.map(hrFromRecord)]
      .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
    state.leadsWarning = leads.error || records.error ? "Часть заявок не загрузилась. Обновите страницу." : "";
    renderLeads();
    renderHome();
  } else { state.leads = []; state.candidates = []; renderHome(); }
}
function bindOpenButtons() {
  document.querySelectorAll(".lead-open").forEach((button) => {
    button.onclick = () => openLead(state.candidates.find((c) => c.uid === button.dataset.uid));
  });
  document.querySelectorAll(".order-open").forEach((button) => {
    button.onclick = () => openOrder(state.orders[Number(button.dataset.orderIndex)]);
  });
}
async function loadData() {
  $("promoList").innerHTML = '<div class="loading-row">Загрузка…</div>';
  $("showList").innerHTML = '<div class="loading-row">Загрузка…</div>';
  await loadCoreSections();
}
function openLead(c) {
  if (!c) return;
  state.selectedLead = c;
  const rows = c.rows;
  $("leadDialogName").textContent = c.name || "Без имени";
  $("leadDialogVacancy").innerHTML = '<span aria-hidden="true">' + hrFolderIcon(c.folderTitle) + "</span><span>" + escapeHtml(c.folderTitle) + "</span>" + hrSiteBadge(c.site);
  $("leadDelete").classList.toggle("hidden", c.source !== "fb");
  const answers = rows.map((row) => {
    const mark = hrMark(row.tone);
    return '<div class="hr-answer ' + (row.tone || "neutral") + '"><span class="hr-answer-q" title="' + escapeHtml(row.full) + '">' + escapeHtml(row.label) +
      '</span><b class="hr-answer-a">' + (mark ? '<i aria-hidden="true">' + mark + "</i>" : "") + "<span>" + escapeHtml(row.value) + "</span></b></div>";
  }).join("");
  // «… | hr.superayiq.uz» — вакансия сайта, а не форма Ads Manager; у кандидата из лид-формы, прошедшего тест, форма своя.
  const siteForm = String(c.raw?.values?.form_id || "").startsWith("hr-site:");
  const showForm = !siteForm && c.formName && c.formName !== c.folderTitle && !/^Новая вакансия \d+$/.test(c.formName);
  $("leadDialogInfo").innerHTML = '<div class="hr-dialog-summary">' + hrVerdictBadge(c.verdict) + '<span class="hr-dialog-date"><span>Заявка</span> ' +
    escapeHtml(dateText(c.date)) + "</span></div>" + detailRow("Телефон", c.phone) + (showForm ? detailRow("Форма в Ads Manager", c.formName) : "") +
    '<h3 class="hr-dialog-section">Звонки</h3>' + hrCallHistory(c) +
    '<h3 class="hr-dialog-section">Ответы анкеты</h3><div class="hr-answers">' + (answers || '<p class="subtle">Ответов нет</p>') + "</div>";
  $("leadStatus").value = c.stage;
  const upcoming = hrUpcomingInterview(c);
  const interviewAt = $("leadInterviewAt");
  interviewAt.value = interviewAt.dataset.was = upcoming ? tashkentInputValue(new Date(upcoming.next_at)) : "";
  interviewAt.min = tashkentInputValue(new Date());
  $("leadNote").value = c.note;
  const call = $("leadCall");
  if (c.phone) {
    call.href = phoneHref(c.phone);
    call.classList.remove("hidden");
  } else call.classList.add("hidden");
  const telegram = $("leadTelegram");
  const telegramUrl = telegramHref(c.phone);
  if (telegramUrl) {
    telegram.href = telegramUrl;
    telegram.classList.remove("hidden");
  } else telegram.classList.add("hidden");
  showMessage("leadDialogMessage", "", "");
  if (!$("leadDialog").open) $("leadDialog").showModal(); // после записи звонка карточка перерисовывается открытой
}
// Дата собеседования прямо в карточке (просьба владельца 2026-12-01: «поговорил по телефону — а даты нет»).
// Поле видно при любом этапе (сначала оно появлялось только при «Собеседовании», и владелец его не нашёл);
// выбор времени сам ставит этап «Собеседование». Время пишется звонком «Пригласили на собеседование» (hr_calls),
// как из «Записать звонок», поэтому встреча уходит в Google Календарь владельца (функция gcal-sync).
// Ближайшее собеседование — как в gcal-sync: идём от последнего звонка, отказного вида или «Принят» — собеседования нет.
// Этап «Отказ» у записи вкладки снимает событие (gcal-sync), поэтому у такого кандидата поле пустое;
// у старого пути (meta_admin_leads) отказ событие не снимает.
function hrUpcomingInterview(c) {
  if (c.stage === "rejected" && c.source !== "meta") return null;
  for (const call of hrCallsOf(c)) {
    if (call.result === "interview" && call.next_at) return Date.parse(call.next_at) > Date.now() - 2 * 3600000 ? call : null;
    if (["refused", "not_fit", "wrong_number", "no_show", "hired"].includes(call.result)) return null;
  }
  return null;
}
function hrInterviewPicked() {
  const at = $("leadInterviewAt");
  if (at.value && at.value !== at.dataset.was) $("leadStatus").value = "interview";
  showMessage("leadDialogMessage", "", "");
}
$("leadInterviewAt").addEventListener("input", hrInterviewPicked);
$("leadInterviewAt").addEventListener("change", hrInterviewPicked);
// Новое время сохраняется только с этапом «Собеседование»: при другом этапе поле возвращает уже назначенное.
$("leadStatus").addEventListener("change", () => {
  const at = $("leadInterviewAt");
  if ($("leadStatus").value !== "interview" || !at.value) at.value = at.dataset.was || "";
  showMessage("leadDialogMessage", "", "");
});
// Этап и заметка пишутся туда, откуда пришёл кандидат: meta_admin_leads или запись вкладки «Вакансии Facebook»
// (этап — в «Holat» по-узбекски, заметка — в «Заметка»).
$("saveLead").onclick = async () => {
  const c = state.selectedLead;
  if (!c) return;
  const stage = hrStages.includes($("leadStatus").value) ? $("leadStatus").value : "new";
  const note = $("leadNote").value.trim();
  // Новое время собеседования — только если его указали и оно отличается от уже назначенного.
  let interviewAt = "";
  if (stage === "interview") {
    const raw = $("leadInterviewAt").value;
    const picked = raw ? new Date(raw + ":00+05:00").toISOString() : "";
    const upcoming = hrUpcomingInterview(c);
    // Дата обязательна, только когда этап меняют на «Собеседование»: у прошедшего собеседования заметку сохраняют без неё.
    if (!picked && !upcoming && c.stage !== "interview") { showMessage("leadDialogMessage", "Укажите дату и время собеседования.", "error"); $("leadInterviewAt").focus(); return; }
    if (picked && (!upcoming || Date.parse(upcoming.next_at) !== Date.parse(picked))) {
      if (Date.parse(picked) < Date.now() + 30000) { showMessage("leadDialogMessage", "Время должно быть в будущем.", "error"); return; }
      interviewAt = picked;
    }
  }
  const button = $("saveLead");
  button.disabled = true;
  button.textContent = "Сохранение…";
  if (interviewAt) {
    const inserted = await db.from("hr_calls").insert({
      candidate: c.uid, result: "interview", stage: "interview", next_at: interviewAt, reasons: [], note: null,
      created_by_name: String(excelLeadEditedBy()).slice(0, 120),
    }).select(hrCallColumns).single();
    if (inserted.error || !inserted.data) {
      showMessage("leadDialogMessage", "Не удалось сохранить время собеседования. Проверьте права доступа.", "error");
      button.disabled = false;
      button.textContent = "Сохранить";
      return;
    }
    if (!(state.hrCalls instanceof Map)) state.hrCalls = new Map();
    state.hrCalls.set(c.uid, [inserted.data, ...hrCallsOf(c)]);
  }
  let saved = false;
  if (c.source === "meta") {
    const update = await db.from("meta_admin_leads").update({ pipeline_status: stage, crm_note: note })
      .eq("meta_lead_id", c.raw.meta_lead_id).select("meta_lead_id,pipeline_status,crm_note").maybeSingle();
    if (!update.error && update.data) { Object.assign(c.raw, update.data); saved = true; }
  } else {
    const values = { ...(c.raw.values || {}), Holat: hrHolat[stage] };
    if (note) values["Заметка"] = note; else delete values["Заметка"];
    const update = await db.from("custom_records").update({ values, updated_at: new Date().toISOString() })
      .eq("id", c.raw.id).select("id,values").maybeSingle();
    if (!update.error && update.data) { c.raw.values = update.data.values; saved = true; }
  }
  if (!saved) {
    showMessage("leadDialogMessage", "Не удалось сохранить. Попробуйте ещё раз.", "error");
  } else {
    c.stage = stage; c.note = note; c.search = null;
    $("leadDialog").close();
    renderHome(); renderLeads();
    toast(interviewAt ? "Собеседование назначено" : "Кандидат сохранён");
  }
  button.disabled = false;
  button.textContent = "Сохранить";
};
// «Удалить» кандидата (просьба владельца 2026-12-01). Удаляется запись вкладки «Вакансии Facebook»: триггер сначала
// копирует её в архив базы (deleted_custom_records). Кандидатов старого пути (meta_admin_leads) клиент удалить не может —
// у них кнопки нет. Если тот же телефон снова пройдёт тест, hr-test посчитает это повтором и карточку не создаст.
$("leadDelete").onclick = async () => {
  const c = state.selectedLead;
  if (!c || c.source !== "fb") return;
  const question = "Удалить кандидата из CRM? Копия останется в архиве базы.";
  if (!window.confirm(state.language === "uz" ? uzText(question) : question)) return;
  const button = $("leadDelete");
  button.disabled = true;
  const { data, error } = await db.from("custom_records").delete().eq("id", c.raw.id).select("id").maybeSingle();
  button.disabled = false;
  if (error || !data) { showMessage("leadDialogMessage", "Не удалось удалить. Проверьте права доступа.", "error"); return; }
  state.candidates = state.candidates.filter((item) => item.uid !== c.uid);
  state.vacancyRecords = state.vacancyRecords.filter((record) => record.id !== c.raw.id);
  state.selectedLead = null;
  $("leadDialog").close();
  renderHome(); renderLeads();
  toast("Кандидат удалён");
};
// ---------- «Вакансии»: запись звонка кандидату (решение владельца 2026-11-30) ----------
// Как «Записать звонок» у лидов: результат, нужные по нему поля и заметка. Звонок пишется в hr_calls (журнал), этап
// кандидата — туда же, где он хранится и раньше: meta_admin_leads или запись вкладки «Вакансии Facebook».
const hrCallColumns = "id,candidate,result,stage,next_at,reasons,note,created_by_name,created_at";
const hrCallResults = {
  no_answer: { label: "Не ответил" },
  callback: { label: "Перезвонить", stage: "contacted" },
  interview: { label: "Пригласили на собеседование", stage: "interview" },
  no_show: { label: "Не пришёл на собеседование", stage: "contacted" },
  hired: { label: "Принят на работу", stage: "hired" },
  not_fit: { label: "Не подходит", stage: "rejected" },
  refused: { label: "Отказался", stage: "rejected" },
  wrong_number: { label: "Неверный номер", stage: "rejected" },
};
const hrNotFitReasons = ["Нет опыта", "Не подходит график", "Далеко живёт", "Не прошёл собеседование", "Другое"];
const hrRefusalReasons = ["Зарплата", "График", "Далеко", "Нашёл другую работу", "Не интересно", "Другое"];
function hrCallsByCandidate(rows) {
  const map = new Map();
  for (const row of rows) { if (!map.has(row.candidate)) map.set(row.candidate, []); map.get(row.candidate).push(row); }
  return map;
}
function hrCallsOf(c) { return state.hrCalls instanceof Map ? state.hrCalls.get(c.uid) || [] : []; }
// На карточке — последний звонок и время следующего шага (перезвон, собеседование, выход на работу).
function hrCallBadge(c) {
  const last = hrCallsOf(c)[0];
  if (!last) return "";
  const when = last.next_at ? '<b>' + escapeHtml(callbackTimeText(last.next_at)) + "</b>" : "";
  return '<span class="hr-card-call is-' + escapeHtml(last.result.replace("_", "-")) + '"><i aria-hidden="true">☎</i><span>' + escapeHtml(hrCallResults[last.result]?.label || last.result) + "</span>" + when + "</span>";
}
function hrCallHistory(c) {
  const calls = hrCallsOf(c);
  if (!calls.length) return '<p class="subtle hr-calls-empty">Звонков ещё не было.</p>';
  return '<div class="hr-calls">' + calls.slice(0, 20).map((call) => {
    const details = [(call.reasons || []).join(", "), call.note].filter(Boolean);
    return '<div class="hr-call"><span class="hr-call-when">' + escapeHtml(callbackTimeText(call.created_at)) + '</span><span class="hr-call-body"><b class="is-' + escapeHtml(call.result.replace("_", "-")) + '"><span>' +
      escapeHtml(hrCallResults[call.result]?.label || call.result) + "</span>" + (call.next_at ? " · " + escapeHtml(callbackTimeText(call.next_at)) : "") + "</b>" +
      details.map((text) => "<small>" + escapeHtml(text) + "</small>").join("") + (call.created_by_name ? '<small class="hr-call-by">' + escapeHtml(call.created_by_name) + "</small>" : "") + "</span></div>";
  }).join("") + "</div>";
}
// Этап — в источник кандидата. Заметку не трогаем: у звонка своя заметка в журнале.
async function hrSaveStage(c, stage) {
  if (c.stage === stage) return true;
  if (c.source === "meta") {
    const update = await db.from("meta_admin_leads").update({ pipeline_status: stage })
      .eq("meta_lead_id", c.raw.meta_lead_id).select("meta_lead_id,pipeline_status,crm_note").maybeSingle();
    if (update.error || !update.data) return false;
    Object.assign(c.raw, update.data);
  } else {
    const values = { ...(c.raw.values || {}), Holat: hrHolat[stage] };
    const update = await db.from("custom_records").update({ values, updated_at: new Date().toISOString() })
      .eq("id", c.raw.id).select("id,values").maybeSingle();
    if (update.error || !update.data) return false;
    c.raw.values = update.data.values;
  }
  c.stage = stage; c.search = null;
  return true;
}
function openHrCallDialog(c) {
  if (!c) return;
  const shell = leadDialogShell("hrCallDialog", "Записать звонок", { "Имя": c.name, "Телефон": c.phone }, "Сохранить");
  const { body, save, say, finish, setBusy, section } = shell;
  const calls = hrCallsOf(c);
  let misses = 0;
  for (const call of calls) { if (call.result !== "no_answer") break; misses++; }
  const attempt = misses + 1;
  const pick = { result: "", when: "", reasons: [], note: "" };
  const toIso = (value) => (value ? new Date(value + ":00+05:00").toISOString() : "");
  const dateField = (value) => { const node = document.createElement("input"); node.type = "datetime-local"; node.className = "script-input"; node.value = value; node.min = tashkentInputValue(new Date()); return node; };
  const whenBlock = (parent, title, presets) => {
    const field = dateField(pick.when);
    field.addEventListener("input", () => { pick.when = field.value; say(""); });
    const label = dashboardEl("label", "callback-calendar"); label.append(dashboardEl("span", "", title), field);
    parent.appendChild(label);
    if (!presets) return;
    const row = dashboardEl("div", "callback-presets");
    [["Через 3 часа", () => new Date(Date.now() + 3 * 3600000)], ["Завтра 10:00", () => tashkentDayAt(1, 10)], ["Завтра 15:00", () => tashkentDayAt(1, 15)], ["Послезавтра 10:00", () => tashkentDayAt(2, 10)]].forEach(([text, make]) => {
      const button = dashboardEl("button", "", text); button.type = "button";
      button.onclick = () => { pick.when = tashkentInputValue(make()); field.value = pick.when; say(""); };
      row.appendChild(button);
    });
    parent.appendChild(row);
  };
  const resultButton = (code) => {
    const button = dashboardEl("button", "call-result is-" + code.replace("_", "-"), hrCallResults[code].label);
    button.type = "button";
    button.onclick = () => {
      Object.assign(pick, { result: code, when: "", reasons: [] });
      if (code === "no_answer") pick.when = tashkentInputValue(autoCallbackTime(attempt === 1 ? "soon" : "tomorrow"));
      render();
    };
    return button;
  };
  function render() {
    body.textContent = "";
    say("");
    save.classList.toggle("hidden", !pick.result);
    if (!pick.result) {
      if (c.stage === "interview") {
        const visit = section("Собеседование");
        const grid = dashboardEl("div", "call-results");
        ["hired", "not_fit", "no_show"].forEach((code) => grid.appendChild(resultButton(code)));
        visit.appendChild(grid);
      }
      const main = section("Чем закончился звонок?");
      const grid = dashboardEl("div", "call-results");
      // У кандидата на собеседовании «Принят» и «Не подходит» уже стоят выше — здесь их не повторяем.
      (c.stage === "interview" ? ["no_answer", "callback", "interview", "refused", "wrong_number"] : ["no_answer", "callback", "interview", "hired", "not_fit", "refused", "wrong_number"])
        .forEach((code) => grid.appendChild(resultButton(code)));
      main.appendChild(grid);
      return;
    }
    const chosen = dashboardEl("div", "call-chosen");
    const change = dashboardEl("button", "call-change", "Изменить"); change.type = "button";
    change.onclick = () => { Object.assign(pick, { result: "", when: "", reasons: [] }); render(); };
    chosen.append(dashboardEl("span", "", "Результат"), dashboardEl("b", "", hrCallResults[pick.result].label), change);
    body.appendChild(chosen);
    const box = section("");
    if (pick.result === "no_answer") {
      box.appendChild(dashboardEl("p", "call-info", "Попытка " + attempt + ". CRM поставила время следующего звонка — его можно изменить или стереть."));
      whenBlock(box, "Когда перезвонить", true);
    } else if (pick.result === "callback" || pick.result === "no_show") whenBlock(box, "Когда перезвонить", true);
    else if (pick.result === "interview") whenBlock(box, "Дата и время собеседования", false);
    else if (pick.result === "hired") whenBlock(box, "Когда выходит на работу (необязательно)", false);
    else if (pick.result === "not_fit" || pick.result === "refused") {
      box.appendChild(dashboardEl("h3", "", pick.result === "not_fit" ? "Почему не подходит" : "Почему отказался"));
      box.appendChild(choiceChips(pick.result === "not_fit" ? hrNotFitReasons : hrRefusalReasons, { multi: true, value: pick.reasons, onChange: (value) => { pick.reasons = value; say(""); } }).el);
    }
    const stage = hrCallResults[pick.result].stage;
    if (stage && stage !== c.stage) {
      const move = dashboardEl("p", "call-info");
      move.append(dashboardEl("span", "", "Новая полка"), ": ", dashboardEl("b", "", hrShelfTitles[stage]));
      box.appendChild(move);
    }
    const note = document.createElement("textarea");
    note.className = "script-input script-textarea"; note.rows = 2; note.maxLength = 600; note.value = pick.note; note.placeholder = "Заметка (необязательно)";
    note.addEventListener("input", () => { pick.note = note.value.trim(); });
    section("").appendChild(note);
  }
  save.onclick = async () => {
    if (!pick.result) return;
    const needsWhen = pick.result === "callback" || pick.result === "no_show" || pick.result === "interview";
    const next = toIso(pick.when);
    if (needsWhen && !next) { say(pick.result === "interview" ? "Укажите дату и время собеседования." : "Укажите, когда перезвонить."); return; }
    if (next && pick.result !== "hired" && Date.parse(next) < Date.now() + 30000) { say("Время должно быть в будущем."); return; }
    if ((pick.result === "not_fit" || pick.result === "refused") && !pick.reasons.length) { say("Выберите причину."); return; }
    const stage = hrCallResults[pick.result].stage || c.stage;
    setBusy(true);
    const inserted = await db.from("hr_calls").insert({
      candidate: c.uid, result: pick.result, stage, next_at: next || null, reasons: pick.reasons.slice(), note: pick.note || null,
      created_by_name: String(excelLeadEditedBy()).slice(0, 120),
    }).select(hrCallColumns).single();
    if (inserted.error || !inserted.data) { setBusy(false); say("Не удалось сохранить звонок. Проверьте права доступа."); return; }
    if (!(state.hrCalls instanceof Map)) state.hrCalls = new Map();
    state.hrCalls.set(c.uid, [inserted.data, ...hrCallsOf(c)]);
    const staged = await hrSaveStage(c, stage);
    finish();
    renderHome(); renderLeads();
    if ($("leadDialog").open && state.selectedLead === c) openLead(c);
    toast(staged ? "Звонок записан" : "Звонок записан, но этап не сохранился — поменяйте его вручную");
  };
  render();
  shell.dialog.showModal();
}
$("leadCallResult").onclick = () => openHrCallDialog(state.selectedLead);
function openOrder(order) {
  if (!order) return;
  state.selectedOrder = order;
  $("orderDetailTitle").textContent = order.business_name || "Buyurtma";
  $("orderDetailInfo").innerHTML =
    detailRow("Buyurtma raqami", order.order_number) +
    detailRow("Rahbar", order.owner_name) +
    detailRow("Biznes", order.business_name) +
    detailRow("Telefon", order.phone) +
    (order.stir ? detailRow("STIR", order.stir) : "") +
    detailRow("Paket", order.package_name) +
    detailRow("Xizmat", order.details) +
    detailRow("Kelishilgan summa", money(order.total_amount)) +
    detailRow("Oldindan to‘langan", money(order.paid_amount)) +
    detailRow("Qolgan summa", money(Number(order.total_amount) - Number(order.paid_amount))) +
    detailRow("To‘lov grafigi", order.payment_schedule || "Alohida kelishiladi") +
    detailRow("Topshirish muddati", order.delivery_deadline || "Alohida kelishiladi") +
    detailRow("Holati", order.status === "signed" ? "Imzolangan" : "Imzo kutilmoqda");
  $("orderDetailDialog").showModal();
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
async function hashToken(token) {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(buffer)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function ownerUrl(token) {
  return location.href.split("#")[0] + "#owner=" + encodeURIComponent(token);
}
$("orderForm").onsubmit = async (event) => {
  event.preventDefault();
  const button = $("createOrder");
  const fields = {
    owner_name: $("orderOwner").value.trim(),
    business_name: $("orderBusiness").value.trim(),
    phone: $("orderPhone").value.trim(),
    stir: $("orderStir").value.trim(),
    package_name: $("orderPackage").value.trim(),
    details: $("orderDetails").value.trim(),
    total_amount: Number($("orderTotal").value || 0),
    paid_amount: Number($("orderPaid").value || 0),
    payment_schedule: $("orderSchedule").value.trim(),
    delivery_deadline: $("orderDeadline").value.trim()
  };
  if (fields.paid_amount > fields.total_amount) {
    showMessage("orderFormMessage", "Oldindan to‘lov jami summadan oshmasligi kerak.", "error");
    return;
  }
  button.disabled = true;
  button.textContent = "Saqlanmoqda…";
  const token = randomToken();
  const orderNumber = "ZKD-" + new Date().toISOString().slice(0, 10).replaceAll("-", "") + "-" + crypto.randomUUID().slice(0, 4).toUpperCase();
  const result = await db.from("orders").insert({
    ...fields, coordinator_id: state.user.id, order_number: orderNumber, owner_token_hash: await hashToken(token)
  }).select("id").single();
  if (result.error) {
    showMessage("orderFormMessage", "Buyurtma saqlanmadi. Tekshiring va qayta urinib ko‘ring.", "error");
    button.disabled = false; button.textContent = "Saqlash va havola olish";
    return;
  }
  $("orderDialog").close();
  await loadData();
  const link = ownerUrl(token);
  $("shareUrl").textContent = link;
  $("copyShare").onclick = async () => {
    try { await navigator.clipboard.writeText(link); toast("Havola nusxalandi"); }
    catch { $("shareUrl").focus(); toast("Havolani bosib nusxalang"); }
  };
  $("whatsappShare").href = "https://wa.me/?text=" + encodeURIComponent("Buyurtmani ko‘rib chiqish va imzolash havolasi: " + link);
  $("shareDialog").showModal();
  button.disabled = false; button.textContent = "Saqlash va havola olish";
  $("orderForm").reset();
  $("orderPackage").value = "Duo Start"; $("orderPaid").value = "0";
};
$("printOrder").onclick = () => window.print();
document.querySelectorAll("[data-new-order]").forEach((button) => button.onclick = () => {
  showMessage("orderFormMessage", "", "");
  $("orderDialog").showModal();
});
document.querySelectorAll("[data-view]").forEach((button) => button.onclick = () => setPage(button.dataset.view));
document.querySelectorAll("[data-close]").forEach((button) => button.onclick = () => $(button.dataset.close).close());
$("leadSearch").addEventListener("input", renderLeads);
$("refreshLeads").onclick = loadData;
$("promoSearch").addEventListener("input", renderPromos);
$("promoPeriod").addEventListener("change", renderPromos);
$("showSearch").addEventListener("input", renderShows);
$("showCategory").addEventListener("change", renderShows);
$("showStatus").addEventListener("change", renderShows);
$("refreshPromos").onclick = loadData;
$("uploadExcelButton").onclick = () => $("excelFile").click();
$("uploadAutopilotExcel").onclick = () => $("excelFile").click();
$("downloadAutopilotTemplate").onclick = () => $("downloadExcelTemplate").click();
$("excelFile").onchange = async (event) => {
  const file = event.target.files?.[0]; if (!file) return;
  showMessage("excelImportMessage", "Читаю первый лист Excel…", "");
  try {
    if (!window.XLSX) throw new Error("Не загрузился модуль чтения Excel. Обновите страницу и попробуйте снова.");
    if (file.size > 5 * 1024 * 1024) throw new Error("Размер файла больше 5 МБ. Разделите таблицу на несколько файлов.");
    const workbook = XLSX.read(await file.arrayBuffer(), { cellDates: true });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: true });
    if (matrix.length < 2) throw new Error("В файле нет строк с данными.");
    const normalize = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, " ").trim();
    const aliases = {
      business: ["бизнес", "название бизнеса", "business", "business name", "biznes", "korxona"],
      phone: ["телефон", "телефон бизнеса", "phone", "business phone", "telefon", "telefon raqami"],
      phone_source: ["источник телефона", "phone source", "telefon manbasi"],
      city: ["город", "город район", "город район область", "city", "city area", "shahar", "shahar tuman"],
      blogger: ["блогер", "профиль блогера", "blogger", "blogger profile", "bloger", "instagram блогер"],
      permalink: ["ссылка на пост", "ссылка публикации", "ссылка на публикацию", "post link", "post url", "permalink", "post havolasi"],
      published_at: ["дата публикации", "дата поста", "publish date", "published at", "e lon sanasi"],
      evidence: ["основание рекламы", "что подтверждает рекламу", "evidence", "ad evidence", "reklama asosi"]
    };
    const header = matrix[0].map(normalize);
    const columns = Object.fromEntries(Object.entries(aliases).map(([key, names]) => [key, header.findIndex((name) => names.includes(name))]));
    for (const key of ["business", "blogger", "permalink"]) if (columns[key] < 0) throw new Error("Не найдена обязательная колонка: " + ({ business: "Бизнес", blogger: "Блогер (профиль Instagram)", permalink: "Ссылка на пост" })[key] + ". Скачайте шаблон CRM и используйте его заголовки.");
    const rows = matrix.slice(1).map((cells, index) => {
      const value = (key) => columns[key] < 0 ? "" : cells[columns[key]];
      return { row: index + 2, business: String(value("business") || "").trim(), phone: String(value("phone") || "").trim(), phone_source: String(value("phone_source") || "").trim(), city: String(value("city") || "").trim(), blogger: String(value("blogger") || "").trim(), permalink: String(value("permalink") || "").trim(), published_at: value("published_at"), evidence: String(value("evidence") || "").trim() };
    }).filter((row) => row.business || row.blogger || row.permalink);
    if (rows.length > 300) throw new Error("В файле больше 300 строк данных. Разделите его на несколько частей.");
    let added = 0, updated = 0, skipped = 0; const issues = [];
    const asDate = (value) => {
      if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
      if (typeof value === "number" && window.XLSX.SSF?.parse_date_code) { const d = XLSX.SSF.parse_date_code(value); if (d) return new Date(Date.UTC(d.y, d.m - 1, d.d)).toISOString(); }
      const raw = String(value || "").trim(); if (!raw) return null;
      const match = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
      const date = match ? new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1]))) : new Date(raw);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    };
    for (const row of rows) {
      try {
        if (!row.business || !row.blogger || !row.permalink) throw new Error("нет бизнеса, профиля блогера или ссылки поста");
        const publishedAt = asDate(row.published_at);
        if (!publishedAt) throw new Error("укажите дату публикации в Excel");
        const publishedMs = new Date(publishedAt).getTime();
        if (publishedMs < Date.now() - 7 * 86400000 || publishedMs > Date.now() + 86400000) throw new Error("публикация вне выбранного периода последних 7 дней");
        const profile = /^https?:\/\//i.test(row.blogger) ? new URL(row.blogger) : new URL("https://www.instagram.com/" + row.blogger.replace(/^@/, "").replace(/^\//, "") + "/");
        if (!/(^|\.)instagram\.com$/i.test(profile.hostname)) throw new Error("профиль блогера должен быть ссылкой Instagram или @username");
        const username = profile.pathname.split("/").filter(Boolean)[0];
        if (!username || ["p", "reel", "reels", "stories", "explore"].includes(username.toLowerCase())) throw new Error("нужна ссылка профиля блогера");
        const postUrl = new URL(row.permalink);
        if (!/(^|\.)instagram\.com$/i.test(postUrl.hostname) || !/\/(p|reel|reels|tv)\//i.test(postUrl.pathname)) throw new Error("ссылка должна вести на пост, Reels или видео Instagram");
        const blogger = await db.from("bloggers").upsert({ instagram_url: "https://www.instagram.com/" + username + "/", username, display_name: row.blogger }, { onConflict: "instagram_url" }).select("id").single();
        if (blogger.error) throw blogger.error;
        const businessLookup = await db.from("local_businesses").select("id,phone,city,contact_source").ilike("name", row.business).limit(1).maybeSingle();
        if (businessLookup.error) throw businessLookup.error;
        const business = businessLookup.data
          ? await db.from("local_businesses").update({ phone: row.phone || businessLookup.data.phone, city: row.city || businessLookup.data.city, contact_source: row.phone_source || businessLookup.data.contact_source }).eq("id", businessLookup.data.id).select("id").single()
          : await db.from("local_businesses").insert({ name: row.business, phone: row.phone || null, city: row.city || "Ферганская область", contact_source: row.phone_source || null }).select("id").single();
        if (business.error) throw business.error;
        const existing = await db.from("promo_observations").select("id").eq("permalink", postUrl.toString()).maybeSingle();
        if (existing.error) throw existing.error;
        const values = { blogger_id: blogger.data.id, business_id: business.data.id, permalink: postUrl.toString(), published_at: publishedAt, evidence: row.evidence || null, last_seen_at: new Date().toISOString() };
        const saved = existing.data ? await db.from("promo_observations").update(values).eq("id", existing.data.id) : await db.from("promo_observations").insert(values);
        if (saved.error) throw saved.error;
        if (existing.data) updated++; else added++;
      } catch (error) { skipped++; issues.push("Строка " + row.row + ": " + (error.message || "ошибка импорта")); }
    }
    await db.from("research_runs").insert({ finished_at: new Date().toISOString(), status: "complete", found_count: added + updated, message: file.name + " · добавлено " + added + ", обновлено " + updated + ", пропущено " + skipped });
    await loadData();
    const summary = "Excel обработан: добавлено " + added + ", обновлено " + updated + ", пропущено " + skipped + ". Профили и публикации находятся в разделе «Блогеры», сгруппированные по источнику." + (issues.length ? " Подробности: " + issues.slice(0, 4).join("; ") : "") + " Исходный файл не сохранялся.";
    showMessage("excelImportMessage", summary, skipped ? "error" : "success");
     showMessage("autopilotImportMessage", summary, skipped ? "error" : "success");
  } catch (error) { showMessage("excelImportMessage", error.message || "Не удалось прочитать Excel.", "error"); showMessage("autopilotImportMessage", error.message || "Не удалось прочитать Excel.", "error"); }
  finally { event.target.value = ""; }
};
$("downloadExcelTemplate").onclick = () => {
  if (!window.XLSX) { toast("Модуль Excel пока недоступен"); return; }
  const headers = ["Бизнес", "Телефон бизнеса", "Источник телефона", "Город/район", "Блогер (профиль Instagram)", "Ссылка на пост", "Дата публикации", "Основание рекламы"];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers]), "Реклама Instagram");
  XLSX.writeFile(workbook, "CRM_Instagram_шаблон.xlsx");
};
$("addPromo").onclick = () => { $("promoDate").value = new Date().toISOString().slice(0, 10); showMessage("promoFormMessage", "", ""); $("promoDialog").showModal(); };
$("addShow").onclick = () => { showMessage("showFormMessage", "", ""); $("showDialog").showModal(); };
$("newCustomTab").onclick = () => { showMessage("customTabMessage", "", ""); $("customTabDialog").showModal(); };
// ---------- Приложение B2B (с 2026-12-10) ----------
// Раздел «Приложение B2B» (только владельцу): рабочая панель бота @superayiqb2b_bot прямо в CRM, во фрейме. Функция
// crm-b2b-link по входу в CRM отдаёт адрес приложения с подписанным входом Telegram, вход действует 12 часов.
// На широком экране приложение само показывает вид для компьютера: меню сверху, карточки в колонки.
const b2b = { url: "", until: 0, pending: null, gen: 0 }; // gen растёт при выходе: ответ, пришедший после выхода, не используется
const B2B_SPARE_MS = 30 * 60 * 1000; // новый вход берём за полчаса до конца старого, чтобы он не кончился посреди работы
const b2bFresh = (until) => Date.now() < until - B2B_SPARE_MS;
function b2bLink(renew) {
  if (renew) b2b.url = "";
  if (b2b.url && b2bFresh(b2b.until)) return Promise.resolve(b2b.url);
  if (!b2b.pending) {
    const gen = b2b.gen;
    const pending = (async () => {
      const token = (await db.auth.getSession()).data?.session?.access_token;
      if (!token) throw new Error("no_session");
      const response = await fetch(config.url + "/functions/v1/crm-b2b-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: config.publishableKey, Authorization: "Bearer " + token },
        body: JSON.stringify({ lang: state.language === "ru" ? "ru" : "uz" }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.url) throw new Error(result.error || "http_" + response.status);
      if (gen !== b2b.gen) throw new Error("signed_out");
      b2b.url = result.url;
      b2b.until = Date.parse(result.expires_at) || Date.now() + 12 * 3600 * 1000;
      return b2b.url;
    })().finally(() => { if (b2b.pending === pending) b2b.pending = null; });
    b2b.pending = pending;
  }
  return b2b.pending;
}
// Новый адрес отличается от прежнего только фрагментом (#tgWebAppData=…), а смена фрагмента не перезагружает страницу
// во фрейме. Поэтому к адресу добавляется ?crm=<время>: так приложение каждый раз загружается заново и берёт новый вход.
function b2bFrameUrl(url) {
  const at = url.indexOf("#");
  const base = at < 0 ? url : url.slice(0, at);
  return base + (base.includes("?") ? "&" : "?") + "crm=" + Date.now() + (at < 0 ? "" : url.slice(at));
}
async function renderB2bPage(reload, renew) {
  const frame = $("b2bFrame"), status = $("b2bStatus");
  // приложение уже открыто, и вход ещё действует: не перезагружаем, чтобы не сбить место в нём
  if (!reload && !frame.hidden && b2bFresh(Number(frame.dataset.until) || 0)) return;
  status.classList.remove("is-error");
  status.textContent = "Открываю приложение B2B…";
  status.hidden = false;
  const gen = b2b.gen;
  try {
    const url = await b2bLink(renew);
    if (gen !== b2b.gen) return;
    frame.dataset.until = String(b2b.until);
    frame.hidden = false;
    frame.src = b2bFrameUrl(url);
  } catch (error) {
    if (gen !== b2b.gen) return;
    frame.hidden = true;
    frame.removeAttribute("src");
    status.classList.add("is-error");
    status.textContent = "Не удалось открыть приложение B2B. Нажмите «Обновить»";
    console.warn("B2B app link failed:", error?.message || error);
  }
}
// Выход из CRM страницу не перезагружает, поэтому вход владельца в приложение B2B убираем сами: и адрес, и фрейм.
function b2bReset() {
  b2b.gen += 1; b2b.url = ""; b2b.until = 0; b2b.pending = null;
  const frame = $("b2bFrame");
  frame.hidden = true;
  frame.removeAttribute("src");
  delete frame.dataset.until;
  $("testFrame").removeAttribute("src"); // заодно закрываем раздел «Тест»: в нём мог быть включён микрофон
  document.body.classList.remove("b2b-max");
}
// Вернулись на вкладку CRM, а вход в приложении скоро кончится (вкладку оставили на ночь) — открываем его с новым входом.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && $("b2bPage").classList.contains("active")) renderB2bPage(false);
});
$("b2bFrame").addEventListener("load", () => { if ($("b2bFrame").getAttribute("src")) $("b2bStatus").hidden = true; });
$("b2bReload").onclick = () => renderB2bPage(true, false);
// «На весь экран»: полноэкранный режим браузера, а где браузер его не даёт — приложение на всё окно, «✕» сворачивает.
const b2bMaximize = (on) => document.body.classList.toggle("b2b-max", on);
function frameFullscreen(frame) {
  if (frame.hidden) return;
  const full = frame.requestFullscreen || frame.webkitRequestFullscreen;
  if (!full || (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) === false) { b2bMaximize(true); return; }
  // некоторые встроенные браузеры на запрос не отвечают ни «да», ни «нет» — тогда через секунду растягиваем на окно
  const fallback = setTimeout(() => { if (!document.fullscreenElement && !document.webkitFullscreenElement) b2bMaximize(true); }, 1200);
  const refused = () => { clearTimeout(fallback); b2bMaximize(true); };
  try { Promise.resolve(full.call(frame)).catch(refused); } catch { refused(); }
}
$("b2bFull").onclick = () => frameFullscreen($("b2bFrame"));
document.addEventListener("fullscreenchange", () => { if (document.fullscreenElement) b2bMaximize(false); });
$("b2bMin").onclick = () => b2bMaximize(false);
document.addEventListener("keydown", (event) => { if (event.key === "Escape") b2bMaximize(false); });
// Внутри фрейма telegram-web-app.js шлёт странице свои события Telegram. «web_app_close» — кнопка «Yopish» на экране
// ошибки приложения (например, вход устарел): берём новый вход и загружаем приложение снова.
window.addEventListener("message", (event) => {
  const frame = $("b2bFrame");
  if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
  let data = event.data;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { return; } }
  if (data?.eventType === "web_app_close") renderB2bPage(true, true);
});
// Раздел «Тест» (только владельцу): экраны родителя, ученика и учителя рядом. Сама страница — test/index.html: настоящие
// страницы ботов на выдуманных данных, без сервера и без входа в CRM. Подробно — «Раздел «Тест»» в CLAUDE.md.
function renderTestPage(reload) {
  const frame = $("testFrame"), url = "./test/?v=5&lang=" + (state.language === "ru" ? "ru" : "uz");
  if (reload && frame.getAttribute("src") === url) frame.contentWindow.location.reload();
  else if (frame.getAttribute("src") !== url) frame.src = url;
}
$("testReload").onclick = () => renderTestPage(true);
$("testFull").onclick = () => frameFullscreen($("testFrame"));
$("testMin").onclick = () => b2bMaximize(false);
function closeMobileMore() {
  $("mobileMoreSheet").classList.add("hidden");
  $("mobileMore").setAttribute("aria-expanded", "false");
}
$("mobileMore").onclick = () => {
  const sheet = $("mobileMoreSheet");
  if (!sheet.classList.contains("hidden")) { closeMobileMore(); return; }
  sheet.innerHTML = "";
  document.querySelectorAll(".side-nav .nav-item:not(#newCustomTab):not(.hidden)").forEach((source) => {
    const item = document.createElement("button");
    item.type = "button"; item.className = "mobile-more-item" + (source.classList.contains("active") ? " active" : ""); item.setAttribute("role", "menuitem");
    const icon = source.querySelector(".nav-icon"), label = source.querySelector(":scope > .nav-custom-label") || [...source.children].find((node) => !node.classList.contains("nav-icon") && !node.classList.contains("nav-count"));
    item.innerHTML = '<span>' + escapeHtml(icon?.textContent || "▤") + '</span><b>' + escapeHtml(label?.textContent || source.textContent.trim()) + '</b>';
    item.onclick = () => { closeMobileMore(); source.click(); };
    sheet.appendChild(item);
  });
  sheet.classList.remove("hidden");
  $("mobileMore").setAttribute("aria-expanded", "true");
};
document.addEventListener("click", (event) => {
  if (!event.target.closest("#mobileMore, #mobileMoreSheet")) closeMobileMore();
});
$("newCustomTabMobile").onclick = () => { showMessage("customTabMessage", "", ""); $("customTabDialog").showModal(); };
$("promoForm").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.submitter; button.disabled = true;
  try {
    const bloggerInput = $("promoBlogger").value.trim();
    const username = bloggerInput.replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/^@/, "").replace(/\/$/, "").split(/[/?#]/)[0];
    const instagramUrl = "https://www.instagram.com/" + username + "/";
    let blogger = await db.from("bloggers").upsert({ instagram_url: instagramUrl, username, display_name: bloggerInput }, { onConflict: "instagram_url" }).select("id").single();
    if (blogger.error) throw blogger.error;
    const businessName = $("promoBusiness").value.trim();
    let foundBusiness = await db.from("local_businesses").select("id,phone,city,contact_source").ilike("name", businessName).limit(1).maybeSingle();
    let business;
    if (!foundBusiness.error && foundBusiness.data) {
      business = await db.from("local_businesses").update({ phone: $("promoPhone").value.trim() || foundBusiness.data.phone, city: $("promoCity").value.trim() || foundBusiness.data.city, contact_source: $("promoPhoneSource").value.trim() || foundBusiness.data.contact_source }).eq("id", foundBusiness.data.id).select("id").single();
    } else {
      business = await db.from("local_businesses").insert({ name: businessName, phone: $("promoPhone").value.trim() || null, city: $("promoCity").value.trim() || null, contact_source: $("promoPhoneSource").value.trim() || null }).select("id").single();
    }
    if (business.error) throw business.error;
    const permalink = $("promoLink").value.trim();
    const existing = await db.from("promo_observations").select("id").eq("permalink", permalink).maybeSingle();
    if (existing.error) throw existing.error;
    const values = { blogger_id: blogger.data.id, business_id: business.data.id, permalink, published_at: $("promoDate").value || null, evidence: $("promoEvidence").value.trim() || null, last_seen_at: new Date().toISOString() };
    const result = existing.data
      ? await db.from("promo_observations").update(values).eq("id", existing.data.id)
      : await db.from("promo_observations").insert(values);
    if (result.error) throw result.error;
    $("promoDialog").close(); event.target.reset(); await loadData(); toast("Публикация сохранена");
  } catch (error) { showMessage("promoFormMessage", error.message || "Не удалось сохранить. Проверьте миграцию CRM.", "error"); }
  finally { button.disabled = false; }
};
$("showForm").onsubmit = async (event) => {
  event.preventDefault(); const button = event.submitter; button.disabled = true;
  const result = await db.from("show_applications").insert({ full_name: $("showName").value.trim(), phone: $("showPhone").value.trim(), category: $("showType").value, city: $("showCity").value.trim(), portfolio_url: $("showPortfolio").value.trim() || null });
  button.disabled = false;
  if (result.error) { showMessage("showFormMessage", result.error.message || "Не удалось сохранить заявку.", "error"); return; }
  $("showDialog").close(); event.target.reset(); await loadData(); toast("Заявка сохранена");
};
function isFargonaTezkorTab(tab) { return /^fargona\s+tezkor$/i.test(String(tab?.name || "").trim()); } function renderCustomTabs() {
  const sidebarNav = document.querySelector(".side-nav");
  document.querySelectorAll(".custom-tab-nav,.custom-tab-page,.excel-leads-mobile-nav").forEach((node) => node.remove());
  for (const tab of state.tabs) {
    // «Вакансии Facebook» в меню нет: её кандидатов показывает раздел «Вакансии» по папкам.
    if (isFargonaTezkorTab(tab) || isScriptTab(tab) || isVacancyTab(tab)) continue;
    const nav = document.createElement("button"); nav.className = "nav-item custom-tab-nav"; nav.dataset.view = "custom-" + tab.id; nav.dataset.bound = "1";
    nav.innerHTML = '<span class="nav-icon">' + escapeHtml(tab.name === excelLeadsTabName ? "☎" : tab.icon || "▤") + '</span><span>' + escapeHtml(tabDisplayName(tab)) + '</span>';
    // Куда попадёт пункт (меню или «Архив»), решает nav-archive.js; Excel-лиды по умолчанию остаются в меню.
    if (tab.name === excelLeadsTabName) nav.dataset.excel = "1";
    if (tab.id === b2bOrdersTabId) nav.dataset.pin = "1"; // «B2B заказы» по умолчанию в меню, не в «Архиве»
    sidebarNav.insertBefore(nav, $("newCustomTab"));
    nav.onclick = () => showCustomTab(tab);
    if (tab.name === excelLeadsTabName) {
      const mobileNav = document.createElement("button"); mobileNav.className = "mobile-nav-item excel-leads-mobile-nav"; mobileNav.dataset.view = "custom-" + tab.id; mobileNav.dataset.bound = "1";
      mobileNav.innerHTML = '<span>☎</span><small>Лиды</small>';
      $("mobileNav").insertBefore(mobileNav, $("mobileMore")); mobileNav.onclick = () => showCustomTab(tab);
      // «Ученики» на телефоне — в одно касание: тот же раздел, сразу открыт список учеников.
      const studentsNav = document.createElement("button"); studentsNav.className = "mobile-nav-item excel-leads-mobile-nav students-mobile-nav"; studentsNav.dataset.view = "custom-" + tab.id; studentsNav.dataset.bound = "1";
      studentsNav.innerHTML = '<span>🎓</span><small>Ученики</small>';
      $("mobileNav").insertBefore(studentsNav, $("mobileMore")); studentsNav.onclick = () => showCustomTab(tab, { filter: "student" });
    }
  }
  const groups = new Map();
  for (const row of state.promos || []) {
    const blogger = row.blogger || {};
    const key = String(blogger.id || blogger.instagram_url || blogger.username || blogger.display_name || "").toLowerCase();
    if (!key) continue;
    if (!groups.has(key)) {
      const rawName = blogger.display_name || blogger.username || "Источник не указан";
      const name = isFargonaTezkorPromo(row) ? "Fargona Tezkor" : String(rawName).replace(/^https?:\/\/(www\.)?instagram\.com\//i, "@").replace(/\/+$/, "");
      const profileUrl = blogger.instagram_url || (blogger.username ? "https://www.instagram.com/" + String(blogger.username).replace(/^@/, "") + "/" : "");
      groups.set(key, { id: blogger.id || key, name, profileUrl });
    }
  }
  const folderGrid = $("bloggerFolders");
  if (folderGrid) {
    const sources = [...groups.values()];
    folderGrid.classList.toggle("hidden", sources.length === 0);
    folderGrid.innerHTML = sources.map((source, index) => '<button class="source-folder-button" type="button" data-source-index="' + index + '" aria-label="Открыть папку ' + escapeHtml(source.name) + '"><span class="source-folder-symbol" aria-hidden="true">◉</span><span class="source-folder-name">' + escapeHtml(source.name) + '</span><span class="source-folder-arrow" aria-hidden="true">↗</span></button>').join("");
    folderGrid.querySelectorAll(".source-folder-button").forEach((button) => {
      button.onclick = () => showPromoFolder(sources[Number(button.dataset.sourceIndex)]);
    });
  }
  document.querySelectorAll("[data-view]").forEach((button) => {
    if (!button.dataset.bound) { button.dataset.bound = "1"; button.onclick = () => setPage(button.dataset.view); }
  });
}
function showPromoFolder(source) {
  if (!source) return;
  const sourceKey = String(source.id).toLowerCase();
  const pageId = "promo-folder-" + sourceKey.replace(/[^a-z0-9-]+/g, "-");
  document.querySelectorAll(".page").forEach((node) => node.classList.remove("active"));
  document.querySelectorAll("[data-view]").forEach((node) => node.classList.toggle("active", node.dataset.view === "bloggers"));
  let page = document.getElementById(pageId);
  if (!page) {
    page = document.createElement("section"); page.id = pageId; page.className = "page source-folder-page";
    $("workspace").appendChild(page);
  }
  page.classList.add("active");
  const rows = state.promos.filter((row) => String(row.blogger?.id || row.blogger?.instagram_url || row.blogger?.username || row.blogger?.display_name || "").toLowerCase() === sourceKey);
  page.innerHTML = '<div class="source-page-top"><button class="button secondary" id="sourceFolderBack">← Блогеры</button>' + (source.profileUrl ? '<a class="button secondary" href="' + escapeHtml(source.profileUrl) + '" target="_blank" rel="noopener">Профиль источника ↗</a>' : "") + '</div><header class="source-page-header"><div><p class="eyebrow">ПАПКА БЛОГЕРА</p><h1>' + escapeHtml(source.name) + '</h1><p class="subtle">Публикации и бизнесы из этого профиля.</p></div><div class="source-page-count"><b>' + rows.length + '</b><span>НАХОДОК</span></div></header><div class="source-record-list">' + rows.map(sourcePromoCard).join("") + '</div>';
  $("sourceFolderBack").onclick = () => setPage("bloggers");
}
function canManageCustomTab(tab) {
  return Boolean(state.user && (tab.created_by === state.user.id || (state.crmRole && Array.isArray(tab.editor_roles) && tab.editor_roles.includes(state.crmRole))));
}
function openCustomRecordDialog(tab, fields, record = null) {
  state.selectedCustomTab = tab;
  state.selectedCustomRecord = record;
  $("customRecordTitle").textContent = (record ? "Изменить запись · " : "Новая запись · ") + tabDisplayName(tab);
  $("customRecordFields").innerHTML = fields.map((field, index) => {
    const inputType = field.type === "phone" ? "tel" : field.type === "date" ? "date" : field.type === "link" ? "url" : "text";
    const value = record?.values?.[field.name] ?? "";
    const required = tab.name === excelLeadsTabName && ["Имя", "Телефон"].includes(field.name) ? " required" : "";
    const note = field.type === "file" ? '<small class="subtle">Hozircha fayl havolasini kiriting.</small>' : "";
    const placeholder = field.name === "Результат последнего звонка" ? "Бу ерда қўнғироқ натижалари ёзилади." : "Кратко укажите результат разговора";
    const control = field.type === "textarea"
      ? '<textarea class="input-control compact-area" id="customField' + index + '" data-field-name="' + escapeHtml(field.name) + '" rows="4" placeholder="' + escapeHtml(placeholder) + '">' + escapeHtml(value) + '</textarea>'
      : '<input class="input-control" id="customField' + index + '" data-field-name="' + escapeHtml(field.name) + '" type="' + inputType + '" value="' + escapeHtml(value) + '"' + required + (field.type === "file" ? ' placeholder="https://…"' : "") + '>';
    return '<label class="field-label" for="customField' + index + '">' + escapeHtml(field.name) + '</label>' + control + note;
  }).join("");
  showMessage("customRecordMessage", "", "");
  $("customRecordDialog").showModal();
}
function attachYbaInviteActions(records) {
  const cards = [...document.querySelectorAll("#customRecordList .custom-record-card")];

      records.forEach((record, index) => {
        const card = cards[index];
        if (!card) return;
        const box = document.createElement("div");
        box.className = "yba-parent-invite-actions";
        box.style.cssText = "display:grid;gap:8px;margin-top:14px;padding-top:12px;border-top:1px solid #e5e7eb";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button secondary";
        button.textContent = "Создать ссылку для родителя";
        const status = document.createElement("small");
        status.className = "subtle";
        const link = document.createElement("input");
        link.className = "input-control";
        link.type = "text";
        link.readOnly = true;
        link.hidden = true;
        link.setAttribute("aria-label", "Персональная ссылка родителя");
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "button secondary";
        copy.textContent = "Скопировать ссылку";
        copy.hidden = true;
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(link.value); status.textContent = "Ссылка скопирована. Отправьте её родителю."; }
          catch { link.focus(); link.select(); status.textContent = "Ссылка выделена — скопируйте её и отправьте родителю."; }
        };
        button.onclick = async () => {
          button.disabled = true;
          button.textContent = "Создаю…";
          status.textContent = "";
          try {
            const auth = await db.auth.getSession();
            const accessToken = auth.data?.session?.access_token;
            if (!accessToken) throw new Error("Войдите в CRM заново.");
            const response = await fetch(config.url + "/functions/v1/yba-parent-api", {
              method: "POST",
              headers: { "Content-Type": "application/json", apikey: config.publishableKey, Authorization: "Bearer " + accessToken },
              body: JSON.stringify({ action: "create_invite", lead_record_id: record.id })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.link) throw new Error(result.error === "forbidden" ? "Нет прав на создание ссылки." : "Ссылку создать не удалось.");
            link.value = result.link;
            link.hidden = false;
            copy.hidden = false;
            try { await navigator.clipboard.writeText(result.link); status.textContent = "Ссылка создана и скопирована. Отправьте её родителю."; }
            catch { status.textContent = "Ссылка готова. Нажмите поле и скопируйте её родителю."; }
            button.textContent = "Создать новую ссылку";
          } catch (error) {
            status.textContent = error.message || "Не удалось создать ссылку.";
            button.textContent = "Повторить";
          } finally { button.disabled = false; }
        };
        box.append(button, link, copy, status);
        card.appendChild(box);
      });
}
function renderHighIntentLeads(records) {
  const panel = $("highIntentLeads");
  if (!panel) return;
  const highIntent = records.filter((record) => Number(record.values?.submission_count) > 1);
  panel.classList.toggle("hidden", highIntent.length === 0);
  if (!highIntent.length) { panel.innerHTML = ""; return; }
  panel.innerHTML = '<div class="high-intent-header"><div><p class="eyebrow">ПОВТОРНАЯ ЗАЯВКА</p><h2>Высокое намерение</h2><p class="subtle">Эти родители отправляли заявку больше одного раза.</p></div><span class="high-intent-total">' + highIntent.length + '</span></div><div class="high-intent-list">' + highIntent.map((record) => '<button type="button" class="high-intent-item" data-lead-target="excel-lead-' + String(record.id).replace(/[^a-zA-Z0-9_-]/g, "") + '"><b>' + escapeHtml(record.values?.["Имя"] || "Без имени") + '</b><span>' + escapeHtml(leadSubmissionCountText(record.values?.submission_count)) + ' оставил(а) заявку</span></button>').join("") + '</div>';
  panel.querySelectorAll(".high-intent-item").forEach((button) => button.onclick = () => document.getElementById(button.dataset.leadTarget)?.scrollIntoView({ behavior: "smooth", block: "center" }));
}
// «Перезвонить» (Qayta aloqa): время хранится в записи лида и в таблице lead_callbacks; в срок бот шлёт напоминание в Telegram.
const callbackTimeField = "Время повторной связи";
const tashkentOffsetMs = 5 * 60 * 60 * 1000;
function callbackTimeText(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((part) => [part.type, part.value]));
  return parts.day + "." + parts.month + " " + parts.hour + ":" + parts.minute;
}
// «Завтра/послезавтра в 10:00» по Ташкенту (UTC+5, без перехода на летнее время).
function tashkentDayAt(daysAhead, hour) {
  const local = new Date(Date.now() + tashkentOffsetMs + daysAhead * 24 * 60 * 60 * 1000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour) - tashkentOffsetMs);
}
function tashkentInputValue(date) {
  return new Date(date.getTime() + tashkentOffsetMs).toISOString().slice(0, 16);
}
async function cancelCallbackReminders(recordId) {
  await db.from("lead_callbacks").update({ status: "cancelled" }).eq("record_id", recordId).eq("status", "pending");
}
// ИИ-комментарий пишет сервер через несколько секунд после сохранения результата звонка: проверяем и обновляем список.
function watchAiComment(recordId, tab, before) {
  [6000, 12000, 20000, 30000].forEach((delay) => setTimeout(async () => {
    if (state.selectedCustomTab?.id !== tab.id || watchAiComment.done === recordId + before) return;
    const { data } = await db.from("custom_records").select("values").eq("id", recordId).maybeSingle();
    if (data && String(data.values?.["ИИ-комментарий"] || "") !== before) {
      watchAiComment.done = recordId + before;
      // В списке лидов совет подтягивается на месте: экран не мигает и не прыгает наверх, пока оператор читает очередь.
      if (leadsLiveRefresh) await leadsLiveRefresh(); else await showCustomTab(tab, { filter: lastLeadFilter });
    }
  }, delay));
}
// «O'quvchi bo'ldi»: суммы из комментария оператора ("99.000 tolov qilish kerak, 90.000 tolov qildi").
// Числа без подсказки не угадываем: каждая сумма получает роль (оплачено / цена / остаток) по ближайшему слову.
const moneyKeywordGroups = [
  ["paid", /(tolov(ni)? qild|to['’ʻ`]lov(ni)? qild|to['’ʻ`]?lad[ie]|to['’ʻ`]?lag|tashlad|o['’ʻ`]?tkazd|kiritd|berdi|avans|bayana|oldindan|предоплат|оплатил|оплачен|внес|внёс|перевел|аванс|тўлад|тўлаг)/gi],
  ["remain", /(qolgan|qoldi|qoldiq|qoganini|qarz|долг|остаток|осталось)/gi],
  ["price", /(kerak|narx|jami|umumiy|aksiy|askiy|akasiy|цена|стоимост|итого|всего)/gi],
];

function parseMoneyMentions(text) {
  const source = String(text || "");
  // Даты и время не деньги: 22.10.2026, 22.10.20265, 17:00
  const masked = source.replace(/\d{1,2}[./]\d{1,2}[./]\d{2,5}/g, (m) => " ".repeat(m.length)).replace(/\d{1,2}:\d{2}/g, (m) => " ".repeat(m.length));
  const found = [];
  const re = /(\d{1,3}(?:[.\s,]\d{3})+|\d+(?:[.,]\d+)?)\s*(mln|million|млн|minglik|ming|minlik|min(?![a-zа-яё])|мин(?![a-zа-яё])|тыс|k(?![a-zа-яё]))?/gi;
  let match;
  while ((match = re.exec(masked))) {
    const raw = match[1];
    const suffix = (match[2] || "").toLowerCase();
    let amount;
    if (/^\d{1,3}([.\s,]\d{3})+$/.test(raw)) amount = Number(raw.replace(/[.\s,]/g, ""));
    else if (/^\d{2,3}[.,]0{1,3}$/.test(raw)) amount = Number(raw.split(/[.,]/)[0]) * 1000; // «400.00» = 400 000
    else amount = Number(raw.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (amount < 1000 && suffix) amount *= /^(mln|million|млн)$/.test(suffix) ? 1000000 : 1000; // 400 ming, 90k, 1.5 mln
    if (amount < 1000 || amount > 100000000) continue;
    if (/^(19|20)\d{2}$/.test(raw)) continue; // год
    found.push({ amount: Math.round(amount), start: match.index, end: match.index + match[0].trimEnd().length });
  }
  return { source: masked, original: source, found };
}

function extractPaymentHint(text) {
  const { source, original, found } = parseMoneyMentions(text);
  const keywords = [];
  for (const [kind, pattern] of moneyKeywordGroups) {
    pattern.lastIndex = 0;
    let hit;
    while ((hit = pattern.exec(source))) keywords.push({ kind, start: hit.index, end: hit.index + hit[0].length, used: false });
  }
  keywords.sort((a, b) => a.start - b.start);
  const parts = found.map((item, index) => {
    const prevEnd = index > 0 ? found[index - 1].end : 0;
    const nextStart = index + 1 < found.length ? found[index + 1].start : source.length;
    const free = (k) => !k.used;
    // 1) слово прямо перед числом («Оплатил 90 000», «tolov qildi 100.000», «narxi 99k»)
    const adjacent = keywords.filter((k) => free(k) && k.start >= prevEnd && k.end <= item.start && item.start - k.end <= 14).pop();
    // 2) слово сразу после числа («99.000 tolov qilish kerak»)
    const after = keywords.find((k) => free(k) && k.start >= item.end && k.end <= nextStart && k.start - item.end <= 45);
    // 3) слово подальше перед числом
    const far = keywords.filter((k) => free(k) && k.start >= prevEnd && k.end <= item.start && item.start - k.end <= 32).pop();
    const hit = adjacent || after || far;
    if (hit) hit.used = true;
    const isLik = !hit && /^\s*lik\b/i.test(source.slice(item.end, item.end + 8));
    return { amount: item.amount, kind: hit ? hit.kind : isLik ? "price" : "", text: original.slice(Math.max(0, item.start - 12), Math.min(original.length, item.end + 24)).replace(/\s+/g, " ").trim() };
  });
  const paid = parts.filter((p) => p.kind === "paid").reduce((sum, p) => sum + p.amount, 0);
  const priceCandidates = parts.filter((p) => p.kind === "price").map((p) => p.amount);
  const remain = parts.filter((p) => p.kind === "remain").reduce((sum, p) => sum + p.amount, 0);
  let price = priceCandidates.length ? Math.max(...priceCandidates) : 0;
  let paidTotal = paid;
  if (!price && paid && remain) price = paid + remain;
  if (price && !paidTotal && remain && remain < price) paidTotal = price - remain;
  const unlabeled = parts.filter((p) => !p.kind);
  const guess = !price && !paidTotal && unlabeled.length === 1 ? unlabeled[0].amount : 0; // одинокая сумма без слов: только как подсказка цены
  return { price: price || guess, paid: paidTotal, priceIsGuess: !price && Boolean(guess), parts };
}

// ---------- «O'quvchi bo'ldi»: карточка ученика, цена и платежи ----------
const studentSummary = new Map(); // record_id -> { price, paid }
const studentPriceMemoryKey = "crm.studentPrice.v1";
function moneyText(value) {
  return new Intl.NumberFormat("ru-RU").format(Math.round(Number(value) || 0)).replace(/[  ]/g, " ") + " so‘m";
}
function moneyInputValue(input) { return Number(String(input.value || "").replace(/\D/g, "")) || 0; }
function formatMoneyInput(input) {
  const amount = moneyInputValue(input);
  input.value = amount ? new Intl.NumberFormat("ru-RU").format(amount).replace(/[  ]/g, " ") : "";
}
function rememberStudentPrice(price) { try { localStorage.setItem(studentPriceMemoryKey, String(price)); } catch { /* память браузера недоступна */ } }
function rememberedStudentPrice() { try { return Number(localStorage.getItem(studentPriceMemoryKey)) || 0; } catch { return 0; } }
function studentStatusText(record) {
  const info = studentSummary.get(record.id);
  if (!info) return "Ученик";
  const debt = Math.max(0, info.price - info.paid);
  return debt > 0 ? "Ученик · долг " + moneyText(debt) : "Ученик · оплачено полностью";
}
async function loadStudentSummaries(tabId) {
  const [students, payments] = await Promise.all([
    db.from("lead_students").select("record_id,price").eq("tab_id", tabId),
    db.from("student_payments").select("record_id,amount").eq("tab_id", tabId).is("cancelled_at", null),
  ]);
  // Заменяем разом после загрузки: список лидов сам обновляется раз в минуту и не должен видеть пустую карту учеников.
  studentSummary.clear();
  for (const row of students.data || []) studentSummary.set(row.record_id, { price: Number(row.price) || 0, paid: 0 });
  for (const row of payments.data || []) {
    const info = studentSummary.get(row.record_id);
    if (info) info.paid += Number(row.amount) || 0;
  }
}
// ---------- Очередь звонков: главный экран лидов ----------
// Кому звонить сейчас, решают постоянные правила: группы идут по порядку (LEAD_QUEUE_GROUPS), внутри группы — свой
// порядок. ИИ порядок не задаёт: от него на карточке итог прошлого разговора («Xulosa») и готовая фраза для следующего
// («Ayting»), а его оценка «Holat» (горячий, тёплый, холодный) расставляет лидов только внутри последней группы.
// Лид с назначенным на потом звонком или консультацией в очередь не попадает, пока время не подошло.
let lastLeadFilter = "queue"; // какой режим лидов открыт: после записи звонка остаёмся в нём
let queueSkipped = new Set(); // «Пропустить» в очереди: эти лиды уходят в конец, пока страница открыта
let queueFocusId = ""; // лид, выбранный из «Дальше в очереди»: он показан вместо первого по порядку
let leadsLiveTimer = null; // раз в минуту открытый список лидов сам подтягивает новые заявки и чужие изменения
let leadsLiveRefresh = null; // то же обновление по требованию (без перезагрузки страницы), пока список лидов открыт
const leadsLiveEveryMs = 60000;
function stopLeadsLive() { if (leadsLiveTimer) clearInterval(leadsLiveTimer); leadsLiveTimer = null; leadsLiveRefresh = null; }
// Короткий отпечаток текста: по нему автообновление понимает, изменилась ли карточка.
function leadTextSig(text) {
  const s = String(text ?? "").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0") + ":" + s.length;
}
// <queue-rules> Правила очереди звонков. Блок одинаков в app.js и в supabase/functions/lead-queue/index.ts (там у
// параметров дописан тип any) — менять обе стороны вместе.
const LEAD_QUEUE_GROUPS = ["callback", "new", "meeting", "no_show", "attended", "idle"];
const LEAD_QUEUE_DAY_MS = 24 * 60 * 60 * 1000;
const leadQueueDay = (ms) => Math.floor((ms + 5 * 60 * 60 * 1000) / LEAD_QUEUE_DAY_MS); // номер дня по Ташкенту (UTC+5)
// Строка ИИ-подсказки по метке: «Xulosa», «Ayting», «Holat».
function leadTipLine(tip, label) {
  for (const raw of String(tip || "").split(/\n+/)) {
    const line = raw.replace(/\*/g, "").trim();
    if (line.toLowerCase().startsWith(label.toLowerCase() + ":")) return line.slice(label.length + 1).trim();
  }
  return "";
}
// Что сейчас делать с лидом. null — в очереди ему не место: ученик или ждёт назначенного времени.
function leadQueueItem(record, nowMs, isStudent) {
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
  const item = (group, at, extra) => ({ group, at, hot: heat ? heat[1].toLowerCase() : "", say: leadTipLine(tip, "Ayting"), applications, ...(extra || {}) });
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
function leadQueueOrder(a, b, nowMs) {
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
    const heat = { issiq: 0, iliq: 1, "": 2, sovuq: 3 };
    if (heat[a.hot] !== heat[b.hot]) return heat[a.hot] - heat[b.hot];
  }
  return b.at - a.at; // заявки, пропущенные консультации и остальные — самые свежие первыми
}
// </queue-rules>
// Почему лид в очереди — короткая подпись для карточки и списка «Дальше в очереди».
function leadQueueReason(item) {
  const time = item.at ? callbackTimeText(new Date(item.at).toISOString()) : "";
  if (item.group === "callback") return "Пора перезвонить · " + time;
  if (item.group === "new") return item.repeat ? "Повторная заявка · " + item.applications + "-я" : "Новая заявка · " + time;
  if (item.group === "meeting") return "Сегодня консультация · " + time.slice(6);
  if (item.group === "no_show") return item.noTime ? "Записан, приход не отмечен" : "Приход не отмечен · " + time;
  if (item.group === "attended") return "Был на консультации, ещё не ученик";
  return "Нет следующего шага";
}
// Что сказать, когда разговора ещё не было и фразы от ИИ нет: подсказка по сценарию (по-узбекски, как фразы ИИ).
// Те же тексты — в функции lead-queue.
const leadQueueOpeners = {
  new: "Tanishing, farzandning yoshi va qiziqishini so‘rang, sinov darsiga taklif qiling",
  repeat: "Qayta ariza qoldirgan — qiziqishi yuqori, sinov darsiga yozing",
};
function leadQueueSay(item) { return item.say || (item.group === "new" ? leadQueueOpeners[item.repeat ? "repeat" : "new"] : ""); }
// Колонка «Свежие лиды» (просьба владельца 2026-12-09): заявка пришла, а звонка по ней ещё не было, или человек оставил
// заявку ещё раз после последнего звонка — те же правила, что у группы «Новая заявка» в очереди. Как только звонок
// записан, лид уходит из «Свежих» в колонку по результату. Ученики сюда не попадают. at — время (последней) заявки.
function freshLeadInfo(record) {
  const values = record.values || {};
  const status = String(values["Статус консультации"] || "new");
  if (status === "student") return null;
  const note = String(values["Результат последнего звонка"] || "").trim();
  const appliedMs = Date.parse(String(values.latest_submission_time || values.created_time || "")) || Date.parse(record.created_at || "") || 0;
  if (!note && status === "new") return { at: appliedMs, repeat: false, applications: 1 };
  const applications = Math.max(1, Math.floor(Number(values.submission_count) || 1));
  if (!note || applications < 2) return null;
  const log = leadCallLog(values);
  const lastLogMs = log.length ? Date.parse(String(log[log.length - 1].at || "")) || 0 : 0;
  const updatedMs = Date.parse(record.updated_at || record.created_at || "") || 0;
  const again = lastLogMs ? appliedMs > lastLogMs : appliedMs >= updatedMs - 15 * 60 * 1000;
  return again ? { at: appliedMs, repeat: true, applications } : null;
}
// Подпись на карточке в «Свежих»: новая или повторная заявка и когда пришла (Ташкент).
function freshLeadLabel(info) {
  const time = info.at ? callbackTimeText(new Date(info.at).toISOString()) : "";
  return (info.repeat ? "🔁 Повторная заявка" : "🆕 Новая заявка") + (time ? " · " + time : "");
}
// Полоса над очередью: сколько лидов ждут звонка сейчас, сколько — назначенного времени и сколько звонков записано сегодня.
function renderCallQueuePanel(show, stats) {
  const panel = $("callQueuePanel");
  if (!panel) return;
  panel.classList.toggle("hidden", !show);
  if (!show) { panel.innerHTML = ""; return; }
  const part = (label, value) => '<span class="call-queue-stat"><span>' + label + '</span><b>' + value + '</b></span>';
  // «Свежие лиды» — кнопка: открывает колонку заявок, по которым ещё не звонили.
  const fresh = '<button type="button" class="call-queue-stat is-fresh' + (stats.fresh ? ' has-fresh' : '') + '" data-open-fresh="1" title="Открыть колонку «Свежие лиды»"><span>Свежие лиды</span><b>' + (stats.fresh || 0) + '</b></button>';
  panel.innerHTML = '<div class="call-queue-stats">' + part("Звонить сейчас", stats.now) + part("Ждут своего времени", stats.later) + part("Записано звонков сегодня", stats.today) + fresh + '</div>';
}
// Имя и телефон ученика: телефон — нажимаемая ссылка для звонка.
function fillStudentLead(node, values) {
  node.textContent = "";
  node.classList.add("student-lead-box");
  const name = document.createElement("b");
  name.textContent = String(values["Имя"] || "Без имени");
  node.appendChild(name);
  const phone = String(values["Телефон"] || "").trim();
  if (phone) {
    const link = document.createElement("a");
    link.className = "student-phone"; link.href = phoneHref(phone); link.textContent = "📞 " + phone;
    node.appendChild(link);
  }
}
function studentDialogShell(id, className) {
  document.getElementById(id)?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = id; dialog.className = "callback-dialog " + className;
  dialog.addEventListener("cancel", () => dialog.remove());
  return dialog;
}
function openStudentDialog(tab, record, onChange) {
  if (studentSummary.has(record.id)) openStudentCard(tab, record, onChange);
  else openStudentCreateDialog(tab, record, onChange);
}
function openStudentCreateDialog(tab, record, onChange) {
  const values = record.values || {};
  const hint = extractPaymentHint(String(values["Результат последнего звонка"] || ""));
  const dialog = studentDialogShell("studentCreateDialog", "student-dialog");
  const detected = hint.parts.filter((part) => part.kind).map((part) => (part.kind === "paid" ? "оплачено " : part.kind === "remain" ? "остаток " : "цена ") + moneyText(part.amount));
  dialog.innerHTML = '<form method="dialog" class="callback-form"><h2>Создание карточки ученика</h2><p class="subtle student-lead"></p>'
    + '<p class="callback-hint student-hint"></p>'
    + '<label class="callback-calendar"><span>Цена курса (so‘m)</span><input type="text" inputmode="numeric" id="studentPrice" autocomplete="off"></label>'
    + '<label class="callback-calendar"><span>Уже оплачено (so‘m)</span><input type="text" inputmode="numeric" id="studentPaid" autocomplete="off"></label>'
    + '<p class="student-debt"><span>Остаток долга:</span> <b id="studentDebt">—</b></p>'
    + '<div class="callback-message hidden" id="studentMessage" role="status"></div>'
    + '<div class="callback-actions"><button type="button" class="button primary" id="studentCreate">Создать карточку</button><button type="button" class="button secondary" id="studentCreateClose">Закрыть</button></div></form>';
  fillStudentLead(dialog.querySelector(".student-lead"), values);
  const hintNode = dialog.querySelector(".student-hint");
  hintNode.textContent = "";
  if (detected.length) {
    const title = document.createElement("b"); title.textContent = "Найдено в комментарии:";
    hintNode.append(title, document.createTextNode(" " + detected.join("; ")));
  } else hintNode.textContent = "В комментарии сумм не найдено. Введите вручную.";
  document.body.appendChild(dialog);
  const price = dialog.querySelector("#studentPrice"), paid = dialog.querySelector("#studentPaid");
  const message = dialog.querySelector("#studentMessage"), debt = dialog.querySelector("#studentDebt");
  price.value = String(hint.price || rememberedStudentPrice() || hint.paid || "");
  paid.value = hint.paid ? String(hint.paid) : "";
  formatMoneyInput(price); formatMoneyInput(paid);
  const say = (text) => { message.textContent = text; message.classList.toggle("hidden", !text); };
  const refreshDebt = () => { debt.textContent = moneyText(Math.max(0, moneyInputValue(price) - moneyInputValue(paid))); };
  [price, paid].forEach((input) => { input.addEventListener("input", refreshDebt); input.addEventListener("blur", () => { formatMoneyInput(input); refreshDebt(); }); });
  refreshDebt();
  const finish = () => { dialog.close(); dialog.remove(); };
  const setBusy = (busy) => dialog.querySelectorAll("button").forEach((button) => { button.disabled = busy; });
  dialog.querySelector("#studentCreateClose").onclick = finish;
  dialog.querySelector("#studentCreate").onclick = async () => {
    const priceValue = moneyInputValue(price), paidValue = moneyInputValue(paid);
    if (!priceValue) { say("Введите цену курса."); return; }
    if (paidValue > priceValue) { say("Оплачено больше цены: проверьте суммы."); return; }
    setBusy(true);
    const created = await db.from("lead_students").upsert({ record_id: record.id, tab_id: tab.id, price: priceValue }, { onConflict: "record_id" }).select("record_id").maybeSingle();
    if (created.error || !created.data) { setBusy(false); say("Не удалось сохранить. Проверьте права доступа."); return; }
    if (paidValue > 0) {
      const payment = await db.from("student_payments").insert({ record_id: record.id, tab_id: tab.id, amount: paidValue, note: detected.length ? "Из комментария оператора" : "Первая оплата" }).select("id").maybeSingle();
      if (payment.error || !payment.data) { setBusy(false); say("Не удалось сохранить платёж. Проверьте права доступа."); return; }
    }
    const nextValues = { ...values, "Статус консультации": "student", "Последний изменивший": excelLeadEditedBy() };
    delete nextValues[callbackTimeField];
    const updatedAt = new Date().toISOString();
    const updated = await db.from("custom_records").update({ values: nextValues, updated_at: updatedAt }).eq("id", record.id).select("id").maybeSingle();
    if (updated.error || !updated.data) { setBusy(false); say("Не удалось сохранить. Проверьте права доступа."); return; }
    await cancelCallbackReminders(record.id);
    record.values = nextValues; record.updated_at = updatedAt;
    studentSummary.set(record.id, { price: priceValue, paid: paidValue });
    rememberStudentPrice(priceValue);
    finish(); toast("Карточка ученика создана — лид перенесён в «Ученики»");
    onChange("student");
    openStudentCard(tab, record, onChange);
  };
  dialog.showModal();
}
async function openStudentCard(tab, record, onChange) {
  const values = record.values || {};
  const dialog = studentDialogShell("studentCardDialog", "student-dialog student-card");
  dialog.innerHTML = '<form method="dialog" class="callback-form"><h2>Карточка ученика</h2><p class="subtle student-lead"></p>'
    + '<div class="student-tiles"><div><span>Цена</span><b id="studentTilePrice">—</b></div><div><span>Оплачено</span><b id="studentTilePaid">—</b></div><div class="student-tile-debt"><span>Долг</span><b id="studentTileDebt">—</b></div></div>'
    + '<div class="student-progress" aria-hidden="true"><i id="studentBar"></i></div>'
    + '<label class="callback-calendar"><span>Цена курса (so‘m)</span><span class="student-inline"><input type="text" inputmode="numeric" id="studentCardPrice" autocomplete="off"><button type="button" class="button secondary" id="studentSavePrice">Сохранить цену</button></span></label>'
    + '<h3 class="student-subtitle">Добавить платёж</h3>'
    + '<div class="student-add"><input type="text" inputmode="numeric" id="studentAmount" placeholder="Summa (so‘m)" autocomplete="off"><input type="text" id="studentNote" maxlength="200" placeholder="Izoh" autocomplete="off"><button type="button" class="button primary" id="studentAdd">Добавить</button></div>'
    + '<div class="student-add-more"><select id="studentMethod" aria-label="Способ оплаты"><option value="">Способ оплаты</option><option value="cash">Наличные</option><option value="card">Карта</option><option value="click">Click</option><option value="payme">Payme</option><option value="transfer">Перевод</option></select>'
    + '<label><span>Дата оплаты</span><input type="date" id="studentDate"></label></div>'
    + '<div class="callback-message hidden" id="studentCardMessage" role="status"></div>'
    + '<h3 class="student-subtitle">История платежей</h3><div id="studentPayments" class="student-payments"></div>'
    + '<div class="callback-actions"><button type="button" class="button secondary" id="studentCardClose">Закрыть</button></div></form>';
  fillStudentLead(dialog.querySelector(".student-lead"), values);
  document.body.appendChild(dialog);
  const q = (selector) => dialog.querySelector(selector);
  const say = (text) => { q("#studentCardMessage").textContent = text; q("#studentCardMessage").classList.toggle("hidden", !text); };
  const setBusy = (busy) => dialog.querySelectorAll("button").forEach((button) => { button.disabled = busy; });
  let priceFilled = false;
  const render = (payments) => {
    const info = studentSummary.get(record.id) || { price: 0, paid: 0 };
    const debt = Math.max(0, info.price - info.paid);
    q("#studentTilePrice").textContent = moneyText(info.price);
    q("#studentTilePaid").textContent = moneyText(info.paid);
    q("#studentTileDebt").textContent = debt > 0 ? moneyText(debt) : "Полностью оплачено";
    q(".student-tile-debt").classList.toggle("is-clear", debt === 0);
    q("#studentBar").style.width = Math.min(100, info.price ? Math.round(info.paid / info.price * 100) : 0) + "%";
    if (!priceFilled || document.activeElement !== q("#studentCardPrice")) { priceFilled = true; q("#studentCardPrice").value = String(info.price || ""); formatMoneyInput(q("#studentCardPrice")); }
    const list = q("#studentPayments");
    list.textContent = "";
    if (!payments.length) { const empty = document.createElement("p"); empty.className = "subtle"; empty.textContent = "Платежей пока нет."; list.appendChild(empty); return; }
    for (const payment of payments) {
      const row = document.createElement("div");
      row.className = "student-payment" + (payment.cancelled_at ? " is-cancelled" : "");
      const when = document.createElement("span"); when.textContent = callbackTimeText(payment.paid_at) || "";
      const amount = document.createElement("b"); amount.textContent = moneyText(payment.amount);
      const note = document.createElement("em");
      if (payment.cancelled_at) note.textContent = "Отменён";
      else {
        if (payment.method && moneyMethodLabels[payment.method]) note.appendChild(dashboardEl("span", "student-payment-method", moneyMethodLabels[payment.method]));
        if (payment.note) note.append((payment.method ? " · " : "") + payment.note);
      }
      row.append(when, amount, note);
      if (!payment.cancelled_at) {
        const cancel = document.createElement("button");
        cancel.type = "button"; cancel.className = "student-payment-cancel"; cancel.title = "Отменить платёж"; cancel.setAttribute("aria-label", "Отменить платёж"); cancel.textContent = "✕";
        cancel.onclick = async () => {
          if (!window.confirm(state.language === "uz" ? uzText("Отменить этот платёж? Он останется в истории как отменённый.") : "Отменить этот платёж? Он останется в истории как отменённый.")) return;
          setBusy(true);
          const result = await db.from("student_payments").update({ cancelled_at: new Date().toISOString() }).eq("id", payment.id).select("id").maybeSingle();
          setBusy(false);
          if (result.error || !result.data) { say("Не удалось сохранить. Проверьте права доступа."); return; }
          toast("Платёж отменён"); await reload(); onChange();
        };
        row.appendChild(cancel);
      }
      list.appendChild(row);
    }
  };
  const reload = async () => {
    const [payments, student] = await Promise.all([
      db.from("student_payments").select("id,amount,paid_at,note,method,cancelled_at").eq("record_id", record.id).order("paid_at", { ascending: false }),
      db.from("lead_students").select("price").eq("record_id", record.id).maybeSingle(),
    ]);
    const rows = payments.data || [];
    studentSummary.set(record.id, { price: Number(student.data?.price) || 0, paid: rows.filter((row) => !row.cancelled_at).reduce((sum, row) => sum + Number(row.amount), 0) });
    render(rows);
  };
  [q("#studentCardPrice"), q("#studentAmount")].forEach((input) => input.addEventListener("blur", () => formatMoneyInput(input)));
  q("#studentCardClose").onclick = () => { dialog.close(); dialog.remove(); };
  q("#studentSavePrice").onclick = async () => {
    const price = moneyInputValue(q("#studentCardPrice"));
    if (!price) { say("Введите цену курса."); return; }
    setBusy(true);
    const result = await db.from("lead_students").update({ price, updated_at: new Date().toISOString() }).eq("record_id", record.id).select("record_id").maybeSingle();
    setBusy(false);
    if (result.error || !result.data) { say("Не удалось сохранить. Проверьте права доступа."); return; }
    say(""); rememberStudentPrice(price); toast("Цена сохранена"); await reload(); onChange();
  };
  // Способ и дата оплаты нужны «Поступлениям» на дашборде. Сегодня — время сейчас, прошлый день — полдень по Ташкенту.
  const today = tashkentDateKey(new Date());
  q("#studentDate").value = today; q("#studentDate").max = today;
  q("#studentAdd").onclick = async () => {
    const amount = moneyInputValue(q("#studentAmount"));
    if (!amount) { say("Введите сумму платежа."); return; }
    const method = q("#studentMethod").value;
    if (!method) { say("Выберите способ оплаты."); return; }
    const day = q("#studentDate").value || today;
    if (day > tashkentDateKey(new Date())) { say("Дата оплаты не может быть в будущем."); return; }
    const paidAt = day === tashkentDateKey(new Date()) ? new Date().toISOString() : new Date(day + "T12:00:00+05:00").toISOString();
    setBusy(true);
    const result = await db.from("student_payments").insert({ record_id: record.id, tab_id: tab.id, amount, method, paid_at: paidAt, note: q("#studentNote").value.trim().slice(0, 200) || null }).select("id").maybeSingle();
    setBusy(false);
    if (result.error || !result.data) { say("Не удалось сохранить платёж. Проверьте права доступа."); return; }
    say(""); q("#studentAmount").value = ""; q("#studentNote").value = ""; q("#studentMethod").value = ""; q("#studentDate").value = tashkentDateKey(new Date());
    toast("Платёж добавлен"); await reload(); onChange();
  };
  dialog.showModal();
  await reload();
}
// ---------- Дашборд: лиды, ученики, деньги, долги ----------
const dashboardState = { period: "all" };
const dashboardStatusLabels = [
  ["new", "Без статуса"], ["no_answer", "Не ответили"], ["callback", "Перезвонить"],
  ["booked", "Записались"], ["attended", "Пришли"], ["student", "Стали учениками"],
];
function dashboardEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function dashboardSince(period) {
  if (period === "today") return tashkentDayAt(0, 0).getTime();
  if (period === "7") return Date.now() - 7 * 24 * 60 * 60 * 1000;
  if (period === "30") return Date.now() - 30 * 24 * 60 * 60 * 1000;
  return 0;
}
function tashkentDateKey(date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tashkent" }).format(date);
}
function dashboardTile(label, value, sub, tone) {
  const tile = dashboardEl("div", "dash-tile" + (tone ? " is-" + tone : ""));
  tile.append(dashboardEl("span", "dash-tile-label", label), dashboardEl("b", "dash-tile-value", value), dashboardEl("small", "dash-tile-sub", sub));
  return tile;
}
async function renderDashboard() {
  const page = $("dashboardPage");
  if (!page) return;
  const tab = state.tabs.find((item) => item.name === excelLeadsTabName);
  page.textContent = "";
  const head = dashboardEl("div", "dash-head");
  const titles = dashboardEl("div");
  titles.append(dashboardEl("p", "eyebrow", "CRM"), dashboardEl("h1", "", "Дашборд"), dashboardEl("p", "subtle", "Лиды, ученики, поступления и долги."));
  const controls = dashboardEl("div", "dash-controls");
  for (const [value, label] of [["today", "Сегодня"], ["7", "7 дней"], ["30", "30 дней"], ["all", "Всё время"]]) {
    const button = dashboardEl("button", "dash-period" + (dashboardState.period === value ? " is-active" : ""), label);
    button.type = "button";
    button.onclick = () => { dashboardState.period = value; renderDashboard(); };
    controls.appendChild(button);
  }
  const refresh = dashboardEl("button", "icon-button", "↻");
  refresh.type = "button"; refresh.setAttribute("aria-label", "Обновить"); refresh.onclick = () => renderDashboard();
  controls.appendChild(refresh);
  head.append(titles, controls);
  page.appendChild(head);
  // Поступления за месяц из всех мест (CRM, бот, Payme, квитанции): грузятся сами, остальной дашборд их не ждёт.
  const moneyHost = dashboardEl("section", "dash-card money-card");
  page.appendChild(moneyHost);
  renderMoneyBlock(moneyHost);
  if (!tab) { page.appendChild(dashboardEl("div", "empty-state", "Вкладка «Загрузка лидов через Excel» не найдена.")); return; }
  const loading = dashboardEl("div", "loading-row", "Загрузка…");
  page.appendChild(loading);
  const [records, students, payments, archived] = await Promise.all([
    db.from("custom_records").select("id,values,created_at").eq("tab_id", tab.id),
    db.from("lead_students").select("record_id,price,created_at").eq("tab_id", tab.id),
    db.from("student_payments").select("id,record_id,amount,paid_at,note").eq("tab_id", tab.id).is("cancelled_at", null),
    db.from("deleted_custom_records").select("reason,source").eq("tab_id", tab.id), // архив — справочно: его ошибка дашборд не ломает
  ]);
  loading.remove();
  if (records.error || students.error || payments.error) { page.appendChild(dashboardEl("div", "message error", "Не удалось загрузить данные. Проверьте права доступа.")); return; }
  const since = dashboardSince(dashboardState.period);
  const leadRows = records.data || [], studentRows = students.data || [], paymentRows = payments.data || [];
  const recordById = new Map(leadRows.map((row) => [row.id, row]));
  const leadTime = (row) => Date.parse(row.values?.created_time || row.created_at || "") || 0;
  const leadsInPeriod = leadRows.filter((row) => leadTime(row) >= since).length;
  const studentsInPeriod = studentRows.filter((row) => Date.parse(row.created_at) >= since).length;
  const paidByRecord = new Map();
  for (const row of paymentRows) paidByRecord.set(row.record_id, (paidByRecord.get(row.record_id) || 0) + Number(row.amount));
  const moneyInPeriod = paymentRows.filter((row) => Date.parse(row.paid_at) >= since).reduce((sum, row) => sum + Number(row.amount), 0);
  const moneyTotal = paymentRows.reduce((sum, row) => sum + Number(row.amount), 0);
  const priceTotal = studentRows.reduce((sum, row) => sum + Number(row.price), 0);
  const debtors = studentRows.map((row) => ({ row, record: recordById.get(row.record_id), price: Number(row.price), paid: paidByRecord.get(row.record_id) || 0 }))
    .map((item) => ({ ...item, debt: Math.max(0, item.price - item.paid) })).filter((item) => item.debt > 0).sort((a, b) => b.debt - a.debt);
  const debtTotal = debtors.reduce((sum, item) => sum + item.debt, 0);
  const conversion = leadRows.length ? Math.round(studentRows.length / leadRows.length * 1000) / 10 : 0;

  const tiles = dashboardEl("div", "dash-tiles");
  tiles.append(
    dashboardTile("Лиды", String(leadsInPeriod), "Всего: " + leadRows.length),
    dashboardTile("Ученики", String(studentsInPeriod), "Всего: " + studentRows.length, "good"),
    dashboardTile("Конверсия", conversion + "%", "Лид → ученик"),
    dashboardTile("Оплаты в CRM", moneyText(moneyInPeriod), "Всего: " + moneyText(moneyTotal), "good"),
    dashboardTile("Долг", moneyText(debtTotal), "Должников: " + debtors.length, debtTotal ? "bad" : ""),
    dashboardTile("Сумма по ученикам", moneyText(priceTotal), "Оплачено " + (priceTotal ? Math.round(Math.min(moneyTotal, priceTotal) / priceTotal * 100) : 0) + "%"),
  );
  page.appendChild(tiles);

  // Воронка лидов (по текущему статусу)
  const counts = Object.fromEntries(dashboardStatusLabels.map(([key]) => [key, 0]));
  for (const row of leadRows) {
    const status = String(row.values?.["Статус консультации"] || "new");
    counts[status in counts ? status : "new"]++;
  }
  const funnel = dashboardEl("section", "dash-card");
  funnel.appendChild(dashboardEl("h2", "", "Воронка лидов"));
  const maxCount = Math.max(1, ...Object.values(counts));
  for (const [key, label] of dashboardStatusLabels) {
    const row = dashboardEl("div", "dash-bar-row");
    const bar = dashboardEl("div", "dash-bar"), fill = dashboardEl("i", "is-" + key);
    fill.style.width = Math.round(counts[key] / maxCount * 100) + "%";
    bar.appendChild(fill);
    row.append(dashboardEl("span", "", label), bar, dashboardEl("b", "", String(counts[key])));
    funnel.appendChild(row);
  }
  // Под воронкой — сколько лидов ушло в архив и почему (отказ, не дозвонились…): это те, кого в воронке уже нет.
  const archiveRows = archived.error ? [] : archived.data || [];
  if (archiveRows.length) {
    const byReason = new Map();
    for (const row of archiveRows) { const reason = row.reason || "Удалён без причины"; byReason.set(reason, (byReason.get(reason) || 0) + 1); }
    const foot = dashboardEl("div", "dash-funnel-foot");
    const reasons = dashboardEl("small");
    [...byReason].sort((a, b) => b[1] - a[1]).forEach(([reason, count], index) => { reasons.append(index ? " · " : "", dashboardEl("span", "", reason), " " + count); });
    foot.append(dashboardEl("span", "", "В архиве"), dashboardEl("b", "", String(archiveRows.length)), reasons);
    funnel.appendChild(foot);
  }
  // Поступления по дням (14 дней)
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(tashkentDateKey(new Date(Date.now() - i * 24 * 60 * 60 * 1000)));
  const perDay = new Map(days.map((key) => [key, 0]));
  for (const row of paymentRows) { const key = tashkentDateKey(new Date(row.paid_at)); if (perDay.has(key)) perDay.set(key, perDay.get(key) + Number(row.amount)); }
  const chart = dashboardEl("section", "dash-card");
  chart.appendChild(dashboardEl("h2", "", "Оплаты в CRM по дням"));
  const maxDay = Math.max(1, ...perDay.values());
  const columns = dashboardEl("div", "dash-columns");
  for (const [key, amount] of perDay) {
    const column = dashboardEl("div", "dash-column");
    const fill = dashboardEl("i"); fill.style.height = Math.max(amount ? 4 : 0, Math.round(amount / maxDay * 100)) + "%";
    fill.title = key.slice(5).split("-").reverse().join(".") + " · " + moneyText(amount);
    column.append(fill, dashboardEl("small", "", key.slice(8)));
    columns.appendChild(column);
  }
  chart.appendChild(columns);
  const twoCols = dashboardEl("div", "dash-two");
  twoCols.append(funnel, chart);
  page.appendChild(twoCols);

  // Долги
  const debts = dashboardEl("section", "dash-card");
  debts.appendChild(dashboardEl("h2", "", "Крупнейшие долги"));
  if (!debtors.length) debts.appendChild(dashboardEl("p", "subtle", "Долгов нет."));
  for (const item of debtors.slice(0, 10)) {
    const row = dashboardEl("button", "dash-row"); row.type = "button";
    const who = dashboardEl("span", "dash-row-main");
    who.append(dashboardEl("b", "", String(item.record?.values?.["Имя"] || "Без имени")), dashboardEl("small", "", String(item.record?.values?.["Телефон"] || "—")));
    row.append(who, dashboardEl("span", "dash-row-sub", moneyText(item.paid) + " / " + moneyText(item.price)), dashboardEl("b", "dash-row-debt", moneyText(item.debt)));
    row.onclick = () => { if (item.record) openStudentCard(tab, item.record, () => renderDashboard()); };
    debts.appendChild(row);
  }
  // Платежи — в блоке «Поступления» вверху (все источники, по дате оплаты); здесь только долги.
  page.appendChild(debts);
}
// ---------- Поступления по месяцам (решения владельца 2026-11-30) ----------
// Отчёт считает база (crm_money_report): оплаты в CRM, бот Super Intellekt Kids, Payme и квитанции, которые не
// привязаны к этим оплатам. Месяц — по Ташкенту. Расходы: 10% операторам и 20% учителям (начислено за месяц) и
// реклама (вводит руководитель вместе с планом). Сверка — квитанции, похожие на платежи CRM (тот же телефон).
const moneySourceLabels = { crm: "Оплаты в CRM", bot: "Бот Super Intellekt Kids", payme: "Payme", receipt: "Квитанции" };
const moneyDirectionLabels = { course: "Обучение", trial: "Пробные уроки", other: "Другое" };
const moneyMethodLabels = { cash: "Наличные", card: "Карта", click: "Click", payme: "Payme", transfer: "Перевод", unknown: "Не указан", refund: "Возврат" };
const moneyMonthNames = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const moneyMonthShort = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
function moneyMonthKey(date) { return tashkentDateKey(date).slice(0, 8) + "01"; }
function moneyShiftMonth(key, delta) {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + delta, 1)).toISOString().slice(0, 8) + "01";
}
function moneyMonthLabel(key) { const [year, month] = key.split("-").map(Number); return moneyMonthNames[month - 1] + " " + year; }
function moneyDayText(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit" }).formatToParts(date).map((part) => [part.type, part.value]));
  return parts.day + "." + parts.month;
}
// Полосы разреза: подпись, полоса, сумма и доля.
function moneyBreakdown(title, map, labels) {
  const card = dashboardEl("section", "money-breakdown");
  card.appendChild(dashboardEl("h3", "", title));
  const entries = Object.entries(map || {}).map(([key, value]) => [key, Number(value) || 0]).filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) { card.appendChild(dashboardEl("p", "subtle", "Поступлений нет.")); return card; }
  const max = entries[0][1], sum = entries.reduce((total, [, value]) => total + value, 0);
  for (const [key, value] of entries) {
    const row = dashboardEl("div", "money-bar-row");
    const bar = dashboardEl("div", "dash-bar"), fill = dashboardEl("i", "is-money");
    fill.style.width = Math.max(3, Math.round(value / max * 100)) + "%";
    bar.appendChild(fill);
    row.append(dashboardEl("span", "money-bar-label", labels[key] || key), bar, dashboardEl("b", "", moneyText(value)), dashboardEl("small", "", Math.round(value / sum * 100) + "%"));
    card.appendChild(row);
  }
  return card;
}
async function renderMoneyBlock(host) {
  const current = moneyMonthKey(new Date());
  const month = dashboardState.month && dashboardState.month <= current ? dashboardState.month : current;
  dashboardState.month = month;
  host.textContent = "";
  const head = dashboardEl("div", "money-head");
  const title = dashboardEl("div", "money-title");
  title.append(dashboardEl("h2", "", "Поступления"), dashboardEl("p", "subtle", "CRM, бот, Payme и квитанции — без двойного счёта."));
  const nav = dashboardEl("div", "money-month");
  const prev = dashboardEl("button", "icon-button", "‹"); prev.type = "button"; prev.setAttribute("aria-label", "Прошлый месяц");
  const next = dashboardEl("button", "icon-button", "›"); next.type = "button"; next.setAttribute("aria-label", "Следующий месяц");
  next.disabled = month >= current;
  prev.onclick = () => { dashboardState.month = moneyShiftMonth(month, -1); renderMoneyBlock(host); };
  next.onclick = () => { if (month < current) { dashboardState.month = moneyShiftMonth(month, 1); renderMoneyBlock(host); } };
  nav.append(prev, dashboardEl("b", "money-month-name", moneyMonthLabel(month)), next);
  head.append(title, nav);
  host.appendChild(head);
  const loading = dashboardEl("div", "loading-row", "Загрузка…");
  host.appendChild(loading);
  const result = await db.rpc("crm_money_report", { p_month: month });
  if (dashboardState.month !== month || !host.isConnected) return; // за это время открыли другой месяц или ушли со страницы
  loading.remove();
  if (result.data?.error === "forbidden") { host.remove(); return; } // у сотрудника нет раздела «Поступления»
  if (result.error || !result.data?.ok) { host.appendChild(dashboardEl("div", "message error", "Не удалось загрузить поступления. Обновите страницу.")); return; }
  const report = result.data;
  const total = Number(report.total) || 0, prevTotal = Number(report.prev_total) || 0, plan = Number(report.plan) || 0;

  const main = dashboardEl("div", "money-main");
  const totalBox = dashboardEl("div", "money-total");
  totalBox.append(dashboardEl("span", "", "Поступило за месяц"), dashboardEl("b", "", moneyText(total)));
  const diff = dashboardEl("small", "money-diff");
  if (prevTotal > 0) {
    const pct = Math.round((total - prevTotal) / prevTotal * 100);
    diff.classList.add(pct >= 0 ? "is-up" : "is-down");
    diff.append(dashboardEl("b", "", (pct >= 0 ? "▲ " : "▼ ") + Math.abs(pct) + "%"), " ", dashboardEl("span", "", "к прошлому месяцу"), " · ", moneyText(prevTotal));
  } else diff.appendChild(dashboardEl("span", "", "В прошлом месяце поступлений не было"));
  totalBox.appendChild(diff);
  if (Number(report.refunds) < 0) {
    const refunds = dashboardEl("small", "money-refunds");
    refunds.append(dashboardEl("span", "", "Возвраты"), " ", moneyText(-Number(report.refunds)));
    totalBox.appendChild(refunds);
  }
  const planBox = dashboardEl("div", "money-plan");
  const planHead = dashboardEl("div", "money-plan-head");
  const planLabel = dashboardEl("span"); planLabel.append(dashboardEl("span", "", "План на месяц"), " ", dashboardEl("b", "", plan ? moneyText(plan) : "не задан"));
  const edit = dashboardEl("button", "button secondary money-edit", plan ? "Изменить" : "Задать план");
  edit.type = "button";
  edit.onclick = () => openMoneyMonthDialog(month, report, () => renderMoneyBlock(host));
  // «Chiqim» (решение владельца 2026-12-14): кнопка расхода — рядом с планом; после записи открывается месяц расхода.
  const addExpense = dashboardEl("button", "button primary money-edit money-add-expense", "+ Расход");
  addExpense.type = "button";
  addExpense.onclick = () => openExpenseDialog(month, report, (key) => { dashboardState.month = key; renderMoneyBlock(host); });
  const planActions = dashboardEl("div", "money-plan-actions");
  planActions.append(edit, addExpense);
  planHead.append(planLabel, planActions);
  planBox.appendChild(planHead);
  if (plan) {
    const pct = Math.round(total / plan * 100);
    const bar = dashboardEl("div", "money-plan-bar"), fill = dashboardEl("i");
    fill.style.width = Math.min(100, Math.max(0, pct)) + "%";
    bar.appendChild(fill);
    const foot = dashboardEl("small", "money-plan-foot");
    foot.append(dashboardEl("span", "", "Выполнено"), " ", dashboardEl("b", "", pct + "%"), " · ");
    if (plan > total) foot.append(dashboardEl("span", "", "осталось"), " ", dashboardEl("b", "", moneyText(plan - total)));
    else foot.appendChild(dashboardEl("span", "", "План выполнен"));
    planBox.append(bar, foot);
  }
  // Прогноз только для текущего месяца и не в первые дни: по среднему за прошедшие дни.
  if (month === current) {
    const day = Number(tashkentDateKey(new Date()).slice(8, 10));
    const [year, monthNo] = month.split("-").map(Number);
    const days = new Date(Date.UTC(year, monthNo, 0)).getUTCDate();
    if (day >= 3 && total > 0) {
      const forecast = dashboardEl("small", "money-forecast");
      forecast.append(dashboardEl("span", "", "Прогноз на конец месяца"), " ", dashboardEl("b", "", moneyText(Math.round(total / day * days))));
      planBox.appendChild(forecast);
    }
  }
  main.append(totalBox, planBox);
  host.appendChild(main);

  // Расходы: 10% операторам и 20% учителям база начисляет сама, остальное — «Chiqim» (зарплаты, реклама, прочее).
  const expenses = report.expenses || {};
  const operators = Number(expenses.operators) || 0, teachers = Number(expenses.teachers) || 0;
  const chiqim = Number(expenses.chiqim) || 0;
  const profit = total - operators - teachers - chiqim;
  const tiles = dashboardEl("div", "dash-tiles money-tiles");
  tiles.append(
    dashboardTile("Операторам 10%", moneyText(operators), "Начислено за месяц"),
    dashboardTile("Учителям 20%", moneyText(teachers), "Начислено за месяц"),
    dashboardTile("Расходы", moneyText(chiqim), "Зарплаты, реклама, прочее"),
    dashboardTile("Чистая прибыль", moneyText(profit), "Поступления минус расходы", profit >= 0 ? "good" : "bad"),
  );
  host.appendChild(tiles);
  host.appendChild(moneyExpensesList(report, () => renderMoneyBlock(host)));

  const grid = dashboardEl("div", "money-grid");
  grid.append(
    moneyBreakdown("По направлениям", report.by_direction, moneyDirectionLabels),
    moneyBreakdown("По способам оплаты", report.by_method, moneyMethodLabels),
    moneyBreakdown("Откуда деньги", Object.fromEntries(Object.entries(report.by_source || {}).filter(([, value]) => Number(value) > 0)), moneySourceLabels),
  );
  host.appendChild(grid);

  // Шесть месяцев по столбикам; выбранный — ярче.
  const chart = dashboardEl("section", "money-months");
  chart.appendChild(dashboardEl("h3", "", "По месяцам"));
  const columns = dashboardEl("div", "dash-columns money-columns");
  const monthsData = Array.isArray(report.months) ? report.months : [];
  const maxMonth = Math.max(1, ...monthsData.map((row) => Number(row.total) || 0));
  for (const row of monthsData) {
    const amount = Number(row.total) || 0;
    const column = dashboardEl("button", "dash-column" + (row.m === month ? " is-current" : ""));
    column.type = "button";
    column.title = moneyMonthLabel(row.m) + " · " + moneyText(amount);
    const fill = dashboardEl("i"); fill.style.height = Math.max(amount ? 4 : 0, Math.round(amount / maxMonth * 100)) + "%";
    column.append(dashboardEl("em", "", amount ? String(Math.round(amount / 100000) / 10).replace(".", ",") + " млн" : ""), fill, dashboardEl("small", "", moneyMonthShort[Number(row.m.slice(5, 7)) - 1]));
    column.onclick = () => { dashboardState.month = row.m; renderMoneyBlock(host); };
    columns.appendChild(column);
  }
  chart.appendChild(columns);
  host.appendChild(chart);

  const suspects = Array.isArray(report.suspects) ? report.suspects : [];
  if (suspects.length) host.appendChild(moneyReconcile(suspects, () => renderMoneyBlock(host)));

  host.appendChild(moneyPaymentsList(Array.isArray(report.items) ? report.items : [], () => renderMoneyBlock(host)));
}
// Все платежи месяца (решение владельца 2026-11-30: «кто добавил, какой платёж поступил и откуда»): по дате оплаты —
// у квитанции это её дата, у связанного с квитанцией платежа CRM — дата квитанции; новые сверху (порядок задаёт база).
// Фильтр по источнику; длинный список — по кнопке.
function moneyWhenText(iso) {
  const time = callbackTimeText(iso);
  return time.endsWith(" 00:00") ? time.slice(0, 5) : time;
}
function moneyPaymentsList(items, onChange) {
  const list = dashboardEl("section", "money-list");
  const head = dashboardEl("div", "money-list-head");
  const title = dashboardEl("h3"); title.append(dashboardEl("span", "", "Все платежи месяца"), " ", dashboardEl("small", "", String(items.length)));
  head.append(title, dashboardEl("p", "subtle", "По дате оплаты, новые сверху. У платежа с квитанцией — дата квитанции."));
  list.appendChild(head);
  if (!items.length) { list.appendChild(dashboardEl("p", "subtle", "В этом месяце платежей нет.")); return list; }
  const sources = ["crm", "bot", "payme", "receipt"].filter((src) => items.some((item) => item.src === src));
  let filter = "all", open = false;
  const chips = dashboardEl("div", "money-filters");
  const body = dashboardEl("div", "money-rows");
  const row = (item) => {
    const node = dashboardEl("div", "money-row" + (Number(item.amount) < 0 ? " is-refund" : ""));
    const main = dashboardEl("div", "money-row-main");
    const what = dashboardEl("small", "money-row-what");
    what.append(dashboardEl("b", "", moneyWhenText(item.at)), " · ", dashboardEl("span", "", moneyDirectionLabels[item.direction] || item.direction));
    if (item.note) what.append(" · ", dashboardEl("span", "", String(item.note)));
    const from = dashboardEl("small", "money-row-from");
    from.append(dashboardEl("span", "money-row-label", "Откуда"), " ", dashboardEl("span", "money-src is-" + item.src, moneySourceLabels[item.src] || item.src), " · ", dashboardEl("span", "", moneyMethodLabels[item.method] || item.method));
    if (item.receipt_no) from.append(" · ", dashboardEl("span", "money-receipt-no", "🧾 №" + item.receipt_no));
    const by = dashboardEl("small", "money-row-by");
    by.append(dashboardEl("span", "money-row-label", "Внёс"), " ", dashboardEl("span", "", String(item.added_by || "—")));
    main.append(dashboardEl("b", "money-row-who", String(item.who || "").trim() || "Без имени"), what, from, by);
    const side = dashboardEl("div", "money-row-side");
    side.appendChild(dashboardEl("b", Number(item.amount) < 0 ? "dash-row-debt" : "dash-row-paid", moneyText(item.amount)));
    // Удалить можно платёж CRM и квитанцию; оплаты бота и Payme исправляют в «Boshqaruv» (там баланс семьи и доли).
    if (item.src === "crm" || item.src === "receipt") {
      const del = dashboardEl("button", "money-row-del", "Удалить");
      del.type = "button"; del.title = "Удалить платёж";
      del.onclick = () => openMoneyCancelDialog(item, onChange);
      side.appendChild(del);
    }
    node.append(main, side);
    return node;
  };
  const draw = () => {
    body.textContent = "";
    const shown = items.filter((item) => filter === "all" || item.src === filter);
    shown.slice(0, open ? shown.length : 15).forEach((item) => body.appendChild(row(item)));
    if (!open && shown.length > 15) {
      const more = dashboardEl("button", "button secondary money-more", "Показать все");
      more.type = "button";
      more.onclick = () => { open = true; draw(); };
      body.appendChild(more);
    }
    chips.querySelectorAll("button").forEach((button) => { const on = button.dataset.src === filter; button.classList.toggle("is-active", on); button.setAttribute("aria-pressed", String(on)); });
  };
  if (sources.length > 1) {
    [["all", "Все"], ...sources.map((src) => [src, moneySourceLabels[src]])].forEach(([src, label]) => {
      const count = src === "all" ? items.length : items.filter((item) => item.src === src).length;
      const button = dashboardEl("button", "money-filter");
      button.type = "button"; button.dataset.src = src;
      button.append(dashboardEl("span", "", label), dashboardEl("b", "", String(count)));
      button.onclick = () => { filter = src; open = false; draw(); };
      chips.appendChild(button);
    });
    list.appendChild(chips);
  }
  list.appendChild(body);
  draw();
  return list;
}
// «Удалить платёж» (просьба владельца 2026-11-30): база ничего не стирает — платёж CRM отменяется, квитанция
// тоже (причина обязательна, как в Kvitansiya). Связанная квитанция платежа CRM остаётся и считается отдельно.
function openMoneyCancelDialog(item, onDone) {
  document.getElementById("moneyCancelDialog")?.remove();
  const isReceipt = item.src === "receipt";
  const dialog = document.createElement("dialog");
  dialog.id = "moneyCancelDialog"; dialog.className = "callback-dialog money-dialog";
  dialog.addEventListener("cancel", () => dialog.remove());
  dialog.innerHTML = '<form method="dialog" class="callback-form"><div><h2>Удалить платёж?</h2><p class="subtle money-cancel-what"></p></div>'
    + '<p class="call-info money-cancel-info"></p>'
    + '<label class="callback-calendar"><span class="money-cancel-label"></span><textarea class="script-input script-textarea" id="moneyCancelReason" rows="2" maxlength="300"></textarea></label>'
    + '<div class="callback-message hidden" id="moneyCancelMessage" role="status"></div>'
    + '<div class="callback-actions"><button type="button" class="button danger" id="moneyCancelYes">Удалить</button><button type="button" class="button secondary" id="moneyCancelNo">Не удалять</button></div></form>';
  document.body.appendChild(dialog);
  const q = (selector) => dialog.querySelector(selector);
  const what = q(".money-cancel-what");
  what.append(dashboardEl("b", "", String(item.who || "").trim() || "Без имени"), " · " + moneyText(item.amount) + " · " + moneyWhenText(item.at) + " · ", dashboardEl("span", "", moneySourceLabels[item.src] || item.src));
  if (item.receipt_no) what.append(" · 🧾 №" + item.receipt_no);
  const info = q(".money-cancel-info");
  info.appendChild(dashboardEl("span", "", isReceipt
    ? "Квитанция будет отменена, как в Kvitansiya, и перестанет считаться в поступлениях. Её номер останется в книге квитанций."
    : "Платёж пропадёт из поступлений и долгов. В карточке ученика он останется как отменённый."));
  if (!isReceipt && item.linked) info.append(" ", dashboardEl("span", "", "У платежа есть квитанция — она останется и будет считаться отдельно. Если денег не было, удалите и её."));
  q(".money-cancel-label").textContent = isReceipt ? "Причина (обязательно)" : "Причина (необязательно)";
  const say = (text) => { q("#moneyCancelMessage").textContent = text; q("#moneyCancelMessage").classList.toggle("hidden", !text); };
  const finish = () => { dialog.close(); dialog.remove(); };
  q("#moneyCancelNo").onclick = finish;
  q("#moneyCancelYes").onclick = async () => {
    const reason = q("#moneyCancelReason").value.trim();
    if (isReceipt && reason.length < 3) { say("Напишите причину — хотя бы 3 буквы."); return; }
    const buttons = dialog.querySelectorAll("button");
    buttons.forEach((button) => { button.disabled = true; });
    const result = await db.rpc("crm_money_cancel", { p_src: item.src, p_ref: item.ref, p_reason: reason || null });
    buttons.forEach((button) => { button.disabled = false; });
    const error = result.error ? "failed" : result.data?.ok ? "" : result.data?.error || "failed";
    if (error) {
      say(error === "forbidden" ? "Нет прав на этот раздел."
        : error === "not_found" ? "Платёж не найден — возможно, его уже удалили. Обновите страницу."
        : error === "bot_receipt" ? "Эту квитанцию выписал бот — исправьте оплату в «Boshqaruv»."
        : error === "reason" ? "Напишите причину — хотя бы 3 буквы."
        : "Не удалось удалить. Попробуйте ещё раз.");
      return;
    }
    finish(); toast("Платёж удалён"); onDone();
  };
  dialog.showModal();
}
// ---------- «Chiqim»: расходы месяца (решения владельца 2026-12-14, опрос) ----------
// Кнопка «+ Расход» рядом с «Задать план»; статьи — зарплата сотрудников, реклама (вместо прежней плитки «Реклама»),
// материалы и прочее. 10% операторам и 20% учителям база считает сама — в «Chiqim» их не вносят. Вносят руководитель
// и сотрудники с разделом «Поступления» (crm_expense_add); «Удалить» ничего не стирает (crm_expense_cancel).
const moneyExpenseLabels = { salary: "Зарплата", ads: "Реклама", other: "Прочее" };
const moneyExpenseWho = {
  salary: ["Кому (сотрудник)", "Имя сотрудника"],
  ads: ["Где реклама (необязательно)", "Instagram, Facebook, Telegram…"],
  other: ["За что", "Например: бумага, маркеры, аренда зала"],
};
const moneyExpenseHints = {
  salary: "10% операторам и 20% учителям CRM считает сама — их сюда не вносите.",
  ads: "Реклама за месяц или за одну кампанию — как вам удобнее.",
  other: "Материалы, аренда, связь и всё остальное.",
};
// Подсказку в поле (placeholder) наблюдатель перевода не видит, если она меняется после показа — переводим сами.
function moneyTr(text) { return state.language === "uz" ? uzText(text) : text; }
function moneyExpensesList(report, onChange) {
  const items = Array.isArray(report.expense_items) ? report.expense_items : [];
  const expenses = report.expenses || {};
  const list = dashboardEl("section", "money-list money-expenses");
  const head = dashboardEl("div", "money-list-head");
  const title = dashboardEl("h3"); title.append(dashboardEl("span", "", "Расходы месяца"), " ", dashboardEl("small", "", String(items.length)));
  head.appendChild(title);
  const sums = dashboardEl("div", "money-expense-sums");
  for (const key of ["salary", "ads", "other"]) {
    const sum = dashboardEl("span", "money-expense-sum is-" + key);
    sum.append(dashboardEl("span", "", moneyExpenseLabels[key]), " ", dashboardEl("b", "", moneyText(expenses[key])));
    sums.appendChild(sum);
  }
  head.appendChild(sums);
  list.appendChild(head);
  if (!items.length) {
    list.appendChild(dashboardEl("p", "subtle money-expense-empty", "В этом месяце расходов нет. Нажмите «+ Расход», чтобы записать зарплату, рекламу или другой расход."));
    return list;
  }
  const body = dashboardEl("div", "money-rows");
  let open = false;
  const row = (item) => {
    const node = dashboardEl("div", "money-row money-expense-row");
    const main = dashboardEl("div", "money-row-main");
    main.appendChild(dashboardEl("b", "money-row-who", String(item.recipient || "").trim() || moneyExpenseLabels[item.category] || "—"));
    const what = dashboardEl("small", "money-row-what");
    what.append(dashboardEl("b", "", moneyDayText(item.at)), " · ", dashboardEl("span", "money-expense-cat is-" + item.category, moneyExpenseLabels[item.category] || item.category));
    if (item.method && moneyMethodLabels[item.method]) what.append(" · ", dashboardEl("span", "", moneyMethodLabels[item.method]));
    main.appendChild(what);
    if (item.note) main.appendChild(dashboardEl("small", "money-expense-note", String(item.note)));
    const by = dashboardEl("small", "money-row-by");
    by.append(dashboardEl("span", "money-row-label", "Внёс"), " ", dashboardEl("span", "", String(item.added_by || "—")));
    main.appendChild(by);
    const side = dashboardEl("div", "money-row-side");
    side.appendChild(dashboardEl("b", "money-expense-amount", "−" + moneyText(item.amount)));
    const del = dashboardEl("button", "money-row-del", "Удалить");
    del.type = "button"; del.title = "Удалить расход";
    del.onclick = () => openExpenseCancelDialog(item, onChange);
    side.appendChild(del);
    node.append(main, side);
    return node;
  };
  const draw = () => {
    body.textContent = "";
    items.slice(0, open ? items.length : 10).forEach((item) => body.appendChild(row(item)));
    if (!open && items.length > 10) {
      const more = dashboardEl("button", "button secondary money-more", "Показать все");
      more.type = "button";
      more.onclick = () => { open = true; draw(); };
      body.appendChild(more);
    }
  };
  list.appendChild(body);
  draw();
  return list;
}
// «+ Расход»: статья, сумма, кому / где / за что, дата, способ, заметка. Сегодня — время сейчас, прошлый день — полдень
// по Ташкенту (как у платежей). Открыт прошлый месяц — дата по умолчанию последний день этого месяца.
function openExpenseDialog(month, report, onSaved) {
  document.getElementById("moneyExpenseDialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = "moneyExpenseDialog"; dialog.className = "callback-dialog money-dialog money-expense-dialog";
  dialog.addEventListener("cancel", () => dialog.remove());
  dialog.innerHTML = '<form method="dialog" class="callback-form"><div><h2>Новый расход</h2><p class="subtle">Зарплата, реклама или другой расход</p></div>'
    + '<div class="money-expense-cats" role="group" aria-label="Статья расхода">'
    + '<button type="button" class="money-filter" data-cat="salary">Зарплата</button>'
    + '<button type="button" class="money-filter" data-cat="ads">Реклама</button>'
    + '<button type="button" class="money-filter" data-cat="other">Прочее</button></div>'
    + '<label class="callback-calendar"><span>Сумма (so‘m)</span><input type="text" inputmode="numeric" id="moneyExpenseAmount" autocomplete="off"></label>'
    + '<label class="callback-calendar"><span id="moneyExpenseWhoLabel"></span><input type="text" id="moneyExpenseWho" maxlength="120" autocomplete="off" list="moneyExpenseWhoList"></label>'
    + '<datalist id="moneyExpenseWhoList"></datalist>'
    + '<div class="money-expense-pair"><label class="callback-calendar"><span>Дата</span><input type="date" id="moneyExpenseDate"></label>'
    + '<label class="callback-calendar"><span>Способ</span><select id="moneyExpenseMethod"><option value="">Не указан</option><option value="cash">Наличные</option><option value="card">Карта</option><option value="transfer">Перевод</option></select></label></div>'
    + '<label class="callback-calendar"><span>Заметка (необязательно)</span><input type="text" id="moneyExpenseNote" maxlength="500" autocomplete="off"></label>'
    + '<p class="call-info" id="moneyExpenseHint"></p>'
    + '<div class="callback-message hidden" id="moneyExpenseMessage" role="status"></div>'
    + '<div class="callback-actions"><button type="button" class="button primary" id="moneyExpenseSave">Сохранить</button><button type="button" class="button secondary" id="moneyExpenseClose">Отмена</button></div></form>';
  document.body.appendChild(dialog);
  const q = (selector) => dialog.querySelector(selector);
  const amountInput = q("#moneyExpenseAmount"), whoInput = q("#moneyExpenseWho"), dateInput = q("#moneyExpenseDate");
  const say = (text) => { q("#moneyExpenseMessage").textContent = text; q("#moneyExpenseMessage").classList.toggle("hidden", !text); };
  const recipients = report.expense_recipients || {};
  let category = "salary";
  const pick = (next) => {
    category = next;
    dialog.querySelectorAll("[data-cat]").forEach((button) => { const on = button.dataset.cat === next; button.classList.toggle("is-active", on); button.setAttribute("aria-pressed", String(on)); });
    q("#moneyExpenseWhoLabel").textContent = moneyExpenseWho[next][0];
    whoInput.placeholder = moneyTr(moneyExpenseWho[next][1]);
    q("#moneyExpenseHint").textContent = moneyExpenseHints[next];
    const options = q("#moneyExpenseWhoList");
    options.textContent = "";
    (Array.isArray(recipients[next]) ? recipients[next] : []).forEach((name) => { const option = document.createElement("option"); option.value = String(name); options.appendChild(option); });
    say("");
  };
  dialog.querySelectorAll("[data-cat]").forEach((button) => { button.onclick = () => pick(button.dataset.cat); });
  pick("salary");
  const today = tashkentDateKey(new Date());
  const [year, monthNo] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNo, 0)).toISOString().slice(0, 10);
  dateInput.max = today;
  dateInput.value = lastDay < today ? lastDay : today;
  amountInput.addEventListener("blur", () => formatMoneyInput(amountInput));
  const finish = () => { dialog.close(); dialog.remove(); };
  q("#moneyExpenseClose").onclick = finish;
  q("#moneyExpenseSave").onclick = async () => {
    formatMoneyInput(amountInput);
    const amount = moneyInputValue(amountInput);
    if (!amount) { say("Укажите сумму."); return; }
    const who = whoInput.value.trim();
    if (category === "salary" && !who) { say("Напишите, кому выплата."); return; }
    if (category === "other" && !who) { say("Напишите, за что расход."); return; }
    const day = dateInput.value || today;
    const now = tashkentDateKey(new Date());
    if (day > now) { say("Дата не может быть в будущем."); return; }
    const spentAt = day === now ? new Date().toISOString() : new Date(day + "T12:00:00+05:00").toISOString();
    const button = q("#moneyExpenseSave");
    button.disabled = true;
    const result = await db.rpc("crm_expense_add", {
      p_category: category, p_amount: amount, p_spent_at: spentAt,
      p_recipient: who || null, p_method: q("#moneyExpenseMethod").value || null, p_note: q("#moneyExpenseNote").value.trim() || null,
    });
    button.disabled = false;
    const error = result.error ? "failed" : result.data?.ok ? "" : result.data?.error || "failed";
    if (error) {
      say(error === "forbidden" ? "Нет прав на этот раздел."
        : error === "amount" ? "Укажите сумму."
        : error === "recipient" ? (category === "salary" ? "Напишите, кому выплата." : "Напишите, за что расход.")
        : error === "date" ? "Проверьте дату: не в будущем и не раньше чем год назад."
        : "Не удалось сохранить. Попробуйте ещё раз.");
      return;
    }
    finish(); toast("Расход записан"); onSaved(day.slice(0, 8) + "01");
  };
  dialog.showModal();
  amountInput.focus();
}
function openExpenseCancelDialog(item, onDone) {
  document.getElementById("moneyExpenseCancelDialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = "moneyExpenseCancelDialog"; dialog.className = "callback-dialog money-dialog";
  dialog.addEventListener("cancel", () => dialog.remove());
  dialog.innerHTML = '<form method="dialog" class="callback-form"><div><h2>Удалить расход?</h2><p class="subtle money-cancel-what"></p></div>'
    + '<p class="call-info">Расход пропадёт из отчёта и из чистой прибыли. В базе он останется как отменённый.</p>'
    + '<label class="callback-calendar"><span>Причина (необязательно)</span><textarea class="script-input script-textarea" id="moneyExpenseCancelReason" rows="2" maxlength="300"></textarea></label>'
    + '<div class="callback-message hidden" id="moneyExpenseCancelMessage" role="status"></div>'
    + '<div class="callback-actions"><button type="button" class="button danger" id="moneyExpenseCancelYes">Удалить</button><button type="button" class="button secondary" id="moneyExpenseCancelNo">Не удалять</button></div></form>';
  document.body.appendChild(dialog);
  const q = (selector) => dialog.querySelector(selector);
  q(".money-cancel-what").append(dashboardEl("b", "", String(item.recipient || "").trim() || moneyExpenseLabels[item.category] || "—"),
    " · " + moneyText(item.amount) + " · " + moneyDayText(item.at) + " · ", dashboardEl("span", "", moneyExpenseLabels[item.category] || item.category));
  const say = (text) => { q("#moneyExpenseCancelMessage").textContent = text; q("#moneyExpenseCancelMessage").classList.toggle("hidden", !text); };
  const finish = () => { dialog.close(); dialog.remove(); };
  q("#moneyExpenseCancelNo").onclick = finish;
  q("#moneyExpenseCancelYes").onclick = async () => {
    const buttons = dialog.querySelectorAll("button");
    buttons.forEach((button) => { button.disabled = true; });
    const result = await db.rpc("crm_expense_cancel", { p_id: item.id, p_reason: q("#moneyExpenseCancelReason").value.trim() || null });
    buttons.forEach((button) => { button.disabled = false; });
    const error = result.error ? "failed" : result.data?.ok ? "" : result.data?.error || "failed";
    if (error) {
      say(error === "forbidden" ? "Нет прав на этот раздел."
        : error === "not_found" ? "Расход не найден — возможно, его уже удалили. Обновите страницу."
        : "Не удалось удалить. Попробуйте ещё раз.");
      return;
    }
    finish(); toast("Расход удалён"); onDone();
  };
  dialog.showModal();
}
// Сверка: квитанция с тем же телефоном, что у платежа в CRM, — возможно, это одни и те же деньги.
function moneyReconcile(suspects, onChange) {
  const box = dashboardEl("section", "money-reconcile");
  const head = dashboardEl("h3"); head.append(dashboardEl("span", "", "Сверка квитанций"), " ", dashboardEl("small", "", String(suspects.length)));
  box.append(head, dashboardEl("p", "subtle", "Квитанция и платёж в CRM с одним телефоном. Если это одни и те же деньги — нажмите «Одна оплата», и сумма не посчитается дважды."));
  const link = async (button, receipt, payment, linkIt) => {
    box.querySelectorAll("button").forEach((node) => { node.disabled = true; });
    const result = await db.rpc("crm_receipt_link", { p_receipt: receipt, p_payment: payment, p_link: linkIt });
    if (result.error || !result.data?.ok) {
      box.querySelectorAll("button").forEach((node) => { node.disabled = false; });
      toast("Не удалось сохранить. Обновите страницу.");
      return;
    }
    toast(linkIt ? "Связано: одна оплата" : "Отмечено: разные деньги");
    onChange();
  };
  for (const suspect of suspects) {
    const card = dashboardEl("div", "money-suspect");
    const top = dashboardEl("div", "money-suspect-top");
    const what = dashboardEl("span");
    what.append(dashboardEl("span", "", "Квитанция"), " №" + (suspect.receipt_no || "—") + " · " + moneyDayText(suspect.at) + " · ", dashboardEl("b", "", moneyText(suspect.amount)), " · " + String(suspect.who || ""));
    top.appendChild(what);
    card.appendChild(top);
    const candidates = Array.isArray(suspect.candidates) ? suspect.candidates : [];
    for (const payment of candidates) {
      const row = dashboardEl("div", "money-candidate");
      const text = dashboardEl("span");
      text.append(dashboardEl("span", "", "Платёж в CRM"), " · " + moneyDayText(payment.at) + " · ", dashboardEl("b", "", moneyText(payment.amount)));
      if (payment.linked) text.append(" · ", dashboardEl("em", "", "уже с квитанцией"));
      const yes = dashboardEl("button", "button secondary", "Одна оплата"); yes.type = "button";
      yes.onclick = () => link(yes, suspect.receipt, payment.id, true);
      row.append(text, yes);
      card.appendChild(row);
    }
    const no = dashboardEl("button", "money-different", "Это разные деньги"); no.type = "button";
    no.onclick = async () => {
      box.querySelectorAll("button").forEach((node) => { node.disabled = true; });
      const results = await Promise.all(candidates.map((payment) => db.rpc("crm_receipt_link", { p_receipt: suspect.receipt, p_payment: payment.id, p_link: false })));
      if (results.some((result) => result.error || !result.data?.ok)) { box.querySelectorAll("button").forEach((node) => { node.disabled = false; }); toast("Не удалось сохранить. Обновите страницу."); return; }
      toast("Отмечено: разные деньги");
      onChange();
    };
    card.appendChild(no);
    box.appendChild(card);
  }
  return box;
}
function openMoneyMonthDialog(month, report, onSaved) {
  document.getElementById("moneyMonthDialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = "moneyMonthDialog"; dialog.className = "callback-dialog money-dialog";
  dialog.addEventListener("cancel", () => dialog.remove());
  // Реклама с 2026-12-14 — расход в «Chiqim» («+ Расход»), поэтому здесь только план выручки.
  dialog.innerHTML = '<form method="dialog" class="callback-form"><div><h2>План на месяц</h2><p class="subtle" id="moneyDialogMonth"></p></div>'
    + '<label class="callback-calendar"><span>План выручки на месяц (so‘m)</span><input type="text" inputmode="numeric" id="moneyPlanInput" autocomplete="off"></label>'
    + '<p class="call-info">Пустое поле — план не задан. Расходы записывайте кнопкой «+ Расход».</p>'
    + '<div class="callback-message hidden" id="moneyMonthMessage" role="status"></div>'
    + '<div class="callback-actions"><button type="button" class="button primary" id="moneyMonthSave">Сохранить</button><button type="button" class="button secondary" id="moneyMonthClose">Закрыть</button></div></form>';
  document.body.appendChild(dialog);
  const q = (selector) => dialog.querySelector(selector);
  q("#moneyDialogMonth").textContent = moneyMonthLabel(month);
  const planInput = q("#moneyPlanInput");
  if (report.plan != null) { planInput.value = String(report.plan); formatMoneyInput(planInput); }
  planInput.addEventListener("blur", () => formatMoneyInput(planInput));
  const say = (text) => { q("#moneyMonthMessage").textContent = text; q("#moneyMonthMessage").classList.toggle("hidden", !text); };
  const finish = () => { dialog.close(); dialog.remove(); };
  q("#moneyMonthClose").onclick = finish;
  q("#moneyMonthSave").onclick = async () => {
    const valueOf = (input) => (input.value.trim() ? moneyInputValue(input) : null);
    const button = q("#moneyMonthSave");
    button.disabled = true;
    const result = await db.rpc("crm_money_set_month", { p_month: month, p_plan: valueOf(planInput), p_ads: null });
    button.disabled = false;
    if (result.error || !result.data?.ok) { say(result.data?.error === "forbidden" ? "Нет прав на этот раздел." : "Не удалось сохранить. Попробуйте ещё раз."); return; }
    finish(); toast("Сохранено"); onSaved();
  };
  dialog.showModal();
}
// ---------- Skript va reglament: скрипт продаж и регламент (правится прямо в CRM) ----------
const scriptTabName = "Skript va reglament";
const scriptDefault = {
  "meta": {
    "version": "1.0 — qoralama (loyiha)",
    "note": "Yangi lidlar uchun amal qiladi. Skript va reglament joriy etilguniga qadar kelgan lidlar eski tartibda qoladi. [TO‘LDIRING] belgisi turgan joylarni rahbar to‘ldiradi."
  },
  "sections": [
    [
      "Konstitutsiya: 10 qoida",
      "Bizning maqsadimiz: har bir lid bilan aniq natijaga chiqish — uchrashuv, to‘lov yoki aniq qayta aloqa vaqti. «Keyinroq» degan javob bilan ishni tugatmaymiz.\n\n1. Tezlik. Yangi lidga 5 daqiqa ichida qo‘ng‘iroq qilamiz (ish vaqtida). 15 daqiqadan keyin lid sovib ketadi.\n2. Bitta qo‘ng‘iroq — bitta aniq keyingi qadam: uchrashuv kuni va soati, to‘lov sanasi yoki qayta aloqa vaqti. Vaqtsiz kelishuv kelishuv emas.\n3. Avval so‘raymiz, keyin gapiramiz. Suhbatning kamida yarmini ota-ona gapiradi.\n4. Faqat haqiqatni aytamiz. Narx, muddat, natija haqida to‘qib va’da bermaymiz. Bilmasak: «Aniqlab, soat 17:00 gacha aytaman».\n5. Bola emas, ota-ona qaror qiladi. Qaror qiluvchi kimligini bilib olamiz, kerak bo‘lsa ikkalasi bilan gaplashamiz.\n6. E’tirozni rad etmaymiz: tushunamiz → aniqlaymiz → javob beramiz → keyingi qadamga o‘tamiz.\n7. Javob bermagan lidni tashlab qo‘ymaymiz: 3 kunda 3 urinish (8-bo‘limga qarang).\n8. Har bir qo‘ng‘iroqdan keyin 10 daqiqa ichida CRMga natija yoziladi (10-bo‘lim shabloni).\n9. Pul masalasi ochiq: narx, to‘langan summa, qolgan qarz va muddat har doim yozilgan bo‘ladi.\n10. Tanqidga ochiqmiz. AI-murabbiy har bir yozuvni baholaydi va kamchilikni ko‘rsatadi; maqsad — ko‘proq o‘quvchi, kamroq yo‘qotilgan lid."
    ],
    [
      "Qo‘ng‘iroqdan oldin (2 daqiqa)",
      "- Lid anketasini oching: ism, ariza vaqti, qaysi formadan kelgan, avvalgi izohlar.\n- Agar lid takroriy bo‘lsa («Yuqori niyat» belgisi) — ota-ona bir necha marta ariza qoldirgan, tez va diqqat bilan qo‘ng‘iroq qiling.\n- Qo‘ng‘iroq maqsadini aniq belgilang: bugun nimaga erishamiz? (uchrashuv / to‘lov / qaror).\n- Qo‘lingizda bo‘lsin: kurs dasturi, jadval, narx va aksiya shartlari [TO‘LDIRING], bo‘sh joylar soni.\n- Tinch joy, ochiq CRM, qalam va qog‘oz."
    ],
    [
      "1-bosqich. Salomlashish va ruxsat (10–15 soniya)",
      "Maqsad: kim ekanligimizni ayting, qo‘ng‘iroq sababini eslating va gaplashish uchun ruxsat oling.\n\n> «Assalomu alaykum, [Ism] aka/opa? Men Yosh Blogerlar Akademiyasidan [Ismingiz]man. Siz [sana] kuni farzandingizning blogerlik kursi bo‘yicha ariza qoldirgan edingiz. Hozir 2 daqiqa gaplashish qulaymi?»\n\n- Qulay bo‘lmasa: «Qachon qo‘ng‘iroq qilsam bo‘ladi — bugun soat nechada?» — aniq vaqt oling va CRMda «Qayta aloqa» qo‘ying.\n- Yolg‘iz gapirmang: salomdan keyin to‘xtab, javobni kuting."
    ],
    [
      "2-bosqich. Aniqlashtiruvchi savollar (3–5 daqiqa)",
      "Maqsad: oilaning haqiqiy ehtiyojini, qaror qiluvchini va to‘siqlarni bilish. Javoblarni darhol yozib boring.\n\nMajburiy savollar:\n1. Farzandingizning ismi va yoshi?\n2. U hozir telefon, video, Instagram/Telegram bilan qiziqadimi? Nima qiladi?\n3. Nega blogerlik kursini ko‘rmoqchisiz? Nimaga erishsin deysiz? (ishonch, so‘zlash, hunar, bo‘sh vaqtni foydali o‘tkazish...)\n4. Avval shunga o‘xshash kursga qatnashganmi? Nima yoqdi / yoqmadi?\n5. Qaror qabul qilishda kim ishtirok etadi (ota, ona, boshqalar)?\n6. Qachon boshlashni xohlaysiz? Haftasiga qaysi kunlari/soatlari qulay?\n\nChuqurlashtirish:\n- «Buni batafsilroq aytib bera olasizmi?»\n- «Bu siz uchun nima uchun muhim?»\n- «Agar hal bo‘lmasa, nima o‘zgaradi?»\n\nEslatma: narxni ota-ona so‘ramaguncha aytmang; so‘rasa — avval qiymatni, keyin narxni ayting."
    ],
    [
      "3-bosqich. Qisqa taqdimot (30–60 soniya)",
      "Maqsad: kursni aynan shu oilaning javoblariga bog‘lab, 3 ta foyda ko‘rsatish. Uzun ma’ruza qilmang.\n\n> «Siz [farzand ismi] [2-savol javobi] bilan qiziqishini va [3-savol javobi] ni xohlayotganingizni aytdingiz. Bizning kursda aynan shu uchun: [1-foyda], [2-foyda], [3-foyda] bor.»\n\nKurs bo‘yicha faktlar (rahbar to‘ldiradi):\n- Dastur va natijalar: [TO‘LDIRING]\n- Davomiyligi va jadval: [TO‘LDIRING]\n- Joy va guruh hajmi: [TO‘LDIRING]\n- Narx va aksiya shartlari, muddati: [TO‘LDIRING]\n\nQoida: taqdimotdan keyin savol bering: «Bu sizga mosmi?» — va javobni kuting."
    ],
    [
      "4-bosqich. Yopish: aniq keyingi qadam",
      "Maqsad: suhbatni har doim aniq qadam bilan tugatish. Ikki variantli tanlov bering.\n\n> «Keling, birinchi uchrashuvni belgilaymiz: ertaga soat 15:00 yoki payshanba soat 11:00 sizga qulayroqmi?»\n\nUchrashuv kelishilsa:\n- Kun, soat va manzilni takrorlang; kim keladi (ota yoki ona + farzand).\n- CRMda status: «Yozilgan». Eslatma qo‘ying: kelishilgan vaqtdan 2 soat oldin tasdiqlovchi qo‘ng‘iroq yoki xabar.\n\nTo‘lov kelishilsa:\n- Summa, usul (naqd / karta), sana va soatni aniq yozing. Qisman to‘lov bo‘lsa — qolgan summa va muddatni ham.\n\nQaror qilinmasa:\n- «Qaysi masala hal bo‘lsa, qaror qilasiz?» — to‘siqni aniqlang.\n- Aniq qayta aloqa vaqtini oling («3 soatdan keyin» emas, «ertaga 11:00»).\n- CRMda «Qayta aloqa» qo‘ying."
    ],
    [
      "E’tirozlar bilan ishlash",
      "Tartib har doim bir xil: 1) tushuning, 2) aniqlang, 3) javob bering, 4) keyingi qadamga qaytaring. Bahslashmang.\n\n«Qimmat»\n> «Tushunaman, bu muhim qaror. Siz nimaga solishtiryapsiz?» → qiymatni ayting (natija, dastur, nazorat) → «Agar narx muammo bo‘lmasa, kurs sizga mosmi?» → to‘lov usullari [TO‘LDIRING].\n\n«O‘ylab ko‘raman»\n> «Albatta. Qaysi jihatni o‘ylamoqchisiz — narx, jadval yoki kurs mazmuni?» → aniq to‘siqni hal qiling → qayta aloqaning aniq vaqtini oling.\n\n«Er/xotinim bilan maslahatlashaman»\n> «Juda yaxshi. Ikkalangiz birga uchrashuvga kelsangiz, savollarga to‘liq javob beramiz. Qaysi kun ikkalangizga qulay?»\n\n«Bolamning vaqti yo‘q»\n> «Dars kunlari va vaqtini ayting — jadvalga mos variant bor-yo‘qligini ko‘ramiz.» Jadval variantlari: [TO‘LDIRING].\n\n«Ishonmayman / bola uddalay olmasa»\n> «Tushunaman. Shuning uchun birinchi uchrashuvda farzandingiz bilan tanishamiz va uning imkoniyatini ko‘rasiz.» (faqat haqiqatan mavjud bo‘lgan shartlarni ayting)\n\n«Boshqa joyga qaradik»\n> «Yaxshi. Nimaga e’tibor berdingiz? Nimasi yoqdi?» → farqimizni haqiqiy faktlar bilan ayting."
    ],
    [
      "Javob bermagan lid: 3 urinish tizimi",
      "Maqsad: lidni yo‘qotmaslik, lekin bezovta qilmaslik.\n\n- 1-urinish: darhol. Javob bo‘lmasa — CRMda «Javob bermagan», izohga urinish vaqtini yozing.\n- Xabar (Telegram/SMS) darhol: «Assalomu alaykum! Yosh Blogerlar Akademiyasidan yozmoqdaman. Farzandingizning blogerlik kursi bo‘yicha qo‘ng‘iroq qildim. Qachon gaplashish qulay?»\n- 2-urinish: 3 soatdan keyin (CRMda «Qayta aloqa» → «3 soatdan keyin»).\n- 3-urinish: ertasi kuni 10:00 va yana bir marta 17:00 (boshqa vaqt oralig‘ida).\n- 3 kun ichida 3 urinish va 1 xabar. Javob bo‘lmasa — izohga «3 urinish bajarildi» deb yozing va lidni arxivlang. Lid keyin o‘zi yozsa, qaytadan ochiladi.\n\nMuhim: har bir urinish izohda sana va vaqti bilan yozilgan bo‘lishi shart."
    ],
    [
      "Uchrashuvdan keyin va to‘lov",
      "Keldi:\n- Uchrashuv natijasini yozing: nima ko‘rsatildi, ota-ona va farzand reaktsiyasi, qaror.\n- To‘lovni darhol taklif qiling: «Bugun joyni band qilib qo‘ysak bo‘ladimi?» — summa va usulni ayting.\n\nTo‘lov bo‘ldi:\n- CRMda «O‘quvchi bo‘ldi» → kartada narx va to‘langan summani kiriting.\n- Qisman to‘lov: qolgan summa va aniq muddatni yozing, shu sanaga eslatma qo‘ying.\n\nKelmadi:\n- Darhol qo‘ng‘iroq: «Nima bo‘ldi, yangi vaqt belgilaymizmi?» Statusni «Qayta aloqa»ga o‘tkazing."
    ],
    [
      "Qo‘ng‘iroqdan keyin CRMga yozish shabloni",
      "Har bir qo‘ng‘iroqdan keyin 10 daqiqa ichida «Oxirgi qo‘ng‘iroq natijasi» maydoniga yozing. Har bandni to‘ldiring — AI-murabbiy yetishmayotgan bandni tanqid qiladi.\n\n1) Kim bilan gaplashildi: ota / ona / boshqa.\n2) Farzand: ism, yosh, qiziqishi.\n3) Maqsad (nega kerak) — ota-onaning o‘z so‘zlari bilan.\n4) Qaror qiluvchi kim.\n5) E’tiroz: nima va nima javob berildi.\n6) Kelishuv: aniq qadam + kun va soat.\n7) To‘lov: narx / to‘langan / qolgan / muddat.\n8) Keyingi qo‘ng‘iroq: sana va soat.\n\nMisol: «Ona bilan. Ali, 10 yosh, video tushishga qiziqadi. Maqsad: kamerada tortinmasin. Qaror: ota-ona birga. E’tiroz: narx — uchrashuvda ko‘rishga kelishildi. Kelishuv: ertaga 15:00 uchrashuv. To‘lov: hali yo‘q. Keyingi qo‘ng‘iroq: ertaga 12:00 tasdiqlash.»"
    ],
    [
      "Man etiladi",
      "- Narx, muddat yoki natija haqida to‘qib va’da berish.\n- Bosim o‘tkazish, ota-onani aldash, «oxirgi joy» deb yolg‘on gapirish.\n- Aniq vaqtsiz «keyinroq qo‘ng‘iroq qilaman» deb tugatish.\n- Natijani CRMga yozmasdan keyingi qo‘ng‘iroqqa o‘tish.\n- Ota-onaning shaxsiy ma’lumotlarini begonalarga yoki ochiq chatlarga yuborish.\n- Raqibni yomonlash."
    ],
    [
      "Nazorat va AI-murabbiy",
      "- Har bir yangi natija yozuvi AI-murabbiy tomonidan baholanadi: lid harorati, aniq qadam va tanqid (nima yetishmadi).\n- Rahbar haftasiga bir marta ko‘radi: nechta lid, nechta uchrashuv, nechta o‘quvchi, qancha pul, qancha qarz (Dashboard).\n- Ko‘rsatkichlar: 5 daqiqada qo‘ng‘iroq qilingan lidlar ulushi, har bir lidda aniq keyingi qadam bo‘lgani, to‘liq to‘ldirilgan natija yozuvlari ulushi, lid → o‘quvchi konversiyasi.\n- Reglament o‘zgarsa, yangi versiya shu sahifada yangilanadi va bosib chiqariladi."
    ]
  ]
};
function isScriptTab(tab) { return tab?.name === scriptTabName; }
async function ensureScriptTab() {
  const existing = state.tabs.find(isScriptTab);
  if (existing || !state.crmRole) return existing || null;
  const made = await db.from("custom_tabs").insert({
    name: scriptTabName, icon: "§",
    fields: [{ name: "Раздел", type: "text" }, { name: "Порядок", type: "text" }, { name: "Текст", type: "textarea" }],
    viewer_roles: ["owner", "manager", "admin"], editor_roles: ["owner", "manager", "admin"],
  }).select("*").single();
  if (made.error || !made.data) return null;
  state.tabs.push(made.data);
  const rows = [{ "Раздел": "__meta", "Версия": scriptDefault.meta.version, "Заметка": scriptDefault.meta.note }]
    .concat(scriptDefault.sections.map((section, index) => ({ "Раздел": section[0], "Порядок": String(index + 1), "Текст": section[1] })));
  await db.from("custom_records").insert(rows.map((values) => ({ tab_id: made.data.id, values })));
  renderCustomTabs();
  return made.data;
}
function scriptInline(parent, text) {
  String(text).split(/(\*\*[^*]+\*\*)/g).forEach((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) { const strong = document.createElement("strong"); strong.textContent = part.slice(2, -2); parent.appendChild(strong); }
    else if (part) parent.appendChild(document.createTextNode(part));
  });
}
// Мини-разметка: «- » список, «1. » нумерованный список, «> » фраза для разговора, пустая строка — новый абзац.
function renderScriptBody(text) {
  const box = document.createElement("div");
  box.className = "script-body";
  const lines = String(text || "").split("\n");
  let block = null, kind = "";
  const flush = () => { if (block) box.appendChild(block); block = null; kind = ""; };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) { flush(); continue; }
    let match;
    if ((match = /^\s*[-•]\s+(.*)$/.exec(line))) {
      if (kind !== "ul") { flush(); block = document.createElement("ul"); kind = "ul"; }
      const item = document.createElement("li"); scriptInline(item, match[1]); block.appendChild(item);
    } else if ((match = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      if (kind !== "ol") { flush(); block = document.createElement("ol"); kind = "ol"; }
      const item = document.createElement("li"); scriptInline(item, match[1]); block.appendChild(item);
    } else if ((match = /^\s*>\s?(.*)$/.exec(line))) {
      if (kind !== "quote") { flush(); block = document.createElement("blockquote"); kind = "quote"; }
      if (block.childNodes.length) block.appendChild(document.createElement("br"));
      scriptInline(block, match[1]);
    } else {
      if (kind !== "p") { flush(); block = document.createElement("p"); kind = "p"; }
      if (block.childNodes.length) block.appendChild(document.createElement("br"));
      scriptInline(block, line.trim());
    }
  }
  flush();
  return box;
}
function openScriptEditor(tab, record, onDone, isMeta = false) {
  document.getElementById("scriptEditDialog")?.remove();
  const values = record?.values || {};
  const dialog = document.createElement("dialog");
  dialog.id = "scriptEditDialog"; dialog.className = "callback-dialog script-dialog";
  dialog.addEventListener("cancel", () => dialog.remove());
  const form = document.createElement("form"); form.method = "dialog"; form.className = "callback-form";
  const title = document.createElement("h2"); title.textContent = isMeta ? "Изменить версию" : record ? "Изменить раздел" : "Добавить раздел";
  form.appendChild(title);
  const field = (label, control) => { const wrap = document.createElement("label"); wrap.className = "callback-calendar"; const span = document.createElement("span"); span.textContent = label; wrap.append(span, control); form.appendChild(wrap); return control; };
  const input = (value) => { const node = document.createElement("input"); node.type = "text"; node.maxLength = 200; node.value = value || ""; node.className = "script-input"; return node; };
  const area = (value, rows) => { const node = document.createElement("textarea"); node.rows = rows; node.value = value || ""; node.className = "script-input script-textarea"; return node; };
  let first, second;
  if (isMeta) { first = field("Версия", input(values["Версия"])); second = field("Заметка", area(values["Заметка"], 5)); }
  else { first = field("Название раздела", input(values["Раздел"])); second = field("Текст раздела", area(values["Текст"], 16)); }
  if (!isMeta) { const hint = document.createElement("p"); hint.className = "callback-hint"; hint.textContent = "Формат: «- » список, «1. » нумерация, «> » фраза для разговора, пустая строка — новый абзац."; form.appendChild(hint); }
  const message = document.createElement("div"); message.className = "callback-message hidden"; message.setAttribute("role", "status"); form.appendChild(message);
  const actions = document.createElement("div"); actions.className = "callback-actions";
  const save = document.createElement("button"); save.type = "button"; save.className = "button primary"; save.textContent = "Сохранить";
  const close = document.createElement("button"); close.type = "button"; close.className = "button secondary"; close.textContent = "Закрыть";
  actions.append(save, close); form.appendChild(actions);
  dialog.appendChild(form); document.body.appendChild(dialog);
  const finish = () => { dialog.close(); dialog.remove(); };
  close.onclick = finish;
  save.onclick = async () => {
    const headline = first.value.trim();
    if (!headline) { message.textContent = isMeta ? "Укажите версию." : "Укажите название раздела."; message.classList.remove("hidden"); return; }
    save.disabled = true;
    let nextValues;
    if (isMeta) nextValues = { ...values, "Раздел": "__meta", "Версия": headline.slice(0, 120), "Заметка": second.value.trim().slice(0, 1000) };
    else nextValues = { ...values, "Раздел": headline.slice(0, 200), "Текст": second.value.slice(0, 12000), "Порядок": values["Порядок"] || String(onDone.nextOrder || 1) };
    const result = record
      ? await db.from("custom_records").update({ values: nextValues, updated_at: new Date().toISOString() }).eq("id", record.id).select("id").maybeSingle()
      : await db.from("custom_records").insert({ tab_id: tab.id, values: nextValues }).select("id").maybeSingle();
    save.disabled = false;
    if (result.error || !result.data) { message.textContent = "Не удалось сохранить. Проверьте права доступа."; message.classList.remove("hidden"); return; }
    finish(); toast("Раздел сохранён"); onDone();
  };
  dialog.showModal();
}
async function renderScriptPage() {
  const page = $("scriptPage");
  if (!page) return;
  page.textContent = "";
  const loading = document.createElement("div"); loading.className = "loading-row"; loading.textContent = "Загрузка…"; page.appendChild(loading);
  const tab = await ensureScriptTab();
  if (!tab) { loading.remove(); const note = document.createElement("div"); note.className = "message error"; note.textContent = "Не удалось загрузить скрипт. Проверьте права доступа."; page.appendChild(note); return; }
  const result = await db.from("custom_records").select("id,values,created_at").eq("tab_id", tab.id).order("created_at", { ascending: true });
  loading.remove();
  if (result.error) { const note = document.createElement("div"); note.className = "message error"; note.textContent = "Не удалось загрузить скрипт. Проверьте права доступа."; page.appendChild(note); return; }
  const canEdit = canManageCustomTab(tab);
  const records = result.data || [];
  const meta = records.find((record) => record.values?.["Раздел"] === "__meta");
  const sections = records.filter((record) => record.values?.["Раздел"] !== "__meta").sort((a, b) => (Number(a.values?.["Порядок"]) || 0) - (Number(b.values?.["Порядок"]) || 0));
  const refresh = () => renderScriptPage();
  const node = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };
  const head = node("div", "script-head");
  const titles = node("div");
  titles.append(node("p", "eyebrow", "РЕГЛАМЕНТ"), node("h1", "", "Скрипт и регламент"));
  const badges = node("div", "script-badges");
  badges.append(node("span", "script-version", "Версия: " + String(meta?.values?.["Версия"] || "—")));
  titles.appendChild(badges);
  if (meta?.values?.["Заметка"]) titles.appendChild(node("p", "subtle script-note", String(meta.values["Заметка"])));
  const actions = node("div", "script-actions");
  const print = node("button", "button secondary", "Печать"); print.type = "button"; print.onclick = () => window.print();
  actions.appendChild(print);
  if (canEdit) {
    const editMeta = node("button", "button secondary", "Изменить версию"); editMeta.type = "button";
    editMeta.onclick = () => openScriptEditor(tab, meta || null, refresh, true);
    const add = node("button", "button primary", "Добавить раздел"); add.type = "button";
    const nextOrder = sections.reduce((max, record) => Math.max(max, Number(record.values?.["Порядок"]) || 0), 0) + 1;
    add.onclick = () => { const done = () => refresh(); done.nextOrder = nextOrder; openScriptEditor(tab, null, done); };
    actions.append(editMeta, add);
  }
  head.append(titles, actions);
  page.appendChild(head);
  if (!sections.length) { page.appendChild(node("div", "empty-state", "Разделов пока нет.")); return; }
  const toc = node("nav", "script-toc");
  toc.appendChild(node("b", "", "Содержание"));
  const list = node("ol");
  sections.forEach((record, index) => {
    const item = document.createElement("li"), link = node("a", "", String(record.values["Раздел"]));
    link.href = "#script-section-" + index;
    link.onclick = (event) => { event.preventDefault(); document.getElementById("script-section-" + index)?.scrollIntoView({ behavior: "smooth", block: "start" }); };
    item.appendChild(link); list.appendChild(item);
  });
  toc.appendChild(list); page.appendChild(toc);
  sections.forEach((record, index) => {
    const card = node("article", "script-section"); card.id = "script-section-" + index;
    const top = node("div", "script-section-top");
    top.appendChild(node("h2", "", (index + 1) + ". " + String(record.values["Раздел"])));
    if (canEdit) {
      const tools = node("div", "script-tools");
      const tool = (label, title, handler, disabled) => { const button = node("button", "script-tool", label); button.type = "button"; button.title = title; button.setAttribute("aria-label", title); button.disabled = Boolean(disabled); button.onclick = handler; tools.appendChild(button); };
      const swap = async (other) => {
        const a = record.values["Порядок"], b = other.values["Порядок"];
        const first = await db.from("custom_records").update({ values: { ...record.values, "Порядок": String(b) } }).eq("id", record.id).select("id").maybeSingle();
        const second = await db.from("custom_records").update({ values: { ...other.values, "Порядок": String(a) } }).eq("id", other.id).select("id").maybeSingle();
        if (first.error || second.error) toast("Не удалось сохранить. Проверьте права доступа.");
        refresh();
      };
      tool("▲", "Выше", () => swap(sections[index - 1]), index === 0);
      tool("▼", "Ниже", () => swap(sections[index + 1]), index === sections.length - 1);
      tool("✎", "Изменить", () => openScriptEditor(tab, record, refresh));
      tool("✕", "Удалить", async () => {
        if (!window.confirm(state.language === "uz" ? uzText("Удалить этот раздел скрипта? Это действие нельзя отменить.") : "Удалить этот раздел скрипта? Это действие нельзя отменить.")) return;
        const removed = await db.from("custom_records").delete().eq("id", record.id).select("id").maybeSingle();
        if (removed.error || !removed.data) { toast("Не удалось удалить. Проверьте права доступа."); return; }
        toast("Раздел удалён"); refresh();
      });
      top.appendChild(tools);
    }
    card.appendChild(top);
    card.appendChild(renderScriptBody(record.values["Текст"]));
    page.appendChild(card);
  });
}
// ---------- Запись звонка: одна кнопка «Записать звонок» вместо ряда статусов, «Опроса» и «Итога звонка» ----------
// Решения владельца (2026-11-23): после звонка оператор выбирает результат и отвечает только на то, что нужно именно
// по этому результату. Отказ и неверный номер уводят лида в архив. «Не ответил» сам ставит перезвон, после третьей
// попытки подряд предлагает архив. uz — как результат пишется в «Результат последнего звонка»: запись читают ИИ,
// Telegram и карточка, поэтому она по-узбекски и с теми же метками строк, что были у опроса.
const callResults = {
  no_answer: { label: "Не ответил", uz: "Javob bermadi" },
  callback: { label: "Перезвонить", uz: "Qayta aloqa" },
  thinking: { label: "Думает", uz: "O‘ylab ko‘radi" },
  booked: { label: "Записался на консультацию", uz: "Uchrashuv belgilandi" },
  paid: { label: "Оплатил", uz: "To‘lov qildi" },
  refused: { label: "Отказался", uz: "Rad etdi" },
  wrong_number: { label: "Неверный номер", uz: "Noto‘g‘ri raqam" },
  attended: { label: "Пришёл на консультацию", uz: "Konsultatsiyaga keldi" },
  no_show: { label: "Не пришёл на консультацию", uz: "Konsultatsiyaga kelmadi" },
};
// Причины отказа: подпись на кнопке и слово, которое попадает в запись.
const refusalReasons = [["Дорого", "Narx"], ["Далеко", "Uzoq"], ["Нет времени", "Vaqt yo‘q"], ["Семья против", "Oila qarshi"], ["Не интересно", "Qiziqmaydi"], ["Другое", "Boshqa"]];
// Причины архива. Те же слова пишет база в deleted_custom_records.reason.
const archiveReasons = ["Отказ", "Не дозвонились", "Неверный номер", "Дубль", "Другое"];
const callLogField = "Звонки"; // журнал звонков лида: [{ at, by, result, then, attempt, next, meeting, reasons, note }]
const callLogLimit = 30;
const noAnswerLimit = 3; // после стольких недозвонов подряд CRM предлагает архив
function leadCallLog(values) { const log = values?.[callLogField]; return Array.isArray(log) ? log : []; }
// Сколько раз подряд не дозвонились. Каждая запись «не ответил» хранит свой номер попытки (attempt), и он уже учитывает
// прежние. У лидов без журнала (им звонили до этой версии) статус «не ответил» — одна попытка.
function noAnswerStreak(values) {
  const log = leadCallLog(values);
  const last = log[log.length - 1];
  if (last) return last.result === "no_answer" ? Math.max(1, Number(last.attempt) || 1) : 0;
  return String(values?.["Статус консультации"] || "") === "no_answer" ? 1 : 0;
}
// Рабочее время операторов — пн–сб 13:00–19:00 по Ташкенту (как в функции operator-notify). Перезвон, который CRM
// ставит сама, попадает в это окно: поздний вечер и воскресенье переносятся на 13:30 следующего рабочего дня.
const workDayStartHour = 13, workDayEndHour = 19;
function nextWorkingTime(fromMs) {
  const hour = 60 * 60 * 1000, day = 24 * hour;
  let t = fromMs + tashkentOffsetMs; // «местные» миллисекунды: getUTC* читает часы Ташкента
  for (let i = 0; i < 9; i++) {
    const d = new Date(t);
    const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const open = dayStart + workDayStartHour * hour + hour / 2, lastCall = dayStart + workDayEndHour * hour - hour / 2;
    if (d.getUTCDay() !== 0) {
      if (t < open) { t = open; break; }
      if (t <= lastCall) break;
    }
    t = dayStart + day + workDayStartHour * hour + hour / 2;
    if (new Date(t).getUTCDay() !== 0) break;
  }
  return new Date(t - tashkentOffsetMs);
}
// soon — через 3 часа (первый недозвон), tomorrow — завтра (второй недозвон), later — через два дня («Думает»).
// «Завтра» и «через два дня» — в то же время суток, но в рабочие часы: вечерняя запись не уезжает ещё на день.
function autoCallbackTime(kind, nowMs = Date.now()) {
  const hour = 60 * 60 * 1000;
  if (kind === "soon") return nextWorkingTime(nowMs + 3 * hour);
  const local = new Date(nowMs + tashkentOffsetMs);
  const minutes = Math.min(Math.max(local.getUTCHours() * 60 + local.getUTCMinutes(), workDayStartHour * 60 + 30), workDayEndHour * 60 - 30);
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + (kind === "tomorrow" ? 1 : 2) * 24 * hour;
  return nextWorkingTime(dayStart + minutes * 60 * 1000 - tashkentOffsetMs);
}
function callDateText(iso) { return iso ? callbackTimeText(iso) : ""; }
// Запись оператора о звонке — только то, что известно: без строк из одних прочерков.
function composeCallNote(entry) {
  const glue = (parts, separator) => parts.filter(Boolean).join(separator);
  const line = (label, text) => (text ? label + ": " + text + "." : "");
  const uz = (code) => callResults[code]?.uz || "";
  const deal = (code) => line("Kelishuv", glue([uz(code), code === "booked" ? callDateText(entry.meeting) : ""], " — "));
  const lines = [];
  if (entry.result === "no_answer") lines.push("Javob bermadi" + (entry.attempt > 1 ? " (" + entry.attempt + "-urinish)" : "") + ".");
  else if (entry.result === "wrong_number") lines.push("Noto‘g‘ri raqam.");
  else if (entry.result === "attended" || entry.result === "no_show") lines.push(uz(entry.result) + ".", entry.then ? deal(entry.then) : "");
  else lines.push(deal(entry.result));
  lines.push(line("E’tiroz", (entry.reasons || []).join(", ")), line("Keyingi qo‘ng‘iroq", callDateText(entry.next)), entry.note ? "Izoh: " + entry.note : "");
  return glue(lines, "\n");
}
// Что результат звонка делает с лидом: новый статус, карточка ученика или архив с причиной.
// У «Пришёл / Не пришёл» решает то, чем закончилась консультация (entry.then).
function callOutcome(entry, currentStatus) {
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
// Ряд кнопок выбора: одна или несколько. options — строки или пары [подпись, значение].
function choiceChips(options, { multi = false, value = [], onChange = () => {} } = {}) {
  const wrap = dashboardEl("div", "survey-chips");
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : []);
  const buttons = options.map((option) => {
    const [label, key] = Array.isArray(option) ? option : [option, option];
    const button = dashboardEl("button", "survey-chip", label);
    button.type = "button"; button.dataset.value = key;
    button.onclick = () => {
      if (!selected.has(key)) { if (!multi) selected.clear(); selected.add(key); } else if (multi) selected.delete(key);
      sync(); onChange(get());
    };
    wrap.appendChild(button);
    return button;
  });
  const sync = () => buttons.forEach((button) => { const on = selected.has(button.dataset.value); button.classList.toggle("is-on", on); button.setAttribute("aria-pressed", String(on)); });
  const get = () => (multi ? [...selected] : [...selected][0] || "");
  sync();
  return { el: wrap, get };
}
// Общий каркас окон «Записать звонок» и «В архив»: заголовок, лид, содержимое, сообщение и кнопки внизу.
function leadDialogShell(id, title, values, saveText) {
  document.getElementById(id)?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = id; dialog.className = "callback-dialog call-dialog";
  dialog.addEventListener("cancel", () => dialog.remove());
  const form = dashboardEl("form", "callback-form"); form.method = "dialog"; form.onsubmit = (event) => event.preventDefault();
  const head = dashboardEl("div"); head.append(dashboardEl("h2", "", title));
  const lead = dashboardEl("p", "subtle student-lead-box"); fillStudentLead(lead, values); head.appendChild(lead);
  const body = dashboardEl("div", "call-steps");
  const message = dashboardEl("div", "callback-message hidden"); message.setAttribute("role", "status");
  const actions = dashboardEl("div", "callback-actions");
  const save = dashboardEl("button", "button primary", saveText); save.type = "button";
  const close = dashboardEl("button", "button secondary", "Закрыть"); close.type = "button";
  actions.append(save, close);
  form.append(head, body, message, actions);
  dialog.appendChild(form); document.body.appendChild(dialog);
  const finish = () => { dialog.close(); dialog.remove(); };
  close.onclick = finish;
  return {
    dialog, body, save, finish,
    // На телефоне кнопки прилипают к низу, а сообщение стоит над ними — прокручиваем к нему, иначе его не видно.
    say: (text) => { message.textContent = text; message.classList.toggle("hidden", !text); if (text) message.scrollIntoView({ block: "nearest", behavior: "smooth" }); },
    setBusy: (busy) => dialog.querySelectorAll("button").forEach((button) => { button.disabled = busy; }),
    section: (title) => { const node = dashboardEl("section", "survey-block"); if (title) node.appendChild(dashboardEl("h3", "", title)); body.appendChild(node); return node; },
  };
}
function openCallDialog(tab, record, onChange) {
  const values = record.values || {};
  const status = String(values["Статус консультации"] || "new");
  const oldSurvey = values["Опрос"] && typeof values["Опрос"] === "object" ? values["Опрос"] : {};
  const attempt = noAnswerStreak(values) + 1; // какой по счёту недозвон подряд это будет
  const shell = leadDialogShell("callDialog", "Записать звонок", values, "Сохранить");
  const { body, save, say, finish, setBusy, section } = shell;
  // Что выбрано: результат; чем закончилась консультация (у «Пришёл / Не пришёл»); время, причины, заметка.
  const pick = { result: "", then: "", when: "", meeting: "", reasons: [], note: "", giveUp: attempt >= noAnswerLimit };
  const kindNow = () => pick.then || pick.result;
  const toIso = (value) => (value ? new Date(value + ":00+05:00").toISOString() : "");
  const info = (parent, text) => parent.appendChild(dashboardEl("p", "call-info", text));
  const archiveInfo = (parent) => info(parent, "Лид уйдёт в архив. Вернуть его можно в разделе «Архив».");
  const dateField = (value) => { const node = document.createElement("input"); node.type = "datetime-local"; node.className = "script-input"; node.value = value; node.min = tashkentInputValue(new Date()); return node; };
  // «Когда перезвонить»: время, которое CRM подставила сама (preset), быстрые кнопки и своё время.
  const whenBlock = (parent, title, preset) => {
    if (preset && !pick.when) pick.when = tashkentInputValue(preset);
    const field = dateField(pick.when);
    field.addEventListener("input", () => { pick.when = field.value; say(""); });
    const label = dashboardEl("label", "callback-calendar"); label.append(dashboardEl("span", "", title), field);
    const presets = dashboardEl("div", "callback-presets");
    [["Через 3 часа", () => new Date(Date.now() + 3 * 3600000)], ["Через 5 часов", () => new Date(Date.now() + 5 * 3600000)], ["Завтра 10:00", () => tashkentDayAt(1, 10)], ["Послезавтра 10:00", () => tashkentDayAt(2, 10)]].forEach(([text, make]) => {
      const button = dashboardEl("button", "", text); button.type = "button";
      button.onclick = () => { pick.when = tashkentInputValue(make()); field.value = pick.when; say(""); };
      presets.appendChild(button);
    });
    parent.append(label, presets);
  };
  const resultButton = (code) => {
    const button = dashboardEl("button", "call-result is-" + code.replace("_", "-"), callResults[code].label);
    button.type = "button";
    button.onclick = () => { pick.result = code; render(); };
    return button;
  };
  function render() {
    body.textContent = "";
    say("");
    save.classList.toggle("hidden", !pick.result);
    if (!pick.result) {
      // Шаг 1. Чем закончился звонок. У записанных на консультацию сверху — пришёл или нет.
      if (status === "booked") {
        const visit = section("Консультация");
        if (oldSurvey.meetingAt) visit.querySelector("h3").append(" · " + callDateText(oldSurvey.meetingAt));
        const grid = dashboardEl("div", "call-results"); grid.append(resultButton("attended"), resultButton("no_show")); visit.appendChild(grid);
      }
      const main = section("Чем закончился звонок?");
      const grid = dashboardEl("div", "call-results");
      ["no_answer", "callback", "thinking", "booked", "paid", "refused", "wrong_number"].forEach((code) => grid.appendChild(resultButton(code)));
      main.appendChild(grid);
      return;
    }
    // Шаг 2. Выбранный результат одной строкой и только нужные по нему вопросы.
    const chosen = dashboardEl("div", "call-chosen");
    const change = dashboardEl("button", "call-change", "Изменить"); change.type = "button";
    change.onclick = () => { Object.assign(pick, { result: "", then: "", when: "", meeting: "", reasons: [] }); render(); };
    chosen.append(dashboardEl("span", "", "Результат"), dashboardEl("b", "", callResults[pick.result].label), change);
    body.appendChild(chosen);
    if (pick.result === "attended" || pick.result === "no_show") {
      const options = pick.result === "attended"
        ? [["Оплатил", "paid"], ["Думает", "thinking"], ["Отказался", "refused"]]
        : [["Новая дата консультации", "booked"], ["Перезвонить", "callback"], ["Отказался", "refused"]];
      section(pick.result === "attended" ? "Чем закончилась консультация?" : "Что дальше?")
        .appendChild(choiceChips(options, { value: pick.then, onChange: (value) => { Object.assign(pick, { then: value, when: "", meeting: "", reasons: [] }); render(); } }).el);
    }
    const kind = kindNow();
    if (kind === "no_answer") {
      const box = section("");
      if (attempt >= noAnswerLimit) {
        info(box, "Это уже " + attempt + "-я попытка без ответа.");
        box.appendChild(choiceChips([["В архив: не дозвонились", "archive"], ["Позвонить ещё раз", "retry"]], { value: pick.giveUp ? "archive" : "retry", onChange: (value) => { pick.giveUp = value === "archive"; pick.when = ""; render(); } }).el);
        if (pick.giveUp) archiveInfo(box); else whenBlock(box, "Когда перезвонить", autoCallbackTime("tomorrow"));
      } else {
        info(box, "Попытка " + attempt + " из " + noAnswerLimit + ". CRM сама поставила перезвон — время можно изменить.");
        whenBlock(box, "Когда перезвонить", autoCallbackTime(attempt === 1 ? "soon" : "tomorrow"));
      }
    } else if (kind === "callback") whenBlock(section(""), "Когда перезвонить", null);
    else if (kind === "thinking") whenBlock(section(""), "Когда перезвонить", autoCallbackTime("later"));
    else if (kind === "booked") {
      const field = dateField(pick.meeting);
      field.addEventListener("input", () => { pick.meeting = field.value; say(""); });
      const label = dashboardEl("label", "callback-calendar"); label.append(dashboardEl("span", "", "Дата и время консультации"), field);
      section("").appendChild(label);
    } else if (kind === "paid") info(section(""), "После сохранения откроется карточка ученика: цена и оплата.");
    else if (kind === "refused") {
      const box = section("Причина отказа");
      box.appendChild(choiceChips(refusalReasons, { multi: true, value: pick.reasons, onChange: (value) => { pick.reasons = value; say(""); } }).el);
      archiveInfo(box);
    } else if (kind === "wrong_number") archiveInfo(section(""));
    if (!kind || ((pick.result === "attended" || pick.result === "no_show") && !pick.then)) return;
    const note = document.createElement("textarea");
    note.className = "script-input script-textarea"; note.rows = 2; note.maxLength = 600; note.value = pick.note; note.placeholder = "Заметка (необязательно)";
    note.addEventListener("input", () => { pick.note = note.value.trim(); });
    section("").appendChild(note);
  }
  save.onclick = async () => {
    const kind = kindNow();
    if (!pick.result) return;
    if ((pick.result === "attended" || pick.result === "no_show") && !pick.then) { say(pick.result === "attended" ? "Выберите, чем закончилась консультация." : "Выберите, что дальше."); return; }
    const giveUp = kind === "no_answer" && attempt >= noAnswerLimit && pick.giveUp;
    const needsWhen = kind === "callback" || kind === "thinking" || (kind === "no_answer" && !giveUp);
    const next = needsWhen ? toIso(pick.when) : "";
    if (needsWhen && !next) { say("Укажите, когда перезвонить."); return; }
    if (next && Date.parse(next) < Date.now() + 30000) { say("Время перезвона должно быть в будущем."); return; }
    const meeting = kind === "booked" ? toIso(pick.meeting) : "";
    if (kind === "booked" && !meeting) { say("Укажите дату и время консультации."); return; }
    if (meeting && Date.parse(meeting) < Date.now() + 30000) { say("Консультация должна быть в будущем."); return; }
    if (kind === "refused" && !pick.reasons.length) { say("Выберите причину отказа."); return; }
    setBusy(true);
    const at = new Date().toISOString(), by = excelLeadEditedBy();
    const entry = { at, by, result: pick.result };
    if (pick.then) entry.then = pick.then;
    if (kind === "no_answer") { entry.attempt = attempt; if (giveUp) entry.giveUp = true; }
    if (next) entry.next = next;
    if (meeting) entry.meeting = meeting;
    if (kind === "refused") entry.reasons = pick.reasons.slice();
    if (pick.note) entry.note = pick.note;
    const outcome = callOutcome(entry, status);
    // «Опрос» остаётся копилкой известного о лиде (ребёнок, цель, кто решает — из прежних анкет); звонок обновляет в нём
    // результат, время следующего звонка и встречи: по этим полям очередь звонков решает, кому звонить.
    const survey = { ...oldSurvey, outcome: callResults[kind].uz, nextCallAt: next, meetingAt: kind === "booked" ? meeting : outcome.status === "booked" ? oldSurvey.meetingAt || "" : "", note: pick.note, at, by };
    if (kind === "refused") survey.objection = pick.reasons.slice();
    const nextValues = { ...values, "Опрос": survey, "Результат последнего звонка": composeCallNote(entry), [callLogField]: [...leadCallLog(values), entry].slice(-callLogLimit), "Последний изменивший": by };
    if (outcome.status) nextValues["Статус консультации"] = outcome.status;
    if (next) nextValues[callbackTimeField] = next; else delete nextValues[callbackTimeField];
    if (outcome.archive) {
      // Итог звонка и архив — одним запросом: лид не останется в списке с записанным отказом.
      const detail = [(entry.reasons || []).join(", "), pick.note].filter(Boolean).join(" — ");
      const result = await db.rpc("archive_custom_record", { p_record: record.id, p_reason: outcome.archive, p_note: detail || null, p_values: nextValues });
      if (result.error || !result.data?.ok) { setBusy(false); say(result.data?.error === "forbidden" ? "Нет прав на архив." : "Не удалось отправить в архив. Попробуйте ещё раз."); return; }
      finish(); toast("Лид отправлен в архив");
      onChange({ archived: record.id });
      return;
    }
    await cancelCallbackReminders(record.id);
    if (next) {
      const inserted = await db.from("lead_callbacks").insert({ record_id: record.id, tab_id: tab.id, due_at: next, lead_name: String(values["Имя"] || "").slice(0, 120), phone: String(values["Телефон"] || "").slice(0, 60) }).select("id").maybeSingle();
      if (inserted.error || !inserted.data) { setBusy(false); say("Не удалось поставить напоминание. Проверьте права доступа."); return; }
    }
    const aiBefore = String(values["ИИ-комментарий"] || "");
    const updatedAt = new Date().toISOString();
    const updated = await db.from("custom_records").update({ values: nextValues, updated_at: updatedAt }).eq("id", record.id).select("id").maybeSingle();
    if (updated.error || !updated.data) { setBusy(false); say("Не удалось сохранить. Проверьте права доступа."); return; }
    record.values = nextValues; record.updated_at = updatedAt;
    finish(); toast(next ? "Звонок записан. Перезвон: " + callbackTimeText(next) : "Звонок записан");
    onChange({ status: outcome.status });
    // Итог звонка от ИИ приходит через несколько секунд — подтягиваем его в карточку.
    watchAiComment(record.id, tab, aiBefore);
    if (outcome.student && !studentSummary.has(record.id)) openStudentDialog(tab, record, () => onChange({ status: "student" }));
  };
  render();
  shell.dialog.showModal();
}
// «В архив» из меню «⋯»: лид уходит из списков, но хранится в архиве — вернуть можно в разделе «Архив».
function openArchiveDialog(tab, record, onDone) {
  const shell = leadDialogShell("archiveDialog", "В архив", record.values || {}, "В архив");
  const { save, say, finish, setBusy, section } = shell;
  const reason = choiceChips(archiveReasons, { onChange: () => say("") });
  section("Почему в архив?").appendChild(reason.el);
  const note = document.createElement("textarea");
  note.className = "script-input script-textarea"; note.rows = 2; note.maxLength = 600; note.placeholder = "Заметка (необязательно)";
  const noteBox = section("");
  noteBox.append(note, dashboardEl("p", "call-info", "Лид уйдёт в архив. Вернуть его можно в разделе «Архив»."));
  save.onclick = async () => {
    if (!reason.get()) { say("Выберите причину."); return; }
    setBusy(true);
    const result = await db.rpc("archive_custom_record", { p_record: record.id, p_reason: reason.get(), p_note: note.value.trim() || null });
    if (result.error || !result.data?.ok) { setBusy(false); say(result.data?.error === "forbidden" ? "Нет прав на архив." : "Не удалось отправить в архив. Попробуйте ещё раз."); return; }
    finish(); toast("Лид отправлен в архив");
    onDone();
  };
  shell.dialog.showModal();
}
// ---------- Архив лидов: всё, что убрали из списка (отказ, не дозвонились, удалённые) ----------
// Строки приходят из deleted_custom_records. source: delete — полная копия; recovered — восстановлено по следам,
// данные неполные; lost — известно только, что лид был (в списке не показываем, только считаем).
let leadArchive = { rows: [], lost: [] };
async function loadLeadArchive(tabId) {
  const result = await db.from("deleted_custom_records").select("id,values,deleted_at,deleted_by_name,reason,reason_note,source,related").eq("tab_id", tabId).order("deleted_at", { ascending: false });
  if (result.error) return; // связь моргнула или архива ещё нет — оставляем то, что было
  const all = result.data || [];
  leadArchive = { rows: all.filter((row) => row.source !== "lost"), lost: all.filter((row) => row.source === "lost") };
}
function archivedLeadCard(row, canManage, position) {
  const values = row.values || {};
  const name = values["Имя"] || "Без имени", phone = values["Телефон"] || "";
  const recovered = row.source === "recovered" ? row.related?.recovered || {} : null;
  // У восстановленных по следам точное время удаления неизвестно: только между какими двумя очередями лид пропал.
  const when = '<span>' + escapeHtml(recovered && !recovered.exact_time && recovered.last_seen
    ? "Удалён между " + callbackTimeText(recovered.last_seen).slice(0, 5) + " и " + callbackTimeText(row.deleted_at).slice(0, 5)
    : "В архиве с " + callbackTimeText(row.deleted_at)) + '</span>';
  const reasonHtml = '<span class="lead-archive-reason">' + escapeHtml(row.reason || "Удалён без причины") + '</span>'
    + (row.reason_note ? '<span class="lead-archive-note">' + escapeHtml(row.reason_note) + '</span>' : "");
  const callResult = String(values["Результат последнего звонка"] || "").trim();
  const summary = leadCallSummary(String(values["ИИ-комментарий"] || ""));
  const details = callResult ? leadCallDetailsHtml(callResult) : "";
  const call = !callResult ? ""
    : '<div class="lead-call-result"><span class="lead-call-label">Итог последнего звонка</span>'
      + (summary ? '<p class="lead-call-summary">' + escapeHtml(summary) + '</p><details class="lead-call-more"><summary>Подробнее</summary>' + details + '</details>' : details) + '</div>';
  const restore = canManage ? '<div class="excel-lead-actions"><button class="button secondary lead-restore-action" type="button" data-record-id="' + escapeHtml(row.id) + '">Вернуть в список</button></div>' : "";
  return '<article class="crm-card excel-lead-row is-archived-row"><div class="excel-lead-name"><span class="excel-lead-number">' + (position + 1) + '.</span><span class="mini-avatar">' + escapeHtml(initials(name)) + '</span><span class="excel-lead-title"><b>' + escapeHtml(name) + '</b><span class="excel-lead-badges">' + reasonHtml + '</span></span></div>'
    + (phone ? '<a class="excel-lead-phone" href="' + escapeHtml(phoneHref(phone)) + '" aria-label="Позвонить: ' + escapeHtml(phone) + '">' + escapeHtml(phone) + '</a>' : '<span class="excel-lead-phone is-empty">—</span>')
    + '<span class="excel-lead-date"></span>' + restore
    + '<div class="excel-lead-meta">' + call + '<small>' + when + (row.deleted_by_name ? ' · ' + escapeHtml(row.deleted_by_name) : '') + (recovered ? ' · <span>данные восстановлены частично</span>' : '') + '</small></div></article>';
}
// Итог звонка одной-двумя фразами: строка «Xulosa:» из ИИ-комментария (её пишет teachnova-bot вместе с советом).
function leadCallSummary(text) {
  for (const raw of String(text || "").split(/\n+/)) {
    const found = /^\s*Xulosa\s*:\s*(.+)$/i.exec(raw.replace(/\*/g, ""));
    if (found) return found[1].trim();
  }
  return "";
}
// Запись оператора по строкам: «Метка: значение» — так её пишут composeCallNote и прежний опрос. Пустые пункты старых
// опросов («narx —, to‘langan —, qolgan —») не показываем. Свободный текст оператора идёт как есть, строка за строкой.
const callDetailLabels = ["Kim bilan", "Farzand", "Maqsad", "Qaror qiluvchi", "E’tiroz", "Kelishuv", "To‘lov", "Keyingi qo‘ng‘iroq", "Izoh"];
function leadCallDetailsHtml(text) {
  const rows = [];
  for (const raw of String(text || "").split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    const label = callDetailLabels.find((name) => line.startsWith(name + ":"));
    const value = label ? line.slice(label.length + 1).trim() : line;
    if (label && !/[\p{L}\p{N}]/u.test(value.replace(/narx|to‘langan|qolgan|yoshi|qiziqishi/g, ""))) continue;
    rows.push(label
      ? '<div class="lead-call-detail"><span>' + escapeHtml(label) + '</span><p>' + escapeHtml(value) + '</p></div>'
      : '<div class="lead-call-detail is-plain"><p>' + escapeHtml(value) + '</p></div>');
  }
  return rows.length ? '<div class="lead-call-detail-list">' + rows.join("") + '</div>' : "";
}
// Что уже известно о лиде из прежних анкет (поле «Опрос»): кто говорил, ребёнок, цель, кто решает. Запись звонка
// этого больше не спрашивает, но и не стирает — показываем под «Подробнее».
function leadKnownFactsHtml(survey) {
  if (!survey || typeof survey !== "object") return "";
  const list = (items) => (Array.isArray(items) ? items.filter(Boolean).join(", ") : "");
  const glue = (parts, separator) => parts.filter(Boolean).join(separator);
  const rows = [
    ["Kim bilan", survey.who],
    ["Farzand", glue([glue([survey.childName, survey.childAge ? survey.childAge + " yosh" : ""], ", "), list(survey.interests)], "; ")],
    ["Maqsad", glue([list(survey.goal), survey.goalText], " — ")],
    ["Qaror qiluvchi", survey.decider],
  ].filter(([, value]) => String(value || "").trim());
  return rows.length ? '<div class="lead-call-detail-list">' + rows.map(([label, value]) => '<div class="lead-call-detail"><span>' + escapeHtml(label) + '</span><p>' + escapeHtml(String(value)) + '</p></div>').join("") + '</div>' : "";
}
// Последние звонки из журнала: когда, чем закончился, кто звонил. Один звонок и так показан как итог — историю не дублируем.
function leadCallHistoryHtml(values) {
  const log = leadCallLog(values).slice(-5).reverse();
  if (log.length < 2) return "";
  return '<div class="lead-call-history"><span class="lead-call-label">История звонков</span>' + log.map((entry) => {
    const result = callResults[entry.result]?.label || "", then = callResults[entry.then]?.label || "";
    return '<p><time>' + escapeHtml(callbackTimeText(entry.at)) + '</time><span>' + escapeHtml(result) + '</span>' + (then ? '<i>→</i><span>' + escapeHtml(then) + '</span>' : '') + (entry.by ? '<small>' + escapeHtml(entry.by) + '</small>' : '') + '</p>';
  }).join("") + '</div>';
}
// Подсказка очереди на карточке: почему лид в очереди (правило) и что сказать (фраза ИИ по прошлому разговору).
// Итог прошлого разговора показан на карточке отдельно.
function leadQueueHintHtml(queue) {
  const rows = [["why", "Почему сейчас", queue?.reason], ["say", "Что сказать", queue?.say]].filter(([, , text]) => String(text || "").trim());
  return rows.length ? '<div class="lead-advice is-queue-advice">' + rows.map(([kind, title, text]) => '<div class="lead-advice-row is-' + kind + '"><span class="lead-advice-label">' + escapeHtml(title) + '</span><p>' + escapeHtml(text) + '</p></div>').join("") + '</div>' : "";
}
// Статус лида одной плашкой вместо ряда кнопок: этап и, если назначено, время следующего звонка или консультации.
function leadStatusHtml(values) {
  const status = String(values["Статус консультации"] || "new");
  const survey = values["Опрос"] && typeof values["Опрос"] === "object" ? values["Опрос"] : {};
  const callbackAt = String(values[callbackTimeField] || "");
  const streak = noAnswerStreak(values);
  const part = (text) => '<span>' + text + '</span>';
  const time = (iso) => (iso && callbackTimeText(iso) ? '<time>' + escapeHtml(callbackTimeText(iso)) + '</time>' : "");
  const recall = callbackAt ? part("перезвон") + time(callbackAt) : "";
  let kind = "new", html = part(String(values["Результат последнего звонка"] || "").trim() ? "В работе" : "Новый");
  if (status === "no_answer") { kind = "no-answer"; html = part("Не ответил") + (streak > 1 ? '<b>×' + streak + '</b>' : "") + recall; }
  else if (status === "callback") { kind = "callback"; html = part(survey.outcome === callResults.thinking.uz ? "Думает" : "Перезвонить") + time(callbackAt); }
  else if (status === "booked") { kind = "booked"; html = part("Записан на консультацию") + time(survey.meetingAt); }
  else if (status === "attended") { kind = "attended"; html = part("Был на консультации") + recall; }
  return '<span class="lead-consult-status is-' + kind + '">' + html + '</span>';
}
function customRecordCard(record, fields, canManage, position = 0, queue = null) {
  const values = record.values || {};
  if (state.selectedCustomTab?.name === excelLeadsTabName) {
    const name = values["Имя"] || "Без имени";
    const phone = values["Телефон"] || "—";
    const createdTime = values.created_time || record.created_at;
    const submissionCount = Math.max(1, Number(values.submission_count) || 1);
    const highIntent = submissionCount > 1;
    const callResult = String(values["Результат последнего звонка"] || "").trim();
    const lastEditor = String(values["Последний изменивший"] || "").trim();
    const updatedTime = record.updated_at || record.created_at;
    const consultStatus = String(values["Статус консультации"] || "new");
    const recordId = escapeHtml(record.id);
    const rowId = "excel-lead-" + String(record.id).replace(/[^a-zA-Z0-9_-]/g, "");
    // queue.badge — лид показан в общем списке, от очереди только значок; иначе это карточка самой очереди ИИ.
    const inQueueView = Boolean(queue) && !queue.badge;
    // В очереди вместо порядкового номера — место в очереди: ⚡ у новых заявок и перезвонов.
    const leadNumber = inQueueView
      ? '<span class="excel-lead-number queue-rank' + (queue.live ? ' is-live' : '') + '" title="' + (queue.live ? 'Звонить сейчас' : 'Место в очереди') + '">' + (queue.live ? '⚡' : escapeHtml(String(queue.rank))) + '</span>'
      : '<span class="excel-lead-number">' + (position + 1) + '.</span>';
    const queueClass = inQueueView ? " is-queue-item is-next-call" + (queue.live ? " is-queue-live" : "") : "";
    const queueBadge = queue?.fresh ? '<span class="lead-queue-badge is-fresh">' + escapeHtml(freshLeadLabel(queue.fresh)) + '</span>'
      : queue?.badge ? '<span class="lead-queue-badge">' + (queue.live ? "⚡ Звонить сейчас" : "🔥 В очереди · " + escapeHtml(String(queue.rank))) + '</span>' : "";
    const phoneLink = '<a class="excel-lead-phone" href="' + escapeHtml(phoneHref(phone)) + '" aria-label="Позвонить: ' + escapeHtml(phone) + '">' + escapeHtml(phone) + '</a>';
    const dateHtml = '<time class="excel-lead-date" datetime="' + escapeHtml(createdTime) + '">' + escapeHtml(dateText(createdTime)) + '</time>';
    // «⋯»: редкие действия спрятаны в меню. Лид не удаляется, а уходит в архив — вернуть можно в разделе «Архив».
    const moreMenu = canManage
      ? '<details class="lead-more"><summary class="button secondary" aria-label="Ещё действия" title="Ещё действия">⋯</summary><div class="lead-more-menu"><button class="button secondary custom-record-edit" type="button" data-record-id="' + recordId + '">Изменить</button><button class="button secondary lead-archive-action" type="button" data-record-id="' + recordId + '">В архив</button></div></details>'
      : "";
    if (consultStatus === "student" || studentSummary.has(record.id)) {
      // Ученик: вместо записи звонка — оплата и карточка ученика.
      const info = studentSummary.get(record.id);
      const debt = info ? Math.max(0, info.price - info.paid) : 0;
      const payState = !info ? '<span class="student-pay">Карточка не заполнена</span>'
        : debt > 0 ? '<span class="student-pay is-debt">Долг ' + escapeHtml(moneyText(debt)) + '</span>' : '<span class="student-pay is-paid">Оплачено полностью</span>';
      const paidLine = info ? '<small class="student-paid-line">Оплачено ' + escapeHtml(moneyText(info.paid)) + ' из ' + escapeHtml(moneyText(info.price)) + '</small>' : "";
      const studentActions = canManage ? '<div class="excel-lead-actions"><button class="button primary lead-student-action" type="button" data-record-id="' + recordId + '">Карточка ученика</button>' + moreMenu + '</div>' : "";
      return '<article id="' + escapeHtml(rowId) + '" class="crm-card excel-lead-row is-student-row' + (debt > 0 ? ' has-debt' : '') + '"><div class="excel-lead-name">' + leadNumber + '<span class="mini-avatar">' + escapeHtml(initials(name)) + '</span><span class="excel-lead-title"><b>' + escapeHtml(name) + '</b></span></div>' + phoneLink + '<div class="student-row-status">' + payState + paidLine + '</div>' + studentActions + '</article>';
    }
    // Одна кнопка после звонка: результат, время перезвона, отказ и архив — всё внутри неё.
    const actions = canManage ? '<div class="excel-lead-actions"><button class="button primary lead-call-action" type="button" data-record-id="' + recordId + '">Записать звонок</button>' + moreMenu + '</div>' : "";
    const consultStatusClass = consultStatus === "booked" ? " is-consult-booked" : consultStatus === "attended" ? " is-consult-attended" : consultStatus === "no_answer" ? " is-consult-no-answer" : consultStatus === "callback" ? " is-consult-callback" : "";
    const statusLine = '<div class="lead-status-line">' + leadStatusHtml(values) + '</div>';
    const aiComment = callResult ? String(values["ИИ-комментарий"] || "").trim() : "";
    // Итог — понятная фраза от ИИ. Запись оператора, следующий шаг, известное о ребёнке и история звонков — под «Подробнее».
    // Пока ИИ итог не написал, запись оператора видна сразу, по строкам.
    const callSummary = leadCallSummary(aiComment);
    const noteRows = callResult ? leadCallDetailsHtml(callResult) : "";
    // «Что сказать» в очереди стоит наверху карточки, в общем списке — под «Подробнее». У подсказок прежнего вида
    // (до 2026-11-24) вместо неё был «следующий шаг».
    const sayNext = leadTipLine(aiComment, "Ayting"), nextStep = sayNext ? "" : leadTipLine(aiComment, "Keyingi qadam");
    const tipRow = (label, text) => (text ? '<div class="lead-call-detail-list"><div class="lead-call-detail"><span>' + label + '</span><p>' + escapeHtml(text) + '</p></div></div>' : "");
    const extra = tipRow("Что сказать", inQueueView ? "" : sayNext) + tipRow("Следующий шаг", nextStep)
      // Запись из прежнего опроса уже содержит строки о ребёнке и цели — второй раз их не показываем.
      + (/^(Kim bilan|Farzand|Maqsad|Qaror qiluvchi):/m.test(callResult) ? "" : leadKnownFactsHtml(values["Опрос"])) + leadCallHistoryHtml(values);
    const more = (body) => (body ? '<details class="lead-call-more"><summary>Подробнее</summary>' + body + '</details>' : "");
    // Недозвон итог прошлого разговора не стирает: он остаётся на карточке, а про недозвон говорит плашка статуса.
    const lastWasNoAnswer = /^Javob bermadi/i.test(callResult);
    const callResultDisplay = !callResult
      ? '<p class="excel-lead-call-placeholder">Звонков ещё не было</p>'
      : '<div class="lead-call-result"><span class="lead-call-label">' + (callSummary && lastWasNoAnswer ? "Последний разговор" : "Итог последнего звонка") + '</span>'
        + (callSummary ? '<p class="lead-call-summary">' + escapeHtml(callSummary) + '</p>' + more(noteRows + extra) : noteRows + more(extra))
        + '</div>';
    const queueAdvice = inQueueView ? '<div class="lead-queue-advice">' + leadQueueHintHtml(queue) + '</div>' : "";
    const callMeta = '<div class="excel-lead-meta"><div class="excel-lead-call-row"><div class="excel-lead-call-copy">' + callResultDisplay + '</div></div><small>Последнее изменение: ' + (lastEditor ? escapeHtml(lastEditor) + ' · ' : '') + escapeHtml(dateTimeText(updatedTime)) + '</small></div>';
    const intentBadge = queueBadge + (highIntent ? '<span class="lead-intent-badge">Высокое намерение · ' + escapeHtml(leadSubmissionCountText(submissionCount)) + '</span>' : "");
    return '<article id="' + escapeHtml(rowId) + '" class="crm-card excel-lead-row' + (highIntent ? ' is-high-intent' : '') + consultStatusClass + queueClass + '"><div class="excel-lead-name">' + leadNumber + '<span class="mini-avatar">' + escapeHtml(initials(name)) + '</span><span class="excel-lead-title"><b>' + escapeHtml(name) + '</b>' + (intentBadge ? '<span class="excel-lead-badges">' + intentBadge + '</span>' : '') + '</span></div>' + phoneLink + dateHtml + actions + queueAdvice + statusLine + callMeta + '</article>';
  }
  const titleField = fields.find((field) => /лид|имя|name/i.test(field.name) && String(values[field.name] || "").trim());
  const title = titleField ? values[titleField.name] : Object.values(values).find((value) => String(value || "").trim());
  const filled = fields.filter((field) => String(values[field.name] ?? "").trim()).length;
  const updated = record.updated_at || record.created_at;
  const tidyAnswer = (text) => { const t = String(text ?? "").replace(/_+/g, " ").replace(/\s+/g, " ").trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : "—"; };
  const answersHtml = (raw) => {
    if (!raw.startsWith("{")) return "";
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return ""; }
    const entries = Object.entries(parsed || {});
    if (!entries.length || typeof parsed !== "object") return "";
    return '<dl class="custom-record-answers">' + entries.map(([q, a]) => '<div><dt>' + escapeHtml(tidyAnswer(q)) + '</dt><dd>' + escapeHtml(tidyAnswer(a)) + '</dd></div>').join("") + '</dl>';
  };
  const cells = fields.map((field) => {
    const raw = String(values[field.name] ?? "").trim();
    const answers = answersHtml(raw);
    const isPhone = /телефон|telefon|phone/i.test(field.name) && /^\+?[\d\s()-]{7,}$/.test(raw);
    const content = answers
      ? answers
      : /^https?:\/\//i.test(raw)
        ? '<a class="custom-record-link" href="' + escapeHtml(raw) + '" target="_blank" rel="noopener noreferrer">Открыть ссылку ↗</a>'
        : isPhone
          ? '<a class="custom-record-link" href="' + escapeHtml(phoneHref(raw)) + '">' + escapeHtml(raw) + '</a>'
          : escapeHtml(raw || "—");
    return '<div class="custom-record-field' + (raw ? "" : " is-empty") + (answers ? " is-wide" : "") + '"><span>' + escapeHtml(field.name) + '</span>' + (answers ? '<div class="custom-record-strong">' + content + '</div>' : '<strong>' + content + '</strong>') + '</div>';
  }).join("");
  const actions = canManage
    ? '<div class="custom-record-actions"><button class="button secondary custom-record-edit" type="button" data-record-id="' + escapeHtml(record.id) + '">Изменить</button><button class="button danger custom-record-delete" type="button" data-record-id="' + escapeHtml(record.id) + '">Удалить</button></div>'
    : "";
  return '<article class="crm-card custom-record-card"><header class="custom-record-card-head"><div><p class="eyebrow">ЗАПИСЬ</p><h2>' + escapeHtml(title || "Без имени") + '</h2><small class="subtle">Обновлено: ' + escapeHtml(dateText(updated)) + '</small></div><span class="custom-record-completion">' + filled + ' из ' + fields.length + ' полей</span></header><div class="custom-record-fields">' + cells + '</div>' + actions + '</article>';
}
// Меню «⋯» у лида: закрываем при клике мимо него и после выбора пункта.
document.addEventListener("click", (event) => {
  document.querySelectorAll("details.lead-more[open]").forEach((menu) => {
    if (!menu.contains(event.target) || event.target.closest(".lead-more-menu button")) menu.open = false;
  });
});
async function showCustomTab(tab, options = {}) { if (isVacancyTab(tab) && state.manager) { setPage("hr"); return; } const nestedInBloggers = isFargonaTezkorTab(tab); const canManage = canManageCustomTab(tab);
  stopLeadsLive();
  state.selectedCustomTab = tab;
  saveView({ type: "tab", id: tab.id });
  document.querySelectorAll(".page").forEach((node) => node.classList.remove("active"));
  document.querySelectorAll("[data-view]").forEach((node) => node.classList.toggle("active", nestedInBloggers ? node.dataset.view === "bloggers" : node.dataset.view === "custom-" + tab.id));
  openArchiveIfActive();
  let page = document.getElementById("custom-page-" + tab.id);
  if (!page) { page = document.createElement("section"); page.id = "custom-page-" + tab.id; page.className = "page custom-tab-page"; $("workspace").appendChild(page); } page.classList.add("active");
  // Каждая вкладка использует одинаковые id (customRecordList и др.): держим в DOM только открытую страницу, иначе $() находит скрытую.
  document.querySelectorAll(".custom-tab-page").forEach((node) => { if (node !== page) node.innerHTML = ""; });
  if (nestedInBloggers) {
    const sourceRows = state.promos.filter(isFargonaTezkorPromo), sourceProfile = sourceRows[0]?.blogger?.instagram_url || "";
    page.innerHTML = '<div class="source-page-top"><button class="button secondary" id="sourceBack">← Блогеры</button>' + (sourceProfile ? '<a class="button secondary" href="' + escapeHtml(sourceProfile) + '" target="_blank" rel="noopener">Профиль источника ↗</a>' : "") + '</div><header class="source-page-header"><div><p class="eyebrow">ИСТОЧНИК · INSTAGRAM</p><h1>' + escapeHtml(tab.name) + '</h1><p class="subtle">Бизнесы и публикации, найденные через этот профиль.</p></div><div class="source-page-count"><b id="sourceResultCount">0</b><span>НАХОДОК</span></div></header><div id="sourcePromoList" class="source-record-list"></div>';
    $("sourceBack").onclick = () => setPage("bloggers");
  } else {
    const isExcelLeads = tab.name === excelLeadsTabName;
    page.innerHTML = '<div class="custom-record-page-header"><div><p class="eyebrow">CRM</p><h1>' + escapeHtml(tabDisplayName(tab)) + '</h1>' + (isExcelLeads ? '<p class="subtle">Звонки, консультации и ученики. Новые заявки приходят из Facebook и Excel.</p>' : '') + '</div>' + (canManage ? (isExcelLeads ? '<div class="excel-lead-page-actions"><button class="button secondary" id="excelLeadTemplate" type="button">Скачать шаблон</button><button class="button secondary" id="excelLeadUpload" type="button" title="Столбцы: имя, телефон и created_time — исходная дата лида">Загрузить Excel</button><button class="button primary" id="customAddRecord" type="button">＋ Добавить</button><input class="hidden" id="excelLeadFile" type="file" accept=".xlsx,.xls,.csv"></div>' : '<button class="button primary" id="customAddRecord" type="button">＋ Добавить запись</button>') : '') + '</div>' + (isExcelLeads ? '<div id="excelLeadImportMessage" class="message hidden" role="status"></div><div id="leadModeSwitch" class="lead-mode-switch" role="tablist" aria-label="Режим работы с лидами"><button type="button" class="lead-mode is-queue" data-lead-mode="queue" role="tab"><span>🔥 Очередь</span><b data-mode-count="queue">0</b></button><button type="button" class="lead-mode" data-lead-mode="all" role="tab"><span>Все лиды</span><b data-mode-count="all">0</b></button></div><section id="callQueuePanel" class="call-queue-panel hidden" aria-live="polite"></section><section id="highIntentLeads" class="high-intent-panel hidden" aria-live="polite"></section><nav id="leadStatusColumns" class="lead-status-columns" aria-label="Колонки статусов консультации"><button type="button" class="lead-status-column is-active" data-lead-filter="all"><span>Все</span><b data-count="all">0</b></button><button type="button" class="lead-status-column is-fresh" data-lead-filter="fresh" title="Заявки, по которым ещё не звонили"><span>Свежие лиды</span><b data-count="fresh">0</b></button><button type="button" class="lead-status-column is-booked" data-lead-filter="booked"><span>Записались</span><b data-count="booked">0</b></button><button type="button" class="lead-status-column is-attended" data-lead-filter="attended"><span>Пришли</span><b data-count="attended">0</b></button><button type="button" class="lead-status-column is-no-answer" data-lead-filter="no_answer"><span>Не ответили</span><b data-count="no_answer">0</b></button><button type="button" class="lead-status-column is-callback" data-lead-filter="callback"><span>Перезвонить</span><b data-count="callback">0</b></button><button type="button" class="lead-status-column is-student" data-lead-filter="student"><span>Ученики</span><b data-count="student">0</b></button><button type="button" class="lead-status-column is-archive" data-lead-filter="archive"><span>Архив</span><b data-count="archive">0</b></button></nav>' : '') + '<div class="custom-record-toolbar"><label class="search-box"><span>⌕</span><input id="customRecordSearch" type="search" placeholder="Поиск по имени и телефону" autocomplete="off"></label><span id="customRecordCount" class="custom-record-count"></span></div>' + (isExcelLeads ? '<button type="button" id="studentSearchHint" class="student-search-hint hidden"></button><div class="excel-lead-list-head"><span>ИМЯ</span><span>ТЕЛЕФОН</span><button class="excel-lead-date-sort" id="excelLeadDateSort" type="button" aria-label="Сортировать по дате создания лида">ДАТА ЛИДА <span aria-hidden="true">↓</span></button><span></span></div>' : '') + '<div id="customRecordList" class="crm-list"><div class="loading-row">Загрузка…</div></div>';
  }
  if (nestedInBloggers) {
    const sourceRows = state.promos.filter(isFargonaTezkorPromo);
    $("sourceResultCount").textContent = String(sourceRows.length);
    $("sourcePromoList").innerHTML = sourceRows.map(sourcePromoCard).join("") || '<div class="empty-state">Пока нет находок. Новые результаты появятся здесь после загрузки автопилота.</div>';
    return;
  }
  const result = await db.from("custom_records").select("*").eq("tab_id", tab.id).order("created_at", { ascending: false });
  if (result.error) { if (!nestedInBloggers) $("customRecordList").textContent = result.error.message; return; }
  if (tab.name === excelLeadsTabName) await Promise.all([loadStudentSummaries(tab.id), loadLeadArchive(tab.id)]); else { studentSummary.clear(); leadArchive = { rows: [], lost: [] }; }
  const fields = Array.isArray(tab.fields) ? tab.fields : [];
  const sourceRows = nestedInBloggers ? state.promos.filter(isFargonaTezkorPromo) : [];
  const sourceUrls = new Set(sourceRows.map((row) => String(row.permalink || "").replace(/\/$/, "").toLowerCase()));
  const customRows = (result.data || []).filter((record) => {
    const post = Object.entries(record.values || {}).find(([name]) => /публикац|пост|permalink|post link/i.test(name))?.[1];
    return !post || !sourceUrls.has(String(post).replace(/\/$/, "").toLowerCase());
  });
  if (nestedInBloggers) {
    const cards = customRows.map((record) => customSourceRecordCard(record, fields)).concat(sourceRows.map(sourcePromoCard));
    $("sourceResultCount").textContent = String(cards.length);
    $("sourcePromoList").innerHTML = cards.join("") || '<div class="empty-state">Пока нет находок. Новые результаты появятся здесь после загрузки автопилота.</div>';
  } else {
    const recordById = new Map(customRows.map((record) => [String(record.id), record]));
    let leadSortAscending = false;
    const leadFilters = ["queue", "all", "fresh", "booked", "attended", "no_answer", "callback", "student", "archive"];
    // Лиды открываются на очереди звонков: порядок работы задаёт она. «Все лиды» — соседний режим для поиска и просмотра.
    let leadStatusFilter = tab.name !== excelLeadsTabName ? "all" : leadFilters.includes(options.filter) ? options.filter : "queue";
    // Ученики (есть карточка ученика или статус «student») лежат только под кнопкой «Ученики»: в остальных списках их нет.
    const studentsSeparate = tab.name === excelLeadsTabName;
    const isStudentRecord = (record) => studentsSeparate && (String(record.values?.["Статус консультации"] || "") === "student" || studentSummary.has(record.id));
    // Очередь на сейчас — по правилам (leadQueueItem, leadQueueOrder). later — сколько лидов ждут назначенного
    // времени; calledToday — кому сегодня уже позвонили и кто из очереди вышел.
    const queueView = () => {
      const nowMs = Date.now();
      const entries = [];
      let later = 0;
      if (tab.name === excelLeadsTabName) customRows.forEach((record) => {
        if (isStudentRecord(record)) return;
        const item = leadQueueItem(record, nowMs, false);
        if (!item) { later++; return; }
        entries.push({ record, ...item, reason: leadQueueReason(item), say: leadQueueSay(item), live: item.group === "callback" || item.group === "new" });
      });
      entries.sort((a, b) => leadQueueOrder(a, b, nowMs));
      entries.forEach((entry, index) => { entry.rank = index + 1; });
      const byId = new Map(entries.map((entry) => [entry.record.id, entry]));
      const lastCallDay = (values) => { const log = leadCallLog(values); const at = log.length ? Date.parse(log[log.length - 1].at || "") : NaN; return Number.isFinite(at) ? leadQueueDay(at) : -1; };
      const calledToday = tab.name !== excelLeadsTabName ? [] : customRows.filter((record) => !byId.has(record.id) && !isStudentRecord(record) && lastCallDay(record.values) === leadQueueDay(nowMs));
      return { entries, later, calledToday, byId };
    };
    // Сколько звонков записано сегодня: по журналам «Звонки» лидов в работе и ушедших сегодня в архив.
    const callsToday = () => {
      const today = leadQueueDay(Date.now());
      let count = 0;
      const add = (values) => leadCallLog(values).forEach((entry) => { const at = Date.parse(entry?.at || ""); if (Number.isFinite(at) && leadQueueDay(at) === today) count++; });
      customRows.forEach((record) => add(record.values));
      leadArchive.rows.forEach((row) => add(row.values));
      return count;
    };
    // Отпечаток того, что сейчас на экране: автообновление перерисовывает список, только если он изменился.
    let lastLiveSignature = "";
    const leadsSignature = () => {
      const nowMs = Date.now();
      return leadArchive.rows.length + "|" + customRows.map((record) => {
        const student = studentSummary.get(record.id);
        return record.id + ":" + leadTextSig(JSON.stringify(record.values || {})) + ":" + (leadQueueItem(record, nowMs, isStudentRecord(record))?.group || "") + ":" + (student ? student.price + "/" + student.paid : "");
      }).join(",");
    };
    // В очереди оператор меняет статусы и пишет итоги — после этого остаёмся в очереди, а не прыгаем в колонку статуса.
    const followFilter = (filter) => { if (leadStatusFilter !== "queue" && filter) leadStatusFilter = filter; };
    const renderLeadStatusColumns = (queue) => {
      const columns = $("leadStatusColumns");
      if (!columns) return;
      const inQueue = leadStatusFilter === "queue";
      const counts = { all: 0, fresh: 0, booked: 0, attended: 0, no_answer: 0, callback: 0, student: 0, archive: leadArchive.rows.length };
      customRows.forEach((record) => {
        if (isStudentRecord(record)) { counts.student++; return; }
        counts.all++;
        if (freshLeadInfo(record)) counts.fresh++;
        const status = String(record.values?.["Статус консультации"] || "new");
        if (status === "booked") counts.booked++;
        if (status === "attended") counts.attended++;
        if (status === "no_answer") counts.no_answer++;
        if (status === "callback") counts.callback++;
      });
      // Переключатель режимов: очередь звонков (главная) или весь список. В очереди фильтры и поиск не нужны.
      document.querySelectorAll("#leadModeSwitch [data-lead-mode]").forEach((button) => {
        const active = (button.dataset.leadMode === "queue") === inQueue;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-selected", String(active));
        button.querySelector("[data-mode-count]").textContent = String(button.dataset.leadMode === "queue" ? queue.entries.length : counts.all);
      });
      page.classList.toggle("is-queue-mode", inQueue);
      columns.classList.toggle("hidden", inQueue);
      page.querySelector(".custom-record-toolbar")?.classList.toggle("hidden", inQueue);
      columns.querySelectorAll("[data-lead-filter]").forEach((button) => {
        const filter = button.dataset.leadFilter;
        button.classList.toggle("is-active", filter === leadStatusFilter);
        button.setAttribute("aria-pressed", String(filter === leadStatusFilter));
        button.querySelector("[data-count]").textContent = String(counts[filter] ?? 0);
        // «Свежие лиды»: пока есть заявки без звонка, счётчик оранжевый — видно сразу.
        if (filter === "fresh") button.classList.toggle("has-fresh", counts.fresh > 0);
      });
      // Строка фильтров на телефоне прокручивается вбок: держим выбранную кнопку на виду.
      const activeColumn = columns.querySelector(".is-active");
      if (activeColumn && columns.scrollWidth > columns.clientWidth) columns.scrollLeft = Math.max(0, activeColumn.offsetLeft - (columns.clientWidth - activeColumn.offsetWidth) / 2);
      // Нижнее меню телефона: подсвечиваем «Лиды» или «Ученики» — смотря какой список открыт.
      document.querySelectorAll("#mobileNav .excel-leads-mobile-nav").forEach((node) => node.classList.toggle("active", node.classList.contains("students-mobile-nav") === (leadStatusFilter === "student")));
    };
    const renderCustomRecords = () => {
      const inQueue = leadStatusFilter === "queue";
      const queue = queueView();
      // В очереди поиска нет: искать человека — во «Все лиды».
      const query = inQueue ? "" : $("customRecordSearch").value.trim().toLocaleLowerCase();
      const matchesQuery = (record) => !query || Object.values(record.values || {}).some((value) => String(value ?? "").toLocaleLowerCase().includes(query));
      const inFilter = inQueue ? queue.entries.map((entry) => entry.record) : customRows.filter((record) => {
        const student = isStudentRecord(record);
        if (leadStatusFilter === "student") return student;
        if (student) return false;
        if (leadStatusFilter === "fresh") return Boolean(freshLeadInfo(record));
        const status = String(record.values?.["Статус консультации"] || "new");
        return leadStatusFilter === "all" || status === leadStatusFilter;
      });
      const visible = inFilter.filter(matchesQuery);
      // Архив — отдельный список: лиды, которых убрали из работы (отказ, не дозвонились, удалённые).
      const inArchive = leadStatusFilter === "archive";
      const archiveVisible = !inArchive ? [] : leadArchive.rows.filter((row) => !query || [row.values?.["Имя"], row.values?.["Телефон"], row.reason, row.reason_note].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)));
      if (tab.name === excelLeadsTabName) lastLeadFilter = leadStatusFilter;
      renderLeadStatusColumns(queue);
      // Очередь уже стоит по порядку. Остальные списки — по дате создания лида.
      // В «Свежих» — по времени заявки (у повторной — по последней), чтобы только что пришедшие были наверху.
      const leadSortTime = (record) => leadStatusFilter === "fresh"
        ? freshLeadInfo(record)?.at || 0
        : Date.parse(record.values?.created_time || record.created_at || "") || 0;
      if (!inQueue && tab.name === excelLeadsTabName) visible.sort((a, b) => {
        const aTime = leadSortTime(a), bTime = leadSortTime(b);
        return leadSortAscending ? aTime - bTime : bTime - aTime;
      });
      if (tab.name === excelLeadsTabName) {
        renderHighIntentLeads(leadStatusFilter === "student" || inQueue || inArchive ? [] : visible);
        renderCallQueuePanel(inQueue, { now: queue.entries.length, later: queue.later, today: callsToday(), fresh: customRows.filter((record) => !isStudentRecord(record) && freshLeadInfo(record)).length });
        // У учеников третья колонка — оплата, а не дата лида: заголовки колонок там только путали бы.
        page.querySelector(".excel-lead-list-head")?.classList.toggle("hidden", inQueue || inArchive || leadStatusFilter === "student");
      }
      // Поиск по лидам подсказывает, если такой человек уже среди учеников (они в этом списке не показываются).
      const studentHint = $("studentSearchHint");
      if (studentHint) {
        const hiddenStudents = query && leadStatusFilter !== "student" ? customRows.filter((record) => isStudentRecord(record) && matchesQuery(record)).length : 0;
        studentHint.classList.toggle("hidden", !hiddenStudents);
        studentHint.textContent = hiddenStudents ? "Ещё " + hiddenStudents + " в «Ученики» — показать" : "";
        studentHint.onclick = () => { leadStatusFilter = "student"; renderCustomRecords(); };
      }
      const shownCount = inArchive ? archiveVisible.length : visible.length, filterCount = inArchive ? leadArchive.rows.length : inFilter.length;
      $("customRecordCount").textContent = query ? shownCount + " из " + filterCount + " записей" : filterCount + " записей";
      let listHtml = "";
      let queueCurrentId = "";
      if (inArchive) {
        // О части лидов, удалённых до появления архива, известно только то, что они были: их считаем одной строкой.
        const lost = leadArchive.lost;
        const day = (iso) => callbackTimeText(iso).slice(0, 5);
        const lostFrom = lost.map((row) => row.related?.recovered?.last_seen).filter(Boolean).sort()[0], lostTo = lost.map((row) => row.deleted_at).filter(Boolean).sort().pop();
        const lostNote = lost.length ? '<p class="archive-lost-note">' + escapeHtml("Ещё " + lost.length + " лидов удалены " + (lostFrom ? day(lostFrom) + "–" : "") + day(lostTo) + " до появления архива: их данные не сохранились.") + '</p>' : "";
        listHtml = (archiveVisible.map((row, index) => archivedLeadCard(row, canManage, index)).join("") || '<div class="empty-state">' + (query ? "По этому запросу записей нет." : "Архив пуст.") + '</div>') + lostNote;
      } else if (inQueue) {
        // По одному лиду на экране: позвонил → записал звонок → открывается следующий. Пропущенные уходят в конец очереди.
        const waiting = queue.entries;
        let pool = waiting.filter((entry) => !queueSkipped.has(String(entry.record.id)));
        if (!pool.length) { queueSkipped.clear(); pool = waiting; }
        const current = waiting.find((entry) => String(entry.record.id) === queueFocusId) || pool[0];
        const nameOf = (record) => escapeHtml(record.values?.["Имя"] || "Без имени");
        if (current) {
          queueCurrentId = String(current.record.id);
          const rest = [...pool, ...waiting.filter((entry) => !pool.includes(entry))].filter((entry) => entry !== current);
          listHtml = '<h2 class="queue-section is-next"><span>Следующий звонок</span>' + (rest.length ? '<i>·</i><span>ещё в очереди</span><b>' + rest.length + '</b>' : '') + '</h2>'
            + customRecordCard(current.record, fields, canManage, 0, current)
            + (rest.length ? '<div class="queue-focus-nav"><button class="button secondary" id="queueSkip" type="button">Пропустить →</button></div>'
              + '<details class="queue-rest"><summary><span>Дальше в очереди</span><b>' + rest.length + '</b></summary>' + rest.map((entry) => '<button type="button" class="queue-rest-item" data-queue-jump="' + escapeHtml(entry.record.id) + '"><b>' + nameOf(entry.record) + '</b><span>' + escapeHtml(entry.reason || "") + '</span></button>').join("") + '</details>' : '');
        } else {
          listHtml = '<div class="empty-state queue-finished">Сейчас звонить некому: все лиды ждут назначенного времени. Весь список — во вкладке «Все лиды».</div>';
        }
        // Кому сегодня уже позвонили: видно, что день идёт, и куда лид ушёл из очереди.
        const called = queue.calledToday;
        if (called.length) listHtml += '<details class="queue-rest is-done"><summary><span>Сегодня позвонили</span><b>' + called.length + '</b></summary>' + called.map((record) => '<p class="queue-rest-item"><b>' + nameOf(record) + '</b>' + leadStatusHtml(record.values || {}) + '</p>').join("") + '</details>';
      } else {
        // В общем списке лид из очереди помечен значком: видно, что ему пора звонить.
        listHtml = visible.map((record, index) => {
          const entry = queue.byId.get(record.id);
          // В «Свежих» вместо значка очереди — когда пришла заявка.
          const fresh = leadStatusFilter === "fresh" ? freshLeadInfo(record) : null;
          return customRecordCard(record, fields, canManage, index, fresh ? { ...(entry || {}), badge: true, fresh } : entry ? { ...entry, badge: true } : null);
        }).join("") || '<div class="empty-state">' + (query ? "По этому запросу записей нет." : leadStatusFilter === "fresh" ? "Свежих заявок нет: по всем заявкам уже позвонили." : "Записей пока нет.") + '</div>';
      }
      $("customRecordList").innerHTML = listHtml;
      lastLiveSignature = leadsSignature();
      // «Свежие лиды» в полосе над очередью открывают колонку свежих заявок.
      page.querySelectorAll("[data-open-fresh]").forEach((button) => button.onclick = () => { leadStatusFilter = "fresh"; renderCustomRecords(); });
      if (String(tab.name).trim().toLowerCase() === "blogerlik leadlari bolalar") attachYbaInviteActions(visible);
      document.querySelectorAll(".custom-record-edit").forEach((button) => button.onclick = () => {
        const record = recordById.get(button.dataset.recordId);
        if (record) openCustomRecordDialog(tab, tab.name === excelLeadsTabName ? excelLeadEditFields(fields) : fields, record);
      });
      // После записи звонка остаёмся там же: в очереди открывается следующий лид, в списке карточка обновляется на месте.
      const afterCall = (change) => {
        queueFocusId = "";
        if (change?.archived) {
          const index = customRows.findIndex((row) => String(row.id) === String(change.archived));
          if (index >= 0) customRows.splice(index, 1);
          recordById.delete(String(change.archived));
          loadLeadArchive(tab.id).then(() => { if (state.selectedCustomTab?.id === tab.id && page.isConnected) renderCustomRecords(); });
        }
        if (change?.status === "student") followFilter("student");
        renderCustomRecords();
      };
      document.querySelectorAll(".lead-call-action").forEach((button) => button.onclick = () => {
        const record = recordById.get(button.dataset.recordId);
        if (record) openCallDialog(tab, record, afterCall);
      });
      document.querySelectorAll(".lead-archive-action").forEach((button) => button.onclick = () => {
        const record = recordById.get(button.dataset.recordId);
        if (record) openArchiveDialog(tab, record, () => afterCall({ archived: record.id }));
      });
      document.querySelectorAll(".lead-restore-action").forEach((button) => button.onclick = async () => {
        button.disabled = true;
        const result = await db.rpc("restore_archived_record", { p_record: button.dataset.recordId });
        if (result.error || !result.data?.ok) {
          button.disabled = false;
          toast(result.data?.error === "duplicate" ? "Такая заявка уже есть в списке лидов." : result.data?.error === "forbidden" ? "Нет прав на возврат из архива." : "Не удалось вернуть лида. Попробуйте ещё раз.");
          return;
        }
        toast(result.data.duplicate_phone ? "Лид возвращён. В списке уже есть лид с этим телефоном — проверьте, не дубль ли." : "Лид возвращён в список");
        await showCustomTab(tab, { filter: "all" });
      });
      if ($("queueSkip")) $("queueSkip").onclick = () => { queueSkipped.add(queueCurrentId); queueFocusId = ""; renderCustomRecords(); };
      document.querySelectorAll("[data-queue-jump]").forEach((button) => button.onclick = () => { queueFocusId = button.dataset.queueJump; renderCustomRecords(); page.querySelector(".queue-section")?.scrollIntoView({ block: "start", behavior: "smooth" }); });
      document.querySelectorAll(".lead-student-action").forEach((button) => button.onclick = () => {
        const record = recordById.get(button.dataset.recordId);
        if (!record) return;
        openStudentDialog(tab, record, (filter) => { followFilter(filter); renderCustomRecords(); });
      });
      document.querySelectorAll(".custom-record-delete").forEach((button) => button.onclick = async () => {
        const record = recordById.get(button.dataset.recordId);
        if (!record || !window.confirm(state.language === "uz" ? uzText("Удалить эту запись из CRM? Это действие нельзя отменить.") : "Удалить эту запись из CRM? Это действие нельзя отменить.")) return;
        button.disabled = true;
        const { data, error } = await db.from("custom_records").delete().eq("id", record.id).select("id").maybeSingle();
        if (error || !data) { button.disabled = false; toast(error ? "Не удалось удалить запись. Проверьте права доступа." : "Запись не найдена или у вас нет прав на удаление."); return; }
        toast("Запись удалена");
        await showCustomTab(tab, { filter: lastLeadFilter });
      });
    };
    $("customRecordSearch").oninput = renderCustomRecords;
    $("leadStatusColumns")?.querySelectorAll("[data-lead-filter]").forEach((button) => {
      button.onclick = () => { leadStatusFilter = button.dataset.leadFilter; renderCustomRecords(); };
    });
    page.querySelectorAll("#leadModeSwitch [data-lead-mode]").forEach((button) => {
      button.onclick = () => { leadStatusFilter = button.dataset.leadMode === "queue" ? "queue" : "all"; renderCustomRecords(); };
    });
    $("excelLeadDateSort")?.addEventListener("click", () => {
      leadSortAscending = !leadSortAscending;
      const direction = $("excelLeadDateSort").querySelector("span");
      direction.textContent = leadSortAscending ? "↑" : "↓";
      $("excelLeadDateSort").setAttribute("aria-label", leadSortAscending ? "Сначала лиды с более ранней датой создания" : "Сначала лиды с более поздней датой создания");
      renderCustomRecords();
    });
    renderCustomRecords();
    if (tab.name === excelLeadsTabName) {
      // Раз в минуту открытый список сам подтягивает новые заявки и чужие изменения: новая заявка и наступивший перезвон
      // встают в очередь сами. Не мешаем, пока открыто окно или меню или идёт набор текста.
      let loading = false;
      // Кнопка действия выключена, пока её запрос в пути (статус, удаление): в этот момент список не подменяем.
      const busy = () => Boolean(document.querySelector("dialog[open], details.lead-more[open]")) || Boolean(page.querySelector("#customRecordList button:disabled"));
      const refreshLeads = async () => {
        if (state.selectedCustomTab?.id !== tab.id || !page.isConnected || !page.classList.contains("active")) { stopLeadsLive(); return; }
        const focused = document.activeElement;
        if (loading || busy() || document.hidden || (focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName))) return;
        loading = true;
        try {
          const queuedBefore = new Set(queueView().entries.map((entry) => entry.record.id));
          const fresh = await db.from("custom_records").select("*").eq("tab_id", tab.id).order("created_at", { ascending: false });
          if (fresh.error) return;
          await Promise.all([loadStudentSummaries(tab.id), loadLeadArchive(tab.id)]);
          // Пока шла загрузка, могли уйти со страницы, открыть окно или нажать кнопку — тогда ничего не трогаем.
          if (state.selectedCustomTab?.id !== tab.id || !page.isConnected || busy()) return;
          customRows.splice(0, customRows.length, ...(fresh.data || []));
          recordById.clear();
          customRows.forEach((record) => recordById.set(String(record.id), record));
          if (leadsSignature() === lastLiveSignature) return;
          renderCustomRecords();
          const arrived = queueView().entries.filter((entry) => !queuedBefore.has(entry.record.id));
          if (arrived.some((entry) => entry.group === "new")) toast("⚡ Новая заявка — в очереди");
          else if (arrived.some((entry) => entry.group === "callback")) toast("⏰ Пора перезвонить — лид в очереди");
        } finally { loading = false; }
      };
      leadsLiveRefresh = refreshLeads;
      leadsLiveTimer = setInterval(refreshLeads, leadsLiveEveryMs);
    }
    $("customAddRecord")?.addEventListener("click", () => openCustomRecordDialog(tab, tab.name === excelLeadsTabName ? excelLeadEditFields(fields) : fields));
    if (tab.name === excelLeadsTabName && canManage) {
      $("excelLeadUpload").onclick = () => $("excelLeadFile").click();
      $("excelLeadTemplate").onclick = downloadExcelLeadsTemplate;
      $("excelLeadFile").onchange = (event) => importExcelLeads(event, tab, customRows);
    }
  }
}

function downloadExcelLeadsTemplate() {
  if (!window.XLSX) { toast("Модуль Excel пока недоступен"); return; }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Имя", "Телефон", "created_time"]]), "Лиды");
  XLSX.writeFile(workbook, "CRM_лиды_шаблон.xlsx");
}

function normalizeLeadPhone(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("998") && digits.length === 12) digits = digits.slice(3);
  return digits;
}

async function importExcelLeads(event, tab, existingRows) {
  const input = event.target, file = input.files?.[0];
  if (!file) return;
  showMessage("excelLeadImportMessage", "Читаю Excel…", "");
  try {
    if (!window.XLSX) throw new Error("Не загрузился модуль Excel. Обновите страницу и попробуйте снова.");
    if (file.size > 5 * 1024 * 1024) throw new Error("Размер файла больше 5 МБ.");
    const workbook = XLSX.read(await file.arrayBuffer(), { cellDates: true });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false });
    if (matrix.length < 2) throw new Error("В файле нет строк с данными.");
    const normalizeHeader = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, " ").trim();
    const headers = matrix[0].map(normalizeHeader);
    const nameColumn = headers.findIndex((value) => ["имя", "фио", "имя фамилия", "full name", "name", "ism", "ism familiya"].includes(value));
    const phoneColumn = headers.findIndex((value) => ["телефон", "номер", "номер телефона", "телефон номер", "phone", "phone number", "number", "telefon", "telefon raqami"].includes(value));
    const createdTimeColumn = headers.findIndex((value) => ["created time", "created at", "created date", "lead created", "дата создания", "дата создания лида"].includes(value));
    if (nameColumn < 0 || phoneColumn < 0) throw new Error("Нужны два столбца с заголовками «Имя» и «Телефон». Скачайте шаблон CRM и вставьте данные под заголовки.");
    const dataRows = matrix.slice(1).map((cells, index) => {
      const createdCell = createdTimeColumn < 0 ? null : sheet[XLSX.utils.encode_cell({ r: index + 1, c: createdTimeColumn })];
      return { row: index + 2, name: String(cells[nameColumn] ?? "").trim(), phone: String(cells[phoneColumn] ?? "").trim(), createdTime: createdTimeColumn < 0 ? "" : excelLeadDateValue(createdCell?.v ?? cells[createdTimeColumn]) };
    }).filter((row) => row.name || row.phone);
    if (!dataRows.length) throw new Error("Не найдены заполненные строки с именем и телефоном.");
    if (dataRows.length > 500) throw new Error("В файле больше 500 строк. Разделите таблицу на несколько файлов.");
    const byPhone = new Map();
    for (const record of existingRows) {
      const key = normalizeLeadPhone(record.values?.["Телефон"]);
      if (key && !byPhone.has(key)) byPhone.set(key, record);
    }
    let added = 0, updated = 0, skipped = 0;
    const issues = [];
    for (const row of dataRows) {
      const digits = normalizeLeadPhone(row.phone);
      if (!row.name || digits.length < 7 || digits.length > 15) { skipped++; issues.push("строка " + row.row + ": проверьте имя и номер"); continue; }
      const found = byPhone.get(digits);
      const values = { ...(found?.values || {}), "Имя": row.name, "Телефон": row.phone, "Последний изменивший": excelLeadEditedBy() };
      trackExcelLeadSubmission(values, row.createdTime);
      const updatedAt = new Date().toISOString();
      const saved = found
        ? await db.from("custom_records").update({ values, updated_at: updatedAt }).eq("id", found.id).select("id").maybeSingle()
        : await db.from("custom_records").insert({ tab_id: tab.id, values }).select("id").single();
      if (saved.error || !saved.data) { skipped++; issues.push("строка " + row.row + ": не удалось сохранить"); continue; }
      if (found) { found.values = values; found.updated_at = updatedAt; updated++; }
      else { const created = { id: saved.data.id, tab_id: tab.id, values, created_at: updatedAt, updated_at: updatedAt }; existingRows.unshift(created); byPhone.set(digits, created); added++; }
    }
    const summary = "Excel обработан: добавлено " + added + ", обновлено " + updated + ", пропущено " + skipped + ". Файл не сохранялся в CRM." + (issues.length ? " Примеры: " + issues.slice(0, 3).join("; ") : "");
    await showCustomTab(tab, { filter: "all" }); // после загрузки Excel показываем весь список: там видно, что добавилось
    showMessage("excelLeadImportMessage", summary, skipped ? "error" : "success");
  } catch (error) {
    showMessage("excelLeadImportMessage", error.message || "Не удалось прочитать Excel.", "error");
  } finally { input.value = ""; }
}
$("customRecordForm").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  const formValues = Object.fromEntries([...document.querySelectorAll("#customRecordFields [data-field-name]")].map((input) => [input.dataset.fieldName, input.value.trim()]));
  const record = state.selectedCustomRecord;
  const tab = state.selectedCustomTab;
  const callResultChanged = Boolean(record && tab?.name === excelLeadsTabName && formValues["Результат последнего звонка"] && formValues["Результат последнего звонка"] !== String(record.values?.["Результат последнего звонка"] || "").trim());
  const aiBefore = String(record?.values?.["ИИ-комментарий"] || "");
  // У «B2B заказов» в записи есть поля вне формы (ответы анкеты, кто из операторов взял, журнал звонков) — правка их не стирает.
  const values = tab?.name === excelLeadsTabName ? { ...(record?.values || {}), ...formValues, "Последний изменивший": excelLeadEditedBy() } : tab?.id === b2bOrdersTabId ? { ...(record?.values || {}), ...formValues } : formValues;
  const updatedAt = new Date().toISOString();
  const result = record
    ? await db.from("custom_records").update({ values, updated_at: updatedAt }).eq("id", record.id).select("id").maybeSingle()
    : await db.from("custom_records").insert({ tab_id: tab?.id, values }).select("id").single();
  button.disabled = false;
  if (result.error || !result.data) { showMessage("customRecordMessage", result.error?.message || "Не удалось сохранить изменения. Проверьте права доступа.", "error"); return; }
  state.selectedCustomRecord = null;
  $("customRecordDialog").close();
  await showCustomTab(tab, { filter: lastLeadFilter });
  if (callResultChanged) watchAiComment(record.id, tab, aiBefore);
};
$("customTabForm").onsubmit = async (event) => {
  event.preventDefault(); const rows = $("customTabFields").value.split("\n").map((line) => line.trim()).filter(Boolean);
  const fields = rows.map((line) => { const [name, type = "text"] = line.split("—").map((part) => part.trim()); return { name, type: ["text","phone","date","select","status","link","file"].includes(type) ? type : "text" }; });
  const viewers = $("customTabViewAccess").value.split(",");
  const editors = $("customTabEditAccess").value.split(",");
  const result = await db.from("custom_tabs").insert({ name: $("customTabName").value.trim(), fields, viewer_roles: viewers, editor_roles: editors }).select("*").single();
  if (result.error) { showMessage("customTabMessage", result.error.message || "Не удалось создать вкладку.", "error"); return; }
  state.tabs.push(result.data); $("customTabDialog").close(); event.target.reset(); renderCustomTabs(); toast("Вкладка создана"); showCustomTab(result.data);
};
function apDate(d){const x=new Date(d.getTime()-d.getTimezoneOffset()*60000);return x.toISOString().slice(0,10)}
function apPrompt(){const ru=state.language==="ru",blog=$("autopilotBlogger").value.trim()||"Fargona Tezkor",sizes=[];if($("autopilotSmall").checked)sizes.push(ru?"малые":"kichik");if($("autopilotMedium").checked)sizes.push(ru?"средние":"o‘rta");const n=Math.min(100,Math.max(1,Number($("autopilotCount").value)||10)),from=$("autopilotFrom").value,to=$("autopilotTo").value;if(!sizes.length)return ru?"Выберите хотя бы один размер бизнеса.":"Kamida bitta biznes hajmini tanlang.";if(from>to)return ru?"Дата начала должна быть раньше окончания.":"Boshlanish sanasi tugashdan oldin bo‘lishi kerak.";return ru?`Работай через подключённый Chrome: открой публичный профиль Instagram «${blog}» и проверь публикации за период с ${from} по ${to} включительно. Ищи рекламировавшиеся там местные бизнесы Ферганской области: ${sizes.join(" и ")}, до ${n} разных подтверждённых бизнесов. Не заменяй проверку публикаций в Chrome общим веб-поиском. Если Chrome недоступен, попроси пользователя открыть или подключить его и остановись; не заявляй, что проверил Instagram.

Считай рекламой пост только при явной рекламе, рекомендации, отметке бизнеса или рекламном сотрудничестве. Для каждой находки укажи название, город/район, дату и фактический профиль Instagram, где размещён рекламный пост, в виде ссылки на профиль или @username. Заполни колонку blogger этим профилем — CRM создаст профиль и папку отдельно для каждого значения. Не подменяй фактический источник выбранным в запросе блогером, если публикацию разместил другой профиль. Также укажи ссылку на пост, короткое доказательство рекламы и публичный источник телефона. Если телефон не найден открыто — оставь пустым, не угадывай. Подготовь скачиваемый Excel для импорта в CRM с точными заголовками: business, phone, phone_source, city, blogger, permalink, published_at, evidence. Не дублируй бизнесы и не включай догадки. Не входи в аккаунты. Если потребуется вход, появится CAPTCHA, блокировка или ошибка загрузки Instagram — остановись и сообщи мне, ничего не обходи. При нуле подтверждённых бизнесов не создавай и не прикладывай пустой Excel; объясни, что именно помешало проверке.`:`Ulangan Chrome orqali ishlagin: Instagram’da «${blog}» ochiq profilini ochib, ${from} dan ${to} gacha bo‘lgan postlarni tekshir. Farg‘ona viloyatida shu bloger reklama qilgan mahalliy bizneslarni izla. Hajmi: ${sizes.join(" va ")}. ${n} tagacha tasdiqlangan, takrorlanmaydigan biznes top. Har biri uchun nomi, shahar/tuman, sana va reklama posti joylangan haqiqiy Instagram profilini havola yoki @username ko‘rinishida yoz. blogger ustuniga aynan shu profilni kiriting — CRM har bir profil uchun alohida sahifa va papka yaratadi. Agar postni boshqa profil joylagan bo‘lsa, qidiruvda tanlangan bloger bilan almashtirmang. Post havolasi, reklama dalili va telefonning ochiq manbasini ham yoz. Telefon topilmasa taxmin qilma. CRM uchun aynan business, phone, phone_source, city, blogger, permalink, published_at, evidence ustunlari bilan yuklab olinadigan Excel tayyorla. Faqat ochiq sahifalardan foydalan, akkauntga kirmagin. Kirish, CAPTCHA, bloklash yoki Instagram yuklanish xatosi chiqsa, to‘xtab xabar ber; chetlab o‘tma. Tasdiqlangan biznes topilmasa, bo‘sh Excel yaratma va tekshiruvga nima xalaqit berganini tushuntir.`}
function renderAutopilot(){if(!$("autopilotFrom").value)$("autopilotFrom").value=apDate(new Date(Date.now()-6*86400000));if(!$("autopilotTo").value)$("autopilotTo").value=apDate(new Date());const opts=new Set(["Fargona Tezkor"]);for(const row of state.promos||[]){const n=row.blogger?.display_name||row.blogger?.username;if(n)opts.add(String(n))}$("autopilotBloggerOptions").innerHTML=[...opts].map(n=>'<option value="'+escapeHtml(n)+'"></option>').join("");const p=apPrompt();$("autopilotPrompt").value=p;$("openAutopilotSearch").href="https://chatgpt.com/?q="+encodeURIComponent(p);$("openAutopilotSearch").setAttribute("aria-disabled",!($("autopilotSmall").checked||$("autopilotMedium").checked)||$("autopilotFrom").value>$("autopilotTo").value?"true":"false")}
for(const id of ["autopilotBlogger","autopilotSmall","autopilotMedium","autopilotCount","autopilotFrom","autopilotTo"])$(id).addEventListener("input",renderAutopilot);
$("copyAutopilotPrompt").onclick=async()=>{try{await navigator.clipboard.writeText($("autopilotPrompt").value);toast(state.language==="ru"?"Запрос скопирован":"So‘rov nusxalandi")}catch{$("autopilotPrompt").select();document.execCommand("copy")}};

const i18n = { ru: { navHr: "Вакансии", navBloggers: "Блогеры", navShows: "Заявки на шоу", navAutopilot: "Автопилот", autopilotTitle: "Автопилот", autopilotSubtitle: "Выберите блогера и параметры — CRM подготовит запрос.", newTab: "Новая вкладка", bloggersTitle: "Блогеры и реклама", bloggersSubtitle: "Автопилот и ресерч сгруппированы по профилю источника.", hrTitle: "Вакансии", hrSubtitle: "Каждая кампания — своя папка. Новая кампания появляется здесь сама.", showsTitle: "Заявки на ТВ-шоу", showsSubtitle: "Бренд-фейс и мобилографы в одном списке.", addPromo: "Добавить рекламу", addShow: "Добавить заявку", researchTitle: "Ресерч в Chrome раз в 2 недели", last7: "Последние 7 дней", allTime: "За всё время", allStages: "Все этапы", new: "Новая", contacted: "Связались", interview: "Собеседование", hired: "Принята", rejected: "Отказ", reviewed: "Просмотрена", casting: "Кастинг", chosen: "Выбрана", allCategories: "Все категории", brandFace: "Бренд-фейс", mobileographer: "Мобилограф", promoSearch: "Бизнес, блогер или телефон", searchNamePhone: "Имя или телефон", showSearch: "Имя, телефон или город" }, uz: { navHr: "Vakansiyalar", navBloggers: "Blogerlar", navShows: "Shou arizalari", navAutopilot: "Avtopilot", autopilotTitle: "Avtopilot", autopilotSubtitle: "Blogerni tanlang — CRM qidiruv so‘rovini tayyorlaydi.", newTab: "Yangi bo‘lim", bloggersTitle: "Blogerlar va reklama", bloggersSubtitle: "Avtopilot natijalari manba profili bo‘yicha guruhlangan.", hrTitle: "Vakansiyalar", hrSubtitle: "Har bir kampaniya — alohida papka. Yangi kampaniya bu yerda o‘zi paydo bo‘ladi.", showsTitle: "TV-shou arizalari", showsSubtitle: "Brend-feys va mobilograflar bitta ro‘yxatda.", addPromo: "Reklama qo‘shish", addShow: "Ariza qo‘shish", researchTitle: "Chrome’da har 2 haftada qidiruv", last7: "Oxirgi 7 kun", allTime: "Barcha vaqt", allStages: "Barcha bosqichlar", new: "Yangi", contacted: "Bog‘lanildi", interview: "Suhbat", hired: "Qabul qilindi", rejected: "Rad etildi", reviewed: "Ko‘rib chiqildi", casting: "Kasting", chosen: "Tanlandi", allCategories: "Barcha toifalar", brandFace: "Brend-feys", mobileographer: "Mobilograf", promoSearch: "Biznes, bloger yoki telefon", searchNamePhone: "Ism yoki telefon", showSearch: "Ism, telefon yoki shahar" } };
function applyLanguage() { document.documentElement.lang = state.language === "ru" ? "ru" : "uz-Latn"; document.querySelectorAll("[data-i18n]").forEach((node) => { const value = i18n[state.language][node.dataset.i18n]; if (value) node.textContent = value; }); document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => { const value = i18n[state.language][node.dataset.i18nPlaceholder]; if (value) node.placeholder = value; }); applyUzTranslation(); }
$("languageToggle").onclick = () => { state.language = state.language === "ru" ? "uz" : "ru"; localStorage.setItem("crm-language", state.language); applyLanguage(); if ($("testPage").classList.contains("active")) renderTestPage(false); };
function renderLanguageToggle() {
  const toggle = $("languageToggle");
  toggle.innerHTML = '<b class="' + (state.language === "ru" ? "on" : "") + '">RU</b> / <b class="' + (state.language === "uz" ? "on" : "") + '">UZ</b>';
}
function applyUzTranslation() {
  if (state.language === "uz") translateTree(document.body);
  else restoreTree(document.body);
  renderLanguageToggle();
}
startUzObserver(() => state.language === "uz");
applyLanguage();
$("mobileLogoutBtn").onclick = () => $("logoutBtn").click();
$("logoutBtn").onclick = async () => {
  stopAccessWait();
  b2bReset();
  await db.auth.signOut();
  state.user = null; state.access = null;
  showLogin("Вы вышли из CRM.", false);
};
async function setSignedInUser(user) {
  state.user = user;
  if (!await ensureAccess()) return;
  return enterCRM();
}
function enterCRM() {
  const name = state.user?.user_metadata?.full_name || state.user?.user_metadata?.name || "Координатор";
  $("profileName").textContent = name;
  $("avatar").textContent = initials(name);
  showCRM();
  applySectionNav();
  return loadData();
}
// ---------- Вход через Google (с 2026-11-30) ----------
// Кнопку включает config.googleLogin (index.html), PIN прячет config.pinLogin = false. Google возвращает человека на эту
// же страницу с токенами во фрагменте адреса (#access_token=…) или с ?code=… — finishGoogleRedirect сохраняет сессию.
// Дальше crm_access_me решает: владелец и прежний вход — сразу в CRM; новый Google-аккаунт — запрос владельцу в
// @teachnova_bot (teachnova-bot?crm_access=1) и экран ожидания, который сам откроет CRM после решения.
if (config.googleLogin === true) $("googleLoginBtn").classList.remove("hidden");
if (config.googleLogin === true && config.pinLogin === false) $("pinLoginBox").classList.add("hidden");
$("googleLoginBtn").onclick = async () => {
  const button = $("googleLoginBtn");
  button.disabled = true;
  showMessage("loginMessage", "", "");
  const result = await db.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } }
  });
  if (result.error) { button.disabled = false; showMessage("loginMessage", "Не удалось открыть вход через Google. Попробуйте ещё раз.", "error"); }
};
async function finishGoogleRedirect() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const query = new URLSearchParams(location.search);
  const failed = hash.get("error_description") || query.get("error_description");
  const accessToken = hash.get("access_token");
  const code = query.get("code");
  if (!failed && !accessToken && !code) return false;
  history.replaceState(null, document.title, location.pathname);
  if (failed) { showLogin("Вход через Google не завершён: " + failed, true); return true; }
  const result = accessToken
    ? await db.auth.setSession({ access_token: accessToken, refresh_token: hash.get("refresh_token") || "" })
    : await db.auth.exchangeCodeForSession(code);
  if (result.error) { showLogin("Не удалось завершить вход через Google. Попробуйте ещё раз.", true); return true; }
  return false;
}
async function ensureAccess() {
  const me = await db.rpc("crm_access_me");
  if (me.error) { state.access = null; return true; } // доступ ещё не настроен в базе — как раньше
  state.access = me.data || {};
  if (state.access.owner || state.access.legacy || state.access.status === "approved") return true;
  showAccessWait(state.access.status, state.access.email);
  return false;
}
let accessWaitTimer = null;
function stopAccessWait() { if (accessWaitTimer) { clearInterval(accessWaitTimer); accessWaitTimer = null; } }
function showAccessWait(status, email) {
  showLogin("", false);
  $("googleLoginBtn").classList.add("hidden");
  $("pinLoginBox").classList.add("hidden");
  $("loginGreeting").classList.add("hidden");
  $("accessWait").classList.remove("hidden");
  $("accessWaitEmail").textContent = email || "";
  const blocked = status === "blocked";
  $("accessWaitTitle").textContent = blocked ? "Доступ закрыт" : "Запрос отправлен руководителю";
  $("accessWaitText").textContent = blocked
    ? "Руководитель закрыл вход для этого аккаунта. Если это ошибка — напишите ему."
    : "Руководитель подтвердит вход в Telegram. Как только он нажмёт «Ruxsat berish», CRM откроется сама.";
  stopAccessWait();
  if (blocked) return;
  sendAccessRequest();
  accessWaitTimer = setInterval(async () => {
    const me = await db.rpc("crm_access_me");
    if (me.error || !me.data) return;
    if (me.data.owner || me.data.status === "approved") {
      stopAccessWait();
      state.access = me.data;
      hideAccessWait();
      enterCRM();
    } else if (me.data.status === "blocked") showAccessWait("blocked", me.data.email);
  }, 10000);
}
function hideAccessWait() {
  $("accessWait").classList.add("hidden");
  $("loginGreeting").classList.remove("hidden");
  if (config.googleLogin === true) $("googleLoginBtn").classList.remove("hidden");
  if (!(config.googleLogin === true && config.pinLogin === false)) $("pinLoginBox").classList.remove("hidden");
}
async function sendAccessRequest() {
  const session = (await db.auth.getSession()).data.session;
  if (!session?.access_token) return;
  try {
    await fetch(config.url + "/functions/v1/teachnova-bot?crm_access=1", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.publishableKey, Authorization: "Bearer " + session.access_token },
      body: "{}"
    });
  } catch { /* запрос повторится при следующем входе */ }
}
$("accessWaitLogout").onclick = async () => {
  stopAccessWait();
  b2bReset();
  await db.auth.signOut();
  state.user = null; state.access = null;
  hideAccessWait();
  showLogin("Вы вышли из CRM.", false);
};
// ---------- Раздел «Видеоуроки» (с 2026-12-24): кто посмотрел урок в @SuperIntellektBot и как сдал тест ----------
// Данные — crm_video_report() (таблица sik_video_results, пишет sik-lite). «Нет результата» — не «не смотрел»: то, что
// ребёнок сделал до 2026-12-24, лежит на телефоне и приходит, когда семья снова откроет приложение.
const videoLessonTitles = { 1: "Kurs bilan tanishuv", 2: "Men kimman va nima qilaman", 3: "Mahsulotim va xaridorim" };
const videoState = { data: null, lesson: 0, filter: "all" };
function videoResult(row, lesson, pass) {
  const r = row.r?.[lesson];
  if (row.unlinked) return { key: "none", text: "Родитель ещё не в боте" };
  if (!r) return { key: "none", text: "Нет результата" };
  const when = r.best_at || r.last_at || r.watched_at;
  const note = when ? callbackTimeText(when) : "раньше, дата неизвестна";
  if (r.best_pct === null || r.best_pct === undefined) return { key: "watched", text: "Посмотрели, теста нет", note, r };
  return { key: r.best_pct >= pass ? "passed" : "failed", text: r.best_pct >= pass ? "Сдано" : "Не сдано", pct: r.best_pct, note, r };
}
async function renderVideosPage() {
  const page = $("videosPage");
  if (!videoState.data) { page.textContent = ""; page.append(videosHead(), dashboardEl("div", "loading-row", "Загрузка…")); }
  const result = await db.rpc("crm_video_report");
  if (result.error || !result.data?.ok) {
    page.textContent = "";
    page.append(videosHead(), dashboardEl("div", "message error", "Не удалось загрузить результаты. Обновите страницу."));
    return;
  }
  videoState.data = result.data;
  drawVideosPage();
}
function videosHead() {
  const head = dashboardEl("div", "page-heading"), copy = dashboardEl("div"), actions = dashboardEl("div", "b2b-actions");
  copy.append(dashboardEl("p", "eyebrow", "SUPER AYIQ"), dashboardEl("h1", "", "Видеоуроки"), dashboardEl("p", "subtle", "Кто посмотрел урок в @SuperIntellektBot и на сколько процентов сдал тест. Сдано — от 80%."));
  const reload = dashboardEl("button", "button secondary", "Обновить");
  reload.type = "button";
  reload.onclick = async () => { reload.disabled = true; await renderVideosPage(); };
  actions.appendChild(reload);
  head.append(copy, actions);
  return head;
}
function drawVideosPage() {
  const page = $("videosPage"), data = videoState.data, pass = Number(data.pass) || 80, lessons = data.lessons || [1];
  if (!lessons.includes(videoState.lesson)) videoState.lesson = lessons[lessons.length - 1];
  const lesson = videoState.lesson;
  const chip = (text, active, onclick, count) => {
    const node = dashboardEl("button", "money-filter" + (active ? " is-active" : ""));
    node.type = "button"; node.setAttribute("aria-pressed", String(active));
    node.append(dashboardEl("span", "", text));
    if (count !== undefined) node.append(" ", dashboardEl("b", "", String(count)));
    node.onclick = onclick;
    return node;
  };
  const kids = (data.kids || []).map((row) => ({ ...row, course: row.status === "student" }));
  const pupils = kids.filter((row) => row.course).concat((data.unlinked || []).map((row) => ({ ...row, unlinked: true })));
  const groups = [["Ученики курса", pupils], ["Новые и пробные", kids.filter((row) => !row.course)], ["Без ребёнка в базе", (data.guests || []).filter((row) => row.r?.[lesson])]];
  groups.forEach(([, rows]) => rows.forEach((row) => { row.res = videoResult(row, lesson, pass); }));
  const children = groups[0][1].concat(groups[1][1]), count = (...keys) => children.filter((row) => keys.includes(row.res.key)).length;

  page.textContent = "";
  page.appendChild(videosHead());
  const picker = dashboardEl("div", "money-filters video-lessons");
  if (lessons.length > 1) lessons.forEach((n) => picker.appendChild(chip(n + "-dars" + (videoLessonTitles[n] ? ". " + videoLessonTitles[n] : ""), n === lesson, () => { videoState.lesson = n; drawVideosPage(); })));
  else picker.appendChild(dashboardEl("b", "video-lesson", lesson + "-dars" + (videoLessonTitles[lesson] ? ". " + videoLessonTitles[lesson] : "")));
  const tiles = dashboardEl("div", "dash-tiles");
  tiles.append(
    dashboardTile("Посмотрели", count("passed", "failed", "watched") + " / " + children.length, "Все дети в базе"),
    dashboardTile("Сдали тест", String(count("passed")), "От 80% правильных ответов", "good"),
    dashboardTile("Нет результата", String(count("none")), "Ещё не смотрели или давно не открывали приложение"),
  );
  const filters = dashboardEl("div", "money-filters");
  [["all", "Все"], ["passed", "Сдали"], ["failed", "Не сдали"], ["watched", "Без теста"], ["none", "Нет результата"]].forEach(([key, text]) =>
    filters.appendChild(chip(text, videoState.filter === key, () => { videoState.filter = key; drawVideosPage(); }, key === "all" ? children.length : count(key))));
  page.append(picker, tiles, dashboardEl("p", "video-note", "Раньше результаты хранились только на телефонах. Они придут сюда, когда семья откроет обновлённое приложение."), filters);
  let shown = 0;
  for (const [title, rows] of groups) {
    const list = rows.filter((row) => videoState.filter === "all" || row.res.key === videoState.filter)
      .sort((a, b) => ["passed", "failed", "watched", "none"].indexOf(a.res.key) - ["passed", "failed", "watched", "none"].indexOf(b.res.key) || Number(Boolean(a.unlinked)) - Number(Boolean(b.unlinked)) || (b.res.pct || 0) - (a.res.pct || 0));
    if (!list.length) continue;
    shown += list.length;
    const box = dashboardEl("section", "video-group"), h = dashboardEl("h3");
    h.append(dashboardEl("span", "", title), " ", dashboardEl("small", "", String(list.length)));
    box.appendChild(h);
    if (title === "Без ребёнка в базе") box.appendChild(dashboardEl("p", "subtle", "Урок открывали с этих аккаунтов Telegram, но чей это ребёнок, база не знает."));
    list.forEach((row) => box.appendChild(videoRow(row)));
    page.appendChild(box);
  }
  if (!shown) page.appendChild(dashboardEl("p", "subtle", "Здесь пока никого нет."));
}
function videoAgeText(age) {
  const n = Number(age), last = n % 10;
  return n + (n > 10 && n < 15 ? " лет" : last === 1 ? " год" : last > 1 && last < 5 ? " года" : " лет");
}
function videoRow(row) {
  const node = dashboardEl("div", "video-row"), who = dashboardEl("div", "video-who"), side = dashboardEl("div", "video-side"), res = row.res;
  const name = dashboardEl("b", "", row.name || "—");
  who.appendChild(name);
  const small = dashboardEl("small");
  const parts = [row.age ? dashboardEl("span", "", videoAgeText(row.age)) : null, row.group ? dashboardEl("span", "", row.group) : null,
    row.parent ? dashboardEl("span", "", row.parent) : null, row.username ? dashboardEl("span", "", "@" + row.username) : null,
    row.staff ? dashboardEl("span", "", "Сотрудник") : null, row.several ? dashboardEl("span", "", "у родителя несколько детей") : null].filter(Boolean);
  if (row.phone) { const link = dashboardEl("a", "", row.phone); link.href = phoneHref(row.phone); parts.push(link); }
  parts.forEach((part, i) => { if (i) small.append(" · "); small.appendChild(part); });
  who.appendChild(small);
  const badge = dashboardEl("span", "video-badge is-" + res.key);
  badge.appendChild(dashboardEl("span", "", res.text));
  if (res.pct !== undefined) badge.append(" ", dashboardEl("b", "", res.pct + "%"));
  side.appendChild(badge);
  if (res.r) {
    const when = dashboardEl("small");
    when.appendChild(dashboardEl("span", "", res.note));
    if (Number(res.r.tries) > 1) when.append(" · ", dashboardEl("span", "", "попыток"), ": " + res.r.tries);
    side.appendChild(when);
  }
  node.append(who, side);
  return node;
}
// ---------- Раздел «Доступ» (только владелец) ----------
const accessSections = [
  ["leads", "Лиды и ученики"], ["script", "Скрипт"], ["dashboard", "Дашборд"], ["money", "Поступления"],
  ["vacancies", "Вакансии"], ["archive", "Архив"], ["tabs", "Другие вкладки"]
];
const accessStatusText = { pending: "Ждёт решения", approved: "Есть доступ", blocked: "Доступ закрыт" };
function accessCard(row) {
  const owner = row.role === "owner";
  const sections = Array.isArray(row.sections) ? row.sections : [];
  const seen = row.last_seen_at ? "Заходил: " + dateText(row.last_seen_at) : "Запрос: " + dateText(row.requested_at);
  const chips = '<span class="access-chip is-' + escapeHtml(row.status) + '">' + escapeHtml(accessStatusText[row.status] || row.status) + "</span>"
    + (owner ? '<span class="access-chip is-owner">Владелец</span>' : "");
  const boxes = owner ? '<p class="subtle">Владелец видит все разделы.</p>' : '<div class="access-sections">' + accessSections.map(([key, label]) =>
    '<label class="access-section"><input type="checkbox" data-access-section="' + key + '"' + (sections.includes(key) ? " checked" : "") + (row.status === "blocked" ? " disabled" : "") + '><span>' + escapeHtml(label) + "</span></label>").join("") + "</div>";
  const actions = owner || row.me ? "" : '<div class="access-actions">'
    + (row.status !== "approved" ? '<button class="button primary" type="button" data-access-status="approved">Разрешить</button>' : "")
    + (row.status !== "blocked" ? '<button class="button secondary" type="button" data-access-status="blocked">Закрыть доступ</button>' : "")
    + "</div>";
  return '<article class="access-card" data-user="' + escapeHtml(row.user_id) + '"><div class="access-head"><span class="mini-avatar">' + escapeHtml(initials(row.full_name || row.email)) + '</span><div class="access-who"><b>' + escapeHtml(row.full_name || row.email) + '</b><small><span>' + escapeHtml(row.email) + '</span> · <span>' + escapeHtml(seen) + '</span></small></div><div class="access-chips">' + chips + "</div></div>" + boxes + actions + "</article>";
}
async function renderAccessPage() {
  const page = $("accessPage");
  const head = '<div class="page-heading"><div><p class="eyebrow">CRM</p><h1>Доступ</h1><p class="subtle">Кто входит в CRM через Google и какие разделы видит. Новые запросы приходят вам в @teachnova_bot.</p></div></div>';
  page.innerHTML = head + '<div class="loading-row">Загрузка…</div>';
  const result = await db.rpc("crm_staff_list");
  if (result.error) { page.innerHTML = head + '<div class="loading-row">Не удалось загрузить список. Обновите страницу.</div>'; return; }
  drawAccessList(result.data || []);
}
function drawAccessList(rows) {
  const page = $("accessPage");
  const head = page.querySelector(".page-heading")?.outerHTML || "";
  page.innerHTML = head + (rows.length ? '<div class="access-list">' + rows.map(accessCard).join("") + "</div>"
    : '<div class="empty-state"><p class="subtle">Пока никто не входил через Google. Сотрудник открывает CRM, нажимает «Войти через Google» — вам приходит запрос в Telegram.</p></div>');
  page.querySelectorAll(".access-card").forEach((card) => {
    const user = card.dataset.user;
    const save = async (patch, message) => {
      card.querySelectorAll("input, button").forEach((node) => { node.disabled = true; });
      const result = await db.rpc("crm_staff_update", Object.assign({ p_user: user }, patch));
      if (result.error) { toast("Не удалось сохранить"); renderAccessPage(); return; }
      toast(message);
      drawAccessList(result.data || []);
    };
    card.querySelectorAll("[data-access-section]").forEach((box) => {
      box.onchange = () => save({ p_sections: [...card.querySelectorAll("[data-access-section]:checked")].map((node) => node.dataset.accessSection) }, "Разделы сохранены");
    });
    card.querySelectorAll("[data-access-status]").forEach((button) => {
      button.onclick = () => save({ p_status: button.dataset.accessStatus }, button.dataset.accessStatus === "approved" ? "Доступ открыт" : "Доступ закрыт");
    });
  });
}
async function verifyLoginToken(tokenHash) {
  const auth = await db.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
  if (auth.error || !auth.data?.user) throw new Error("Не удалось завершить вход. Запросите новую ссылку у бота.");
  await setSignedInUser(auth.data.user);
}
async function managerPinLogin() {
  const pinInput = $("managerPin"), button = $("managerPinLoginBtn");
  const pin = pinInput.value.trim();
  if (!/^\d{4}$/.test(pin)) { showMessage("loginMessage", "Введите четырёхзначный PIN руководителя.", "error"); return; }
  button.disabled = true; button.textContent = "Проверяю…";
  try {
    const response = await fetch(config.url + "/functions/v1/crm-web-login", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.publishableKey },
      body: JSON.stringify({ pin })
    });
    const result = await response.json();
    if (!response.ok || !result.token_hash) {
      const errors = { pin_invalid: "Неверный PIN.", too_many_attempts: "Слишком много попыток. Подождите 15 минут.", web_access_disabled: "Вход руководителя отключён.", login_not_configured: "Вход руководителя временно недоступен." };
      throw new Error(errors[result.error] || "Не удалось войти.");
    }
    pinInput.value = "";
    await verifyLoginToken(result.token_hash);
  } catch (error) {
    showMessage("loginMessage", error.message || "Не удалось войти.", "error");
  } finally {
    button.disabled = false; button.textContent = "Войти как руководитель";
  }
}
$("managerPinLoginBtn").onclick = managerPinLogin;
$("managerPin").addEventListener("keydown", (event) => { if (event.key === "Enter") managerPinLogin(); });
async function browserLinkLogin(token) {
  try {
    const response = await fetch(config.url + "/functions/v1/crm-browser-login", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.publishableKey },
      body: JSON.stringify({ token })
    });
    const result = await response.json();
    if (!response.ok || !result.token_hash) {
      const errors = { link_invalid: "Ссылка уже использована или устарела. Нажмите /start в боте, чтобы получить новую.", approval_required: "Руководитель ещё не одобрил доступ.", login_unavailable: "Не удалось войти. Запросите новую ссылку через бота." };
      throw new Error(errors[result.error] || "Не удалось проверить ссылку.");
    }
    await verifyLoginToken(result.token_hash);
  } catch (error) {
    showLogin(error.message || "Не удалось проверить ссылку.", true);
  }
}
function renderOwnerOrder(order) {
  $("ownerOrderInfo").innerHTML =
    detailRow("Buyurtma raqami", order.order_number) +
    detailRow("Rahbar", order.owner_name) +
    detailRow("Biznes", order.business_name) +
    detailRow("Telefon", order.phone) +
    detailRow("Paket", order.package_name) +
    detailRow("Xizmat", order.details) +
    detailRow("Kelishilgan summa", money(order.total_amount)) +
    detailRow("Oldindan to‘langan", money(order.paid_amount)) +
    detailRow("Qolgan summa", money(Number(order.total_amount) - Number(order.paid_amount))) +
    detailRow("To‘lov grafigi", order.payment_schedule || "Alohida kelishiladi") +
    detailRow("Topshirish muddati", order.delivery_deadline || "Alohida kelishiladi");
}
async function loadOwnerOrder() {
  $("sidebar").classList.add("hidden");
  $("topbar").classList.add("hidden");
  $("mobileNav").classList.add("hidden");
  $("loginView").classList.add("hidden");
  $("workspace").classList.add("hidden");
  $("ownerPage").classList.remove("hidden");
  const response = await db.functions.invoke("order-link", { body: { action: "load", token: state.ownerToken } });
  if (response.error || response.data?.error) {
    $("ownerOrderInfo").innerHTML = "";
    showMessage("ownerMessage", "Havola yaroqsiz yoki muddati tugagan. Koordinatordan yangisini so‘rang.", "error");
    $("signArea").classList.add("hidden");
    return;
  }
  const order = response.data.order;
  renderOwnerOrder(order);
  if (order.status === "signed") {
    $("signArea").classList.add("hidden");
    $("signedNotice").classList.remove("hidden");
    $("ownerPrint").classList.remove("hidden");
  } else {
    requestAnimationFrame(sizeSignature);
  }
}
const canvas = $("signature");
const ctx = canvas.getContext("2d");
let drawing = false;
let hasSignature = false;
function sizeSignature() {
  const bounds = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(bounds.width * scale));
  canvas.height = Math.floor(180 * scale);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#202123";
}
function point(event) {
  const bounds = canvas.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}
canvas.addEventListener("pointerdown", (event) => {
  event.preventDefault(); drawing = true; canvas.setPointerCapture(event.pointerId);
  const p = point(event); ctx.beginPath(); ctx.moveTo(p.x, p.y);
});
canvas.addEventListener("pointermove", (event) => {
  if (!drawing) return;
  const p = point(event); ctx.lineTo(p.x, p.y); ctx.stroke(); hasSignature = true;
});
["pointerup", "pointercancel"].forEach((name) => canvas.addEventListener(name, () => drawing = false));
$("clearSignature").onclick = () => {
  ctx.clearRect(0, 0, canvas.width, canvas.height); hasSignature = false;
};
$("signOrder").onclick = async () => {
  if (!hasSignature) { showMessage("ownerMessage", "Iltimos, imzo chizing.", "error"); return; }
  if (!$("agreeTerms").checked) { showMessage("ownerMessage", "Davom etishdan oldin shartlarga rozilik bering.", "error"); return; }
  const button = $("signOrder"); button.disabled = true; button.textContent = "Saqlanmoqda…";
  const result = await db.functions.invoke("order-link", {
    body: { action: "sign", token: state.ownerToken, signature: canvas.toDataURL("image/png") }
  });
  if (result.error || result.data?.error) {
    showMessage("ownerMessage", "Imzo saqlanmadi. Internetni tekshirib, qayta urinib ko‘ring.", "error");
  } else {
    $("signArea").classList.add("hidden"); $("signedNotice").classList.remove("hidden"); $("ownerPrint").classList.remove("hidden");
    showMessage("ownerMessage", result.data?.notification_sent === false ? "Buyurtma imzolandi, lekin rahbarga xabar yuborilmadi." : "Buyurtma imzolandi.", result.data?.notification_sent === false ? "error" : "success");
  }
  button.disabled = false; button.textContent = "Qabul qilish va imzolash";
};
$("ownerPrint").onclick = () => window.print();
async function start() {
  if (location.hash.startsWith("#owner=")) {
    state.ownerToken = decodeURIComponent(location.hash.slice(7));
    await loadOwnerOrder();
    return;
  }
  const browserLogin = location.hash.match(/^#crm-login=([A-Za-z0-9_-]{40,64})(?:&|$)/);
  if (browserLogin) {
    const token = decodeURIComponent(browserLogin[1]);
    history.replaceState(null, document.title, location.pathname + location.search);
    await browserLinkLogin(token);
    return;
  }
  if (await finishGoogleRedirect()) return;
  const session = await db.auth.getSession();
  state.user = session.data.session?.user || null;
  if (!state.user) {
    showLogin("", false);
    return;
  }
  if (!await ensureAccess()) return;
  await enterCRM();
}
start();





