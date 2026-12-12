/* global BallotModel, Booking, CacheLayer */
(function () {
  'use strict';

  var M = window.BallotModel;
  var B = window.Booking;
  var CACHE = new window.CacheLayer();

  // ------------------------------------------------------------------ state
  var state = {
    pieces: M.DEMO_PIECES.slice(),
    ballots: [],              // raw ballot objects, mutable (amendments)
    teacherCount: 128,
    seed: M.DEMO_SEED,
    mode: 'flush',            // 'flush' (weekly) | 'live' (on-view)
    rooms: { flush: null, live: null },
    sealed: false,
    viewLatency: null,        // ms to render current answer
    comparisonsShown: { flush: 0, live: 0 },
    maintenance: null,
    bookings: [],
    activeFloor: 'F1',
    viewVersion: 0,
    amendedBallot: null,
    viewingArchive: false,
    currentVersion: 0
  };

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ------------------------------------------------------------------ boot
  function boot() {
    state.maintenance = B.seedMaintenance();
    loadSimulation();

    // tab switching
    document.querySelectorAll('[data-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('[data-tab]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        document.querySelectorAll('[data-panel]').forEach(function (p) {
          p.hidden = p.getAttribute('data-panel') !== btn.getAttribute('data-tab');
        });
      });
    });

    $('recount').addEventListener('click', function () { recount(true); });
    $('seal').addEventListener('click', function () { state.sealed = true; recount(true); });
    $('amend').addEventListener('click', amendVote);
    $('resetBallots').addEventListener('click', function () { loadSimulation(); recount(true); });

    $('bookBtn').addEventListener('click', doBooking);
    document.querySelectorAll('[data-floor]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeFloor = btn.getAttribute('data-floor');
        document.querySelectorAll('[data-floor]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        renderFloors();
      });
    });

    $('modeFlush').addEventListener('click', function () { setMode('flush'); });
    $('modeLive').addEventListener('click', function () { setMode('live'); });

    recount(true);
  }

  function loadSimulation() {
    state.ballots = M.simulateBallots(state.pieces, state.teacherCount, state.seed);
    state.sealed = false;
    buildRooms();
  }

  function buildRooms() {
    var flush = new M.FlushRoom(state.pieces);
    flush.setBallots(state.ballots);
    var live = new M.OnViewRoom(state.pieces);
    live.setBallots(state.ballots);
    state.rooms.flush = flush;
    state.rooms.live = live;
  }

  function room() { return state.rooms[state.mode]; }

  function setMode(mode) {
    state.mode = mode;
    $('modeFlush').classList.toggle('active', mode === 'flush');
    $('modeLive').classList.toggle('active', mode === 'live');
    recount(false);
    renderAll();
  }

  // ------------------------------------------------------------------ counting
  // "Recount" frees/re-derives the table.  In flush mode it re-seals; in live
  // mode it drops the lazily-built cache so the next view pays the cost.
  function recount(userTriggered) {
    var t0 = performance.now();
    if (userTriggered) {
      // simulate a fresh table build so the timing is honest
      buildRooms();
    }
    var r = room();
    var pairs, status, meta;
    if (state.mode === 'flush') {
      if (state.sealed || userTriggered) r.seal();
      pairs = r.pairs(); status = r.status(); meta = r.meta();
      state.sealed = true; // the weekly room has laid the table out
    } else {
      pairs = r.pairs(); status = r.status(); meta = r.meta();
    }
    var t1 = performance.now();
    state.viewLatency = t1 - t0;
    state.comparisonsShown[state.mode] = r.comparisons;
    state.lastPairs = pairs;
    state.lastStatus = status;
    state.lastMeta = meta;

    // Freeze this verdict table into the room's version archive.  Both
    // schedules keep it, so any earlier reading can be restored later.
    var label = state.mode === 'flush'
      ? (state.sealed ? '封票排齐' : '未封票')
      : '随排随评';
    if (!state.viewingArchive) {
      var entry = r.snapshot(label);
      state.currentVersion = entry.version;
    }

    renderAll();
  }

  // ------------------------------------------------------------------ render
  function renderAll() {
    renderSummary();
    renderStatus();
    renderPairTable();
    renderBallotsNote();
    renderFloors();
    renderBookings();
    renderCounters();
    renderArchive();
  }

  function renderArchive() {
    var wrap = $('archiveList');
    if (!wrap) return;
    wrap.innerHTML = '';
    var r = room();
    var history = r.history || [];
    if (!history.length) {
      wrap.innerHTML = '<p class="muted small">尚无存档。</p>';
      return;
    }
    history.slice().reverse().forEach(function (h) {
      var row = el('div', 'archive-row' + (h.version === state.currentVersion ? ' current' : ''));
      var t = new Date(h.at);
      var hh = String(t.getHours()).padStart(2, '0') + ':' +
        String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
      row.innerHTML = '<span class="v">v' + h.version + '</span><span class="lb">' + h.label +
        '</span><span class="tm">' + hh + '</span>';
      row.title = '点击还原这一版的成对胜负';
      row.addEventListener('click', function () { restoreVersion(h.version); });
      wrap.appendChild(row);
    });
  }

  function restoreVersion(version) {
    var r = room();
    var snap = r.restore(version);
    if (!snap) return;
    state.viewingArchive = true;
    state.lastPairs = snap.pairs;
    state.lastStatus = snap.status;
    state.lastMeta = snap.meta;
    state.currentVersion = version;
    renderAll();
    toast('已还原到 v' + version + ' 的成对胜负（存档表，非当前票数）。');
    state.viewingArchive = false;
  }

  function renderSummary() {
    var meta = state.lastMeta || { blanks: 0, total: state.ballots.length };
    $('sumTotal').textContent = meta.total;
    $('sumBlank').textContent = meta.blanks;
    $('sumPairs').textContent = (state.lastPairs || []).length;
    var cleared = (state.lastStatus || []).filter(function (s) { return s.status === 'cleared'; });
    $('sumCleared').textContent = cleared.length ? cleared.map(function (s) { return s.id; }).join('、') : '暂无';
    var note = state.mode === 'flush'
      ? (state.sealed ? '封票后已把成对胜负排齐，查场地立即有答案。' : '尚未封票；计票室将在封票时把对照排齐。点“封票并排齐”。')
      : '随排随评：只保存每位老师的顺序，第一次查看评议时承担比较时间。';
    $('modeNote').textContent = note;
  }

  function renderStatus() {
    var wrap = $('statusChips');
    wrap.innerHTML = '';
    (state.lastStatus || []).forEach(function (s) {
      var chip = el('span', 'chip ' + s.status);
      chip.textContent = s.id + ' · ' + statusLabel(s.status);
      chip.title = '负场 ' + s.losses + ' · 持平/未分 ' + s.ties;
      wrap.appendChild(chip);
    });
  }

  function statusLabel(s) {
    return s === 'cleared' ? '取得资格' :
           s === 'out' ? '落选' :
           s === 'unresolved' ? '并列未分' :
           s === 'cycle' ? '循环持平' : s;
  }

  function renderPairTable() {
    var pairs = state.lastPairs || [];
    var body = $('pairBody');
    body.innerHTML = '';
    // sort for stable display by a,b index
    pairs.slice().sort(function (x, y) { return x.a - y.a || x.b - y.b; }).forEach(function (p) {
      var tr = el('tr');
      var iw = p.winner === p.a, il = p.winner === p.b;
      var nameA = el('td', 'pair-name' + (iw ? ' win' : ''), state.pieces[p.a]);
      var nameB = el('td', 'pair-name' + (il ? ' win' : ''), state.pieces[p.b]);
      var cellW = el('td', 'num');
      cellW.innerHTML = '<b>' + p.w + '</b><span> / ' + p.l + '</span>';
      var ties = el('td', 'num muted', String(p.ties));
      var marg = el('td', 'num ' + (p.margin > 0 ? 'pos' : p.margin < 0 ? 'neg' : 'zero'),
        (p.margin > 0 ? '+' : '') + p.margin);
      var verdict = el('td', 'verdict');
      if (p.winner == null) {
        verdict.className += ' tie';
        verdict.textContent = p.ties > 0 ? '并列' : '未分';
      } else {
        verdict.className += ' decided';
        verdict.textContent = state.pieces[p.winner] + ' 胜';
      }
      tr.append(nameA, nameB, cellW, ties, marg, verdict);
      body.appendChild(tr);
    });
    $('pairCount').textContent = pairs.length + ' 组比较';
  }

  function renderBallotsNote() {
    var note = $('ballotNote');
    var tied = state.ballots.filter(function (b) {
      var vals = Object.keys(b).map(function (k) { return b[k]; });
      return new Set(vals).size !== vals.length;
    }).length;
    note.textContent = '共 ' + state.ballots.length + ' 张选票，其中 ' +
      (state.lastMeta ? state.lastMeta.blanks : 0) + ' 张空票，' + tied + ' 张含并列（同一张票上并列不产生胜负）。';
  }

  function renderFloors() {
    var wrap = $('floorList');
    wrap.innerHTML = '';
    B.FLOORS.forEach(function (f) {
      var status = B.isUnderMaintenance(state.maintenance, f.id, 9 * 60, 10 * 60);
      var card = el('div', 'floor' + (state.activeFloor === f.id ? ' active' : ''));
      card.setAttribute('data-floor', f.id);
      card.innerHTML = '<b>' + f.name + '</b><span>' + f.id + '</span>' +
        '<em class="' + (status ? 'wax' : 'ok') + '">' + (status ? '打蜡中' : '可用') + '</em>';
      card.addEventListener('click', function () {
        state.activeFloor = f.id;
        renderFloors();
      });
      wrap.appendChild(card);
    });
  }

  function renderBookings() {
    var wrap = $('bookingList');
    wrap.innerHTML = '';
    if (!state.bookings.length) {
      wrap.innerHTML = '<p class="muted small">暂无预约。</p>';
      return;
    }
    state.bookings.slice().reverse().forEach(function (bk) {
      var row = el('div', 'booking');
      var when = fmtTime(bk.start) + '–' + fmtTime(bk.end);
      row.innerHTML = '<div><b>' + bk.pieceId + '</b> · ' + floorName(bk.floorId) + ' · ' + when +
        '</div><div class="muted small">' + bk.status + ' · ' + (bk.snapshot ? '胜负对照已存档' : '无存档') + '</div>';
      wrap.appendChild(row);
    });
  }

  function renderCounters() {
    var lat = state.viewLatency == null ? '—' : state.viewLatency.toFixed(1) + ' ms';
    $('latency').textContent = lat;
    $('latency2').textContent = lat;
    $('cmpFlush').textContent = state.rooms.flush.comparisons;
    $('cmpLive').textContent = state.rooms.live.comparisons;
    $('modeCmp').textContent = room().comparisons;
  }

  // ------------------------------------------------------------------ actions
  function currentStatusOf(id) {
    var s = (state.lastStatus || []).filter(function (x) { return x.id === id; })[0];
    return s ? s.status : 'out';
  }

  function amendVote() {
    // Change one teacher's ballot, then recount.  This is the "改票" path: with
    // P0 clearing P2 by a single vote, flipping one ballot that ranked P0 above
    // P2 revokes P0's eligibility -- yesterday's lead loses its slot.
    var idx = -1;
    for (var i = 0; i < state.ballots.length; i++) {
      var bb = state.ballots[i];
      if (bb && bb.P0 != null && bb.P2 != null && bb.P0 < bb.P2) { idx = i; break; }
    }
    if (idx < 0) {
      // already revoked: restore P0 above P2 on the same ballot to swing back
      idx = state.amendedBallot == null ? 0 : state.amendedBallot;
      var b0 = state.ballots[idx] || {};
      b0.P0 = 0; b0.P2 = (b0.P1 != null ? b0.P1 : 0) + 1;
      state.ballots[idx] = b0;
    } else {
      var b = Object.assign({}, state.ballots[idx]);
      var tmp = b.P0; b.P0 = b.P2; b.P2 = tmp;
      state.ballots[idx] = b;
      state.amendedBallot = idx;
    }
    buildRooms();
    state.sealed = false;
    recount(true);
    var p0 = currentStatusOf('P0');
    toast('已改动第 ' + (idx + 1) + ' 位老师的选票并重新计票。P0 当前：' +
      statusLabel(p0) + (p0 === 'cleared' ? '' : '（失去预订资格）'),
      p0 === 'cleared' ? 'ok' : 'bad');
  }

  function doBooking() {
    var pieceId = $('bookPiece').value;
    var floorId = state.activeFloor;
    var start = 9 * 60, end = 10 * 60; // demo window overlaps F1 waxing
    var r = B.requestBooking({
      pieceId: pieceId,
      floorId: floorId,
      start: start,
      end: end,
      statusOf: currentStatusOf,
      maintenance: state.maintenance,
      bookings: state.bookings,
      pairsSnapshot: function () {
        return (state.lastPairs || []).map(function (p) {
          return { a: state.pieces[p.a], b: state.pieces[p.b], w: p.w, l: p.l, ties: p.ties };
        });
      },
      statusSnapshot: function () {
        return (state.lastStatus || []).map(function (s) { return { id: s.id, status: s.status }; });
      }
    });
    if (r.ok) {
      state.bookings.push(r.booking);
      toast('预订成功：' + pieceId + ' → ' + floorName(floorId) + '，胜负对照已随预约存档。', 'ok');
    } else {
      toast(r.message, 'bad');
    }
    renderBookings();
  }

  function toast(msg, kind) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show ' + (kind || '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = 'toast ' + (kind || ''); }, 3600);
  }

  function fmtTime(min) {
    var h = Math.floor(min / 60), m = min % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  function floorName(id) {
    var f = B.FLOORS.filter(function (x) { return x.id === id; })[0];
    return f ? f.name : id;
  }

  // expose a tiny API for the tests
  window.__room = { state: state, recount: recount, amendVote: amendVote, setMode: setMode };

  document.addEventListener('DOMContentLoaded', boot);
})();
