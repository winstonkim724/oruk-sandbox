// Oruk Sandbox server.
// The browser never sees the API key. It sends audio to /api/analyze,
// and this server calls the Oruk API with the key from the environment.

import express from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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

const MAX_BYTES = 30 * 1024 * 1024; // Oruk limit: 30 MB
const ALLOWED_EXT = [".wav", ".flac", ".mp3", ".m4a", ".ogg", ".webm"];

// Public samples hosted by Oruk. Keyed so the browser can only request known URLs.
export const SAMPLES = {
  happy: {
    label: "Happy (Oruk demo sample)",
    url: "https://oruk.ai/samples/emotional/1029_IEO_HAP_HI.wav",
    filename: "sample-happy.wav",
  },
};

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

// Very small per-IP rate limit so a shared demo key can't be drained.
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

async function callOruk({ buffer, filename, diarize }) {
  const form = new FormData();
  form.append("model", MODEL);
  if (diarize) form.append("diarize", "true");
  form.append("file", new Blob([buffer]), filename);

  const requestId = randomUUID();
  const res = await fetch(ORUK_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ORUK_API_KEY}`,
      "X-Request-ID": requestId,
    },
    body: form,
    signal: AbortSignal.timeout(180_000),
  });

  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: { type: "upstream_error", message: "Non-JSON response from Oruk API" } };
  }
  return { status: res.status, body, requestId };
}

export function createApp() {
  const app = express();
  app.use(express.static(path.join(__dirname, "public")));

  app.get("/api/config", (_req, res) => {
    res.json({
      mock: MOCK,
      model: MODEL,
      samples: Object.entries(SAMPLES).map(([id, s]) => ({ id, label: s.label })),
      maxBytes: MAX_BYTES,
      allowedTypes: ALLOWED_EXT,
    });
  });

  app.post("/api/analyze", upload.single("file"), async (req, res) => {
    try {
      if (rateLimited(req.ip)) {
        return res.status(429).json({
          error: { type: "rate_limited", message: "Too many requests. Try again in a minute." },
        });
      }

      const sampleId = req.body?.sample;
      const diarize = req.body?.diarize === "true";
      let buffer;
      let filename;

      if (req.file) {
        buffer = req.file.buffer;
        filename = req.file.originalname || "upload.webm";
      } else if (sampleId && SAMPLES[sampleId]) {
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

      if (MOCK) {
        const fixture = JSON.parse(
          await readFile(path.join(__dirname, "fixtures", "sample-response.json"), "utf8")
        );
        return res.json({ mock: true, requestId: `mock_${randomUUID()}`, result: fixture });
      }

      const { status, body, requestId } = await callOruk({ buffer, filename, diarize });
      if (status >= 400) return res.status(status).json({ mock: false, requestId, ...body });
      return res.json({ mock: false, requestId, result: body });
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
    console.log(`Oruk Sandbox running at http://localhost:${PORT} (${MOCK ? "MOCK mode" : "live API"})`);
  });
}
