// Телефон раздела «Тест» (с 2026-12-23). Страница-заглушка в test/<приложение>/ грузит настоящую страницу бота с
// GitHub Pages (yba-public-miniapp) — ту же, что открывают родители, ученики и учителя, — и подставляет ей вокруг
// песочницу: вместо Telegram, серверов, памяти браузера и микрофона отвечает раздел «Тест» (app.js + world.js).
// Фрейм открыт с sandbox без allow-same-origin, поэтому до входа в CRM странице не дотянуться, а сеть для запросов
// закрыта CSP (connect-src): ни один запрос не уйдёт на настоящие функции.
(function () {
  'use strict';
  var page = document.currentScript.getAttribute('data-page'); // например, tez-aytish/
  var LIVE = 'https://platform770uz-dev.github.io/yba-public-miniapp/' + page;
  if (window.parent === window) { location.replace('https://crm.superayiq.uz/'); return; }
  var up = function (m) { m.sandbox = 1; window.parent.postMessage(m, '*'); };
  var app = page === 'sik-lite/' ? 'ayiq' : page === 'sik-lite/ustoz/' ? 'ustoz' : /[?&]lite\b/.test(location.search) ? 'lite' : /[?&]kc\b/.test(location.search) ? 'kc' : 'trainer';

  // память страницы: у фрейма своей нет, поэтому живёт в window.name (переживает переходы внутри телефона)
  var kept = {};
  try { kept = JSON.parse(window.name) || {}; } catch (e) { kept = {}; }
  if (!kept.ls) kept = { ls: {}, path: [] };
  var save = function () { window.name = JSON.stringify(kept); };
  function box(data, write) {
    return { getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; }, setItem: function (k, v) { data[k] = String(v); if (write) save(); },
      removeItem: function (k) { delete data[k]; if (write) save(); }, clear: function () { Object.keys(data).forEach(function (k) { delete data[k]; }); if (write) save(); },
      key: function (i) { return Object.keys(data)[i] || null; }, get length() { return Object.keys(data).length; } };
  }
  var ls = box(kept.ls, true), ss = box({}, false);
  Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return ls; } });
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get: function () { return ss; } });

  // ---------- запросы страницы: отвечает песочница ----------
  var realFetch = window.fetch.bind(window), waiting = {}, n = 0;
  function ask(m) { return new Promise(function (ok) { var id = ++n; waiting[id] = ok; m.id = id; up(m); }); }
  window.fetch = function (url, opts) {
    var o = opts || {}, body = o.body;
    if (typeof FormData !== 'undefined' && body instanceof FormData) { try { body = JSON.parse(body.get('meta') || '{}'); } catch (e) { body = {}; } }
    else { try { body = body ? JSON.parse(body) : {}; } catch (e) { body = {}; } }
    return ask({ type: 'fetch', url: String(url && url.url || url), body: body, app: app }).then(function (r) {
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    });
  };
  try { navigator.sendBeacon = function () { return true; }; } catch (e) { /* не нужен */ }

  // ---------- Telegram ----------
  var back = [], user = { id: 1, first_name: 'Ali' };
  var link = function (url) { up({ type: 'link', url: String(url) }); };
  var nothing = function () {};
  var tg = {
    initData: 'sandbox', initDataUnsafe: { user: user }, version: '8.0', platform: 'android', colorScheme: 'light', themeParams: {}, isExpanded: true, viewportHeight: 640, viewportStableHeight: 640,
    isVersionAtLeast: function () { return true; }, openTelegramLink: link, openLink: link, close: function () { up({ type: 'close' }); },
    BackButton: { isVisible: false, show: function () { this.isVisible = true; up({ type: 'back', on: true }); return this; }, hide: function () { this.isVisible = false; up({ type: 'back', on: false }); return this; },
      onClick: function (fn) { back.push(fn); return this; }, offClick: function (fn) { back = back.filter(function (x) { return x !== fn; }); return this; } },
    HapticFeedback: { impactOccurred: nothing, notificationOccurred: nothing, selectionChanged: nothing },
    MainButton: { show: nothing, hide: nothing, setText: nothing, onClick: nothing, offClick: nothing },
    requestContact: function (cb) { cb(true, { response: 'sandbox' }); },
    showAlert: function (text, cb) { dialog(text, false, cb); }, showConfirm: function (text, cb) { dialog(text, true, cb); },
  };
  window.Telegram = { WebApp: window.Proxy ? new Proxy(tg, { get: function (t, k) { return k in t ? t[k] : typeof k === 'string' ? nothing : undefined; } }) : tg };
  window.open = function (url) { link(url); return null; };
  function dialog(text, ask2, cb) {
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:#0006;padding:24px;font:15px/1.4 system-ui,sans-serif';
    d.innerHTML = '<div style="background:#fff;color:#111;border-radius:14px;padding:18px;max-width:300px"><p style="margin:0 0 14px"></p><div style="display:flex;gap:14px;justify-content:flex-end"></div></div>';
    d.querySelector('p').textContent = text;
    (ask2 ? [['Bekor qilish', false], ['OK', true]] : [['OK', true]]).forEach(function (x) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = x[0]; b.style.cssText = 'border:0;background:none;color:#1f5fe0;font:600 15px system-ui,sans-serif;padding:6px';
      b.onclick = function () { d.remove(); if (cb) cb(x[1]); };
      d.querySelector('div div').appendChild(b);
    });
    document.body.appendChild(d);
  }

  // ---------- микрофон ----------
  // Свой микрофон фрейму недоступен. Если руководитель включил «Мой микрофон», звук записывает раздел «Тест» и шлёт
  // сюда кусками; иначе вместо голоса звучит (только в запись, не в колонки) ровный сигнал нужной длины.
  var mic = null;
  function getUserMedia() {
    var AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
    if (ctx.state === 'suspended') ctx.resume().catch(nothing);
    var dest = ctx.createMediaStreamDestination();
    var hush = ctx.createGain(); hush.gain.value = 0; // держит поток живым, пока звука нет
    var osc = ctx.createOscillator(); osc.connect(hush); hush.connect(dest); osc.start();
    return ask({ type: 'mic', on: true }).then(function (r) {
      if (r.error) { ctx.close(); var e = new Error(r.error); e.name = 'NotAllowedError'; throw e; }
      mic = { ctx: ctx, dest: dest, at: 0 };
      if (!r.live) {
        var from = ctx.currentTime + 0.7;
        for (var i = 0; i < 6; i++) {
          var o = ctx.createOscillator(), g = ctx.createGain(), t = from + i * 0.3;
          o.type = 'triangle'; o.frequency.value = 220 + (i % 3) * 60;
          g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.04); g.gain.setValueAtTime(0.35, t + 0.2); g.gain.linearRampToValueAtTime(0, t + 0.27);
          o.connect(g); g.connect(dest); o.start(t); o.stop(t + 0.3);
        }
      }
      dest.stream.getTracks().forEach(function (tr) {
        var stop = tr.stop.bind(tr);
        tr.stop = function () { stop(); if (mic && mic.ctx === ctx) mic = null; up({ type: 'mic', on: false }); try { ctx.close(); } catch (e) { /* уже закрыт */ } };
      });
      return dest.stream;
    });
  }
  function sound(m) {
    if (!mic) return;
    var buf = mic.ctx.createBuffer(1, m.pcm.length, m.rate), src = mic.ctx.createBufferSource();
    buf.copyToChannel(m.pcm, 0); src.buffer = buf; src.connect(mic.dest);
    mic.at = Math.max(mic.at, mic.ctx.currentTime + 0.03); src.start(mic.at); mic.at += buf.duration;
  }
  var devices = { getUserMedia: getUserMedia, enumerateDevices: function () { return Promise.resolve([]); }, getSupportedConstraints: function () { return {}; } };
  try { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, get: function () { return devices; } }); } catch (e) { /* останется отказ микрофона */ }

  // ---------- синхронизация: в другом телефоне что-то изменилось ----------
  var skew = 0, later = 0;
  var shown = function (id) { var el = document.getElementById(id); return !!el && !el.classList.contains('hide'); };
  function sync() {
    if (page !== 'tez-aytish/') {
      // Super Ayiq и профиль учителя сами перечитывают данные, когда к ним возвращаются через минуту и больше
      skew += 120000;
      var real = Date.now;
      Date.now = function () { return real.call(Date) + skew; };
      try { document.dispatchEvent(new Event('visibilitychange')); } finally { Date.now = real; }
      return;
    }
    // Тренажёр сам не перечитывает: открываем экран заново, если на нём ничего не записывают и не заполняют
    clearTimeout(later);
    later = setTimeout(function () {
      if (mic || document.body.classList.contains('t-busy') || document.querySelector('#teachIn form')) return;
      if (shown('prof') || shown('teach')) { kept.again = shown('teach') ? kept.path : []; save(); location.reload(); }
    }, 500);
  }
  // учитель был в группе или в карточке ученика — после обновления возвращаемся туда же
  function track(e) {
    var b = e.target.closest && e.target.closest('[data-t]');
    if (!b) return;
    var t = b.getAttribute('data-t'), id = b.getAttribute('data-id');
    if (t === 'home') kept.path = [];
    else if (t === 'group') kept.path = id ? [['group', id]] : kept.path.slice(0, 1);
    else if (t === 'student' && id) kept.path = kept.path.slice(0, 1).concat([['student', id]]);
    save();
  }
  function restore() {
    var steps = kept.again || [], tries = 0;
    kept.again = []; save();
    (function step() {
      if (!steps.length || tries++ > 60) return;
      var b = document.querySelector('#teachIn [data-t="' + steps[0][0] + '"][data-id="' + steps[0][1] + '"]');
      if (b) { steps = steps.slice(1); b.click(); }
      setTimeout(step, 80);
    })();
  }

  function onMessage(e) {
    if (e.source !== window.parent || !e.data || e.data.sandbox !== 2) return;
    var m = e.data;
    if (m.type === 'reply') { var ok = waiting[m.id]; delete waiting[m.id]; if (ok) ok(m.value); }
    else if (m.type === 'pcm') sound(m);
    else if (m.type === 'back') back.forEach(function (fn) { fn(); });
    else if (m.type === 'sync') sync();
  }

  // ---------- загрузка настоящей страницы ----------
  window.addEventListener('message', onMessage);
  ask({ type: 'hello', app: app }).then(function (who) {
    Object.assign(user, who.user || {});
    return realFetch(LIVE + '?crm=' + Math.floor(Date.now() / 60000), { credentials: 'omit' });
  }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }).then(function (html) {
    var csp = '<meta http-equiv="Content-Security-Policy" content="connect-src blob: data:"><style>html{scrollbar-width:none}::-webkit-scrollbar{display:none}</style>';
    html = html.replace(/<script[^>]*telegram-web-app\.js[^>]*><\/script>/, '').replace(/<head>/i, '<head>' + csp).replace(/(src|href)="(img\/)/g, '$1="' + LIVE + '$2');
    document.open(); // снимает прежние обработчики, поэтому ставим их снова
    window.addEventListener('message', onMessage);
    document.addEventListener('click', track, true);
    document.write(html);
    document.close();
    up({ type: 'ready' });
    restore();
  }).catch(function (e) { up({ type: 'failed', error: String(e && e.message || e) }); });
})();
