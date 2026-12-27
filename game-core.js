/* 川麻命运轮盘 · 纯逻辑核心（可在浏览器与 Node 中运行） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CMJCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_PITY = {
    base_weight: 1.1,
    soft_pity_after_misses: 4,
    soft_weight_step: 0.25,
    hard_pity_after_misses: 8
  };

  function mergePity(cfg) {
    var out = Object.assign({}, DEFAULT_PITY, cfg || {});
    out.soft_weights = (cfg && cfg.soft_weights) || { 4: 1.35, 5: 1.6, 6: 1.85, 7: 2.1 };
    return out;
  }

  function personalHighWeight(miss, cfg) {
    var c = mergePity(cfg);
    miss = Math.max(0, parseInt(miss || 0, 10) || 0);
    if (miss < c.soft_pity_after_misses) return c.base_weight;
    return Math.min(8, c.base_weight + c.soft_weight_step * (miss - c.soft_pity_after_misses + 1));
  }

  function isHardPity(miss, cfg) {
    var c = mergePity(cfg);
    return (parseInt(miss || 0, 10) || 0) >= c.hard_pity_after_misses;
  }

  function shuffle(arr, rng) {
    rng = rng || Math.random;
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function weightedIndex(weights, rng) {
    rng = rng || Math.random;
    var total = 0;
    for (var i = 0; i < weights.length; i++) total += weights[i];
    if (total <= 0) return -1;
    var x = rng() * total;
    var acc = 0;
    for (var k = 0; k < weights.length; k++) {
      acc += weights[k];
      if (x <= acc) return k;
    }
    return weights.length - 1;
  }

  /**
   * 每局基础抽卡：66 张主牌池，按玩家个人高卡权重 + 随机玩家顺序，无放回抽 4 张。
   * players: [{id, highMiss}]，函数不修改入参；返回 cardsByPlayer 与 nextHighMiss。
   */
  function drawBaseCards(allCards, players, pityCfg, rng) {
    rng = rng || Math.random;
    var cfg = mergePity(pityCfg);
    var remaining = allCards.slice();
    var order = shuffle(players.map(function (p) { return p.id; }), rng);
    var byId = {};
    players.forEach(function (p) { byId[p.id] = p; });
    var cards = {};
    var nextHighMiss = {};
    var detail = {};
    order.forEach(function (pid) {
      var p = byId[pid];
      var miss = Math.max(0, parseInt(p.highMiss || 0, 10) || 0);
      var hard = miss >= cfg.hard_pity_after_misses;
      var pick = -1;
      if (hard) {
        var highIdxs = [];
        for (var hi = 0; hi < remaining.length; hi++) if (remaining[hi].high) highIdxs.push(hi);
        if (highIdxs.length) pick = highIdxs[Math.floor(rng() * highIdxs.length)];
      }
      if (pick < 0) {
        var w = personalHighWeight(miss, cfg);
        var weights = remaining.map(function (c) { return c.high ? w : 1; });
        pick = weightedIndex(weights, rng);
      }
      var card = remaining.splice(pick, 1)[0];
      cards[pid] = card;
      detail[pid] = { usedHardPity: hard, weightBefore: personalHighWeight(miss, cfg), missBefore: miss };
      nextHighMiss[pid] = card.high ? 0 : miss + 1;
    });
    return { order: order, cards: cards, nextHighMiss: nextHighMiss, detail: detail };
  }

  function buildEasterBag(rules, rng) {
    rng = rng || Math.random;
    var pool = (rules && rules.easter_pool) || {};
    var copies = parseInt(pool.copies_each || 2, 10) || 2;
    var blanks = parseInt(pool.blank_balls || 12, 10) || 12;
    var eggs = (rules && rules.easter_eggs) || [];
    var bag = [];
    eggs.forEach(function (e) {
      for (var c = 0; c < copies; c++) {
        bag.push({ kind: 'egg', eggId: e.id, eggName: e.name, copy: c });
      }
    });
    for (var b = 0; b < blanks; b++) bag.push({ kind: 'blank', id: 'blank-' + b });
    return shuffle(bag, rng);
  }

  function drawEasterBall(bag, rules, rng) {
    rng = rng || Math.random;
    var b = Array.isArray(bag) ? bag.slice() : [];
    var reshuffled = false;
    if (!b.length) {
      b = buildEasterBag(rules, rng);
      reshuffled = true;
    }
    var ball = b.shift();
    return { ball: ball, bag: b, reshuffled: reshuffled };
  }

  function getEasterById(rules, id) {
    return ((rules && rules.easter_eggs) || []).find(function (e) { return e.id === id; }) || null;
  }

  return {
    DEFAULT_PITY: DEFAULT_PITY,
    mergePity: mergePity,
    personalHighWeight: personalHighWeight,
    isHardPity: isHardPity,
    shuffle: shuffle,
    weightedIndex: weightedIndex,
    drawBaseCards: drawBaseCards,
    buildEasterBag: buildEasterBag,
    drawEasterBall: drawEasterBall,
    getEasterById: getEasterById
  };
});
