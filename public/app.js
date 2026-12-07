// Oruk Sandbox v2 frontend: request builder + response viewer.
// Talks only to this app's own /api/* routes; the API key stays on the server.
// If window.__ORUK_DEMO__ is set (static demo build), it runs fully in the
// browser with bundled fixtures and makes no network calls at all.

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const DEMO = window.__ORUK_DEMO__ || null;

const state = {
  src: "sample",
  recordedBlob: null,
  codeLang: "curl",
  view: "summary",
  config: null,
  audioUrl: null,
  done: new Set(JSON.parse(localStorageGet("oruk-path") || "[]")),
};

function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

// ---------- funnel tracking ----------
function track(name) {
  if (DEMO) return;
  fetch("/api/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
    keepalive: true,
  }).catch(() => {});
}
function markStep(step) {
  state.done.add(step);
  localStorageSet("oruk-path", JSON.stringify([...state.done]));
  renderPath();
}
function renderPath() {
  $$(".path li").forEach((li) => li.classList.toggle("done", state.done.has(li.dataset.step)));
}

// ---------- init ----------
async function init() {
  state.config = DEMO ? DEMO.config : await fetch("/api/config").then((r) => r.json());
  const cfg = state.config;
  $("#mode-badge").hidden = !cfg.mock;
  if (DEMO) $("#mode-badge").textContent = "Demo, no API calls";
  $("#model-name").textContent = cfg.model;
  const select = $("#sample-select");
  for (const s of cfg.samples) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.label;
    select.appendChild(opt);
  }
  renderPath();
  updatePlayer();
  renderCode();
}

// ---------- audio source ----------
function currentFilename() {
  if (state.src === "sample") {
    const s = state.config?.samples.find((x) => x.id === $("#sample-select").value);
    return s?.filename || "sample.wav";
  }
  if (state.src === "upload") return $("#file-input").files[0]?.name || "your-audio.wav";
  return "recording.webm";
}

function updatePlayer() {
  const player = $("#player");
  if (state.audioUrl?.startsWith("blob:")) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = null;
  if (state.src === "sample") {
    const s = state.config?.samples.find((x) => x.id === $("#sample-select").value);
    state.audioUrl = s?.url || null;
  } else if (state.src === "upload" && $("#file-input").files[0]) {
    state.audioUrl = URL.createObjectURL($("#file-input").files[0]);
  } else if (state.src === "record" && state.recordedBlob) {
    state.audioUrl = URL.createObjectURL(state.recordedBlob);
  }
  player.hidden = !state.audioUrl;
  if (state.audioUrl) player.src = state.audioUrl;
  else player.removeAttribute("src");
}

$$("[data-src]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.src = btn.dataset.src;
    $$("[data-src]").forEach((b) => {
      b.classList.toggle("active", b === btn);
      b.setAttribute("aria-selected", String(b === btn));
    });
    $$("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== state.src));
    updatePlayer();
    renderCode();
  })
);
$("#sample-select").addEventListener("change", () => { updatePlayer(); renderCode(); });
$("#diarize").addEventListener("change", renderCode);

const fileInput = $("#file-input");
fileInput.addEventListener("change", () => {
  const f = fileInput.files[0];
  $("#drop-text").innerHTML = f
    ? `<strong></strong><br /><small>${(f.size / 1024 / 1024).toFixed(2)} MB · click to change</small>`
    : $("#drop-text").innerHTML;
  if (f) $("#drop-text strong").textContent = f.name;
  updatePlayer();
  renderCode();
});
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("over")));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer.files.length) {
    fileInput.files = e.dataTransfer.files;
    fileInput.dispatchEvent(new Event("change"));
  }
});

// Recording with MediaRecorder (produces WebM, which Oruk accepts)
let recorder = null;
let chunks = [];
let recTimer = null;
$("#record-btn").addEventListener("click", async () => {
  if (recorder && recorder.state === "recording") return recorder.stop();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recorder = new MediaRecorder(stream);
    chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      clearInterval(recTimer);
      stream.getTracks().forEach((t) => t.stop());
      state.recordedBlob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      $("#record-btn").classList.remove("recording");
      $("#record-label").textContent = "Record again";
      $("#record-status").textContent = "Recording ready.";
      updatePlayer();
    };
    recorder.start();
    const t0 = Date.now();
    $("#record-btn").classList.add("recording");
    $("#record-label").textContent = "Stop";
    recTimer = setInterval(() => {
      $("#record-status").textContent = `Recording… ${((Date.now() - t0) / 1000).toFixed(0)}s`;
    }, 250);
  } catch {
    $("#record-status").textContent = "Microphone access was blocked.";
  }
});

// ---------- live code snippet ----------
const SNIPPETS = {
  curl: (f, d, model, url) => `curl ${url} \\
  -H "Authorization: Bearer $ORUK_API_KEY" \\
  -H "X-Request-ID: $(uuidgen)" \\
  -F "model=${model}" \\${d ? `\n  -F "diarize=true" \\` : ""}
  -F "file=@${f}"`,
  python: (f, d, model, url) => `import os, uuid, requests

with open("${f}", "rb") as audio:
    resp = requests.post(
        "${url}",
        headers={
            "Authorization": f"Bearer {os.environ['ORUK_API_KEY']}",
            "X-Request-ID": str(uuid.uuid4()),
        },
        data={"model": "${model}"${d ? `, "diarize": "true"` : ""}},
        files={"file": audio},
    )
print(resp.json())`,
  node: (f, d, model, url) => `import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const form = new FormData();
form.append("model", "${model}");${d ? `\nform.append("diarize", "true");` : ""}
form.append("file", new Blob([await readFile("${f}")]), "${f}");

const res = await fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.ORUK_API_KEY}\`,
    "X-Request-ID": randomUUID(),
  },
  body: form,
});
console.log(await res.json());`,
};

function renderCode() {
  const cfg = state.config || { model: "oruk-resonance", endpoint: "https://speech-api.oruk.ai/v1/audio/analysis" };
  $("#code-snippet").textContent = SNIPPETS[state.codeLang](
    currentFilename(), $("#diarize").checked, cfg.model, cfg.endpoint
  );
}
$$("[data-code]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.codeLang = btn.dataset.code;
    $$("[data-code]").forEach((b) => b.classList.toggle("active", b === btn));
    renderCode();
    track("snippet_viewed");
  })
);
$("#copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#code-snippet").textContent); } catch { /* ignore */ }
  $("#copy-btn").textContent = "Copied";
  setTimeout(() => ($("#copy-btn").textContent = "Copy"), 1500);
  track("snippet_copied");
  markStep("copy");
});
["#key-link", "#next-key"].forEach((s) =>
  $(s).addEventListener("click", () => { track("get_key_clicked"); markStep("key"); })
);
$("#next-docs").addEventListener("click", () => track("docs_clicked"));

// ---------- run ----------
async function run() {
  const form = new FormData();
  if (state.src === "sample") {
    form.append("sample", $("#sample-select").value);
  } else if (state.src === "upload") {
    const file = fileInput.files[0];
    if (!file) return showError("Choose a file first.");
    form.append("file", file);
  } else {
    if (!state.recordedBlob) return showError("Record something first.");
    form.append("file", state.recordedBlob, "recording.webm");
  }
  if ($("#diarize").checked) form.append("diarize", "true");

  const btn = $("#run-btn");
  btn.disabled = true;
  show("loading");
  setStatusChip(null);
  try {
    const { ok, status, data } = DEMO ? await demoAnalyze() : await liveAnalyze(form);
    if (!ok || data.error) {
      setStatusChip(status, data.latencyMs, data.requestId);
      return showError(data.error?.message || `Request failed (${status}).`);
    }
    setStatusChip(status, data.latencyMs, data.requestId, data.mock);
    renderResult(data.result);
    markStep("run");
  } catch {
    showError("Couldn't reach the sandbox server.");
  } finally {
    btn.disabled = false;
  }
}
async function liveAnalyze(form) {
  const res = await fetch("/api/analyze", { method: "POST", body: form });
  return { ok: res.ok, status: res.status, data: await res.json() };
}
async function demoAnalyze() {
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, 900));
  const result = $("#diarize").checked ? DEMO.fixtures.diarized : DEMO.fixtures.single;
  return { ok: true, status: 200, data: { mock: true, requestId: "demo", latencyMs: Math.round(performance.now() - t0), result } };
}
$("#run-btn").addEventListener("click", run);
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !$("#run-btn").disabled) run();
});

function show(which) {
  for (const id of ["empty", "loading", "error", "result"]) $(`#${id}`).hidden = id !== which;
}
function showError(msg) {
  $("#error").textContent = msg;
  show("error");
}
function setStatusChip(status, ms, reqId, mock) {
  const chip = $("#res-status");
  if (status == null) return (chip.hidden = true);
  chip.hidden = false;
  chip.className = `status-chip ${status < 400 ? "ok" : "bad"}`;
  const bits = [`${status}`];
  if (ms != null) bits.push(`${ms} ms`);
  if (mock) bits.push("mock");
  chip.textContent = bits.join(" · ");
  chip.title = reqId ? `X-Request-ID: ${reqId}` : "";
}

// ---------- results ----------
const EMOTION_COLORS = {
  happy: "#e0a526", excited: "#e5672e", surprised: "#d8508f", curious: "#3c8dbc",
  calm: "#3aa17e", neutral: "#8a8199", anxious: "#9b59b6", sad: "#4a6fb5",
  angry: "#c0392b", fearful: "#6c3483", disgusted: "#7d8c3a",
};
const FALLBACK = ["#734493", "#2e86ab", "#a23b72", "#f18f01", "#3b8b5a", "#c73e1d"];
function colorFor(label) {
  if (EMOTION_COLORS[label]) return EMOTION_COLORS[label];
  let h = 0;
  for (const c of label) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return FALLBACK[h % FALLBACK.length];
}
const topScore = (list) => [...(list || [])].sort((a, b) => b.score - a.score)[0];

function renderBars(list, el, colored) {
  el.innerHTML = "";
  const items = [...(list || [])].sort((a, b) => b.score - a.score);
  if (!items.length) {
    el.innerHTML = '<li class="muted">None detected</li>';
    return;
  }
  for (const { label, score } of items) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="name"></span><div class="bar"><span></span></div><span class="score">${score.toFixed(2)}</span>`;
    li.querySelector(".name").textContent = label;
    const fill = li.querySelector(".bar > span");
    fill.style.width = `${Math.round(score * 100)}%`;
    if (colored) fill.style.background = colorFor(label);
    el.appendChild(li);
  }
}

function renderResult(r) {
  show("result");
  const t = topScore(r.emotions);
  const s = topScore(r.styles);
  const head = $("#headline");
  head.innerHTML = "";
  if (t) {
    const chip = document.createElement("span");
    chip.className = "emo-chip";
    chip.style.background = colorFor(t.label);
    chip.textContent = t.label;
    head.append("Sounds mostly ", chip);
    if (s) head.append(` and ${s.label}`);
  }
  const meta = [];
  if (r.duration != null) meta.push(`${r.duration.toFixed(1)}s`);
  if (r.language) meta.push(r.language);
  if (r.diarized) meta.push(`${r.speakers?.length || 0} speakers`);
  if (meta.length) {
    const m = document.createElement("span");
    m.className = "muted";
    m.textContent = meta.join(" · ");
    head.append(m);
  }

  $("#transcript").textContent = r.text || "(no transcript returned)";
  renderBars(r.emotions, $("#emotions"), true);
  renderBars(r.styles, $("#styles"), false);
  renderTimeline(r);
  $("#raw").textContent = JSON.stringify(r, null, 2);
}

function speakerName(id, speakers) {
  const i = (speakers || []).indexOf(id);
  return i >= 0 ? `Speaker ${String.fromCharCode(65 + i)}` : id || "";
}

function renderTimeline(r) {
  const segs = r.segments || [];
  const total = r.duration || Math.max(0, ...segs.map((s) => s.end)) || 1;
  const lanes = r.diarized && r.speakers?.length ? r.speakers : [null];
  const tl = $("#timeline");
  tl.innerHTML = "";
  const used = new Set();

  for (const lane of lanes) {
    const row = document.createElement("div");
    row.className = "lane";
    const name = document.createElement("span");
    name.className = "lane-name";
    name.textContent = lane ? speakerName(lane, r.speakers) : "Audio";
    const track = document.createElement("div");
    track.className = "track";
    for (const seg of segs.filter((s) => lane == null || s.speaker === lane)) {
      const emo = topScore(seg.emotions);
      if (emo) used.add(emo.label);
      const b = document.createElement("button");
      b.className = "block";
      b.style.left = `${(seg.start / total) * 100}%`;
      b.style.width = `${Math.max(1.5, ((seg.end - seg.start) / total) * 100)}%`;
      b.style.background = emo ? colorFor(emo.label) : "#ccc";
      b.title = `${seg.start.toFixed(1)}–${seg.end.toFixed(1)}s · ${emo?.label || "?"}\n${seg.text}`;
      b.setAttribute("aria-label", `Play ${seg.start.toFixed(1)} to ${seg.end.toFixed(1)} seconds: ${seg.text}`);
      b.addEventListener("click", () => playRange(seg.start, seg.end));
      track.appendChild(b);
    }
    row.append(name, track);
    tl.appendChild(row);
  }
  const axis = document.createElement("div");
  axis.className = "axis";
  axis.innerHTML = `<span>0s</span><span>${(total / 2).toFixed(1)}s</span><span>${total.toFixed(1)}s</span>`;
  tl.appendChild(axis);

  const legend = $("#legend");
  legend.innerHTML = "";
  for (const label of used) {
    const li = document.createElement("li");
    li.innerHTML = `<i style="background:${colorFor(label)}"></i>`;
    li.append(label);
    legend.appendChild(li);
  }

  const list = $("#segments");
  list.innerHTML = "";
  for (const seg of segs) {
    const emo = topScore(seg.emotions);
    const li = document.createElement("li");
    li.innerHTML = `<button class="time"></button><span class="who"></span><span class="txt"></span><span class="emo-chip small"></span>`;
    li.querySelector(".time").textContent = `${seg.start.toFixed(1)}s`;
    li.querySelector(".time").addEventListener("click", () => playRange(seg.start, seg.end));
    li.querySelector(".who").textContent = r.diarized ? speakerName(seg.speaker, r.speakers) : "";
    li.querySelector(".txt").textContent = seg.text;
    const chip = li.querySelector(".emo-chip");
    if (emo) { chip.textContent = emo.label; chip.style.background = colorFor(emo.label); } else chip.remove();
    list.appendChild(li);
  }
}

let stopAt = null;
function playRange(start, end) {
  const p = $("#player");
  if (!state.audioUrl) return;
  p.currentTime = start;
  stopAt = end;
  p.play().catch(() => {});
}
$("#player").addEventListener("timeupdate", (e) => {
  if (stopAt != null && e.target.currentTime >= stopAt) { e.target.pause(); stopAt = null; }
});

$$("[data-view]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.view = btn.dataset.view;
    $$("[data-view]").forEach((b) => b.classList.toggle("active", b === btn));
    $$("[data-viewpanel]").forEach((p) => (p.hidden = p.dataset.viewpanel !== state.view));
  })
);

init();
