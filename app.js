/* 川麻命运轮盘 · 应用层（房间/同步/状态机/界面/特效） */
(function () {
  'use strict';

  var BROKER = 'wss://broker.emqx.io:8084/mqtt';
  var TOPIC_BASE = 'cmj66/v1';
  var COLORS = [
    { a: '#f7d98b', b: '#a97722', c: '#3a2408' },
    { a: '#f4b39c', b: '#9a3928', c: '#3d120c' },
    { a: '#a9e6d8', b: '#1c6b62', c: '#062b27' },
    { a: '#cbc8fa', b: '#4d4a9e', c: '#171540' }
  ];

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m];
    });
  }
  function shortText(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }
  function uid(len) {
    var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    var arr = new Uint32Array(len || 8);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    else for (var k = 0; k < arr.length; k++) arr[k] = Math.floor(Math.random() * 4294967296);
    var out = '';
    for (var i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
    return out;
  }
  function rng() {
    var a = new Uint32Array(1);
    if (window.crypto && crypto.getRandomValues) { crypto.getRandomValues(a); return a[0] / 4294967296; }
    return Math.random();
  }
  function randomRoomCode() {
    var arr = new Uint32Array(1);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    var n = 1000 + ((arr[0] || Math.floor(Math.random() * 4294967296)) % 9000);
    return String(n);
  }
  function cloneState(st) { return JSON.parse(JSON.stringify(st)); }
  function sanitizeName(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 8); }
  function reqTopic(code) { return TOPIC_BASE + '/' + code + '/req'; }
  function stateTopic(code) { return TOPIC_BASE + '/' + code + '/state'; }

  /* ===================== 全局状态 ===================== */
  var RULES = null;
  var BASE_CARDS = [];
  var ALL_CARDS = [];
  var CARD_MAP = {};
  var EGG_MAP = {};

  var app = {
    mode: null,             // 'host' | 'client'
    isHost: false,
    roomCode: null,
    myPlayerId: null,
    myToken: null,
    myName: null,
    myClientId: null,
    pendingJoin: null,
    client: null,
    connected: false,
    state: null,
    hostSecret: null,
    version: 0,
    sound: true,
    ui: { rulesTab: 'guide', seenCards: {}, modalOpen: false, modalKind: null },
    scratch: { mode: null, key: null, bound: false, ctx: null, revealing: false, moved: 0, lastCheck: 0 }
  };
  var fx = { running: false, particles: [], dpr: 1 };

  function makePublicPlayer(pid, name, color) {
    return {
      id: pid, name: name, color: color || 0,
      highMiss: 0, buffStreak: 0, restrStreak: 0,
      koyomiNext: false, unluckyNext: false
    };
  }

  function prepareRules() {
    function norm(c, kind) {
      var isHigh = String(c.type || '').indexOf('高') === 0;
      var copy = {};
      for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k)) copy[k] = c[k];
      copy.kind = kind;
      copy.high = isHigh;
      return copy;
    }
    var hw = (RULES.high_welfare || []).map(function (c) { return norm(c, 'welfare'); });
    var hr = (RULES.high_restriction || []).map(function (c) { return norm(c, 'restriction'); });
    var ow = (RULES.ordinary_welfare || []).map(function (c) { return norm(c, 'welfare'); });
    var or = (RULES.ordinary_restriction || []).map(function (c) { return norm(c, 'restriction'); });
    var eggs = (RULES.easter_eggs || []).map(function (c) { return norm(c, 'egg'); });
    BASE_CARDS = [].concat(hw, hr, ow, or);
    ALL_CARDS = BASE_CARDS.slice();
    CARD_MAP = {};
    EGG_MAP = {};
    ALL_CARDS.forEach(function (c) { CARD_MAP[c.id] = c; });
    eggs.forEach(function (c) { EGG_MAP[c.id] = c; CARD_MAP[c.id] = c; });
  }
  function getCard(id) { return id ? (CARD_MAP[id] || null) : null; }
  function cardClass(c) {
    if (!c) return 'restriction';
    if (c.kind === 'egg') return 'egg';
    if (c.kind === 'welfare') return c.high ? 'high-welfare' : 'welfare';
    return c.high ? 'high-restriction' : 'restriction';
  }
  function playerById(id) {
    if (!app.state) return null;
    var list = app.state.players || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function playerNameById(id) { var p = playerById(id); return p ? p.name : '—'; }

  /* ===================== 音效 ===================== */
  var audioCtx = null;
  function initAudio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) { try { audioCtx = new AC(); } catch (e) { audioCtx = null; } }
    if (audioCtx && audioCtx.state === 'suspended') { audioCtx.resume().catch(function () {}); }
  }
  function tone(freq, dur, type, vol, delay) {
    if (!app.sound || !audioCtx) return;
    try {
      var t = audioCtx.currentTime + (delay || 0);
      var o = audioCtx.createOscillator();
      var g = audioCtx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol || 0.06, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t); o.stop(t + dur + 0.05);
    } catch (e) {}
  }
  function noise(dur, vol) {
    if (!app.sound || !audioCtx) return;
    try {
      var len = Math.floor(audioCtx.sampleRate * dur);
      var buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
      var data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      var src = audioCtx.createBufferSource(); src.buffer = buf;
      var g = audioCtx.createGain(); g.gain.value = vol || 0.02;
      src.connect(g); g.connect(audioCtx.destination); src.start();
    } catch (e) {}
  }
  function sfx(name) {
    if (!app.sound) return;
    initAudio();
    if (!audioCtx) return;
    if (name === 'click') { tone(560, 0.07, 'triangle', 0.045); }
    else if (name === 'deal') { [392, 523, 659].forEach(function (f, i) { tone(f, 0.1, 'triangle', 0.045, i * 0.05); }); }
    else if (name === 'high') { [523, 659, 784, 1047, 1319].forEach(function (f, i) { tone(f, 0.32, 'sine', 0.065, i * 0.07); }); }
    else if (name === 'highDark') { tone(196, 0.28, 'sawtooth', 0.035); tone(130, 0.42, 'sawtooth', 0.045, 0.12); tone(98, 0.5, 'triangle', 0.05, 0.24); }
    else if (name === 'special') { [392, 523, 659, 880, 1047, 1319].forEach(function (f, i) { tone(f, 0.34, 'triangle', 0.065, i * 0.075); }); }
    else if (name === 'unlucky') { [233, 196, 164, 131].forEach(function (f, i) { tone(f, 0.3, 'sawtooth', 0.035, i * 0.09); }); }
    else if (name === 'scratch') { noise(0.12, 0.02); tone(700, 0.05, 'square', 0.015); }
    else if (name === 'reveal') { [523, 659, 784, 1047, 1319, 1568].forEach(function (f, i) { tone(f, 0.4, 'triangle', 0.07, i * 0.075); }); noise(0.3, 0.025); }
    else if (name === 'join') { tone(660, 0.13, 'sine', 0.055); tone(880, 0.2, 'sine', 0.055, 0.1); }
    else if (name === 'error') { tone(196, 0.16, 'square', 0.035); tone(147, 0.22, 'square', 0.035, 0.1); }
  }
  function vibrate(pattern) { if (navigator.vibrate) { try { navigator.vibrate(pattern); } catch (e) {} } }

  /* ===================== 提示 / 弹窗 ===================== */
  function toast(msg, type) {
    var box = $('toastBox');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    box.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    setTimeout(function () {
      el.classList.remove('show');
      el.classList.add('out');
      setTimeout(function () { el.remove(); }, 320);
    }, 2400);
  }
  function openModal(title, html, opts) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = html;
    var card = document.querySelector('.modal-card');
    if (card) card.classList.toggle('wide', !!(opts && opts.wide));
    $('modal').classList.remove('hidden');
    app.ui.modalOpen = true;
  }
  function closeModal() {
    $('modal').classList.add('hidden');
    $('modalBody').innerHTML = '';
    app.ui.modalOpen = false;
    app.ui.modalKind = null;
  }
  function copyText(text, okMsg) {
    function done() { toast(okMsg || '已复制', 'ok'); sfx('click'); }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); done();
      } catch (e) { toast('复制失败，请手动复制', 'err'); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else fallback();
  }

  /* ===================== 首页 / 会话 ===================== */
  function updateHomeResume() {
    var box = $('resumeBox');
    if (!box) return;
    var data = null;
    try {
      var h = JSON.parse(localStorage.getItem('cmj_host_v2') || 'null');
      if (h && h.room && h.secret && h.room.roomCode) {
        data = { kind: 'host', label: '恢复房主房间 ' + h.room.roomCode + '（' + (h.room.players ? h.room.players.length : 1) + '/4 人）' };
      }
    } catch (e) {}
    if (!data) {
      try {
        var c = JSON.parse(localStorage.getItem('cmj_last_client') || 'null');
        if (c && c.roomCode && c.token) data = { kind: 'client', label: '返回房间 ' + c.roomCode + '（' + (c.name || '牌友') + '）' };
      } catch (e) {}
    }
    if (!data) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '<button id="btnResume" class="btn ghost small">↻ ' + esc(data.label) + '</button>';
    $('btnResume').addEventListener('click', function () {
      if (data.kind === 'host') resumeHost(); else resumeClient();
    });
  }
  function resumeHost() {
    var h = null;
    try { h = JSON.parse(localStorage.getItem('cmj_host_v2') || 'null'); } catch (e) {}
    if (!h || !h.room || !h.secret) { toast('没有可恢复的房间', 'err'); return; }
    cleanupSession();
    app.mode = 'host'; app.isHost = true;
    app.roomCode = h.room.roomCode; app.state = h.room; app.hostSecret = h.secret;
    app.myPlayerId = h.room.hostId; app.myToken = h.secret.tokens[h.room.hostId];
    app.myClientId = 'cmj_h_' + uid(12); app.version = 0; app.ui.seenCards = {};
    showRoom(); connectHost();
    toast('房主房间已恢复', 'ok');
  }
  function resumeClient() {
    var c = null;
    try { c = JSON.parse(localStorage.getItem('cmj_last_client') || 'null'); } catch (e) {}
    if (!c) return;
    $('nameInput').value = c.name || '';
    $('roomInput').value = c.roomCode || '';
    joinRoom(c.name || '', c.roomCode, c.token);
  }
  function showHome() {
    $('roomScreen').hidden = true;
    $('homeScreen').hidden = false;
    updateHomeResume();
  }
  function showRoom() {
    $('homeScreen').hidden = true;
    $('roomScreen').hidden = false;
    renderRoom();
    window.scrollTo(0, 0);
  }
  function cleanupSession() {
    clearBanners();
    if (app.client) {
      try { app.client.removeAllListeners(); app.client.end(true); } catch (e) {}
      app.client = null;
    }
    app.connected = false;
    if (app.pendingJoin && app.pendingJoin.timer) { clearTimeout(app.pendingJoin.timer); }
    app.pendingJoin = null;
  }
  function leaveToHome(notify) {
    var wasHost = app.isHost, code = app.roomCode;
    if (wasHost && notify && app.client && app.client.connected && code) {
      try { app.client.publish(stateTopic(code), JSON.stringify({ type: 'closed', roomCode: code }), { qos: 0 }); } catch (e) {}
    }
    cleanupSession();
    if (wasHost && notify) { try { localStorage.removeItem('cmj_host_v2'); } catch (e) {} }
    if (!wasHost && notify) { try { localStorage.removeItem('cmj_last_client'); } catch (e) {} }
    app.mode = null; app.isHost = false; app.roomCode = null; app.myPlayerId = null;
    app.myToken = null; app.myName = null; app.state = null; app.hostSecret = null;
    app.version = 0; app.ui.seenCards = {}; app.ui.modalKind = null;
    closeScratchOverlay(); closeModal();
    $('hostDock').hidden = true;
    $('choicePanel').hidden = true;
    $('roomInput').value = '';
    showHome();
  }

  /* ===================== MQTT 同步 ===================== */
  function setConnState(msg) {
    app.connected = !!(app.client && app.client.connected);
    updateConnection(msg);
  }
  function updateConnection(customMsg) {
    if (!app.state) return;
    var connected = !!(app.client && app.client.connected);
    app.connected = connected;
    var banner = $('connBanner'), text = $('connText');
    if (connected) {
      banner.hidden = true;
      if (text) {
        text.textContent = '同步在线 · 房主：' + (app.isHost ? '本机' : (playerNameById(app.state.hostId) || '牌友'));
        text.className = 'conn-ok';
      }
    } else {
      banner.hidden = false;
      banner.textContent = customMsg || (app.isHost ? '正在连接同步服务，连接后牌友才可加入…' : '与房主的同步连接断开，正在重连…');
      if (text) { text.textContent = '同步重连中…'; text.className = 'conn-warn'; }
    }
  }
  function createMqttClient(clientId, onConnect) {
    var client = mqtt.connect(BROKER, {
      clientId: clientId, clean: true, reconnectPeriod: 1800,
      connectTimeout: 10000, keepalive: 30, protocolVersion: 4
    });
    client.on('connect', function () {
      app.connected = true;
      updateConnection();
      if (onConnect) onConnect(client);
    });
    client.on('reconnect', function () { app.connected = false; updateConnection('正在重连同步服务…'); });
    client.on('offline', function () { app.connected = false; updateConnection('网络断开，正在重连…'); });
    client.on('close', function () {
      if (app.client === client) { app.connected = false; updateConnection(); }
    });
    client.on('error', function (err) {
      console.warn('[MQTT]', err && err.message ? err.message : err);
      if (app.client === client) updateConnection('同步服务连接失败，正在重试…');
    });
    return client;
  }

  function createRoom() {
    if (!window.mqtt) { toast('同步组件加载失败，请检查网络后刷新', 'err'); return; }
    var name = sanitizeName($('nameInput').value);
    if (!name) { $('nameInput').focus(); toast('先输入你的牌桌名', 'err'); return; }
    try { localStorage.setItem('cmj_name', name); } catch (e) {}
    initAudio(); sfx('click');
    cleanupSession();
    var code = randomRoomCode();
    var pid = 'p_' + uid(7);
    var token = uid(24);
    var player = makePublicPlayer(pid, name, 0);
    app.mode = 'host'; app.isHost = true; app.roomCode = code;
    app.myPlayerId = pid; app.myToken = token; app.myName = name;
    app.myClientId = 'cmj_h_' + uid(12);
    app.version = 0; app.hostSecret = { tokens: {}, easterBag: [], version: 0 };
    app.hostSecret.tokens[pid] = token;
    app.state = {
      roomCode: code, hostId: pid, createdAt: Date.now(),
      roundNo: 0, phase: 'lobby', players: [player],
      easterRemaining: 24, round: null, history: []
    };
    app.ui.seenCards = {};
    saveHostState();
    showRoom();
    connectHost();
  }

  function connectHost() {
    if (!app.roomCode) return;
    var client = createMqttClient(app.myClientId, function (c) {
      c.subscribe(reqTopic(app.roomCode), { qos: 0 }, function (err) {
        if (!err) commitHost(null, null);
      });
    });
    client.on('message', function (topic, payload) {
      if (topic !== reqTopic(app.roomCode)) return;
      var msg = null;
      try { msg = JSON.parse(payload.toString()); } catch (e) { return; }
      if (msg && msg.type === 'req') handleHostReq(msg);
    });
    app.client = client;
    setConnState('正在连接同步服务…');
  }

  function joinRoom(name, code, tokenArg) {
    if (!window.mqtt) { toast('同步组件加载失败，请检查网络后刷新', 'err'); return; }
    name = sanitizeName(name);
    code = String(code || '').replace(/\D/g, '').slice(0, 4);
    if (name.length < 1) { $('nameInput').focus(); toast('先输入你的牌桌名', 'err'); return; }
    if (code.length !== 4) { $('roomInput').focus(); toast('请输入 4 位房间号', 'err'); return; }
    var token = tokenArg;
    if (!token) {
      try {
        var saved = JSON.parse(localStorage.getItem('cmj_client_' + code) || 'null');
        if (saved && saved.token && saved.name === name) token = saved.token;
      } catch (e) {}
    }
    token = token || uid(24);
    try { localStorage.setItem('cmj_name', name); } catch (e) {}
    initAudio(); sfx('click');
    cleanupSession();
    app.mode = 'client'; app.isHost = false; app.roomCode = code;
    app.myPlayerId = null; app.myToken = token; app.myName = name;
    app.myClientId = 'cmj_c_' + uid(12); app.state = null; app.hostSecret = null;
    app.version = 0; app.ui.seenCards = {};
    showRoom();
    setConnState('正在连接房主…');
    connectClientJoin(name, code, token);
  }

  function connectClientJoin(name, code, token) {
    var reqId = uid(8);
    app.pendingJoin = {
      reqId: reqId, token: token, name: name, code: code,
      timer: setTimeout(function () {
        if (app.pendingJoin && app.pendingJoin.reqId === reqId && !app.myPlayerId) {
          toast('未找到房间或房主不在线', 'err');
          sfx('error');
          leaveToHome(false);
        }
      }, 10000)
    };
    var reqMsg = {
      type: 'req', action: 'join', reqId: reqId, roomCode: code,
      clientId: app.myClientId, name: name, token: token
    };
    var client = createMqttClient(app.myClientId, function (c) {
      c.subscribe(stateTopic(code), { qos: 0 }, function (err) {
        if (!err) c.publish(reqTopic(code), JSON.stringify(reqMsg), { qos: 0 });
      });
    });
    client.on('message', function (topic, payload) {
      if (topic !== stateTopic(code)) return;
      var msg = null;
      try { msg = JSON.parse(payload.toString()); } catch (e) { return; }
      if (!msg) return;
      if (msg.type === 'state' && msg.state && msg.state.roomCode === code) {
        if (msg.welcome && msg.welcome.clientId === app.myClientId) {
          onJoined(msg.welcome, msg.state, msg.version);
          return;
        }
        if (app.myPlayerId) {
          if (typeof msg.version === 'number' && msg.version < app.version) return;
          app.version = Math.max(app.version || 0, msg.version || 0);
          applyState(msg.state);
        }
      } else if (msg.type === 'error') {
        if (msg.clientId && msg.clientId !== app.myClientId) return;
        if (app.pendingJoin && msg.reqId === app.pendingJoin.reqId) {
          if (app.pendingJoin.timer) clearTimeout(app.pendingJoin.timer);
          toast(msg.message || '加入失败', 'err');
          sfx('error');
          leaveToHome(false);
        } else {
          toast(msg.message || '操作失败', 'err');
          sfx('error');
        }
      } else if (msg.type === 'closed' && msg.roomCode === code) {
        if (!app.isHost) {
          toast('房主已关闭房间', 'err');
          leaveToHome(false);
        }
      }
    });
    app.client = client;
  }

  function onJoined(welcome, state, version) {
    if (app.pendingJoin && app.pendingJoin.timer) clearTimeout(app.pendingJoin.timer);
    var first = !app.state;
    app.myPlayerId = welcome.playerId;
    app.version = version || 0;
    app.pendingJoin = null;
    try {
      localStorage.setItem('cmj_client_' + app.roomCode, JSON.stringify({ token: app.myToken, playerId: app.myPlayerId, name: app.myName }));
      localStorage.setItem('cmj_last_client', JSON.stringify({ roomCode: app.roomCode, playerId: app.myPlayerId, token: app.myToken, name: app.myName }));
    } catch (e) {}
    applyState(state);
    updateConnection();
    if (first) { sfx('join'); toast('已加入房间 ' + app.roomCode, 'ok'); }
  }

  function applyState(next) {
    if (!next || next.roomCode !== app.roomCode) return;
    var prev = app.state;
    app.state = next;
    if (app.mode === 'client' && app.myPlayerId && !next.players.some(function (p) { return p.id === app.myPlayerId; })) {
      toast('你已不在房间中', 'err');
      leaveToHome(false);
      return;
    }
    handleEffects(prev, next);
    renderRoom();
    updateConnection();
  }

  /* ===================== 房主权威逻辑 ===================== */
  function saveHostState() {
    if (!app.isHost || !app.state || !app.hostSecret) return;
    try {
      localStorage.setItem('cmj_host_v2', JSON.stringify({ room: app.state, secret: app.hostSecret, savedAt: Date.now() }));
    } catch (e) {}
  }
  function commitHost(prevSnapshot, extra) {
    if (!app.isHost || !app.hostSecret || !app.state) return;
    app.hostSecret.version = (app.hostSecret.version || 0) + 1;
    app.state.updatedAt = Date.now();
    saveHostState();
    var msg = { type: 'state', version: app.hostSecret.version, state: app.state };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) msg[k] = extra[k];
    if (app.client && app.client.connected) {
      try { app.client.publish(stateTopic(app.roomCode), JSON.stringify(msg), { qos: 0 }); } catch (e) {}
    }
    if (prevSnapshot) handleEffects(prevSnapshot, app.state);
    renderRoom();
    updateConnection();
  }
  function hostReqError(msg, message) {
    if (msg && msg.clientId && msg.clientId === app.myClientId) {
      toast(message, 'err'); sfx('error'); return;
    }
    if (app.client && app.client.connected) {
      try {
        app.client.publish(stateTopic(app.roomCode), JSON.stringify({
          type: 'error', reqId: msg && msg.reqId, clientId: msg && msg.clientId, message: message
        }), { qos: 0 });
      } catch (e) {}
    }
  }
  function authPlayer(msg) {
    if (!msg || !msg.playerId || !app.hostSecret) return null;
    var tok = app.hostSecret.tokens[msg.playerId];
    if (!tok || tok !== msg.token) return null;
    var list = app.state.players || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === msg.playerId) return list[i];
    return null;
  }
  function hostJoin(msg) {
    var name = sanitizeName(msg.name);
    if (!name) return { error: '请输入牌桌名' };
    var token = String(msg.token || '');
    if (!token) return { error: '加入凭证缺失，请重试' };
    var existing = null;
    var ids = Object.keys(app.hostSecret.tokens);
    for (var i = 0; i < ids.length; i++) {
      if (app.hostSecret.tokens[ids[i]] === token) { existing = playerById(ids[i]); break; }
    }
    if (existing) {
      commitHost(cloneState(app.state), { welcome: { clientId: msg.clientId, playerId: existing.id } });
      return {};
    }
    if (app.state.players.length >= 4) return { error: '房间已满（4 人）' };
    var finalName = name, suffix = 2;
    while (app.state.players.some(function (p) { return p.name === finalName; })) {
      var sufStr = String(suffix);
      finalName = name.slice(0, Math.max(1, 8 - sufStr.length)) + sufStr;
      suffix++;
      if (suffix > 99) break;
    }
    var usedColors = app.state.players.map(function (p) { return p.color; });
    var color = 0;
    for (var c = 0; c < COLORS.length; c++) if (usedColors.indexOf(c) < 0) { color = c; break; }
    var pid = 'p_' + uid(7);
    app.hostSecret.tokens[pid] = token;
    var prev = cloneState(app.state);
    app.state.players.push(makePublicPlayer(pid, finalName, color));
    commitHost(prev, { welcome: { clientId: msg.clientId, playerId: pid } });
    return {};
  }

  function handleHostReq(msg) {
    if (app.mode !== 'host' || !app.state) return;
    if (!msg || msg.type !== 'req' || msg.roomCode !== app.roomCode) return;
    if (msg.action === 'join') {
      var jr = hostJoin(msg);
      if (jr && jr.error) hostReqError(msg, jr.error);
      return;
    }
    var p = authPlayer(msg);
    if (!p) { hostReqError(msg, '身份校验失败，请重新进入房间'); return; }
    if (msg.action === 'sync') { commitHost(null, null); return; }
    var prev = cloneState(app.state);
    var res = {};
    if (msg.action === 'chooseKoyomi') res = hostKoyomi(p.id, msg.value);
    else if (msg.action === 'rebound') res = hostRebound(p.id, msg.targetId);
    else if (msg.action === 'scratchReveal') res = hostScratchReveal(p.id);
    else res = { error: '未知操作' };
    if (res && res.error) { hostReqError(msg, res.error); return; }
    commitHost(prev, null);
  }

  function hostStartNext() {
    if (!app.isHost || !app.state) return;
    var st = app.state;
    if (st.phase !== 'lobby' && st.phase !== 'playing') return;
    if (st.players.length < 4) {
      toast('需要 4 位玩家全部入座才能开始', 'err'); sfx('error'); return;
    }
    if (st.phase === 'playing' && !st.round) return;
    var prev = cloneState(st);
    startNewRound();
    commitHost(prev, null);
  }

  function startNewRound() {
    var st = app.state;
    st.roundNo = (st.roundNo || 0) + 1;
    var special = {};
    st.players.forEach(function (p) {
      special[p.id] = { koyomi: !!p.koyomiNext, unlucky: !!p.unluckyNext };
      p.koyomiNext = false; p.unluckyNext = false;
    });
    var draw = CMJCore.drawBaseCards(
      BASE_CARDS,
      st.players.map(function (p) { return { id: p.id, highMiss: p.highMiss || 0 }; }),
      RULES.high_card_pity, rng
    );
    var round = {
      number: st.roundNo, baseCards: {}, finalCards: {}, special: special,
      pendingKoyomi: [], pendingUnlucky: [], koyomiPicks: {}, unluckyRedraw: {},
      unluckyTargets: {}, egg: null, eggRevealed: false, triggers: [], historyAdded: false
    };
    st.players.forEach(function (p) {
      var card = draw.cards[p.id];
      round.baseCards[p.id] = card.id;
      round.finalCards[p.id] = card.id;
      p.highMiss = draw.nextHighMiss[p.id] || 0;
    });
    // 连抽计数（按 66 主牌池基础抽卡结果）
    st.players.forEach(function (p) {
      var card = getCard(round.baseCards[p.id]);
      if (card && card.kind === 'welfare') {
        p.buffStreak = (p.buffStreak || 0) + 1; p.restrStreak = 0;
        if (p.buffStreak >= 3) {
          p.buffStreak = 0; p.koyomiNext = true;
          round.triggers.push({ playerId: p.id, type: 'koyomi' });
        }
      } else {
        p.restrStreak = (p.restrStreak || 0) + 1; p.buffStreak = 0;
        if (p.restrStreak >= 3) {
          p.restrStreak = 0; p.unluckyNext = true;
          round.triggers.push({ playerId: p.id, type: 'unlucky' });
        }
      }
    });
    // 霉蛋生效中：若抽到限制，自动放回重抽到福利（无自选）
    st.players.forEach(function (p) {
      if (!special[p.id] || !special[p.id].unlucky) return;
      var cur = getCard(round.finalCards[p.id]);
      if (cur && cur.kind === 'restriction') {
        var used = Object.keys(round.finalCards).map(function (k) { return round.finalCards[k]; });
        var opts = BASE_CARDS.filter(function (c) { return c.kind === 'welfare' && used.indexOf(c.id) < 0; });
        var pick = opts[Math.floor(rng() * opts.length)];
        round.finalCards[p.id] = pick.id;
        round.unluckyRedraw[p.id] = true;
      }
    });
    st.players.forEach(function (p) {
      var sp = special[p.id] || { koyomi: false, unlucky: false };
      if (sp.koyomi) round.pendingKoyomi.push(p.id);
      if (sp.unlucky) round.pendingUnlucky.push(p.id);
    });
    st.round = round;
    resolveAfterChoices();
  }

  function resolveAfterChoices() {
    var st = app.state, r = st.round;
    if (!r) return;
    if (r.pendingKoyomi.length) { st.phase = 'koyomi'; return; }
    if (r.pendingUnlucky.length) { st.phase = 'unlucky'; return; }
    drawEggOrPlay();
  }

  function drawEggOrPlay() {
    var st = app.state, r = st.round;
    var result = CMJCore.drawEasterBall(app.hostSecret.easterBag || [], RULES, rng);
    app.hostSecret.easterBag = result.bag;
    st.easterRemaining = result.bag.length;
    if (result.ball && result.ball.kind === 'egg') {
      var egg = CMJCore.getEasterById(RULES, result.ball.eggId) || EGG_MAP[result.ball.eggId];
      var target = st.players[Math.floor(rng() * st.players.length)];
      r.egg = { id: egg.id, name: egg.name, text: egg.text, targetId: target.id };
      r.eggRevealed = false;
      st.phase = 'scratch';
    } else {
      r.egg = null; r.eggRevealed = false;
      enterPlayingState();
    }
  }

  function enterPlayingState() {
    app.state.phase = 'playing';
    addHistoryOnce();
  }

  function addHistoryOnce() {
    var st = app.state, r = st.round;
    if (!r || r.historyAdded) return;
    r.historyAdded = true;
    var egg = r.egg ? { id: r.egg.id, name: r.egg.name, text: r.egg.text, targetId: r.egg.targetId } : null;
    if (!Array.isArray(st.history)) st.history = [];
    st.history.unshift({
      roundNo: r.number, time: Date.now(),
      cards: Object.assign({}, r.finalCards),
      special: JSON.parse(JSON.stringify(r.special || {})),
      koyomiPicks: Object.assign({}, r.koyomiPicks || {}),
      rebound: Object.assign({}, r.unluckyTargets || {}),
      egg: egg
    });
    if (st.history.length > 40) st.history.length = 40;
  }

  function hostKoyomi(pid, value) {
    var st = app.state, r = st.round;
    if (st.phase !== 'koyomi' || !r || r.pendingKoyomi.indexOf(pid) < 0) return { error: '当前不能选择锦鲤规则' };
    var val = (value === null || value === undefined || value === '') ? null : String(value);
    if (val) {
      var card = getCard(val);
      if (!card || card.kind !== 'welfare' || !card.high) return { error: '只能替换为一张高福利' };
      var othersUsed = st.players.filter(function (p) { return p.id !== pid; }).map(function (p) { return r.finalCards[p.id]; });
      if (othersUsed.indexOf(val) >= 0) return { error: '这张高福利本轮已被其他玩家使用' };
      if (r.finalCards[pid] === val) val = null;
      else r.finalCards[pid] = val;
    }
    r.koyomiPicks[pid] = val;
    r.pendingKoyomi = r.pendingKoyomi.filter(function (x) { return x !== pid; });
    resolveAfterChoices();
    return {};
  }

  function hostRebound(pid, targetId) {
    var st = app.state, r = st.round;
    if (st.phase !== 'unlucky' || !r || r.pendingUnlucky.indexOf(pid) < 0) return { error: '当前不能发动霉运反弹' };
    var tid = targetId ? String(targetId) : null;
    if (tid) {
      if (tid === pid) return { error: '不能指定自己' };
      var target = playerById(tid);
      if (!target) return { error: '目标玩家不存在' };
      var othersUsed = st.players.filter(function (p) { return p.id !== tid; }).map(function (p) { return r.finalCards[p.id]; });
      var oldCard = r.finalCards[tid];
      var opts = BASE_CARDS.filter(function (c) {
        return c.kind === 'restriction' && othersUsed.indexOf(c.id) < 0 && c.id !== oldCard;
      });
      if (!opts.length) return { error: '没有可替换的限制卡' };
      var pick = opts[Math.floor(rng() * opts.length)];
      r.finalCards[tid] = pick.id;
      r.unluckyTargets[pid] = tid;
    } else {
      r.unluckyTargets[pid] = null;
    }
    r.pendingUnlucky = r.pendingUnlucky.filter(function (x) { return x !== pid; });
    resolveAfterChoices();
    return {};
  }

  function hostScratchReveal(pid) {
    var st = app.state, r = st.round;
    if (!r || !r.egg) return { error: '当前没有可刮开的彩蛋' };
    if (r.eggRevealed) return {};
    if (st.phase !== 'scratch') return { error: '当前没有可刮开的彩蛋' };
    var egg = getCard(r.egg.id) || CMJCore.getEasterById(RULES, r.egg.id);
    if (!egg) return { error: '彩蛋数据缺失' };
    r.finalCards[r.egg.targetId] = egg.id;
    r.eggRevealed = true;
    enterPlayingState();
    return {};
  }

  function hostSkipPending() {
    if (!app.isHost || !app.state) return;
    var st = app.state, r = st.round;
    if (!r) return;
    var prev = cloneState(st);
    if (st.phase === 'koyomi') {
      r.pendingKoyomi.forEach(function (pid) { r.koyomiPicks[pid] = null; });
      r.pendingKoyomi = [];
      resolveAfterChoices();
      commitHost(prev, null);
    } else if (st.phase === 'unlucky') {
      r.pendingUnlucky.forEach(function (pid) { r.unluckyTargets[pid] = null; });
      r.pendingUnlucky = [];
      resolveAfterChoices();
      commitHost(prev, null);
    } else if (st.phase === 'scratch') {
      sendAction('scratchReveal');
    }
  }

  function sendAction(action, extra) {
    if (!app.state) return;
    var msg = Object.assign({
      type: 'req', reqId: uid(8), roomCode: app.roomCode,
      playerId: app.myPlayerId, token: app.myToken, clientId: app.myClientId, action: action
    }, extra || {});
    if (app.isHost) { handleHostReq(msg); return; }
    if (!app.client || !app.client.connected) { toast('同步服务未连接，请稍后再试', 'err'); sfx('error'); return; }
    try { app.client.publish(reqTopic(app.roomCode), JSON.stringify(msg), { qos: 0 }); }
    catch (e) { toast('发送失败，请重试', 'err'); }
  }

  /* ===================== 渲染 ===================== */
  function renderRoom() {
    if (!app.state) return;
    var st = app.state;
    $('roomCode').textContent = st.roomCode;
    $('roundNo').textContent = st.roundNo || 0;
    var remEgg = (st.easterRemaining == null ? 24 : st.easterRemaining);
    var poolEl = $('eggPoolText');
    if (poolEl) {
      poolEl.innerHTML = remEgg === 0
        ? '彩蛋池 <b>0</b>/24 重洗'
        : '彩蛋池 <b' + (remEgg <= 6 ? ' class="egg-low"' : '') + '>' + remEgg + '</b>/24 球';
    }
    renderPhaseBanner(st);
    renderPlayers(st);
    renderChoicePanel(st);
    renderHostDock(st);
    renderAmbient(st);
    updateConnection();
  }

  function renderPhaseBanner(st) {
    var main = '连接牌桌中…', sub = '';
    var r = st.round;
    if (st.phase === 'lobby') {
      main = '等待牌友入座';
      sub = '已入座 ' + st.players.length + '/4 人 · 把房间号 ' + st.roomCode + ' 告诉朋友，或点右上角「＋」邀请';
    } else if (st.phase === 'koyomi' && r) {
      var namesK = r.pendingKoyomi.map(playerNameById).join('、');
      main = '锦鲤降临 · 选择规则';
      sub = '等待 ' + namesK + ' 决定：保留原牌，或替换为 1 张本轮未使用的高福利';
    } else if (st.phase === 'unlucky' && r) {
      var namesU = r.pendingUnlucky.map(playerNameById).join('、');
      main = '霉蛋觉醒 · 霉运反弹';
      sub = '等待 ' + namesU + ' 指定一名玩家替换为随机限制，或放弃反弹';
    } else if (st.phase === 'scratch') {
      main = '彩蛋来袭 · 刮开命运';
      sub = '彩蛋球已摸出！全场一起刮开涂层，看看砸中谁的规则';
    } else if (st.phase === 'playing') {
      main = '第 ' + st.roundNo + ' 局 · 开打';
      sub = '按各自最终规则进行本局 · 房主结算完后点「下一局」';
    }
    $('phaseMain').textContent = main;
    $('phaseSub').textContent = sub;
    var banner = $('phaseBanner');
    banner.className = 'phase-banner phase-' + (st.phase || 'lobby');
  }

  function pityInfo(miss) {
    miss = Math.max(0, parseInt(miss || 0, 10) || 0);
    if (miss >= 8) return { cls: 'hard', label: '下局高卡必出', miss: miss };
    if (miss >= 4) return { cls: 'soft', label: '加权中 ' + miss + '/8', miss: miss };
    return { cls: '', label: miss + '/4', miss: miss };
  }
  function pityPips(miss, cls) {
    var html = '';
    for (var i = 0; i < 8; i++) {
      var filled = i < Math.min(miss, 8);
      var c = 'pip';
      if (filled) c += ' filled';
      if (filled && i >= 4) c += ' softzone';
      html += '<span class="' + c + '"></span>';
    }
    return '<div class="pity-dots ' + cls + '">' + html + '</div>';
  }
  function streakPips(n, type) {
    var html = '';
    for (var i = 0; i < 3; i++) html += '<span class="spip ' + type + (i < n ? ' filled' : '') + '"></span>';
    return html;
  }
  function ruleCardHtml(card, opts) {
    opts = opts || {};
    if (!card) return '';
    var cls = cardClass(card);
    var typeLabel = card.type || (card.kind === 'egg' ? '彩蛋' : (card.kind === 'welfare' ? '福利' : '限制'));
    var nameHtml = card.name ? '<div class="rule-name">' + esc(card.name) + '</div>' : '';
    var highTag = card.high ? '<span class="high-mark">高卡</span>' : '';
    if (card.kind === 'egg') highTag = '<span class="high-mark">彩蛋</span>';
    return '<div class="rule-card card-' + cls + (opts.anim ? ' card-new' : '') + (card.high ? ' is-high' : '') + '">' +
      '<div class="rule-top"><span class="rule-type">' + esc(typeLabel) + '</span>' + highTag + '</div>' +
      nameHtml +
      '<div class="rule-text">' + esc(card.text || '') + '</div>' +
      '</div>';
  }
  function ruleMiniHtml(card) {
    if (!card) return '<span class="mini-none">无</span>';
    var t = card.type || '';
    return '<span class="mini-rule card-mini-' + cardClass(card) + '">' + esc(t) + (card.name ? ' · ' + esc(card.name) : '') + '</span>';
  }

  function renderPlayers(st) {
    var grid = $('playersGrid');
    var r = st.round;
    var seen = app.ui.seenCards || (app.ui.seenCards = {});
    var html = '';
    for (var i = 0; i < 4; i++) {
      var p = st.players[i];
      if (!p) {
        html += '<article class="player-card empty-seat">' +
          '<div class="empty-tile"><span>＋</span></div>' +
          '<div class="empty-text">等待牌友入座</div>' +
          '<div class="empty-sub">房间号 ' + esc(st.roomCode) + '</div>' +
          '</article>';
        continue;
      }
      var col = COLORS[(p.color || 0) % COLORS.length];
      var isMe = p.id === app.myPlayerId;
      var isHostP = p.id === st.hostId;
      var sp = (r && r.special && r.special[p.id]) || null;
      var pendingK = !!(r && st.phase === 'koyomi' && r.pendingKoyomi && r.pendingKoyomi.indexOf(p.id) >= 0);
      var pendingU = !!(r && st.phase === 'unlucky' && r.pendingUnlucky && r.pendingUnlucky.indexOf(p.id) >= 0);
      var pending = pendingK || pendingU;
      var cardId = r && r.finalCards ? r.finalCards[p.id] : null;
      var card = cardId ? getCard(cardId) : null;
      var anim = false;
      if (card) {
        var seenVal = st.roundNo + ':' + cardId;
        anim = seen[p.id] !== seenVal;
        seen[p.id] = seenVal;
      } else {
        seen[p.id] = '';
      }

      var badges = '';
      if (sp && sp.koyomi) badges += '<span class="badge badge-koyomi">锦鲤 · 生效中</span>';
      if (sp && sp.unlucky) badges += '<span class="badge badge-unlucky">霉蛋 · 生效中</span>';
      if (p.koyomiNext) badges += '<span class="badge badge-next-k">下局锦鲤</span>';
      if (p.unluckyNext) badges += '<span class="badge badge-next-u">下局霉蛋</span>';
      if (r && r.unluckyRedraw && r.unluckyRedraw[p.id]) badges += '<span class="badge badge-redraw">限制重抽</span>';
      if (r && r.egg && r.eggRevealed && r.egg.targetId === p.id) badges += '<span class="badge badge-egg">彩蛋命中</span>';
      if (pendingK) badges += '<span class="badge badge-choosing">选牌中…</span>';
      if (pendingU) badges += '<span class="badge badge-choosing">反弹中…</span>';
      if (!badges) badges = '<span class="badge badge-empty-slot">本局随缘</span>';

      var specialNote = '';
      if (sp && sp.koyomi) specialNote += '<div class="special-note note-k">锦鲤：本局全场胡牌番数 +1（可破 5 番上限）</div>';
      if (sp && sp.unlucky) specialNote += '<div class="special-note note-u">霉蛋：限制重抽 / 可反弹他人 / 自己胡牌番数 +1（可与锦鲤叠至 7 番）</div>';

      var cardHtml;
      if (card) {
        cardHtml = '<div class="card-wrap' + (pending ? ' pending-glow' : '') + '">' + ruleCardHtml(card, { anim: anim }) +
          (pending ? '<div class="card-ribbon">' + (pendingK ? '锦鲤选牌中' : '霉蛋反弹中') + '</div>' : '') + '</div>';
      } else if (st.phase === 'lobby' || !r) {
        cardHtml = '<div class="rule-placeholder"><div class="tile-back">牌</div><div>等待发牌</div></div>';
      } else {
        cardHtml = '<div class="rule-placeholder small"><div>本局旁观</div><small>下一局参与抽卡</small></div>';
      }

      var pity = pityInfo(p.highMiss);
      var missVal = Math.min(8, Math.max(0, parseInt(p.highMiss || 0, 10) || 0));
      var buffStreak = Math.min(3, p.buffStreak || 0);
      var restrStreak = Math.min(3, p.restrStreak || 0);

      var classes = 'player-card' +
        (isMe ? ' is-me' : '') +
        (pending ? ' is-pending' : '') +
        (sp && sp.koyomi ? ' active-koyomi' : '') +
        (sp && sp.unlucky ? ' active-unlucky' : '') +
        (card && card.high ? ' has-high' : '');
      html += '<article class="' + classes + '" style="--pc-a:' + col.a + ';--pc-b:' + col.b + ';--pc-ink:' + col.c + '">' +
        '<div class="player-head">' +
          '<div class="avatar" style="background:linear-gradient(145deg,' + col.a + ',' + col.b + ')">' + esc((p.name || '?').slice(0, 1)) + '</div>' +
          '<div class="player-id">' +
            '<div class="player-name">' + esc(p.name) +
              (isMe ? '<span class="me-tag">你</span>' : '') +
              (isHostP ? '<span class="host-tag">房主</span>' : '') +
            '</div>' +
            '<div class="player-sub">' + (isMe ? '你的手机' : '牌友') + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="badge-row">' + badges + '</div>' +
        specialNote +
        cardHtml +
        '<div class="player-meta">' +
          '<div class="pity-block ' + pity.cls + '">' +
            '<div class="pity-head"><span>高卡保底</span><b>' + esc(pity.label) + '</b></div>' +
            pityPips(missVal, pity.cls) +
          '</div>' +
          '<div class="streak-row">' +
            '<div class="streak w"><span>福利连抽</span><span class="streak-pips">' + streakPips(buffStreak, 'w') + '</span></div>' +
            '<div class="streak r"><span>限制连抽</span><span class="streak-pips">' + streakPips(restrStreak, 'r') + '</span></div>' +
          '</div>' +
        '</div>' +
      '</article>';
    }
    grid.innerHTML = html;
  }

  function renderChoicePanel(st) {
    var panel = $('choicePanel');
    var r = st.round;
    if (!r || (st.phase !== 'koyomi' && st.phase !== 'unlucky')) {
      panel.hidden = true; panel.innerHTML = ''; return;
    }
    var me = playerById(app.myPlayerId);
    if (!me) { panel.hidden = true; panel.innerHTML = ''; return; }
    var html = '';
    if (st.phase === 'koyomi') {
      if (r.pendingKoyomi.indexOf(me.id) < 0) {
        var waitNames = r.pendingKoyomi.map(playerNameById).join('、');
        html = '<div class="choice-card waiting"><div class="waiting-spin"></div><div><b>等待 ' + esc(waitNames) + ' 选择锦鲤规则…</b><small>房主也可以点「跳过未选择」让未选玩家默认保留</small></div></div>';
      } else {
        var curId = r.finalCards[me.id];
        var curCard = getCard(curId);
        var othersUsed = st.players.filter(function (p) { return p.id !== me.id; }).map(function (p) { return r.finalCards[p.id]; });
        var opts = RULES.high_welfare.filter(function (c) { return othersUsed.indexOf(c.id) < 0 && c.id !== curId; });
        html = '<div class="choice-card koyomi-choice">' +
          '<div class="choice-head"><div class="choice-kicker">锦鲤身份 · 生效中</div><h3>选择你的本局规则</h3>' +
          '<p>保留当前抽到的规则，或替换为 1 条本轮未被其他玩家使用的高福利（抽到的高福利也可保留）。</p></div>' +
          '<div class="choice-current"><span>当前规则</span>' + ruleMiniHtml(curCard) + '<small>' + esc(curCard ? curCard.text : '') + '</small></div>' +
          '<button class="btn gold big choice-keep" data-koyomi="__keep__">保留当前规则 · 不替换</button>' +
          '<div class="choice-options-title">可替换的高福利（' + opts.length + ' 张）</div>' +
          '<div class="choice-options">' +
            opts.map(function (c) {
              return '<button class="option-card card-high-welfare" data-koyomi="' + esc(c.id) + '">' +
                '<div class="option-head"><span class="option-name">' + esc(c.name || c.id) + '</span><span class="option-tag">高福利</span></div>' +
                '<div class="option-text">' + esc(c.text) + '</div>' +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>';
      }
    } else if (st.phase === 'unlucky') {
      if (r.pendingUnlucky.indexOf(me.id) < 0) {
        var waitNamesU = r.pendingUnlucky.map(playerNameById).join('、');
        html = '<div class="choice-card waiting"><div class="waiting-spin"></div><div><b>等待 ' + esc(waitNamesU) + ' 发动霉运反弹…</b><small>房主也可以点「跳过未选择」让未选玩家默认放弃</small></div></div>';
      } else {
        var others = st.players.filter(function (p) { return p.id !== me.id; });
        html = '<div class="choice-card unlucky-choice">' +
          '<div class="choice-head"><div class="choice-kicker">霉蛋身份 · 生效中</div><h3>霉运反弹 · 指定一名玩家</h3>' +
          '<p>指定另一名玩家，将其本轮最终规则替换为 1 条随机未使用限制（普通限制或高限制）。也可以放弃，只保留自己的霉蛋效果。</p></div>' +
          '<div class="choice-targets">' +
            others.map(function (p) {
              var cc = COLORS[(p.color || 0) % COLORS.length];
              var tgtCard = getCard(r.finalCards[p.id]);
              return '<button class="target-btn" data-rebound="' + esc(p.id) + '" style="--pc-a:' + cc.a + ';--pc-b:' + cc.b + '">' +
                '<span class="target-avatar" style="background:linear-gradient(145deg,' + cc.a + ',' + cc.b + ')">' + esc((p.name || '?').slice(0, 1)) + '</span>' +
                '<span class="target-info"><b>' + esc(p.name) + '</b><small>当前：' + esc(tgtCard ? (tgtCard.type + (tgtCard.name ? ' · ' + tgtCard.name : '')) : '无') + '</small></span>' +
                '<span class="target-arrow">反弹 →</span>' +
              '</button>';
            }).join('') +
          '</div>' +
          '<button class="btn ghost big choice-skip" data-rebound="__skip__">放弃反弹 · 只保留自己的霉蛋效果</button>' +
        '</div>';
      }
    }
    panel.innerHTML = html;
    panel.hidden = false;
    var roundNo = st.roundNo, phase = st.phase;
    panel.querySelectorAll('[data-koyomi]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        initAudio(); sfx('click');
        var v = btn.getAttribute('data-koyomi');
        panel.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
        sendAction('chooseKoyomi', { value: v === '__keep__' ? null : v });
        setTimeout(function () {
          if (app.state && app.state.phase === phase && app.state.roundNo === roundNo && !panel.hidden) {
            panel.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
          }
        }, 2600);
      });
    });
    panel.querySelectorAll('[data-rebound]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        initAudio(); sfx('click');
        var tid = btn.getAttribute('data-rebound');
        panel.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
        sendAction('rebound', { targetId: tid === '__skip__' ? null : tid });
        setTimeout(function () {
          if (app.state && app.state.phase === phase && app.state.roundNo === roundNo && !panel.hidden) {
            panel.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
          }
        }, 2600);
      });
    });
  }

  function renderHostDock(st) {
    var dock = $('hostDock');
    if (!app.isHost) { dock.hidden = true; return; }
    dock.hidden = false;
    var mainBtn = $('btnHostMain'), skipBtn = $('btnHostSkip'), hint = $('hostHint');
    skipBtn.hidden = true;
    mainBtn.disabled = false;
    if (st.phase === 'lobby') {
      mainBtn.textContent = '开始第 1 局';
      mainBtn.disabled = st.players.length < 4;
      hint.textContent = st.players.length < 4 ? ('还差 ' + (4 - st.players.length) + ' 位牌友入座（需要 4 人）') : '4 人已到齐，点击开始抽卡';
    } else if (st.phase === 'playing') {
      mainBtn.textContent = '下一局 · 继续';
      hint.textContent = '本局结束后点这里重新抽 4 张';
    } else if (st.phase === 'koyomi' || st.phase === 'unlucky') {
      mainBtn.textContent = '等待玩家选择…';
      mainBtn.disabled = true;
      skipBtn.hidden = false;
      skipBtn.textContent = st.phase === 'koyomi' ? '跳过未选（默认保留）' : '跳过未选（默认放弃）';
      var pendingList = st.round ? (st.phase === 'koyomi' ? st.round.pendingKoyomi : st.round.pendingUnlucky) : [];
      var hostPending = pendingList && pendingList.indexOf(app.myPlayerId) >= 0;
      hint.textContent = hostPending ? '你也在等待队列中：请在上方做出选择，或让其他玩家先选' : '等待对应玩家在各自手机上完成选择';
    } else if (st.phase === 'scratch') {
      mainBtn.textContent = '直接刮开彩蛋';
      hint.textContent = '所有手机都能一起刮；房主也可直接一键刮开';
    } else {
      mainBtn.textContent = '继续';
      hint.textContent = '';
    }
  }

  /* ===================== 特效 ===================== */
  function resizeFx() {
    var c = $('fxCanvas');
    if (!c) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    fx.dpr = dpr;
    c.width = Math.floor(window.innerWidth * dpr);
    c.height = Math.floor(window.innerHeight * dpr);
    c.style.width = window.innerWidth + 'px';
    c.style.height = window.innerHeight + 'px';
  }
  function initFx() {
    resizeFx();
    window.addEventListener('resize', resizeFx);
  }
  function launchConfetti(count) {
    var c = $('fxCanvas');
    if (!c) return;
    var dpr = fx.dpr || 1;
    var colors = ['#f6d58a', '#e8b84a', '#d65a45', '#5ec7b3', '#f7efe0', '#9b7be0', '#ffdf9a'];
    count = count || 120;
    for (var i = 0; i < count; i++) {
      fx.particles.push({
        x: window.innerWidth * (0.15 + Math.random() * 0.7) * dpr,
        y: window.innerHeight * 0.22 * dpr,
        vx: (Math.random() - 0.5) * 10 * dpr,
        vy: (-Math.random() * 9 - 2) * dpr,
        g: 0.22 * dpr,
        size: (Math.random() * 7 + 4) * dpr,
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.3,
        life: 1,
        shape: Math.random() < 0.4 ? 'rect' : 'circle'
      });
    }
    if (!fx.running) { fx.running = true; requestAnimationFrame(fxTick); }
  }
  function fxTick() {
    var c = $('fxCanvas');
    var ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    for (var i = fx.particles.length - 1; i >= 0; i--) {
      var p = fx.particles[i];
      p.vy += p.g; p.x += p.vx; p.y += p.vy; p.vx *= 0.995; p.rot += p.vr; p.life -= 0.012;
      if (p.life <= 0 || p.y > c.height + 50) { fx.particles.splice(i, 1); continue; }
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      if (p.shape === 'rect') ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
      else { ctx.beginPath(); ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
    }
    if (fx.particles.length) requestAnimationFrame(fxTick);
    else { fx.running = false; ctx.clearRect(0, 0, c.width, c.height); }
  }

  var bannerQueue = [];
  var bannerBusy = false;
  var bannerTimer = null;
  var bannerEpoch = 0;
  function clearBanners() {
    bannerEpoch++;
    bannerQueue = [];
    bannerBusy = false;
    if (bannerTimer) { clearTimeout(bannerTimer); bannerTimer = null; }
    var layer = $('specialLayer');
    if (layer) layer.innerHTML = '';
  }
  function enqueueBanner(kind, title, sub, opts) {
    bannerQueue.push({ kind: kind, title: title, sub: sub, opts: opts || {} });
    if (!bannerBusy) {
      bannerBusy = true;
      var ep = bannerEpoch;
      setTimeout(function () { if (ep === bannerEpoch) nextBanner(); }, 0);
    }
  }
  function nextBanner() {
    var layer = $('specialLayer');
    if (!layer) return;
    bannerBusy = false;
    if (!bannerQueue.length) return;
    var b = bannerQueue.shift();
    bannerBusy = true;
    var ep = bannerEpoch;
    while (layer.firstChild) layer.removeChild(layer.firstChild);
    var kind = b.kind;
    var char = '运';
    if (kind === 'koyomi') char = '鲤';
    else if (kind === 'unlucky') char = '霉';
    else if (kind === 'high-welfare') char = '福';
    else if (kind === 'high-restriction') char = '限';
    else if (kind === 'egg') char = '彩';
    var el = document.createElement('div');
    el.className = 'special-banner kind-' + kind;
    el.innerHTML = '<div class="sb-tile">' + char + '</div>' +
      '<div class="sb-text"><div class="sb-title">' + esc(b.title) + '</div>' +
      (b.sub ? '<div class="sb-sub">' + esc(b.sub) + '</div>' : '') + '</div>';
    layer.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    if (b.opts.sfx) sfx(b.opts.sfx);
    if (b.opts.vibrate) vibrate(b.opts.vibrate);
    var dur = b.opts.duration || 2200;
    bannerTimer = setTimeout(function () {
      if (ep !== bannerEpoch) return;
      bannerTimer = null;
      el.classList.remove('show');
      el.classList.add('out');
      setTimeout(function () {
        if (ep !== bannerEpoch) return;
        if (el.parentNode) el.parentNode.removeChild(el);
        bannerBusy = false;
        nextBanner();
      }, 300);
    }, dur);
  }

  function handleEffects(prev, next) {
    var firstRender = !prev;
    var isNewRound = next.roundNo > 0 && next.round && (!prev || next.roundNo !== prev.roundNo || !prev.round);
    if (isNewRound) {
      app.ui.seenCards = {};
      clearBanners();
      if (app.scratch.mode === 'reveal') closeScratchOverlay();
      if (!firstRender) {
        setTimeout(function () {
          if (app.state && app.state.roundNo === next.roundNo) {
            try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
          }
        }, 60);
        var r = next.round;
        var items = [];
        next.players.forEach(function (p) {
          var sp = r.special && r.special[p.id];
          if (sp && sp.koyomi) {
            items.push({
              kind: 'koyomi', title: '锦鲤降临 · ' + p.name,
              sub: '本局全场胡牌番数 +1（可破 5 番上限）· 可选高福利替换',
              opts: { duration: 2300, sfx: 'special', vibrate: [40, 30, 40] }
            });
          }
          if (sp && sp.unlucky) {
            items.push({
              kind: 'unlucky', title: '霉蛋觉醒 · ' + p.name,
              sub: '免疫限制重抽 · 可反弹他人 · 自己番数 +1（叠锦鲤至 7 番）',
              opts: { duration: 2300, sfx: 'unlucky', vibrate: [60, 40, 60] }
            });
          }
        });
        var highItems = [];
        next.players.forEach(function (p) {
          var c = getCard(r.finalCards[p.id]);
          if (c && c.high) {
            var isW = c.kind === 'welfare';
            highItems.push({
              kind: isW ? 'high-welfare' : 'high-restriction',
              title: (isW ? '高福利 · ' : '高限制 · ') + (c.name || ''),
              sub: p.name + ' · ' + shortText(c.text, 30),
              opts: { duration: 1850, sfx: isW ? 'high' : 'highDark' }
            });
          }
        });
        if (highItems.length > 3) {
          var extraHigh = highItems.length - 2;
          highItems = highItems.slice(0, 2);
          highItems.push({ kind: 'high-welfare', title: '高卡连发 ×' + (extraHigh + 2), sub: '多张高卡同时降临，快看各自牌面', opts: { duration: 1800, sfx: 'high' } });
        }
        items = items.concat(highItems);
        (r.triggers || []).forEach(function (t) {
          var pp = null;
          for (var k = 0; k < next.players.length; k++) if (next.players[k].id === t.playerId) pp = next.players[k];
          if (!pp) return;
          var isK = t.type === 'koyomi';
          items.push({
            kind: isK ? 'koyomi' : 'unlucky',
            title: (isK ? '锦鲤蓄力 · ' : '霉蛋蓄力 · ') + pp.name,
            sub: isK ? '连续 3 次抽到福利 → 下一局获得锦鲤身份' : '连续 3 次抽到限制 → 下一局获得霉蛋身份',
            opts: { duration: 2000, sfx: isK ? 'special' : 'unlucky' }
          });
        });
        setTimeout(function () {
          if (!app.state || app.state.roundNo !== next.roundNo) return;
          clearBanners();
          sfx('deal');
          items.forEach(function (it) { enqueueBanner(it.kind, it.title, it.sub, it.opts); });
        }, 260);
      }
    } else if (prev && next.round && prev.round) {
      var pr = prev.round, nr = next.round;
      if (prev.phase !== 'scratch' && next.phase === 'scratch' && nr.egg && !nr.eggRevealed) {
        sfx('scratch'); vibrate([30, 40, 30]);
      }
      if (prev.phase === 'scratch' && next.phase === 'playing' && nr.eggRevealed) {
        if (app.scratch.mode !== 'reveal') showEggRevealForRound(nr);
      }
    }
  }

  /* ===================== 刮刮卡 ===================== */
  function setupScratchCanvas() {
    var canvas = $('scratchCanvas');
    var w = canvas.width = 720, h = canvas.height = 420;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    app.scratch.ctx = ctx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    var g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#e8eef1');
    g.addColorStop(0.22, '#aebbc3');
    g.addColorStop(0.48, '#f6f8f9');
    g.addColorStop(0.72, '#98a7b0');
    g.addColorStop(1, '#dbe3e7');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    for (var x = -h; x < w + h; x += 28) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 9;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + h, h); ctx.stroke();
    }
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 0.11;
    ctx.fillStyle = '#0b3a33';
    for (var yy = 46; yy < h; yy += 76) {
      for (var xx = 46; xx < w; xx += 76) {
        ctx.beginPath(); ctx.arc(xx, yy, 15, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(8,48,42,0.76)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 58px "Noto Serif SC", "Songti SC", "SimSun", "Microsoft YaHei", serif';
    ctx.fillText('✦ 刮开彩蛋 ✦', w / 2, h / 2 - 22);
    ctx.font = '24px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(8,48,42,0.52)';
    ctx.fillText('用手指来回刮开涂层 · 也可直接一键刮开', w / 2, h / 2 + 46);
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 7;
    ctx.strokeRect(10, 10, w - 20, h - 20);
    app.scratch.revealing = false;
    app.scratch.moved = 0;
    app.scratch.lastCheck = 0;
    bindScratchEvents();
  }
  function canvasPoint(e) {
    var c = $('scratchCanvas');
    var rect = c.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (c.width / Math.max(1, rect.width)),
      y: (e.clientY - rect.top) * (c.height / Math.max(1, rect.height))
    };
  }
  function scratchAt(x, y) {
    var ctx = app.scratch.ctx;
    if (!ctx) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(x, y, 40, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  function bindScratchEvents() {
    if (app.scratch.bound) return;
    app.scratch.bound = true;
    var c = $('scratchCanvas');
    var drawing = false, last = null;
    c.addEventListener('pointerdown', function (e) {
      if (app.scratch.mode !== 'scratch') return;
      e.preventDefault();
      initAudio(); sfx('scratch');
      drawing = true;
      last = canvasPoint(e);
      scratchAt(last.x, last.y);
      try { c.setPointerCapture(e.pointerId); } catch (err) {}
      checkScratch(true);
    }, { passive: false });
    c.addEventListener('pointermove', function (e) {
      if (!drawing || app.scratch.mode !== 'scratch') return;
      e.preventDefault();
      var p = canvasPoint(e);
      if (last) {
        var dx = p.x - last.x, dy = p.y - last.y;
        var dist = Math.sqrt(dx * dx + dy * dy);
        var steps = Math.max(1, Math.ceil(dist / 18));
        for (var i = 1; i <= steps; i++) scratchAt(last.x + dx * i / steps, last.y + dy * i / steps);
        app.scratch.moved += dist;
      }
      last = p;
      var now = performance.now();
      if (now - app.scratch.lastCheck > 160) {
        app.scratch.lastCheck = now;
        checkScratch(false);
      }
    }, { passive: false });
    function end(e) {
      if (!drawing) return;
      drawing = false; last = null;
      try { c.releasePointerCapture(e.pointerId); } catch (err) {}
      if (app.scratch.mode === 'scratch') checkScratch(true);
    }
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.style.touchAction = 'none';
  }
  function checkScratch(forceFinal) {
    if (app.scratch.mode !== 'scratch' || app.scratch.revealing) return;
    var c = $('scratchCanvas');
    var ctx = app.scratch.ctx;
    if (!ctx) return;
    var w = c.width, h = c.height, data;
    try { data = ctx.getImageData(0, 0, w, h).data; }
    catch (e) { if (forceFinal && app.scratch.moved > 900) requestScratchReveal(); return; }
    var total = 0, clear = 0, step = 16;
    for (var y = 8; y < h; y += step) {
      for (var x = 8; x < w; x += step) {
        total++;
        var idx = (Math.floor(y) * w + Math.floor(x)) * 4;
        if (data[idx + 3] < 60) clear++;
      }
    }
    var ratio = total ? clear / total : 0;
    if (ratio >= 0.36 || (forceFinal && ratio >= 0.25) || app.scratch.moved > 2700) requestScratchReveal();
  }
  function requestScratchReveal() {
    if (app.scratch.revealing) return;
    var st = app.state;
    if (!st || st.phase !== 'scratch' || !st.round || !st.round.egg || st.round.eggRevealed) return;
    app.scratch.revealing = true;
    var btn = $('btnScratchReveal');
    if (btn) btn.disabled = true;
    sendAction('scratchReveal');
    setTimeout(function () {
      if (app.scratch.mode === 'scratch') {
        app.scratch.revealing = false;
        if (btn) btn.disabled = false;
      }
    }, 2600);
  }
  function openScratchForRound(round) {
    app.scratch.mode = 'scratch';
    app.scratch.key = round.number + ':' + (round.egg ? round.egg.id : '');
    var ov = $('scratchOverlay');
    ov.classList.remove('hidden');
    $('scratchCard').classList.remove('is-revealed');
    $('eggReveal').classList.add('hidden');
    $('scratchCanvas').classList.remove('hidden');
    $('scratchHint').classList.remove('hidden');
    $('btnScratchReveal').textContent = '✨ 一键刮开';
    $('btnScratchReveal').disabled = false;
    app.scratch.revealing = false;
    setupScratchCanvas();
  }
  function showEggRevealForRound(round) {
    if (!round || !round.egg) return;
    app.scratch.mode = 'reveal';
    app.scratch.key = round.number + ':' + round.egg.id;
    var ov = $('scratchOverlay');
    ov.classList.remove('hidden');
    $('scratchCard').classList.add('is-revealed');
    var egg = getCard(round.egg.id) || round.egg;
    var target = playerById(round.egg.targetId);
    $('eggName').textContent = egg.name || '彩蛋';
    $('eggText').textContent = egg.text || '';
    $('eggTarget').textContent = target ? ('命中：' + target.name + ' 的规则被彩蛋替换') : '命中一名玩家';
    $('eggReveal').classList.remove('hidden');
    $('scratchCanvas').classList.add('hidden');
    $('scratchHint').classList.add('hidden');
    $('btnScratchReveal').disabled = false;
    $('btnScratchReveal').textContent = '太刺激了，继续 →';
    launchConfetti(170);
    sfx('reveal');
    vibrate([80, 50, 80, 50, 160]);
  }
  function closeScratchOverlay() {
    var ov = $('scratchOverlay');
    if (!ov) return;
    ov.classList.add('hidden');
    app.scratch.mode = null;
    app.scratch.key = null;
    app.scratch.revealing = false;
    var card = $('scratchCard');
    if (card) card.classList.remove('is-revealed');
    var reveal = $('eggReveal');
    if (reveal) reveal.classList.add('hidden');
    var canvas = $('scratchCanvas');
    if (canvas) canvas.classList.remove('hidden');
    var hint = $('scratchHint');
    if (hint) hint.classList.remove('hidden');
    var btn = $('btnScratchReveal');
    if (btn) { btn.textContent = '✨ 一键刮开'; btn.disabled = false; }
  }
  function onScratchButtonClick() {
    var st = app.state;
    if (!st) return;
    if (st.phase === 'scratch' && st.round && st.round.egg && !st.round.eggRevealed) {
      initAudio(); sfx('click');
      requestScratchReveal();
    } else {
      sfx('click');
      closeScratchOverlay();
    }
  }
  function renderAmbient(st) {
    var r = st.round;
    if (st.phase === 'scratch' && r && r.egg && !r.eggRevealed) {
      var key = r.number + ':' + r.egg.id;
      if (app.scratch.mode !== 'scratch' || app.scratch.key !== key) openScratchForRound(r);
    } else if (app.scratch.mode === 'scratch') {
      closeScratchOverlay();
    }
  }

  /* ===================== 弹窗内容 ===================== */
  function openInviteModal() {
    if (!app.state) return;
    var code = app.roomCode;
    var base = location.origin + location.pathname;
    var url = base + '?room=' + encodeURIComponent(code);
    var html = '<div class="invite-wrap">' +
      '<div class="invite-code-label">房间号</div>' +
      '<div class="invite-code">' + esc(code) + '</div>' +
      '<div class="invite-qr" id="inviteQr"></div>' +
      '<div class="invite-link">' + esc(url) + '</div>' +
      '<div class="invite-actions">' +
        '<button class="btn jade" id="btnCopyInvite">复制邀请链接</button>' +
        '<button class="btn ghost" id="btnCopyCode2">只复制房间号</button>' +
      '</div>' +
      '<p class="tiny">牌友打开链接会自动填入房间号；无论流量还是 Wi-Fi，只要联网就能加入同一房间。</p>' +
      '</div>';
    openModal('邀请牌友', html, { wide: false });
    var qrEl = $('inviteQr');
    if (qrEl && window.QRCode && /^https?:/.test(location.protocol)) {
      qrEl.innerHTML = '';
      try {
        new QRCode(qrEl, {
          text: url, width: 190, height: 190,
          colorDark: '#071b18', colorLight: '#f7efdf',
          correctLevel: QRCode.CorrectLevel ? QRCode.CorrectLevel.M : 1
        });
      } catch (e) { qrEl.innerHTML = '<span class="tiny">二维码生成失败，可复制链接邀请</span>'; }
    } else if (qrEl) {
      qrEl.innerHTML = '<span class="tiny">部署到网页后显示二维码，也可直接复制链接或房间号</span>';
    }
    $('btnCopyInvite').addEventListener('click', function () { copyText(url, '邀请链接已复制'); });
    $('btnCopyCode2').addEventListener('click', function () { copyText(code, '房间号已复制'); });
  }

  function openRulesModal(tab) {
    app.ui.rulesTab = tab || app.ui.rulesTab || 'high_welfare';
    renderRulesModal();
  }
  function rulesGuideHtml() {
    return '<div class="guide">' +
      '<div class="guide-card"><h4>每局怎么抽？</h4><ul>' +
        '<li>主牌池 66 张：33 福利 + 33 限制，其中高福利 6 张、高限制 6 张。</li>' +
        '<li>每局 4 人分别从完整的 66 张主牌池抽取，4 张互不重复；下一局重新从 66 张抽 4 张，不消耗牌池。</li>' +
        '<li>每人每局最终只有 1 条规则。</li>' +
      '</ul></div>' +
      '<div class="guide-card gold"><h4>个人高卡保底</h4><ul>' +
        '<li>初始每张高卡对每个人的权重为 1.1（普通卡权重 1）；连续未出高卡达到 4 / 5 / 6 / 7 局时，权重提升为 1.35 / 1.60 / 1.85 / 2.10。</li>' +
        '<li>连续 8 局未出高卡（按每局基础抽卡结果计数），下一次（第 9 抽）必出高卡；抽到任意高卡（高福利或高限制）后保底重置。</li>' +
        '<li>按此规则，24 局内每人约有 90% 概率体验到至少 4 张高卡。</li>' +
      '</ul></div>' +
      '<div class="guide-card koyomi"><h4>锦鲤 · 连续 3 次福利</h4><ul>' +
        '<li>连续 3 次抽到福利（按基础抽卡结果）→ 连抽计数清零，下一局获得锦鲤身份。</li>' +
        '<li>正常抽 1 张，可选择保留，或替换为 1 条本轮未被其他玩家使用的高福利（抽到的高福利也可保留）。</li>' +
        '<li>该局所有玩家胡牌番数 +1，可破 5 番上限。</li>' +
      '</ul></div>' +
      '<div class="guide-card unlucky"><h4>霉蛋 · 连续 3 次限制</h4><ul>' +
        '<li>连续 3 次抽到限制（按基础抽卡结果）→ 连抽计数清零，下一局获得霉蛋身份。</li>' +
        '<li>抽到限制就放回主牌池重抽，直到抽到福利（无自选）。</li>' +
        '<li>可指定另一名玩家，将其本轮最终规则替换为 1 条随机未使用限制（严格一人一条）；也可以放弃。</li>' +
        '<li>自己胡牌番数 +1，可与锦鲤叠加至最高 7 番。</li>' +
      '</ul></div>' +
      '<div class="guide-card egg"><h4>彩蛋池 · 24 球刮刮乐</h4><ul>' +
        '<li>独立彩蛋池 24 球 = 6 种彩蛋 × 2 + 空白球 × 12；每局摸 1 球不放回，24 局一轮恰好触发 12 次（每种彩蛋 2 次），摸完后下一局重洗。</li>' +
        '<li>摸到彩蛋球 → 全场手机一起弹出刮刮卡；刮开后随机选 1 名玩家，将其最终规则替换为这条彩蛋。</li>' +
        '<li>锦鲤 / 霉蛋的身份效果不会被彩蛋或霉运反弹取消；每局最多触发 1 个彩蛋；空白球则本局无彩蛋。</li>' +
        '<li>期望：28 局约 14 次、30 局约 15 次、32 局约 16 次彩蛋。</li>' +
      '</ul></div>' +
      '<div class="guide-card"><h4>流程与备注</h4><ul>' +
        '<li>流程：抽 4 张 → 霉蛋免疫重抽 → 锦鲤选牌 → 霉蛋反弹 → 摸彩蛋球/刮刮卡 → 本局按最终规则开打。</li>' +
        '<li>App 只负责规则抽取、全桌同步、特殊身份与彩蛋提示；实体牌局由牌桌按成都川麻规则自行结算，App 不自动计分。</li>' +
        '<li>结算完后房主点「下一局 · 继续」，重新从 66 张主牌池独立抽 4 张。</li>' +
      '</ul></div>' +
      '</div>';
  }

  function renderRulesModal() {
    var tabs = [
      ['guide', '机制说明', ''],
      ['high_welfare', '高福利', 6], ['high_restriction', '高限制', 6],
      ['ordinary_welfare', '福利', 27], ['ordinary_restriction', '限制', 27],
      ['easter_eggs', '彩蛋', 6]
    ];
    var cur = app.ui.rulesTab || 'guide';
    var listHtml;
    if (cur === 'guide') {
      listHtml = rulesGuideHtml();
    } else {
      var items = RULES[cur] || [];
      listHtml = items.map(function (c, idx) {
        var isHigh = String(c.type || '').indexOf('高') === 0;
        var isEgg = cur === 'easter_eggs';
        var cls = isEgg ? 'egg' : (cur.indexOf('welfare') >= 0 ? 'welfare' : 'restriction');
        if (isHigh) cls = cur.indexOf('welfare') >= 0 ? 'high-welfare' : 'high-restriction';
        return '<div class="rule-lib-card card-' + cls + '">' +
          '<div class="rule-lib-top"><span class="rule-lib-type">' + esc(c.type || '') + '</span>' +
          ((isHigh || isEgg) && c.name ? '<span class="rule-lib-name">' + esc(c.name) + '</span>' : '<span class="rule-lib-idx">#' + String(idx + 1).padStart(2, '0') + '</span>') +
          '</div>' +
          '<div class="rule-lib-text">' + esc(c.text || '') + '</div>' +
          '</div>';
      }).join('');
    }
    var tabsHtml = tabs.map(function (t) {
      return '<button class="rules-tab' + (cur === t[0] ? ' active' : '') + '" data-rtab="' + t[0] + '">' + t[1] + (t[2] !== '' ? ' <small>' + t[2] + '</small>' : '') + '</button>';
    }).join('');
    var html = '<div class="rules-wrap">' +
      '<div class="rules-tabs">' + tabsHtml + '</div>' +
      '<div class="rules-list">' + listHtml + '</div>' +
      '<div class="rules-foot">主牌池 66 张：33 福利 + 33 限制（高福利 6 / 高限制 6）；每局 4 人独立从 66 张随机抽 4 张不重复。彩蛋池 24 球 = 6 种彩蛋×2 + 空白×12，每局摸 1 球不放回，24 局一轮。</div>' +
      '</div>';
    openModal('66+6 规则库', html, { wide: true });
    app.ui.modalKind = 'rules';
    document.querySelectorAll('[data-rtab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        app.ui.rulesTab = btn.getAttribute('data-rtab');
        sfx('click');
        renderRulesModal();
      });
    });
  }

  function openHistoryModal() {
    if (!app.state) return;
    var st = app.state;
    var html = '';
    if (!st.history || !st.history.length) {
      html = '<div class="empty-state">还没有完成的对局记录。<br>每局进入「本局进行中」后，会把 4 人的最终规则、特殊身份和彩蛋结果记在这里。</div>';
    } else {
      html = '<div class="history-list">' + st.history.map(function (h) {
        var rows = st.players.map(function (p) {
          var cid = h.cards && h.cards[p.id];
          if (!cid) return '';
          var c = getCard(cid);
          var cls = cardClass(c);
          return '<div class="history-row">' +
            '<span class="history-player">' + esc(p.name) + '</span>' +
            '<span class="history-rule card-' + cls + '">' + esc(c ? ((c.type || '') + (c.name ? ' · ' + c.name : '')) : cid) + '</span>' +
            '<small class="history-text">' + esc(c ? shortText(c.text, 74) : '') + '</small>' +
            '</div>';
        }).join('');
        var sp = '';
        st.players.forEach(function (p) {
          var s = h.special && h.special[p.id];
          if (s && s.koyomi) sp += '<span class="history-badge k">' + esc(p.name) + ' · 锦鲤</span>';
          if (s && s.unlucky) sp += '<span class="history-badge u">' + esc(p.name) + ' · 霉蛋</span>';
        });
        var egg = h.egg ? '<div class="history-egg"><span>彩蛋</span><b>' + esc(h.egg.name) + '</b><small>命中：' + esc(playerNameById(h.egg.targetId)) + '</small></div>' : '';
        var t = new Date(h.time);
        var timeStr = isNaN(t.getTime()) ? '' : t.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        return '<div class="history-item">' +
          '<div class="history-head"><b>第 ' + h.roundNo + ' 局</b><span>' + esc(timeStr) + '</span></div>' +
          (sp ? '<div class="history-specials">' + sp + '</div>' : '') +
          '<div class="history-rows">' + rows + '</div>' + egg +
          '</div>';
      }).join('') + '</div>';
    }
    openModal('本场记录', html, { wide: true });
    app.ui.modalKind = 'history';
  }

  function askLeave() {
    if (!app.state) { leaveToHome(false); return; }
    if (app.state.players.length <= 1 && !app.isHost) { leaveToHome(true); return; }
    var isHost = app.isHost;
    var text = isHost
      ? '你是房主。离开后本房间会停止同步，牌友会看到房间关闭。确定离开吗？'
      : '离开后可以用房间号和同一牌桌名重新加入，本局若还在进行会等待你回来。';
    var html = '<div class="confirm-wrap"><p>' + text + '</p>' +
      '<div class="confirm-actions"><button class="btn ghost" id="btnCancelLeave">留下</button>' +
      '<button class="btn danger" id="btnConfirmLeave">确认离开</button></div></div>';
    openModal('离开房间？', html, {});
    $('btnCancelLeave').addEventListener('click', closeModal);
    $('btnConfirmLeave').addEventListener('click', function () { closeModal(); leaveToHome(true); });
  }

  /* ===================== 事件绑定 ===================== */
  function renderSoundButtons() {
    var btns = [$('btnSound'), $('btnHomeSound')];
    if (btns[0]) { btns[0].textContent = app.sound ? '声' : '静'; btns[0].classList.toggle('muted', !app.sound); }
    if (btns[1]) btns[1].textContent = '音效：' + (app.sound ? '开' : '关');
  }
  function toggleSound() {
    app.sound = !app.sound;
    try { localStorage.setItem('cmj_sound', app.sound ? '1' : '0'); } catch (e) {}
    renderSoundButtons();
    if (app.sound) { initAudio(); sfx('click'); }
    toast('音效已' + (app.sound ? '开启' : '关闭'), 'ok');
  }
  function bindEvents() {
    $('btnCreate').addEventListener('click', createRoom);
    $('btnJoin').addEventListener('click', function () { joinRoom($('nameInput').value, $('roomInput').value); });
    $('nameInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { if ($('roomInput').value.trim()) $('btnJoin').click(); else $('btnCreate').click(); } });
    $('roomInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('btnJoin').click(); });
    $('roomInput').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 4); });
    $('btnHomeRules').addEventListener('click', function () { openRulesModal('guide'); });
    $('btnHomeSound').addEventListener('click', toggleSound);

    $('btnLeave').addEventListener('click', askLeave);
    $('btnCopyCode').addEventListener('click', function () { copyText(app.roomCode || '', '房间号已复制'); });
    $('btnInvite').addEventListener('click', openInviteModal);
    $('btnRules').addEventListener('click', function () { openRulesModal('guide'); });
    $('btnHistory').addEventListener('click', openHistoryModal);
    $('btnSound').addEventListener('click', toggleSound);
    $('btnHostMain').addEventListener('click', function () {
      if (!app.isHost || !app.state) return;
      initAudio(); sfx('click');
      var st = app.state;
      if (st.phase === 'lobby' || st.phase === 'playing') hostStartNext();
      else if (st.phase === 'scratch') sendAction('scratchReveal');
    });
    $('btnHostSkip').addEventListener('click', function () { initAudio(); sfx('click'); hostSkipPending(); });
    $('btnScratchReveal').addEventListener('click', onScratchButtonClick);
    $('modalClose').addEventListener('click', closeModal);
    $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closeModal(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (app.scratch.mode === 'reveal') closeScratchOverlay();
        else if (app.ui.modalOpen) closeModal();
      }
    });
    // 允许用户手势激活音频
    document.addEventListener('pointerdown', function () { initAudio(); }, { passive: true });
  }

  function registerSW() {
    if (!('serviceWorker' in navigator) || !/^https?:/.test(location.protocol)) return;
    var doReg = function () { navigator.serviceWorker.register('./sw.js').catch(function () {}); };
    if (document.readyState === 'complete') doReg();
    else window.addEventListener('load', doReg);
  }

  async function init() {
    try {
      var res = await fetch('./rules.json', { cache: 'no-store' });
      RULES = await res.json();
    } catch (e) {
      document.body.innerHTML = '<div style="padding:40px;color:#f7efe0;font-family:sans-serif">规则文件加载失败，请刷新页面重试。</div>';
      return;
    }
    prepareRules();
    try { app.sound = localStorage.getItem('cmj_sound') !== '0'; } catch (e) {}
    try {
      var savedName = localStorage.getItem('cmj_name');
      if (savedName) $('nameInput').value = savedName;
    } catch (e) {}
    var q = new URLSearchParams(location.search);
    var qr = (q.get('room') || '').replace(/\D/g, '').slice(0, 4);
    if (qr) $('roomInput').value = qr;
    bindEvents();
    initFx();
    renderSoundButtons();
    updateHomeResume();
    registerSW();
  }

  // 调试/测试入口（只读或受控操作）
  window.CMJApp = {
    getState: function () { return app.state; },
    getApp: function () { return app; },
    hostStartNext: hostStartNext,
    hostSkipPending: hostSkipPending,
    openRulesModal: openRulesModal,
    openInviteModal: openInviteModal,
    openHistoryModal: openHistoryModal,
    createRoom: createRoom,
    joinRoom: joinRoom
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
