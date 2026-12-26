// Reproducible benchmark: node benchmark/run.mjs [--write]
// Corpus is synthetic and published (cases.json) — regression evidence,
// not a claim about every real-world input. A defect case counts as caught
// only when every expected code is reported; a clean case counts as a false
// positive when FLAG(clean result) is true. Exits 1 on any miss/false alarm.
import { readFileSync, writeFileSync } from 'node:fs';
import { lintTools } from '../src/index.js';
const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
let tp = 0, fn = 0, fp = 0, tn = 0; const misses = [];
const t0 = performance.now();
for (const c of cases) {
  const codes = [...new Set(lintTools(c.input, c.options ?? {}).issues.map((i) => i.ruleId))];
  if (c.kind === 'defect') {
    if (c.expect.every((e) => codes.includes(e))) tp++;
    else { fn++; misses.push({ id: c.id, expect: c.expect, got: codes }); }
  } else if (codes.length > 0) { fp++; misses.push({ id: c.id, expect: [], got: codes }); }
  else tn++;
}
const ms = performance.now() - t0;
const precision = tp + fp ? +(tp / (tp + fp)).toFixed(3) : 1;
const recall = tp + fn ? +(tp / (tp + fn)).toFixed(3) : 1;
const f1 = precision + recall ? +(2 * precision * recall / (precision + recall)).toFixed(3) : 0;
const results = { cases: cases.length, defect: tp + fn, clean: tn + fp, tp, fn, fp, tn, precision, recall, f1 };
console.log(JSON.stringify({ ...results, msPerCase: +(ms / cases.length).toFixed(3), misses }, null, 2));
if (process.argv.includes('--write'))
  writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2) + '\n');
process.exit(fn + fp ? 1 : 0);
