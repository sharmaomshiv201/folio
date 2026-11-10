// Copies the pdf.js worker that matches react-pdf's pdfjs-dist into /public,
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
