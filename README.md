# Oruk Sandbox

A no-code playground for the Oruk speech analysis API. A visitor picks a sample, uploads a file, or records their voice, and the sandbox calls the API for them and shows the transcript, emotions and speaking style. No account setup, API key or code needed on the user's side.

Built by Product Space UIUC as part of the Oruk engagement (homepage to first API call).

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
- **Mock mode:** with no key set (or `MOCK=1`), the server returns an illustrative fixture shaped like the documented `speech.result` response. No API call, no cost.

## Run it locally

Requires Node 20+.

```sh
npm install
cp .env.example .env     # leave ORUK_API_KEY empty for mock mode
npm run mock             # or: npm start (uses the key in your environment)
npm test
```

Open http://localhost:3000.

Never commit `.env` or paste a key in Slack or screenshots. Use your Product Space evaluation account key for live testing only.

## Status

- [x] Server proxy with key kept server-side, file validation and rate limiting
- [x] Sample, upload and record-in-browser inputs
- [x] Results view: transcript, emotion and style bars, raw JSON
- [x] "Do this in your own code" snippets (cURL, Python, Node) for the request just made
- [x] Mock mode and tests (`npm test`)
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
