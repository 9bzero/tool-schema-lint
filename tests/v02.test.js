import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintTools, validateArguments, normalizeTool } from '../src/index.js';

const gemini = { functionDeclarations: [{
  name: 'search_orders',
  description: 'Search customer orders by status and return matching order summaries.',
  parameters: { type: 'OBJECT', properties: {
    status: { type: 'STRING', description: 'Order status filter value.', enum: ['open', 'closed'] },
  }, required: ['status'] },
}]};
const mcp = {
  name: 'search_orders',
  description: 'Search customer orders by status and return matching summaries.',
  inputSchema: { type: 'object', properties: {
    status: { type: 'string', description: 'Order status filter value.', maxLength: 20 },
  }, required: ['status'], additionalProperties: false },
};

test('gemini functionDeclarations wrapper and OBJECT types are recognised', () => {
  const r = lintTools(gemini, { profile: 'gemini' });
  assert.equal(r.tools[0].format, 'gemini');
  assert.ok(!r.issues.some((i) => i.ruleId === 'invalid-type'));
  assert.ok(!r.issues.some((i) => i.ruleId === 'format-mismatch'));
  assert.equal(lintTools([{ functionDeclarations: gemini.functionDeclarations }]).tools[0].format, 'gemini');
  assert.equal(normalizeTool({ name: 'x', parametersJsonSchema: { type: 'object' } }).format, 'gemini');
});

test('mcp inputSchema is its own format, not anthropic', () => {
  assert.equal(lintTools(mcp, { profile: 'mcp' }).tools[0].format, 'mcp');
  assert.deepEqual(lintTools(mcp).issues, []);
  assert.ok(lintTools(mcp, { profile: 'openai' }).issues.some((i) => i.ruleId === 'format-mismatch'));
});

test('validateArguments: path-precise, no coercion', () => {
  assert.deepEqual(validateArguments(mcp, { status: 'open' }), { ok: true, issues: [] });
  const bad = validateArguments(mcp, { status: 42, extra: 1 });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.issues.map((i) => i.path), ['arguments.status', 'arguments.extra']);
  assert.equal(validateArguments(mcp, {}).issues[0].code, 'required');
  assert.equal(validateArguments(gemini.functionDeclarations[0], { status: 'open' }).ok, true);
  assert.equal(validateArguments(gemini.functionDeclarations[0], { status: 'pending' }).issues[0].code, 'enum');
});

test('validateArguments: nested, nullable, anyOf, $ref', () => {
  const schema = { type: 'object', $defs: { id: { type: 'string', pattern: '^ORD-' } },
    properties: {
      note: { type: ['string', 'null'], maxLength: 5 },
      items: { type: 'array', maxItems: 2, items: { $ref: '#/$defs/id' } },
      mode: { anyOf: [{ const: 'auto' }, { type: 'integer', minimum: 1 }] },
    }, required: ['items'], additionalProperties: false };
  assert.equal(validateArguments(schema, { note: null, items: ['ORD-1'], mode: 'auto' }).ok, true);
  const bad = validateArguments(schema, { items: ['x', 'ORD-2', 'ORD-3'], mode: 0 });
  assert.deepEqual(new Set(bad.issues.map((i) => i.code)), new Set(['pattern', 'max-items', 'any-of']));
});
