/**
 * Run from apps/hub with node --import tsx scripts/stringer-benchmark.mjs.
 * No accounts, providers, database, network or CRM. Measures isolated operations, not end-to-end runs.
 */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { builtinTools } from "../src/gateway/tools/index.ts";
import { modelSchemaOf } from "../src/gateway/registry.ts";
import { contactResult } from "../src/gateway/tools/web-fetch.ts";
import { formatPdfRead, searchPdf } from "../src/files/pdf.ts";
import { extractPage } from "../src/gateway/tools/page-reader.ts";

const tools = builtinTools().filter(t => !t.browser && !t.needsSlack && !t.needsImageModel && !t.onlyInHandoff &&
  !t.onlyInScan && !t.onlyInReflection && !t.needsTaskRole && !t.onlyPrimary && !t.onlyInToolSearch && !t.needsSearch);
const serialize = (list) => JSON.stringify(list.map(t => ({ name:t.name, description:t.description, parameters:modelSchemaOf(t) })));
const median = (data) => [...data].sort((a,b) => a-b)[Math.floor(data.length/2)];
const once = (fn) => { const start = performance.now(); const out = fn(); return [out, performance.now()-start]; };
const reference = serialize(tools);
const first = [], repeated = [];
for (let i=0; i<35; i++) {
  // Prepare equivalent Zod schemas outside the timed section so the first pass really misses.
  const list = tools.map(t => ({...t, schema:t.schema.clone()}));
  const [a, cold] = once(() => serialize(list));
  const [b, warm] = once(() => serialize(list));
  assert.equal(a, reference);
  assert.equal(b, reference);
  if (i>=4) { first.push(cold); repeated.push(warm); }
}
const pdf = { totalPages: 80, pages:Array.from({length:80}, (_,i) => ({
  n:i+1, text:"Beslut om budget och öppettider för kommunen. ".repeat(14)+(i===62?"Särskilt ärende om sporthallen.":"")
})) };
const full = formatPdfRead(pdf), snippet = searchPdf(pdf,"sporthallen");
assert(full.includes("sporthallen") && snippet.includes("Sida 63") && snippet.includes("sporthallen"));
const sources = Array.from({length:100}, (_,i) => ({
  url:"https://bolag"+i+".example", orgnr:"556677-8899", status:i%4,
  html:"<article>Företag "+i+"<p>"+(i%4===0?"Org.nr 556677-8822":i%4===1?"":"Org.nr 556677-8899")+
    "</p><p>"+(i%4===2?"Ingen publicerad adress":"kontakt@bolag"+i+".example")+"</p></article>",
}));
const batch = () => sources.map(({url,html,orgnr}) => {
  const page = extractPage(html, url);
  return contactResult({...page,url,text:page.markdown,truncated:false},orgnr);
});
const times = [];
for (let i=0; i<35; i++) {
  const [results, ms] = once(batch);
  results.forEach((value,k) => {
    const status = sources[k].status;
    assert.equal(value.includes("Konflikt"),status===0);
    assert.equal(value.includes("obekräftad"),status===1);
    assert.equal(value.includes("Org.nr stämmer"),status>=2);
    assert.equal(value.includes("kontakt@bolag"+k+".example"),status!==2);
  });
  if (i>=4) times.push(ms);
}
console.log(JSON.stringify({ samples:first.length, tools:tools.length, schemaChars:reference.length,
  firstSchemaMs:median(first), reusedSchemaMs:median(repeated), pdfFullChars:full.length,
  pdfEvidenceChars:snippet.length, localPages:sources.length, htmlAndContactsMs:median(times) },null,2));
