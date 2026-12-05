// Oruk Sandbox frontend. Talks only to this app's own /api/analyze;
// the API key stays on the server.

const $ = (sel) => document.querySelector(sel);
const state = { tab: "sample", recordedBlob: null, lastFilename: "audio.wav", codeLang: "curl" };

async function init() {
  const config = await fetch("/api/config").then((r) => r.json());
  $("#mode-badge").hidden = !config.mock;
  const select = $("#sample-select");
  for (const s of config.samples) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.label;
    select.appendChild(opt);
  }
}

// Input tabs
document.querySelectorAll("[data-tab]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.tab = btn.dataset.tab;
    document.querySelectorAll("[data-tab]").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== state.tab));
  })
);

// Recording with MediaRecorder (produces WebM, which Oruk accepts)
let recorder = null;
let chunks = [];
$("#record-btn").addEventListener("click", async () => {
  if (recorder && recorder.state === "recording") {
    recorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recorder = new MediaRecorder(stream);
    chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      state.recordedBlob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      const preview = $("#record-preview");
      preview.src = URL.createObjectURL(state.recordedBlob);
      preview.hidden = false;
      $("#record-btn").textContent = "Record again";
      $("#record-status").textContent = "Recording ready.";
    };
    recorder.start();
    $("#record-btn").textContent = "Stop recording";
    $("#record-status").textContent = "Recording...";
  } catch {
    $("#record-status").textContent = "Microphone access was blocked.";
  }
});

// Analyze
$("#analyze-btn").addEventListener("click", async () => {
  const form = new FormData();
  if (state.tab === "sample") {
    form.append("sample", $("#sample-select").value);
    state.lastFilename = "sample.wav";
  } else if (state.tab === "upload") {
    const file = $("#file-input").files[0];
    if (!file) return setStatus("Choose a file first.", true);
    form.append("file", file);
    state.lastFilename = file.name;
  } else {
    if (!state.recordedBlob) return setStatus("Record something first.", true);
    form.append("file", state.recordedBlob, "recording.webm");
    state.lastFilename = "recording.webm";
  }

  const btn = $("#analyze-btn");
  btn.disabled = true;
  setStatus("Analyzing...");
  try {
    const res = await fetch("/api/analyze", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok || data.error) {
      setStatus(data.error?.message || `Request failed (${res.status}).`, true);
      return;
    }
    renderResult(data.result);
    renderCode();
    setStatus(data.mock ? "Done (mock result, no API call made)." : "Done.");
  } catch {
    setStatus("Couldn't reach the sandbox server.", true);
  } finally {
    btn.disabled = false;
  }
});

function setStatus(msg, isError = false) {
  const el = $("#status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

function renderBars(list, el) {
  el.innerHTML = "";
  const items = [...(list || [])].sort((a, b) => b.score - a.score);
  if (!items.length) {
    el.innerHTML = '<li class="muted">None detected</li>';
    return;
  }
  for (const { label, score } of items) {
    const li = document.createElement("li");
    const pct = Math.round(score * 100);
    li.innerHTML = `<span></span><div class="bar"><span style="width:${pct}%"></span></div><span class="score">${score.toFixed(2)}</span>`;
    li.firstChild.textContent = label;
    el.appendChild(li);
  }
}

function renderResult(r) {
  $("#results").hidden = false;
  $("#transcript").textContent = r.text || "(no transcript returned)";
  const parts = [];
  if (r.duration != null) parts.push(`${r.duration.toFixed(2)}s of audio`);
  if (r.language) parts.push(`language: ${r.language}`);
  if (r.model) parts.push(`model: ${r.model}`);
  $("#meta").textContent = parts.join(" · ");
  renderBars(r.emotions, $("#emotions"));
  renderBars(r.styles, $("#styles"));
  $("#raw").textContent = JSON.stringify(r, null, 2);
}

// "Do this in your own code" snippets: the bridge from playground to a real API call
const SNIPPETS = {
  curl: (f) => `curl https://speech-api.oruk.ai/v1/audio/analysis \\
  -H "Authorization: Bearer $ORUK_API_KEY" \\
  -H "X-Request-ID: $(uuidgen)" \\
  -F "model=oruk-resonance" \\
  -F "file=@${f}"`,
  python: (f) => `import os, uuid, requests

resp = requests.post(
    "https://speech-api.oruk.ai/v1/audio/analysis",
    headers={
        "Authorization": f"Bearer {os.environ['ORUK_API_KEY']}",
        "X-Request-ID": str(uuid.uuid4()),
    },
    data={"model": "oruk-resonance"},
    files={"file": open("${f}", "rb")},
)
print(resp.json())`,
  node: (f) => `import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const form = new FormData();
form.append("model", "oruk-resonance");
form.append("file", new Blob([await readFile("${f}")]), "${f}");

const res = await fetch("https://speech-api.oruk.ai/v1/audio/analysis", {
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
  $("#next").hidden = false;
  $("#code-snippet").textContent = SNIPPETS[state.codeLang](state.lastFilename);
}

document.querySelectorAll("[data-code]").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.codeLang = btn.dataset.code;
    document.querySelectorAll("[data-code]").forEach((b) => b.classList.toggle("active", b === btn));
    renderCode();
  })
);

$("#copy-btn").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("#code-snippet").textContent);
  $("#copy-btn").textContent = "Copied";
  setTimeout(() => ($("#copy-btn").textContent = "Copy"), 1500);
});

init();
