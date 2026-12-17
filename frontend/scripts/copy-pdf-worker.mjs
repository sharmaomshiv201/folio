// Copies the pdf.js worker (and the in-browser voice library) that matches react-pdf's pdfjs-dist into /public,
// so it loads the same way under Turbopack and webpack.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const reactPdfDir = dirname(require.resolve("react-pdf/package.json"));
const pdfjsPkg = createRequire(join(reactPdfDir, "package.json")).resolve("pdfjs-dist/package.json");
const worker = join(dirname(pdfjsPkg), "build", "pdf.worker.min.mjs");
mkdirSync("public", { recursive: true });
copyFileSync(worker, "public/pdf.worker.min.mjs");
console.log("pdf.js worker copied to public/");

// The in-browser voices (see public/voice/worker.js).
const kokoro = join(dirname(require.resolve("kokoro-js")), "kokoro.web.js");
mkdirSync("public/voice", { recursive: true });
copyFileSync(kokoro, "public/voice/kokoro.web.js");
const ortDir = join(dirname(require.resolve("onnxruntime-web")), "..", "dist");
// The speech engine: its WebAssembly and the script that starts it (both needed).
for (const f of ["ort-wasm-simd-threaded.jsep.wasm", "ort-wasm-simd-threaded.jsep.mjs"])
  copyFileSync(join(ortDir, f), `public/voice/${f}`);
console.log("voice library copied to public/voice/");
