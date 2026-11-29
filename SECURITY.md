# Security

LifeLens is a thin, hardened proxy in front of a multimodal LLM. This document
describes the security baseline and how to operate it safely.

## Reporting a vulnerability

Please do not open a public issue for security problems. Instead, open a private
GitHub security advisory on this repository, or email the maintainer at
mail2surajsuresh@gmail.com. We aim to acknowledge reports within a few days.

## Secrets

- The Anthropic API key is the only secret. It lives **server-side only**, read
  from the `ANTHROPIC_API_KEY` environment variable in `backend/app/main.py`. It
  is never sent to or referenced by the frontend.
- `.env` is gitignored and has never been committed. Only `backend/.env.example`,
  which holds placeholders, is tracked.
- In production the key is held by the platform's secret store (Render environment
  variables), not a plaintext file. Any managed secrets manager (AWS Secrets
  Manager, Vault, platform env vars) works the same way: inject it as an env var.

### Least privilege and rotation

- Create a **workspace-scoped** key in the Anthropic console rather than an
  org-wide one, so its blast radius is limited to this project.
- Set a **hard monthly spend limit** on that key in the console. This is the real
  cost backstop; the in-app daily budget below is a fast-acting complement, not a
  billing guarantee.
- Rotate the key if it is ever exposed (shared screen, logs, a leaked dotfile).
  Rotation is a console action plus updating the `ANTHROPIC_API_KEY` env var on
  the host; no code change is needed.

## Rate limiting and cost controls

All public endpoints (`/scan`, `/chat`) are guarded. `/health` is not, so uptime
checks stay cheap.

- **Per-visitor, layered windows.** A burst window (default 5 requests / 60s)
  stops rapid-fire use, and a sustained window (default 20 / hour) caps
  longer-run use. Whichever trips first returns **429** with a `Retry-After`
  header. A refused request is not recorded, so retries do not push a caller
  deeper.
- **Who a visitor is, behind two proxies.** The socket's peer is a proxy for
  everyone, so callers are read from `X-Forwarded-For`. Requests from the app
  arrive through Vercel, which overwrites that header with the visitor's
  address, so the leftmost entry is the visitor. The API host is also reachable
  directly, where a caller can write anything on the left, but not on the
  right: the last entry is appended by the proxy nearest the service, and the
  socket's peer is that proxy itself. All three are limited (the last two at 20
  visitors' worth by default), so a forged visitor address buys nothing beyond
  that ceiling. IPv6 callers count by /64.
- **The honest limit of that design.** For traffic through the app, the
  "network" is Vercel, so the network ceiling is also a ceiling on everyone
  using the app at once (100 requests a minute by default). Telling app traffic
  from direct traffic for certain needs a secret that Vercel adds to each
  request and the host checks; that is the next hardening step, and it would
  let the host refuse direct calls outright.
- **Service-wide daily budget.** The Anthropic API has no per-request hard
  ceiling, so total upstream calls are capped per UTC day (default 1000). Once
  spent, endpoints return **503** with a `Retry-After` pointing at the next UTC
  midnight. The budget is charged only on an actual upstream call, so rejected
  input never consumes it, and a call the model API refused is refunded.
- **Outage breaker.** If the model account itself refuses a call (bad key, no
  credit, unknown model), the service stops calling it for 10 minutes and
  `/health` reports the demo closed, instead of every request failing in turn.
- **Bounded work per answer.** Web search is capped at 2 searches per answer,
  every call has a 100 second deadline, and request bodies over 15 MB are
  refused before they are read into memory.

All limits are tunable via environment variables (see `backend/.env.example`).

### Pausing the service

To take the API offline (incident response, maintenance, runaway cost), set
`LIFELENS_PAUSED` to `1` on the host. `/scan` and `/chat` then return 503 and
stop all upstream calls; `/health` stays up and reports `"paused": true`. Unset
it to resume. The flag is read per request, so no code change is needed to flip
it. This is a kill switch only; it does not stop direct traffic to the host if
the host itself stays running, so for a hard stop also suspend the service in
your platform dashboard.

Either way the frontend can stay up. It reads `/health` on load and shows a
"demo offline" screen when the API reports `"paused": true` or the host answers
with an error page (a suspended Render service returns 503 for every path), so
visitors see a clear notice instead of failed requests. `"paused"` is also true
while the outage breaker is open or the daily budget is spent, with a `reason`.

> Scaling note: the limiter and budget are in-memory and per-process. That is
> correct on a single instance (the current Render deployment). If you scale to
> multiple instances, move this state to a shared store such as Redis so the
> limits hold across the fleet.

## Transport and headers

- HTTPS is terminated by the hosting platforms (Render for the API, Vercel for the
  frontend). The browser only ever talks to one origin; Vercel rewrites `/scan`,
  `/chat`, and `/health` to the API server-side.
- **CORS** admits only the exact origins listed in `LIFELENS_CORS_ORIGINS`
  (by default just the local dev server). A `*` in that list is ignored and
  logged, so a careless setting cannot open the API to every website. The app
  itself never depends on CORS, because it reaches the API through the
  same-origin rewrites above.
- The **API** sends `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a restrictive
  `Permissions-Policy`, and `Content-Security-Policy: default-src 'none'` on every
  response, including errors. The API only returns JSON, so it renders nothing.
- The **frontend** (`frontend/vercel.json`) sends HSTS with `preload`, a strict
  enforced CSP (`script-src 'self'` and `style-src 'self'`: no inline script and
  no inline style), `X-Frame-Options: DENY`, nosniff, `Referrer-Policy`, and a
  `Permissions-Policy` that allows the camera (the PWA needs it) while denying
  microphone and geolocation.
- Every API response carries `Cache-Control: no-store` and an `X-Request-ID`
  that also appears in the server log.

## Input validation

Requests are validated by Pydantic schemas (`backend/app/models.py`) before any
model call: an allowlist of image media types, base64 validated and size-capped at
5 MB, note and message length caps, and caps on message and image counts. Source
URLs returned by the model are only rendered as links when they match `https?://`,
so a `javascript:` URL cannot become a clickable link.

## What the model is trusted with

Nothing but words. It has no tools except an optional, capped web search, and
its answer is held to a JSON schema and rendered as text, never as HTML.

- **Text inside a photo is treated as material, not instructions.** The prompt
  says so and says why. This lowers the odds of a scanned document steering the
  answer; published research is clear that no prompt-level defence is reliable
  against a determined attacker, which is why the model is given nothing to
  misuse.
- **Sources are checked in code.** A model can write a convincing link to a page
  that does not exist. A source is shown only if the search tool returned a page
  on the same site.
- **Confidence is checked in code.** An answer that rests on something the model
  reported it could not read is never shown as high confidence.
- **Device hints are validated.** The browser's locale and time zone go into the
  prompt, so anything that does not look like one is dropped.
- The conversation history is supplied by the client, so a caller can forge
  Berry's earlier turns. That is a way to waste one's own allowance, not a way
  to reach anything: there is nothing behind the model to reach.
