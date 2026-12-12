// Run with: node tests/model.test.js
const assert = require('assert');
const path = require('path');
require(path.join(__dirname, '..', 'public', 'model.js'));
const M = globalThis.BallotModel;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   - ' + name); }
  catch (e) { failed++; console.error('FAIL - ' + name + '\n       ' + e.message); }
}

// ---- pairwise basics ----
test('strict ranking contributes one preference', () => {
  const t = M.pairwise([{ A: 1, B: 2 }], ['A', 'B'], new Map([['A',0],['B',1]]));
  const p = M.makePair(t, 0, 1);
  assert.strictEqual(p.w, 1); assert.strictEqual(p.l, 0);
  assert.strictEqual(p.winner, 0);
});

test('parallel rank contributes nothing', () => {
  const t = M.pairwise([{ A: 1, B: 1 }], ['A', 'B'], new Map([['A',0],['B',1]]));
  const p = M.makePair(t, 0, 1);
  assert.strictEqual(p.w, 0); assert.strictEqual(p.l, 0);
  assert.strictEqual(p.known, false);
  assert.strictEqual(p.winner, null);
});

test('empty ballot contributes nothing', () => {
  const t = M.pairwise([{}, null, { A: 1, B: 2 }], ['A', 'B'], new Map([['A',0],['B',1]]));
  assert.strictEqual(M.makePair(t, 0, 1).w, 1);
});

test('change-a-vote flips margin; combined count visible', () => {
  // three teachers: A>B, A>B, B>A  => A wins 2-1
  let ballots = [{ A: 1, B: 2 }, { A: 1, B: 2 }, { B: 1, A: 2 }];
  let t = M.pairwise(ballots, ['A','B'], new Map([['A',0],['B',1]]));
  let p = M.makePair(t, 0, 1);
  assert.strictEqual(p.w, 2); assert.strictEqual(p.l, 1);
  // last teacher changes their mind:
  ballots[2] = { A: 1, B: 2 };
  t = M.pairwise(ballots, ['A','B'], new Map([['A',0],['B',1]]));
  p = M.makePair(t, 0, 1);
  assert.strictEqual(p.w, 3); assert.strictEqual(p.l, 0);
});

test('majority requires strict w > l, exact tie is not a win', () => {
  const ballots = [{ A: 1, B: 2 }, { B: 1, A: 2 }];
  const t = M.pairwise(ballots, ['A','B'], new Map([['A',0],['B',1]]));
  const p = M.makePair(t, 0, 1);
  assert.strictEqual(p.w, 1); assert.strictEqual(p.l, 1);
  assert.strictEqual(p.winner, null);
});

// ---- status rules ----
test('one piece beats all others -> cleared, no conditional-loss clause needed', () => {
  const ids = ['A','B','C'];
  const ballots = [{A:1,B:2,C:3},{A:1,B:2,C:3},{A:1,B:3,C:2}];
  const t = M.pairwise(ballots, ids, new Map(ids.map((x,i)=>[x,i])));
  const st = M.statusOf(t, ids);
  const a = st.find(s=>s.id==='A');
  assert.strictEqual(a.status, 'cleared');
});

test('classic cycle A>B>C>A stays in the room; outsiders are eliminated', () => {
  // Three ballots give the Condorcet cycle among A,B,C:
  //   A>B>C, B>C>A, C>A>B
  // D is ranked last everywhere, so D loses every pairing.
  const ids = ['A','B','C','D'];
  const ballots = [
    {A:1,B:2,C:3,D:4},
    {B:1,C:2,A:3,D:4},
    {C:1,A:2,B:3,D:4},
  ];
  const t = M.pairwise(ballots, ids, new Map(ids.map((x,i)=>[x,i])));
  // A>B 2-1, B>C 2-1, C>A 2-1, and D loses all three.
  const st = M.statusOf(t, ids);
  const labels = st.map(s=>s.id+':'+s.status).sort().join(',');
  assert.strictEqual(st.find(s=>s.id==='A').status, 'cycle', labels);
  assert.strictEqual(st.find(s=>s.id==='B').status, 'cycle', labels);
  assert.strictEqual(st.find(s=>s.id==='C').status, 'cycle', labels);
  assert.strictEqual(st.find(s=>s.id==='D').status, 'out', labels);
  assert.ok(!st.some(s=>s.status==='cleared'), labels);
});

test('all-tie pair leaves both unresolved, no cycle claimed', () => {
  const ids = ['A','B'];
  const t = M.pairwise([{A:1,B:1},{A:1,B:1}], ids, new Map([['A',0],['B',1]]));
  const st = M.statusOf(t, ids);
  assert.ok(st.every(s=>s.status==='unresolved'), JSON.stringify(st));
  assert.ok(!st.some(s=>s.cycle));
});

// ---- both rooms agree ----
test('flush and on-view rooms produce identical pairs and status', () => {
  const ids = M.DEMO_PIECES;
  const ballots = M.simulateBallots(ids, 128);
  const flush = new M.FlushRoom(ids); flush.setBallots(ballots);
  const live = new M.OnViewRoom(ids); live.setBallots(ballots);
  const fp = flush.pairs(), lp = live.pairs();
  assert.strictEqual(fp.length, 28, 'expected 28 pairs, got ' + fp.length);
  for (let i = 0; i < fp.length; i++) {
    assert.strictEqual(fp[i].w, lp[i].w, 'pair '+i+' wins differ');
    assert.strictEqual(fp[i].l, lp[i].l, 'pair '+i+' losses differ');
    assert.strictEqual(fp[i].winner, lp[i].winner, 'pair '+i+' winner differs');
  }
  const fs = JSON.stringify(flush.status().map(s=>[s.id,s.status]));
  const ls = JSON.stringify(live.status().map(s=>[s.id,s.status]));
  assert.strictEqual(fs, ls, 'statuses differ');
});

test('eight pieces produce exactly 28 comparisons; 128 ballots counted', () => {
  const balls = M.simulateBallots(M.DEMO_PIECES, 128);
  assert.strictEqual(balls.length, 128);
  const flush = new M.FlushRoom(M.DEMO_PIECES); flush.setBallots(balls);
  assert.strictEqual(flush.pairs().length, 28);
});

// ---- laziness ----
test('on-view room defers comparison cost until first view', () => {
  const ids = M.DEMO_PIECES;
  const live = new M.OnViewRoom(ids);
  live.setBallots(M.simulateBallots(ids, 128));
  assert.strictEqual(live.comparisons, 0, 'no comparison before first view');
  live.pairs();
  assert.ok(live.comparisons > 0, 'comparison spent on first view');
  const spent = live.comparisons;
  live.pairs(); // second view uses the cache
  assert.strictEqual(live.comparisons, spent, 'cached view is free');
});

test('flush room pays comparison cost at seal', () => {
  const ids = M.DEMO_PIECES;
  const flush = new M.FlushRoom(ids);
  flush.setBallots(M.simulateBallots(ids, 128));
  flush.seal();
  assert.ok(flush.comparisons > 0);
});

// ---- versioned archive: restore "then" ----
for (const Room of ['FlushRoom', 'OnViewRoom']) {
  test(Room + ' can snapshot and restore each group\'s wins/losses', () => {
    const ids = M.DEMO_PIECES;
    const r = new M[Room](ids);
    r.setBallots(M.simulateBallots(ids, 128));
    const before = r.snapshot('封票');
    const capturedP0P1 = before.pairs.find(p => p.a === 0 && p.b === 1);
    // amend ballot 0 so it now ranks P1 strictly above P0, then rebuild caches
    r.ballots[0] = new Map([['P0', 1], ['P1', 0]]);
    r._pairs = null; r._status = null;
    if ('_tally' in r) { r._tally = null; r.dirty = true; }
    const after = r.snapshot('改票后');
    const newP0P1 = after.pairs.find(p => p.a === 0 && p.b === 1);
    assert.ok(newP0P1.w !== capturedP0P1.w || newP0P1.l !== capturedP0P1.l,
      'amended table should differ at least in one count');
    // restore the frozen table
    const restored = r.restore(before.version);
    const p = restored.pairs.find(x => x.a === 0 && x.b === 1);
    assert.strictEqual(p.w, capturedP0P1.w, 'restored wins match the frozen moment');
    assert.strictEqual(p.l, capturedP0P1.l);
    assert.strictEqual(p.ties, capturedP0P1.ties);
    assert.strictEqual(restored.status[0].status, 'cleared');
  });

  test(Room + ' keeps several versions addressable', () => {
    const ids = M.DEMO_PIECES;
    const r = new M[Room](ids);
    r.setBallots(M.simulateBallots(ids, 128));
    const v1 = r.snapshot('one');
    const v2 = r.snapshot('two');
    assert.ok(v2.version > v1.version);
    assert.ok(r.restore(v1.version));
    assert.ok(r.restore(v2.version));
    assert.strictEqual(r.restore(999), null);
  });
}

// ---- demo design verification: 28 pairs, known shape ----
test('demo election: P0 clears by one vote, P5/P6/P7 cycle, P1-P7 tied, blanks counted', () => {
  const ids = M.DEMO_PIECES;
  const f = new M.FlushRoom(ids);
  f.setBallots(M.simulateBallots(ids, 128));
  const pairs = f.pairs();
  assert.strictEqual(pairs.length, 28);
  const st = {}; f.status().forEach(s => st[s.id] = s.status);
  assert.strictEqual(st.P0, 'cleared');
  assert.strictEqual(st.P5, 'cycle');
  assert.strictEqual(st.P6, 'cycle');
  assert.strictEqual(st.P7, 'cycle');
  const meta = f.meta();
  assert.strictEqual(meta.total, 128);
  assert.ok(meta.blanks >= 2, 'blank ballots counted');
  // P0 strictly beats every rival, and its thinnest margin is exactly 1 vs P2
  let p0min = Infinity;
  for (const p of pairs) {
    if (p.a === 0 || p.b === 0) {
      const p0wins = p.a === 0 ? p.w > p.l : p.l > p.w;
      assert.ok(p0wins, 'P0 should strictly beat rival in pair ' + p.a + '-' + p.b);
      const m = p.a === 0 ? p.margin : -p.margin;
      if (m < p0min) p0min = m;
    }
  }
  assert.strictEqual(p0min, 1, 'P0 clears by a single vote at its thinnest');
  // P1 vs P7 is a level rivalry
  const p17 = pairs.find(p => p.a === 1 && p.b === 7);
  assert.strictEqual(p17.w, p17.l, 'P1-P7 is tied');
});

test('one teacher amending their ballot revokes P0 eligibility', () => {
  const ids = M.DEMO_PIECES;
  const ballots = M.simulateBallots(ids, 128);
  // find a ballot that ranks P0 strictly above P2
  let idx = -1;
  for (let i = 0; i < ballots.length; i++) {
    const b = ballots[i];
    if (b.P0 != null && b.P2 != null && b.P0 < b.P2) { idx = i; break; }
  }
  assert.ok(idx >= 0, 'found a ballot ranking P0 over P2');
  const f1 = new M.FlushRoom(ids); f1.setBallots(ballots);
  assert.strictEqual(f1.status()[0].status, 'cleared', 'P0 cleared before amendment');
  // amendment: swap P0 and P2 on that single ballot
  const amended = ballots.map(b => Object.assign({}, b));
  const b = amended[idx]; const tmp = b.P0; b.P0 = b.P2; b.P2 = tmp;
  const f2 = new M.FlushRoom(ids); f2.setBallots(amended);
  const p02 = f2.pairs().find(p => p.a === 0 && p.b === 2);
  assert.ok(p02.w <= p02.l, 'P0 no longer strictly beats P2 after amendment');
  assert.notStrictEqual(f2.status()[0].status, 'cleared', 'P0 loses eligibility');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
