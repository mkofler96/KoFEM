import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { buildFromRecipe } from "../examples/validation/lib/pipeline.mjs";
import cases from "../examples/validation/cases/index.mjs";
import { plottedField, averagedField, DEFAULT_AVERAGING } from "../web/src/lib/resultField.ts";
const ids=["axial-bar","plate-with-hole","plate-with-hole-shell","cantilever-beam","nafems-le1-2d","mixed-cantilever"];
const out={};
for(const id of ids){
  const b=await buildFromRecipe(id,cases.find(c=>c.id===id).recipe);
  const {nodes,elements,properties,result}=b;
  const row={nodes:nodes.length,elements:elements.length,fields:{}};
  for(const method of ["patch","element"]) for(const f of ["Von Mises stress","Normal stress σxx"]){
    const v=plottedField(result,f,nodes,elements,properties,"top",{...DEFAULT_AVERAGING,method}).elementValues;
    let lo=Infinity,hi=-Infinity;for(const x of v){lo=Math.min(lo,x);hi=Math.max(hi,x)}
    row.fields[method+" · "+f]={values:v.length,min:lo,max:hi,sha:createHash("sha256").update(new Uint8Array(v.buffer,v.byteOffset,v.byteLength)).digest("hex").slice(0,16)};
  }
  // A unique linear fit returns x, y and z exactly from one sample per element; the mean cannot at every node.
  const at=new Map(nodes.map(n=>[n.id,n]));const bad=new Set();const size=Math.max(...["x","y","z"].map(a=>{let l=Infinity,h=-Infinity;for(const n of nodes){l=Math.min(l,n[a]);h=Math.max(h,n[a])}return h-l}));
  for(const a of ["x","y","z"]){
    const vals=Float64Array.from(elements.flatMap(e=>{const k=e.type.includes("TRIA")||e.type.includes("PLANE")?3:e.type.includes("HEXA")?8:4;const c=e.nodeIds.slice(0,k).reduce((s,i)=>s+at.get(i)[a],0)/k;return e.nodeIds.map(()=>c)}));
    const r=averagedField(vals,result,nodes,elements,properties,{...DEFAULT_AVERAGING,method:"patch"}).elementValues;let o=0;
    for(const e of elements)for(const i of e.nodeIds){if(Math.abs(r[o++]-at.get(i)[a])>1e-6*size)bad.add(i)}
  }
  row.notUnique=bad.size;out[id]=row;console.log(id,row.nodes,row.elements,"nodes without a unique fit:",bad.size);
}
writeFileSync(process.argv[2],JSON.stringify(out,null,1));
