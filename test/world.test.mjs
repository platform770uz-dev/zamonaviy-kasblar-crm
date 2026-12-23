// Проверка песочницы «Тест» без браузера: node test/world.test.mjs
import assert from 'node:assert/strict';
import { createWorld, IDS } from './world.js';
const F = 'https://x.supabase.co/functions/v1/';
const at = (d) => () => Date.parse(d);
const quiet = console.error; console.error = (...a) => { quiet(...a); throw new Error('sandbox error'); };
function run(name, clock) {
  const w = createWorld('after', clock);
  let changes = 0; w.onChange(() => changes++);
  const call = (path, body, phone, app = '') => { const r = w.handle(F + path, body, phone, app); return r; };
  const ok = (...a) => { const r = call(...a); assert.equal(r.status, 200, `${a[0]}: ${JSON.stringify(r.body)}`); return r.body; };
  // после урока: у Али домашка — последняя скороговорка модуля и та, что на 1 звезду
  let hw = ok('tez-aytish-profile/homework', { studentId: IDS.ali }, 'pupil');
  assert.equal(hw.state, 'open'); assert.deepEqual(hw.twisters.map((t) => t.id), [8, 16]);
  assert.equal(w.state.chat.filter((m) => /darsi\n/.test(m.text)).length, 1);
  const p0 = w.view.points(), kg0 = w.view.kg();
  const say = (id, x) => call('tez-aytish-api/check', { twisterId: id, stage: 'tez', consent: true, ...x }, 'pupil');
  w.setChoice('0'); assert.equal(say(16, { home: true, studentId: IDS.ali, lessonKey: hw.lessonKey }).body.stars, 0);
  assert.equal(w.view.points(), p0); // не засчитано — баллов нет, но можно повторить
  w.setChoice('x'); assert.equal(say(16, { home: true, studentId: IDS.ali, lessonKey: hw.lessonKey }).body.status, 'NoMatch');
  w.setChoice('3'); assert.equal(say(16, { home: true, studentId: IDS.ali, lessonKey: hw.lessonKey }).body.stars, 3);
  assert.equal(w.view.points(), p0 + 8);
  assert.equal(say(16, { home: true, studentId: IDS.ali, lessonKey: hw.lessonKey }).body.error, 'already_checked');
  assert.equal(say(3, { home: true, studentId: IDS.ali, lessonKey: hw.lessonKey }).body.error, 'not_in_homework');
  w.setChoice('2'); say(8, { home: true, studentId: IDS.ali, lessonKey: hw.lessonKey });
  hw = ok('tez-aytish-profile/homework', { studentId: IDS.ali }, 'pupil'); assert.equal(hw.state, 'done');
  assert.ok(w.view.kg() > kg0); assert.equal(w.remind(), false);
  // то же видят родитель и учитель
  assert.equal(ok('sik-lite/api/state', {}, 'parent').children[0].points, p0 + 15);
  assert.equal(ok('sik-teacher/api/student', { id: IDS.ali }, 'teacher').student.points, p0 + 15);
  assert.equal(ok('sik-teacher/api/state', {}, 'teacher').students[0].dz_today, true);
  // скороговорка дня в Super Ayiq
  const lite = ok('tez-aytish-api/session', { child: IDS.ali }, 'pupil', 'lite').lite;
  assert.equal(say(lite.twisterId, { lite: true, child: IDS.ali, consent: false }).status, 403);
  w.setChoice('2'); let r = say(lite.twisterId, { lite: true, child: IDS.ali }).body.lite; assert.equal(r.points, 7);
  w.setChoice('3'); r = say(lite.twisterId, { lite: true, child: IDS.ali }).body.lite; assert.equal(r.points, 1);
  assert.equal(ok('sik-lite/api/notices', {}, 'parent').unread, 2);
  // урок Мадины: «Keldi», четыре скороговорки, похвала; родителю Али чужое не приходит
  const chat = w.state.chat.length, st = ok('tez-aytish-teacher/state', {}, 'teacher'), l = st.groups[0].lesson;
  ok('tez-aytish-teacher/attend', { studentId: IDS.madina, present: true }, 'teacher');
  w.setChoice('0'); for (const id of l.ids) ok('tez-aytish-api/check', { twisterId: id, stage: 'tez', studentId: IDS.madina, lessonKey: l.key, consent: true }, 'teacher');
  assert.equal(ok('tez-aytish-teacher/lesson-done', { studentId: IDS.madina }, 'teacher').complete, true);
  assert.equal(w.state.chat.length, chat);
  ok('tez-aytish-teacher/praise', { studentId: IDS.ali }, 'teacher'); assert.equal(w.state.chat.length, chat + 1);
  assert.equal(ok('tez-aytish-teacher/praise', { studentId: IDS.ali }, 'teacher').already, true); assert.equal(w.state.chat.length, chat + 1);
  // чужая роль и неизвестные адреса — отказ
  assert.equal(call('tez-aytish-teacher/attend', { studentId: IDS.ali }, 'pupil').status, 403);
  assert.equal(call('sik-lite/api/pay_decide', {}, 'parent').status, 403);
  assert.equal(call('b2b-bot/api/me', {}, 'parent').status, 404);
  for (const a of ['get', 'me', 'group', 'seen', 'set']) ok(`tez-aytish-profile/${a}`, { studentId: IDS.ali, groupId: IDS.group, lessonKey: l.key, kg: 40 }, 'teacher');
  for (const a of ['money', 'history', 'rating', 'notices_read', 'slots']) ok(`sik-lite/api/${a}`, {}, 'parent');
  for (const a of ['income', 'lessons', 'free_kids']) ok(`sik-teacher/api/${a}`, {}, 'teacher');
  ok('sik-teacher/api/attend', { code: 'NMN01', present: true }, 'teacher'); ok('tez-aytish-teacher/report', { groupId: IDS.group }, 'teacher');
  ok('tez-aytish-teacher/open', { groupId: IDS.group }, 'teacher'); ok('tez-aytish-teacher/week', { groupId: IDS.group, weekStart: st.groups[0].weeks.nextStart, moduleId: 'q' }, 'teacher');
  w.command('/farzandlarim'); assert.ok(changes > 10);
  // до урока: домашка ждёт урока (после 18:00 — открыта целиком, как у бота)
  const b = createWorld('before', clock), h = b.view.homework(), late = Number(new Date(clock() + 5 * 3600000).toISOString().slice(11, 13)) >= 18;
  assert.equal(h.state, late ? 'open' : 'waiting'); assert.equal(h.total, late ? 5 : 0);
  console.log('ok', name);
}
run('среда днём', at('2026-12-23T09:00:00Z')); run('вечер', at('2026-12-26T15:00:00Z')); run('1 января', at('2027-01-01T08:00:00Z')); run('воскресенье', at('2027-02-28T03:00:00Z')); run('сейчас', () => Date.now());
