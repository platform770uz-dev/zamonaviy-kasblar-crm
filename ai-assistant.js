// ИИ-помощник владельца (с 2026-12-06; решения владельца — опрос того же дня): кнопка «ИИ» в правом нижнем углу и чат.
// Видит только владелец (crm_access_me.owner). Владелец пишет, кто и сколько заплатил, или вставляет скриншот переписки
// или фото чека (📎, Ctrl+V, перетаскивание): картинка сжимается до 1568 px и уходит в функцию crm-assistant вместе с
// текстом. Помощник отвечает и присылает карточки предложений: квитанция и что поменяется в карточке ученика во вкладке
// «Ученики блогинг-курса». В базу ничего не пишется, пока владелец не нажмёт «Подтвердить». Разговор хранится в базе
// (crm_ai_threads, crm_ai_messages), «Новый чат» начинает новый. Тексты — по-русски; по-узбекски их переводит
// наблюдатель из uz-phrases.js (строки добавлены в uzPhrases и uzPatterns).
// Квитанции (с 2026-12-06, просьба владельца «хотел скачать эту квитанцию»): на «найди / скачай квитанцию» помощник
// показывает её карточкой, а у выписанной после «Подтвердить» — те же кнопки «PNG» и «PDF». Картинку страница рисует
// так же, как Kvitansiya (yba-kvitansiya): та же разметка и вид, QR на страницу проверки, html2canvas, PDF — A5 через
// jsPDF; реквизиты исполнителя и подпись внизу берутся из config.js Kvitansiya, библиотеки грузятся при первом нажатии.
// «Отправить родителю» (решения владельца 2026-12-06): страница рисует тот же PNG и отдаёт его функции crm-assistant
// (op send_receipt), а та шлёт его в личку родителю из @SuperIntellektBot — если родитель есть в боте с телефоном из
// квитанции. Нет в боте — карточка показывает ссылку-приглашение t.me/<bot>?start=kv.
const config = window.SUPABASE_CONFIG || {};
const endpoint = String(config.url || "").replace(/\/$/, "");
const authStorageKey = "sb-uzivivmrixstxjvzkksz-auth-token";
const MAX_IMAGES = 4;
const MAX_SIDE = 1568;

const ui = { owner: false, checkedToken: "", loaded: false, loading: false, busy: false, threadId: null, messages: [], actions: new Map(), receipts: new Map(), sends: new Map(), pending: [] };
let fab = null;
let panel = null;

function sessionToken() {
  try {
    const saved = JSON.parse(localStorage.getItem(authStorageKey) || "null");
    return saved?.access_token || saved?.currentSession?.access_token || "";
  } catch { return ""; }
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}
function money(value) {
  return new Intl.NumberFormat("uz-UZ").format(Number(value) || 0) + " so‘m";
}
// Ответ ИИ — простой текст: **жирный**, переносы строк и ссылки (например, на квитанцию) — кликабельные.
function rich(text) {
  return esc(text)
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)»])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\n/g, "<br>");
}
const methodNames = { Naqd: "Наличные", Karta: "Карта", Click: "Click", Payme: "Payme", "Bank oʻtkazmasi": "Банковский перевод" };
const statusNames = { proposed: "Ждёт подтверждения", done: "Записано", cancelled: "Отменено", failed: "Не записано" };
const errorNames = {
  card_changed: "Карточку ученика изменили после предложения. Попросите помощника подготовить заново.",
  card_not_found: "Карточки ученика больше нет. Попросите помощника подготовить заново.",
  apply_failed: "База не приняла запись. Попробуйте ещё раз или попросите помощника подготовить заново.",
  withdrawn: "Помощник заменил это предложение.",
  thread_closed: "Закрыто, когда начали новый чат.",
};
const requestErrors = {
  ai_failed: "ИИ не ответил. Попробуйте ещё раз.",
  ai_busy: "ИИ сейчас перегружен. Попробуйте через минуту.",
  ai_key: "Ключ ИИ не подходит. Проверьте ANTHROPIC_API_KEY в секретах Supabase.",
  ai_billing: "На счёте Anthropic закончились деньги.",
  ai_not_configured: "ИИ не настроен: нет ключа ANTHROPIC_API_KEY в секретах Supabase.",
  owner_only: "Помощник доступен только владельцу CRM.",
  too_many_images: "Можно приложить до 4 картинок.",
  bad_image: "Эту картинку не получилось прочитать. Попробуйте другой скриншот.",
  no_token: "Войдите в CRM заново.",
  bad_token: "Войдите в CRM заново.",
};

async function call(op, payload = {}) {
  const token = sessionToken();
  if (!token || !endpoint) throw new Error("no_token");
  let response;
  try {
    response = await fetch(endpoint + "/functions/v1/crm-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.publishableKey, Authorization: "Bearer " + token },
      body: JSON.stringify({ op, ...payload }),
      cache: "no-store",
    });
  } catch { throw new Error("network"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw Object.assign(new Error(data.error || "http_" + response.status), { data });
  return data;
}

async function checkOwner() {
  const token = sessionToken();
  if (!token) return false;
  if (token === ui.checkedToken) return ui.owner;
  try {
    const response = await fetch(endpoint + "/rest/v1/rpc/crm_access_me", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.publishableKey, Authorization: "Bearer " + token },
      body: "{}",
      cache: "no-store",
    });
    const me = response.ok ? await response.json() : null;
    ui.owner = Boolean(me && me.owner);
    ui.checkedToken = token;
  } catch { ui.owner = false; }
  return ui.owner;
}

function build() {
  if (fab) return;
  fab = document.createElement("button");
  fab.id = "aiFab";
  fab.className = "ai-fab hidden";
  fab.type = "button";
  fab.title = "ИИ-помощник";
  fab.setAttribute("aria-label", "ИИ-помощник");
  fab.innerHTML = '<span aria-hidden="true">✦</span><b>ИИ</b>';
  panel = document.createElement("section");
  panel.id = "aiPanel";
  panel.className = "ai-panel hidden";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "ИИ-помощник");
  panel.innerHTML = '<header class="ai-head"><span class="ai-head-icon" aria-hidden="true">✦</span>'
    + '<div class="ai-head-copy"><b>ИИ-помощник</b><small>Записывает оплаты только после вашего «Подтвердить»</small></div>'
    + '<button class="ai-head-btn" type="button" id="aiNew">Новый чат</button>'
    + '<button class="ai-head-btn ai-close" type="button" id="aiClose" aria-label="Закрыть" title="Закрыть">×</button></header>'
    + '<div class="ai-log" id="aiLog" aria-live="polite"></div>'
    + '<div class="ai-shots hidden" id="aiShots"></div>'
    + '<form class="ai-form" id="aiForm">'
    + '<button class="ai-attach" type="button" id="aiAttach" title="Скриншот или фото чека" aria-label="Скриншот или фото чека">📎</button>'
    + '<input type="file" id="aiFile" accept="image/*" multiple hidden>'
    + '<textarea id="aiInput" rows="1" placeholder="Кто, сколько и как заплатил"></textarea>'
    + '<button class="ai-send" type="submit" id="aiSend" aria-label="Отправить" title="Отправить">➤</button></form>';
  document.body.append(fab, panel);

  fab.onclick = openPanel;
  panel.querySelector("#aiClose").onclick = closePanel;
  panel.querySelector("#aiNew").onclick = newChat;
  panel.querySelector("#aiAttach").onclick = () => panel.querySelector("#aiFile").click();
  panel.querySelector("#aiFile").onchange = (event) => { addFiles([...event.target.files]); event.target.value = ""; };
  const input = panel.querySelector("#aiInput");
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (event) => {
    // На телефоне Enter — новая строка, отправка — кнопкой.
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !matchMedia("(pointer: coarse)").matches) {
      event.preventDefault();
      submit();
    }
  });
  input.addEventListener("paste", (event) => {
    const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) { event.preventDefault(); addFiles(files); }
  });
  panel.querySelector("#aiForm").onsubmit = (event) => { event.preventDefault(); submit(); };
  panel.addEventListener("dragover", (event) => { if ([...(event.dataTransfer?.types || [])].includes("Files")) { event.preventDefault(); panel.classList.add("ai-drop"); } });
  panel.addEventListener("dragleave", (event) => { if (event.target === panel || !panel.contains(event.relatedTarget)) panel.classList.remove("ai-drop"); });
  panel.addEventListener("drop", (event) => {
    panel.classList.remove("ai-drop");
    const files = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) { event.preventDefault(); addFiles(files); }
  });
  panel.addEventListener("keydown", (event) => { if (event.key === "Escape") closePanel(); });
  panel.addEventListener("click", (event) => {
    const confirmButton = event.target.closest("[data-ai-confirm]");
    if (confirmButton) { decide(confirmButton.dataset.aiConfirm, "confirm", confirmButton); return; }
    const cancelButton = event.target.closest("[data-ai-cancel]");
    if (cancelButton) { decide(cancelButton.dataset.aiCancel, "cancel", cancelButton); return; }
    const png = event.target.closest("[data-ai-png]");
    if (png) { downloadReceipt(Number(png.dataset.aiPng), "png", png); return; }
    const pdf = event.target.closest("[data-ai-pdf]");
    if (pdf) { downloadReceipt(Number(pdf.dataset.aiPdf), "pdf", pdf); return; }
    const sendButton = event.target.closest("[data-ai-send]");
    if (sendButton) { sendToParent(Number(sendButton.dataset.aiSend), sendButton); return; }
    const example = event.target.closest("[data-ai-example]");
    if (example) { input.value = example.textContent; grow(); input.focus(); }
  });
}

function grow() {
  const input = panel.querySelector("#aiInput");
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 132) + "px";
}

async function openPanel() {
  panel.classList.remove("hidden");
  fab.classList.add("hidden");
  document.body.classList.add("ai-open");
  render();
  panel.querySelector("#aiInput").focus();
  if (!ui.loaded && !ui.loading) await loadState();
}
function closePanel() {
  if (!panel) return;
  panel.classList.add("hidden");
  document.body.classList.remove("ai-open");
  if (ui.owner && isLoggedIn()) fab.classList.remove("hidden");
}

async function loadState() {
  ui.loading = true;
  render();
  try {
    const data = await call("state");
    ui.threadId = data.thread_id || null;
    ui.messages = (data.messages || []).map((m) => ({ role: m.role, text: m.text, images: m.images || 0, actions: m.actions || [], receipts: m.receipts || [] }));
    ui.actions = new Map((data.actions || []).map((a) => [a.id, a]));
    ui.receipts = new Map((data.receipts || []).map((r) => [r.number, r]));
    ui.loaded = true;
  } catch (error) {
    ui.messages = [{ role: "error", text: requestErrors[error.message] || "Нет связи с CRM. Проверьте интернет и попробуйте ещё раз." }];
  } finally {
    ui.loading = false;
    render();
  }
}

async function newChat() {
  if (ui.busy) return;
  try { await call("new"); } catch { /* закроется при следующем «Новый чат» */ }
  ui.threadId = null;
  ui.messages = [];
  ui.actions = new Map();
  ui.receipts = new Map();
  ui.sends = new Map();
  ui.loaded = true;
  render();
  panel.querySelector("#aiInput").focus();
}

async function submit() {
  if (ui.busy || ui.loading) return;
  const input = panel.querySelector("#aiInput");
  const text = input.value.trim();
  const images = ui.pending.slice();
  if (!text && !images.length) return;
  input.value = "";
  grow();
  ui.pending = [];
  renderShots();
  ui.messages.push({ role: "user", text, images: images.length, previews: images.map((img) => img.url) });
  ui.busy = true;
  render();
  try {
    const data = await call("send", { thread_id: ui.threadId, text, images: images.map((img) => ({ media_type: img.type, data: img.data })) });
    ui.threadId = data.thread_id || ui.threadId;
    for (const action of data.actions || []) ui.actions.set(action.id, action);
    for (const receipt of data.receipts || []) ui.receipts.set(receipt.number, receipt);
    ui.messages.push({ role: "assistant", text: data.reply?.text || "", actions: data.reply?.actions || [], receipts: data.reply?.receipts || [] });
  } catch (error) {
    ui.messages.push({ role: "error", text: requestErrors[error.message] || "Нет связи с CRM. Проверьте интернет и попробуйте ещё раз." });
  } finally {
    ui.busy = false;
    render();
  }
}

async function decide(id, op, button) {
  const card = button.closest(".ai-action");
  card?.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    const data = await call(op, { action_id: id });
    if (data.action) ui.actions.set(data.action.id, data.action);
  } catch (error) {
    ui.messages.push({ role: "error", text: requestErrors[error.message] || "Нет связи с CRM. Попробуйте ещё раз." });
  }
  render();
}

// Картинка → JPEG не больше 1568 px по длинной стороне (столько Claude и читает).
async function shrink(file) {
  let source;
  try { source = await createImageBitmap(file); } catch { return null; }
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  source.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) return null;
  const data = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => resolve("");
    reader.readAsDataURL(blob);
  });
  return data ? { type: "image/jpeg", data, url: URL.createObjectURL(blob) } : null;
}

async function addFiles(files) {
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    if (ui.pending.length >= MAX_IMAGES) { flash(requestErrors.too_many_images); break; }
    const image = await shrink(file);
    if (image) ui.pending.push(image);
    else flash(requestErrors.bad_image);
  }
  renderShots();
  panel.querySelector("#aiInput").focus();
}

function flash(text) {
  ui.messages.push({ role: "error", text });
  render();
}

function renderShots() {
  const box = panel.querySelector("#aiShots");
  box.classList.toggle("hidden", !ui.pending.length);
  box.innerHTML = ui.pending.map((img, i) => '<div class="ai-shot"><img src="' + esc(img.url) + '" alt=""><button type="button" data-ai-remove="' + i + '" aria-label="Убрать" title="Убрать">×</button></div>').join("");
  box.querySelectorAll("[data-ai-remove]").forEach((button) => {
    button.onclick = () => { ui.pending.splice(Number(button.dataset.aiRemove), 1); renderShots(); };
  });
}

function actionNode(action) {
  const r = action.receipt || {};
  const status = action.status || "proposed";
  const node = document.createElement("div");
  node.className = "ai-action " + status;
  const rows = [
    ["Кто платил", r.payer_name],
    ["За кого", r.child_name],
    ["За что", r.purpose],
    ["Способ", methodNames[r.method] || r.method],
    ["Когда", r.paid_text],
  ].filter(([, value]) => value);
  const changes = (action.changes || []).map((c) => '<div class="ai-change"><small>' + esc(c.field) + "</small>"
    + (c.before ? "<s>" + esc(c.before) + "</s>" : "")
    + "<span>" + esc(String(c.after).replaceAll("{N}", "…")) + "</span></div>").join("");
  let foot = "";
  if (status === "proposed") {
    foot = '<div class="ai-action-buttons"><button class="button primary" type="button" data-ai-confirm="' + esc(action.id) + '">Подтвердить</button>'
      + '<button class="button secondary" type="button" data-ai-cancel="' + esc(action.id) + '">Отмена</button></div>';
  } else if (status === "done" && action.result) {
    foot = '<div class="ai-done"><span>Квитанция №' + esc(action.result.number) + " выписана</span>"
      + (action.result.url ? '<a href="' + esc(action.result.url) + '" target="_blank" rel="noopener">Открыть квитанцию</a>' : "") + "</div>"
      + downloadButtons(action.result.number);
  } else if (action.error && errorNames[action.error]) {
    foot = '<div class="ai-note">' + esc(errorNames[action.error]) + "</div>";
  }
  node.innerHTML = '<div class="ai-action-head"><b>Квитанция</b><span class="ai-badge">' + esc(statusNames[status] || status) + "</span></div>"
    + '<div class="ai-amount">' + esc(money(r.amount)) + "</div>"
    + '<dl class="ai-rows">' + rows.map(([label, value]) => "<dt>" + esc(label) + "</dt><dd>" + esc(value) + "</dd>").join("") + "</dl>"
    + (changes ? '<div class="ai-changes"><b>Карточка ученика</b>' + changes + "</div>"
      : (action.student ? "" : '<div class="ai-note">Без карточки ученика — только квитанция</div>'))
    + foot;
  return node;
}

function downloadButtons(number, canSend = true) {
  return '<div class="ai-receipt-buttons"><button class="button secondary" type="button" data-ai-png="' + esc(number) + '" title="Скачать PNG">PNG</button>'
    + '<button class="button secondary" type="button" data-ai-pdf="' + esc(number) + '" title="Скачать PDF">PDF</button></div>'
    + (canSend ? '<button class="button primary ai-send-parent" type="button" data-ai-send="' + esc(number) + '">Отправить родителю</button>' : "")
    + sendStatus(number);
}
function timeText(iso) {
  try { return new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)).replace(",", ""); } catch { return ""; }
}
// Что стало с отправкой: в этом окне (ui.sends) или раньше (sent_at у карточки квитанции).
function sendStatus(number) {
  const done = ui.sends.get(number);
  if (done && done.sent) return '<div class="ai-sent"><span>✅ Отправлено родителю</span> <small>' + esc([done.names.join(", "), timeText(done.at)].filter(Boolean).join(" · ")) + "</small></div>";
  if (done && done.blocked) return '<div class="ai-note">Не дошло: родитель остановил бота.</div>';
  const card = ui.receipts.get(number);
  if (card?.sent_at) return '<div class="ai-sent"><span>✅ Отправлено родителю</span> <small>' + esc(timeText(card.sent_at)) + "</small></div>";
  return "";
}

function receiptNode(r) {
  const node = document.createElement("div");
  const cancelled = r.status === "cancelled";
  node.className = "ai-action ai-receipt " + (cancelled ? "cancelled" : "done");
  const rows = [
    ["Кто платил", r.payer_name],
    ["За кого", r.child_name],
    ["За что", r.purpose],
    ["Способ", methodNames[r.method] || r.method],
    ["Когда", r.paid_text],
  ].filter(([, value]) => value);
  node.innerHTML = '<div class="ai-action-head"><b>Квитанция №' + esc(r.number) + '</b><span class="ai-badge">' + (cancelled ? "Отменена" : "Записано") + "</span></div>"
    + '<div class="ai-amount">' + esc(money(r.amount)) + "</div>"
    + '<dl class="ai-rows">' + rows.map(([label, value]) => "<dt>" + esc(label) + "</dt><dd>" + esc(value) + "</dd>").join("") + "</dl>"
    + (r.link ? '<div class="ai-done"><a href="' + esc(r.link) + '" target="_blank" rel="noopener">Открыть квитанцию</a></div>' : "")
    + downloadButtons(r.number, !cancelled && r.has_phone !== false && r.parents_in_bot !== 0)
    + (cancelled ? "" : r.has_phone === false ? '<div class="ai-note">В квитанции нет телефона</div>'
      : r.parents_in_bot === 0 && r.invite ? '<div class="ai-note"><span>Родителя нет в боте —</span> <a href="' + esc(r.invite) + '" target="_blank" rel="noopener">ссылка-приглашение</a></div>' : "");
  return node;
}

async function sendToParent(number, button) {
  if (!Number.isInteger(number) || button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "…";
  try {
    const [data] = await Promise.all([
      call("receipt", { number }),
      loadScript(KV_LIBS.html2canvas),
      loadScript(KV_LIBS.qr),
      loadScript(KV_LIBS.config).catch(() => null),
    ]);
    const canvas = await renderReceipt(data.receipt);
    const res = await call("send_receipt", { number, png: canvas.toDataURL("image/png").split(",")[1], thread_id: ui.threadId });
    const results = Array.isArray(res.results) ? res.results : [];
    ui.sends.set(number, { sent: res.sent > 0, names: results.filter((x) => x.ok).map((x) => x.name), blocked: results.some((x) => x.error === "blocked"), at: res.sent_at });
    if (!res.sent) flash(results.some((x) => x.error === "blocked") ? "Не дошло: родитель остановил бота." : "Не получилось отправить квитанцию родителю. Попробуйте ещё раз.");
  } catch (error) {
    const invite = error.data?.invite;
    flash(error.message === "not_in_bot" ? "Родителя нет в @SuperIntellektBot. Отправьте ему ссылку — после Start и номера квитанции будут приходить: " + (invite || "")
      : error.message === "no_phone" ? "В квитанции нет телефона — не знаю, кому отправить."
      : error.message === "cancelled" ? "Квитанция отменена — отправлять нельзя."
      : error.message === "bot_not_configured" ? "Бот родителей не настроен: нет SIK_LITE_BOT_TOKEN."
      : "Не получилось отправить квитанцию родителю. Попробуйте ещё раз.");
  } finally {
    button.disabled = false;
    button.textContent = label;
    render();
  }
}

// ---------- PNG и PDF квитанции: как в Kvitansiya ----------
const KV_BASE = "https://platform770uz-dev.github.io/yba-kvitansiya/";
const KV_LIBS = {
  html2canvas: "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js",
  jspdf: "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
  qr: KV_BASE + "vendor/qrcode.min.js?v=20261023",
  config: KV_BASE + "config.js",
};
const scriptLoads = {};
function loadScript(src) {
  scriptLoads[src] ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => { delete scriptLoads[src]; reject(new Error("script")); };
    document.head.append(script);
  });
  return scriptLoads[src];
}
// Сумма прописью — как amount.js в Kvitansiya.
const kvOnes = ["", "bir", "ikki", "uch", "toʻrt", "besh", "olti", "yetti", "sakkiz", "toʻqqiz"];
const kvTeens = ["oʻn", "oʻn bir", "oʻn ikki", "oʻn uch", "oʻn toʻrt", "oʻn besh", "oʻn olti", "oʻn yetti", "oʻn sakkiz", "oʻn toʻqqiz"];
const kvTens = ["", "", "yigirma", "oʻttiz", "qirq", "ellik", "oltmish", "yetmish", "sakson", "toʻqson"];
function kvGroup(n) {
  const words = [];
  const h = Math.floor(n / 100), rest = n % 100;
  if (h) words.push(kvOnes[h], "yuz");
  if (rest >= 10 && rest < 20) words.push(kvTeens[rest - 10]);
  else { const t = Math.floor(rest / 10), u = rest % 10; if (t) words.push(kvTens[t]); if (u) words.push(kvOnes[u]); }
  return words.join(" ");
}
function kvSpell(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 999999999) return "";
  const m = Math.floor(n / 1000000), th = Math.floor(n / 1000) % 1000, rest = n % 1000, words = [];
  if (m) words.push(kvGroup(m), "million");
  if (th) words.push(kvGroup(th), "ming");
  if (rest) words.push(kvGroup(rest));
  return words.join(" ") + " soʻm";
}
const kvMoney = (n) => new Intl.NumberFormat("uz-UZ").format(Number(n || 0));
const kvStamp = (d) => new Intl.DateTimeFormat("uz-UZ", { timeZone: "Asia/Tashkent", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(d));

async function renderReceipt(r) {
  const cfg = window.KV_CONFIG || {};
  const line = (label, value) => value ? "<div><small>" + esc(label) + "</small><strong>" + esc(value) + "</strong></div>" : "";
  const host = document.createElement("div");
  host.className = "ai-kv-host";
  host.setAttribute("aria-hidden", "true");
  host.innerHTML = '<div class="ai-kv">'
    + '<div class="kv-brand"><div class="kv-brand-left"><span class="kv-mark">YB</span><div><strong>YOSH BLOGERLAR AKADEMIYASI</strong><small>Toʻlov kvitansiyasi</small></div></div><span class="kv-doc">YBA · KASSA</span></div>'
    + (r.status === "cancelled" ? '<div class="kv-stamp">BEKOR QILINGAN</div>' : "")
    + '<div class="kv-num"><div><small>Kvitansiya raqami</small><strong>№ ' + esc(String(r.number).padStart(6, "0")) + "</strong></div><div><small>Sana va vaqt</small><strong>" + esc(kvStamp(r.paid_at)) + "</strong></div></div>"
    + '<div class="kv-lines">' + line("Ijrochi", cfg.providerName) + line("STIR", cfg.stir) + line("Telefon", cfg.providerPhone) + "</div>"
    + '<div class="kv-title">TOʻLOV MAʼLUMOTLARI</div>'
    + '<div class="kv-lines">' + line("Toʻlovchi", r.payer_name) + line("Bola", r.child_name)
    + line("Maqsad", r.purpose === "Boshqa" ? r.purpose_other : r.purpose) + line("Toʻlov usuli", r.method) + line("Shartnoma №", r.contract_no) + "</div>"
    + '<div class="kv-amount"><small>Qabul qilingan summa</small><strong>' + esc(kvMoney(r.amount)) + " soʻm</strong><p>" + esc(kvSpell(r.amount)) + "</p></div>"
    + '<p class="kv-by">Qabul qildi: <strong>' + esc(r.received_by || "—") + "</strong></p>"
    + '<div class="kv-qr"><div class="kv-qr-code"></div><div><strong>Elektron tekshiruv</strong><p>Haqiqiyligini tekshirish uchun skanerlang.</p></div></div>'
    + '<p class="kv-foot">' + esc(cfg.receiptFooter || "") + "</p></div>";
  document.body.append(host);
  try {
    const link = new URL("v.html", cfg.pagesUrl || KV_BASE);
    link.searchParams.set("c", r.code);
    const qr = host.querySelector(".kv-qr-code");
    new window.QRCode(qr, { text: link.href, width: 300, height: 300, colorDark: "#111827", colorLight: "#FFFFFF", correctLevel: window.QRCode.CorrectLevel.H });
    const canvas = qr.querySelector("canvas");
    if (canvas) { canvas.style.display = "block"; qr.querySelector("img")?.remove(); }
    return await window.html2canvas(host.querySelector(".ai-kv"), { scale: 3, backgroundColor: "#ffffff", useCORS: true, logging: false });
  } finally {
    host.remove();
  }
}

async function downloadReceipt(number, kind, button) {
  if (!Number.isInteger(number) || button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "…";
  try {
    const [data] = await Promise.all([
      call("receipt", { number }),
      loadScript(KV_LIBS.html2canvas),
      loadScript(KV_LIBS.qr),
      loadScript(KV_LIBS.config).catch(() => null),
      kind === "pdf" ? loadScript(KV_LIBS.jspdf) : null,
    ]);
    const canvas = await renderReceipt(data.receipt);
    const name = "kvitansiya-" + String(number).padStart(6, "0");
    if (kind === "pdf") {
      const { jsPDF } = window.jspdf;
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
      const pw = 105, ph = 148, scale = Math.min(pw / canvas.width, ph / canvas.height), w = canvas.width * scale, h = canvas.height * scale;
      // Сжатие FAST: без него jsPDF кладёт картинку несжатой, и PDF одной квитанции весит ~11 МБ.
      doc.addImage(canvas.toDataURL("image/png"), "PNG", (pw - w) / 2, (ph - h) / 2, w, h, undefined, "FAST");
      doc.save(name + ".pdf");
    } else {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = name + ".png";
      document.body.append(a);
      a.click();
      a.remove();
    }
  } catch {
    flash("Не получилось скачать квитанцию. Попробуйте ещё раз.");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function messageNode(message) {
  const wrap = document.createElement("div");
  wrap.className = "ai-msg " + (message.role === "user" ? "ai-user" : message.role === "error" ? "ai-error" : "ai-bot");
  const bubble = document.createElement("div");
  bubble.className = "ai-bubble";
  let html = "";
  if (message.previews?.length) html += '<div class="ai-thumbs">' + message.previews.map((url) => '<img src="' + esc(url) + '" alt="">').join("") + "</div>";
  else if (message.images) html += '<div class="ai-chip">📷 ' + esc(message.images) + "</div>";
  if (message.text) html += "<div>" + rich(message.text) + "</div>";
  bubble.innerHTML = html;
  wrap.append(bubble);
  return wrap;
}

function emptyNode() {
  const node = document.createElement("div");
  node.className = "ai-empty";
  node.innerHTML = "<b>Напишите, кто и сколько заплатил</b>"
    + "<p>Или вставьте скриншот переписки (Ctrl+V) или фото чека. Я найду ученика и подготовлю квитанцию, а запишу только после «Подтвердить».</p>"
    + '<div class="ai-examples"><button type="button" data-ai-example>Мама Алишера перевела 600 000 на карту</button>'
    + '<button type="button" data-ai-example>Остаток 80 000 оплатили сегодня наличными</button></div>';
  return node;
}

function waitNode(text) {
  const node = document.createElement("div");
  node.className = "ai-msg ai-bot ai-typing";
  node.innerHTML = '<div class="ai-bubble"><i></i><i></i><i></i><span>' + esc(text) + "</span></div>";
  return node;
}

function render() {
  if (!panel || panel.classList.contains("hidden")) return;
  const log = panel.querySelector("#aiLog");
  log.innerHTML = "";
  if (ui.loading) { log.append(waitNode("Загружаю…")); return; }
  if (!ui.messages.length && !ui.busy) log.append(emptyNode());
  const shown = new Set();
  for (const message of ui.messages) {
    log.append(messageNode(message));
    for (const id of message.actions || []) {
      const action = ui.actions.get(id);
      if (action && !shown.has(id)) { shown.add(id); log.append(actionNode(action)); }
    }
    for (const number of message.receipts || []) {
      const receipt = ui.receipts.get(number);
      if (receipt) log.append(receiptNode(receipt));
    }
  }
  // Предложения, которые не попали ни в один ответ (ответ ИИ оборвался), — внизу, чтобы их можно было решить.
  for (const action of ui.actions.values()) if (!shown.has(action.id) && action.status === "proposed") log.append(actionNode(action));
  if (ui.busy) log.append(waitNode("Думаю…"));
  panel.querySelector("#aiSend").disabled = ui.busy;
  log.scrollTop = log.scrollHeight;
}

function isLoggedIn() {
  const workspace = document.getElementById("workspace");
  return Boolean(workspace && !workspace.classList.contains("hidden") && sessionToken());
}

function reset() {
  ui.loaded = false;
  ui.threadId = null;
  ui.messages = [];
  ui.actions = new Map();
  ui.receipts = new Map();
  ui.sends = new Map();
  ui.pending = [];
  if (panel) renderShots();
}

let syncing = false;
async function sync() {
  if (syncing) return;
  syncing = true;
  try {
    build();
    if (!isLoggedIn()) {
      fab.classList.add("hidden");
      closePanel();
      reset();
      ui.checkedToken = "";
      ui.owner = false;
      return;
    }
    const wasToken = ui.checkedToken;
    const owner = await checkOwner();
    if (wasToken && wasToken !== ui.checkedToken && !owner) reset();
    if (!owner) { fab.classList.add("hidden"); closePanel(); return; }
    if (panel.classList.contains("hidden")) fab.classList.remove("hidden");
  } finally {
    syncing = false;
  }
}

const workspace = document.getElementById("workspace");
if (workspace) new MutationObserver(sync).observe(workspace, { attributes: true, attributeFilter: ["class"] });
sync();
