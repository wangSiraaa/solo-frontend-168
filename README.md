# 排演评议室 (Rehearsal Review Room)

A local web app for a dance school to pick the lead-dancer staging ("走位") from
a set of candidate pieces by **pairwise majority**, book rehearsal floor, and
keep a reproducible record of every decision.

It starts from **fictional ballots and staging numbers**: eight pieces
(`P0`–`P7`) and **128 teachers**, generated deterministically (seeded), so the
whole exercise can be verified without any real data.

```bash
npm install
npm start            # builds the program bundle, serves http://127.0.0.1:3000
npm test             # model + booking + verification + server + latency + heap
npm run setup:browser # (once) provision a headless Chromium on a bare host
npm run test:e2e     # real headless Chromium walkthrough
```

> On a bare Debian/arm64 box without root, `npm run setup:browser` downloads
> Playwright's `chrome-headless-shell` and the handful of shared libraries it
> needs into user space; the e2e test auto-detects them.

---

## What the rules are

### Pairwise majority, ballots that only count when they separate a pair

- A ballot is one teacher's review of the pieces they watched, each with a rank.
- A ballot contributes to the rivalry **between A and B only if A and B both
  appear on it and it gives them *different* ranks**. Equal ranks (a并列) on the
  same ballot, blanks, and pieces the teacher never watched contribute nothing
  to that pair's win/loss. (`public/model.js` → `pairwise`)
- A piece **wins** a pair on a **strict majority**: `wins > losses`. An exact tie
  is not a win. (`model.js` → `makePair`, `winner`)
- A piece **earns a rehearsal slot ("取得资格") only when it holds a strict
  majority over *every other* registered piece.** (`model.js` → `statusOf`)
- **Ties and three-way cycles stay in the room**: a piece that loses to nobody
  but is tied is `并列未分`; three pieces that take turns prevailing (`A>B>C>A`)
  are each marked `循环持平` and are *not* eliminated; only pieces that lose a
  rivalry while standing outside a cycle are `落选`.

The whole 8-piece round produces **all 28 comparisons** (`C(8,2)`).

### Two counting schedules, same answers, archived

- **封票排齐 (flush / weekly)**: tally the entire pairwise table in one pass at
  seal time — "a school that counts once a week lays the table out when the
  ballots are sealed, so the venue query has an answer immediately." Changing a
  ballot means redoing the work. (`model.js` → `FlushRoom`)
- **随排随评 (live / on-view)**: keep only each teacher's own ordering and pay the
  pairwise comparison **on first view**, caching the result — "a class that
  reviews as it goes can let the first person to look bear the comparison
  time." (`model.js` → `OnViewRoom`)

Both expose identical pairs and statuses, and both keep a **versioned archive**:
`snapshot()` freezes the wins/losses of every group at a moment; `restore(v)`
brings that exact table back. So both can "restore each group's wins and losses
as they stood."

### Floor booking

- Only a **qualified** piece (`cleared`) can be booked. (`public/booking.js`)
- The floor must not be **under maintenance / being waxed** at the offered time.
  With ballots untouched, the *same request* can still be returned because the
  floor is being waxed, while a **neighbouring free floor still works**.
- **A single teacher's amended ballot can revoke eligibility** (the demo winner
  clears by exactly one vote), which takes yesterday's lead's slot away — even
  though no floor conditions changed.
- Every confirmed booking **archives the pairwise win/loss table as it stood at
  booking time** ("预订时那张胜负对照得随预约存档"), so the decision is
  reproducible later.

### The lobby (front hall) and caching

- Before the **voting entrance** opens, only the **lobby** is reachable. Any
  request for the review page or its program is answered with the lobby, tagged
  `X-Entrance-Closed: 1` — **no program code is downloaded during the wait**.
- Once open, a single minified program bundle (`app.bundle.js`) is served. Its
  **decompressed text is under 30,000 bytes** (the build asserts this).
- Re-entering the **same version** of the page costs **zero body bytes**: every
  asset answers `304 Not Modified` on the conditional re-request.

### Performance budgets

- **Heap**: measure the lobby heap after GC, enter/leave the review twenty
  times, return to the lobby and GC again; the second reading may exceed the
  first by at most **4,000,000 bytes**. (`tests/heap.test.js`)
- **Latency**: rendering the current result to a readable picture (all 28 rows
  plus status) must finish **within one second** on this machine, for both
  counting rooms. (`tests/latency.test.js`)

---

## Layout

```
public/
  model.js       pairwise tally, status rules, both counting rooms, versioned archive, simulation
  booking.js     floor booking + maintenance + archived verdict table
  cache.js       download journal / cache accounting
  app.js         the review-room UI (pair table, status, floors, archive)
  lobby.html     the front hall shown until the entrance opens
  index.html     the review room
  style.css
  app.bundle.js  built, minified program payload (< 30 KB decompressed)
server.js        lobby gate, program-bundle endpoint, ETag/304 caching, gzip
scripts/build.js minifies the program and enforces the 30 KB budget
tests/
  model.test.js      pairwise + status + archive + demo shape
  booking.test.js    eligibility, waxing, neighbouring floor, archived snapshot
  verify.test.js     independent recount of all 28 pairs + booking-history replay
  server.test.js     lobby gate, zero program bytes during wait, 304 re-entry
  latency.test.js    < 1 s render for both schedules
  heap.test.js       <= 4 MB heap growth across 20 visits
  e2e.test.js        real headless Chromium walkthrough
```

## The demo outcome (seed 221)

Known in advance and checked by the tests:

| piece | status | note |
|-------|--------|------|
| P0 | **取得资格** | beats every rival, thinnest margin **1 vote** vs P2 |
| P5, P6, P7 | **循环持平** | three-way cycle, each beats the next |
| P1 vs P7 | 并列 | level rivalry, neither wins |
| others | 落选 | lose a rivalry, outside any cycle |

Teachers 40 and 41 hand in empty ballots; teacher 77 leaves P0 and P1 level on
an otherwise ranked ballot.
