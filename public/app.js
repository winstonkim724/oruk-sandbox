// Oruk Sandbox v2 frontend: request builder + response viewer.
// Talks only to this app's own /api/* routes; the API key stays on the server.
// If window.__ORUK_DEMO__ is set (static demo build), it runs fully in the
// browser with bundled fixtures and makes no network calls at all.
{
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const DEMO = window.__ORUK_DEMO__ || null;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

const state = {
  src: "sample",
  sampleId: null,
  recordedBlob: null,
  recordedName: "recording.webm",
  codeLang: store.get("oruk-lang") || "curl",
  view: "summary",
  config: null,
  audioUrl: null,
  done: new Set(JSON.parse(store.get("oruk-path") || "[]")),
};

// ---------- small helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 1800);
}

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
  store.set("oruk-path", JSON.stringify([...state.done]));
  renderSteps();
}
function renderSteps() {
  $$(".steps li").forEach((li) => li.classList.toggle("done", state.done.has(li.dataset.step)));
}

// ---------- init ----------
async function init() {
  $("#run-kbd").textContent = IS_MAC ? "⌘ ↵" : "Ctrl ↵";
  try {
    state.config = DEMO ? DEMO.config : await fetch("/api/config").then((r) => r.json());
  } catch {
    showError("Couldn't reach the sandbox server. Is it running?");
    return;
  }
  const cfg = state.config;
  $("#mode-badge").hidden = !cfg.mock;
  if (DEMO) $("#mode-badge").textContent = "Demo · no API calls";
  $("#model-name").textContent = cfg.model;
  if (cfg.diarizeSupported === false) {
    $("#diarize").disabled = true;
    $("#diarize").closest(".opt").querySelector("small").textContent = `Not available with ${cfg.model}`;
  }

  const list = $("#sample-list");
  cfg.samples.forEach((s, i) => {
    const label = document.createElement("label");
    label.className = "sample";
    label.innerHTML = `<input type="radio" name="sample" /><span><span class="s-name"></span><span class="s-file"></span></span>`;
    const input = label.querySelector("input");
    input.value = s.id;
    input.checked = i === 0;
    label.querySelector(".s-name").textContent = s.label;
    label.querySelector(".s-file").textContent = s.filename;
    input.addEventListener("change", () => { state.sampleId = s.id; updatePlayer(); renderCode(); });
    list.appendChild(label);
  });
  state.sampleId = cfg.samples[0]?.id ?? null;

  const ns = $("#num-speakers");
  ns.innerHTML = `<option value="">Auto</option>` + Array.from({ length: 32 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");

  $$("[data-code]").forEach((b) => b.classList.toggle("active", b.dataset.code === state.codeLang));
  renderSteps();
  updatePlayer();
  renderCode();
}

// ---------- audio source ----------
function currentSample() {
  return state.config?.samples.find((x) => x.id === state.sampleId);
}
function currentFilename() {
  if (state.src === "sample") return currentSample()?.filename || "sample.wav";
  if (state.src === "upload") return $("#file-input").files[0]?.name || "your-audio.wav";
  return state.recordedName;
}

function updatePlayer() {
  const player = $("#player");
  if (state.audioUrl?.startsWith("blob:")) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = null;
  if (state.src === "sample") state.audioUrl = currentSample()?.url || null;
  else if (state.src === "upload" && $("#file-input").files[0]) state.audioUrl = URL.createObjectURL($("#file-input").files[0]);
  else if (state.src === "record" && state.recordedBlob) state.audioUrl = URL.createObjectURL(state.recordedBlob);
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

$("#diarize").addEventListener("change", () => {
  $("#speakers-row").hidden = !$("#diarize").checked;
  renderCode();
});
$("#num-speakers").addEventListener("change", renderCode);

const fileInput = $("#file-input");
fileInput.addEventListener("change", () => {
  const f = fileInput.files[0];
  const drop = $("#drop");
  drop.classList.toggle("has-file", !!f);
  if (f) {
    $("#drop-title").textContent = f.name;
    $("#drop-sub").textContent = `${(f.size / 1024 / 1024).toFixed(2)} MB · click to change`;
    if (state.config && f.size > state.config.maxBytes) toast("That file is over 30 MB, so Oruk will reject it.");
  }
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

// ---------- recording ----------
// Chrome/Firefox record WebM or Ogg, Safari records MP4/AAC. Name the file to
// match the real format so Oruk (and the code snippet) get the right extension.
const REC_TYPES = [
  ["audio/webm;codecs=opus", ".webm"], ["audio/webm", ".webm"],
  ["audio/mp4", ".m4a"], ["audio/ogg;codecs=opus", ".ogg"],
];
function extForMime(mime) {
  const base = (mime || "").split(";")[0];
  if (base.includes("mp4") || base.includes("aac") || base.includes("m4a")) return ".m4a";
  if (base.includes("ogg")) return ".ogg";
  if (base.includes("wav")) return ".wav";
  return ".webm";
}

let recorder = null;
let chunks = [];
let recTimer = null;
let meter = null;
$("#record-btn").addEventListener("click", async () => {
  if (recorder && recorder.state === "recording") return recorder.stop();
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    $("#record-status").textContent = "Recording isn't available in this browser. Try uploading a file instead.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const pick = REC_TYPES.find(([t]) => MediaRecorder.isTypeSupported?.(t));
    recorder = pick ? new MediaRecorder(stream, { mimeType: pick[0] }) : new MediaRecorder(stream);
    chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      clearInterval(recTimer);
      stopMeter();
      stream.getTracks().forEach((t) => t.stop());
      const type = recorder.mimeType || pick?.[0] || "audio/webm";
      state.recordedBlob = new Blob(chunks, { type });
      state.recordedName = "recording" + extForMime(type);
      $("#record-btn").classList.remove("recording");
      $("#record-btn").setAttribute("aria-label", "Record again");
      $("#record-label").textContent = "Recording ready";
      $("#record-status").textContent = `${state.recordedName} · tap the mic to record again`;
      updatePlayer();
      renderCode();
    };
    recorder.start();
    startMeter(stream);
    const t0 = Date.now();
    $("#record-btn").classList.add("recording");
    $("#record-btn").setAttribute("aria-label", "Stop recording");
    $("#record-label").textContent = "Recording…";
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      $("#record-status").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · tap to stop`;
    }, 250);
  } catch {
    $("#record-status").textContent = "Microphone access was blocked. Allow it in your browser, or upload a file.";
  }
});
function startMeter(stream) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      $("#level-bar").style.width = `${Math.min(100, Math.sqrt(sum / buf.length) * 400)}%`;
      meter.raf = requestAnimationFrame(tick);
    };
    meter = { ctx, raf: requestAnimationFrame(tick) };
  } catch { meter = null; }
}
function stopMeter() {
  if (!meter) return;
  cancelAnimationFrame(meter.raf);
  meter.ctx.close().catch(() => {});
  meter = null;
  $("#level-bar").style.width = "0";
}

// ---------- live code snippet ----------
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // POSIX shell single-quote
const pys = (s) => JSON.stringify(String(s)); // valid Python and JS string literal

function opts() {
  const d = $("#diarize").checked && !$("#diarize").disabled;
  return { diarize: d, numSpeakers: d ? $("#num-speakers").value : "" };
}

const SNIPPETS = {
  curl: (f, o, model, url) => [
    `curl ${url} \\`,
    `  -H "Authorization: Bearer $ORUK_API_KEY" \\`,
    `  -H "X-Request-ID: $(uuidgen)" \\`,
    `  -F "model=${model}" \\`,
    o.diarize && `  -F "diarize=true" \\`,
    o.numSpeakers && `  -F "num_speakers=${o.numSpeakers}" \\`,
    `  -F ${shq(`file=@${f}`)}`,
  ].filter(Boolean).join("\n"),
  python: (f, o, model, url) => {
    const data = [`"model": "${model}"`, o.diarize && `"diarize": "true"`, o.numSpeakers && `"num_speakers": "${o.numSpeakers}"`].filter(Boolean).join(", ");
    return `import os, uuid, requests

with open(${pys(f)}, "rb") as audio:
    resp = requests.post(
        "${url}",
        headers={
            "Authorization": f"Bearer {os.environ['ORUK_API_KEY']}",
            "X-Request-ID": str(uuid.uuid4()),
        },
        data={${data}},
        files={"file": audio},
    )
print(resp.json())`;
  },
  node: (f, o, model, url) => {
    const extra = [o.diarize && `form.append("diarize", "true");`, o.numSpeakers && `form.append("num_speakers", "${o.numSpeakers}");`].filter(Boolean);
    return `import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const form = new FormData();
form.append("model", "${model}");${extra.length ? "\n" + extra.join("\n") : ""}
form.append("file", new Blob([await readFile(${pys(f)})]), ${pys(f)});

const res = await fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.ORUK_API_KEY}\`,
    "X-Request-ID": randomUUID(),
  },
  body: form,
});
console.log(await res.json());`;
  },
};

// Tiny highlighter: strings, shell flags, env vars, keywords. Escapes everything it emits.
const TOKEN = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|((?<=\s)-[A-Z]\b|(?<=\s)--?[a-z][a-z-]*)|(\$[A-Z_]+|\$\([a-z]+\))|\b(import|from|const|await|with|as|new|print)\b|\b(curl|fetch|requests\.post|readFile|randomUUID)\b/g;
function highlight(code) {
  let out = "";
  let last = 0;
  for (const m of code.matchAll(TOKEN)) {
    out += esc(code.slice(last, m.index));
    const cls = m[1] ? "t-str" : m[2] ? "t-flag" : m[3] ? "t-var" : m[4] ? "t-kw" : "t-fn";
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}

let currentCode = "";
function renderCode() {
  const cfg = state.config || { model: "oruk-resonance", endpoint: "https://speech-api.oruk.ai/v1/audio/analysis" };
  currentCode = SNIPPETS[state.codeLang](currentFilename(), opts(), cfg.model, cfg.endpoint);
  $("#code-snippet").innerHTML = highlight(currentCode);
}
$$("[data-code]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.codeLang = btn.dataset.code;
    store.set("oruk-lang", state.codeLang);
    $$("[data-code]").forEach((b) => b.classList.toggle("active", b === btn));
    renderCode();
    track("snippet_viewed");
  })
);
$("#copy-btn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(currentCode);
    toast("Copied. Paste it into your terminal or editor.");
  } catch {
    const r = document.createRange();
    r.selectNodeContents($("#code-snippet"));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    toast("Selected. Press Ctrl+C or ⌘C to copy.");
  }
  track("snippet_copied");
  markStep("copy");
});
["#key-link", "#next-key"].forEach((s) =>
  $(s).addEventListener("click", () => { track("get_key_clicked"); markStep("key"); })
);
["#next-docs", "#nav-docs"].forEach((s) => $(s).addEventListener("click", () => track("docs_clicked")));
$("#ran-own").addEventListener("click", () => {
  track("ran_own_code");
  markStep("own");
  toast("Nice. You've made your first API call.");
});

// ---------- run ----------
async function run() {
  const form = new FormData();
  if (state.src === "sample") {
    if (!state.sampleId) return showError("Choose a sample first.");
    form.append("sample", state.sampleId);
  } else if (state.src === "upload") {
    const file = fileInput.files[0];
    if (!file) return showError("Choose a file to upload first.");
    form.append("file", file);
  } else {
    if (!state.recordedBlob) return showError("Record something first. Tap the mic to start.");
    form.append("file", state.recordedBlob, state.recordedName);
  }
  const o = opts();
  if (o.diarize) form.append("diarize", "true");
  if (o.numSpeakers) form.append("num_speakers", o.numSpeakers);

  const btn = $("#run-btn");
  btn.disabled = true;
  $(".run-label").textContent = "Sending…";
  show("loading");
  setStatus(null);
  if (matchMedia("(max-width: 960px)").matches) $("#res-h").scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    const { ok, status, data } = DEMO ? await demoAnalyze(o) : await liveAnalyze(form);
    if (!ok || data.error) {
      setStatus(status, data);
      return showError(data.error?.message || `Request failed (${status}).`, data.error?.suggestNoDiarize);
    }
    setStatus(status, data);
    renderResult(data.result);
    markStep("run");
  } catch {
    showError("Couldn't reach the sandbox server. Check your connection and try again.");
  } finally {
    btn.disabled = false;
    $(".run-label").textContent = "Send request";
  }
}
async function liveAnalyze(form) {
  const res = await fetch("/api/analyze", { method: "POST", body: form });
  let data;
  try { data = await res.json(); } catch { data = { error: { message: `The server returned HTTP ${res.status}.` } }; }
  return { ok: res.ok, status: res.status, data };
}
async function demoAnalyze(o) {
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, 1100));
  const result = o.diarize ? DEMO.fixtures.diarized : DEMO.fixtures.single;
  return { ok: true, status: 200, data: { mock: true, requestId: "demo", latencyMs: Math.round(performance.now() - t0), result } };
}
$("#run-btn").addEventListener("click", run);
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !$("#run-btn").disabled) { e.preventDefault(); run(); }
});
$("#retry-nodiarize").addEventListener("click", () => {
  $("#diarize").checked = false;
  $("#speakers-row").hidden = true;
  renderCode();
  run();
});

function show(which) {
  for (const id of ["empty", "loading", "error", "result"]) $(`#${id}`).hidden = id !== which;
}
function showError(msg, suggestNoDiarize = false) {
  $("#error-msg").textContent = msg;
  $("#retry-nodiarize").hidden = !suggestNoDiarize;
  show("error");
}
function setStatus(status, data = {}) {
  const chip = $("#res-status");
  if (status == null) return (chip.hidden = true);
  chip.hidden = false;
  chip.className = `status ${status < 400 ? "ok" : "bad"}`;
  const bits = [`${status}`];
  if (data.latencyMs != null) bits.push(data.latencyMs >= 1000 ? `${(data.latencyMs / 1000).toFixed(1)} s` : `${data.latencyMs} ms`);
  if (data.retries) bits.push(`${data.retries} ${data.retries === 1 ? "retry" : "retries"}`);
  if (data.mock) bits.push("mock");
  chip.textContent = bits.join(" · ");
  chip.title = data.requestId ? `X-Request-ID: ${data.requestId}` : "";
}

// ---------- results ----------
const EMOTION_COLORS = {
  happy: "#e2a019", excited: "#ea6a2a", surprised: "#d9468b", curious: "#2f8fd0",
  calm: "#22a37a", neutral: "#8b8299", anxious: "#9c5bd0", sad: "#4c6fd1",
  angry: "#d63a3a", fearful: "#7b45b0", disgusted: "#7f9a2c",
};
const FALLBACK = ["#734493", "#2e86ab", "#c2427d", "#e08a00", "#2f9a63", "#d0532c"];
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
    li.innerHTML = `<span class="name"></span><span class="score"></span><div class="bar"><span></span></div>`;
    li.querySelector(".name").textContent = label;
    li.querySelector(".score").textContent = Number(score).toFixed(2);
    const fill = li.querySelector(".bar > span");
    if (colored) fill.style.background = colorFor(label);
    el.appendChild(li);
    requestAnimationFrame(() => requestAnimationFrame(() => (fill.style.width = `${Math.round(score * 100)}%`)));
  }
}

function renderResult(r) {
  show("result");
  const t = topScore(r.emotions);
  const s = topScore(r.styles);

  const ring = $("#ring");
  ring.style.setProperty("--c", t ? colorFor(t.label) : "var(--accent)");
  ring.style.setProperty("--p", "0");
  requestAnimationFrame(() => requestAnimationFrame(() => ring.style.setProperty("--p", t ? String(Math.round(t.score * 100)) : "0")));
  $("#ring-val").textContent = t ? Number(t.score).toFixed(2) : "–";

  const head = $("#headline");
  head.textContent = t ? t.label : "No clear emotion";
  if (s) {
    const and = document.createElement("span");
    and.className = "and";
    and.textContent = " and ";
    head.append(and, document.createTextNode(s.label));
  }

  const meta = $("#meta");
  meta.innerHTML = "";
  const chips = [];
  if (r.duration != null) chips.push(`${Number(r.duration).toFixed(1)}s audio`);
  if (r.language) chips.push(r.language);
  if (r.diarized) chips.push(`${r.speakers?.length || 0} speakers`);
  if (r.segments?.length) chips.push(`${r.segments.length} segment${r.segments.length === 1 ? "" : "s"}`);
  if (r.model) chips.push(r.model);
  for (const c of chips) {
    const span = document.createElement("span");
    span.className = "chip";
    span.textContent = c;
    meta.appendChild(span);
  }

  $("#transcript").textContent = r.text || "(no transcript returned)";
  renderBars(r.emotions, $("#emotions"), true);
  renderBars(r.styles, $("#styles"), false);
  renderTimeline(r);
  $("#raw").textContent = JSON.stringify(r, null, 2);
}

function speakerName(id, speakers) {
  const i = (speakers || []).indexOf(id);
  return i >= 0 ? `Speaker ${String.fromCharCode(65 + (i % 26))}` : id || "";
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
    const trackEl = document.createElement("div");
    trackEl.className = "track";
    for (const seg of segs.filter((x) => lane == null || x.speaker === lane)) {
      const emo = topScore(seg.emotions);
      if (emo) used.add(emo.label);
      const b = document.createElement("button");
      b.className = "block";
      b.style.left = `${(seg.start / total) * 100}%`;
      b.style.width = `${Math.max(1.5, ((seg.end - seg.start) / total) * 100)}%`;
      b.style.background = emo ? colorFor(emo.label) : "var(--line-2)";
      b.title = `${seg.start.toFixed(1)}–${seg.end.toFixed(1)}s · ${emo?.label || "?"}\n${seg.text}`;
      b.setAttribute("aria-label", `Play ${seg.start.toFixed(1)} to ${seg.end.toFixed(1)} seconds: ${seg.text}`);
      b.addEventListener("click", () => playRange(seg.start, seg.end));
      trackEl.appendChild(b);
    }
    row.append(name, trackEl);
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
    const sw = document.createElement("i");
    sw.style.background = colorFor(label);
    li.append(sw, label);
    legend.appendChild(li);
  }

  const list = $("#segments");
  list.innerHTML = "";
  for (const seg of segs) {
    const emo = topScore(seg.emotions);
    const li = document.createElement("li");
    li.innerHTML = `<button class="time"></button><span class="who"></span><span class="txt"></span><span class="emo"></span>`;
    const time = li.querySelector(".time");
    time.textContent = `${seg.start.toFixed(1)}s`;
    time.setAttribute("aria-label", `Play from ${seg.start.toFixed(1)} seconds`);
    time.addEventListener("click", () => playRange(seg.start, seg.end));
    li.querySelector(".who").textContent = r.diarized ? speakerName(seg.speaker, r.speakers) : "";
    li.querySelector(".txt").textContent = seg.text;
    const chip = li.querySelector(".emo");
    if (emo) { chip.textContent = emo.label; chip.style.background = colorFor(emo.label); } else chip.remove();
    list.appendChild(li);
  }
}

let stopAt = null;
function playRange(start, end) {
  const p = $("#player");
  if (!state.audioUrl) return toast("No audio to play for this result.");
  p.currentTime = start;
  stopAt = end;
  p.play().catch(() => toast("Couldn't play this audio here."));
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
}
