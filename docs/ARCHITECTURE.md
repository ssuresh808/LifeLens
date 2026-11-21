# Architecture

LifeLens is deliberately small: two services, one contract, no framework sprawl. This document explains the decisions a reviewer might ask about.

## The shape of the system

A React PWA captures a photo and posts it to a FastAPI service, which forwards it to a multimodal LLM and returns a validated, structured result. The phone never holds a model API key, never sees a raw model response, and never has to parse free-form text.

## Decision 1: prompts live on the server

The expert personas and the JSON output contract are defined in `backend/app/prompts.py`, not in the client. Three reasons. First, prompt changes ship without a frontend deploy. Second, the prompt is part of the API's behavioral contract — if the schema in the prompt and the Pydantic model in `models.py` drift apart, the test suite catches it in one place. Third, prompts are intellectual property in a real product; keeping them server-side is the habit worth demonstrating.

## Decision 2: one output contract for every mode

A plant diagnosis, a bill explanation, and an appliance fix all return the same shape: `category`, `title`, `confidence`, `summary`, `steps[]`, `warnings[]`, `followUp[]`. This is the highest-leverage choice in the codebase. The frontend has exactly one result component, the backend has exactly one response model, and adding a new expert mode means writing one new persona string. The cost is that some modes slightly bend their content to fit the shape (a translation renders its text in `summary` and `steps`), which is an acceptable trade for a system this size.

## Decision 3: the model is treated as an unreliable upstream

LLMs occasionally return malformed JSON, wrap output in markdown fences, or add preamble despite instructions. The backend strips fences, parses defensively, and validates against the Pydantic schema. A parse failure is logged with the raw output and surfaced to the client as a `502` with a human-readable message — the app tells the user to rescan rather than crashing or showing raw model text. Confidence is part of the contract too: the prompt instructs the model to self-report `low` confidence on unclear images, and the UI renders that honestly instead of pretending certainty.

## Decision 4: defense at the edge

The `/scan` endpoint validates before it spends money: base64 integrity, a 5 MB decoded size cap, an allow-list of image media types, and a fixed-window per-IP rate limit (20 scans/hour) all run before any upstream call. The rate limiter is in-process and resets on restart — the right call for a single-instance deployment, and the documented upgrade path is Redis with a sliding window when there's more than one replica.

## Decision 5: shrink images before they leave the phone

Modern phone cameras produce 8-12 MB photos; vision APIs cap around 5 MB and charge by input size. The frontend downscales every capture to a 1400px maximum dimension on a canvas and re-encodes as JPEG before upload. This fixed the most common real-world failure (oversized payloads silently rejected upstream), cut latency roughly in half, and costs nothing in diagnostic quality at these resolutions.

## Decision 6: web search as an opt-in tool, declared server-side

When the user enables "Search online," the backend attaches the web_search tool to the model call and the system prompt instructs the model to search only when uncertain or when the answer needs current information - then to report the pages it used in a `sources` array that is part of the same response schema. The tool declaration lives server-side with the prompts, so search behavior can be tuned (or budgeted) without a client release, and the frontend renders sources with one small addition to the existing result card.

## Decision 7: the app asks how the API is before the visitor does

A demo on free hosting has two ordinary states that look like bugs: the API is switched off to stop spend, or its host is asleep and the first request takes half a minute or more. The frontend treats both as states to show, not errors to surface. On load it sends one `GET /health` through the same-origin rewrite and lands in one of four states: ready; waking, when the host is reachable but has not answered properly yet; offline, when the API or its host says it is switched off; and unreachable, when nothing answers at all. Offline replaces what the tabs show with a notice, waking adds a banner above a still-usable app, and a saved conversation stays readable in every case.

The rule that carries the weight is whose word to believe. Two answers are believed at once: the API's own (a 200 that matches the health contract, which also says whether it is paused) and the host's explicit suspension notice (Render answers every path of a suspended service with a 503 and a routing header). Everything else, an error page, a "starting up" page, a dropped connection, might be a host that is still booting, so the tracker keeps asking every two seconds and only calls the API offline when a 150 second window closes. An earlier version judged by speed instead: a fast failure meant down, a slow one meant booting. It failed review. On a slow connection the suspension page arrived late, was taken for a cold start, and the visitor got 90 seconds of a broken app under a "waking" banner. What an answer says is evidence about the server; how long it took is mostly evidence about the visitor's network.

The tracker keeps learning after load. A request that works is the best proof there is, so it sets the state to ready and overrules any check still in flight. A request that fails with a server error triggers a fresh check and waits a moment for its verdict, so the visitor is told what happened in words instead of being handed a status code. The tab's own view stays mounted behind the notice, so a draft or a photo waiting to be scanned is still there afterwards. One assumption is not yet proven on real hardware: that Render holds a request while a sleeping instance boots. The retry rule copes with a held request, an error page, or a loading page alike, but it could only be exercised against a stand-in while the real service is suspended. The logic lives in one small module (`frontend/src/status.js`) with no React in it, which is what makes it testable on a fake clock against a backend answered by hand.

## What I would build next

Streaming responses so the summary renders before the steps finish generating; an optional follow-up turn ("ask about this result") that reuses the image and prior analysis as context; IndexedDB scan history so the PWA is useful offline; and image downscaling on-device before upload to cut latency and cost. Each of these is scoped so none would change the core contract.
