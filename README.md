# Oruk Sandbox

A no-code playground for the Oruk speech analysis API. A visitor picks a sample, uploads a file, or records their voice, and the sandbox calls the API for them and shows the transcript, emotions and speaking style. No account setup, API key or code needed on the user's side.

Built by Product Space UIUC as part of the Oruk engagement (homepage to first API call).

> **This branch (`v2-request-builder`) is an alternative version** of the sandbox, for comparing approaches. v1 is a three-step form (choose, analyze, results) that shows code only after the run. v2 puts the request and the response side by side, so the code is visible and updates live from the very first click.

## What's different in v2

| | v1 (`main`) | v2 (this branch) |
|---|---|---|
| Layout | Three stacked cards | Two panes: request builder and response viewer |
| Code snippet | Shown after a run | Always visible, updates live as you change audio source or options |
| Options | `diarize` supported server-side only | `diarize` toggle in the UI, reflected in the snippet and the result |
| Results | Transcript, bars, raw JSON | Summary headline ("Sounds mostly *neutral* and *conversational*"), coloured emotion bars, **Timeline** with speaker lanes and click-to-play segments, JSON |
| Response meta | None | Status chip with HTTP status, latency and `X-Request-ID` (hover) |
| Errors | Upstream message passed through | Plain-language message for each HTTP status (`FRIENDLY_ERRORS` in `server.js`), raw upstream error kept in the response for debugging |
| Path to first call | Link to account in the snippet card | A four-step progress strip (run, copy, get key, run it yourself) plus a "that worked" panel with key and quickstart links |
| Measurement | None | `POST /api/events` and `GET /api/stats` count sandbox runs, snippet views and copies, and key and docs clicks, kept separate from real API usage |
| Shareable demo | None | `npm run build:demo` writes `dist/demo.html`, one self-contained file that runs entirely on mock fixtures (no server, no key) |
| Mock mode | One fixture | Adds a two-speaker fixture (`fixtures/sample-diarized.json`) returned when `diarize=true` |

| Look | Plain cards | Modern refresh: Inter type, sticky top bar, sample cards, mic button with live level meter, syntax-highlighted code, result "verdict" ring, toasts, and automatic **dark mode** |
| Matches the Oruk docs | Partly | `num_speakers` (1-32, with diarize), messages keyed on `error.code` (e.g. `trial_minutes_exhausted`, `diarization_upstream_failed`) with a "retry without speaker split" button, automatic retry of 429/5xx honouring `Retry-After` with the same `X-Request-ID`, second Oruk sample (`oruk-quickstart.wav`) |

Outline items covered here: 3 (UX polish: loading state, friendlier errors, mobile), 4 (path to first API call) and 5 (measurement, in memory for now). Items 1, 2 and 6 are still open.

## Why

Most new Oruk signups never make a first API call. The sandbox lets people see what the API does in seconds, then hands them the exact request in cURL, Python or Node so the next step to a real programmatic call is copy and paste.

## How it works

```
Browser (public/)  ──audio──▶  Sandbox server (server.js)  ──Bearer key──▶  Oruk API
                   ◀─result──                              ◀──speech.result──
```

- The API key lives only on the server (`ORUK_API_KEY`). The browser never sees it.
- `POST /api/analyze` accepts either a known sample id or one uploaded/recorded file (WAV, FLAC, MP3, M4A, OGG, WebM, up to 30 MB) and forwards it to `https://speech-api.oruk.ai/v1/audio/analysis` with `model=oruk-resonance` and a fresh `X-Request-ID`.
- A simple per-IP rate limit (5 requests per minute by default) protects a shared demo key.
- Retries: 429, 500, 502, 503 and 504 are retried up to `ORUK_MAX_RETRIES` (default 2) times, honouring `Retry-After` and reusing the same `X-Request-ID`. Other 4xx errors are never retried.
- Recordings: Safari records MP4/AAC and Chrome/Firefox record WebM or Ogg; the file is named to match its real format.
- Funnel counts: `/api/events` counts sandbox steps and saves them to `data/stats.json` (`STATS_FILE`; set `STATS_FILE=off` to disable). `/api/stats` needs `Authorization: Bearer $STATS_TOKEN` when `STATS_TOKEN` is set, and is hidden in live mode without it.
- Behind a proxy or load balancer, set `TRUST_PROXY=1` so the rate limit sees each visitor's IP.
- **Mock mode:** with no key set (or `MOCK=1`), the server returns an illustrative fixture shaped like the documented `speech.result` response. No API call, no cost.

## Run it locally

Requires Node 20+.

```sh
npm install
cp .env.example .env     # leave ORUK_API_KEY empty for mock mode
npm run mock             # or: npm start (uses the key in your environment)
npm test
npm run build:demo       # optional: dist/demo.html, a static mock-only demo
```

Open http://localhost:3000.

Never commit `.env` or paste a key in Slack or screenshots. Use your Product Space evaluation account key for live testing only.

## Status

- [x] Server proxy with key kept server-side, file validation and rate limiting
- [x] Sample, upload and record-in-browser inputs
- [x] Results view: transcript, emotion and style bars, raw JSON
- [x] "Do this in your own code" snippets (cURL, Python, Node) for the request just made
- [x] Mock mode and tests (`npm test`)
- [x] v2: live snippet, diarize toggle, timeline view, friendly errors, funnel counts, static demo build
- [ ] Live call verified with an evaluation key (only mock mode has been tested so far)

## Outline and next steps

1. **Live API check:** run one request with an evaluation key and confirm the real response renders.
2. **More samples:** add a few clips covering different emotions and a two-speaker clip to show diarization.
3. **UX polish:** loading state, friendlier error messages for each Oruk error code, mobile layout pass.
4. **Path to first API call:** link from results to API key creation and the quickstart, and show the user's own key in the snippet once signed in.
5. **Measurement:** count sandbox runs separately from programmatic API calls (per Oruk's metric definitions, playground use is not activation).
6. **Hand-off to Oruk:** port into the Oruk site (`oruk-speech-lab`) through their branch and PR flow once the approach is agreed.

## Team

Sandbox workstream: Saksham Aggarwal, Winston Kim, Victor Li.
