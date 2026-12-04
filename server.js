'use strict';
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { validateVideoUrl, ValidationError } = require('./lib_validate');

const config = {
  port: Number(process.env.PORT) || 3000,
  upstreamBase: (process.env.UPSTREAM_API_BASE || 'https://hakunaymatatah5-api.aoneroom.com/api').replace(/\/+$/, ''),
  upstreamPath: process.env.UPSTREAM_PATH || '',
  upstreamMethod: (process.env.UPSTREAM_METHOD || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET',
  upstreamKey: process.env.UPSTREAM_API_KEY || '',
  upstreamKeyHeader: process.env.UPSTREAM_API_KEY_HEADER || 'x-api-key',
  timeoutMs: Number(process.env.REQUEST_TIMEOUT_MS) || 15000,
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  rateWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60000,
  rateMax: Number(process.env.RATE_LIMIT_MAX) || 30
};

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));

app.use(cors({
  origin(origin, cb) {
    // Allow server-to-server / curl requests (no Origin header) and configured origins only
    if (!origin || config.corsOrigins.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
  maxAge: 600
}));

app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  next();
});

const limiter = rateLimit({
  windowMs: config.rateWindowMs,
  limit: config.rateMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests, slow down.' } })
});

function errorBody(code, message, extra) {
  return { success: false, error: { code, message, ...(extra || {}) } };
}

async function callUpstream(videoUrl, fetchImpl = fetch) {
  const target = new URL(config.upstreamBase + config.upstreamPath);
  const headers = { Accept: 'application/json', 'User-Agent': 'AniVerse-Video-API/1.0' };
  if (config.upstreamKey) headers[config.upstreamKeyHeader] = config.upstreamKey;

  const init = { method: config.upstreamMethod, headers, redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs) };
  if (config.upstreamMethod === 'GET') {
    target.searchParams.set('video_url', videoUrl);
  } else {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify({ video_url: videoUrl });
  }

  let res;
  try {
    res = await fetchImpl(target, init);
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return { status: 504, body: errorBody('UPSTREAM_TIMEOUT', `Upstream API did not respond within ${config.timeoutMs}ms`) };
    }
    const cause = err && err.cause && (err.cause.code || err.cause.message);
    return { status: 502, body: errorBody('UPSTREAM_UNREACHABLE', 'Could not reach the upstream API', cause ? { cause: String(cause) } : undefined) };
  }

  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; }
  catch {
    return { status: 502, body: errorBody('UPSTREAM_MALFORMED_RESPONSE', 'Upstream API returned a non-JSON response', { upstream_status: res.status }) };
  }
  if (data === null) {
    return { status: 502, body: errorBody('UPSTREAM_EMPTY_RESPONSE', 'Upstream API returned an empty response', { upstream_status: res.status }) };
  }
  if (!res.ok) {
    // Pass the upstream error body through untouched so nothing is invented
    return { status: res.status >= 500 ? 502 : res.status, body: errorBody('UPSTREAM_ERROR', `Upstream API responded with HTTP ${res.status}`, { upstream_status: res.status, upstream_response: data }) };
  }
  // Success: return the upstream JSON exactly as received
  return { status: 200, body: data };
}

async function handleExtract(req, res, rawUrl) {
  let videoUrl;
  try {
    videoUrl = await validateVideoUrl(rawUrl);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json(errorBody(err.code, err.message));
    return res.status(500).json(errorBody('INTERNAL_ERROR', 'Unexpected validation error'));
  }
  const result = await app.locals.callUpstream(videoUrl);
  return res.status(result.status).json(result.body);
}

app.locals.callUpstream = callUpstream;

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'aniverse-video-api', timestamp: new Date().toISOString() });
});

app.post('/api/extract', limiter, (req, res) => handleExtract(req, res, req.body && req.body.video_url));
app.get('/api/extract', limiter, (req, res) => handleExtract(req, res, req.query.video_url));

app.use((req, res) => res.status(404).json(errorBody('NOT_FOUND', 'Route not found')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') return res.status(400).json(errorBody('INVALID_JSON', 'Request body is not valid JSON'));
  if (err && err.type === 'entity.too.large') return res.status(413).json(errorBody('PAYLOAD_TOO_LARGE', 'Request body too large'));
  console.error(err);
  res.status(500).json(errorBody('INTERNAL_ERROR', 'Internal server error'));
});

if (require.main === module) {
  app.listen(config.port, () => console.log(`AniVerse Video API listening on http://localhost:${config.port}`));
}

module.exports = app;
module.exports.callUpstream = callUpstream;
module.exports.config = config;
