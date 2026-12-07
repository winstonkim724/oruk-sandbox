import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.MOCK = "1";
process.env.STATS_FILE = "off";
process.env.RATE_LIMIT_PER_MIN = "100";
const { createApp } = await import("../server.js");

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("config reports mock mode and samples", async () => {
  const cfg = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.equal(cfg.mock, true);
  assert.ok(cfg.samples.length > 0);
});

test("sample analysis returns a speech.result in mock mode", async () => {
  const form = new FormData();
  form.append("sample", "happy");
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.result.object, "speech.result");
  assert.ok(data.result.emotions.length > 0);
});

test("uploaded audio file is accepted", async () => {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(1024)], { type: "audio/wav" }), "clip.wav");
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
  assert.equal(res.status, 200);
});

test("non-audio upload is rejected", async () => {
  const form = new FormData();
  form.append("file", new Blob(["hello"], { type: "text/plain" }), "notes.txt");
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
  assert.equal(res.status, 400);
});

test("request with no audio is rejected", async () => {
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: new FormData() });
  assert.equal(res.status, 400);
});

// ---- v2 ----
const { friendlyMessage, EVENT_NAMES, normaliseFilename, retryDelayMs } = await import("../server.js");

test("diarize=true returns a multi-speaker result in mock mode", async () => {
  const form = new FormData();
  form.append("sample", "happy");
  form.append("diarize", "true");
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.result.diarized, true);
  assert.ok(data.result.speakers.length >= 2);
  assert.ok(data.result.segments.every((s) => data.result.speakers.includes(s.speaker)));
  assert.equal(typeof data.latencyMs, "number");
});

test("config exposes endpoint and sample playback urls", async () => {
  const cfg = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.match(cfg.endpoint, /^https:\/\//);
  assert.ok(cfg.samples.every((s) => s.url && s.filename));
});

test("friendly messages cover known statuses and fall back sensibly", () => {
  assert.match(friendlyMessage(413), /30 MB/);
  assert.match(friendlyMessage(429), /try again/i);
  assert.match(friendlyMessage(503), /Oruk API/);
  assert.match(friendlyMessage(418), /HTTP 418/);
});

test("funnel events are counted and unknown events rejected", async () => {
  const before = (await fetch(`${base}/api/stats`).then((r) => r.json())).counts;
  const ok = await fetch(`${base}/api/events`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "snippet_copied" }),
  });
  assert.equal(ok.status, 204);
  const bad = await fetch(`${base}/api/events`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "nope" }),
  });
  assert.equal(bad.status, 400);
  const after = (await fetch(`${base}/api/stats`).then((r) => r.json())).counts;
  assert.equal(after.snippet_copied, before.snippet_copied + 1);
  assert.ok(after.sandbox_run >= 1);
  assert.deepEqual(Object.keys(after).sort(), [...EVENT_NAMES].sort());
});

test("error.code takes priority over status for messages", () => {
  assert.match(friendlyMessage(402, "trial_minutes_exhausted"), /trial/);
  assert.match(friendlyMessage(503, "diarization_upstream_failed"), /Split by speaker/);
  assert.match(friendlyMessage(402, "something_new"), /demo credit/);
});

test("recorded audio gets an extension matching its real type", () => {
  assert.equal(normaliseFilename("recording", "audio/mp4"), "recording.m4a");
  assert.equal(normaliseFilename("recording", "audio/webm;codecs=opus"), "recording.webm");
  assert.equal(normaliseFilename("talk.mp3", "audio/mpeg"), "talk.mp3");
  assert.equal(normaliseFilename("", "audio/ogg"), "upload.ogg");
});

test("retry delay honours Retry-After and caps it", () => {
  assert.equal(retryDelayMs(0, "2"), 2000);
  assert.equal(retryDelayMs(0, "999"), 10000);
  const d = retryDelayMs(1, null);
  assert.ok(d >= 1000 && d < 1300);
});

test("num_speakers outside 1-32 is rejected", async () => {
  const form = new FormData();
  form.append("sample", "happy");
  form.append("diarize", "true");
  form.append("num_speakers", "40");
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.param, "num_speakers");
});

test("unknown sample ids like __proto__ are rejected", async () => {
  const form = new FormData();
  form.append("sample", "__proto__");
  const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form });
  assert.equal(res.status, 400);
});
