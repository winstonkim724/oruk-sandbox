// Oruk Sandbox server (v2: request builder).
// The browser never sees the API key. It sends audio to /api/analyze,
// and this server calls the Oruk API with the key from the environment.
//
// Behaviour follows https://oruk.ai/docs:
//  - diarize (oruk-resonance only) and num_speakers (1-32, with diarize)
//  - error bodies { error: { type, code, message, param, request_id } }
//  - retry 429/500/502/503/504 with backoff, honouring Retry-After and
//    reusing the same X-Request-ID; never auto-retry other 4xx
//  - 503 diarization_upstream_failed: suggest resending without diarize

import express from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 3000);
const ORUK_API_KEY = process.env.ORUK_API_KEY || "";
const ORUK_API_URL =
  process.env.ORUK_API_URL || "https://speech-api.oruk.ai/v1/audio/analysis";
const MODEL = process.env.ORUK_MODEL || "oruk-resonance";
// Mock mode returns a fixture instead of calling the API (no key needed, no cost).
const MOCK = process.env.MOCK === "1" || !ORUK_API_KEY;
// Diarization is only supported by oruk-resonance (other models return 400 diarization_unsupported).
const DIARIZE_SUPPORTED = MODEL === "oruk-resonance";

const MAX_BYTES = 30 * 1024 * 1024; // Oruk limit for Resonance: 30 MB / 60 min
const ALLOWED_EXT = [".wav", ".flac", ".mp3", ".m4a", ".ogg", ".webm"];

// Public samples hosted by Oruk (listed in the Oruk docs). Keyed so the browser
// can only request known URLs.
export const SAMPLES = {
  happy: {
    label: "Happy voice · 2s",
    url: "https://oruk.ai/samples/emotional/1029_IEO_HAP_HI.wav",
    filename: "sample-happy.wav",
  },
  quickstart: {
    label: "Oruk quickstart clip",
    url: "https://oruk.ai/samples/oruk-quickstart.wav",
    filename: "oruk-quickstart.wav",
  },
};

// Friendly copy for a sandbox visitor. error.code wins when we know it,
// otherwise we fall back to the HTTP status.
export const FRIENDLY_BY_CODE = {
  diarization_unsupported: "This model can't split speakers. Turn off \"Split by speaker\" and try again.",
  diarization_upstream_failed: "Speaker splitting failed on Oruk's side. Try again, or turn off \"Split by speaker\".",
  audio_decode_failed: "Oruk couldn't decode that audio. Try a different file or re-export it as WAV or MP3.",
  trial_minutes_exhausted: "The sandbox's free trial minutes are used up. Create your own key to keep going.",
  plan_minutes_exhausted: "The sandbox has used this month's minutes. Create your own key to keep going.",
  overage_cap_reached: "The sandbox has hit its spending cap. Create your own key to keep going.",
  plan_required: "The sandbox's account needs a plan. Please try again later.",
  plan_inactive: "The sandbox's plan is inactive. Please try again later.",
  duplicate_request_id: "That request was already sent. Run it again to send a fresh one.",
};
export const FRIENDLY_BY_STATUS = {
  400: "The API couldn't use that request. Try a different audio file (WAV, FLAC, MP3, M4A, OGG or WebM, up to 30 MB and 60 minutes).",
  401: "The sandbox's API key was rejected. That's our problem, not yours. Please try again later.",
  402: "The sandbox is out of demo credit for now. Create your own key to keep going.",
  409: "That request was already sent. Run it again to send a fresh one.",
  413: "That file is too large. Oruk accepts files up to 30 MB.",
  415: "That audio format isn't supported. Use WAV, FLAC, MP3, M4A, OGG or WebM.",
  429: "Lots of people are trying the sandbox right now. Wait a moment and try again.",
};
export function friendlyMessage(status, code) {
  if (code && FRIENDLY_BY_CODE[code]) return FRIENDLY_BY_CODE[code];
  if (FRIENDLY_BY_STATUS[status]) return FRIENDLY_BY_STATUS[status];
  if (status >= 500) return "The Oruk API had a problem. Please try again in a minute.";
  return `The request failed (HTTP ${status}).`;
}

// ---------- funnel counts ----------
// Counts sandbox funnel steps, kept separate from real API usage (playground
// runs are not activation). Persisted to STATS_FILE so restarts don't reset them.
// /api/stats needs STATS_TOKEN (Bearer) when set; without it, only mock mode exposes stats.
export const EVENT_NAMES = [
  "sandbox_run",
  "snippet_viewed",
  "snippet_copied",
  "get_key_clicked",
  "docs_clicked",
  "ran_own_code",
];
const STATS_FILE = process.env.STATS_FILE || path.join(__dirname, "data", "stats.json");
const STATS_TOKEN = process.env.STATS_TOKEN || "";
const counts = Object.fromEntries(EVENT_NAMES.map((n) => [n, 0]));
if (process.env.STATS_FILE !== "off") {
  try {
    const saved = JSON.parse(readFileSync(STATS_FILE, "utf8"));
    for (const n of EVENT_NAMES) if (Number.isFinite(saved[n])) counts[n] = saved[n];
  } catch { /* first run */ }
}
let saveTimer = null;
function scheduleSave() {
  if (process.env.STATS_FILE === "off" || saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await mkdir(path.dirname(STATS_FILE), { recursive: true });
      await writeFile(STATS_FILE, JSON.stringify(counts, null, 2));
    } catch (e) {
      console.error("[stats] save failed:", e.message);
    }
  }, 2000);
  saveTimer.unref?.();
}
export function track(name) {
  if (!(name in counts)) return;
  counts[name] += 1;
  scheduleSave();
}

// ---------- uploads ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ALLOWED_EXT.includes(ext) || (file.mimetype || "").startsWith("audio/")) {
      cb(null, true);
    } else {
      cb(new Error("unsupported_file_type"));
    }
  },
});

// Browsers record WebM (Chrome, Firefox) or MP4/AAC (Safari). Make sure the
// filename sent to Oruk carries an extension that matches the actual bytes.
const MIME_EXT = {
  "audio/webm": ".webm", "audio/ogg": ".ogg", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a",
  "audio/aac": ".m4a", "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav",
  "audio/wave": ".wav", "audio/flac": ".flac", "audio/x-flac": ".flac",
};
export function normaliseFilename(name, mimetype) {
  const ext = path.extname(name || "").toLowerCase();
  if (ALLOWED_EXT.includes(ext)) return name;
  const base = (mimetype || "").split(";")[0].trim().toLowerCase();
  const stem = (name && path.basename(name, ext)) || "upload";
  return stem + (MIME_EXT[base] || ".webm");
}

// ---------- rate limit ----------
// Small per-IP limit so a shared demo key can't be drained. Old entries are pruned.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > MAX_PER_WINDOW;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, ts] of hits) if (!ts.some((t) => now - t < WINDOW_MS)) hits.delete(ip);
}, WINDOW_MS).unref();

// ---------- Oruk call with retries ----------
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const MAX_RETRIES = Number(process.env.ORUK_MAX_RETRIES ?? 2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function retryDelayMs(attempt, retryAfterHeader) {
  const ra = retryAfterHeader == null || retryAfterHeader === "" ? NaN : Number(retryAfterHeader);
  if (Number.isFinite(ra) && ra >= 0) return Math.min(ra * 1000, 10_000);
  return Math.min(500 * 2 ** attempt, 4000) + Math.floor(Math.random() * 250);
}

async function callOruk({ buffer, filename, diarize, numSpeakers }) {
  const requestId = randomUUID(); // reused across retries, as the docs ask
  let attempt = 0;
  for (;;) {
    const form = new FormData();
    form.append("model", MODEL);
    if (diarize) {
      form.append("diarize", "true");
      if (numSpeakers) form.append("num_speakers", String(numSpeakers));
    }
    form.append("file", new Blob([buffer]), filename);

    const res = await fetch(ORUK_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${ORUK_API_KEY}`, "X-Request-ID": requestId },
      body: form,
      signal: AbortSignal.timeout(180_000),
    });

    if (RETRYABLE.has(res.status) && attempt < MAX_RETRIES) {
      await res.body?.cancel().catch(() => {});
      await sleep(retryDelayMs(attempt, res.headers.get("retry-after")));
      attempt += 1;
      continue;
    }

    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: { type: "upstream_error", message: "Non-JSON response from Oruk API" } };
    }
    return { status: res.status, body, requestId, retries: attempt };
  }
}

async function loadFixture(diarize) {
  const name = diarize ? "sample-diarized.json" : "sample-response.json";
  return JSON.parse(await readFile(path.join(__dirname, "fixtures", name), "utf8"));
}

export function createApp() {
  const app = express();
  // Behind a proxy/load balancer, set TRUST_PROXY (e.g. 1) so req.ip is the visitor, not the proxy.
  if (process.env.TRUST_PROXY) {
    const tp = process.env.TRUST_PROXY;
    app.set("trust proxy", /^\d+$/.test(tp) ? Number(tp) : tp);
  }
  app.use(express.static(path.join(__dirname, "public")));
  app.use("/api/events", express.json({ limit: "2kb" }));

  app.get("/api/config", (_req, res) => {
    res.json({
      mock: MOCK,
      model: MODEL,
      endpoint: ORUK_API_URL,
      diarizeSupported: DIARIZE_SUPPORTED,
      samples: Object.entries(SAMPLES).map(([id, s]) => ({ id, label: s.label, url: s.url, filename: s.filename })),
      maxBytes: MAX_BYTES,
      allowedTypes: ALLOWED_EXT,
    });
  });

  app.post("/api/events", (req, res) => {
    const name = req.body?.name;
    if (!EVENT_NAMES.includes(name)) {
      return res.status(400).json({ error: { type: "invalid_request_error", message: "Unknown event." } });
    }
    track(name);
    res.status(204).end();
  });

  app.get("/api/stats", (req, res) => {
    if (STATS_TOKEN) {
      if (req.get("authorization") !== `Bearer ${STATS_TOKEN}`) return res.status(401).json({ error: { type: "unauthorized" } });
    } else if (!MOCK) {
      return res.status(404).end();
    }
    res.json({ counts });
  });

  app.post("/api/analyze", upload.single("file"), async (req, res) => {
    const started = Date.now();
    try {
      if (rateLimited(req.ip)) {
        return res.status(429).json({
          error: { type: "rate_limited", message: "Too many requests. Try again in a minute." },
        });
      }

      const sampleId = req.body?.sample;
      const diarize = req.body?.diarize === "true";
      let numSpeakers = null;
      if (req.body?.num_speakers) {
        numSpeakers = Number(req.body.num_speakers);
        if (!Number.isInteger(numSpeakers) || numSpeakers < 1 || numSpeakers > 32) {
          return res.status(400).json({
            error: { type: "invalid_request_error", param: "num_speakers", message: "Number of speakers must be a whole number from 1 to 32." },
          });
        }
      }
      if (diarize && !DIARIZE_SUPPORTED) {
        return res.status(400).json({ error: { type: "invalid_request_error", code: "diarization_unsupported", message: FRIENDLY_BY_CODE.diarization_unsupported } });
      }

      let buffer;
      let filename;
      if (req.file) {
        buffer = req.file.buffer;
        filename = normaliseFilename(req.file.originalname, req.file.mimetype);
      } else if (sampleId && Object.hasOwn(SAMPLES, sampleId)) {
        filename = SAMPLES[sampleId].filename;
        if (!MOCK) {
          const r = await fetch(SAMPLES[sampleId].url, { signal: AbortSignal.timeout(30_000) });
          if (!r.ok) throw new Error("sample_fetch_failed");
          buffer = Buffer.from(await r.arrayBuffer());
        }
      } else {
        return res.status(400).json({
          error: { type: "invalid_request_error", message: "Choose a sample, upload a file, or record audio." },
        });
      }

      track("sandbox_run");

      if (MOCK) {
        const result = await loadFixture(diarize);
        return res.json({ mock: true, requestId: `mock_${randomUUID()}`, latencyMs: Date.now() - started, filename, result });
      }

      const { status, body, requestId, retries } = await callOruk({ buffer, filename, diarize, numSpeakers });
      const latencyMs = Date.now() - started;
      if (status >= 400) {
        const code = body?.error?.code;
        return res.status(status).json({
          mock: false,
          requestId,
          latencyMs,
          retries,
          upstream: body?.error ?? null, // kept for the raw view and debugging
          error: {
            type: body?.error?.type || "upstream_error",
            code: code || null,
            message: friendlyMessage(status, code),
            suggestNoDiarize: code === "diarization_upstream_failed" || code === "diarization_unsupported",
          },
        });
      }
      return res.json({ mock: false, requestId, latencyMs, retries, filename, result: body });
    } catch (err) {
      console.error("[analyze]", err.message);
      return res.status(502).json({
        error: { type: "server_error", message: "Something went wrong reaching the Oruk API." },
      });
    }
  });

  // Upload errors (size/type) from multer
  app.use((err, _req, res, _next) => {
    const tooBig = err?.code === "LIMIT_FILE_SIZE";
    res.status(400).json({
      error: {
        type: "invalid_request_error",
        message: tooBig
          ? "File is larger than 30 MB."
          : "Unsupported file type. Use WAV, FLAC, MP3, M4A, OGG or WebM.",
      },
    });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createApp().listen(PORT, () => {
    console.log(`Oruk Sandbox v2 running at http://localhost:${PORT} (${MOCK ? "MOCK mode" : "live API"})`);
  });
}
