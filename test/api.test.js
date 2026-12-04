'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('../server.js');
const { callUpstream, config } = app;

let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = (p) => fetch(base + p);
const post = (p, body, raw) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw ?? JSON.stringify(body) });

test('GET /api/health returns ok', async () => {
  const r = await get('/api/health');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.status, 'ok');
});

const badUrls = [
  ['missing', undefined, 'MISSING_URL'],
  ['not a url', 'not a url', 'INVALID_URL'],
  ['ftp scheme', 'ftp://example.com/v.mp4', 'INVALID_URL'],
  ['javascript scheme', 'javascript:alert(1)', 'INVALID_URL'],
  ['localhost', 'http://localhost/v.mp4', 'BLOCKED_HOST'],
  ['127.0.0.1', 'http://127.0.0.1/v.mp4', 'BLOCKED_HOST'],
  ['10.x private', 'http://10.0.0.5/v.mp4', 'BLOCKED_HOST'],
  ['192.168 private', 'http://192.168.1.1/v.mp4', 'BLOCKED_HOST'],
  ['cloud metadata', 'http://169.254.169.254/latest/meta-data', 'BLOCKED_HOST'],
  ['ipv6 loopback', 'http://[::1]/v.mp4', 'BLOCKED_HOST'],
  ['ipv4-mapped ipv6', 'http://[::ffff:127.0.0.1]/v.mp4', 'BLOCKED_HOST'],
  ['decimal ip', 'http://2130706433/v.mp4', 'BLOCKED_HOST'],
  ['.internal host', 'http://db.internal/v.mp4', 'BLOCKED_HOST'],
  ['credentials', 'http://user:pass@example.com/v.mp4', 'INVALID_URL'],
  ['odd port', 'http://example.com:6379/', 'INVALID_URL'],
];
for (const [name, url, code] of badUrls) {
  test(`rejects ${name} (POST and GET)`, async () => {
    const r1 = await post('/api/extract', url === undefined ? {} : { video_url: url });
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).error.code, code);
    const r2 = await get('/api/extract' + (url === undefined ? '' : '?video_url=' + encodeURIComponent(url)));
    assert.equal(r2.status, 400);
    assert.equal((await r2.json()).error.code, code);
  });
}

test('rejects malformed JSON body', async () => {
  const r = await post('/api/extract', null, '{bad json');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, 'INVALID_JSON');
});

test('unknown route returns 404', async () => {
  assert.equal((await get('/nope')).status, 404);
});

// Upstream failure handling (simulated failures only; no fake success data)
test('upstream timeout -> 504', async () => {
  const f = () => Promise.reject(Object.assign(new Error('t'), { name: 'TimeoutError' }));
  const r = await callUpstream('https://example.com/v.mp4', f);
  assert.equal(r.status, 504);
  assert.equal(r.body.error.code, 'UPSTREAM_TIMEOUT');
});
test('upstream network error -> 502', async () => {
  const f = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
  const r = await callUpstream('https://example.com/v.mp4', f);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'UPSTREAM_UNREACHABLE');
});
test('upstream non-JSON -> 502', async () => {
  const f = async () => new Response('<html>oops</html>', { status: 200 });
  const r = await callUpstream('https://example.com/v.mp4', f);
  assert.equal(r.body.error.code, 'UPSTREAM_MALFORMED_RESPONSE');
});
test('upstream empty body -> 502', async () => {
  const f = async () => new Response('', { status: 200 });
  const r = await callUpstream('https://example.com/v.mp4', f);
  assert.equal(r.body.error.code, 'UPSTREAM_EMPTY_RESPONSE');
});
test('upstream 500 -> 502 with upstream body preserved', async () => {
  const f = async () => new Response(JSON.stringify({ msg: 'boom' }), { status: 500 });
  const r = await callUpstream('https://example.com/v.mp4', f);
  assert.equal(r.status, 502);
  assert.deepEqual(r.body.error.upstream_response, { msg: 'boom' });
});
test('upstream request carries video_url', async () => {
  let seen;
  const f = async (u) => { seen = u; return new Response('', { status: 200 }); };
  await callUpstream('https://example.com/v.mp4', f);
  assert.equal(new URL(seen).searchParams.get('video_url'), 'https://example.com/v.mp4');
});

// Live check against the real upstream. Reports what actually happens; never asserts success.
test('live upstream call (informational)', async () => {
  const r = await callUpstream('https://example.com/video');
  console.log(`[live] ${config.upstreamBase}${config.upstreamPath} -> HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.ok(r.status >= 200);
});
