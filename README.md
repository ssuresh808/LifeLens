# LifeLens

**Meet Berry: a pocket helper for any life task. Cook from what's in your fridge, scan what you can't figure out, ask anything.**

**Live demo:** https://lifelens-two.vercel.app. It runs on free hosting that sleeps when idle, so the first request after a quiet spell can take up to a minute; the app says so while it waits.

It runs on any device: camera on iPhone/Android, drag-and-drop or paste (Cmd/Ctrl+V) on Mac/Windows. Installable as an app on all four platforms.

Tell Berry the five ingredients in your kitchen and get a menu of real dishes from world cuisines, then a full recipe scaled to who's eating. Photograph a utility bill, a dishwasher flashing `E24`, a nutrition label, a form in another language. Or just ask: passport renewals, rent disputes, weird car noises. One app, three tabs (Cook, Scan, Ask), every answer structured into steps you can act on, powered by multimodal LLMs behind a hardened API.

[![CI](https://github.com/ssuresh808/lifelens/actions/workflows/ci.yml/badge.svg)](https://github.com/ssuresh808/lifelens/actions/workflows/ci.yml) ![Python](https://img.shields.io/badge/python-3.11+-blue) ![React](https://img.shields.io/badge/react-18-61dafb) ![License](https://img.shields.io/badge/license-MIT-lightgrey)

## Why this project

Most AI demos are chat windows. Real life isn't text; it's the physical stuff in front of you. LifeLens demonstrates how to ship multimodal AI as a product, not a prompt:

- **A conversational assistant with a face:** Berry, an SVG robot mascot with moods (and a chef hat in the kitchen), fronts two chat experiences: Cook (ingredients in, feasible multicultural dish menus and scaled recipes out) and Ask (life questions in, direct answers with numbered steps, a concrete goal, and cited sources out), with on-device saved conversations
- **Vision + LLM reasoning** over real photos, with five expert scan "modes" (identify-anything, document explanation, appliance repair, nutrition, translation), plus an optional note/question attached to any scan, and photo input inside every chat
- **Agentic web search:** toggle the globe and the model researches uncertain or time-sensitive subjects on the live web, returning cited sources in the same structured schema
- **Answers that always fit the contract:** the model is held to a JSON schema as it writes, so a reply cannot arrive malformed. One Pydantic model is both the API contract and the model's field-by-field instructions
- **Honest about what it saw:** a scan lists what it read and what it could not read before it says how sure it is, an answer resting on something unreadable is capped at medium confidence in code, and web sources are shown only if the search really returned that site
- **Security-first API design:** the model key never ships to the client; the FastAPI proxy adds input validation, body limits, rate limits per visitor and per network behind two proxies, a daily cost ceiling, exact-origin CORS, and a content policy with no inline script or style
- **Honest about its own availability:** the app asks the API how it is before the visitor does. A paused or suspended backend gets a clear "demo offline" screen instead of a failed request, a free-tier cold start gets a "waking the server" notice instead of a spinner that looks hung, and saved chats, drafts, and a photo waiting to be scanned all survive either way
- **Truly cross-platform:** one PWA codebase that installs on iOS, Android, Mac, and Windows; camera capture on phones, drag-and-drop and clipboard paste (Ctrl/Cmd+V) for screenshots on laptops, with a two-column layout on wide screens
- **Black, white, and one blue:** true black in the dark theme, true white in the light one, a single accent, and every text and control pair held to WCAG AA by a test
- **Tested and CI-gated:** 196 backend tests (contracts, prompts, limits, the model call and every way it can fail) and 237 frontend tests on Node's built-in runner (the stores, storage, the API client, status logic, colour contrast), all run on every push

## How it works

```mermaid
sequenceDiagram
    participant P as 📱 Phone (React PWA)
    participant A as 🛡️ LifeLens API (FastAPI)
    participant M as 🧠 Claude (vision model)

    P->>P: Capture photo, encode base64
    P->>A: POST /scan {mode, image}
    A->>A: Rate limit · validate base64 · size cap · media type
    A->>M: Image + mode-specific expert prompt + JSON contract
    M-->>A: Structured analysis
    A->>A: Parse + Pydantic schema validation
    A-->>P: {category, title, confidence, summary, steps[], warnings[]}
    P->>P: Render diagnosis card + action plan
```

The key design decision: **exactly two output contracts, each with one rendering path.** Every scan mode shares the `ScanResult` schema (one result card renders a bill explanation and an appliance fix alike), and both chat tabs share the `ChatReply` schema (one message component renders dish menus, recipes, goals, and sources). `/chat` follows the same proxy pattern as the diagram above with conversation history replayed each turn (and read from cache on the model's side), a chat-tuned model (Opus class) doing the reasoning, and the same schema-held output before anything reaches a phone.

## Run it locally

**Backend** (Python 3.11+):

```bash
cd backend
pip install -r requirements-dev.txt
export ANTHROPIC_API_KEY=sk-ant-...   # get one at console.anthropic.com
uvicorn app.main:app --reload          # http://localhost:8000
```

**Frontend** (Node 20+):

```bash
cd frontend
npm install
npm run dev                            # http://localhost:5173 (proxies /scan + /chat to :8000)
```

Start the backend first. Without it the frontend shows a "waking the server" banner while it waits, then the offline screen.

Open it on your phone via your machine's LAN IP to use the real camera, then point it at the nearest confusing thing.

**Tests:**

```bash
cd backend && python -m pytest
cd frontend && npm test
```

Those run without a key. To score Berry's actual answers against the real model (nine requests, about 20 cents):

```bash
cd backend && python -m evals.run
```

## Project structure

```
lifelens/
├── frontend/          # React 18 + Vite PWA, mobile-first
│   ├── src/
│   │   ├── App.jsx    # Shell: tabs, theming, which view is on screen
│   │   ├── berry.jsx  # The mascot (moods, and a chef hat for the Cook tab)
│   │   ├── icons.jsx  # The drawn icon set
│   │   ├── index.css  # Design tokens (black, white, one blue) and every style
│   │   ├── api.js     # Client for the backend: cancel, timeout, size caps
│   │   ├── chats.js   # Chat store: which chat is open, what is in flight
│   │   ├── scans.js   # Scan store: the photo, the mode, the scan in flight
│   │   ├── storage.js # Saved chats on the device, quota-safe
│   │   ├── status.js  # Is the API awake, waking, or offline?
│   │   └── components/  # ChatView, ScanView, result card, sheets, status notices
│   └── tests/         # Stores, storage, API client, status, routes, contrast (node --test)
├── backend/
│   ├── app/
│   │   ├── main.py    # FastAPI: /scan, /chat, /health and what they check first
│   │   ├── llm.py     # The model call: schema-held answers, every failure in plain words
│   │   ├── limits.py  # Who is calling: per-visitor and per-network limits, daily budget
│   │   ├── models.py  # Pydantic contracts: ScanResult + ChatReply (also the model's field instructions)
│   │   ├── prompts.py # Berry, mode and tab briefs, and the reasons behind the rules
│   │   └── config.py  # Every environment setting
│   └── tests/         # Contracts, prompts, limits, the model call, the endpoints
├── docs/ARCHITECTURE.md
└── .github/workflows/ci.yml
```

## Engineering decisions worth reading

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full write-up, including why the prompt contract lives server-side, how answers are held to a schema and failures put in plain words, how visitors are told apart behind two proxies, client-side image downscaling, how the app behaves when its own backend is paused or asleep, the research the prompts and the palette rest on, and the roadmap.

## Built in public

The entire build is journaled milestone-by-milestone in [docs/DEVLOG.md](docs/DEVLOG.md): what was built, why, and which real-world problem each change solved (including the bug where full-resolution phone photos silently exceeded the vision API's payload limit). The working discipline throughout: commit per achievement, devlog every milestone, push green.

## License

MIT. Use it, fork it, ship it.
