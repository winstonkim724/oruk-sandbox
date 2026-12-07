import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.MOCK = "1";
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
const { friendlyMessage, EVENT_NAMES } = await import("../server.js");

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
