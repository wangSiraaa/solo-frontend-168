'use strict';
// Run with: node tests/server.test.js
const assert = require('assert');
const http = require('http');
const path = require('path');
const S = require(path.join(__dirname, '..', 'server.js'));

let passed = 0, failed = 0;
const fails = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok   - ' + name); }
  catch (e) { failed++; fails.push({ name, e }); console.error('FAIL - ' + name + '\n       ' + e.message); }
}

function req(server, method, pathname, headers) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const r = http.request({
      host: '127.0.0.1', port: addr.port, method, path: pathname, headers: headers || {}
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body, text: body.toString('utf8') });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = S.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  S.closeEntrance();
  S.resetBytes();

  await test('lobby is reachable and is the only content before entrance opens', async () => {
    const res = await req(server, 'GET', '/');
    assert.strictEqual(res.status, 200);
    assert.ok(/大厅/.test(res.text), 'root should show the lobby before opening');
  });

  await test('app bundle is NOT served before the entrance opens', async () => {
    const res = await req(server, 'GET', '/app.bundle.js');
    assert.ok(/大厅/.test(res.text), 'bundle path should return the lobby, not code');
    assert.ok(!/BallotModel/.test(res.text), 'no program body leaks while closed');
    assert.strictEqual(res.headers['x-entrance-closed'], '1');
  });

  await test('model.js is NOT served before the entrance opens', async () => {
    const res = await req(server, 'GET', '/model.js');
    assert.ok(/大厅/.test(res.text));
    assert.strictEqual(res.headers['x-entrance-closed'], '1');
  });

  await test('nothing downloaded during the lobby wait counts as program bytes', async () => {
    // hammer every app route while closed
    for (const p of ['/', '/index.html', '/app.js', '/app.bundle.js', '/model.js', '/booking.js', '/cache.js', '/style.css']) {
      await req(server, 'GET', p);
    }
    const st = JSON.parse((await req(server, 'GET', '/api/status')).text);
    assert.strictEqual(st.entranceOpen, false);
    assert.strictEqual(st.appBytes, 0, 'no app bytes while entrance closed');
  });

  await test('after opening, the review app and the bundle are served', async () => {
    S.openEntrance();
    const idx = await req(server, 'GET', '/');
    assert.strictEqual(idx.status, 200);
    assert.ok(/排演评议室/.test(idx.text), 'root now serves the app');
    const bundle = await req(server, 'GET', '/app.bundle.js', { 'accept-encoding': 'gzip' });
    assert.strictEqual(bundle.status, 200);
    assert.strictEqual(bundle.headers['content-encoding'], 'gzip');
    const uncompressed = Number(bundle.headers['x-uncompressed-length']);
    assert.ok(uncompressed < 30000, 'decompressed bundle under 30000 bytes, got ' + uncompressed);
    // and it really decompresses to valid JS
    const zlib = require('zlib');
    const text = zlib.gunzipSync(bundle.body).toString('utf8');
    assert.ok(/BallotModel/.test(text), 'bundle contains the model');
    assert.strictEqual(Buffer.byteLength(text), uncompressed);
  });

  await test('decompressed program code served during the lobby wait is zero (< 30000)', async () => {
    // Measure precisely: close the gate, clear the byte log, hammer every app
    // route, and confirm the server served no program code at all.
    S.closeEntrance();
    S.resetBytes();
    for (const p of ['/', '/index.html', '/app.bundle.js', '/api/program-bundle', '/model.js', '/style.css']) {
      const r = await req(server, 'GET', p, { 'accept-encoding': 'gzip' });
      assert.ok(!/BallotModel|__room/.test(r.text), p + ' must not serve program code while closed');
    }
    const st = JSON.parse((await req(server, 'GET', '/api/status')).text);
    assert.strictEqual(st.appBytes, 0, 'zero program bytes served during the wait');
    S.openEntrance();
  });

  await test('same-version re-entry costs zero body bytes (304 on every asset)', async () => {
    const paths = ['/index.html', '/app.bundle.js', '/style.css'];
    const etags = {};
    for (const p of paths) {
      const first = await req(server, 'GET', p);
      assert.strictEqual(first.status, 200, p + ' first load 200');
      assert.ok(first.headers.etag, p + ' has etag');
      etags[p] = first.headers.etag;
    }
    // re-enter same version: conditional GETs
    let bodyBytes = 0;
    for (const p of paths) {
      const second = await req(server, 'GET', p, { 'if-none-match': etags[p] });
      assert.strictEqual(second.status, 304, p + ' re-entry should be 304, got ' + second.status);
      assert.strictEqual(second.body.length, 0, p + ' re-entry body must be empty');
      bodyBytes += second.body.length;
    }
    assert.strictEqual(bodyBytes, 0, 'zero body re-transferred on re-entry');
  });

  await test('the program bundle re-entry is also a zero-byte 304', async () => {
    const first = await req(server, 'GET', '/api/program-bundle');
    assert.strictEqual(first.status, 200);
    const etag = first.headers.etag;
    const second = await req(server, 'GET', '/api/program-bundle', { 'if-none-match': etag });
    assert.strictEqual(second.status, 304);
    assert.strictEqual(second.body.length, 0);
  });

  await test('conditional re-entry also works via If-Modified-Since', async () => {
    const first = await req(server, 'GET', '/app.bundle.js');
    const lm = first.headers['last-modified'];
    const second = await req(server, 'GET', '/app.bundle.js', { 'if-modified-since': lm });
    assert.strictEqual(second.status, 304);
    assert.strictEqual(second.body.length, 0);
  });

  await test('wait-open long poll resolves when entrance opens', async () => {
    S.closeEntrance();
    const waitP = req(server, 'GET', '/api/wait-open?timeout=5000').then((r) => JSON.parse(r.text));
    await sleep(150);
    S.openEntrance();
    const r = await waitP;
    assert.strictEqual(r.opened, true);
  });

  await test('closing hides the app again', async () => {
    S.closeEntrance();
    const res = await req(server, 'GET', '/app.bundle.js');
    assert.ok(/大厅/.test(res.text));
    assert.strictEqual(res.headers['x-entrance-closed'], '1');
  });

  server.close();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
