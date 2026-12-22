import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import {
  lintTools, lintTool, normalizeTool, estimateTokens, formatReport, RULES,
} from '../src/index.js';

const rules = (result) => result.issues.map((i) => i.ruleId);
const has = (result, id) => rules(result).includes(id);

function openAiTool(overrides = {}) {
  return {
    type: 'function',
    function: {
      name: 'search_orders',
      description: 'Search customer orders by status. Use when the user asks about past orders.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['status'],
        properties: {
          status: {
            type: 'string',
            enum: ['pending', 'paid'],
            description: 'Order status to filter by.',
          },
        },
      },
      ...overrides,
    },
  };
}

function anthropicTool(overrides = {}) {
  return {
    name: 'lookup_order_status',
    description: 'Look up one order by id and return its shipping status and delivery estimate.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['order_id'],
      properties: {
        order_id: {
          type: 'string', pattern: '^ORD-[0-9]{6}$', maxLength: 16,
          description: 'Order identifier, for example ORD-123456.',
        },
      },
    },
    ...overrides,
  };
}

test('clean OpenAI Chat tool passes with no issues', () => {
  const result = lintTool(openAiTool());
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.tools[0].format, 'openai-chat');
  assert.ok(result.summary.tokenEstimate > 0);
});

test('clean Anthropic tool passes; formats can be mixed', () => {
  const result = lintTools([openAiTool(), anthropicTool()]);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.tools.map((t) => t.format), ['openai-chat', 'anthropic']);
});

test('OpenAI Responses and legacy shapes are recognised', () => {
  const responses = {
    type: 'function', name: 'get_weather_forecast', strict: true,
    description: 'Get the daily weather forecast for a city for the next few days.',
    parameters: { type: 'object', additionalProperties: false, required: [], properties: {} },
  };
  const legacy = {
    name: 'send_email_message',
    description: 'Send an email message to one recipient with a subject and body.',
    parameters: { type: 'object', additionalProperties: false, required: [], properties: {} },
  };
  const result = lintTools([responses, legacy]);
  assert.deepEqual(result.tools.map((t) => t.format), ['openai-responses', 'openai-legacy']);
  assert.deepEqual(result.issues, []);
});

test('input forms: single tool, { tools }, JSON string', () => {
  assert.equal(lintTools(openAiTool()).summary.toolCount, 1);
  assert.equal(lintTools({ tools: [openAiTool(), anthropicTool()] }).summary.toolCount, 2);
  assert.equal(lintTools(JSON.stringify([openAiTool()])).summary.toolCount, 1);
  assert.throws(() => lintTools(42), TypeError);
  assert.throws(() => lintTools('{not json'), TypeError);
  assert.throws(() => lintTools(null), TypeError);
});

test('normalizeTool exposes name/description/parameters/strict', () => {
  const n = normalizeTool(openAiTool({ strict: true }), 3);
  assert.equal(n.index, 3);
  assert.equal(n.name, 'search_orders');
  assert.equal(n.strict, true);
  assert.equal(n.parameters.type, 'object');
  assert.equal(normalizeTool('nope').format, 'invalid');
});

test('missing/invalid/long/ambiguous names', () => {
  assert.ok(has(lintTool(openAiTool({ name: '' })), 'missing-name'));
  assert.ok(has(lintTool(openAiTool({ name: 'search orders!' })), 'invalid-name'));
  assert.ok(has(lintTool(openAiTool({ name: 'ابحث_عن_الطلبات' })), 'invalid-name'));
  assert.ok(has(lintTool(openAiTool({ name: 'a'.repeat(65) })), 'name-too-long'));
  for (const name of ['get_data', 'handle', 'tool1', 'process_items', 'do_thing']) {
    assert.ok(has(lintTool(openAiTool({ name })), 'ambiguous-name'), name);
  }
  assert.ok(!has(lintTool(openAiTool({ name: 'search_orders' })), 'ambiguous-name'));
});

test('duplicate and similar names across the set', () => {
  const dup = lintTools([openAiTool(), openAiTool()]);
  assert.ok(has(dup, 'duplicate-name'));
  assert.equal(dup.ok, false);

  const similar = lintTools([
    openAiTool({ name: 'search_order' }),
    openAiTool({ name: 'search_orders' }),
    openAiTool({ name: 'searchOrders' }),
    openAiTool({ name: 'refund_payment' }),
  ]);
  assert.equal(similar.issues.filter((i) => i.ruleId === 'similar-name').length >= 2, true);
  assert.ok(!similar.issues.some(
    (i) => i.ruleId === 'similar-name' && i.message.includes('refund_payment'),
  ));
});

test('description checks: missing, short, long, vague, tautological, secret', () => {
  assert.ok(has(lintTool(openAiTool({ description: '' })), 'missing-description'));
  assert.ok(has(lintTool(openAiTool({ description: 'Searches orders.' })), 'description-too-short'));
  assert.ok(has(lintTool(openAiTool({ description: 'x'.repeat(2000) })), 'description-too-long'));
  assert.ok(has(
    lintTool(openAiTool({ description: 'Handles data and various things for the user account.' })),
    'vague-description',
  ));
  assert.ok(has(
    lintTool(openAiTool({ name: 'search_orders', description: 'Search orders' })),
    'tautological-description',
  ));
  const secret = lintTool(openAiTool({
    description: 'Call the API with key sk-1234567890abcdefghij to search orders.',
  }));
  assert.ok(has(secret, 'secret-in-description'));
  assert.equal(secret.ok, false);
});

test('missing parameters and non-object parameters', () => {
  const noParams = openAiTool();
  delete noParams.function.parameters;
  assert.ok(has(lintTool(noParams), 'missing-parameters'));

  const stringParams = openAiTool({ parameters: { type: 'string' } });
  assert.ok(has(lintTool(stringParams), 'parameters-not-object'));

  const noSchema = anthropicTool();
  delete noSchema.input_schema;
  // Without input_schema it reads as a legacy tool with no parameters.
  assert.ok(has(lintTool(noSchema), 'missing-parameters'));
});

test('strict mode: additionalProperties, required, unsupported keywords', () => {
  const loose = openAiTool({
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', maxLength: 20, description: 'Order status to filter by.' },
        note: { type: 'string', maxLength: 200, description: 'Optional note filter text.' },
      },
    },
  });
  const result = lintTool(loose);
  assert.ok(has(result, 'strict-additional-properties'));
  assert.equal(
    result.issues.filter((i) => i.ruleId === 'strict-required-missing').length, 2,
  );

  const oneOf = openAiTool({
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false, required: ['choice'],
      properties: {
        choice: {
          description: 'Either a city name or a postal code value.',
          oneOf: [
            { type: 'string', maxLength: 50 },
            { type: 'integer', minimum: 0, maximum: 99999 },
          ],
        },
      },
    },
  });
  assert.ok(has(lintTool(oneOf), 'strict-unsupported-keyword'));
  // The same schema without strict is not a strict-mode error.
  const relaxed = structuredClone(oneOf);
  delete relaxed.function.strict;
  assert.ok(!has(lintTool(relaxed), 'strict-unsupported-keyword'));

  // --strict equivalent: require strict: true on OpenAI tools.
  assert.ok(has(lintTool(openAiTool(), { strictMode: true }), 'strict-not-enabled'));
  assert.ok(!has(lintTool(openAiTool({ strict: true }), { strictMode: true }), 'strict-not-enabled'));
});

test('strict rules apply to nested objects too', () => {
  const nested = openAiTool({
    strict: true,
    parameters: {
      type: 'object', additionalProperties: false, required: ['filter'],
      properties: {
        filter: {
          type: 'object', description: 'Nested filter object for the search.',
          properties: {
            city: { type: 'string', maxLength: 50, description: 'City to filter orders by.' },
          },
        },
      },
    },
  });
  const result = lintTool(nested);
  assert.ok(result.issues.some(
    (i) => i.ruleId === 'strict-additional-properties' && i.path.includes('filter'),
  ));
  assert.ok(result.issues.some(
    (i) => i.ruleId === 'strict-required-missing' && i.path.endsWith('filter.properties.city'),
  ));
});

test('additionalProperties missing/open outside strict mode', () => {
  const missing = anthropicTool({
    input_schema: {
      type: 'object', required: ['order_id'],
      properties: {
        order_id: { type: 'string', maxLength: 16, description: 'Order identifier value.' },
      },
    },
  });
  assert.ok(has(lintTool(missing), 'additional-properties-missing'));

  const open = structuredClone(missing);
  open.input_schema.additionalProperties = true;
  assert.ok(has(lintTool(open), 'additional-properties-open'));

  const invalid = structuredClone(missing);
  invalid.input_schema.additionalProperties = 'nope';
  assert.ok(has(lintTool(invalid), 'invalid-additional-properties'));
});

test('required validation', () => {
  const base = () => anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: {
        order_id: { type: 'string', maxLength: 16, description: 'Order identifier value.' },
      },
    },
  });
  const unknown = base();
  unknown.input_schema.required = ['order_id', 'ghost'];
  assert.ok(has(lintTool(unknown), 'required-unknown-property'));

  const dup = base();
  dup.input_schema.required = ['order_id', 'order_id'];
  assert.ok(has(lintTool(dup), 'required-duplicate'));

  const notArray = base();
  notArray.input_schema.required = 'order_id';
  assert.ok(has(lintTool(notArray), 'required-not-array'));

  assert.ok(has(lintTool(base()), 'no-required-properties'));
});

test('property quality: missing description, ambiguous name, boolean, sensitive', () => {
  const tool = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false,
      required: ['data', 'verbose', 'api_key'],
      properties: {
        data: { type: 'string', maxLength: 100 },
        verbose: { type: 'boolean', description: 'Whether to return the long form output.' },
        api_key: { type: 'string', maxLength: 100, description: 'Key supplied by the model.' },
      },
    },
  });
  const result = lintTool(tool);
  assert.ok(has(result, 'property-missing-description'));
  assert.ok(has(result, 'ambiguous-property'));
  assert.ok(has(result, 'ambiguous-boolean'));
  assert.ok(has(result, 'sensitive-parameter'));
});

test('unbounded strings and arrays; bounded variants pass', () => {
  const tool = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['query', 'tags'],
      properties: {
        query: { type: 'string', description: 'Free-text search query from the user.' },
        tags: {
          type: 'array', description: 'Tags to attach to the saved search.',
          items: { type: 'string', maxLength: 30 },
        },
      },
    },
  });
  const result = lintTool(tool);
  assert.ok(has(result, 'unbounded-string'));
  assert.ok(has(result, 'unbounded-array'));

  const bounded = structuredClone(tool);
  bounded.input_schema.properties.query.maxLength = 200;
  bounded.input_schema.properties.tags.maxItems = 10;
  assert.deepEqual(lintTool(bounded).issues, []);

  // format / enum / pattern count as bounds for strings.
  for (const extra of [{ format: 'date-time' }, { enum: ['a', 'b'] }, { pattern: '^[a-z]+$' }]) {
    const t = structuredClone(tool);
    Object.assign(t.input_schema.properties.query, extra);
    t.input_schema.properties.tags.maxItems = 5;
    assert.ok(!has(lintTool(t), 'unbounded-string'), JSON.stringify(extra));
  }
});

test('array without items is an error', () => {
  const tool = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['tags'],
      properties: {
        tags: { type: 'array', maxItems: 5, description: 'Tags to attach to the search.' },
      },
    },
  });
  assert.ok(has(lintTool(tool), 'array-missing-items'));
});

test('enum and default mismatches', () => {
  const mk = (prop) => anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['mode'],
      properties: { mode: { description: 'Processing mode for this request.', ...prop } },
    },
  });
  assert.ok(has(lintTool(mk({ type: 'string', enum: [] })), 'enum-empty'));
  assert.ok(has(lintTool(mk({ type: 'string', enum: ['a', 'a'] })), 'enum-duplicate'));
  assert.ok(has(lintTool(mk({ type: 'string', enum: ['a', 1] })), 'enum-type-mismatch'));
  assert.ok(has(lintTool(mk({ enum: ['a', 1] })), 'enum-mixed-types'));
  assert.ok(has(lintTool(mk({ type: 'integer', default: 'three' })), 'default-type-mismatch'));
  assert.ok(has(
    lintTool(mk({ type: 'string', enum: ['fast', 'slow'], default: 'medium' })),
    'default-not-in-enum',
  ));
  assert.ok(has(
    lintTool(mk({ type: 'integer', minimum: 1, maximum: 10, default: 99 })),
    'default-out-of-range',
  ));
  assert.ok(has(
    lintTool(mk({ type: 'string', maxLength: 3, default: 'toolong' })),
    'default-out-of-range',
  ));
  assert.ok(has(
    lintTool(mk({ type: 'string', pattern: '^[a-z]+$', default: 'ABC123' })),
    'default-out-of-range',
  ));
  assert.ok(has(lintTool(mk({ type: 'string', const: 7 })), 'const-type-mismatch'));
  const big = mk({ type: 'string', enum: Array.from({ length: 101 }, (_, i) => `v${i}`) });
  assert.ok(has(lintTool(big), 'enum-too-large'));
  // A consistent enum + default is clean.
  assert.deepEqual(
    lintTool(mk({ type: 'string', enum: ['fast', 'slow'], default: 'fast' })).issues, [],
  );
});

test('range, pattern, and format checks', () => {
  const mk = (prop) => anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['value_field'],
      properties: { value_field: { description: 'A bounded value for the request.', ...prop } },
    },
  });
  assert.ok(has(lintTool(mk({ type: 'integer', minimum: 10, maximum: 1 })), 'range-inverted'));
  assert.ok(has(lintTool(mk({ type: 'string', minLength: 9, maxLength: 2 })), 'range-inverted'));
  assert.ok(has(lintTool(mk({ type: 'string', pattern: '([' })), 'invalid-pattern'));
  assert.ok(has(lintTool(mk({ type: 'string', pattern: '^(a+)+$' })), 'unsafe-pattern'));
  assert.ok(has(lintTool(mk({ type: 'string', format: 'made-up-format' })), 'unknown-format'));
  assert.ok(has(lintTool(mk({ type: 'strnig' })), 'invalid-type'));
  assert.ok(has(lintTool(mk({ description: 'No type declared for this field at all.' })), 'missing-type'));
});

test('composition and $ref handling', () => {
  const mk = (prop, extra = {}) => anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['choice'],
      properties: { choice: { description: 'A choice value for the request.', ...prop } },
      ...extra,
    },
  });
  assert.ok(has(lintTool(mk({ anyOf: [] })), 'composition-empty'));
  assert.ok(has(lintTool(mk({ anyOf: [{ type: 'string', maxLength: 5 }] })), 'composition-single'));
  assert.ok(has(lintTool(mk({ $ref: '#/$defs/missing' })), 'unresolved-ref'));
  assert.ok(has(lintTool(mk({ $ref: 'https://example.com/schema.json' })), 'external-ref'));
  const resolved = mk(
    { $ref: '#/$defs/city' },
    { $defs: { city: { type: 'string', maxLength: 50, description: 'A city name value.' } } },
  );
  assert.deepEqual(lintTool(resolved).issues, []);
});

test('Arabic BiDi description checks', () => {
  const mixed = anthropicTool({
    description: 'ابحث عن الطلبات باستخدام order_id ثم أعد النتائج مرتبة من الأحدث إلى الأقدم دائماً',
  });
  assert.ok(has(lintTool(mixed), 'bidi-mixed-direction'));

  const isolated = anthropicTool({
    description: 'ابحث عن الطلبات باستخدام \u2066order_id\u2069 ثم أعد النتائج مرتبة من الأحدث إلى الأقدم دائماً',
  });
  assert.ok(!has(lintTool(isolated), 'bidi-mixed-direction'));

  const pureArabic = anthropicTool({
    description: 'ابحث عن الطلبات برقمها ثم أعد النتائج مرتبة من الأحدث إلى الأقدم دائماً',
  });
  assert.ok(!has(lintTool(pureArabic), 'bidi-mixed-direction'));

  const override = anthropicTool({
    description: 'Look up the order status \u202Efor the customer account quickly.',
  });
  const overrideResult = lintTool(override);
  assert.ok(has(overrideResult, 'bidi-override'));
  assert.equal(overrideResult.ok, false);

  const unbalanced = anthropicTool({
    description: 'ابحث عن الطلبات باستخدام \u2066order_id ثم أعد النتائج مرتبة من الأحدث',
  });
  assert.ok(has(lintTool(unbalanced), 'bidi-unbalanced-isolate'));

  const invisible = anthropicTool({
    description: 'Look up the order\u200B status for the customer account quickly.',
  });
  assert.ok(has(lintTool(invisible), 'invisible-character'));

  // Property descriptions are checked too.
  const propMixed = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['order_id'],
      properties: {
        order_id: {
          type: 'string', maxLength: 16,
          description: 'رقم الطلب بصيغة ORD متبوعاً بستة أرقام كاملة',
        },
      },
    },
  });
  assert.ok(has(lintTool(propMixed), 'bidi-mixed-direction'));
});

test('token estimates and budgets', () => {
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('hello world, this is a test') >= 5);
  assert.ok(estimateTokens('مرحبا بالعالم') > 0);
  assert.ok(estimateTokens({ a: 'hello world' }) > estimateTokens('hello world'));

  const result = lintTools([openAiTool(), anthropicTool()], { maxToolTokens: 10 });
  assert.equal(
    result.issues.filter((i) => i.ruleId === 'token-budget-tool').length, 2,
  );
  assert.equal(result.summary.perTool.length, 2);
  assert.equal(
    result.summary.tokenEstimate,
    result.summary.perTool.reduce((n, t) => n + t.tokenEstimate, 0),
  );

  const total = lintTools([openAiTool()], { maxTotalTokens: 10 });
  assert.ok(has(total, 'token-budget-total'));
  assert.ok(!has(lintTools([openAiTool()]), 'token-budget-total'));
});

test('profile mismatch warnings', () => {
  assert.ok(has(lintTool(anthropicTool(), { profile: 'openai' }), 'format-mismatch'));
  assert.ok(has(lintTool(openAiTool(), { profile: 'anthropic' }), 'format-mismatch'));
  assert.ok(!has(lintTool(anthropicTool(), { profile: 'both' }), 'format-mismatch'));
});

test('disabled rules and severity overrides', () => {
  const tool = openAiTool({ name: 'get_data' });
  assert.ok(has(lintTool(tool), 'ambiguous-name'));
  assert.ok(!has(lintTool(tool, { disabledRules: ['ambiguous-name'] }), 'ambiguous-name'));

  const promoted = lintTool(tool, { severityOverrides: { 'ambiguous-name': 'error' } });
  assert.equal(promoted.ok, false);
  assert.equal(
    promoted.issues.find((i) => i.ruleId === 'ambiguous-name').severity, 'error',
  );

  assert.throws(() => lintTool(tool, { disabledRules: ['nope'] }), TypeError);
  assert.throws(() => lintTool(tool, { severityOverrides: { 'ambiguous-name': 'fatal' } }), TypeError);
  assert.throws(() => lintTool(tool, { profile: 'gemini' }), TypeError);
  assert.throws(() => lintTool(tool, { maxToolTokens: -1 }), TypeError);
});

test('deep schemas, many properties, many tools', () => {
  let deep = { type: 'string', maxLength: 10, description: 'Leaf value at the bottom.' };
  for (let i = 0; i < 10; i++) {
    deep = {
      type: 'object', additionalProperties: false, required: ['child'],
      description: 'A nested wrapper object for the value.',
      properties: { child: deep },
    };
  }
  const deepTool = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['root'],
      properties: { root: deep },
    },
  });
  assert.ok(has(lintTool(deepTool), 'schema-too-deep'));

  const manyProps = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false,
      required: Array.from({ length: 51 }, (_, i) => `field_${i}`),
      properties: Object.fromEntries(
        Array.from({ length: 51 }, (_, i) => [
          `field_${i}`,
          { type: 'string', maxLength: 10, description: `Field number ${i} of the form.` },
        ]),
      ),
    },
  });
  assert.ok(has(lintTool(manyProps), 'too-many-properties'));

  const manyTools = Array.from({ length: 129 }, (_, i) => openAiTool({ name: `search_orders_${i}` }));
  assert.ok(has(lintTools(manyTools), 'too-many-tools'));
});

test('circular JS schema objects do not hang or crash', () => {
  const schema = {
    type: 'object', additionalProperties: false, required: ['self_ref'],
    properties: {},
  };
  schema.properties.self_ref = schema;
  const tool = anthropicTool({ input_schema: schema });
  const result = lintTool(tool);
  assert.ok(has(result, 'circular-schema'));
});

test('invalid tool entries and boolean schemas', () => {
  const result = lintTools([42, openAiTool()]);
  assert.ok(has(result, 'invalid-tool'));
  assert.equal(result.summary.toolCount, 2);

  const anything = anthropicTool({
    input_schema: {
      type: 'object', additionalProperties: false, required: ['payload'],
      properties: { payload: true },
    },
  });
  assert.ok(has(lintTool(anything), 'schema-anything'));
});

test('summary counts, byRule, and formatReport', () => {
  const result = lintTools([openAiTool({ name: 'get_data' }), anthropicTool()]);
  assert.equal(
    result.summary.errorCount + result.summary.warningCount + result.summary.infoCount,
    result.issues.length,
  );
  assert.equal(result.summary.byRule['ambiguous-name'], 1);
  const text = formatReport(result, { source: 'tools.json' });
  assert.match(text, /tools\.json/);
  assert.match(text, /ambiguous-name/);
  assert.match(formatReport(lintTool(openAiTool())), /no issues/);
});

test('every issue ruleId exists in RULES with a valid severity', () => {
  const bad = JSON.parse(
    readFileSync(new URL('../examples/bad-tools.json', import.meta.url), 'utf8'),
  );
  const result = lintTools(bad, { strictMode: true });
  assert.ok(result.issues.length > 10);
  for (const issue of result.issues) {
    assert.ok(Object.hasOwn(RULES, issue.ruleId), issue.ruleId);
    assert.ok(['error', 'warning', 'info'].includes(issue.severity));
    assert.equal(typeof issue.message, 'string');
    assert.equal(typeof issue.path, 'string');
  }
});

test('bundled good examples lint clean, bad example does not', async () => {
  const load = async (name) =>
    JSON.parse(await readFile(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
  assert.deepEqual(lintTools(await load('openai-good.json'), { strictMode: true }).issues, []);
  assert.deepEqual(lintTools(await load('anthropic-good.json')).issues, []);
  const bad = lintTools(await load('bad-tools.json'));
  assert.equal(bad.ok, false);
  for (const id of ['duplicate-name', 'similar-name', 'ambiguous-name',
    'unbounded-string', 'unbounded-array', 'enum-type-mismatch',
    'default-not-in-enum', 'bidi-mixed-direction']) {
    assert.ok(has(bad, id), id);
  }
});
