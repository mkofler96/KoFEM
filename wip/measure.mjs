import { readFileSync } from "node:fs";
import { loadEngine } from "../web/tests/support/wasm.mjs";
import { TESSELLATION_OPTIONS, NETGEN_OPTIONS } from "../web/src/lib/engineOptions.ts";
import { measureTessellation, estimateElementCount, sizeFromMeasure } from "../web/src/lib/meshSizing.ts";
import { prismStep } from "../examples/gallery/step-prism.mjs";
const [part, target] = [process.argv[2], Number(process.argv[3])];
const bytes = part === "beam"
  ? new TextEncoder().encode(prismStep([[0,0],[100,0],[100,100],[0,100]], 1000, "beam"))
  : new Uint8Array(readFileSync("../web/public/samples/wall-bracket.step"));
let memory;
const engine = await loadEngine({ onMemory: (m) => (memory = m) });
const t = engine.tessellate_step(bytes, JSON.stringify(TESSELLATION_OPTIONS));
const pts = [], tris = [];
for (let i = 0; i < t.vertices.length; i += 3) pts.push([...t.vertices.slice(i, i + 3)]);
for (let i = 0; i < t.triangles.length; i += 3) tris.push([...t.triangles.slice(i, i + 3)]);
const m = measureTessellation(pts, tris);
const size = sizeFromMeasure(m, target);
const t0 = performance.now();
let out;
try {
  const dto = engine.generate_fem_mesh(JSON.stringify({ max_element_size: size, min_element_size: size / 10, ...NETGEN_OPTIONS }));
  out = { tets: dto.tetrahedra.length / 4, nodes: dto.vertices.length / 3 };
} catch (e) { out = { error: engine.getExceptionMessage ? String(engine.getExceptionMessage(e)) : String(e) }; }
console.log(JSON.stringify({ part, target, size: +size.toPrecision(3), ...out, seconds: +((performance.now() - t0) / 1000).toFixed(1), wasmMB: memory.buffer.byteLength / 2 ** 20, bytesPerTet: out.tets ? Math.round(memory.buffer.byteLength / out.tets) : null }));
