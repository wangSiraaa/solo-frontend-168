'use strict';
// Run with: node --expose-gc tests/heap.test.js
//
// "先在大厅回收并记堆大小，进出评议二十趟，最后回大厅照样回收，
//  后一次最多可比前次多四百万字节。"
//
// Measure heap in the lobby after an explicit GC, enter and leave the review
// twenty times (building the full pairwise rooms each visit, then dropping
// them), return to the lobby, GC again, and require the second reading to be at
// most 4,000,000 bytes above the first.

const path = require('path');
require(path.join(__dirname, '..', 'public', 'model.js'));
const M = globalThis.BallotModel;
const Booking = require(path.join(__dirname, '..', 'public', 'booking.js'));

if (typeof global.gc !== 'function') {
  console.error('FAIL - run with --expose-gc (node --expose-gc tests/heap.test.js)');
  process.exit(1);
}

function gc() {
  // a couple of passes to settle finalizers
  global.gc();
  global.gc();
}

function lobbyHeap() {
  gc();
  return process.memoryUsage().heapUsed;
}

// A "visit" builds exactly what the review page builds, then returns nothing so
// the references can be collected.  This models entering and leaving the room.
function visitReview(ballots) {
  const flush = new M.FlushRoom(M.DEMO_PIECES);
  flush.setBallots(ballots);
  flush.seal();
  const live = new M.OnViewRoom(M.DEMO_PIECES);
  live.setBallots(ballots);
  live.pairs();
  live.status();
  const snap = live.snapshot('visit');
  // exercise booking path with the archived table
  const maintenance = Booking.seedMaintenance();
  Booking.requestBooking({
    pieceId: 'P0', floorId: 'F2', start: 540, end: 600,
    statusOf: (id) => (flush.status().find((s) => s.id === id) || {}).status,
    maintenance, bookings: [],
    pairsSnapshot: () => snap.pairs,
    statusSnapshot: () => snap.status
  });
  // allocate a throwaway edition object like the UI's render model
  const edition = new Array(28).fill(0).map((_, i) => ({ i, w: i, l: 28 - i, ties: 0 }));
  return edition.length; // scalar; nothing retained
}

const ballots = M.simulateBallots(M.DEMO_PIECES, 128);

// Warm up so first-use allocations (JIT, caches) don't count against us.
for (let i = 0; i < 3; i++) visitReview(ballots);
gc();

const before = lobbyHeap();
console.log('lobby heap before: ' + before + ' bytes');

for (let i = 0; i < 20; i++) {
  visitReview(ballots); // enter the review room
  // leave: all locals go out of scope at function return
}

const after = lobbyHeap();
console.log('lobby heap after 20 visits: ' + after + ' bytes');

const growth = after - before;
console.log('growth: ' + growth + ' bytes (limit 4000000)');

let ok = true;
if (!(growth <= 4000000)) {
  ok = false;
  console.error('FAIL - heap grew by ' + growth + ' bytes, exceeds 4,000,000');
} else {
  console.log('ok   - returning to the lobby after 20 visits grows the heap by at most 4,000,000 bytes');
}

// A second confirmation pass: another 20 visits should not keep climbing.
const mid = lobbyHeap();
for (let i = 0; i < 20; i++) visitReview(ballots);
const end = lobbyHeap();
const growth2 = end - mid;
console.log('second-pass growth: ' + growth2 + ' bytes');
if (!(growth2 <= 4000000)) {
  ok = false;
  console.error('FAIL - second pass grew ' + growth2 + ' bytes (>4,000,000), likely a leak');
} else {
  console.log('ok   - a second 20-visit pass stays within budget (no steady leak)');
}

console.log('\n' + (ok ? 'heap test passed' : 'heap test FAILED'));
process.exit(ok ? 0 : 1);
