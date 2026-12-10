// Local multilingual-e5-small probe (DESIGN §1-2 method, reused for §11). Measurement only:
// @huggingface/transformers is NOT a repo dependency. Install it in a scratch directory and pass
// that directory with --deps (or OMK_E5_DEPS):
//   mkdir /tmp/e5 && (cd /tmp/e5 && npm init -y && npm i @huggingface/transformers@4)
//   node evals/judges/embed/e5.mjs build --deps /tmp/e5 --out /tmp/e5/vecs.json [--catalog catalog.json] [--text design|when]
// The first run downloads Xenova/multilingual-e5-small (q8, ~118 MB) from Hugging Face (free, no key).
// `--text design` embeds name + description + 6 search_terms (exactly §1-2); `--text when` also adds when.en/ko.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const MODEL = "Xenova/multilingual-e5-small";

export async function loadModel(depsDir) {
  const req = createRequire(resolve(depsDir) + "/");
  const mod = await import(pathToFileURL(req.resolve("@huggingface/transformers")).href);
  const t0 = performance.now();
  const ex = await mod.pipeline("feature-extraction", MODEL, { dtype: "q8" });
  return { ex, loadMs: performance.now() - t0 };
}

export const passage = (e, text = "design") =>
  "passage: " +
  [e.name, e.description, (e.search_terms || []).slice(0, 6).join(", "), ...(text === "when" && e.when ? [e.when.en, e.when.ko] : [])]
    .filter(Boolean)
    .join(". ")
    .slice(0, text === "when" ? 600 : 400);

/** Vectors file → Int8-ish rows (×127) back to Float32Array[]. */
export function readVectors(file) {
  const V = JSON.parse(readFileSync(file, "utf8"));
  return { ids: V.ids, d: V.d, v: V.v.map((r) => Float32Array.from(r, (x) => x / 127)) };
}

export async function embedQuery(ex, q) {
  return (await ex("query: " + q, { pooling: "mean", normalize: true })).data;
}

/** Cosine (vectors are normalised) top-n: [[score, idx], …]. */
export function topN(V, q, n) {
  const out = [];
  for (let i = 0; i < V.v.length; i++) {
    const v = V.v[i];
    let s = 0;
    for (let j = 0; j < V.d; j++) s += v[j] * q[j];
    out.push([s, i]);
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, n);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === "build") {
  const argv = process.argv.slice(3);
  const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
  const deps = opt("--deps", process.env.OMK_E5_DEPS);
  const out = opt("--out");
  const text = opt("--text", "design");
  const entries = JSON.parse(readFileSync(opt("--catalog", "catalog.json"), "utf8")).entries;
  const { ex, loadMs } = await loadModel(deps);
  console.error(`model load ${loadMs.toFixed(0)} ms, entries ${entries.length}`);
  const vecs = [];
  const t1 = performance.now();
  for (let i = 0; i < entries.length; i += 32) {
    const b = entries.slice(i, i + 32).map((e) => passage(e, text));
    const o = await ex(b, { pooling: "mean", normalize: true });
    const d = o.dims[1];
    for (let j = 0; j < b.length; j++) vecs.push(Array.from(o.data.slice(j * d, (j + 1) * d), (x) => Math.round(x * 127)));
    if (i % 1280 === 0) console.error(i, `${(performance.now() - t1).toFixed(0)} ms`);
  }
  const ms = performance.now() - t1;
  console.error(`embed total ${ms.toFixed(0)} ms, ${(ms / entries.length).toFixed(1)} ms/entry`);
  writeFileSync(out, JSON.stringify({ model: MODEL, text, d: vecs[0].length, ids: entries.map((e) => e.id), v: vecs }));
}
