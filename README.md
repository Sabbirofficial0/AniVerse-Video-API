# AniVerse Video API

A small Node.js (Express) backend for AniVerse. It accepts a video URL, validates it, forwards it to the Hakunamatata H5 API as the `video_url` parameter, and returns the upstream JSON **exactly as received**. It does not invent, rename, or fake response fields.

> **Status of the upstream API (tested Dec 4, 2026):** the configured host `hakunaymatatah5-api.aoneroom.com` does **not resolve in DNS** (NXDOMAIN), so a successful extraction has **not** been verified. The backend returns a clean `502 UPSTREAM_UNREACHABLE` in that case. Once you have the correct host/path, set `UPSTREAM_API_BASE` / `UPSTREAM_PATH` and run `npm test` to see the live result.

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Health status |
| POST | `/api/extract` | Body: `{ "video_url": "https://..." }` |
| GET | `/api/extract?video_url=...` | Same as POST, via query string |

### Responses

- **Success (200):** the upstream JSON body, unchanged.
- **Errors:** `{ "success": false, "error": { "code": "...", "message": "..." } }`

| Code | HTTP | When |
| --- | --- | --- |
| `MISSING_URL` / `INVALID_URL` | 400 | No URL, bad URL, non-http(s), credentials in URL, disallowed port |
| `BLOCKED_HOST` / `UNRESOLVABLE_HOST` | 400 | localhost, private/reserved IPs, internal hostnames, or DNS that resolves to them |
| `INVALID_JSON` | 400 | Malformed request body |
| `RATE_LIMITED` | 429 | Too many requests from one IP |
| `UPSTREAM_ERROR` | upstream 4xx / 502 | Upstream returned an error (its body is included as `upstream_response`) |
| `UPSTREAM_MALFORMED_RESPONSE` / `UPSTREAM_EMPTY_RESPONSE` | 502 | Upstream returned non-JSON or nothing |
| `UPSTREAM_UNREACHABLE` | 502 | DNS/network failure reaching upstream |
| `UPSTREAM_TIMEOUT` | 504 | Upstream exceeded `REQUEST_TIMEOUT_MS` |

## Security

- URL validation: http/https only, max 2048 chars, no embedded credentials, ports limited to 80/443/8080/8443.
- SSRF protection: blocks localhost, `.local`/`.internal`-style names, numeric/decimal IP tricks, and any IPv4/IPv6 address that isn't globally routable (loopback, private, link-local incl. `169.254.169.254`, CGNAT, multicast, IPv4-mapped IPv6). Hostnames are DNS-resolved and rejected if **any** record is non-public.
- The server only ever calls the fixed upstream URL from config; upstream redirects are refused.
- Upstream timeout (`REQUEST_TIMEOUT_MS`), per-IP rate limiting on `/api/extract`, 10 KB body limit.
- CORS allows only origins in `CORS_ORIGINS`.
- Secrets (optional `UPSTREAM_API_KEY`) come from environment variables only and are never returned to clients.
- This service does not bypass DRM, authentication, or access restrictions; it only relays what the upstream API returns.

## Run locally

```bash
cp .env.example .env     # set CORS_ORIGINS to your AniVerse domain
npm install
npm start                # http://localhost:3000
npm test                 # 25 tests incl. one informational live upstream call
```

```bash
curl http://localhost:3000/api/health
curl -X POST http://localhost:3000/api/extract -H "Content-Type: application/json" -d '{"video_url":"https://example.com/watch/123"}'
curl "http://localhost:3000/api/extract?video_url=https%3A%2F%2Fexample.com%2Fwatch%2F123"
```

## Configuration

See `.env.example`. Because the exact upstream route and method weren't documented, they're configurable:

- `UPSTREAM_API_BASE` (default `https://hakunaymatatah5-api.aoneroom.com/api`)
- `UPSTREAM_PATH` (e.g. `/extract`, default empty)
- `UPSTREAM_METHOD` = `GET` (sends `?video_url=`) or `POST` (sends JSON `{ "video_url" }`)

## Deploy to Vercel

1. Import this repository at https://vercel.com/new (framework preset: **Other**).
2. Add environment variables from `.env.example` (at least `CORS_ORIGINS`, plus the upstream settings).
3. Deploy. `vercel.json` routes all requests to `api/index.js`, which serves the Express app.
4. Check `https://<your-app>.vercel.app/api/health`.

CLI alternative: `npm i -g vercel && vercel && vercel --prod`.

Note: the rate limiter is in-memory, so on serverless it applies per instance. For strict global limits, back it with a shared store (e.g. Upstash Redis via `rate-limit-redis`).

## Cloudflare Workers

**Not tested, so not claimed as compatible.** Practical notes if you want to port it:

- Express needs Workers' Node compatibility (`compatibility_flags = ["nodejs_compat"]`) plus an adapter; a lighter path is rewriting the three routes with Hono, keeping `callUpstream` (it already uses standard `fetch`, `URL`, and `AbortSignal.timeout`).
- `dns.lookup` isn't available on Workers, so the DNS-resolution SSRF check would need DNS-over-HTTPS (e.g. `https://cloudflare-dns.com/dns-query`) or be dropped in favour of the string/IP checks, which still run.
- Use Cloudflare's Rate Limiting binding instead of `express-rate-limit`.
