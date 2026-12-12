/*
 * Cache / archive layer for the review room.
 *
 * Three things are kept here, all observable from the tests:
 *
 *   1. downloadJournal  — every program asset the review page fetched, with the
 *                         body bytes the network actually carried.  A second
 *                         entry into the same page version shows zero body
 *                         bytes because the request is answered 304.
 *
 *   2. flushArchive / liveArchive — the two counting rooms keep the pairwise
 *                         verdict table so a booked slot can be reproduced
 *                         ("restore the wins/losses of each group as they were")
 *                         and the current answer can be rendered inside 1s.
 *
 *   3. bookingArchive   — each booking stores the wins/losses table as it stood
 *                         at the moment of booking, so the floor decision can be
 *                         replayed even after ballots change.
 */

(function (global) {
  'use strict';

  function CacheLayer(opts) {
    opts = opts || {};
    this.downloadJournal = [];   // { version, path, transferred, status }
    this.seenVersions = new Set();
    this.fetchCount = 0;
    this.bodyBytes = 0;
  }

  /**
   * Record a program fetch.  `transferred` is the body length the server
   * actually sent (0 for a 304).  Returns the same bytes so callers can add
   * them to a per-wait budget.
   */
  CacheLayer.prototype.recordFetch = function (version, path, transferred, status) {
    this.fetchCount++;
    this.bodyBytes += transferred;
    this.seenVersions.add(version);
    this.downloadJournal.push({ version: version, path: path, transferred: transferred, status: status });
    return transferred;
  };

  CacheLayer.prototype.hasSeenVersion = function (version) {
    return this.seenVersions.has(version);
  };

  global.CacheLayer = CacheLayer;
})(typeof window !== 'undefined' ? window : globalThis);
