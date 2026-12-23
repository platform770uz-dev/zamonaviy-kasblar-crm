// Песочница раздела «Тест» (с 2026-12-23): выдуманная группа, семья и учитель, которые живут только в памяти этой
// вкладки браузера. Страницы ботов в телефонах — настоящие (репозиторий yba-public-miniapp), а на их запросы вместо
// серверов отвечает этот файл: те же адреса, те же поля ответов и те же правила баллов, массы и домашки, что в
// tez-aytish-api, tez-aytish-teacher, tez-aytish-profile, kidscast-bot, sik-lite и sik-teacher. В базу и в Telegram
// отсюда ничего не уходит. Поменяли правило или ответ в функции — поменяйте и здесь.
// Без DOM и сети, поэтому проверяется в Node: node test/world.test.mjs

const H = 3600000, DAY = 24 * H, TZ = 5 * H; // Ташкент — UTC+5
export const IDS = {
  group: 'a0000000-0000-4000-8000-000000000001',
  ali: 'a0000000-0000-4000-8000-000000000011',
  madina: 'a0000000-0000-4000-8000-000000000012',
  jasur: 'a0000000-0000-4000-8000-000000000013',
  parent: 1000000001, teacher: 1000000002,
};
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const DAYS = ['dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba', 'yakshanba'];
const SAMPLES = 'https://trxnsqpdekokqvtefxlt.supabase.co/storage/v1/object/public/tez-aytish-tts/ustoz/v1/';
// id, уровень, текст, длина образца учителя (мс), файл образца в открытом хранилище
const TWISTERS = [
  [1, 1, 'Togʻdan tosh tushdi.', 2080, 'tw-1-4793702ba3-44315517'], [2, 1, 'Soat soatiga soatlab qaradi.', 2870, 'tw-2-e23bdec125-ec881c72'],
  [3, 1, 'Qora-qura qoʻzilar qirda quvonib oʻtlar.', 3890, 'tw-3-9e280c081f-dac363e3'], [4, 1, 'Raʼno rasmlariga rang-barang rang tanladi.', 3610, 'tw-4-b12e2c7749-3df94fb1'],
  [5, 1, 'Kitob kitobxonlarga kerak, kitobxonlarga kitob kerak.', 4840, 'tw-5-a85e7d7311-08fc9c78'], [6, 2, 'Gʻani gʻildirakni gʻizillatib gʻildiratdi.', 3380, 'tw-6-6eeb2042a5-9564a71b'],
  [7, 2, 'Chori chayilgan choynakka choyni chamalab soldi.', 3570, 'tw-7-f611ea869b-d35fe7fd'], [8, 2, 'Turgʻun toʻrtta toʻrgʻayni toʻrga tushirdi.', 3480, 'tw-8-cf835c706c-84c272d8'],
  [9, 2, 'Tovuq sovuqda sovqotadimi? Sovuqda tovuq sovqotadimi?', 5180, 'tw-9-2169037c3d-8b59eb31'], [10, 2, 'Oq choynakka koʻk qopqoq, koʻk choynakka oq qopqoq.', 4410, 'tw-10-f08c3015a3-f7fd0fd5'],
  [11, 3, 'Belbogʻini belga bogʻlab, bogʻbon bobo bogʻga bordi.', 4500, 'tw-11-0aad4c8f1d-74cfc6da'], [12, 3, 'Shokir shifokorlarning shart-sharoitini shoshilmasdan sharhladi.', 4370, 'tw-12-ce3c98ed60-7fe78cdf'],
  [13, 3, 'Bahodir bayroqni Botirga berdimi, Botir Bahodirga bayroqni berdimi?', 5660, 'tw-13-21c4a90d95-78e4dbcd'], [14, 3, 'Paxta qattiqmi, taxta qattiq? Sodiq momiq paxtani terdi.', 4330, 'tw-14-f9a95a0c5c-6d3baa21'],
  [15, 3, 'Besh mis barkash, besh mis barkashning ichida besh ming mis barkash.', 5480, 'tw-15-8cad91940b-6863c02e'], [16, 2, 'Oʻroq oʻxshar soʻroqqa, soʻroq oʻxshar oʻroqqa.', 4410, 'tw-16-bd0bb1e3e3-ccc03691'],
  [17, 2, 'Koʻm-koʻk kurtak, koʻkatlar koʻklamga koʻrk koʻrsatar.', 4540, 'tw-17-d8a7f14e33-4af130b3'], [18, 3, 'Uchuvchi suzuvchini uchratdimi, suzuvchi uchuvchini uchratdimi?', 4670, 'tw-18-83dfdbdec4-a2841637'],
  [19, 3, 'Temur bilan Yoʻlchi — temiryoʻlchi, temiryoʻlchiga aytib koʻr-chi.', 4870, 'tw-19-9f44f9830c-62b7f5c7'], [20, 2, 'Darsda Nasim rasm soldi, Nasim rasmga razm soldi.', 4620, 'tw-20-9b6ed7f332-da06ff6e'],
].map(([id, level, text, ms, file]) => ({ id, level, text, ms, audio: `${SAMPLES}${file}.wav` }));
const MODULES = [
  { id: 'g', title: 'Gʻ va Oʻ', badge: 'Gʻ', ids: [1, 6, 8, 11, 16] }, { id: 'q', title: 'Q va K', badge: 'Q', ids: [3, 5, 9, 10, 17] },
  { id: 'sh', title: 'Sh va Ch', badge: 'Sh', ids: [7, 12, 15, 18, 19] }, { id: 'r', title: 'R, S va X', badge: 'R', ids: [2, 4, 13, 14, 20] },
];
const CLASS_SIZE = 4, HOME_TRIES = 5;
const KG = { start: 30, came: 2, said: 0.5, star: 0.5, home: 0.5, homeStar: 0.5, homeAll: 1, badge: 2, praise: 1 };
const TITLES = [{ from: 30, name: 'Yangi kurashchi' }, { from: 35, name: 'Havaskor' }, { from: 45, name: 'Sportchi' }, { from: 60, name: 'Polvon' }, { from: 80, name: 'Chempion' }, { from: 100, name: 'Afsona' }];
const COLORS = ['moviy', 'yashil', 'binafsha', 'oltin'];
const BADGES = [
  { kind: 'first3', name: 'Birinchi 3 yulduz', note: 'Mavsumda birinchi marta 3 yulduz' }, { kind: 'perfect', name: 'Toʻliq dars', note: 'Bir darsdagi hamma tez aytish 3 yulduzga' },
  { kind: 'module', name: 'Modul ustasi', note: 'Haftaning barcha tez aytishlari 3 yulduzga (darsda yoki uyda)' }, { kind: 'week_star', name: 'Hafta yulduzi', note: 'Guruhda hafta davomida eng koʻp yulduz' },
  { kind: 'no_miss', name: 'Darssiz oy', note: 'Oy davomida bironta dars qoldirilmadi' },
];
const LEVELS = [0, 150, 350, 600, 900], LEVEL_NAMES = ['Gapiradi', 'Hisoblaydi', 'Video oladi', 'Bloger', 'Buyurtma oladi'];

const dayKey = (ms) => new Date(ms + TZ).toISOString().slice(0, 10);
const addDays = (key, n) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (key) => new Date(`${key}T00:00:00Z`).getUTCDay() || 7;
const weekStart = (key) => addDays(key, 1 - weekday(key));
const dateLabel = (key) => `${Number(key.slice(8))}-${MONTHS[Number(key.slice(5, 7)) - 1]}`;
const dayLabel = (key) => `${DAYS[weekday(key) - 1]}, ${dateLabel(key)}`;
const round1 = (n) => Math.round(n * 10) / 10;
const kgText = (n) => String(round1(n)).replace('.', ',');
const copy = (x) => JSON.parse(JSON.stringify(x));
const total = (list, f) => list.reduce((a, x) => a + f(x), 0);
const starsLabel = (n) => (n > 0 ? '⭐'.repeat(n) : '0 ⭐');
const twister = (id) => TWISTERS.find((t) => t.id === Number(id));
const words = (text) => text.replace(/[.,!?;:—–-]/g, ' ').split(/\s+/).filter(Boolean);
const targetMs = (t) => Math.round(Math.max(1500, words(t.text).length * 600, t.ms * 1.2) / 100) * 100;
class Fail extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }
const fail = (code, status) => { throw new Fail(code, status); };

// Скороговорка дня — та же формула, что liteTwister в tez-aytish-api: весь день одна и та же
function liteTwister(childId, age, day) {
  const top = age <= 8 ? 1 : age <= 11 ? 2 : 3, pool = TWISTERS.filter((t) => t.level <= top);
  let h = 2166136261;
  for (const ch of `${childId}|${day}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return pool[h % pool.length];
}

// scenario: 'after' — у Али урок уже прошёл, домашка открыта; 'before' — урок ещё не начинался
export function createWorld(scenario = 'after', clock = () => Date.now()) {
  const now = () => clock(), iso = (ms) => new Date(ms).toISOString(), today = () => dayKey(now());
  const t0 = now(), day0 = today();
  const listeners = new Set();
  let seq = 0;

  const group = { id: IDS.group, name: 'Namuna guruhi 14:00', days: [weekday(day0), weekday(addDays(day0, 3))].sort(), created: addDays(day0, -40) };
  const students = [
    { id: IDS.ali, firstName: 'Ali', lastName: 'Valiyev', age: 9, parentPhone: '+998900000001', consent: true, active: true, parent: 'Dilnoza', dz: '1011101110111', points: 214, status: 'student' },
    { id: IDS.madina, firstName: 'Madina', lastName: 'Karimova', age: 8, parentPhone: '+998900000002', consent: true, active: true, parent: 'Nodira', dz: '0110101101101', points: 231, status: 'student' },
    { id: IDS.jasur, firstName: 'Jasur', lastName: 'Toshmatov', age: 10, parentPhone: '+998900000003', consent: true, active: true, parent: 'Bahodir', dz: '0100010001010', points: 96, status: 'student' },
  ];
  const W = {
    choice: '3', // чем закончится следующая проверка голоса: 3, 2, 1, 0 звёзд или x — «не расслышал»
    weeks: { [weekStart(day0)]: 'g' }, early: [], attendance: {}, praised: {}, sent: {}, lesson: [], home: [],
    look: { [IDS.ali]: { figure: 'm', figureSet: true, color: 'moviy' }, [IDS.madina]: { figure: 'f', figureSet: true, color: 'binafsha' }, [IDS.jasur]: { figure: 'm', figureSet: false, color: 'yashil' } },
    seen: {}, past: {}, links: {}, chat: [], log: [],
  };
  // прошлые уроки этого месяца — чтобы у курашиста были история и масса
  const pastDays = [];
  for (let i = 1; i < 28 && pastDays.length < 3; i++) { const k = addDays(day0, -i); if (group.days.includes(weekday(k)) && k.slice(0, 7) === day0.slice(0, 7)) pastDays.push(k); }
  students.forEach((s, i) => { W.past[s.id] = pastDays.map((key, j) => ({ key, said: 4, stars: [9, 8, 5][i] + (j % 2) })); });
  W.links[IDS.ali] = { code: 'NamunaKod123', family: [{ telegramId: IDS.parent, name: 'Dilnoza Valiyeva', username: 'namuna_ona', ack: true }] };

  const student = (id) => students.find((s) => s.id === id && s.active) || fail('student_not_found', 404);
  const fullName = (s) => `${s.firstName}${s.lastName ? ` ${s.lastName}` : ''}`;
  const linkOf = (id) => W.links[id] || (W.links[id] = { code: Math.random().toString(36).slice(2, 14).padEnd(12, 'x'), family: [] });
  const clockText = () => new Date(now() + TZ).toISOString().slice(11, 16);
  const lateHour = () => Number(new Date(now() + TZ).toISOString().slice(11, 13)) >= 18;

  // ---------- журнал и сообщения бота ----------
  // log: [ru, uz] — строка под телефонами: что произошло и где это видно
  const note = (who, ru, uz) => { W.log.unshift({ id: ++seq, at: now(), who, ru, uz }); if (W.log.length > 60) W.log.pop(); };
  function changed(by) { listeners.forEach((fn) => { try { fn({ by }); } catch (e) { console.error(e); } }); }
  const profileButton = (s) => [{ text: '💪 Profilni koʻrish', app: `tez-aytish/?kc=1&s=${s.id}` }];
  function botSay(text, buttons) { W.chat.push({ id: ++seq, from: 'bot', at: now(), text, buttons: buttons || [] }); }
  // сообщение семье уходит один раз на ученика, урок и вид — как familyOnce в tez-aytish-teacher
  function familyOnce(s, key, kind, text, buttons) {
    const n = linkOf(s.id).family.length;
    if (!n) return { sent: 0, recipients: 0 };
    const k = `${s.id}|${key}|${kind}`;
    if (W.sent[k]) return { sent: 0, recipients: n, already: true };
    W.sent[k] = 1;
    if (s.id === IDS.ali) botSay(text, buttons);
    return { sent: n, recipients: n };
  }

  // ---------- урок и домашка ----------
  function lessonNow() {
    const t = today(), after = (from) => { for (let i = 1; i <= 7; i++) { const k = addDays(from, i); if (group.days.includes(weekday(k))) return k; } return null; };
    let key = null, early = false;
    for (let i = 0; i < 7 && !key; i++) { const k = addDays(t, -i); if (group.days.includes(weekday(k))) key = k; }
    let next = after(t);
    if (next && W.early.includes(next)) { key = next; next = after(key); early = true; }
    const m = key ? MODULES.find((x) => x.id === W.weeks[weekStart(key)]) : null;
    return { key, early, status: !key ? 'none' : m ? 'open' : 'no_module', moduleId: m ? m.id : null, ids: m ? m.ids.slice(0, CLASS_SIZE) : [], homework: m ? m.ids.slice(CLASS_SIZE) : [],
      next, nextOpensAt: next ? iso(Date.parse(`${next}T00:00:00Z`) - TZ) : null, nextModuleId: next ? W.weeks[weekStart(next)] || null : null };
  }
  const lessonRes = (sid, key, id) => W.lesson.find((r) => r.sid === sid && r.key === key && r.id === id) || null;
  const homeTries = (sid, key, id) => W.home.filter((r) => r.sid === sid && r.key === key && r.id === id);
  function homeBest(sid, key, id) {
    const tries = homeTries(sid, key, id);
    const best = tries.reduce((a, r) => (!a || r.stars > a.stars ? r : a), null);
    return best && (best.stars > 0 || tries.length >= HOME_TRIES) ? best : null; // сдана или попытки кончились
  }
  function homework(s) {
    const l = lessonNow(), none = { state: 'none', key: null, due: null, missed: false, total: 0, left: 0, ids: [], lesson: l };
    if (l.status !== 'open') return none;
    const said = l.ids.filter((id) => lessonRes(s.id, l.key, id)), over = l.key < today() || lateHour();
    const base = { ...none, key: l.key, due: l.next, missed: !said.length && !W.attendance[`${s.id}|${l.key}`] };
    if (said.length < l.ids.length && !over) return { ...base, state: 'waiting' };
    const ids = [...l.ids, ...l.homework].filter((id) => l.homework.includes(id) || (lessonRes(s.id, l.key, id)?.stars ?? 0) <= 1);
    const left = ids.filter((id) => !homeBest(s.id, l.key, id)).length;
    return { ...base, state: left ? 'open' : 'done', ids, total: ids.length, left };
  }

  // ---------- масса курашиста ----------
  function mass(s) {
    const l = lessonNow(), history = [], out = { lessons: [], home: null, badges: {}, stars: 0 };
    let kg = KG.start;
    const lessonKg = (said, stars) => KG.came + KG.said * said + KG.star * stars;
    for (const p of [...W.past[s.id]].reverse()) { const k = lessonKg(p.said, p.stars); kg += k; out.stars += p.stars; out.lessons.push({ ...p, kg: k }); history.push({ type: 'lesson', day: p.key, kg: k, said: p.said, stars: p.stars }); }
    const rs = W.lesson.filter((r) => r.sid === s.id && r.key === l.key), came = W.attendance[`${s.id}|${l.key}`] || rs.length;
    if (l.key && came) {
      const stars = total(rs, (r) => r.stars), k = lessonKg(rs.length, stars);
      kg += k; out.stars += stars; out.lessons.push({ key: l.key, said: rs.length, stars, kg: k });
      history.push({ type: 'lesson', day: l.key, kg: k, said: rs.length, stars });
    }
    const hw = homework(s), done = hw.ids.map((id) => ({ id, best: homeBest(s.id, hw.key, id) })).filter((x) => x.best);
    if (done.length) {
      const stars = total(done, (x) => Math.max(0, x.best.stars - (lessonRes(s.id, hw.key, x.id)?.stars ?? 0))), whole = done.length >= hw.ids.length;
      const k = done.length * KG.home + stars * KG.homeStar + (whole ? KG.homeAll : 0);
      kg += k; out.home = { key: hw.key, kg: round1(k), said: done.length, of: hw.ids.length, stars, whole };
      history.push({ type: 'homework', day: today(), kg: round1(k), said: done.length, of: hw.ids.length, stars, whole });
    }
    const bonus = (kind, name, n) => { kg += n; history.push({ type: 'bonus', day: l.key, kg: n, kind, name }); };
    if (l.key && W.praised[`${s.id}|${l.key}`]) bonus('praise', 'Oʻqituvchidan: Barakalla!', KG.praise);
    const best = (id) => Math.max(lessonRes(s.id, l.key, id)?.stars ?? 0, ...homeTries(s.id, l.key, id).map((r) => r.stars), 0);
    const got = { first3: W.past[s.id].length > 0 || rs.some((r) => r.stars === 3), perfect: l.ids.length > 0 && l.ids.every((id) => lessonRes(s.id, l.key, id)?.stars === 3),
      module: l.ids.length > 0 && [...l.ids, ...l.homework].every((id) => best(id) === 3) };
    for (const b of BADGES) if (got[b.kind]) { out.badges[b.kind] = b.kind === 'first3' && W.past[s.id].length ? W.past[s.id].at(-1).key : l.key; bonus(b.kind, b.name, KG.badge); }
    return { ...out, kg: round1(kg), history: history.reverse() };
  }
  const titleIndex = (kg) => TITLES.reduce((a, t, i) => (kg >= t.from ? i : a), 0);
  function brief(s) { const m = mass(s), i = titleIndex(m.kg); return { id: s.id, kg: m.kg, title: i, titleName: TITLES[i].name, dim: false, ...W.look[s.id], name: fullName(s), firstName: s.firstName, group: group.name }; }

  // ---------- Super Ayiq: баллы ----------
  const S = {
    bear: 'Super Ayiq', coins: 650, history: [], notices: [], daily: null, streak: 3, lines: [], pending: [], balance: 0, extra: {},
  };
  const receipt = (no, amount, method, purpose, at) => ({ no, code: 'NAMUNA0000', url: '', paid_at: at, payer: 'Dilnoza Valiyeva', child: 'Ali', purpose, amount, method, footer: 'Namuna: haqiqiy kvitansiya emas.' });
  S.lines = [{ kind: 'month', amount: -600000, note: 'O‘qish oyi: Ali', at: iso(t0 - 3 * DAY), receipt: null },
    { kind: 'cash', amount: 600000, note: 'O‘qish uchun to‘lov (naqd)', at: iso(t0 - 3 * DAY - H), receipt: receipt('000000', 600000, 'Naqd', 'Oʻqish uchun oldindan toʻlov', iso(t0 - 3 * DAY - H)) }];
  S.history = [{ type: 'ball', kind: 'dz', amount: 8, note: 'Tez aytish 3⭐', at: iso(t0 - 20 * H) }, { type: 'ball', kind: 'dz', amount: 7, note: 'Tez aytish 2⭐', at: iso(t0 - 44 * H) },
    { type: 'tanga', kind: 'order', amount: 650, note: 'Namuna kafesi uchun video', at: iso(t0 - 5 * DAY) }];
  function addPoints(s, amount, kind, text) {
    if (!amount) return;
    s.points += amount;
    if (s.id === IDS.ali) S.history.unshift({ type: 'ball', kind, amount, note: text, at: iso(now()) });
  }
  const markDz = (s) => { S.extra[s.id] = true; };
  const levelOf = (p) => LEVELS.reduce((a, from, i) => (p >= from ? i + 1 : a), 1);
  function childView() {
    const s = students[0], level = levelOf(s.points);
    return { id: s.id, name: s.firstName, age: s.age, bear: S.bear, status: 'student', open: true, access_until: null, points: s.points, level, level_name: LEVEL_NAMES[level - 1], next: LEVELS[level] ?? null, prev: LEVELS[level - 1],
      streak: S.streak, dz_today: S.daily ? { stars: S.daily.stars, points: S.daily.points } : null, month_points: s.points, b2b_points: 300, coins: S.coins, coins_som: S.coins * 100, discount: 60000, rank: rating().me.place, league: 'month' };
  }
  function rating() {
    const list = students.filter((s) => s.active).map((s) => ({ name: s.firstName, points: s.points, me: s.id === IDS.ali })).sort((a, b) => b.points - a.points).map((r, i) => ({ place: i + 1, ...r }));
    const me = list.find((r) => r.me);
    return { league: 'month', prize: 100000, me: { place: me.place, points: me.points }, top: list };
  }

  // ---------- tez-aytish-api ----------
  function session(b, app) {
    const day = today(), ali = students[0];
    return { ok: true, isAdmin: false, sttReady: true, ttsReady: false, sttProvider: 'VoiceLab (Aisha)',
      twisters: TWISTERS.map((t) => ({ id: t.id, level: t.level, text: t.text, audio: t.audio, targetMs: targetMs(t) })), phrases: [],
      ...(app === 'lite' ? { lite: { open: true, child: ali.id, name: ali.firstName, age: ali.age, done: S.daily ? { stars: S.daily.stars, points: S.daily.points } : null, twisterId: liteTwister(ali.id, ali.age, day).id } } : {}) };
  }
  // Ответ проверки речи: разбор по словам как у судьи tez-aytish-api, а исход выбирает руководитель над телефонами
  function verdict(t, choice) {
    const target = targetMs(t), toks = t.text.split(/[\s\-–—]+/).map((w) => w.replace(/[.,!?;:«»"()]/g, '')).filter(Boolean);
    const plain = (w) => w.toLowerCase().replace(/[ʻʼ]/g, "'");
    const longest = toks.reduce((a, w, i) => (w.length > toks[a].length ? i : a), 0);
    if (choice === 'x') return { status: 'NoMatch', passed: false, recognized: '', confidence: null, words: toks.map((d) => ({ t: plain(d), d, h: null, v: 'missing' })), extras: [], before: 0, after: 0, readMs: null, stars: 0, targetMs: target };
    const list = toks.map((d, i) => {
      const w = plain(d);
      if (choice === '0' && i === longest) return { t: w, d, h: `${w.slice(0, 2)}${w.slice(3)}`, v: 'wrong' };
      if (choice === '2' && i === longest) return { t: w, d, h: `${w.slice(0, -1)}`, v: 'near' };
      return { t: w, d, h: w, v: 'ok' };
    });
    return { status: 'Success', passed: choice !== '0', recognized: list.map((w) => w.h).join(' '), confidence: null, words: list, extras: [], before: 0, after: 0,
      readMs: Math.round(target * (choice === '1' ? 1.3 : 0.8)), stars: Number(choice), targetMs: target };
  }
  function check(meta) {
    const t = twister(meta.twisterId) || fail('invalid_meta'), r = verdict(t, W.choice), clear = r.status === 'Success', stars = r.stars;
    const res = (x) => ({ ok: true, ...r, audioSaved: false, home: !!meta.home, ...x });
    if (meta.lite) {
      if (meta.consent !== true) fail('consent_required', 403);
      const s = students[0];
      if (liteTwister(s.id, s.age, today()).id !== t.id) fail('not_today', 409);
      if (!clear || !stars) {
        note('pupil', `Али сказал скороговорку дня в Super Ayiq: ${clear ? 'не засчитана, можно повторить' : 'не расслышано'}`, `Ali Super Ayiq’da bugungi tez aytishni aytdi: ${clear ? 'o‘tmadi, qayta aytsa bo‘ladi' : 'eshitilmadi'}`);
        return res({ lite: { ok: true, recorded: false, retry: true } });
      }
      const was = S.daily ? S.daily.stars : 0, before = levelOf(s.points);
      if (S.daily && stars <= was) return res({ lite: { ok: true, recorded: false, already: true, stars: was } });
      const points = S.daily ? stars - was : 5 + stars;
      if (!S.daily) S.streak += 1;
      S.daily = { stars, points: 5 + stars };
      addPoints(s, points, 'dz', `Tez aytish ${stars}⭐`); markDz(s);
      const level = levelOf(s.points);
      S.notices.unshift({ id: ++seq, kind: 'dz', title: `+${points} ball`, body: `Ali: bugungi tez aytish ${'⭐'.repeat(stars)}`, data: {}, read_at: null, created_at: iso(now()) });
      note('pupil', `Али сдал скороговорку дня на ${stars}⭐: +${points} баллов. Видно у родителя в Super Ayiq и у учителя в профиле`, `Ali bugungi tez aytishni ${stars}⭐ bilan aytdi: +${points} ball. Ota-ona Super Ayiq’da, ustoz profilida ko‘radi`);
      return res({ lite: { ok: true, recorded: true, stars, points, bonus: 0, total: s.points, level, levelUp: level > before } });
    }
    const s = meta.studentId ? student(meta.studentId) : null;
    if (!s) return res({});
    if (!s.consent) fail('student_consent_missing', 403);
    const l = lessonNow();
    if (meta.home) {
      const hw = homework(s);
      if (meta.lessonKey !== l.key || l.status !== 'open') fail('homework_closed', 409);
      if (![...l.ids, ...l.homework].includes(t.id)) fail('not_in_homework', 409);
      if (homeBest(s.id, l.key, t.id)) fail('already_checked', 409);
      if (clear) {
        W.home.push({ sid: s.id, key: l.key, id: t.id, stars, at: now() });
        if (stars) { addPoints(s, 5 + stars, 'dz', `Uyda tez aytish ${stars}⭐`); markDz(s); }
      }
      const left = homework(s).left;
      note('pupil', clear ? `${s.firstName} сказал дома «${t.text}»: ${stars ? `${stars}⭐, +${5 + stars} баллов` : 'не засчитано, есть ещё попытки'}${hw.total && !left ? '. Домашка сделана' : ''}` : `${s.firstName} сказал дома «${t.text}»: не расслышано`,
        clear ? `${s.firstName} uyda «${t.text}» dedi: ${stars ? `${stars}⭐, +${5 + stars} ball` : 'o‘tmadi, yana urinish bor'}${hw.total && !left ? '. Uyga vazifa bajarildi' : ''}` : `${s.firstName} uyda «${t.text}» dedi: eshitilmadi`);
      return res({});
    }
    if (clear && !lessonRes(s.id, l.key, t.id)) {
      W.lesson.push({ sid: s.id, key: l.key, id: t.id, stars, words: r.words });
      addPoints(s, stars, 'lesson', `Darsda tez aytish ${stars}⭐`);
      note('teacher', `Урок: ${s.firstName} сказал «${t.text}» на ${stars}⭐`, `Dars: ${s.firstName} «${t.text}»ni ${stars}⭐ bilan aytdi`);
    }
    return res({});
  }

  // ---------- tez-aytish-teacher ----------
  function attend(s, present, auto) {
    const l = lessonNow(), k = `${s.id}|${l.key}`;
    if (!l.key) fail('no_lesson');
    if (present === false) { delete W.attendance[k]; note('teacher', `Учитель снял «Keldi» у ученика ${s.firstName}`, `Ustoz ${s.firstName}ning «Keldi» belgisini oldi`); return { ok: true, lessonKey: l.key, attended: false, sent: 0, recipients: 0 }; }
    const fresh = !W.attendance[k];
    if (!(auto && !fresh)) W.attendance[k] = 'keldi';
    if (fresh && !W.sent[`${k}|ball`]) { W.sent[`${k}|ball`] = 1; addPoints(s, 10, 'attend', 'Darsga keldi'); }
    const out = familyOnce(s, l.key, 'keldi', `✅ ${fullName(s)} darsga keldi.\n${group.name} · ${dateLabel(l.key)}, ${clockText()}`);
    if (fresh) note('teacher', `Учитель отметил «Keldi»: ${s.firstName}, +10 баллов${out.sent ? '. Родителю пришло сообщение' : ''}`, `Ustoz «Keldi» belgiladi: ${s.firstName}, +10 ball${out.sent ? '. Ota-onaga xabar keldi' : ''}`);
    return { ok: true, lessonKey: l.key, attended: true, ...out };
  }
  function lessonDone(s) {
    const l = lessonNow();
    if (l.status !== 'open' || l.ids.some((id) => !lessonRes(s.id, l.key, id))) return { ok: true, complete: false, sent: 0, recipients: 0 };
    const mine = l.ids.map((id) => lessonRes(s.id, l.key, id)), sum = total(mine, (r) => r.stars), kg = round1(KG.came + KG.said * l.ids.length + KG.star * sum);
    const hw = [...new Set([...l.homework, ...l.ids.filter((_, i) => mine[i].stars <= 1)])];
    const lines = l.ids.map((id, i) => { const bad = (mine[i].words || []).filter((w) => w.v === 'wrong' || w.v === 'missing').map((w) => w.d); return `${i + 1}. ${twister(id).text} — ${starsLabel(mine[i].stars)}${bad.length ? `\n    xato: ${bad.join(', ')}` : ''}`; });
    const text = `📘 ${fullName(s)} · ${dateLabel(l.key)} darsi\nGuruh: ${group.name}\n\n${lines.join('\n')}\n\nJami: ${sum} / ${l.ids.length * 3} ⭐\n💪 Massa: +${kgText(kg)} kg`
      + (hw.length ? `\n\n🏠 Uyga vazifa (keyingi darsgacha):\n${hw.map((id) => `• ${twister(id).text}`).join('\n')}\n\nUyda avval sekin, keyin tez, ovoz chiqarib ayting.` : '');
    const out = familyOnce(s, l.key, 'lesson', text, profileButton(s));
    if (out.sent) note('teacher', `Урок ${s.firstName} закончен: ${sum} из ${l.ids.length * 3}⭐. Родителю пришли итоги и домашка`, `${s.firstName}ning darsi tugadi: ${sum} / ${l.ids.length * 3}⭐. Ota-onaga natija va uyga vazifa keldi`);
    return { ok: true, complete: true, mass: kg, ...out };
  }
  function teacherState() {
    const l = lessonNow(), ws = weekStart(today());
    return { ok: true, role: 'teacher', status: 'active', name: 'Zarina Yusupova', sttReady: true, today: today(), now: iso(now()), classSize: CLASS_SIZE, modules: MODULES, teachers: null,
      groups: [{ id: group.id, name: group.name, days: group.days, teacherId: IDS.teacher, teacherName: null, mine: true, lesson: l,
        weeks: { thisStart: ws, thisModule: W.weeks[ws] || null, nextStart: addDays(ws, 7), nextModule: W.weeks[addDays(ws, 7)] || null },
        students: students.filter((s) => s.active).map((s) => ({ id: s.id, firstName: s.firstName, lastName: s.lastName, age: s.age, parentPhone: s.parentPhone, consent: s.consent,
          attended: W.attendance[`${s.id}|${l.key}`] || null, family: linkOf(s.id).family.length, praised: !!W.praised[`${s.id}|${l.key}`],
          done: l.ids.filter((id) => lessonRes(s.id, l.key, id)).map((id) => ({ id, stars: lessonRes(s.id, l.key, id).stars })) })) }] };
  }
  function report() {
    const t = today(), ws = weekStart(t), weeks = Array.from({ length: 6 }, (_, i) => addDays(ws, -7 * (5 - i))), l = lessonNow();
    const all = (s) => [...W.past[s.id].map((p) => ({ key: p.key, stars: p.stars })), ...(W.lesson.some((r) => r.sid === s.id) ? [{ key: l.key, stars: total(W.lesson.filter((r) => r.sid === s.id), (r) => r.stars) }] : [])];
    const live = students.filter((s) => s.active), rs = W.lesson.filter((r) => weekStart(r.key) === ws), hard = new Map();
    for (const r of rs) { const x = hard.get(r.id) || { id: r.id, errors: 0, stars: 0, n: 0 }; x.errors += (r.words || []).filter((w) => w.v === 'wrong').length; x.stars += r.stars; x.n += 1; hard.set(r.id, x); }
    return { ok: true, groupId: group.id, today: t, current: l.key, weeks,
      students: live.map((s) => ({ id: s.id, missed: { count: 0, dates: [] }, sounds: W.lesson.some((r) => r.sid === s.id && !r.stars) ? [{ s: 'gʻ', n: 1 }] : [],
        weeks: weeks.map((w) => { const x = all(s).filter((r) => weekStart(r.key) === w); return { start: w, stars: total(x, (r) => r.stars), max: x.length * 12, lessons: x.length, done: x.length }; }) })),
      summary: { weekStart: ws, lessons: l.key ? [{ key: l.key, finished: live.filter((s) => l.ids.length && l.ids.every((id) => lessonRes(s.id, l.key, id))).length, started: new Set(rs.map((r) => r.sid)).size, students: live.length }] : [],
        avgStars: rs.length ? round1(total(rs, (r) => r.stars) / rs.length) : null, hardest: [...hard.values()].filter((x) => x.errors).map((x) => ({ id: x.id, errors: x.errors, avg: round1(x.stars / x.n) })) } };
  }
  function teacherApi(action, b) {
    if (action === 'state') return teacherState();
    if (action === 'request') return { ok: true, status: 'active' };
    if (action === 'report') return report();
    if (action === 'week') {
      if (b.moduleId && !MODULES.some((m) => m.id === b.moduleId)) fail('bad_module');
      if (b.moduleId) W.weeks[b.weekStart] = b.moduleId; else delete W.weeks[b.weekStart];
      const m = MODULES.find((x) => x.id === b.moduleId);
      note('teacher', m ? `Учитель выбрал модуль «${m.title}» на неделю` : 'Учитель убрал модуль недели', m ? `Ustoz haftaga «${m.title}» modulini tanladi` : 'Ustoz hafta modulini olib tashladi');
      return { ok: true, weekStart: b.weekStart, moduleId: b.moduleId || null };
    }
    if (action === 'open') { const l = lessonNow(); if (!l.next) fail('days_required'); W.early.push(l.next); note('teacher', 'Учитель открыл следующий урок раньше: прежняя домашка закрылась', 'Ustoz keyingi darsni oldinroq ochdi: avvalgi uyga vazifa yopildi'); return { ok: true, lessonDate: l.next }; }
    if (action === 'group') {
      if (b.archive || !b.id) fail('sandbox_only');
      const name = String(b.name || '').trim(), days = [...new Set((b.days || []).map(Number).filter((d) => d >= 1 && d <= 7))].sort();
      if (!name) fail('name_required'); if (!days.length) fail('days_required');
      Object.assign(group, { name, days });
      return { ok: true, id: group.id };
    }
    if (action === 'student') {
      if (b.id && b.remove) { if (b.id === IDS.ali) fail('sandbox_only'); student(b.id).active = false; return { ok: true, id: b.id, removed: true }; }
      const firstName = String(b.firstName || '').trim();
      if (!firstName) fail('first_name_required');
      if (b.age != null && b.age !== '' && !(b.age >= 3 && b.age <= 18)) fail('bad_age');
      const row = { firstName, lastName: String(b.lastName || '').trim(), age: b.age || null, parentPhone: b.parentPhone || null, consent: b.consent === true };
      if (b.id) { Object.assign(student(b.id), row); return { ok: true, id: b.id }; }
      const s = { id: `a0000000-0000-4000-8000-${String(1000 + ++seq).padStart(12, '0')}`, active: true, parent: '', dz: '0000000000000', points: 10, status: 'student', ...row };
      students.push(s); W.past[s.id] = []; W.look[s.id] = { figure: 'm', figureSet: false, color: 'moviy' };
      note('teacher', `Учитель добавил ученика: ${firstName}`, `Ustoz yangi o‘quvchi qo‘shdi: ${firstName}`);
      return { ok: true, id: s.id };
    }
    const s = ['link', 'unlink', 'attend', 'praise', 'lesson-done'].includes(action) ? student(b.studentId) : fail('not_found', 404);
    if (action === 'link') { const k = linkOf(s.id); if (b.rotate) k.code = Math.random().toString(36).slice(2, 14).padEnd(12, 'y'); return { ok: true, studentId: s.id, url: `https://t.me/kidscast_bot?start=${k.code}`, family: k.family, botReady: true }; }
    if (action === 'unlink') { const k = linkOf(s.id), n = k.family.length; k.family = k.family.filter((f) => f.telegramId !== b.telegramId); if (k.family.length === n) fail('family_not_found', 404); return { ok: true, family: k.family }; }
    if (action === 'attend') return attend(s, b.present, b.auto === true);
    if (action === 'lesson-done') return lessonDone(s);
    const l = lessonNow(), k = `${s.id}|${l.key}`; // praise
    if (!l.key) fail('no_lesson');
    if (W.praised[k]) return { ok: true, lessonKey: l.key, already: true, sent: 0, recipients: 0 };
    W.praised[k] = 1; addPoints(s, 5, 'praise', 'Barakalla');
    const out = familyOnce(s, l.key, 'praise', `👏 Barakalla, ${fullName(s)}!\n${group.name} · ${dateLabel(l.key)} darsida oʻqituvchi seni maqtadi.\n\n💪 Kurashchi +${KG.praise} kg oldi.`, profileButton(s));
    note('teacher', `Учитель похвалил: ${s.firstName}, +5 баллов и +1 кг${out.sent ? '. Родителю пришло сообщение' : ''}`, `Ustoz maqtadi: ${s.firstName}, +5 ball va +1 kg${out.sent ? '. Ota-onaga xabar keldi' : ''}`);
    return { ok: true, lessonKey: l.key, kg: KG.praise, ...out };
  }

  // ---------- tez-aytish-profile ----------
  function profileApi(action, b, viewer) {
    const t = today(), season = `${t.slice(0, 7)}-01`, staff = viewer === 'teacher';
    if (action === 'me') return { ok: true, role: staff ? 'teacher' : 'none', via: staff ? 'kids' : 'family', season, today: t, titles: TITLES, kids: staff ? [] : [brief(students[0])] };
    if (action === 'group') return { ok: true, groupId: group.id, season, today: t, titles: TITLES, students: students.filter((s) => s.active).map((s) => { const h = homework(s); return { ...brief(s), homework: { state: h.state, left: h.left, total: h.total } }; }) };
    const s = student(b.studentId);
    if (action === 'seen') { W.seen[`${viewer}|${s.id}`] = Number(b.kg); return { ok: true }; }
    if (action === 'set') {
      const look = W.look[s.id];
      if (b.figure === 'm' || b.figure === 'f') Object.assign(look, { figure: b.figure, figureSet: true });
      if (COLORS.includes(b.color)) look.color = b.color;
      return { ok: true, ...look };
    }
    const hw = homework(s), label = hw.due ? dayLabel(hw.due) : null;
    if (action === 'homework') return { ok: true, staff, today: t, studentId: s.id, name: fullName(s), firstName: s.firstName, group: group.name, state: hw.state, lessonKey: hw.key, lessonLabel: hw.key ? dayLabel(hw.key) : null, due: hw.due, dueLabel: label, missed: hw.missed, total: hw.total, left: hw.left,
      twisters: hw.ids.map((id) => ({ id, extra: false, lessonStars: lessonRes(s.id, hw.key, id)?.stars ?? null, stars: homeBest(s.id, hw.key, id)?.stars ?? null, done: !!homeBest(s.id, hw.key, id) })), kg: { said: KG.home, star: KG.homeStar, whole: KG.homeAll } };
    if (action !== 'get') fail('not_found', 404);
    const m = mass(s), at = b.lessonKey || null, lesson = at ? m.lessons.find((l) => l.key === at) : null, home = at && m.home && m.home.key === at ? m.home : null;
    const end = addDays(addDays(season, 32).slice(0, 8) + '01', -1), ws = weekStart(t);
    const rows = students.filter((x) => x.active).map((x) => { const mm = mass(x); return { id: x.id, name: x.firstName, stars: total(mm.lessons.filter((l) => l.key >= ws), (l) => l.stars) + (mm.home ? mm.home.stars : 0) }; }).sort((x, y) => y.stars - x.stars || x.name.localeCompare(y.name));
    const seen = W.seen[`${viewer}|${s.id}`];
    return { ok: true, staff, today: t, student: brief(s), season: { start: season, end, daysLeft: Math.round((Date.parse(end) - Date.parse(t)) / DAY) }, kg: m.kg, startKg: KG.start, stars: m.stars, titles: TITLES, colors: COLORS,
      seenKg: seen === undefined ? null : seen,
      lesson: lesson ? { key: lesson.key, kg: lesson.kg, before: round1(m.kg - lesson.kg), said: lesson.said, stars: lesson.stars } : null, home: home ? { ...home, before: round1(m.kg - home.kg) } : null,
      homework: { state: hw.state, left: hw.left, total: hw.total, due: hw.due, dueLabel: label, missed: hw.missed },
      badges: BADGES.map((x) => ({ ...x, got: m.badges[x.kind] ? 1 : 0, day: m.badges[x.kind] || null, kg: m.badges[x.kind] ? KG.badge : 0 })), streak: 0,
      week: { from: ws, top: rows.filter((r) => r.stars > 0).slice(0, 3), all: rows }, history: m.history, medals: [] };
  }

  // ---------- sik-lite: приложение Super Ayiq у родителя ----------
  function ayiqApi(action, b) {
    const ali = students[0], unread = () => S.notices.filter((n) => !n.read_at).length;
    switch (action) {
      case 'state': return { ok: true, me: { id: 1, name: 'Dilnoza Valiyeva', first: 'Dilnoza', phone: true }, role: null, children: [childView()], bookings: [], referral: { code: 'NAMUNA', link: 'https://t.me/SuperIntellektBot?start=r_NAMUNA', invited: 2, paid: 1, coins: 500, friend_discount: 20000 },
        money: { balance: S.balance }, unread: unread(), pending: S.pending, card: { number: '0000 0000 0000 0000', holder: 'NAMUNA' }, price: 99000, center: { address: 'Farg‘ona (namuna manzil)', landmark: '', map_url: '' }, prices: { price: 99000, course_price: 600000 },
        bot: 'SuperIntellektBot', levels: LEVELS, level_names: LEVEL_NAMES, coin_som: 100, discount_max_pct: 10, month_cap: 60000, now: iso(now()) };
      case 'notices': return { ok: true, notices: S.notices, unread: unread() };
      case 'notices_read': S.notices.forEach((n) => { n.read_at = n.read_at || iso(now()); }); return { ok: true, unread: 0 };
      case 'money': return { ok: true, balance: S.balance, lines: S.lines, pending: S.pending };
      case 'history': return { ok: true, items: S.history };
      case 'rating': return { ok: true, ...rating() };
      case 'bear_name': S.bear = String(b.name || '').trim().slice(0, 20) || S.bear; note('parent', `Мишку назвали «${S.bear}»`, `Ayiqchaga «${S.bear}» deb nom berildi`); return { ok: true, bear: S.bear };
      case 'slots': return { ok: true, slots: [] };
      case 'pay_cash': case 'pay_check': {
        const cash = action === 'pay_cash', amount = Number(b.amount) || 600000;
        if (!cash && !String(b.image || '').startsWith('data:image/')) fail('image');
        S.pending.push({ id: `p${++seq}`, purpose: 'course', method: cash ? 'cash' : 'card', amount, created_at: iso(now()) });
        note('parent', `Родитель сообщил об оплате: ${amount} сум, ${cash ? 'наличные' : 'карта'}. В жизни её подтверждаешь ты`, `Ota-ona to‘lov haqida yozdi: ${amount} so‘m, ${cash ? 'naqd' : 'karta'}. Hayotda uni siz tasdiqlaysiz`);
        return { ok: true, payment: { id: S.pending.at(-1).id, method: cash ? 'cash' : 'card', status: 'pending' } };
      }
      case 'pay_cancel': S.pending = S.pending.filter((x) => x.id !== b.id); return { ok: true, cancelled: true };
      case 'coins_to_money': {
        const n = Number(b.coins);
        if (!(n > 0) || n > S.coins) fail('balance'); if (n * 100 > 60000) fail('cap');
        S.coins -= n; S.balance += n * 100; S.lines.unshift({ kind: 'coins', amount: n * 100, note: 'Tangalardan', at: iso(now()), receipt: null });
        note('parent', `Родитель перевёл ${n} монет на баланс: +${n * 100} сум`, `Ota-ona ${n} tangani balansga o‘tkazdi: +${n * 100} so‘m`);
        return { ok: true, balance: S.balance };
      }
      case 'contact': return { ok: true, phone: true };
      case 'redeem': return fail('code');
      case 'onboard': return fail('sandbox_only');
      default: return fail(ali ? 'forbidden' : 'action', 403);
    }
  }

  // ---------- sik-teacher: профиль учителя ----------
  const U = (() => {
    const row = (id, kind, child, base, amount, at, paid, text) => ({ id, kind, child, base, pct: base ? 20 : 0, amount, note: text || '', at, paid });
    return {
      rows: [row('r3', 'month', 'Ali Valiyev', 600000, 120000, iso(t0 - 3 * DAY), false), row('r2', 'paid', 'Madina Karimova', 300000, 60000, iso(t0 - 5 * DAY), false), row('r1', 'month', 'Ali Valiyev', 480000, 96000, iso(t0 - 33 * DAY), true)],
      payouts: [{ id: 'p1', amount: 96000, at: iso(t0 - 22 * DAY), note: 'Naqd berildi' }], invites: [],
      lessons: [{ id: 'l1', starts_at: iso(t0 + 20 * 60000), duration_min: 60, seats: 8, title: 'Kamera oldida birinchi qadam', teacher_id: IDS.teacher, status: 'open', booked: 2, paid: 2, came: 0 }],
      bookings: [['NMN01', 'Sevara', 7, 'Kamola'], ['NMN02', 'Bekzod', 9, 'Malika']].map(([code, child, age, parent], i) => ({ code, child, age, status: 'paid', parent, phone: `+998 90 000 00 1${i}`, report: null, want_main: false })),
      free: [{ id: 'a0000000-0000-4000-8000-000000000021', name: 'Laylo Ergasheva', age: 8, status: 'new', parent: 'Shahnoza', at: iso(t0 - DAY) }],
      fees: { [IDS.ali]: [{ amount: 600000, covered: 600000, mine: 120000, wait: 0, at: iso(t0 - 3 * DAY) }], [IDS.madina]: [{ amount: 600000, covered: 300000, mine: 60000, wait: 60000, at: iso(t0 - 5 * DAY) }] },
    };
  })();
  function ustozApi(action, b) {
    const list = students.filter((s) => s.active), nowIso = iso(now());
    const view = (s) => ({ id: s.id, name: fullName(s), age: s.age, status: s.status, since: iso(t0 - 40 * DAY), parent: s.parent, phone: s.parentPhone || '', fee: (U.fees[s.id] || [])[0] || null, dz7: s.dz.slice(-6).split('1').length - 1 + (S.extra[s.id] ? 1 : 0), dz_today: !!S.extra[s.id] });
    const pending = list.filter((s) => (U.fees[s.id] || [])[0]?.wait > 0).map((s) => { const f = U.fees[s.id][0]; return { child: fullName(s), amount: f.amount, covered: f.covered, wait: f.wait, at: f.at }; });
    const money = () => ({ balance: total(U.rows.filter((r) => !r.paid), (r) => r.amount), month: total(U.rows.filter((r) => dayKey(Date.parse(r.at)).slice(0, 7) === today().slice(0, 7)), (r) => r.amount), pending: total(pending, (x) => x.wait), paid: total(U.payouts, (x) => x.amount) });
    switch (action) {
      case 'state': return { ok: true, me: { id: IDS.teacher, name: 'Zarina Yusupova', role: 'teacher' }, pct: 20, money: money(), students: list.map(view), lessons: U.lessons, waiting: [], invites: U.invites, from: 'teacher_bot', bot: 'superayiqustoz_bot', teacher_bot: 'superayiqustoz_bot', parents_bot: 'SuperIntellektBot', now: nowIso };
      case 'income': return { ok: true, money: money(), pct: 20, rows: U.rows, pending, payouts: U.payouts };
      case 'student': {
        const s = list.find((x) => x.id === b.id) || fail('child'), dz = s.dz + (S.extra[s.id] ? '1' : '0');
        return { ok: true, student: { ...view(s), points: s.points, how: 'legacy' }, months: U.fees[s.id] || [], dz: dz.split('').map((c, i) => (c === '1' ? dayKey(now() - (dz.length - 1 - i) * DAY) : '')).filter(Boolean), today: today(), legacy: null };
      }
      case 'free_kids': { const q = String(b.q || '').toLowerCase(), kids = U.free.filter((k) => !q || k.name.toLowerCase().includes(q)); return { ok: true, kids, total: kids.length }; }
      case 'take_kid': {
        const k = U.free.find((x) => x.id === b.child) || fail('child'), [firstName, ...rest] = k.name.split(' ');
        U.free = U.free.filter((x) => x !== k);
        students.push({ id: k.id, firstName, lastName: rest.join(' '), age: k.age, parentPhone: '+998900000004', consent: true, active: true, parent: k.parent, dz: '0000000000000', points: 10, status: 'student' });
        W.past[k.id] = []; W.look[k.id] = { figure: 'f', figureSet: false, color: 'oltin' };
        note('teacher', `Учитель взял ученика: ${k.name}`, `Ustoz o‘quvchi oldi: ${k.name}`);
        return { ok: true, child: k.id, teacher_id: IDS.teacher };
      }
      case 'invite_kid': {
        const name = String(b.name || '').trim(), age = Number(b.age);
        if (name.length < 2) fail('name'); if (!(age >= 3 && age <= 18)) fail('age');
        const code = String(100000 + ++seq), inv = { code, link: `https://t.me/SuperIntellektBot?start=f_${code}`, legacy: null, names: name, at: nowIso, until: iso(now() + 14 * DAY), used: false, used_at: null };
        U.invites.unshift(inv);
        return { ok: true, code, link: inv.link, name, age, until: inv.until };
      }
      case 'lessons': return { ok: true, lessons: U.lessons, teachers: [] };
      case 'lesson': return { ok: true, lesson: U.lessons.find((l) => l.id === b.id) || fail('lesson'), can_mark: true, bookings: U.bookings };
      case 'attend': case 'report': {
        const k = U.bookings.find((x) => x.code === b.code) || fail('status'), r = b.ratings || {};
        if (action === 'attend') k.status = b.present ? 'attended' : 'no_show';
        else { if (![r.nutq, r.kamera, r.matematika].every((n) => Number.isInteger(n) && n >= 1 && n <= 5)) fail('ratings'); k.status = 'attended'; k.report = { ratings: r, comment: b.comment || '', at: nowIso }; }
        U.lessons[0].came = U.bookings.filter((x) => x.status === 'attended').length;
        note('teacher', `Пробный урок: ${k.child}, ${k.report && action === 'report' ? 'отчёт записан' : b.present ? 'пришёл' : 'не пришёл'}`, `Sinov darsi: ${k.child}, ${k.report && action === 'report' ? 'hisobot yozildi' : b.present ? 'keldi' : 'kelmadi'}`);
        return { ok: true, status: k.status, report: k.report };
      }
      default: return fail('forbidden', 403);
    }
  }

  // ---------- вход: запрос страницы из телефона ----------
  const READS = new Set(['session', 'mic-check', 'state', 'report', 'link', 'me', 'group', 'get', 'homework', 'notices', 'money', 'history', 'rating', 'slots', 'income', 'student', 'free_kids', 'lessons', 'lesson']);
  // phone — чей телефон (parent, pupil, teacher); app — открытая страница: kc (профиль и домашка), lite, trainer, ayiq, ustoz
  function handle(url, body, phone, app) {
    const m = /\/functions\/v1\/([a-z-]+)\/(?:api\/)?([a-z_-]+)/.exec(url);
    try {
      if (!m) fail('not_found', 404);
      const [, fn, action] = m, b = body || {}, viewer = phone === 'teacher' ? 'teacher' : 'family';
      const out = fn === 'tez-aytish-api' ? (action === 'session' ? session(b, app) : action === 'check' ? check(b) : { ok: true })
        : fn === 'tez-aytish-teacher' ? (phone === 'teacher' ? teacherApi(action, b) : action === 'state' ? { ok: true, role: 'none', status: null, name: '', sttReady: true, today: today(), modules: MODULES } : fail('not_a_teacher', 403))
          : fn === 'tez-aytish-profile' ? profileApi(action, b, viewer)
            : fn === 'sik-lite' ? ayiqApi(action, b) : fn === 'sik-teacher' ? ustozApi(action, b) : fail('not_found', 404);
      const reads = fn === 'tez-aytish-teacher' ? ['state', 'report', 'link', 'request'].includes(action) : fn === 'tez-aytish-profile' ? action !== 'set' : READS.has(action);
      const res = { status: 200, body: copy(out) };
      if (!reads) changed({ phone, app });
      return res;
    } catch (e) {
      if (!(e instanceof Fail)) console.error('sandbox', e);
      return { status: e.status || 500, body: { ok: false, error: e.code || 'sandbox' } };
    }
  }

  // ---------- кнопки над телефонами и чат бота ----------
  const consent = `👋 Assalomu alaykum!\nSiz oʻquvchi bilan bogʻlandingiz: Ali Valiyev (guruh: ${group.name}).\n\nDarsda «Tez aytish» trenajyori bolaning ovozini tekshirish uchun VoiceLab xizmatiga yuboradi. Ovoz u yerda tekshiruvdan keyin darhol oʻchiriladi, bizda faqat natija saqlanadi.\n\nShu botga keladi:\n• farzandingiz darsga kelgani haqida xabar;\n• dars natijasi va uyga vazifa.\n\n«Tushunarli» tugmasini bosing.`;
  function command(text) {
    W.chat.push({ id: ++seq, from: 'me', at: now(), text });
    const s = students[0], linked = linkOf(s.id).family.length > 0;
    if (!linked) botSay('Assalomu alaykum! 👋\nBu bot YBA «Tez aytish» darslariga qatnashadigan oʻquvchilar va ularning ota-onalari uchun.\n\nUlanish uchun oʻqituvchingizdan farzandingizning shaxsiy havolasini soʻrang va uni oching.');
    else botSay(`${/^\/start/.test(text) ? 'Assalomu alaykum! 👋\n' : ''}Bogʻlangan farzandlar:\n• ${fullName(s)} — ${group.name}\n\nDars xabarlari shu yerga keladi. Yana bir farzandni ulash uchun uning havolasini oching.`, profileButton(s));
    changed({ phone: 'parent', app: 'chat' });
  }
  // вечернее напоминание бота (cron homework в tez-aytish-profile): только если домашка не сделана
  function remind() {
    const s = students[0], hw = homework(s);
    if (hw.state !== 'open') return false;
    const left = hw.ids.filter((id) => !homeBest(s.id, hw.key, id));
    botSay(`🏠 ${fullName(s)}ning uyga vazifasi hali bajarilmagan.\nErtaga dars: ${dayLabel(hw.due)}.\n\nQolgan tez aytishlar (${left.length} ta):\n${left.map((id) => `• ${twister(id).text}`).join('\n')}\n\nPastdagi tugmani bosing: bola uyda aytadi, tekshiruv shu yerda boʻladi. Har bir tez aytish uchun kurashchi massa oladi.`, profileButton(s));
    note('bot', 'Бот напомнил родителю о домашке. В жизни это приходит вечером накануне урока', 'Bot ota-onaga uyga vazifani eslatdi. Hayotda bu darsdan oldingi kechqurun keladi');
    changed({ phone: 'bot', app: '' });
    return true;
  }

  // ---------- начальное состояние ----------
  botSay(consent);
  botSay('✅ Rahmat! Endi Ali Valiyev haqidagi dars xabarlari shu yerga keladi.\n\n💪 Profilda farzandingizning kurashchi qahramoni bor: u har bir darsdan keyin kuchayib boradi.\n\nBogʻlangan farzandlar: /farzandlarim', profileButton(students[0]));
  W.chat.forEach((m, i) => { m.at = t0 - 40 * DAY + i * 60000; });
  if (scenario === 'after') {
    const ali = students[0], l = lessonNow();
    attend(ali, true, false);
    l.ids.forEach((id, i) => { const stars = [3, 2, 1, 3][i]; W.lesson.push({ sid: ali.id, key: l.key, id, stars, words: verdict(twister(id), String(stars)).words }); addPoints(ali, stars, 'lesson', `Darsda tez aytish ${stars}⭐`); });
    lessonDone(ali);
  }
  for (const v of ['family', 'teacher']) W.seen[`${v}|${IDS.ali}`] = mass(students[0]).kg;
  W.log = [];

  return { state: W, students, handle, command, remind, setChoice: (c) => { W.choice = c; }, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, view: { lessonNow, homework: () => homework(students[0]), points: () => students[0].points, kg: () => mass(students[0]).kg, daily: () => S.daily } };
}
