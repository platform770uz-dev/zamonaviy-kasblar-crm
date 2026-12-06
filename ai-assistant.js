// ИИ-помощник владельца (с 2026-12-06; решения владельца — опрос того же дня): кнопка «ИИ» в правом нижнем углу и чат.
// Видит только владелец (crm_access_me.owner). Владелец пишет, кто и сколько заплатил, или вставляет скриншот переписки
// или фото чека (📎, Ctrl+V, перетаскивание): картинка сжимается до 1568 px и уходит в функцию crm-assistant вместе с
// текстом. Помощник отвечает и присылает карточки предложений: квитанция и что поменяется в карточке ученика во вкладке
// «Ученики блогинг-курса». В базу ничего не пишется, пока владелец не нажмёт «Подтвердить». Разговор хранится в базе
// (crm_ai_threads, crm_ai_messages), «Новый чат» начинает новый. Тексты — по-русски; по-узбекски их переводит
// наблюдатель из uz-phrases.js (строки добавлены в uzPhrases и uzPatterns).
const config = window.SUPABASE_CONFIG || {};
const endpoint = String(config.url || "").replace(/\/$/, "");
const authStorageKey = "sb-uzivivmrixstxjvzkksz-auth-token";
const MAX_IMAGES = 4;
const MAX_SIDE = 1568;

const ui = { owner: false, checkedToken: "", loaded: false, loading: false, busy: false, threadId: null, messages: [], actions: new Map(), pending: [] };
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
  if (!response.ok || data.error) throw new Error(data.error || "http_" + response.status);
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
    ui.messages = (data.messages || []).map((m) => ({ role: m.role, text: m.text, images: m.images || 0, actions: m.actions || [] }));
    ui.actions = new Map((data.actions || []).map((a) => [a.id, a]));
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
    ui.messages.push({ role: "assistant", text: data.reply?.text || "", actions: data.reply?.actions || [] });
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
      + (action.result.url ? '<a href="' + esc(action.result.url) + '" target="_blank" rel="noopener">Открыть квитанцию</a>' : "") + "</div>";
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
