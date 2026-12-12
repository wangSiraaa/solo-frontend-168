/*
 * Rehearsal-floor booking rules.
 *
 * A piece may take a floor only when:
 *   1. its pairwise status is "cleared" (strict majority over every rival), and
 *   2. the chosen floor is not being waxed/maintained at the offered time.
 *
 * Whether a floor is free therefore depends on two independent things:
 *   - the ballots (a teacher changing a vote can take yesterday's slot away),
 *   - floor maintenance (ballots untouched, yet the same request is returned
 *     because the floor is being waxed; a neighbouring free floor still works).
 *
 * A confirmed booking is archived together with the full pairwise table as it
 * stood at the moment of booking, so the decision can be reproduced later.
 */

(function (global) {
  'use strict';

  var FLOORS = [
    { id: 'F1', name: '主排练厅' },
    { id: 'F2', name: '东侧地板' },
    { id: 'F3', name: '西侧地板' }
  ];

  // Maintenance windows are half-open [start, end) in minutes from midnight.
  // Seeded so the demo exercise is deterministic.
  function seedMaintenance() {
    return {
      F1: [{ start: 9 * 60, end: 10 * 60, note: '打蜡' }],
      F2: [],
      F3: [{ start: 20 * 60, end: 21 * 60, note: '打蜡' }]
    };
  }

  function isUnderMaintenance(maintenance, floorId, start, end) {
    var windows = maintenance[floorId] || [];
    for (var i = 0; i < windows.length; i++) {
      var w = windows[i];
      // overlap test between [start,end) and [w.start,w.end)
      if (start < w.end && w.start < end) return w;
    }
    return null;
  }

  function isFloorBooked(bookings, floorId, start, end) {
    for (var i = 0; i < bookings.length; i++) {
      var b = bookings[i];
      if (b.floorId !== floorId || b.status !== 'confirmed') continue;
      if (start < b.end && b.start < end) return b;
    }
    return null;
  }

  /**
   * Try to book.
   *   ctx = {
   *     pieceId, floorId, start, end,            // request
   *     statusOf(pieceId) -> 'cleared'|...,      // current pairwise status
   *     pairsSnapshot() -> serialisable table,   // archived with the booking
   *     maintenance, bookings                    // current world
   *   }
   * Returns { ok, code, message, booking? }
   */
  function requestBooking(ctx) {
    var status = ctx.statusOf(ctx.pieceId);
    if (status !== 'cleared') {
      return {
        ok: false, code: 'not-cleared',
        message: '该走位尚未对每个报名方案都取得严格多数，不能预订地板。'
      };
    }
    if (!(ctx.end > ctx.start)) {
      return { ok: false, code: 'bad-window', message: '结束时间必须晚于开始时间。' };
    }
    var wax = isUnderMaintenance(ctx.maintenance, ctx.floorId, ctx.start, ctx.end);
    if (wax) {
      return {
        ok: false, code: 'waxing',
        message: '该地板此期间正在' + (wax.note || '保养') + '，请改订隔壁空地板。',
        maintenance: wax
      };
    }
    var clash = isFloorBooked(ctx.bookings, ctx.floorId, ctx.start, ctx.end);
    if (clash) {
      return {
        ok: false, code: 'floor-busy',
        message: '该地板此期间已被预订。',
        clash: clash
      };
    }
    var booking = {
      id: 'BK' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      pieceId: ctx.pieceId,
      floorId: ctx.floorId,
      start: ctx.start,
      end: ctx.end,
      status: 'confirmed',
      createdAt: new Date().toISOString(),
      // archived verdict table at booking time:
      snapshot: typeof ctx.pairsSnapshot === 'function' ? ctx.pairsSnapshot() : null,
      statusSnapshot: typeof ctx.statusSnapshot === 'function' ? ctx.statusSnapshot() : null
    };
    return { ok: true, code: 'confirmed', message: '预订成功，胜负对照已随预约存档。', booking: booking };
  }

  var api = {
    FLOORS: FLOORS,
    seedMaintenance: seedMaintenance,
    isUnderMaintenance: isUnderMaintenance,
    isFloorBooked: isFloorBooked,
    requestBooking: requestBooking
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.Booking = api;
})(typeof window !== 'undefined' ? window : globalThis);
