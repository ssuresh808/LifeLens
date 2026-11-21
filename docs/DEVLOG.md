# DEVLOG: how LifeLens was built, step by step

A public journal of every milestone in this project. Newest entries at the bottom. Each entry says what was built, why, and what problem it solved, so anyone reading this repo can follow the whole journey.

---

## Milestone 1: Project foundation

**Built:** FastAPI backend with a single `/scan` endpoint, Pydantic request/response schemas, per-mode prompt system with a shared JSON output contract, in-process rate limiting, and an 8-test pytest suite. React + Vite PWA frontend with a camera-first viewfinder UI and six expert modes (auto, plant, document, fix-it, nutrition, translate).

**Why:** Most AI demos are chat boxes. The goal was a product: photograph a real-world problem, get structured expert help. The key early decision was one output schema for every mode: it keeps the frontend to a single result component and makes new modes a five-line server change.

**Problem solved along the way:** Input validation originally ran after the server-config check, so a bad image returned a misleading 500. Reordered so client errors return 400s; caught by the test suite.

## Milestone 2: Real phones broke it; fixed and expanded

**Built:** Client-side image downscaling (canvas, max 1400px, JPEG re-encode), tolerant JSON extraction (first `{` to last `}`), specific error messages, an "Anything" identify-everything mode, an optional note/question attached to each scan, and an opt-in "Search online" feature where the model uses an agentic web-search tool and returns cited sources inside the same schema. Test suite grew to 12.

**Why:** Real-device testing produced constant scan failures. Root cause: modern phone cameras shoot 8 to 12 MB photos, which exceeded the vision API's payload limit, the most valuable bug of the project because it only appears with real hardware. The web-search feature came from a real user need: when the model isn't sure, it should be able to look it up rather than guess.

**Problem solved along the way:** With web search enabled, the model sometimes added prose around its JSON. The strict parser failed; the tolerant extractor fixed it without loosening the schema validation itself.

## Milestone 3: Cross-platform, laptops join phones

**Built:** Drag-and-drop images onto the viewfinder, clipboard paste for screenshots (Ctrl/Cmd+V), a two-column responsive layout for screens ≥900px (controls and viewfinder left, results right), and a desktop empty-state that teaches the input methods. Camera capture remains the mobile path.

**Why:** The app should meet the image where it lives: on a phone that's the camera; on a Mac or Windows laptop it's a screenshot in the clipboard or a file on disk. Paste support in particular makes the laptop loop instant: screenshot → Cmd+V → scan.

---

<!-- Append new milestones below this line. Format: what was built, why, what problem it solved, what's next. One entry per pushed milestone. -->

## Milestone 4: First live scans against the real API

**Built:** The repo went public on GitHub with CI (pytest + ruff + Vite build on every push), and the backend ran its first real scans against the live vision API: both the plain path and the "Search online" path, which returned a structured result with five cited sources inside the same schema.

**Why:** Everything before this milestone was verified against mocks. A real key and real images are where the remaining assumptions break, and they did, in three ways.

**Problems solved along the way:** (1) The default model ID had been deprecated upstream and returned 404 on every scan; migrated to its documented replacement. (2) A transient TLS failure during the upstream call crashed the endpoint with an unhandled 500; the proxy now catches network-level errors (including the raw `ssl.SSLError` that httpx occasionally leaks unwrapped) and returns a retryable 502. (3) Web-search scans silently truncated mid-JSON at the old 1000-token output cap and could outlive the 60s upstream timeout; the budget is now 4096 tokens and the timeout 120s. Test suite grew to 14.

**Next:** Deploy the backend to Render and the frontend to Vercel per the deployment guide, then test camera scans and clipboard-paste scans on real devices against the live URL.

## Milestone 5: Deployment to production

**Built:** LifeLens is now live at https://lifelens-two.vercel.app. The backend runs on Render with the API key held as a server-side secret and CORS locked to the frontend origin; the frontend is a PWA on Vercel, installable on iOS, Android, Mac, and Windows. A `/scan` rewrite on Vercel proxies to the Render service, so the browser only ever talks to one origin.

**Why:** A deployed app is a real product; localhost is a demo. Every platform (iPhone, Android, Mac, Windows) can now access the same codebase with appropriate input methods (camera on phones, paste on laptops).

**Problem solved:** The app is no longer theoretical; it's on the internet and can be shared with anyone. Two deployment-day gotchas worth recording: Vercel's default deployment protection shipped the site behind a login wall (disabled in project settings, since a public app must be publicly viewable), and Render assigned `lifelens-3y5q.onrender.com` rather than the service name the rewrite guessed, so the rewrite had to be repointed. The full production path was verified with a real scan: structured high-confidence result in ~17s.

**Next:** Add mobile-specific polish (viewport meta tags, splash screens), streaming responses so results render as they arrive, and conversation follow-ups so users can ask clarification questions without retaking a photo.

## Milestone 6: The Berry redesign, from scanner to companion

**Built:** A complete reimagining of the app around Berry, a round chef-hatted robot helper. LifeLens is now a three-tab assistant: Cook (tell Berry what's in your kitchen, by text or fridge photo, and get 5 to 10 feasible dishes from world cuisines, then tap one for a full scaled recipe), Scan (the original camera modes, minus plant doctor), and Ask (an open chatbot for any life task, with numbered steps, a concrete goal line, and tappable cited sources). New `/chat` backend endpoint with a strict ChatReply JSON contract and a separate chat model (Opus class) from the scan model (Sonnet class); conversations are saved on-device with a history sidebar; Fresh Mint design system with light, dark, and auto themes; settings panel; strict safety rules in every prompt. Phones open on Cook with bottom tabs; desktops open on Ask with a sidebar. Backend suite grew from 14 to 42 tests.

**Why:** The scanner proved the structured-output architecture, but a camera-only app meets people in one moment. The brief for this milestone: an inviting app you can bring any life task to, leading with what's-in-my-kitchen cooking on phones and ask-anything on desktops. One shared chat surface powers both conversations, the same way one result card powered every scan mode.

**Problems solved along the way:** Two production blockers were caught in final review despite a fully green suite. The Vercel rewrite file only proxied `/scan`, so the new chat would have 404'd on deploy. Worse, the frontend stored Berry's replies as structured objects but sent only their (empty) text back upstream, so the model never saw its own prior turns, and dropping those turns produced consecutive same-role messages the upstream API rejects: every conversation would have died on turn two. A test had even locked in the broken behavior. Both were fixed, and a live smoke test now exercises the full cook-to-recipe and ask-with-search flows against the real API before any deploy.

**Next:** Streaming responses, saved scan history, README screenshots of the new design, and richer Berry moods (he already has day and night shifts, lagoon eyes by day and an aqua glow after dark).

## Milestone 7: First real users, first real bugs

**Built:** A post-launch polish round driven entirely by live phone testing. The app shell now fills the real mobile viewport (dynamic viewport height, so iOS Safari's collapsing URL bar no longer leaves a dead half-screen below the tab bar) and the tab bar stays pinned to the bottom. The Cook meal chips became real controls: tap to highlight (one pick per group, tap again to clear), the input bar stays empty, and the selection rides along with the next message as a bracketed note only Berry sees, with a prompt rule so he treats taps as answers and never re-asks. Berry got a personality while thinking: three dots bouncing in a wave and a full hop-and-spin, eyes still blinking mid-air. The chat input grows line by line as you type instead of scrolling inside a one-line box.

**Why:** Screenshots from a real phone found what the desktop browser never showed. The biggest catch: every recipe tap failed with "Berry got tongue-tied," and each retry made it worse.

**Problems solved:** That recipe failure was two stacked bugs. First, the model occasionally emits a literal line break inside a JSON string, which Python's strict parser rejects; parsing now runs lenient (strict=False) on both endpoints. Second, and nastier: a failed turn left the orphaned user message in history, so the next tap sent two user messages in a row, which the upstream API rejects, so every later turn failed too. One transient hiccup bricked the whole conversation. The backend now merges consecutive same-role messages before calling the model; the exact failure conversation from the bug report is a regression test, and the same payload was replayed against production to confirm the fix.

When a third intermittent failure surfaced anyway, the patch-by-patch approach gave way to a structural rule: the user always gets Berry's words. Replies validate against forgiving schemas (a dish without an id, "25 min" as a string, ingredients as plain strings are all accepted), and anything that still fails walks a salvage chain: repair trailing commas, recover the message field from the parsed dict, regex it out of broken JSON, or fall back to the raw text. Only a literally empty reply is an error now, and six tests pin down every salvage path.

One last bug in the family was the strangest: deep into a conversation Berry started replying "Recipe given: X" as plain text, with an empty recipe field, then insisted the recipe was "in the recipe panel" (no such panel exists). The cause was self-imitation: the frontend replayed his past structured turns to the model as prose shorthand ("Dishes offered: ...", "Recipe given: X"), so after a few turns the transcript taught him that shorthand was the expected answer format. Past turns are now replayed as the exact JSON he produced, every in-context example reinforces the contract, and the prompt names the anti-pattern and orders a full resend whenever a user says they cannot see a recipe. Verified against production: the failing conversation now returns the complete recipe object.

**Next:** Streaming responses, saved scan history, and README screenshots of the current design.

## Milestone 8: A secure baseline

**Built:** A security hardening pass across the proxy. Rate limiting grew from a single 20/hour per-IP cap into two layered windows, a burst window (5/minute) that catches rapid-fire abuse and the sustained hourly window for longer runs; whichever trips first now returns 429 with a `Retry-After` header telling the client exactly how long to wait, and a blocked caller's hit is no longer recorded so retries cannot push them deeper. On top of that sits a service-wide daily budget (default 1000 upstream calls per UTC day): because the model API has no per-request cost ceiling, one persistent caller staying under the rate limit could still run up a bill, so once the day's budget is spent both endpoints return 503 with a `Retry-After` pointing at the next UTC midnight. The budget is charged only on a real upstream call, so rejected input never burns it. Every API response now carries security headers (HSTS, nosniff, X-Frame-Options DENY, Referrer-Policy, a locked-down Permissions-Policy, and a `default-src 'none'` CSP since the API only emits JSON), including error responses, and CORS was narrowed from `allow_headers=["*"]` to just `Content-Type`. The frontend gained a strict enforced CSP and matching headers via `vercel.json`, with the camera allowed (the PWA needs it) but microphone and geolocation denied. A new `SECURITY.md` documents the posture, how to report a vulnerability, and operational guidance; `.env.example` documents every new tunable. Backend suite grew from 52 to 60 tests.

**Why:** The app was already sound on secrets (key server-side only, `.env` gitignored and never committed, git history clean) and on input validation, but it had no defense-in-depth against cost abuse and no transport hardening beyond what the platforms gave for free. A public AI endpoint without a spending cap is a standing liability.

**Problems solved along the way:** Adding a 5/minute burst limit immediately broke test isolation, since the whole suite hammers the same in-process limiter from one client; an autouse fixture that resets the limiter and budget between tests fixed it and made the older manual `_hits.clear()` calls redundant. The two rate-limit windows also cannot both be exercised in a fast test (the burst always trips first), so the sustained-limit test seeds the hourly window with timestamps older than the burst window to isolate it. The strict frontend CSP was the riskiest change, so before committing it the production build was scanned directly: no inline scripts, no external fetches, no web fonts, no service worker, confirming `script-src 'self'` would not break the app, with `'unsafe-inline'` permitted for styles only.

**Next:** If the backend ever scales past one instance, move the limiter and daily budget into Redis so the limits hold across the fleet; consider per-route budgets if scan and chat costs diverge.

## Milestone 9: An honest offline screen, and a notice for cold starts

**Built:** The app now knows whether its own backend can take a request, and says so. On load the frontend sends one `GET /health` (newly routed through Vercel next to `/scan` and `/chat`) and lands in one of four states: ready, waking, offline, or unreachable. Offline, meaning the API is paused with `LIFELENS_PAUSED` or its host is suspended, replaces what every tab shows with a "demo offline" screen: a sleeping Berry (a new mood, with z's), one sentence saying the hosted AI is switched off, a link to the source, and a "Check again" button. A "Watch the demo video" button is wired to a single constant in `frontend/src/config.js` and stays hidden until a recording exists. Waking, the free-tier cold start, shows "Waking the server, about 30 seconds" above a still-usable app. If the API goes down in the middle of a conversation, or a saved chat is opened while it is down, the conversation stays readable and the input bar gives way to a short notice with a retry. A draft, or a photo waiting to be scanned, survives behind the notice. A request that fails is explained in words ("the server was still waking up") instead of a status code. The README no longer calls the demo live. The frontend also got its first tests: 65 of them on Node's built-in runner, with no new dependencies, wired into CI. On the backend, a wildcard CORS origin is now ignored.

**Why:** The API behind the demo is suspended on Render, and the Vercel frontend kept serving the full app in front of it. Anyone following the "Live at" link in the README could type a question and get back "Chat failed (503)". A demo that fails on first touch is worse than no demo. The fix is not to hide the outage but to state it: the same link now leads to a screen that says what is going on and where to look instead.

**Problems solved along the way:** Paused and suspended look nothing alike on the wire. A paused API answers `/health` with a 200 and `"paused": true`. A suspended Render service answers every path with a 503, a short HTML page, and a routing header, `x-render-routing: suspend-by-user`, which survives the Vercel rewrite. The first version of the tracker told "down" from "still booting" by speed: a failure that came back fast was believed, a slow one was retried. It passed its own tests and a dozen browser scenarios, and it was wrong. An independent review ran it at different connection speeds and found that wherever the first answer took a second and a half or more, today's real state, a suspended host, was taken for a cold start. The full app sat under a "waking" banner for ninety seconds, and a question typed into it got "Chat failed (503)": the exact experience this milestone exists to remove. How long an answer takes says more about the visitor's network than about the server. The rule now goes by what the answer says. The API's own word and the host's suspension notice are believed at once, at any speed; anything else (an error page, a "starting up" page, a dropped connection) is treated as a host that may still be booting, and is asked again every two seconds until a 150 second window closes.

The same review found that one dropped health check could hide a healthy app behind "Can't reach the server" until the visitor tapped a button. Three changes closed that: a request that works now overrules any failed check, a lost connection is retried quietly and re-checked when the visitor comes back to the tab or back online, and the tab's own view stays mounted behind the notice, so nothing typed or photographed is thrown away by a notice that turns out to be temporary.

Tests came first throughout, against a fake backend answered by hand on a fake clock, and were then attacked: a mutation pass breaks the code one way at a time (66 ways in the final round) and expects a red suite every time. It found tests weaker than they looked. One is worth recording: the test for the 30-message history cap also passed with a cap of 29, because any alternating conversation that ends on the user's turn starts its last 30 on Berry's turn, which is dropped anyway. The cap is now tested with a history that cannot hide it. The mutation run taught a lesson about itself too. A broken tracker can wait forever, and a run that waits forever leaves the source file in its deliberately broken state. Every run is now capped, and `npm test` forces an exit once the tests are done, so a future regression cannot hang CI.

The `/health` rewrite got a test of its own, because this project has been here before: milestone 6 nearly shipped a `/chat` endpoint that Vercel did not route. The new test calls every client function, records the paths they request, and fails if any of them lacks a production rewrite or a dev proxy.

The screens were checked in a real browser before each commit: the production build, served with the same strict CSP as `vercel.json`, in front of a stand-in API that can be healthy, paused, suspended, erroring, or slow. Fifteen scenarios, light and dark, phone and laptop, no CSP violations; then the dev server against the real FastAPI app, running, paused, and not started.

One thing could not be tested while the real service is suspended: what a proxied request receives while a sleeping Render instance boots. Render documents a spin-up of up to a minute, and Vercel's proxy waits up to two minutes for an origin, so a held request should simply arrive late. The retry rule is written to cope with a held request, an error page, or a loading page alike, but the first real cold start, from a phone, is still owed.

The work order also asked for a CORS check. The production value lives in Render's dashboard and cannot be read from outside while the service is suspended, so the guarantee moved into code: a `*` in `LIFELENS_CORS_ORIGINS` is ignored and logged, with tests for that and for an unlisted origin being refused.

One more thing surfaced on the way to pushing: CI on `main` had been red since late August without anyone touching the code. The dev requirements asked for `ruff>=0.4` with no ceiling, ruff 0.16 widened its default rule set, and a README edit made in the browser was the first push to run against it. Recreating CI's fresh install locally confirmed it: the tests pass on today's newest dependencies, and the lint step alone fails. The linter is now held to the 0.15 line the code was written against, so a lint failure means the code changed, not the tool. Moving to a newer ruff becomes a deliberate step with ten small fixes attached, not something CI discovers by accident.

**Next:** Record a short walkthrough and put its URL in `frontend/src/config.js` and the README, so the offline screen has something to show. When the API comes back online: run one real cold start from a phone, confirm the CORS origin in Render's dashboard, and change the README line back.
