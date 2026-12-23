// Раздел «Тест» CRM (с 2026-12-23): как в Telegram — слева список ботов (родитель, ученик, учитель), нажал — открылся
// его телефон; кнопка «Все рядом» показывает три телефона сразу. В телефонах настоящие страницы
// ботов (их грузит shim.js), а отвечает им общая песочница world.js, поэтому действие в одном телефоне сразу видно в
// других. Этот файл — сами телефоны, чат бота родителей, микрофон и кнопки сверху.
import { createWorld, IDS } from "./world.js?v=1";

const lang = new URLSearchParams(location.search).get("lang") === "uz" ? "uz" : "ru";
const T = {
  ru: {
    title: "Тест", answer: "Проверка голоса:", wrong: "Ошибка", deaf: "Не расслышал", again: "Начать заново:", after: "После урока", before: "До урока", remind: "Вечернее напоминание",
    voice: "Голос:", demo: "Условный", mine: "Мой микрофон", log: "Что произошло", empty: "Нажимай в любом телефоне: здесь будет видно, что и где изменилось.",
    parent: "Родитель", pupil: "Ученик", teacher: "Учитель", dil: "Дилноза, мама Али", ali: "Али, 9 лет", zar: "Зарина",
    chat: "Чат бота", ayiq: "Super Ayiq", home: "Скороговорки", lesson: "Урок", profile: "Профиль",
    loading: "Открываю экран…", failed: "Экран не открылся. Проверь интернет.", retry: "Открыть снова", reload: "Обновить экран", backTo: "Назад", close: "Закрыть",
    link: "В Telegram здесь открылась бы ссылка. В тесте ничего не отправляется.", noHomework: "Напоминать не о чем: домашка сделана или урок ещё не прошёл.", restarted: "Начали заново.", micOff: "Браузер не дал микрофон. Разреши его для сайта CRM.",
    chats: "Чаты", bots: { parent: "Бот родителя", pupil: "Бот ученика", teacher: "Бот учителя" }, view: "Вид:", tg: "Как в Telegram", side: "Все рядом", toChats: "К списку чатов",
    menu: "Profil", today: "сегодня", earlier: "раньше",
  },
  uz: {
    title: "Test", answer: "Ovoz tekshiruvi:", wrong: "Xato", deaf: "Eshitilmadi", again: "Qaytadan boshlash:", after: "Darsdan keyin", before: "Darsdan oldin", remind: "Kechki eslatma",
    voice: "Ovoz:", demo: "Shartli", mine: "Mening mikrofonim", log: "Nima bo‘ldi", empty: "Istalgan telefonda bosing: nima va qayerda o‘zgargani shu yerda ko‘rinadi.",
    parent: "Ota-ona", pupil: "O‘quvchi", teacher: "Ustoz", dil: "Dilnoza, Alining onasi", ali: "Ali, 9 yosh", zar: "Zarina",
    chat: "Bot chati", ayiq: "Super Ayiq", home: "Tez aytish", lesson: "Dars", profile: "Profil",
    loading: "Ekran ochilmoqda…", failed: "Ekran ochilmadi. Internetni tekshiring.", retry: "Qayta ochish", reload: "Ekranni yangilash", backTo: "Orqaga", close: "Yopish",
    link: "Telegram’da bu yerda havola ochilardi. Testda hech narsa yuborilmaydi.", noHomework: "Eslatadigan narsa yo‘q: vazifa bajarilgan yoki dars hali o‘tmagan.", restarted: "Qaytadan boshlandi.", micOff: "Brauzer mikrofonni bermadi. CRM saytiga ruxsat bering.",
    chats: "Chatlar", bots: { parent: "Ota-ona boti", pupil: "O‘quvchi boti", teacher: "Ustoz boti" }, view: "Ko‘rinish:", tg: "Telegramdek", side: "Hammasi yonma-yon", toChats: "Chatlar ro‘yxatiga",
    menu: "Profil", today: "bugun", earlier: "avval",
  },
}[lang];
document.documentElement.lang = lang;
document.title = `SUPER AYIQ — ${T.title}`;

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const btn = (cls, text, fn, label) => { const b = el("button", cls, text); b.type = "button"; if (label) { b.title = label; b.setAttribute("aria-label", label); } b.onclick = fn; return b; };
const kc = `tez-aytish/?kc=1&s=${IDS.ali}`;
const PHONES = [
  { id: "parent", sub: "dil", user: { id: IDS.parent, first_name: "Dilnoza", last_name: "Valiyeva" }, views: [["chat", null, "Tez aytish", "@kidscast_bot"], ["ayiq", "sik-lite/", "Super Ayiq", "@SuperIntellektBot"]] },
  { id: "pupil", sub: "ali", user: { id: IDS.parent, first_name: "Ali", last_name: "Valiyev" }, views: [["home", kc, "Tez aytish", "@kidscast_bot"], ["ayiq", "sik-lite/", "Super Ayiq", "@SuperIntellektBot"]] },
  { id: "teacher", sub: "zar", user: { id: IDS.teacher, first_name: "Zarina", last_name: "Yusupova" }, views: [["lesson", "tez-aytish/", "Tez aytish", "@zamonaviykasbuz_bot"], ["profile", "sik-lite/ustoz/", "Ustoz profili", "@superayiqustoz_bot"]] },
];

let world, choice = "3", ownMic = false, source = null; // source — экран, от которого сейчас пришёл запрос
const screens = new Set(), phones = new Map();

let toastT = 0;
function toast(text) { const t = $("toast"); t.textContent = text; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 3600); }

// ---------- экран с настоящей страницей бота ----------
class Screen {
  constructor(phone, host, url, title, bot, onClose) {
    this.phone = phone; this.url = url; this.onClose = onClose;
    this.node = el("div", "view");
    const head = el("div", "head"), name = el("div", "", title);
    name.append(el("small", "", bot));
    this.back = btn("", "←", () => this.post({ type: "back" }), T.backTo); this.back.hidden = true;
    head.append(this.back, name, btn("", "↻", () => this.load(), T.reload));
    if (onClose) head.append(btn("", "✕", onClose, T.close));
    const box = el("div", "screen");
    this.cover = el("div", "cover");
    this.frame = null; this.box = box;
    box.append(this.cover); this.node.append(head, box); host.append(this.node);
    screens.add(this);
  }
  load() {
    clearTimeout(this.wait);
    this.frame?.remove();
    this.back.hidden = true; this.cover.hidden = false; this.cover.replaceChildren(T.loading);
    const f = this.frame = el("iframe");
    f.title = `${T[this.phone.id]}: ${this.url.split("?")[0]}`;
    f.setAttribute("sandbox", "allow-scripts allow-forms"); // без allow-same-origin: до входа в CRM странице не дотянуться
    f.allow = "autoplay"; f.referrerPolicy = "no-referrer"; f.src = `./${this.url}`;
    this.box.prepend(f);
    this.wait = setTimeout(() => this.fail(), 20000);
  }
  ready() { clearTimeout(this.wait); this.cover.hidden = true; }
  fail() { clearTimeout(this.wait); this.cover.hidden = false; this.cover.replaceChildren(T.failed, btn("btn", T.retry, () => this.load())); }
  post(m, move) { this.frame?.contentWindow?.postMessage({ sandbox: 2, ...m }, "*", move || []); }
  drop() { clearTimeout(this.wait); screens.delete(this); this.node.remove(); }
}

window.addEventListener("message", (e) => {
  const m = e.data, s = m && m.sandbox === 1 && [...screens].find((x) => x.frame && x.frame.contentWindow === e.source);
  if (!s) return;
  const reply = (value) => s.post({ type: "reply", id: m.id, value });
  if (m.type === "hello") { s.back.hidden = true; reply({ user: s.phone.user }); }
  else if (m.type === "ready") s.ready();
  else if (m.type === "failed") { console.warn("test screen:", m.error); s.fail(); }
  else if (m.type === "back") s.back.hidden = !m.on;
  else if (m.type === "link") toast(T.link);
  else if (m.type === "close") s.onClose ? s.onClose() : s.load();
  else if (m.type === "mic") m.on ? micStart(s).then(reply, () => { toast(T.micOff); reply({ error: "denied" }); }) : micStop();
  else if (m.type === "fetch") {
    // проверка речи в жизни идёт пару секунд, остальное — мгновенно
    setTimeout(() => { source = s; let r; try { r = world.handle(m.url, m.body, s.phone.id, m.app); } finally { source = null; } reply(r); }, /\/check$/.test(m.url) ? 1100 : 120);
  }
});

// ---------- микрофон: записывает раздел, во фрейм идут куски звука ----------
let mic = null;
async function micStart(screen) {
  micStop();
  if (!ownMic) return { live: false };
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const ctx = new AudioContext();
  await ctx.resume();
  const node = ctx.createScriptProcessor(2048, 1, 1), mute = ctx.createGain();
  mute.gain.value = 0;
  node.onaudioprocess = (e) => { const pcm = new Float32Array(e.inputBuffer.getChannelData(0)); screen.post({ type: "pcm", pcm, rate: ctx.sampleRate }, [pcm.buffer]); };
  ctx.createMediaStreamSource(stream).connect(node); node.connect(mute); mute.connect(ctx.destination);
  mic = { stream, ctx };
  return { live: true };
}
function micStop() { if (!mic) return; mic.stream.getTracks().forEach((t) => t.stop()); mic.ctx.close(); mic = null; }

// ---------- телефоны ----------
// В невысоком окне страницы не сжимаем, а показываем уменьшенными: внутри экран не ниже 580 точек, как у телефона.
function fit() {
  const wide = innerWidth > 760, room = $("phones").clientHeight - 124; // 124 — имя, вкладки, рамка и шапка телефона
  document.documentElement.style.setProperty("--s", String(wide ? Math.min(1, Math.max(0.66, room / 580)) : 1));
}
new ResizeObserver(fit).observe($("phones"));
function buildPhone(p) {
  const node = el("article", "phone"), who = el("div", "who"), tabs = el("div", "tabs"), device = el("div", "device");
  who.append(btn("up", "←", () => openBot(""), T.toChats), el("h2", "", T[p.id]), el("small", "", T[p.sub]));
  tabs.setAttribute("role", "tablist");
  node.append(who, tabs, device); $("phones").append(node);
  const P = { p, node, item: chatItem(p), fresh: 0, device, tabs: {}, views: {}, now: "", badge: {}, mini: null };
  phones.set(p.id, P);
  p.views.forEach(([key, url, title, bot]) => {
    const b = btn("", T[key], () => show(P, key));
    b.setAttribute("role", "tab"); P.badge[key] = el("i"); b.append(P.badge[key]);
    tabs.append(b); P.tabs[key] = b;
    if (url) P.views[key] = new Screen(p, device, url, title, bot);
    else { P.chat = buildChat(P, title, bot); P.views[key] = { node: P.chat.node }; device.append(P.chat.node); }
  });
  show(P, p.views[0][0]);
}
function show(P, key) {
  P.now = key; P.badge[key].textContent = "";
  for (const k of Object.keys(P.tabs)) P.tabs[k].setAttribute("aria-selected", String(k === key));
  for (const k of Object.keys(P.views)) P.views[k].node.classList.toggle("on", k === key);
  P.mini?.node.classList.toggle("on", key === "chat");
  const v = P.views[key];
  if (v instanceof Screen && !v.frame) v.load();
  if (key === "chat") P.chat.draw();
}
// Кнопка под сообщением бота открывает мини-приложение поверх чата, как в Telegram
function openMini(P, url) {
  P.mini?.drop();
  P.mini = new Screen(P.p, P.device, url, "Tez aytish", "@kidscast_bot", () => { P.mini?.drop(); P.mini = null; P.badge.chat.textContent = ""; });
  P.mini.node.classList.add("on"); P.mini.load();
}
function buildChat(P, title, bot) {
  const node = el("div", "view"), head = el("div", "head"), name = el("div", "", title), chat = el("div", "chat"), msgs = el("div", "msgs"), send = el("div", "send");
  name.append(el("small", "", bot)); head.append(name);
  send.append(btn("menu", T.menu, () => openMini(P, "tez-aytish/?kc=1")), btn("cmd", "/farzandlarim", () => world.command("/farzandlarim")), btn("cmd", "/start", () => world.command("/start")));
  chat.append(msgs, send); node.append(head, chat);
  const time = (ms) => new Date(ms + 5 * 3600000).toISOString().slice(11, 16), day = (ms) => new Date(ms + 5 * 3600000).toISOString().slice(0, 10);
  new ResizeObserver(() => { msgs.scrollTop = msgs.scrollHeight; }).observe(msgs);
  let drawn = -1;
  function draw() {
    const list = world.state.chat;
    if (list.length === drawn) return 0; // новых сообщений нет: чат не трогаем, чтобы не сбить прокрутку
    msgs.replaceChildren();
    let was = "";
    for (const m of list) {
      const d = day(m.at) === day(Date.now()) ? T.today : T.earlier;
      if (d !== was) { msgs.append(el("span", "day", d)); was = d; }
      const box = el("div", `msg ${m.from}`), text = el("p", "", m.text);
      text.append(el("time", "", time(m.at))); box.append(text);
      for (const b of m.buttons || []) box.append(btn("", b.text, () => openMini(P, b.app)));
      msgs.append(box);
    }
    msgs.scrollTop = msgs.scrollHeight;
    const fresh = list.length - drawn; drawn = list.length;
    return fresh;
  }
  return { node, draw, reset() { drawn = -1; } };
}

// ---------- список чатов, как в Telegram ----------
let view = "tg", opened = innerWidth > 760 ? "parent" : ""; // opened — открытый бот; на телефоне сначала виден сам список
const shown = (P) => view === "side" || opened === P.p.id;
function chatItem(p) {
  const b = btn("item", null, () => openBot(p.id)), text = el("span", "text"), last = el("span", "last"), time = el("time"), badge = el("i");
  text.append(el("b", "", T.bots[p.id]), last);
  b.append(el("span", `ava ${p.id}`, { parent: "👩", pupil: "👦", teacher: "👩‍🏫" }[p.id]), text, time, badge);
  $("chatList").append(b);
  return { node: b, last, time, badge };
}
function openBot(id) { opened = id; layout(); }
function layout() {
  document.body.dataset.view = view; document.body.dataset.open = opened;
  $("phones").inert = view === "tg" && !opened;
  for (const P of phones.values()) {
    P.node.classList.toggle("on", shown(P));
    P.item.node.setAttribute("aria-current", String(opened === P.p.id));
    if (shown(P)) P.fresh = 0;
  }
  drawChats();
}
function drawChats() {
  const log = world.state.log, said = world.state.chat.at(-1);
  for (const P of phones.values()) {
    // новое, что ещё не смотрели, иначе последнее своё; у родителя — последнее сообщение бота, как в Telegram
    const x = P.p.id === "parent" ? { at: said.at, [lang]: said.text.split("\n")[0] } : P.fresh ? log[0] : log.find((e) => e.who === P.p.id);
    P.item.last.textContent = x ? x[lang] : T[P.p.sub];
    P.item.time.textContent = x ? new Date(x.at + 5 * 3600000).toISOString().slice(11, 16) : "";
    P.item.badge.textContent = P.fresh || "";
  }
}

// ---------- журнал и синхронизация ----------
let logged = 0; // номер последнего события, которое уже посчитано
function drawLog() {
  const items = world.state.log.map((x) => { const li = el("li", "", x[lang]); li.prepend(el("time", "", new Date(x.at + 5 * 3600000).toISOString().slice(11, 19))); return li; });
  $("log").replaceChildren(...(items.length ? items : [el("li", "", T.empty)]));
}
function onChange() {
  const from = source;
  for (const s of screens) if (s !== from && s.frame) s.post({ type: "sync" });
  const P = phones.get("parent"), fresh = P.chat.draw();
  if (fresh > 0) {
    if (P.now !== "chat" || P.mini) P.badge.chat.textContent = String((Number(P.badge.chat.textContent) || 0) + fresh);
    if (shown(P) && from?.phone.id !== "parent") { P.device.classList.add("hit"); setTimeout(() => P.device.classList.remove("hit"), 1600); }
  }
  // событие случилось в одном боте — у остальных, кто сейчас не открыт, в списке растёт счётчик
  const news = world.state.log.filter((x) => x.id > logged).length; logged = world.state.log[0]?.id || logged;
  if (news > 0) for (const X of phones.values()) if (!shown(X) && X.p !== from?.phone) X.fresh += news;
  drawLog(); drawChats();
}

function start(scenario) {
  world = createWorld(scenario);
  world.setChoice(choice);
  world.onChange(onChange);
  for (const P of phones.values()) {
    P.mini?.drop(); P.mini = null;
    for (const v of Object.values(P.views)) if (v instanceof Screen && v.frame) v.load();
    for (const b of Object.values(P.badge)) b.textContent = "";
    P.fresh = 0;
    if (P.chat) { P.chat.reset(); P.chat.draw(); }
  }
  logged = 0;
  drawLog(); drawChats();
}

// ---------- кнопки сверху ----------
function segment(label, options, value, pick) {
  const set = el("div", "set"), seg = el("div", "seg");
  const paint = (v) => [...seg.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === v)));
  for (const [v, text, title] of options) { const b = btn("", text, () => { paint(v); pick(v); }, title); b.dataset.v = v; seg.append(b); }
  seg.setAttribute("role", "group"); seg.setAttribute("aria-label", label);
  paint(value); set.append(el("span", "", label), seg);
  return set;
}
const again = el("div", "set");
again.append(el("span", "", T.again), btn("btn", T.after, () => { start("after"); toast(T.restarted); }), btn("btn", T.before, () => { start("before"); toast(T.restarted); }));
$("bar").append(
  Object.assign(segment(T.view, [["tg", T.tg], ["side", T.side]], view, (v) => { view = v; if (!opened) opened = "parent"; layout(); }), { id: "viewSet" }),
  segment(T.answer, [["3", "⭐⭐⭐", "3 ⭐"], ["2", "⭐⭐", "2 ⭐"], ["1", "⭐", "1 ⭐"], ["0", T.wrong], ["x", T.deaf]], choice, (v) => { choice = v; world.setChoice(v); }),
  segment(T.voice, [["demo", T.demo], ["mine", T.mine]], "demo", (v) => { ownMic = v === "mine"; }),
  again,
  btn("btn", T.remind, () => { if (!world.remind()) toast(T.noHomework); }),
);
$("logTitle").textContent = T.log;
world = createWorld("after"); world.setChoice(choice); world.onChange(onChange);
$("chatsTitle").textContent = T.chats;
PHONES.forEach(buildPhone);
drawLog(); layout();
