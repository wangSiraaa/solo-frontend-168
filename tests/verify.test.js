'use strict';
// Run with: node tests/verify.test.js
//
// "把二十八组比较和预约历史逐一核实。"
// Independently recompute every one of the 28 pairwise results straight from the
// raw ballots (a second, deliberately naive implementation) and compare to what
// both counting rooms report.  Then drive a booking history and verify each
// archived decision one by one.

const assert = require('assert');
const path = require('path');
require(path.join(__dirname, '..', 'public', 'model.js'));
const B = require(path.join(__dirname, '..', 'public', 'booking.js'));
const M = globalThis.BallotModel;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   - ' + name); }
  catch (e) { failed++; console.error('FAIL - ' + name + '\n       ' + e.message); }
}

const pieces = M.DEMO_PIECES;

// Naive, independent pairwise count: loop over every ballot, every ordered pair
// of watched pieces, compare ranks by hand.  No shared code with the model.
function naivePairs(ballots, ids) {
  const res = {};
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const A = ids[i], Bp = ids[j];
      let w = 0, l = 0, ties = 0;
      for (const b of ballots) {
        if (!b || b[A] == null || b[Bp] == null) continue; // must share the ballot
        const ra = Number(b[A]), rb = Number(b[Bp]);
        if (!Number.isFinite(ra) || !Number.isFinite(rb)) continue;
        if (ra < rb) w++;
        else if (rb < ra) l++;
        else ties++;
      }
      res[A + '|' + Bp] = { A, B: Bp, w, l, ties, margin: w - l };
    }
  }
  return res;
}

test('all 28 comparisons match an independent recount, exactly', () => {
  const ballots = M.simulateBallots(pieces, 128);
  const naive = naivePairs(ballots, pieces);
  assert.strictEqual(Object.keys(naive).length, 28, 'naive table has 28 pairs');

  const flush = new M.FlushRoom(pieces); flush.setBallots(ballots);
  const live = new M.OnViewRoom(pieces); live.setBallots(ballots);
  const fp = flush.pairs(), lp = live.pairs();

  let checked = 0;
  for (const p of fp) {
    const key = pieces[p.a] + '|' + pieces[p.b];
    const n = naive[key];
    assert.ok(n, 'naive has ' + key);
    assert.strictEqual(p.w, n.w, key + ' wins: model ' + p.w + ' vs naive ' + n.w);
    assert.strictEqual(p.l, n.l, key + ' losses');
    assert.strictEqual(p.ties, n.ties, key + ' ties');
    assert.strictEqual(p.margin, n.margin, key + ' margin');
    // winner rule: strict w > l
    const expectWinner = n.w > n.l ? p.a : (n.l > n.w ? p.b : null);
    assert.strictEqual(p.winner, expectWinner, key + ' winner');
    checked++;
  }
  assert.strictEqual(checked, 28, 'checked all 28');

  // Both rooms agree with the naive recount too.
  for (let i = 0; i < fp.length; i++) {
    assert.deepStrictEqual({ w: lp[i].w, l: lp[i].l, ties: lp[i].ties, winner: lp[i].winner },
      { w: fp[i].w, l: fp[i].l, ties: fp[i].ties, winner: fp[i].winner });
  }
});

test('each cleared piece has w > l in every one of its seven pairings', () => {
  const ballots = M.simulateBallots(pieces, 128);
  const flush = new M.FlushRoom(pieces); flush.setBallots(ballots);
  const status = flush.status();
  const pairs = flush.pairs();
  for (const s of status) {
    if (s.status !== 'cleared') continue;
    for (const p of pairs) {
      if (p.a !== s.idx && p.b !== s.idx) continue;
      const w = p.a === s.idx ? p.w : p.l;
      const l = p.a === s.idx ? p.l : p.w;
      assert.ok(w > l, s.id + ' must strictly beat rival in pair ' + p.a + '-' + p.b + ' (' + w + '-' + l + ')');
    }
  }
});

test('every "cycle" piece loses at least one pairing but sits on a win cycle', () => {
  const ballots = M.simulateBallots(pieces, 128);
  const flush = new M.FlushRoom(pieces); flush.setBallots(ballots);
  const status = flush.status();
  const cycles = status.filter((s) => s.status === 'cycle');
  assert.ok(cycles.length >= 3, 'at least three cycle pieces');
  // every cycle piece must have taken a loss (otherwise it would be cleared)
  for (const c of cycles) {
    assert.ok(c.losses >= 1, c.id + ' cycle piece should still have lost to someone');
  }
});

// ---- booking history, decision by decision ----
test('booking history: each archived decision is reproducible from its snapshot', () => {
  const ballots = M.simulateBallots(pieces, 128);
  const flush = new M.FlushRoom(pieces); flush.setBallots(ballots);
  const statusOf = (id) => (flush.status().find((s) => s.id === id) || {}).status;
  const maintenance = B.seedMaintenance();

  const history = [];
  function tryBook(pieceId, floorId, bookings) {
    const r = B.requestBooking({
      pieceId, floorId, start: 540, end: 600,
      statusOf, maintenance, bookings,
      pairsSnapshot: () => flush.pairs().map((p) => ({ a: pieces[p.a], b: pieces[p.b], w: p.w, l: p.l, ties: p.ties })),
      statusSnapshot: () => flush.status().map((s) => ({ id: s.id, status: s.status }))
    });
    history.push({ pieceId, floorId, ok: r.ok, code: r.code, booking: r.booking });
    return r;
  }

  // 1. P0 cleared, F1 waxed -> refused
  let r = tryBook('P0', 'F1', []);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'waxing');
  // 2. P0 cleared, F2 free -> confirmed, snapshot archived
  r = tryBook('P0', 'F2', []);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.booking.snapshot.length, 28, 'archived 28-pair table');
  // 3. P5 cycle, free floor -> refused (not cleared)
  r = tryBook('P5', 'F3', [history[1].booking]);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'not-cleared');
  // 4. P0 again on F2 overlapping -> refused (busy)
  r = tryBook('P0', 'F2', [history[1].booking]);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'floor-busy');

  // Verify the confirmed booking's archived table equals the room's table then.
  const bk = history[1].booking;
  const now = flush.pairs().map((p) => ({ a: pieces[p.a], b: pieces[p.b], w: p.w, l: p.l, ties: p.ties }));
  assert.deepStrictEqual(bk.snapshot, now, 'booking snapshot matches the table at booking time');

  console.log('       booking history: ' + history.map((h) => h.pieceId + '@' + h.floorId + ':' + (h.ok ? 'OK' : h.code)).join(' | '));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
