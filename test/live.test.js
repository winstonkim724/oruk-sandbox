// Exercises the live code path against a fake Oruk API (no real key or network).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const calls = [];
let flakyCount = 0;
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("latin1");
    const filename = /filename="([^"]+)"/.exec(body)?.[1];
    const numSpeakers = /name="num_speakers"\r\n\r\n(\d+)/.exec(body)?.[1] ?? null;
    calls.push({ id: req.headers["x-request-id"], auth: req.headers.authorization, filename, numSpeakers });
    const send = (status, obj, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(obj));
    };
    if (filename === "flaky.wav" && flakyCount++ === 0) {
      return send(503, { error: { type: "server_error", message: "busy" } }, { "Retry-After": "0" });
    }
    if (filename === "diar.wav") {
      return send(503, { error: { type: "server_error", code: "diarization_upstream_failed", message: "x" } }, { "Retry-After": "0" });
    }
    if (filename === "trial.wav") {
      return send(402, { error: { type: "billing_error", code: "trial_minutes_exhausted", message: "x" } });
    }
    send(200, { object: "speech.result", text: "ok", emotions: [], styles: [], segments: [] });
  });
});

let server;
let base;
before(async () => {
  await new Promise((r) => fake.listen(0, r));
  process.env.ORUK_API_KEY = "test_key";
  process.env.ORUK_API_URL = `http://127.0.0.1:${fake.address().port}/v1/audio/analysis`;
  process.env.STATS_FILE = "off";
  process.env.RATE_LIMIT_PER_MIN = "100";
  delete process.env.MOCK;
  const { createApp } = await import("../server.js");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fake.close(); });

function send(name, extra = {}) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(64)], { type: "audio/wav" }), name);
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return fetch(`${base}/api/analyze`, { method: "POST", body: form });
}

test("live mode sends the key server-side and returns the result", async () => {
  const res = await send("ok.wav");
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.mock, false);
  assert.equal(data.result.object, "speech.result");
  assert.equal(calls.at(-1).auth, "Bearer test_key");
});

test("retryable errors are retried with the same X-Request-ID", async () => {
  const before = calls.length;
  const res = await send("flaky.wav");
  assert.equal(res.status, 200);
  const mine = calls.slice(before);
  assert.equal(mine.length, 2);
  assert.equal(mine[0].id, mine[1].id);
  assert.equal((await res.json()).retries, 1);
});

test("diarization failure suggests turning diarize off", async () => {
  const res = await send("diar.wav", { diarize: "true" });
  assert.equal(res.status, 503);
  const data = await res.json();
  assert.equal(data.error.code, "diarization_upstream_failed");
  assert.equal(data.error.suggestNoDiarize, true);
});

test("non-retryable 4xx is not retried and gets a code-specific message", async () => {
  const before = calls.length;
  const res = await send("trial.wav");
  assert.equal(res.status, 402);
  assert.equal(calls.length - before, 1);
  assert.match((await res.json()).error.message, /trial/);
});

test("num_speakers is forwarded with diarize", async () => {
  await send("ok.wav", { diarize: "true", num_speakers: "3" });
  assert.equal(calls.at(-1).numSpeakers, "3");
});

test("stats are hidden in live mode without a token", async () => {
  const res = await fetch(`${base}/api/stats`);
  assert.equal(res.status, 404);
});
