'use strict';
// Run with: node tests/booking.test.js
const assert = require('assert');
const path = require('path');
const B = require(path.join(__dirname, '..', 'public', 'booking.js'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   - ' + name); }
  catch (e) { failed++; console.error('FAIL - ' + name + '\n       ' + e.message); }
}

const maintenance = B.seedMaintenance();
const emptyStatus = () => 'cleared';

function baseCtx(over) {
  return Object.assign({
    pieceId: 'P0', floorId: 'F2', start: 9 * 60, end: 10 * 60,
    statusOf: emptyStatus,
    maintenance,
    bookings: [],
    pairsSnapshot: () => [{ a: 'P0', b: 'P1', w: 99, l: 17, ties: 1 }],
    statusSnapshot: () => [{ id: 'P0', status: 'cleared' }]
  }, over || {});
}

test('cleared piece on a free floor books successfully', () => {
  const r = B.requestBooking(baseCtx());
  assert.strictEqual(r.ok, true, r.message);
  assert.strictEqual(r.booking.status, 'confirmed');
  assert.ok(r.booking.snapshot && r.booking.snapshot.length > 0, 'pairwise table archived');
  assert.ok(r.booking.statusSnapshot, 'status archived');
});

test('piece without strict majority on every rival cannot book', () => {
  const r = B.requestBooking(baseCtx({ statusOf: () => 'out' }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'not-cleared');
});

test('a tie (unresolved) blocks booking', () => {
  const r = B.requestBooking(baseCtx({ statusOf: () => 'unresolved' }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'not-cleared');
});

test('a cycle member blocks booking', () => {
  const r = B.requestBooking(baseCtx({ statusOf: () => 'cycle' }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'not-cleared');
});

test('floor being waxed returns the request even for a cleared piece', () => {
  // F1 is waxed 09:00-10:00; F2 is free
  const r = B.requestBooking(baseCtx({ floorId: 'F1' }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'waxing');
  assert.match(r.message, /打蜡/);
});

test('neighbouring free floor still works while next door is waxed', () => {
  const r = B.requestBooking(baseCtx({ floorId: 'F2' })); // F2 free
  assert.strictEqual(r.ok, true, r.message);
});

test('same request with ballots untouched still returns due to waxing', () => {
  // Identical cleare status, identical times; only floor differs.
  const free = B.requestBooking(baseCtx({ floorId: 'F2' }));
  const waxed = B.requestBooking(baseCtx({ floorId: 'F1' }));
  assert.strictEqual(free.ok, true);
  assert.strictEqual(waxed.ok, false);
  assert.strictEqual(waxed.code, 'waxing');
});

test('overlapping confirmed booking on the same floor is refused', () => {
  const first = B.requestBooking(baseCtx({ floorId: 'F2' }));
  const second = B.requestBooking(baseCtx({ floorId: 'F2', bookings: [first.booking] }));
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.code, 'floor-busy');
});

test('non-overlapping booking on same floor is allowed', () => {
  const first = B.requestBooking(baseCtx({ floorId: 'F2', start: 9 * 60, end: 10 * 60 }));
  const second = B.requestBooking(baseCtx({ floorId: 'F2', start: 10 * 60, end: 11 * 60, bookings: [first.booking] }));
  assert.strictEqual(second.ok, true, second.message);
});

test('maintenance window overlap uses half-open intervals correctly', () => {
  // F1 waxed [540,600); [600,660) should be free of *maintenance*
  assert.ok(B.isUnderMaintenance(maintenance, 'F1', 540, 600));
  assert.strictEqual(B.isUnderMaintenance(maintenance, 'F1', 600, 660), null);
  assert.strictEqual(B.isUnderMaintenance(maintenance, 'F1', 600, 601), null);
  assert.ok(B.isUnderMaintenance(maintenance, 'F1', 590, 610), 'straddling still overlaps');
});

test('archived snapshot reproduces the wins/losses at booking time', () => {
  const snap = [{ a: 'P0', b: 'P1', w: 99, l: 17, ties: 1 }];
  const r = B.requestBooking(baseCtx({ pairsSnapshot: () => snap }));
  assert.deepStrictEqual(r.booking.snapshot, snap);
});

test('a vote change that revokes the majority takes the slot away', () => {
  // Before amendment P0 is cleared -> booking allowed.
  const before = B.requestBooking(baseCtx({ statusOf: () => 'cleared' }));
  assert.strictEqual(before.ok, true);
  // After amendment P0 no longer clears every rival -> booking refused.
  const after = B.requestBooking(baseCtx({ statusOf: () => 'unresolved' }));
  assert.strictEqual(after.ok, false);
  assert.strictEqual(after.code, 'not-cleared');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
