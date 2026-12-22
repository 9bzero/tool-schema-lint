import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));

function run(args, input) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input });
}

function tempJson(value) {
  const dir = mkdtempSync(join(tmpdir(), 'tool-schema-lint-'));
  const file = join(dir, 'tools.json');
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

const warningOnly = [{
  name: 'get_data',
  description: 'Fetch the stored records for one customer account by its identifier.',
  input_schema: { type: 'object', additionalProperties: false, properties: {} },
}];

test('good examples exit 0', () => {
  const r = run([join(EXAMPLES, 'openai-good.json'), join(EXAMPLES, 'anthropic-good.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no issues/);
  assert.match(r.stdout, /total:/);
});

test('bad example exits 1 by default (errors present)', () => {
  const r = run([join(EXAMPLES, 'bad-tools.json')]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /duplicate-name/);
  assert.match(r.stdout, /error\(s\)/);
});

test('--json prints a parseable report with totals', () => {
  const r = run(['--json', join(EXAMPLES, 'bad-tools.json')]);
  assert.equal(r.status, 1);
  const report = JSON.parse(r.stdout);
  assert.equal(report.files.length, 1);
  assert.equal(report.files[0].ok, false);
  assert.ok(report.summary.errorCount > 0);
  assert.ok(report.files[0].summary.tokenEstimate > 0);
  assert.ok(Array.isArray(report.files[0].issues));
});

test('--fail-on controls the exit threshold', () => {
  const file = tempJson(warningOnly);
  assert.equal(run([file]).status, 0); // warning only, default fail-on error
  assert.equal(run(['--fail-on', 'warning', file]).status, 1);
  assert.equal(run(['--fail-on=never', join(EXAMPLES, 'bad-tools.json')]).status, 0);
  assert.equal(run(['--fail-on', 'bogus', file]).status, 2);
});

test('--strict requires strict: true', () => {
  const r = run(['--strict', join(EXAMPLES, 'anthropic-good.json')]);
  // Anthropic shape has no strict flag to require; schema itself is strict-clean.
  assert.equal(r.status, 0, r.stdout);
  const loose = tempJson([{
    type: 'function',
    function: {
      name: 'search_orders',
      description: 'Search customer orders by status for the support team.',
      parameters: { type: 'object', properties: {} },
    },
  }]);
  const r2 = run(['--strict', loose]);
  assert.equal(r2.status, 1);
  assert.match(r2.stdout, /strict-not-enabled/);
  assert.match(r2.stdout, /strict-additional-properties/);
});

test('--disable and --profile and token budgets', () => {
  const file = tempJson(warningOnly);
  const disabled = run(['--fail-on', 'warning', '--disable', 'ambiguous-name', file]);
  assert.equal(disabled.status, 0, disabled.stdout);

  const profile = run(['--profile', 'openai', join(EXAMPLES, 'anthropic-good.json')]);
  assert.match(profile.stdout, /format-mismatch/);

  const budget = run(['--max-tool-tokens', '5', join(EXAMPLES, 'openai-good.json')]);
  assert.match(budget.stdout, /token-budget-tool/);

  assert.equal(run(['--disable', 'not-a-rule', file]).status, 2);
  assert.equal(run(['--max-tool-tokens', 'abc', file]).status, 2);
});

test('stdin via - and via pipe with no file', () => {
  const input = JSON.stringify(warningOnly);
  const dash = run(['--json', '-'], input);
  assert.equal(dash.status, 0);
  assert.equal(JSON.parse(dash.stdout).files[0].source, '<stdin>');

  const piped = run(['--json'], input);
  assert.equal(piped.status, 0);
  assert.equal(JSON.parse(piped.stdout).summary.toolCount, 1);
});

test('usage, IO, and parse errors exit 2', () => {
  assert.equal(run(['--nope']).status, 2);
  assert.equal(run(['/definitely/not/a/file.json']).status, 2);
  assert.equal(run([tempJson('{broken json')]).status, 2);
  assert.equal(run(['--profile']).status, 2);
});

test('--help, --version, --list-rules', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Exit codes/);
  assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+\n$/);
  const rules = run(['--list-rules']);
  assert.equal(rules.status, 0);
  assert.match(rules.stdout, /bidi-mixed-direction/);
  assert.match(rules.stdout, /strict-required-missing/);
});
