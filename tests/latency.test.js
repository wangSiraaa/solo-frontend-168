'use strict';
// Run with: node tests/latency.test.js
//
// "取用当前结果到画面可读都须在本机一秒内完成。"
// Both counting rooms must render the current answer to a readable picture in
// well under one second on this machine.  We measure the work the renderer
// actually does: build the table, compute status, and format every one of the
// 28 rows + the status chips into a string (what a render would consume).

const path = require('path');
require(path.join(__dirname, '..', 'public', 'model.js'));
const M = globalThis.BallotModel;

const LIMIT_MS = 1000;

function renderToString(room, pieces) {
  const t0 = process.hrtime.bigint();
  const pairs = room.pairs();
  const status = room.status();
  const meta = room.meta();
  // format exactly like the DOM writer would
  const lines = [];
  for (const p of pairs) {
    const verdict = p.winner == null ? '并列' : pieces[p.winner] + ' 胜';
    lines.push(pieces[p.a] + ' vs ' + pieces[p.b] + '  ' + p.w + '/' + p.l + ' 差' + p.margin + ' ' + verdict);
  }
  const chips = status.map((s) => s.id + ':' + s.status);
  const out = lines.join('\n') + '\n' + chips.join(' ') + '\n' +
    '票 ' + meta.total + ' 空 ' + meta.blanks;
  const t1 = process.hrtime.bigint();
  return { ms: Number(t1 - t0) / 1e6, size: out.length };
}

let ok = true;
function check(name, fn) {
  try { const r = fn(); console.log('ok   - ' + name + (r && r.ms != null ? ' (' + r.ms.toFixed(2) + ' ms)' : '')); }
  catch (e) { ok = false; console.error('FAIL - ' + name + '\n       ' + e.message); }
}

const ballots = M.simulateBallots(M.DEMO_PIECES, 128);

// Proper measurement with ballots set.  Repeat a few times and take the worst.
function measure(roomFactory, label) {
  let worst = 0, last;
  for (let i = 0; i < 5; i++) {
    const room = roomFactory();
    const r = renderToString(room, M.DEMO_PIECES);
    worst = Math.max(worst, r.ms);
    last = r;
  }
  if (worst > LIMIT_MS) throw new Error(label + ' took ' + worst.toFixed(1) + ' ms > ' + LIMIT_MS);
  return { ms: worst, size: last.size };
}

check('flush room (weekly) renders to a readable picture well under 1s', () => {
  return measure(() => {
    const r = new M.FlushRoom(M.DEMO_PIECES);
    r.setBallots(ballots);
    r.seal();
    return r;
  }, 'flush');
});

check('on-view room (live) first view still under 1s', () => {
  return measure(() => {
    const r = new M.OnViewRoom(M.DEMO_PIECES);
    r.setBallots(ballots);
    return r; // pairs() pays the deferred cost inside renderToString
  }, 'live');
});

check('on-view room cached re-view is far under 1s', () => {
  const room = new M.OnViewRoom(M.DEMO_PIECES);
  room.setBallots(ballots);
  room.pairs(); // pay once
  const t0 = process.hrtime.bigint();
  renderToString(room, M.DEMO_PIECES);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (ms > LIMIT_MS) throw new Error('cached view ' + ms.toFixed(1) + ' ms');
  return { ms };
});

console.log('\n' + (ok ? 'latency test passed' : 'latency test FAILED'));
process.exit(ok ? 0 : 1);
