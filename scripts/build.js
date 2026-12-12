'use strict';
/*
 * Build the review room's program payload.
 *
 * The four source scripts are concatenated and minified into a single
 * `public/app.bundle.js`.  The page loads that one file; the Node test suite
 * keeps loading the readable sources directly.
 *
 * The build asserts the decompressed payload stays under 30,000 bytes -- the
 * "正文长度合计要低于三万字节" budget for the code the page actually downloads
 * and decompresses.
 */
const fs = require('fs');
const path = require('path');
const { minify } = require('terser');

const PUBLIC = path.join(__dirname, '..', 'public');
const SOURCES = ['model.js', 'booking.js', 'cache.js', 'app.js'];
const BUDGET = 30000;

(async () => {
  const parts = [];
  for (const f of SOURCES) {
    const code = fs.readFileSync(path.join(PUBLIC, f), 'utf8');
    parts.push('/* ' + f + ' */\n' + code);
  }
  const combined = parts.join('\n;\n');

  const result = await minify(combined, {
    ecma: 2018,
    compress: { passes: 2, drop_console: false, pure_getters: false },
    mangle: true,
    format: { comments: false }
  });
  if (result.error) throw result.error;

  const out = '/** rehearsal-review-room bundle (built from model/booking/cache/app) */\n' + result.code;
  const bytes = Buffer.byteLength(out);
  fs.writeFileSync(path.join(PUBLIC, 'app.bundle.js'), out);

  console.log('sources:      ' + SOURCES.join(', '));
  console.log('combined:     ' + Buffer.byteLength(combined) + ' bytes');
  console.log('minified:     ' + bytes + ' bytes (decompressed budget ' + BUDGET + ')');

  if (bytes >= BUDGET) {
    console.error('FAIL: bundle ' + bytes + ' bytes >= budget ' + BUDGET);
    process.exit(1);
  }
  console.log('OK: bundle is under the 30,000-byte decompressed budget');
})();
