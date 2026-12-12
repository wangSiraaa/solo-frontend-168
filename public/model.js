/*
 * Ballot model for the rehearsal review room.
 *
 * A ballot is one teacher's review of the pieces they watched.  Each watched
 * piece gets a rank; equal ranks are a tie.  Only pieces that share a ballot
 * and have different ranks contribute a preference between them.
 *
 * Two counting implementations live here so the UI can run either schedule:
 *
 *   - FlushRoom   ("weekly": tally every pair when the ballots are sealed)
 *   - OnViewRoom  ("live":   keep only each teacher's own ordering and pay the
 *                            pairwise comparison lazily on first view)
 *
 * Both expose identical answers for the pairs and the status.
 */

(function (global) {
  'use strict';

  /**
   * Normalise one ballot into a dense, integer, rank-ordered form.
   * Returns a Map (possibly empty for an empty ballot) or null for a ballot
   * that is not an object at all.  Empty ballots are preserved so the table can
   * report how many came in blank.
   */
  function normalizeBallot(raw) {
    if (raw == null) return null;
    if (raw instanceof Map) {
      var mm = new Map();
      raw.forEach(function (rank, id) { mm.set(String(id), Number(rank)); });
      return mm;
    }
    if (Array.isArray(raw)) {
      // [ [id, rank], ... ] form
      var ranks = new Map();
      for (var i = 0; i < raw.length; i++) {
        if (raw[i] && raw[i].id != null && raw[i].rank != null) {
          ranks.set(String(raw[i].id), Number(raw[i].rank));
        }
      }
      return ranks;
    }
    if (typeof raw === 'object') {
      var m = new Map();
      for (var k in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, k)) m.set(String(k), Number(raw[k]));
      }
      return m;
    }
    return null;
  }

  /**
   * Pairwise tally.
   *
   * For every ordered pair (a, b) of pieces that appear on the same ballot with
   * distinct ranks, the lower rank wins.  Result:
   *
   *   P[a][b] = { w: wins for a over b, l: wins for b over a }
   *
   * Ties and single-appearance ballots contribute nothing.  `w - l` is the
   * strict margin; a piece clears a rival only when its strict-majority count
   * `w > l` (equivalently margin > 0).
   */
  function pairwise(ballots, pieceIds, pieceIndex) {
    var N = pieceIds.length;
    var idx = pieceIndex || indexPieces(pieceIds);
    var W = new Int32Array(N * N); // W[a*N + b] = wins of a over b
    var T = new Int32Array(N * N); // T[a*N + b] = ballots ranking a and b level
    var known = new Uint8Array(N);  // whether the pair was ever separated
    var seen = new Uint8Array(N);   // whether the pair ever shared a ballot
    var blanks = 0;                 // ballots with nothing recorded

    for (var t = 0; t < ballots.length; t++) {
      var ranks = normalizeBallot(ballots[t]);
      if (!ranks) { blanks++; continue; }
      // only pieces that are registered count
      var present = [];
      ranks.forEach(function (rank, id) {
        if (idx.has(id)) present.push([idx.get(id), rank]);
      });
      if (present.length < 2) { blanks++; continue; }
      for (var i = 0; i < present.length; i++) {
        for (var j = i + 1; j < present.length; j++) {
          var a = present[i][0], ra = present[i][1];
          var b = present[j][0], rb = present[j][1];
          seen[a * N + b] = seen[b * N + a] = 1;
          if (ra === rb) { T[a * N + b]++; T[b * N + a]++; continue; }
          known[a * N + b] = known[b * N + a] = 1;
          if (ra < rb) W[a * N + b]++;
          else W[b * N + a]++;
        }
      }
    }
    return { N: N, W: W, T: T, known: known, seen: seen, blanks: blanks, total: ballots.length };
  }

  function indexPieces(pieceIds) {
    var idx = new Map();
    for (var i = 0; i < pieceIds.length; i++) idx.set(String(pieceIds[i]), i);
    return idx;
  }

  function makePair(tally, a, b) {
    var N = tally.N;
    var w = tally.W[a * N + b];
    var l = tally.W[b * N + a];
    var ties = tally.T[a * N + b];
    return {
      a: a, b: b,
      w: w, l: l, ties: ties,
      seen: !!(tally.seen && tally.seen[a * N + b]),
      margin: w - l,
      known: !!tally.known[a * N + b],
      winner: w > l ? a : (l > w ? b : null)
    };
  }

  /** All unordered pair results for a tally (a < b). */
  function allPairs(tally) {
    var N = tally.N, out = [];
    for (var a = 0; a < N; a++) {
      for (var b = a + 1; b < N; b++) out.push(makePair(tally, a, b));
    }
    return out;
  }

  /**
   * Status per piece:
   *
   *   cleared     holds a strict majority over every other registered piece
   *   unresolved  loses to nobody and at least one rivalry is tied
   *   cycle       not cleared, but takes part in a directed cycle of strict
   *               wins (three pieces take turns prevailing) -- stays in the room
   *   out         loses to someone and stands outside any cycle
   *
   * Ties and three-way cycles therefore both remain in the review room; only
   * pieces that lose a rivalry while standing outside a cycle are eliminated.
   */
  function statusOf(tally, pieceIds) {
    var N = tally.N;
    var pairs = allPairs(tally);

    // strict-winner digraph: u -> v when u strictly beats v
    var adj = new Array(N);
    for (var i = 0; i < N; i++) adj[i] = [];
    for (var p = 0; p < pairs.length; p++) {
      var pr = pairs[p];
      if (pr.winner != null) adj[pr.winner].push(pr.winner === pr.a ? pr.b : pr.a);
    }

    var cycleMembers = cycleNodes(adj);
    var rows = pieceIds.map(function (id, a) {
      var losses = 0, tieCount = 0;
      for (var b = 0; b < N; b++) {
        if (b === a) continue;
        var pr = makePair(tally, a, b);
        if (pr.w > pr.l) continue;      // a strictly beats b
        if (pr.w < pr.l) losses++;      // a strictly loses to b
        else tieCount++;                // exact tie / never separated
      }
      var cleared = losses === 0 && tieCount === 0;
      var status;
      if (cleared) status = 'cleared';
      else if (losses === 0) status = 'unresolved';
      else if (cycleMembers[a]) status = 'cycle';
      else status = 'out';
      return { id: id, idx: a, status: status, losses: losses, ties: tieCount, cleared: cleared };
    });
    return rows;
  }

  /**
   * Nodes that lie on a directed cycle.  A node is on a cycle iff it can reach
   * itself along a path of at least one strict-win edge.  (Two-piece cycles are
   * impossible: a strict win forces w > l, so both directions cannot hold.)
   */
  function cycleNodes(adj) {
    var n = adj.length;
    var out = new Array(n).fill(false);
    for (var start = 0; start < n; start++) {
      var seen = new Uint8Array(n);
      var stack = adj[start].slice();
      while (stack.length) {
        var u = stack.pop();
        if (u === start) { out[start] = true; break; }
        if (seen[u]) continue;
        seen[u] = 1;
        var ns = adj[u];
        for (var k = 0; k < ns.length; k++) stack.push(ns[k]);
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Shared: versioned verdict archives                                  */
  /*                                                                     */
  /* Both rooms can freeze the wins/losses of every group at a moment and */
  /* later restore that exact table.  This is what lets the room reproduce */
  /* "what the comparison looked like then" after ballots are amended.     */
  /* ------------------------------------------------------------------ */
  function clonePairs(pairs) {
    return pairs.map(function (p) {
      return { a: p.a, b: p.b, w: p.w, l: p.l, ties: p.ties,
        margin: p.margin, winner: p.winner, known: p.known, seen: p.seen };
    });
  }
  function cloneStatus(status) {
    return status.map(function (s) {
      return { id: s.id, idx: s.idx, status: s.status, losses: s.losses, ties: s.ties, cleared: s.cleared };
    });
  }

  function installArchive(proto) {
    proto.initArchive = function () { this.history = []; this._version = 0; };

    // Freeze the current pair table + status as a numbered snapshot.
    proto.snapshot = function (label) {
      var pairs = this.pairs();
      var status = this.status();
      var meta = this.meta();
      var entry = {
        version: ++this._version,
        at: Date.now(),
        label: label || '',
        pairs: clonePairs(pairs),
        status: cloneStatus(status),
        meta: { blanks: meta.blanks, total: meta.total }
      };
      this.history.push(entry);
      return entry;
    };

    // Restore a previously frozen table by version number.
    proto.restore = function (version) {
      for (var i = 0; i < this.history.length; i++) {
        if (this.history[i].version === version) {
          return { version: version, pairs: clonePairs(this.history[i].pairs), status: cloneStatus(this.history[i].status), meta: this.history[i].meta, at: this.history[i].at };
        }
      }
      return null;
    };

    proto.latest = function () {
      return this.history.length ? this.restore(this.history[this.history.length - 1].version) : null;
    };
  }

  /* ------------------------------------------------------------------ */
  /* Live counting room: keep ballots, derive pairs lazily, cache on view */
  /* ------------------------------------------------------------------ */
  function OnViewRoom(pieceIds) {
    this.pieceIds = pieceIds.slice();
    this.pieceIndex = indexPieces(pieceIds);
    this.ballots = [];
    this._pairs = null;       // lazily-built cache, cleared on any write
    this._status = null;
    this.comparisons = 0;     // number of pair-slots scored while spending time
    this.builds = 0;
    this.initArchive();
  }

  OnViewRoom.prototype.setBallots = function (ballots) {
    this.ballots = ballots.map(normalizeBallot).filter(Boolean);
    this._pairs = null;
    this._status = null;
  };

  OnViewRoom.prototype.addBallot = function (raw) {
    var b = normalizeBallot(raw);
    if (b) { this.ballots.push(b); this._pairs = null; this._status = null; }
  };

  // The cost the first viewer pays: score every pair against every ballot now.
  OnViewRoom.prototype._materialize = function () {
    if (this._pairs) return this._pairs;
    this.builds++;
    var ballots = this.ballots.map(function (m) {
      var o = {};
      m.forEach(function (r, id) { o[id] = r; });
      return o;
    });
    var t = pairwise(ballots, this.pieceIds, this.pieceIndex);
    this._pairs = { N: t.N, W: t.W, T: t.T, known: t.known, seen: t.seen, blanks: t.blanks, total: t.total };
    // count billed comparison work: pair-slots actually scored
    var N = t.N, c = 0;
    for (var a = 0; a < N; a++) for (var b = a + 1; b < N; b++) if (t.seen[a * N + b]) c++;
    this.comparisons += c;
    return this._pairs;
  };

  OnViewRoom.prototype.pairs = function () {
    return allPairs(this._materialize());
  };

  OnViewRoom.prototype.pair = function (a, b) {
    var t = this._materialize();
    return makePair(t, this.pieceIndex.get(String(a)), this.pieceIndex.get(String(b)));
  };

  OnViewRoom.prototype.status = function () {
    if (!this._status) this._status = statusOf(this._materialize(), this.pieceIds);
    return this._status;
  };

  OnViewRoom.prototype.meta = function () {
    var t = this._materialize();
    return { blanks: t.blanks, total: t.total };
  };

  /* ------------------------------------------------------------------ */
  /* Flush counting room: tally everything once, at seal time            */
  /* ------------------------------------------------------------------ */
  function FlushRoom(pieceIds) {
    this.pieceIds = pieceIds.slice();
    this.pieceIndex = indexPieces(pieceIds);
    this.ballots = [];
    this._tally = null;
    this._pairs = null;
    this._status = null;
    this.comparisons = 0;
    this.builds = 0;
    this.dirty = true;
    this.initArchive();
  }

  FlushRoom.prototype.setBallots = function (ballots) {
    this.ballots = ballots.map(normalizeBallot).filter(Boolean);
    this.dirty = true;
    this._tally = null; this._pairs = null; this._status = null;
  };

  FlushRoom.prototype.addBallot = function (raw) {
    var b = normalizeBallot(raw);
    if (b) { this.ballots.push(b); this.dirty = true; this._tally = null; this._pairs = null; this._status = null; }
  };

  // Called once when ballots are sealed: the whole pairwise table is prepared.
  FlushRoom.prototype.seal = function () {
    if (!this.dirty && this._tally) return this;
    var ballots = this.ballots.map(function (m) {
      var o = {};
      m.forEach(function (r, id) { o[id] = r; });
      return o;
    });
    var t = pairwise(ballots, this.pieceIds, this.pieceIndex);
    this._tally = t;
    this._pairs = allPairs(t);
    this._status = statusOf(t, this.pieceIds);
    var N = t.N, c = 0;
    for (var a = 0; a < N; a++) for (var b = a + 1; b < N; b++) if (t.seen[a * N + b]) c++;
    this.comparisons += c;
    this.builds++;
    this.dirty = false;
    return this;
  };

  FlushRoom.prototype.pairs = function () { return this.seal()._pairs; };
  FlushRoom.prototype.pair = function (a, b) {
    this.seal();
    return makePair(this._tally, this.pieceIndex.get(String(a)), this.pieceIndex.get(String(b)));
  };
  FlushRoom.prototype.status = function () { return this.seal()._status; };
  FlushRoom.prototype.meta = function () {
    this.seal();
    return { blanks: this._tally.blanks, total: this._tally.total };
  };

  installArchive(OnViewRoom.prototype);
  installArchive(FlushRoom.prototype);

  /* ------------------------------------------------------------------ */
  /* Deterministic simulated ballots                                    */
  /* ------------------------------------------------------------------ */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Eight choreography numbers, 128 teachers.
   *
   * The demo seed is chosen so the fair, checkable outcome is known in advance:
   *
   *   - P0 is a Condorcet winner: it holds a strict majority over every rival,
   *     so it alone earns a rehearsal slot -- but only just, by a single vote
   *     against P2.  One teacher changing their ballot therefore revokes P0's
   *     eligibility (the "改票使昨天的领舞失去资格" case).
   *   - P5, P6, P7 are caught in a three-way cycle: each strictly beats the
   *     next and loses to the one before, so all three stay in the room.
   *   - P1 and P7 finish level (a tied rivalry that neither wins).
   *   - Teachers 40 and 41 hand in empty ballots; teacher 77 leaves P0 and P1
   *     level on an otherwise ranked ballot (a visible paired ranking).
   *
   * The full 28-pair table and the statuses are computed, not asserted, so the
   * UI and the tests can verify each group against this design.
   */
  var DEMO_PIECES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'];
  var DEMO_SEED = 221;
  var DEMO_BIAS = 0.10;

  function simulateBallots(pieceIds, teacherCount, seed, opts) {
    pieceIds = pieceIds || DEMO_PIECES;
    teacherCount = teacherCount == null ? 128 : teacherCount;
    seed = seed == null ? DEMO_SEED : seed;
    opts = opts || {};
    var bias = opts.bias == null ? DEMO_BIAS : opts.bias; // P0 preference boost
    var rnd = mulberry32(seed);
    var n = pieceIds.length;
    var ballots = [];

    // The last three pieces take turns prevailing: one third of the teachers
    // rank them P5>P6>P7, another third P6>P7>P5, the last third P7>P5>P6.
    // Their mutual comparisons therefore form a clean cycle.
    var cycleTriples = [[5, 6, 7], [6, 7, 5], [7, 5, 6]];
    var stable = [0, 1, 2, 3, 4];

    for (var t = 0; t < teacherCount; t++) {
      if (t === 40 || t === 41) { ballots.push({}); continue; } // empty ballots

      // Shuffle the five stable pieces, giving P0 a boost so it usually lands
      // near the top; realistic (not all-or-nothing) margins follow.
      var key = {};
      stable.forEach(function (id) {
        key[id] = rnd() + (id === 0 ? bias : 0); // P0 bias
      });
      var seq = stable.slice().sort(function (x, y) { return key[y] - key[x]; });

      // Insert the cycle triple as a contiguous run at a random cut.
      var tri = cycleTriples[t % 3];
      var cut = Math.floor(rnd() * (seq.length + 1));
      var order = seq.slice(0, cut).concat(tri, seq.slice(cut));

      // Each teacher watches a subset, but always a decent number of pieces so
      // the table is populated.  Relative order is preserved.
      var present = [];
      for (var q = 0; q < order.length; q++) {
        var id = order[q];
        var watch = id === 0 ? rnd() < 0.97
          : q < 4 ? rnd() < 0.92
          : rnd() < 0.78;
        if (watch) present.push(id);
      }
      if (present.length < 5) present = order.slice(0, 5);

      var ranks = {};
      present.forEach(function (id, r) { ranks[pieceIds[id]] = r; });

      // teacher 77 leaves P0 and P1 level on an otherwise ranked ballot
      if (t === 77 && ranks.P0 != null && ranks.P1 != null && Math.abs(ranks.P0 - ranks.P1) === 1) {
        var lo = Math.min(ranks.P0, ranks.P1);
        ranks.P0 = lo; ranks.P1 = lo;
      }
      ballots.push(ranks);
    }
    return ballots;
  }

  global.BallotModel = {
    normalizeBallot: normalizeBallot,
    pairwise: pairwise,
    allPairs: allPairs,
    statusOf: statusOf,
    makePair: makePair,
    OnViewRoom: OnViewRoom,
    FlushRoom: FlushRoom,
    simulateBallots: simulateBallots,
    DEMO_PIECES: DEMO_PIECES,
    DEMO_SEED: DEMO_SEED,
    DEMO_BIAS: DEMO_BIAS,
    mulberry32: mulberry32
  };
})(typeof window !== 'undefined' ? window : globalThis);
