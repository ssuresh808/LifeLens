# Architecture

LifeLens is deliberately small: two services, one contract, no framework sprawl. This document explains the decisions a reviewer might ask about.

## The shape of the system

A React PWA captures a photo and posts it to a FastAPI service, which forwards it to a multimodal LLM and returns a validated, structured result. The phone never holds a model API key, never sees a raw model response, and never has to parse free-form text.

## Decision 1: prompts live on the server

The expert personas and the JSON output contract are defined in `backend/app/prompts.py`, not in the client. Three reasons. First, prompt changes ship without a frontend deploy. Second, the prompt is part of the API's behavioral contract — if the schema in the prompt and the Pydantic model in `models.py` drift apart, the test suite catches it in one place. Third, prompts are intellectual property in a real product; keeping them server-side is the habit worth demonstrating.

## Decision 2: two output contracts, each drawn in exactly one place

Every scan mode returns a `ScanResult` and both chat tabs return a `ChatReply`. A bill explanation and an appliance fix are the same shape, so the frontend has one result card and one message component, the backend has two response models, and a new scan mode is one more brief. The cost is that some modes bend their content to fit (a translation puts its text in `summary` and `steps`), which is an acceptable trade at this size.

The Pydantic models in `backend/app/models.py` do three jobs at once: they are the API contract, they are the JSON schema the model is held to, and their field descriptions are the model's instructions for each field. A rule about what belongs in `warnings` lives on the `warnings` field, not in a paragraph of prompt that can drift away from it.

## Decision 3: the answer always fits, and every failure is in plain words

Earlier versions asked for JSON in the prompt, then stripped fences, repaired trailing commas and salvaged what they could. That layer is gone. The model is now held to the schema as it writes (structured outputs), so a reply cannot arrive malformed, and the server validates it once more before passing it on.

What can still go wrong is the call itself, and `backend/app/llm.py` is the one place that knows how. It uses the Anthropic SDK (pooled connections, backoff and retries on 429 and 5xx, streaming so a long answer is never mistaken for a dead socket) inside a 100 second deadline, because the proxy in front gives up at 120. Each failure is mapped to words for the visitor and to whether it cost anything: busy, with a `Retry-After`; cut off; unreachable; too slow. A call the API refused is refunded to the daily budget. A refusal from the account itself (bad key, no credit, a model name that does not exist) trips a breaker, so `/health` reports the demo closed and the app shows its offline screen, instead of every request failing in turn. A model that declines a request is a polite reply in chat and a clear message on a scan, never a fabricated result.

Model choice was measured, not assumed. On the same test photo, moving the scan from Sonnet 4.6 to Sonnet 5.5 at low effort took the answer from 23 seconds to 7 for less money, with the same reading. Chat moved from Opus 4.8 to Opus 5.5 at low effort for a smaller gain. Both are settings (`LIFELENS_MODEL`, `LIFELENS_CHAT_MODEL`, and the two effort levels), so the next comparison is a config change.

## Decision 4: defence before anything costs money

Every request passes a gate before it can reach the model: the owner's pause switch, the outage breaker, a service-wide daily budget, then rate limits. Bodies over 15 MB are refused before they are read into memory, and images are checked for size and valid base64 before the call.

Telling visitors apart was the hard part. The service sits behind two proxies, so the socket's peer is a proxy for everyone, and the first limiter, keyed on it, gave the whole world one shared allowance: five requests in a minute from anyone locked out everyone. Callers are now read from `X-Forwarded-For`. Vercel overwrites that header with the visitor's address, so the leftmost entry is the visitor. The host is also reachable directly, where a caller can write anything on the left but not on the right, because the last entry is appended by the proxy nearest the service. Both are limited, along with the socket's peer, so a forged visitor address buys nothing beyond a ceiling. The cost is stated plainly: for the app's own traffic the "network" is Vercel, so that ceiling (20 visitors' worth) also caps everyone using the app at once. Only a secret shared between Vercel and the host could tell the two kinds of traffic apart and lift it. The limiter is in process memory, which is right for one instance; the documented upgrade is a shared store when there is a second.

## Decision 5: shrink images before they leave the phone

Modern phone cameras produce 8-12 MB photos; vision APIs cap around 5 MB and charge by input size. The frontend downscales every capture to a 1400px maximum dimension on a canvas and re-encodes as JPEG before upload. This fixed the most common real-world failure (oversized payloads silently rejected upstream), cut latency roughly in half, and costs nothing in diagnostic quality at these resolutions.

## Decision 6: web search is opt-in, capped, and its sources are checked

When the visitor turns on "Search online", the backend attaches the web search tool, capped at two searches per answer because each one adds cost and seconds. The tool is declared server-side with the prompts, so search behaviour can be tuned without a client release.

A model can write a convincing link to a page that does not exist. So the `sources` it lists are compared, in code, with the pages the search tool actually returned, and a source is kept only if its site is among them. Without a search there are no sources, whatever the model wrote.

## Decision 7: the app asks how the API is before the visitor does

A demo on free hosting has two ordinary states that look like bugs: the API is switched off to stop spend, or its host is asleep and the first request takes half a minute or more. The frontend treats both as states to show, not errors to surface. On load it sends one `GET /health` through the same-origin rewrite and lands in one of four states: ready; waking, when the host is reachable but has not answered properly yet; offline, when the API or its host says it is switched off; and unreachable, when nothing answers at all. Offline replaces what the tabs show with a notice, waking adds a banner above a still-usable app, and a saved conversation stays readable in every case.

The rule that carries the weight is whose word to believe. Two answers are believed at once: the API's own (a 200 that matches the health contract, which also says whether it is paused) and the host's explicit suspension notice (Render answers every path of a suspended service with a 503 and a routing header). Everything else, an error page, a "starting up" page, a dropped connection, might be a host that is still booting, so the tracker keeps asking every two seconds and only calls the API offline when a 150 second window closes. An earlier version judged by speed instead: a fast failure meant down, a slow one meant booting. It failed review. On a slow connection the suspension page arrived late, was taken for a cold start, and the visitor got 90 seconds of a broken app under a "waking" banner. What an answer says is evidence about the server; how long it took is mostly evidence about the visitor's network.

The tracker keeps learning after load. A request that works is the best proof there is, so it sets the state to ready and overrules any check still in flight. A request that fails with a server error triggers a fresh check and waits a moment for its verdict, so the visitor is told what happened in words instead of being handed a status code. The tab's own view stays mounted behind the notice, so a draft or a photo waiting to be scanned is still there afterwards. One assumption is not yet proven on real hardware: that Render holds a request while a sleeping instance boots. The retry rule copes with a held request, an error page, or a loading page alike, but it could only be exercised against a stand-in while the real service is suspended. The logic lives in one small module (`frontend/src/status.js`) with no React in it, which is what makes it testable on a fake clock against a backend answered by hand.

## Decision 8: what Berry saw comes before how sure Berry is

Research on language models reporting their own confidence is consistent: they are overconfident, and more so on images. Two things in the design answer that. First, a scan writes `observed` (what it read, quoted) and `unclear` (what it could not read) before it writes `confidence`, and each confidence level is defined by what was visible, not by a feeling. Second, a rule in code: an answer that rests on something reported as unreadable is never shown as high confidence. The card shows what was read, so a misreading is something the visitor can catch, and a `retake` tip says how to take a better photo when one would change the answer.

Prompts follow the same evidence. Text inside a photo is material, never an instruction. Warnings are capped at two and must be specific, because people stop reading warnings that appear on everything. Rules come with their reasons instead of capital letters, which current models over-apply. The date and the device's locale and time zone are given, so a deadline can be a real date and a recipe can use the right units; both device strings are validated first because they end up in the prompt.

## Decision 9: state lives in stores, not in components

The first UI kept each conversation in component state, which is where its worst bugs came from: a reply landing in whichever chat was on screen, a scan result under the wrong photo, a draft lost on switching tabs. State now lives in small plain-JavaScript stores (`chats.js`, `scans.js`, `status.js`, `storage.js`) that components read with `useSyncExternalStore`. A request is tied to the chat it was sent from, so its reply is saved there whatever the visitor does meanwhile. All three tabs stay mounted. Saved chats keep thumbnails, not full photos, and evict the oldest when the device is full instead of silently failing.

The practical win is testability: the stores have no React in them, so they run under Node's built-in test runner against fakes on a fake clock, with no browser and no test dependencies.

## Decision 10: black, white, and one blue

The palette is three decisions: true black for the dark theme, true white for the light one, and a single blue. Everything else follows from making that readable. Pure white text on pure black glares, so body text is off-white. Saturated blue is too dark to read as text on black, so the dark theme uses a lighter tint for text and keeps the saturated blue for fills. One blue (`#2B5CFF`) was chosen because white text on it and it against both grounds all pass. Amber appears only on safety warnings, so it means one thing. Confidence is shown as bars and words, never as a colour. `frontend/tests/contrast.test.js` reads the tokens from the stylesheet and holds every text and control pair to WCAG AA, so a later tweak cannot quietly make something unreadable.

## What the research said

The prompts, the contract and the interface lean on published work. The ones that changed a decision:

- Verbalized confidence is overconfident, and tying levels to criteria helps: [Can LLMs Express Their Uncertainty?](https://arxiv.org/abs/2306.13063); [Just Ask for Calibration](https://arxiv.org/abs/2305.14975).
- Vision models misread crowded detail and invent objects the prompt suggests: [Vision Language Models Are Blind](https://arxiv.org/abs/2407.06581); [Evaluating Object Hallucination in Large Vision-Language Models (POPE)](https://arxiv.org/abs/2305.10355).
- Marking untrusted text as data lowers injection success, and no prompt-level defence holds against an adaptive attacker: [Defending Against Indirect Prompt Injection Attacks With Spotlighting](https://arxiv.org/abs/2403.14720); [The Attacker Moves Second](https://arxiv.org/abs/2510.09023); [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/).
- Explaining the reason for a rule works better than emphasis on current models: [Anthropic, prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices).
- A wait past ten seconds needs words and a way out, not a spinner: [Nielsen, Response Times](https://www.nngroup.com/articles/response-times-3-important-limits/).
- Contrast, focus and target sizes: [WCAG 2.2, 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), [2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).
- Which forwarded address to believe: [MDN, X-Forwarded-For](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For); [Vercel, request headers](https://vercel.com/docs/headers/request-headers).
- Timeouts, retries and jitter at one layer only: [AWS Builders' Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter).

## What I would build next

Streamed replies, so the first words of an answer appear in a second or two instead of after six to fourteen; the backend already streams from the model, so this is a relay and a partial-JSON reader. A shared secret between Vercel and the API host, so direct calls to the host can be refused outright instead of merely limited. A service worker, so the app opens offline to its saved chats. And a larger answer check: `backend/evals` scores nine real requests on 32 plain assertions today, and fifty real cases would make a prompt or model change a measured decision.
