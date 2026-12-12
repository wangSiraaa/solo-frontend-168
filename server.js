'use strict';
/*
 * Rehearsal review room — local HTTP server.
 *
 * Serves three things:
 *   1. A "lobby" (front hall) page that is the only thing reachable before the
 *      voting entrance opens.  Any attempt to reach the review app while the
 *      entrance is closed is answered with the lobby instead of program code.
 *   2. Once the entrance opens, the single-page review app and its scripts.
 *   3. Stable caching headers for the app code so a re-entry into the same
 *      version of the review page costs zero body bytes ("304 Not Modified").
 *
 * Nothing here phones home; everything is local.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PUBLIC_DIR = path.join(__dirname, 'public');

// The entrance opens on demand.  In the tests we flip it programmatically.
let entranceOpen = false;
let gateOpensAt = null;      // optional wall-clock timestamp
const openWaiters = [];

function now() { return Date.now(); }

function entranceIsOpen() {
  if (gateOpensAt != null && now() >= gateOpensAt) entranceOpen = true;
  return entranceOpen;
}

/**
 * Open the voting entrance.  Resolves any lobby requests that were waiting
 * (long-poll).  Records the moment so tests can measure how long the lobby
 * served downloads before the entrance became usable.
 */
function openEntrance() {
  entranceOpen = true;
  gateOpensAt = now();
  while (openWaiters.length) {
    const resolve = openWaiters.shift();
    resolve({ opened: true, at: gateOpensAt });
  }
}

function closeEntrance() {
  entranceOpen = false;
  gateOpensAt = null;
}

function whenOpen(timeoutMs) {
  if (entranceIsOpen()) return Promise.resolve({ opened: true, at: gateOpensAt || now() });
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const i = openWaiters.indexOf(handler);
      if (i >= 0) openWaiters.splice(i, 1);
      resolve({ opened: false, timeout: true });
    }, timeoutMs || 30000);
    const handler = (v) => { clearTimeout(timer); resolve(v); };
    openWaiters.push(handler);
  });
}

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveFile(res, filePath, req, opts) {
  opts = opts || {};
  let body, stat;
  try {
    body = fs.readFileSync(filePath);
    stat = fs.statSync(filePath);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return 0;
  }
  const etag = '"' + sha1(body) + '"';
  const lastModified = stat.mtime.toUTCString();
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'ETag': etag,
    'Last-Modified': lastModified,
    'Cache-Control': opts.cacheControl || 'no-cache',
    'Vary': 'Accept-Encoding'
  };
  // Conditional re-entry: same version -> zero body bytes.
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return 0;
  }
  if (!req.headers['if-none-match'] && req.headers['if-modified-since'] === lastModified) {
    res.writeHead(304, headers);
    res.end();
    return 0;
  }

  // Compress text payloads when the client accepts it.  The body on the wire is
  // the gzipped bytes; `X-Uncompressed-Length` states the plaintext size so a
  // client (or the tests) can verify the 30 KB "decompressed text" budget.
  let wire = body;
  const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const compressible = /^(text\/|application\/(javascript|json))/.test(headers['Content-Type']);
  if (acceptsGzip && compressible && body.length > 512) {
    wire = zlib.gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
    headers['X-Uncompressed-Length'] = String(body.length);
  }

  headers['Content-Length'] = wire.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : wire);
  return req.method === 'HEAD' ? 0 : wire.length;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': MIME['.json'], 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// Byte accounting for the "program code downloaded during the lobby wait"
// budget check.  The lobby must never serve application scripts; only once the
// entrance is open do app assets flow, and the server reports their sizes.
const servedAppBytes = []; // { path, bytes, at }

function createServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    // ---- control plane (local only) ----
    if (pathname === '/api/status') {
      return json(res, 200, {
        entranceOpen: entranceIsOpen(),
        appBytes: servedAppBytes.reduce((a, b) => a + b.bytes, 0),
        assets: servedAppBytes.map((a) => ({ path: a.path, bytes: a.bytes }))
      });
    }
    if (pathname === '/api/open' && req.method === 'POST') {
      await readBody(req);
      openEntrance();
      return json(res, 200, { entranceOpen: true });
    }
    if (pathname === '/api/close' && req.method === 'POST') {
      await readBody(req);
      closeEntrance();
      return json(res, 200, { entranceOpen: false });
    }
    if (pathname === '/api/wait-open') {
      const timeout = Number(url.searchParams.get('timeout') || 30000);
      const r = await whenOpen(timeout);
      return json(res, 200, r);
    }

    // Program bundle: the script the review page needs, gzipped.  The response
    // reports both wire bytes and decompressed text length.  Only available
    // once the entrance is open -- during the lobby wait this path is treated
    // as an app route and the lobby is returned instead.
    if (pathname === '/api/program-bundle') {
      if (!entranceIsOpen()) {
        return serveFile(res, path.join(PUBLIC_DIR, 'lobby.html'), req, { cacheControl: 'no-store' });
      }
      const bundlePath = path.join(PUBLIC_DIR, 'app.bundle.js');
      const plain = fs.readFileSync(bundlePath);
      const gz = zlib.gzipSync(plain);
      const etag = '"bundle-' + sha1(plain) + '"';
      const headers = {
        'Content-Type': 'application/javascript; charset=utf-8',
        'ETag': etag,
        'Cache-Control': 'public, max-age=0, must-revalidate',
        'Vary': 'Accept-Encoding',
        'X-Uncompressed-Length': String(plain.length)
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = gz.length;
      res.writeHead(200, headers);
      return res.end(req.method === 'HEAD' ? undefined : gz);
    }

    // ---- gate: lobby until voting entrance is usable ----
    const isAppAsset = pathname === '/' ||
      pathname === '/index.html' ||
      pathname.startsWith('/app') ||
      pathname.endsWith('.js') ||
      pathname.endsWith('.css');

    if (!entranceIsOpen()) {
      // Only the lobby is reachable.  App routes get the lobby, never code.
      if (pathname === '/lobby' || pathname === '/lobby.html' || pathname === '/favicon.ico') {
        if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
        return serveFile(res, path.join(PUBLIC_DIR, 'lobby.html'), req, { cacheControl: 'no-store' });
      }
      if (isAppAsset) {
        // Not yet: answer with the lobby, tagged so the client knows to retry.
        res.setHeader('X-Entrance-Closed', '1');
        return serveFile(res, path.join(PUBLIC_DIR, 'lobby.html'), req, { cacheControl: 'no-store' });
      }
      return serveFile(res, path.join(PUBLIC_DIR, 'lobby.html'), req, { cacheControl: 'no-store' });
    }

    // ---- entrance open: serve the review app ----
    if (pathname === '/lobby' || pathname === '/lobby.html') {
      return serveFile(res, path.join(PUBLIC_DIR, 'lobby.html'), req, { cacheControl: 'no-store' });
    }
    if (pathname === '/' || pathname === '/index.html') {
      const bytes = serveFile(res, path.join(PUBLIC_DIR, 'index.html'), req, {
        cacheControl: 'no-cache'
      });
      if (bytes) servedAppBytes.push({ path: '/index.html', bytes, at: now() });
      return;
    }
    // static assets from public/
    const safe = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(PUBLIC_DIR, safe);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403); return res.end('forbidden');
    }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const cacheControl = /\.(js|css)$/.test(filePath) ? 'public, max-age=0, must-revalidate' : 'no-cache';
      const bytes = serveFile(res, filePath, req, { cacheControl });
      if (bytes && /\.(js|css)$/.test(filePath)) servedAppBytes.push({ path: pathname, bytes, at: now() });
      return;
    }
    // SPA fallback
    const bytes = serveFile(res, path.join(PUBLIC_DIR, 'index.html'), req, { cacheControl: 'no-cache' });
    if (bytes) servedAppBytes.push({ path: '/index.html (fallback)', bytes, at: now() });
  });
  return server;
}

module.exports = {
  createServer,
  openEntrance,
  closeEntrance,
  entranceIsOpen,
  whenOpen,
  resetBytes: () => { servedAppBytes.length = 0; },
  getServedAppBytes: () => servedAppBytes.slice(),
  PUBLIC_DIR
};

// Direct run: ensure the bundle exists, then listen.  The entrance starts open
// for a real user session (the lobby/closed gate is exercised by the tests).
if (require.main === module) {
  const bundlePath = path.join(PUBLIC_DIR, 'app.bundle.js');
  if (!fs.existsSync(bundlePath)) {
    console.log('app.bundle.js missing; running build...');
    require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'scripts', 'build.js')], { stdio: 'inherit' });
  }
  openEntrance();
  const port = Number(process.env.PORT || 3000);
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log('排演评议室 running at http://127.0.0.1:' + port + '/');
  });
}
