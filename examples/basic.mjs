// Lint the bundled examples and print both reports.
// Run: node examples/basic.mjs
import { readFile } from 'node:fs/promises';
import { lintTools, formatReport } from '../src/index.js';

for (const file of ['openai-good.json', 'anthropic-good.json', 'bad-tools.json']) {
  const tools = JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
  const result = lintTools(tools, { strictMode: file === 'openai-good.json' });
  console.log(formatReport(result, { source: `examples/${file}` }));
  console.log();
}

// Gate a build on warnings too, or silence a rule you have decided against:
const relaxed = lintTools(
  JSON.parse(await readFile(new URL('bad-tools.json', import.meta.url), 'utf8')),
  { disabledRules: ['unbounded-string', 'unbounded-array'] },
);
console.log(
  `bad-tools with unbounded-* disabled: ${relaxed.summary.errorCount} errors, ` +
  `${relaxed.summary.warningCount} warnings, ~${relaxed.summary.tokenEstimate} tokens`,
);
