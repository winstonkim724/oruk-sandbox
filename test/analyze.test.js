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
