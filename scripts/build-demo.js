// Builds dist/demo.html: a single self-contained page that runs the sandbox UI
// entirely in the browser with the mock fixtures. No server, no API calls.
// Useful for sharing the design with reviewers before a live key exists.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFile(path.join(root, p), "utf8");

const [html, css, js, single, diarized] = await Promise.all([
  read("public/index.html"), read("public/styles.css"), read("public/app.js"),
  read("fixtures/sample-response.json"), read("fixtures/sample-diarized.json"),
]);

const demo = {
  config: {
    mock: true,
    model: "oruk-resonance",
    endpoint: "https://speech-api.oruk.ai/v1/audio/analysis",
    samples: [{ id: "happy", label: "Happy (Oruk demo sample)", url: "https://oruk.ai/samples/emotional/1029_IEO_HAP_HI.wav", filename: "sample-happy.wav" }],
  },
  fixtures: { single: JSON.parse(single), diarized: JSON.parse(diarized) },
};

const safe = (s) => s.replace(/<\/script/gi, "<\\/script");
const out = html
  .replace('<link rel="stylesheet" href="styles.css" />', () => `<style>\n${css}</style>`)
  .replace('<script src="app.js"></script>', () =>
    `<script>window.__ORUK_DEMO__ = ${safe(JSON.stringify(demo))};</script>\n<script>\n${safe(js)}</script>`);

await mkdir(path.join(root, "dist"), { recursive: true });
await writeFile(path.join(root, "dist", "demo.html"), out);
console.log("Wrote dist/demo.html");
