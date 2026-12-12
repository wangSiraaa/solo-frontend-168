'use strict';
// Run with: npm run test:e2e   (or node tests/e2e.test.js after build)
//
// Drives a real headless Chromium against the local server to verify:
//   - the lobby blocks the review page until the entrance opens,
//   - once open, the 28-pair table renders with the designed outcome,
//   - floor booking honours waxing + eligibility,
//   - amending one ballot revokes P0's eligibility,
//   - both counting schedules agree,
//   - a re-entry into the same version is served from cache (304).

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { chromium } = require('playwright');
const S = require(path.join(__dirname, '..', 'server.js'));

// Locate a usable Chromium.  Prefer Playwright's own resolution; if only the
// headless-shell build is present (or a local library prefix is required on a
// bare machine), fall back to an explicit executable + LD_LIBRARY_PATH.
function resolveBrowser() {
  const shellDir = path.join(os.homedir(), '.cache', 'ms-playwright',
    'chromium_headless_shell-1259', 'chrome-headless-shell-linux-arm64', 'chrome-headless-shell');
  const libPrefixes = [
    '/tmp/deblibs/root/usr/lib/aarch64-linux-gnu',
    '/tmp/deblibs/root/lib/aarch64-linux-gnu'
  ].filter((p) => fs.existsSync(p));
  if (libPrefixes.length) {
    process.env.LD_LIBRARY_PATH = libPrefixes.join(':') + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '');
  }
  if (fs.existsSync(shellDir)) {
    return { executablePath: shellDir, args: ['--no-sandbox', '--disable-gpu'] };
  }
  // Fall back to Playwright's own resolution (a full chromium install).
  return { args: ['--no-sandbox'] };
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok   - ' + name); }
  catch (e) { failed++; console.error('FAIL - ' + name + '\n       ' + (e.stack || e.message)); }
}
function req(server, method, p, headers) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const r = http.request({ host: '127.0.0.1', port: addr.port, method, path: p, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject); r.end();
  });
}

(async () => {
  const server = S.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;

  const browser = await chromium.launch(Object.assign({ headless: true }, resolveBrowser()));
  const context = await browser.newContext({ acceptDownloads: false });
  const page = await context.newPage();
  const pageErrors = [];

  // Capture every response so we can prove what was (not) downloaded during the
  // lobby wait.  We record URL, status, body length, and whether it was code.
  const netLog = [];
  page.on('response', (resp) => {
    const url = resp.url();
    const headers = resp.headers();
    netLog.push({
      url, status: resp.status(),
      enc: headers['content-encoding'] || '',
      len: Number(headers['content-length'] || 0),
      uncompressed: Number(headers['x-uncompressed-length'] || headers['content-length'] || 0),
      type: headers['content-type'] || ''
    });
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // ---- lobby gate ----
  S.closeEntrance();
  netLog.length = 0;
  await test('lobby blocks the review page before the entrance opens', async () => {
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    const title = await page.title();
    const body = await page.textContent('body');
    if (!/大厅/.test(title + body)) throw new Error('expected lobby, got: ' + title);
    // no review-table element should exist
    if (await page.$('#pairBody')) throw new Error('review table leaked while closed');
  });

  await test('no program bundle is downloaded before the entrance opens', async () => {
    // Let the lobby's status polling run a couple of cycles.
    await page.waitForTimeout(1600);
    const codeResp = netLog.filter((r) =>
      /\.js($|\?)/.test(r.url) || /program-bundle/.test(r.url));
    if (codeResp.length) {
      throw new Error('code fetched while lobby closed: ' + JSON.stringify(codeResp));
    }
    // And nothing carried JavaScript content-type.
    const js = netLog.filter((r) => /javascript/.test(r.type));
    if (js.length) throw new Error('JS served during lobby wait: ' + JSON.stringify(js));
  });

  await test('clicking the lobby door opens the entrance and shows entry', async () => {
    // The lobby exposes a local "open" button that flips the gate; wait for it
    // to appear (its first status poll hides it only while the entrance is open).
    await page.waitForSelector('#openBtn:not([hidden])', { timeout: 5000 });
    await page.click('#openBtn');
    await page.waitForSelector('#enterLink:not([hidden])', { timeout: 5000 });
    // Confirm server-side too.
    const st = JSON.parse((await req(server, 'GET', '/api/status')).body.toString('utf8'));
    if (!st.entranceOpen) throw new Error('server entrance still closed after click');
  });

  // ---- open the room ----
  await test('entering shows the full 28-pair table', async () => {
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#pairBody tr');
    const rows = await page.$$eval('#pairBody tr', (trs) => trs.length);
    if (rows !== 28) throw new Error('expected 28 pair rows, got ' + rows);
    const pairCount = await page.textContent('#pairCount');
    if (!/28/.test(pairCount)) throw new Error('pair count label wrong: ' + pairCount);
  });

  await test('status chips show P0 qualified and P5/P6/P7 in cycle', async () => {
    const chips = await page.$$eval('#statusChips .chip', (els) =>
      els.map((e) => ({ text: e.textContent, cls: e.className })));
    const byId = {};
    for (const c of chips) { const id = c.text.split(' ')[0]; byId[id] = c; }
    if (!/取得资格/.test(byId.P0.text)) throw new Error('P0 not qualified: ' + byId.P0.text);
    for (const id of ['P5', 'P6', 'P7']) {
      if (!/循环/.test(byId[id].text)) throw new Error(id + ' not cycle: ' + byId[id].text);
    }
  });

  await test('summary shows 128 ballots, 28 groups, and count of empties', async () => {
    const total = await page.textContent('#sumTotal');
    const pairs = await page.textContent('#sumPairs');
    const blank = await page.textContent('#sumBlank');
    if (total !== '128') throw new Error('total ballots ' + total);
    if (pairs !== '28') throw new Error('pairs ' + pairs);
    if (Number(blank) < 2) throw new Error('blanks ' + blank);
  });

  await test('current answer renders within 1 second (latency readout)', async () => {
    const lat = await page.textContent('#latency');
    const ms = parseFloat(lat);
    if (!(ms >= 0 && ms < 1000)) throw new Error('latency readout ' + lat);
  });

  // ---- floor booking: eligibility + waxing ----
  await test('booking a qualified piece on a waxed floor is refused', async () => {
    // F1 is waxed 09:00-10:00; pick F1 and P0
    await page.selectOption('#bookPiece', 'P0');
    await page.click('[data-floor="F1"]');
    await page.click('#bookBtn');
    await page.waitForSelector('#toast.show');
    const msg = await page.textContent('#toast');
    if (!/打蜡/.test(msg)) throw new Error('expected waxing refusal, got: ' + msg);
    const count = await page.$$eval('#bookingList .booking', (b) => b.length);
    if (count !== 0) throw new Error('no booking should be recorded');
  });

  await test('same request on the neighbouring free floor succeeds and archives the table', async () => {
    await page.click('[data-floor="F2"]');
    await page.click('#bookBtn');
    await page.waitForSelector('#toast.show.ok', { timeout: 4000 });
    const count = await page.$$eval('#bookingList .booking', (b) => b.length);
    if (count !== 1) throw new Error('expected one booking, got ' + count);
    const text = await page.textContent('#bookingList');
    if (!/存档/.test(text)) throw new Error('booking should note the archived table: ' + text);
  });

  await test('an unqualified piece cannot be booked even on a free floor', async () => {
    // P5 is a cycle member -> not cleared
    const before = await page.$$eval('#bookingList .booking', (b) => b.length);
    await page.selectOption('#bookPiece', 'P5');
    await page.click('[data-floor="F3"]'); // F3 is free at 09:00
    await page.click('#bookBtn');
    await page.waitForSelector('#toast.show');
    const msg = await page.textContent('#toast');
    if (!/严格多数|资格/.test(msg)) throw new Error('expected eligibility refusal, got: ' + msg);
    const after = await page.$$eval('#bookingList .booking', (b) => b.length);
    if (after !== before) throw new Error('unqualified booking must not be recorded');
  });

  // ---- amendment revokes eligibility ----
  await test('one teacher amending a ballot revokes P0 eligibility', async () => {
    // P0 currently clears.  Record it.
    let chips = await page.$$eval('#statusChips .chip', (els) => els.map((e) => e.textContent));
    if (!chips.some((t) => /P0 .*取得资格/.test(t))) throw new Error('P0 should start qualified');
    await page.click('#amend');
    await page.waitForTimeout(300);
    chips = await page.$$eval('#statusChips .chip', (els) => els.map((e) => e.textContent));
    if (chips.some((t) => /P0 .*取得资格/.test(t))) throw new Error('P0 should lose eligibility after amendment: ' + chips.join(','));
  });

  // ---- both schedules agree ----
  await test('switching to the live (on-view) schedule keeps the same 28 results', async () => {
    const flushRows = await page.$$eval('#pairBody tr', (trs) =>
      trs.map((tr) => Array.from(tr.children).map((td) => td.textContent.trim()).join('|')));
    await page.click('#modeLive');
    await page.waitForTimeout(200);
    const liveRows = await page.$$eval('#pairBody tr', (trs) =>
      trs.map((tr) => Array.from(tr.children).map((td) => td.textContent.trim()).join('|')));
    if (flushRows.length !== liveRows.length) throw new Error('row count differs');
    for (let i = 0; i < flushRows.length; i++) {
      if (flushRows[i] !== liveRows[i]) throw new Error('row ' + i + ' differs:\n flush=' + flushRows[i] + '\n live=' + liveRows[i]);
    }
  });

  // ---- cache re-entry: 304 ----
  await test('re-entering the same page version transfers zero body bytes', async () => {
    // Fetch the bundle once to learn its ETag, then re-request conditionally.
    const first = await req(server, 'GET', '/app.bundle.js', { 'accept-encoding': 'gzip' });
    if (first.status !== 200) throw new Error('first bundle status ' + first.status);
    const etag = first.headers.etag;
    const second = await req(server, 'GET', '/app.bundle.js', { 'accept-encoding': 'gzip', 'if-none-match': etag });
    if (second.status !== 304) throw new Error('re-entry status ' + second.status);
    if (second.body.length !== 0) throw new Error('re-entry body bytes ' + second.body.length);
  });

  await test('no uncaught page errors during the session', async () => {
    if (pageErrors.length) throw new Error('page errors: ' + pageErrors.join(' | '));
  });

  await test('total decompressed program code downloaded stays under 30000 bytes', async () => {
    await page.waitForTimeout(400); // let bundle settle in the log
    const code = netLog.filter((r) => /app\.bundle\.js|program-bundle/.test(r.url) && r.status === 200);
    if (!code.length) throw new Error('no bundle response recorded');
    const totalUncompressed = code.reduce((a, r) => a + (r.uncompressed || 0), 0);
    console.log('       program code responses: ' + code.map((r) => r.url.split('/').pop() + '=' + r.uncompressed).join(', '));
    if (!(totalUncompressed > 0 && totalUncompressed < 30000)) {
      throw new Error('decompressed code total ' + totalUncompressed + ' not in (0, 30000)');
    }
  });

  await browser.close();
  server.close();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
