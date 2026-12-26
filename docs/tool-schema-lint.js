// tool-schema-lint — lint LLM agent tool / function definitions locally.
//
// Accepts OpenAI Chat Completions tools ({ type: "function", function: {...} }),
// OpenAI Responses tools ({ type: "function", name, parameters, strict }),
// legacy OpenAI functions ({ name, description, parameters }), Anthropic
// tools ({ name, description, input_schema }), MCP tools
// ({ name, description, inputSchema }), and Gemini function declarations
// ({ name, description, parameters } with OBJECT-style types, or
// parametersJsonSchema), including { functionDeclarations: [...] }. No network, no dependencies:
// the definitions you are about to send to a model are checked on your machine,
// before they cost tokens or get rejected by a provider's strict mode.
//
// This is a linter, not a JSON Schema validator and not a provider client.
// Rules encode widely documented provider constraints (name charset/length,
// strict-mode schema subset, additionalProperties: false, every property
// required under strict mode) plus opinionated quality checks (descriptions a
// model can actually route on, bounded strings/arrays, unambiguous names).
// Anything opinionated can be disabled or re-severitised per rule.

const VALID_TYPES = new Set([
  'string', 'number', 'integer', 'boolean', 'object', 'array', 'null',
]);

const KNOWN_FORMATS = new Set([
  'date-time', 'date', 'time', 'duration', 'email', 'idn-email', 'hostname',
  'idn-hostname', 'ipv4', 'ipv6', 'uuid', 'uri', 'uri-reference', 'iri',
  'iri-reference', 'uri-template', 'json-pointer', 'relative-json-pointer',
  'regex', 'byte', 'binary', 'password',
]);

// Keywords outside the JSON Schema subset providers accept in strict mode.
// Conservative list: constructs with no strict-mode equivalent, rather than
// every keyword a given provider happens not to support yet.
const STRICT_UNSUPPORTED = [
  'allOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentRequired',
  'dependentSchemas', 'unevaluatedProperties', 'unevaluatedItems',
  'patternProperties', 'propertyNames', 'contains', 'minContains',
  'maxContains', 'prefixItems',
];

const GENERIC_NAMES = new Set([
  'tool', 'function', 'func', 'fn', 'helper', 'util', 'utility', 'handler',
  'process', 'execute', 'run', 'do', 'handle', 'manage', 'action', 'task',
  'data', 'get_data', 'getdata', 'fetch_data', 'do_thing', 'do_stuff',
  'test', 'example', 'sample', 'misc', 'other', 'main', 'call', 'invoke',
]);

const AMBIGUOUS_NAME_RE =
  /^(get|fetch|load|do|handle|process|manage|run|execute|perform|update|create|delete|search|find|check)[_-]?(data|info|information|thing|things|stuff|item|items|object|objects|record|records|value|values|result|results)$/i;
const PLACEHOLDER_NAME_RE = /^(tool|function|func|fn|helper|util|test|example)\d*$/i;

const AMBIGUOUS_PROPERTIES = new Set([
  'data', 'value', 'input', 'output', 'arg', 'args', 'param', 'params',
  'thing', 'stuff', 'misc', 'other', 'x', 'y', 'foo', 'bar', 'temp', 'tmp',
  'flag', 'option', 'options', 'info',
]);

const SENSITIVE_PROPERTY_RE =
  /(^|[_-])(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key|credential)s?($|[_-])/i;

const SECRET_VALUE_RE =
  /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/;

const VAGUE_DESCRIPTION_RE =
  /\b(etc\.?|stuff|things?|various|miscellaneous|does (?:stuff|things)|handles? (?:data|stuff|things)|some (?:data|information))\b|إلخ|أشياء مختلفة|بيانات مختلفة/iu;

const ARABIC_RE = /\p{Script=Arabic}/u;
const LATIN_WORD_RE = /[A-Za-z]{2,}/;
const BIDI_OVERRIDE_RE = /[\u202A-\u202E]/;
const BIDI_ISOLATE_OPEN_RE = /[\u2066-\u2068]/g;
const BIDI_ISOLATE_CLOSE_RE = /\u2069/g;
const BIDI_MARK_RE = /[\u200E\u200F\u2066-\u2069]/;
const INVISIBLE_RE = /[\u200B\u2060\uFEFF]/;

export const RULES = Object.freeze({
  'invalid-input': { severity: 'error', description: 'Input is not a tool, a tool array, or { tools: [...] }.' },
  'invalid-tool': { severity: 'error', description: 'A tool entry is not an object.' },
  'format-mismatch': { severity: 'warning', description: 'Tool shape does not match the selected provider profile.' },
  'missing-name': { severity: 'error', description: 'Tool has no name.' },
  'invalid-name': { severity: 'error', description: 'Tool name uses characters providers reject (allowed: letters, digits, _ and -).' },
  'name-too-long': { severity: 'error', description: 'Tool name exceeds the provider length limit (64 characters).' },
  'ambiguous-name': { severity: 'warning', description: 'Tool name is generic (get_data, handle, tool1) — models route on names.' },
  'duplicate-name': { severity: 'error', description: 'Two tools share the exact same name.' },
  'similar-name': { severity: 'warning', description: 'Two tool names differ only by case, separators, plural, or a typo-sized edit.' },
  'missing-description': { severity: 'error', description: 'Tool has no description; the model cannot tell when to call it.' },
  'description-too-short': { severity: 'warning', description: 'Description is too short to route on.' },
  'description-too-long': { severity: 'warning', description: 'Description is long enough to waste tokens on every request.' },
  'tautological-description': { severity: 'warning', description: 'Description merely restates the tool name.' },
  'vague-description': { severity: 'warning', description: 'Description hedges with etc./stuff/various instead of saying what happens.' },
  'secret-in-description': { severity: 'error', description: 'Description appears to contain a live-looking API key or token.' },
  'missing-parameters': { severity: 'error', description: 'Tool has no parameters / input_schema schema.' },
  'parameters-not-object': { severity: 'error', description: 'Parameter schema is not an object schema (type: "object").' },
  'missing-properties': { severity: 'warning', description: 'Object schema declares no properties.' },
  'strict-not-enabled': { severity: 'warning', description: 'Strict mode was requested but this OpenAI tool does not set strict: true.' },
  'strict-additional-properties': { severity: 'error', description: 'Strict mode requires additionalProperties: false on every object.' },
  'strict-required-missing': { severity: 'error', description: 'Strict mode requires every property to be listed in required (use a nullable type for optional values).' },
  'strict-unsupported-keyword': { severity: 'error', description: 'Keyword is outside the schema subset accepted in strict mode.' },
  'additional-properties-missing': { severity: 'warning', description: 'Object schema does not set additionalProperties; the model may invent fields.' },
  'additional-properties-open': { severity: 'warning', description: 'additionalProperties: true invites invented fields.' },
  'invalid-additional-properties': { severity: 'error', description: 'additionalProperties is neither a boolean nor a schema.' },
  'required-not-array': { severity: 'error', description: 'required is not an array of property names.' },
  'required-duplicate': { severity: 'warning', description: 'required lists the same property twice.' },
  'required-unknown-property': { severity: 'error', description: 'required names a property that is not declared in properties.' },
  'no-required-properties': { severity: 'info', description: 'Object schema has properties but none are required.' },
  'property-missing-description': { severity: 'warning', description: 'A parameter has no description.' },
  'ambiguous-property': { severity: 'warning', description: 'Parameter name is generic (data, value, input, flag).' },
  'ambiguous-boolean': { severity: 'info', description: 'Boolean parameter name does not read as a yes/no question (is_, has_, can_, should_, include_…).' },
  'sensitive-parameter': { severity: 'warning', description: 'Parameter name suggests the model will be asked to supply a credential.' },
  'missing-type': { severity: 'warning', description: 'Schema declares no type, enum, const, $ref, or composition.' },
  'invalid-type': { severity: 'error', description: 'type is not a valid JSON Schema type (or repeats one).' },
  'invalid-schema': { severity: 'error', description: 'A schema node is not an object or boolean.' },
  'schema-anything': { severity: 'warning', description: 'Boolean schema true accepts anything.' },
  'schema-never': { severity: 'error', description: 'Boolean schema false accepts nothing.' },
  'circular-schema': { severity: 'error', description: 'Schema object graph contains a cycle (only possible from JS objects, not JSON).' },
  'schema-too-deep': { severity: 'warning', description: 'Schema nesting is deep enough to hurt model reliability.' },
  'too-many-properties': { severity: 'warning', description: 'Object schema declares very many properties.' },
  'unbounded-string': { severity: 'warning', description: 'String has no maxLength, enum, format, or pattern bound.' },
  'unbounded-array': { severity: 'warning', description: 'Array has no maxItems bound.' },
  'array-missing-items': { severity: 'error', description: 'Array schema does not declare items.' },
  'enum-empty': { severity: 'error', description: 'enum is empty or not an array.' },
  'enum-duplicate': { severity: 'warning', description: 'enum repeats a value.' },
  'enum-type-mismatch': { severity: 'error', description: 'An enum value does not match the declared type.' },
  'enum-mixed-types': { severity: 'warning', description: 'enum mixes value types without a matching type union.' },
  'enum-too-large': { severity: 'warning', description: 'enum has enough values to cost serious tokens on every request.' },
  'const-type-mismatch': { severity: 'error', description: 'const does not match the declared type.' },
  'default-type-mismatch': { severity: 'error', description: 'default does not match the declared type.' },
  'default-not-in-enum': { severity: 'error', description: 'default is not one of the enum values.' },
  'default-out-of-range': { severity: 'error', description: 'default violates minimum/maximum, length, item, or pattern bounds.' },
  'range-inverted': { severity: 'error', description: 'A minimum bound is greater than its maximum bound.' },
  'invalid-pattern': { severity: 'error', description: 'pattern is not a valid regular expression.' },
  'unsafe-pattern': { severity: 'warning', description: 'pattern has a nested-quantifier shape prone to catastrophic backtracking.' },
  'unknown-format': { severity: 'info', description: 'format is not a recognised JSON Schema format; providers may ignore it.' },
  'composition-empty': { severity: 'error', description: 'anyOf/oneOf/allOf is empty or not an array of schemas.' },
  'composition-single': { severity: 'info', description: 'anyOf/oneOf/allOf with a single branch adds tokens without meaning.' },
  'unresolved-ref': { severity: 'error', description: 'Local $ref does not resolve inside the parameter schema.' },
  'external-ref': { severity: 'warning', description: '$ref points outside the schema; providers generally cannot fetch it.' },
  'bidi-override': { severity: 'error', description: 'Description contains Unicode bidi override/embedding controls (U+202A–U+202E), which can spoof displayed text.' },
  'bidi-unbalanced-isolate': { severity: 'warning', description: 'Description opens a bidi isolate (U+2066–U+2068) without a matching PDI (U+2069), or vice versa.' },
  'bidi-mixed-direction': { severity: 'warning', description: 'Arabic description mixes Latin words, digits, or placeholders with no bidi isolate/mark; rendering order may scramble.' },
  'invisible-character': { severity: 'info', description: 'Description contains zero-width/invisible characters.' },
  'token-budget-tool': { severity: 'warning', description: 'One tool definition exceeds the per-tool token budget estimate.' },
  'token-budget-total': { severity: 'warning', description: 'All tool definitions together exceed the total token budget estimate.' },
  'too-many-tools': { severity: 'warning', description: 'Tool count is high enough to degrade routing and inflate every request.' },
});

export const DEFAULT_OPTIONS = Object.freeze({
  profile: 'auto', // 'auto' | 'openai' | 'anthropic' | 'gemini' | 'mcp' | 'both'
  strictMode: false, // require + enforce strict-mode rules for every tool
  minDescriptionLength: 20,
  maxDescriptionLength: 1024,
  maxNameLength: 64,
  maxDepth: 8,
  maxProperties: 50,
  maxEnumValues: 100,
  maxTools: 128,
  maxToolTokens: 1500,
  maxTotalTokens: null,
  disabledRules: [],
  severityOverrides: {},
});

const SEVERITIES = new Set(['error', 'warning', 'info']);
const PROFILES = new Set(['auto', 'openai', 'anthropic', 'gemini', 'mcp', 'both']);

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function typeName(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function resolveOptions(options) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) throw new TypeError('lintTools: options must be an object');
  const opts = { ...DEFAULT_OPTIONS, ...options };
  if (!PROFILES.has(opts.profile)) {
    throw new TypeError(`lintTools: profile must be one of ${[...PROFILES].join(', ')}`);
  }
  for (const key of ['minDescriptionLength', 'maxDescriptionLength', 'maxNameLength',
    'maxDepth', 'maxProperties', 'maxEnumValues', 'maxTools', 'maxToolTokens']) {
    if (!Number.isInteger(opts[key]) || opts[key] < 0) {
      throw new TypeError(`lintTools: ${key} must be a non-negative integer`);
    }
  }
  if (opts.maxTotalTokens !== null &&
      (!Number.isInteger(opts.maxTotalTokens) || opts.maxTotalTokens < 0)) {
    throw new TypeError('lintTools: maxTotalTokens must be null or a non-negative integer');
  }
  if (!Array.isArray(opts.disabledRules)) {
    throw new TypeError('lintTools: disabledRules must be an array of rule ids');
  }
  for (const id of opts.disabledRules) {
    if (!Object.hasOwn(RULES, id)) throw new TypeError(`lintTools: unknown rule id "${id}"`);
  }
  if (!isPlainObject(opts.severityOverrides)) {
    throw new TypeError('lintTools: severityOverrides must be an object');
  }
  for (const [id, sev] of Object.entries(opts.severityOverrides)) {
    if (!Object.hasOwn(RULES, id)) throw new TypeError(`lintTools: unknown rule id "${id}"`);
    if (!SEVERITIES.has(sev)) throw new TypeError(`lintTools: invalid severity "${sev}" for ${id}`);
  }
  opts.disabled = new Set(opts.disabledRules);
  return opts;
}

/**
 * Rough token estimate for a string, or for any JSON-serialisable value
 * (serialised first). Heuristic, not a model tokenizer: Latin words cost
 * ~4 chars/token, Arabic words ~3, digit runs ~3 digits/token, JSON
 * punctuation ~1 token per few characters. Good for budgets and for spotting
 * a bloated tool definition; verify against your model's tokenizer when a
 * hard limit matters.
 */
export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  const clean = text.replace(/[\u064B-\u065F\u0670\u0640]/g, ''); // harakat + tatweel
  let tokens = 0;
  const wordRe = /[\p{L}\p{M}\p{N}]+(?:[.'’-][\p{L}\p{N}]+)*/gu;
  let last = 0;
  for (const match of clean.matchAll(wordRe)) {
    tokens += countSymbols(clean.slice(last, match.index));
    last = match.index + match[0].length;
    const word = match[0];
    const chars = [...word.replace(/[.'’-]/g, '')].length;
    if (/^\p{Nd}+$/u.test(word)) {
      tokens += Math.max(1, Math.ceil(chars / 3));
    } else {
      let arabic = 0;
      let letters = 0;
      for (const ch of word) {
        if (/\p{L}/u.test(ch)) {
          letters += 1;
          if (ARABIC_RE.test(ch)) arabic += 1;
        }
      }
      const divisor = letters > 0 && arabic / letters > 0.5 ? 3 : 4;
      tokens += Math.max(1, Math.ceil(chars / divisor));
    }
  }
  tokens += countSymbols(clean.slice(last));
  return tokens;
}

function countSymbols(segment) {
  // JSON punctuation is real tokens in a tool definition, but several marks
  // merge; charging ~1 token per 3 symbol chars tracks serialised schemas
  // better than 1-per-char or free.
  const symbols = [...segment].filter((ch) => !/\s/u.test(ch)).length;
  return Math.ceil(symbols / 3);
}

/** Identify the provider shape of one tool definition. */
export function normalizeTool(tool, index = 0) {
  if (!isPlainObject(tool)) {
    return { index, format: 'invalid', name: null, description: null, parameters: null, strict: null, raw: tool };
  }
  if (tool.type === 'function' && isPlainObject(tool.function)) {
    const fn = tool.function;
    return {
      index, format: 'openai-chat', name: fn.name ?? null,
      description: fn.description ?? null, parameters: fn.parameters ?? null,
      strict: fn.strict ?? null, raw: tool,
    };
  }
  if ('inputSchema' in tool) {
    return {
      index, format: 'mcp', name: tool.name ?? null,
      description: tool.description ?? null,
      parameters: tool.inputSchema ?? null,
      strict: null, raw: tool,
    };
  }
  if (isPlainObject(tool.input_schema) || 'input_schema' in tool) {
    return {
      index, format: 'anthropic', name: tool.name ?? null,
      description: tool.description ?? null,
      parameters: tool.input_schema ?? null,
      strict: null, raw: tool,
    };
  }
  if ('parametersJsonSchema' in tool ||
      (isPlainObject(tool.parameters) && typeof tool.parameters.type === 'string' &&
       tool.parameters.type === tool.parameters.type.toUpperCase() &&
       VALID_TYPES.has(tool.parameters.type.toLowerCase()))) {
    return {
      index, format: 'gemini', name: tool.name ?? null,
      description: tool.description ?? null,
      parameters: tool.parametersJsonSchema ?? tool.parameters ?? null,
      strict: null, raw: tool,
    };
  }
  if (tool.type === 'function' && ('parameters' in tool || 'name' in tool)) {
    return {
      index, format: 'openai-responses', name: tool.name ?? null,
      description: tool.description ?? null, parameters: tool.parameters ?? null,
      strict: tool.strict ?? null, raw: tool,
    };
  }
  if ('parameters' in tool || 'name' in tool || 'description' in tool) {
    return {
      index, format: 'openai-legacy', name: tool.name ?? null,
      description: tool.description ?? null, parameters: tool.parameters ?? null,
      strict: tool.strict ?? null, raw: tool,
    };
  }
  return { index, format: 'unknown', name: null, description: null, parameters: null, strict: null, raw: tool };
}

function extractTools(input) {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new TypeError('lintTools: string input must be valid JSON');
    }
  }
  if (Array.isArray(value)) {
    // Gemini wraps declarations: [{ functionDeclarations: [...] }]
    if (value.length && value.every((v) => isPlainObject(v) && Array.isArray(v.functionDeclarations)))
      return value.flatMap((v) => v.functionDeclarations);
    return value;
  }
  if (isPlainObject(value) && Array.isArray(value.functionDeclarations))
    return value.functionDeclarations;
  if (isPlainObject(value) && Array.isArray(value.tools)) {
    if (value.tools.length && value.tools.every((v) => isPlainObject(v) && Array.isArray(v.functionDeclarations)))
      return value.tools.flatMap((v) => v.functionDeclarations);
    return value.tools;
  }
  if (isPlainObject(value)) return [value];
  throw new TypeError(
    `lintTools: expected a tool object, an array of tools, { tools: [...] }, or a JSON string; got ${typeName(value)}`,
  );
}

function makeReporter(opts, issues) {
  return (ruleId, tool, path, message, hint) => {
    if (opts.disabled.has(ruleId)) return;
    issues.push({
      ruleId,
      severity: opts.severityOverrides[ruleId] ?? RULES[ruleId].severity,
      toolIndex: tool ? tool.index : null,
      toolName: tool && typeof tool.name === 'string' ? tool.name : null,
      path,
      message,
      ...(hint ? { hint } : {}),
    });
  };
}

function checkDescriptionText(text, path, tool, report, opts, { kind = 'tool' } = {}) {
  const trimmed = text.trim();
  if (kind === 'tool' || kind === 'property') {
    if (trimmed.length < opts.minDescriptionLength) {
      report('description-too-short', tool, path,
        `Description is ${trimmed.length} characters (minimum ${opts.minDescriptionLength}): "${trimmed}"`,
        'Say when to call this, what it returns, and any limits — the model routes on this text.');
    }
  }
  if (trimmed.length > opts.maxDescriptionLength) {
    report('description-too-long', tool, path,
      `Description is ${trimmed.length} characters (over ${opts.maxDescriptionLength}); it is sent on every request.`,
      'Move detail into the parameter descriptions or trim examples.');
  }
  if (VAGUE_DESCRIPTION_RE.test(trimmed)) {
    report('vague-description', tool, path,
      'Description hedges (etc./stuff/various/…) instead of stating exactly what happens.');
  }
  if (SECRET_VALUE_RE.test(text)) {
    report('secret-in-description', tool, path,
      'Description appears to contain a live-looking API key or token.',
      'Remove the credential and rotate it; descriptions are sent to the provider on every request.');
  }
  if (BIDI_OVERRIDE_RE.test(text)) {
    report('bidi-override', tool, path,
      'Description contains bidi override/embedding controls (U+202A–U+202E).',
      'Remove them; they can make displayed text read differently from the underlying text.');
  }
  const opens = (text.match(BIDI_ISOLATE_OPEN_RE) || []).length;
  const closes = (text.match(BIDI_ISOLATE_CLOSE_RE) || []).length;
  if (opens !== closes) {
    report('bidi-unbalanced-isolate', tool, path,
      `Description has ${opens} bidi isolate opener(s) (U+2066–U+2068) and ${closes} PDI closer(s) (U+2069).`);
  }
  if (ARABIC_RE.test(text) && !BIDI_MARK_RE.test(text)) {
    const latin = LATIN_WORD_RE.test(text);
    const digitsOrPlaceholder = /\d/.test(text) || /\{[^}]+\}|%[sd]|https?:\/\//.test(text);
    if (latin || digitsOrPlaceholder) {
      report('bidi-mixed-direction', tool, path,
        'Arabic description mixes Latin words, digits, or placeholders with no bidi isolate/mark; rendered order may scramble.',
        'Wrap the embedded Latin/number run in U+2066…U+2069 (FSI…PDI), or add U+200F (RLM) after it.');
    }
  }
  if (INVISIBLE_RE.test(text)) {
    report('invisible-character', tool, path,
      'Description contains zero-width/invisible characters (U+200B, U+2060, or U+FEFF).');
  }
}

function valueMatchesType(value, type) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'object': return isPlainObject(value);
    case 'array': return Array.isArray(value);
    case 'null': return value === null;
    default: return false;
  }
}

function declaredTypes(schema) {
  // Gemini's Schema dialect spells types in upper case (OBJECT, STRING, …);
  // normalise so every downstream check sees JSON Schema spellings.
  const norm = (t) => (VALID_TYPES.has(t.toLowerCase()) ? t.toLowerCase() : t);
  if (typeof schema.type === 'string') return [norm(schema.type)];
  if (Array.isArray(schema.type)) return schema.type.filter((t) => typeof t === 'string').map(norm);
  return [];
}

function checkDefault(schema, path, tool, report) {
  if (!('default' in schema)) return;
  const value = schema.default;
  const types = declaredTypes(schema).filter((t) => VALID_TYPES.has(t));
  if (types.length && !types.some((t) => valueMatchesType(value, t))) {
    report('default-type-mismatch', tool, `${path}.default`,
      `default ${JSON.stringify(value)} does not match declared type ${types.join(' | ')}.`);
    return; // range checks against a wrongly-typed default are noise
  }
  if (Array.isArray(schema.enum) &&
      !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) {
    report('default-not-in-enum', tool, `${path}.default`,
      `default ${JSON.stringify(value)} is not one of the enum values.`);
  }
  const problems = [];
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) problems.push(`below minimum ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) problems.push(`above maximum ${schema.maximum}`);
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) problems.push(`not above exclusiveMinimum ${schema.exclusiveMinimum}`);
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) problems.push(`not below exclusiveMaximum ${schema.exclusiveMaximum}`);
  }
  if (typeof value === 'string') {
    const len = [...value].length;
    if (Number.isInteger(schema.minLength) && len < schema.minLength) problems.push(`shorter than minLength ${schema.minLength}`);
    if (Number.isInteger(schema.maxLength) && len > schema.maxLength) problems.push(`longer than maxLength ${schema.maxLength}`);
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) problems.push(`does not match pattern ${schema.pattern}`);
      } catch { /* invalid-pattern is reported separately */ }
    }
  }
  if (Array.isArray(value)) {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) problems.push(`fewer than minItems ${schema.minItems}`);
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) problems.push(`more than maxItems ${schema.maxItems}`);
  }
  if (problems.length) {
    report('default-out-of-range', tool, `${path}.default`,
      `default ${JSON.stringify(value)} is ${problems.join(' and ')}.`);
  }
}

function resolveLocalRef(ref, root) {
  // Only plain JSON Pointer fragments: #/$defs/name, #/definitions/name, …
  if (!ref.startsWith('#/')) return ref === '#' ? root : undefined;
  let node = root;
  for (const rawPart of ref.slice(2).split('/')) {
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~');
    let decoded;
    try { decoded = decodeURIComponent(part); } catch { decoded = part; }
    if (!isPlainObject(node) && !Array.isArray(node)) return undefined;
    if (!Object.hasOwn(node, decoded)) return undefined;
    node = node[decoded];
  }
  return node;
}

function walkSchema(schema, path, ctx, depth, ancestors) {
  const { tool, report, opts, strict, root } = ctx;

  if (typeof schema === 'boolean') {
    if (schema) report('schema-anything', tool, path, 'Boolean schema true accepts any value.');
    else report('schema-never', tool, path, 'Boolean schema false accepts no value.');
    return;
  }
  if (!isPlainObject(schema)) {
    report('invalid-schema', tool, path, `Schema must be an object or boolean, got ${typeName(schema)}.`);
    return;
  }
  if (ancestors.has(schema)) {
    report('circular-schema', tool, path, 'Schema object graph contains a cycle.');
    return;
  }
  if (depth > opts.maxDepth) {
    report('schema-too-deep', tool, path,
      `Schema nesting exceeds ${opts.maxDepth} levels at this point.`,
      'Flatten nested objects or split the tool; deep schemas are where models start inventing structure.');
    if (depth > opts.maxDepth + 10) return; // hard stop against pathological graphs
  }
  ancestors.add(schema);
  try {
    if (strict) {
      for (const keyword of STRICT_UNSUPPORTED) {
        if (keyword in schema) {
          report('strict-unsupported-keyword', tool, `${path}.${keyword}`,
            `"${keyword}" is outside the schema subset accepted in strict mode.`,
            keyword === 'oneOf'
              ? 'Use anyOf, which strict mode supports.'
              : 'Restructure with type/properties/anyOf/enum/$ref, or drop strict mode for this tool.');
        }
      }
    }

    if (typeof schema.description === 'string') {
      checkDescriptionText(schema.description, `${path}.description`, tool, report, opts,
        { kind: ctx.descriptionKind ?? 'schema' });
    } else if ('description' in schema) {
      report('invalid-schema', tool, `${path}.description`,
        `description must be a string, got ${typeName(schema.description)}.`);
    }

    // --- type -------------------------------------------------------------
    const types = declaredTypes(schema);
    if ('type' in schema) {
      const raw = Array.isArray(schema.type) ? schema.type : [schema.type];
      const seen = new Set();
      for (const t of raw) {
        if (typeof t !== 'string' || !VALID_TYPES.has(t.toLowerCase())) {
          report('invalid-type', tool, `${path}.type`,
            `type ${JSON.stringify(t)} is not a valid JSON Schema type.`);
        } else if (seen.has(t)) {
          report('invalid-type', tool, `${path}.type`, `type "${t}" is listed twice.`);
        }
        seen.add(t);
      }
      if (raw.length === 0) {
        report('invalid-type', tool, `${path}.type`, 'type array is empty.');
      }
    }
    const hasComposition = ['anyOf', 'oneOf', 'allOf'].some((k) => k in schema);
    if (!('type' in schema) && !('enum' in schema) && !('const' in schema) &&
        !('$ref' in schema) && !hasComposition && !('properties' in schema) &&
        !('items' in schema)) {
      report('missing-type', tool, path,
        'Schema declares no type, enum, const, $ref, or composition; the model must guess the value shape.');
    }

    // --- enum / const / default -------------------------------------------
    if ('enum' in schema) {
      if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
        report('enum-empty', tool, `${path}.enum`, 'enum must be a non-empty array.');
      } else {
        const seen = new Set();
        const valueTypes = new Set();
        for (const value of schema.enum) {
          const key = JSON.stringify(value);
          if (seen.has(key)) {
            report('enum-duplicate', tool, `${path}.enum`, `enum repeats ${key}.`);
          }
          seen.add(key);
          valueTypes.add(value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
          const validTypes = types.filter((t) => VALID_TYPES.has(t));
          if (validTypes.length && !validTypes.some((t) => valueMatchesType(value, t))) {
            report('enum-type-mismatch', tool, `${path}.enum`,
              `enum value ${key} does not match declared type ${validTypes.join(' | ')}.`);
          }
        }
        if (valueTypes.size > 1 && types.length <= 1) {
          report('enum-mixed-types', tool, `${path}.enum`,
            `enum mixes value types (${[...valueTypes].join(', ')}) without a matching type union.`);
        }
        if (schema.enum.length > opts.maxEnumValues) {
          report('enum-too-large', tool, `${path}.enum`,
            `enum has ${schema.enum.length} values (over ${opts.maxEnumValues}); every one is sent on every request.`,
            'Move the catalogue behind a lookup tool, or accept a free string and validate server-side.');
        }
      }
    }
    if ('const' in schema) {
      const validTypes = types.filter((t) => VALID_TYPES.has(t));
      if (validTypes.length && !validTypes.some((t) => valueMatchesType(schema.const, t))) {
        report('const-type-mismatch', tool, `${path}.const`,
          `const ${JSON.stringify(schema.const)} does not match declared type ${validTypes.join(' | ')}.`);
      }
    }
    checkDefault(schema, path, tool, report);

    // --- ranges -------------------------------------------------------------
    const rangePairs = [
      ['minimum', 'maximum'], ['exclusiveMinimum', 'exclusiveMaximum'],
      ['minLength', 'maxLength'], ['minItems', 'maxItems'],
      ['minProperties', 'maxProperties'],
    ];
    for (const [lo, hi] of rangePairs) {
      if (typeof schema[lo] === 'number' && typeof schema[hi] === 'number' && schema[lo] > schema[hi]) {
        report('range-inverted', tool, path, `${lo} (${schema[lo]}) is greater than ${hi} (${schema[hi]}).`);
      }
    }

    // --- strings ------------------------------------------------------------
    if (types.includes('string')) {
      if (!('maxLength' in schema) && !('enum' in schema) && !('const' in schema) &&
          !('format' in schema) && !('pattern' in schema)) {
        report('unbounded-string', tool, path,
          'String parameter has no maxLength, enum, format, or pattern bound.',
          'Add maxLength (and minLength where meaningful) so runaway or pasted-essay values fail fast.');
      }
      if (typeof schema.pattern === 'string') {
        try {
          new RegExp(schema.pattern, 'u');
        } catch (err) {
          report('invalid-pattern', tool, `${path}.pattern`,
            `pattern is not a valid regular expression: ${err.message}`);
        }
        if (/\([^)]*[+*][^)]*\)[+*]/.test(schema.pattern)) {
          report('unsafe-pattern', tool, `${path}.pattern`,
            'pattern has a nested quantifier (e.g. (a+)+), a classic catastrophic-backtracking shape.');
        }
      }
      if (typeof schema.format === 'string' && !KNOWN_FORMATS.has(schema.format)) {
        report('unknown-format', tool, `${path}.format`,
          `format "${schema.format}" is not a recognised JSON Schema format; providers may ignore it.`);
      }
    }

    // --- arrays -------------------------------------------------------------
    if (types.includes('array') || 'items' in schema) {
      if (types.includes('array') && !('maxItems' in schema)) {
        report('unbounded-array', tool, path,
          'Array parameter has no maxItems bound.',
          'Add maxItems so one call cannot request an unbounded batch.');
      }
      if (types.includes('array') && !('items' in schema) && !('prefixItems' in schema)) {
        report('array-missing-items', tool, path,
          'Array schema does not declare items; element shape is unspecified.');
      }
      if ('items' in schema) {
        walkSchema(schema.items, `${path}.items`, { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors);
      }
      if (Array.isArray(schema.prefixItems)) {
        schema.prefixItems.forEach((sub, i) =>
          walkSchema(sub, `${path}.prefixItems[${i}]`, { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors));
      }
    }

    // --- objects --------------------------------------------------------------
    if (types.includes('object') || 'properties' in schema) {
      const properties = isPlainObject(schema.properties) ? schema.properties : null;
      if ('properties' in schema && !properties) {
        report('invalid-schema', tool, `${path}.properties`,
          `properties must be an object, got ${typeName(schema.properties)}.`);
      }
      // An explicit properties: {} is a deliberate no-argument tool; only a
      // missing properties key (with no free-form value schema) is flagged.
      if (types.includes('object') && !properties && !('properties' in schema) &&
          !('additionalProperties' in schema && isPlainObject(schema.additionalProperties))) {
        report('missing-properties', tool, path,
          'Object schema declares no properties; the model has no fields to fill.');
      }
      if (properties && Object.keys(properties).length > opts.maxProperties) {
        report('too-many-properties', tool, `${path}.properties`,
          `Object schema declares ${Object.keys(properties).length} properties (over ${opts.maxProperties}).`,
          'Split the tool or group related fields; long flat schemas degrade argument accuracy.');
      }

      // additionalProperties
      if (!('additionalProperties' in schema)) {
        if (strict) {
          report('strict-additional-properties', tool, path,
            'Strict mode requires additionalProperties: false on every object schema.');
        } else {
          report('additional-properties-missing', tool, path,
            'Object schema does not set additionalProperties; the model may invent fields.',
            'Set additionalProperties: false unless free-form keys are the point of this parameter.');
        }
      } else if (schema.additionalProperties === true) {
        if (strict) {
          report('strict-additional-properties', tool, path,
            'Strict mode requires additionalProperties: false, not true.');
        } else {
          report('additional-properties-open', tool, `${path}.additionalProperties`,
            'additionalProperties: true invites invented fields.');
        }
      } else if (isPlainObject(schema.additionalProperties)) {
        if (strict) {
          report('strict-additional-properties', tool, path,
            'Strict mode requires additionalProperties: false, not a schema.');
        }
        walkSchema(schema.additionalProperties, `${path}.additionalProperties`,
          { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors);
      } else if (schema.additionalProperties !== false) {
        report('invalid-additional-properties', tool, `${path}.additionalProperties`,
          `additionalProperties must be a boolean or schema, got ${typeName(schema.additionalProperties)}.`);
      }

      // required
      let required = [];
      if ('required' in schema) {
        if (!Array.isArray(schema.required) ||
            schema.required.some((r) => typeof r !== 'string')) {
          report('required-not-array', tool, `${path}.required`,
            'required must be an array of property name strings.');
        } else {
          required = schema.required;
          const seen = new Set();
          for (const name of required) {
            if (seen.has(name)) {
              report('required-duplicate', tool, `${path}.required`,
                `required lists "${name}" twice.`);
            }
            seen.add(name);
            if (properties && !Object.hasOwn(properties, name)) {
              report('required-unknown-property', tool, `${path}.required`,
                `required names "${name}", which is not declared in properties.`);
            }
          }
        }
      }
      if (properties && Object.keys(properties).length > 0) {
        if (strict) {
          for (const name of Object.keys(properties)) {
            if (!required.includes(name)) {
              report('strict-required-missing', tool, `${path}.properties.${name}`,
                `Strict mode requires "${name}" to be listed in required.`,
                'Add it to required and make the type nullable (e.g. ["string", "null"]) if the value is optional.');
            }
          }
        } else if (required.length === 0 && depth === 0) {
          report('no-required-properties', tool, path,
            'Parameter object has properties but none are required; the model may call with no arguments.');
        }
      }

      if (properties) {
        for (const [name, sub] of Object.entries(properties)) {
          const propPath = `${path}.properties.${name}`;
          if (AMBIGUOUS_PROPERTIES.has(name.toLowerCase())) {
            report('ambiguous-property', tool, propPath,
              `Parameter name "${name}" does not say what the value is.`,
              'Name the thing itself (city, order_id, start_date), not its container.');
          }
          if (SENSITIVE_PROPERTY_RE.test(name)) {
            report('sensitive-parameter', tool, propPath,
              `Parameter "${name}" suggests the model will be asked to supply a credential.`,
              'Keep credentials server-side; let the tool use a stored secret instead of a model-supplied argument.');
          }
          if (isPlainObject(sub)) {
            if (declaredTypes(sub).includes('boolean') &&
                !/^(is|has|can|should|include|includes|enable|allow|use|with)[_-]?[A-Z_a-z]/.test(name) &&
                !/^(is|has|can|should)[A-Z]/.test(name)) {
              report('ambiguous-boolean', tool, propPath,
                `Boolean parameter "${name}" does not read as a yes/no question.`,
                'Rename to is_/has_/can_/should_/include_… so true/false is unambiguous.');
            }
            if (typeof sub.description !== 'string' || sub.description.trim() === '') {
              if (!('$ref' in sub)) {
                report('property-missing-description', tool, propPath,
                  `Parameter "${name}" has no description.`,
                  'State units, format, and an example where the name alone is not enough.');
              }
            }
          }
          walkSchema(sub, propPath, { ...ctx, descriptionKind: 'property' }, depth + 1, ancestors);
        }
      }
    }

    // --- composition ----------------------------------------------------------
    for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
      if (!(keyword in schema)) continue;
      const branches = schema[keyword];
      if (!Array.isArray(branches) || branches.length === 0) {
        report('composition-empty', tool, `${path}.${keyword}`,
          `${keyword} must be a non-empty array of schemas.`);
        continue;
      }
      if (branches.length === 1) {
        report('composition-single', tool, `${path}.${keyword}`,
          `${keyword} has a single branch; inline it and save the tokens.`);
      }
      branches.forEach((sub, i) =>
        walkSchema(sub, `${path}.${keyword}[${i}]`, { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors));
    }
    for (const keyword of ['not', 'if', 'then', 'else', 'contains', 'propertyNames']) {
      if (isPlainObject(schema[keyword]) || typeof schema[keyword] === 'boolean') {
        walkSchema(schema[keyword], `${path}.${keyword}`, { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors);
      }
    }

    // --- $ref / $defs -----------------------------------------------------------
    if ('$ref' in schema) {
      if (typeof schema.$ref !== 'string') {
        report('unresolved-ref', tool, `${path}.$ref`, '$ref must be a string.');
      } else if (schema.$ref.startsWith('#')) {
        if (resolveLocalRef(schema.$ref, root) === undefined) {
          report('unresolved-ref', tool, `${path}.$ref`,
            `$ref "${schema.$ref}" does not resolve inside the parameter schema.`);
        }
      } else {
        report('external-ref', tool, `${path}.$ref`,
          `$ref "${schema.$ref}" points outside the schema; providers generally cannot fetch it.`,
          'Inline the referenced schema or move it into $defs.');
      }
    }
    for (const keyword of ['$defs', 'definitions']) {
      if (isPlainObject(schema[keyword])) {
        for (const [name, sub] of Object.entries(schema[keyword])) {
          walkSchema(sub, `${path}.${keyword}.${name}`,
            { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors);
        }
      }
    }
    if (isPlainObject(schema.patternProperties)) {
      for (const [pattern, sub] of Object.entries(schema.patternProperties)) {
        walkSchema(sub, `${path}.patternProperties.${pattern}`,
          { ...ctx, descriptionKind: 'schema' }, depth + 1, ancestors);
      }
    }
  } finally {
    ancestors.delete(schema);
  }
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

function lintOneTool(tool, opts, report) {
  const base = `tools[${tool.index}]`;
  const isOpenAi = tool.format.startsWith('openai');
  if (opts.profile === 'openai' && tool.format === 'anthropic') {
    report('format-mismatch', tool, base,
      'Tool uses Anthropic shape (input_schema) but profile is "openai".');
  }
  if (opts.profile === 'anthropic' && isOpenAi) {
    report('format-mismatch', tool, base,
      `Tool uses OpenAI shape (${tool.format}) but profile is "anthropic".`);
  }
  if (['openai', 'anthropic', 'gemini', 'mcp'].includes(opts.profile) &&
      !['unknown', 'invalid'].includes(tool.format) &&
      !(opts.profile === 'openai' && isOpenAi) && tool.format !== opts.profile &&
      !(opts.profile === 'openai' && tool.format === 'anthropic') &&
      !(opts.profile === 'anthropic' && isOpenAi)) {
    report('format-mismatch', tool, base,
      `Tool uses ${tool.format} shape but profile is "${opts.profile}".`);
  }

  // --- name -----------------------------------------------------------------
  if (typeof tool.name !== 'string' || tool.name.trim() === '') {
    report('missing-name', tool, `${base}.name`, 'Tool has no name.');
  } else {
    if (tool.name.length > opts.maxNameLength) {
      report('name-too-long', tool, `${base}.name`,
        `Tool name is ${tool.name.length} characters (limit ${opts.maxNameLength}).`);
    }
    if (!/^[A-Za-z0-9_-]+$/.test(tool.name)) {
      report('invalid-name', tool, `${base}.name`,
        `Tool name "${tool.name}" contains characters providers reject; use letters, digits, _ and -.`);
    }
    const lower = tool.name.toLowerCase();
    if (GENERIC_NAMES.has(lower) || AMBIGUOUS_NAME_RE.test(tool.name) ||
        PLACEHOLDER_NAME_RE.test(tool.name)) {
      report('ambiguous-name', tool, `${base}.name`,
        `Tool name "${tool.name}" is generic; models route on names as much as descriptions.`,
        'Use a specific verb_noun name (search_orders, get_weather_forecast, refund_payment).');
    }
  }

  // --- description ------------------------------------------------------------
  if (typeof tool.description !== 'string' || tool.description.trim() === '') {
    report('missing-description', tool, `${base}.description`,
      'Tool has no description; the model cannot tell when to call it.',
      'Describe what it does, when to use it, and what it returns.');
  } else {
    checkDescriptionText(tool.description, `${base}.description`, tool, report, opts, { kind: 'tool' });
    if (typeof tool.name === 'string') {
      const nameWords = new Set(
        tool.name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_-]+/).filter(Boolean),
      );
      const descWords = tool.description.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
      if (descWords.length > 0 && descWords.length <= 6 &&
          descWords.every((w) => nameWords.has(w))) {
        report('tautological-description', tool, `${base}.description`,
          'Description merely restates the tool name.');
      }
    }
  }

  // --- parameters ---------------------------------------------------------------
  const strict = opts.strictMode || tool.strict === true;
  if (opts.strictMode && isOpenAi && tool.strict !== true) {
    report('strict-not-enabled', tool, base,
      'Strict mode was requested but this tool does not set strict: true.');
  }
  if (tool.parameters === null || tool.parameters === undefined) {
    report('missing-parameters', tool, base,
      tool.format === 'anthropic'
        ? 'Tool has no input_schema.'
        : tool.format === 'mcp'
          ? 'Tool has no inputSchema.'
          : 'Tool has no parameters schema.',
      'Declare an object schema, even if empty: { type: "object", properties: {}, additionalProperties: false }.');
  } else if (!isPlainObject(tool.parameters)) {
    report('parameters-not-object', tool, `${base}.parameters`,
      `Parameter schema must be an object schema, got ${typeName(tool.parameters)}.`);
  } else {
    const paramPath = tool.format === 'anthropic' ? `${base}.input_schema`
      : tool.format === 'mcp' ? `${base}.inputSchema` : `${base}.parameters`;
    const types = declaredTypes(tool.parameters);
    if (types.length && !types.includes('object')) {
      report('parameters-not-object', tool, paramPath,
        `Parameter schema type is ${types.join(' | ')}, not "object"; tool arguments are always an object.`);
    }
    walkSchema(tool.parameters, paramPath, {
      tool, report, opts, strict, root: tool.parameters, descriptionKind: 'schema',
    }, 0, new Set());
  }
}

/**
 * Lint a set of tool definitions.
 *
 * @param {object|object[]|string} input  One tool, an array of tools,
 *   `{ tools: [...] }`, or a JSON string of any of those. OpenAI Chat,
 *   OpenAI Responses, legacy OpenAI, and Anthropic shapes may be mixed.
 * @param {object} [options]  See DEFAULT_OPTIONS. Notable: `profile`
 *   ('auto'|'openai'|'anthropic'|'gemini'|'mcp'|'both'), `strictMode` (require + enforce
 *   strict-mode rules), `maxToolTokens`, `maxTotalTokens`,
 *   `disabledRules`, `severityOverrides`.
 * @returns {{ ok: boolean, issues: object[], tools: object[], summary: object }}
 *   `ok` is true when there are no error-severity issues. Each issue is
 *   `{ ruleId, severity, toolIndex, toolName, path, message, hint? }`.
 *   `summary` carries counts, a per-rule tally, and token estimates
 *   (heuristic — see estimateTokens).
 */
export function lintTools(input, options) {
  const opts = resolveOptions(options);
  const rawTools = extractTools(input);
  const issues = [];
  const report = makeReporter(opts, issues);
  const tools = rawTools.map((raw, i) => normalizeTool(raw, i));

  if (tools.length > opts.maxTools) {
    report('too-many-tools', null, 'tools',
      `${tools.length} tools declared (over ${opts.maxTools}); routing accuracy and per-request cost both suffer.`);
  }

  for (const tool of tools) {
    if (tool.format === 'invalid') {
      report('invalid-tool', tool, `tools[${tool.index}]`,
        `Tool entry must be an object, got ${typeName(tool.raw)}.`);
      continue;
    }
    lintOneTool(tool, opts, report);
  }

  // Duplicate / similar names across the set.
  const byName = new Map();
  for (const tool of tools) {
    if (typeof tool.name !== 'string' || tool.name === '') continue;
    if (byName.has(tool.name)) {
      report('duplicate-name', tool, `tools[${tool.index}].name`,
        `Tool name "${tool.name}" is already used by tools[${byName.get(tool.name)}].`);
    } else {
      byName.set(tool.name, tool.index);
    }
  }
  const named = tools.filter((t) => typeof t.name === 'string' && t.name !== '');
  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      const a = named[i].name;
      const b = named[j].name;
      if (a === b) continue; // already a duplicate-name error
      const norm = (s) => s.toLowerCase().replace(/[_-]/g, '');
      const na = norm(a);
      const nb = norm(b);
      const plural = na + 's' === nb || nb + 's' === na;
      const close = na === nb || plural ||
        (Math.min(na.length, nb.length) >= 5 && editDistance(na, nb) <= 2);
      if (close) {
        report('similar-name', named[j], `tools[${named[j].index}].name`,
          `Tool names "${a}" and "${b}" are confusingly similar; models pick the wrong one.`,
          'Rename so the difference is a whole word, not a separator, plural, or typo.');
      }
    }
  }

  // Token estimates.
  const perTool = tools.map((tool) => {
    let tokenEstimate = 0;
    try {
      tokenEstimate = estimateTokens(tool.raw);
    } catch {
      tokenEstimate = 0; // circular JS object; circular-schema already reported
    }
    const toolIssues = issues.filter((issue) => issue.toolIndex === tool.index);
    return {
      index: tool.index,
      name: typeof tool.name === 'string' ? tool.name : null,
      format: tool.format,
      tokenEstimate,
      errorCount: toolIssues.filter((i) => i.severity === 'error').length,
      warningCount: toolIssues.filter((i) => i.severity === 'warning').length,
      infoCount: toolIssues.filter((i) => i.severity === 'info').length,
    };
  });
  for (const entry of perTool) {
    if (entry.tokenEstimate > opts.maxToolTokens) {
      report('token-budget-tool', tools[entry.index], `tools[${entry.index}]`,
        `Tool "${entry.name ?? entry.index}" serialises to ~${entry.tokenEstimate} tokens (budget ${opts.maxToolTokens}); it is sent on every request.`,
        'Trim descriptions/examples or split the tool. Estimate is heuristic — see estimateTokens.');
    }
  }
  const totalTokens = perTool.reduce((sum, t) => sum + t.tokenEstimate, 0);
  if (opts.maxTotalTokens !== null && totalTokens > opts.maxTotalTokens) {
    report('token-budget-total', null, 'tools',
      `Tool definitions total ~${totalTokens} tokens (budget ${opts.maxTotalTokens}).`);
  }

  const byRule = {};
  for (const issue of issues) byRule[issue.ruleId] = (byRule[issue.ruleId] ?? 0) + 1;
  const summary = {
    toolCount: tools.length,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    warningCount: issues.filter((i) => i.severity === 'warning').length,
    infoCount: issues.filter((i) => i.severity === 'info').length,
    tokenEstimate: totalTokens,
    perTool,
    byRule,
  };
  return {
    ok: summary.errorCount === 0,
    issues,
    tools: tools.map(({ index, format, name, strict }) => ({ index, format, name, strict })),
    summary,
  };
}

/** Lint a single tool definition. Same options and result shape as lintTools. */
export function lintTool(tool, options) {
  return lintTools([tool], options);
}

/** Human-readable report, as printed by the CLI. */
export function formatReport(result, { source } = {}) {
  const lines = [];
  const { summary } = result;
  if (source) lines.push(source);
  if (result.issues.length === 0) {
    lines.push(
      `  ✓ ${summary.toolCount} tool(s), no issues · ~${summary.tokenEstimate} tokens of tool definitions`,
    );
    return lines.join('\n');
  }
  const order = { error: 0, warning: 1, info: 2 };
  const sorted = [...result.issues].sort((a, b) =>
    (a.toolIndex ?? -1) - (b.toolIndex ?? -1) || order[a.severity] - order[b.severity]);
  for (const issue of sorted) {
    const where = issue.toolName ? `${issue.toolName} · ${issue.path}` : issue.path;
    lines.push(`  ${issue.severity.padEnd(7)} ${issue.ruleId}  ${where}`);
    lines.push(`          ${issue.message}`);
    if (issue.hint) lines.push(`          hint: ${issue.hint}`);
  }
  lines.push(
    `  ${summary.toolCount} tool(s) · ${summary.errorCount} error(s), ` +
    `${summary.warningCount} warning(s), ${summary.infoCount} info · ` +
    `~${summary.tokenEstimate} tokens of tool definitions`,
  );
  return lines.join('\n');
}

/**
 * Validate the arguments a model actually produced for one tool, before your
 * code runs them. Accepts a tool definition in any supported shape, or a bare
 * parameter schema. Returns { ok, issues: [{ path, code, message }] } with
 * paths like `arguments.items[2].id` — specific enough to send back to the
 * model for a corrected retry. Checks type (incl. nullable unions and Gemini
 * upper-case types), required, additionalProperties, enum/const, string and
 * numeric bounds, pattern, array bounds, nested objects/arrays, anyOf/oneOf,
 * and local $ref. It does not coerce: "42" for an integer is an error, because
 * silently fixing model output hides prompt/schema bugs.
 */
export function validateArguments(toolOrSchema, args) {
  const schema = isPlainObject(toolOrSchema) &&
    ('parameters' in toolOrSchema || 'input_schema' in toolOrSchema ||
     'inputSchema' in toolOrSchema || 'parametersJsonSchema' in toolOrSchema ||
     'function' in toolOrSchema)
    ? normalizeTool(toolOrSchema).parameters
    : toolOrSchema;
  const issues = [];
  if (!isPlainObject(schema)) {
    return { ok: false, issues: [{ path: 'arguments', code: 'invalid-schema', message: 'No parameter schema found on the tool definition.' }] };
  }
  checkValue(args, schema, 'arguments', schema, issues, 0);
  return { ok: issues.length === 0, issues };
}

function checkValue(value, schema, path, root, issues, depth) {
  const add = (code, message) => issues.push({ path, code, message });
  if (depth > 32) { add('too-deep', `${path} is nested too deeply to validate.`); return; }
  if (schema === true || schema == null) return;
  if (schema === false) { add('not-allowed', `${path} is not allowed here.`); return; }
  if (!isPlainObject(schema)) return;
  if (typeof schema.$ref === 'string') {
    const target = schema.$ref.startsWith('#') ? resolveLocalRef(schema.$ref, root) : undefined;
    if (target === undefined) add('unresolved-ref', `${path} schema $ref "${schema.$ref}" does not resolve locally.`);
    else checkValue(value, target, path, root, issues, depth + 1);
    return;
  }
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    const branches = schema.anyOf ?? schema.oneOf;
    const matches = branches.filter((b) => {
      const probe = [];
      checkValue(value, b, path, root, probe, depth + 1);
      return probe.length === 0;
    }).length;
    if (schema.anyOf && matches === 0) add('any-of', `${path} matches none of the anyOf branches.`);
    if (schema.oneOf && matches !== 1) add('one-of', `${path} matches ${matches} oneOf branches, expected exactly 1.`);
    return;
  }
  if ('const' in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    add('const', `${path} must be ${JSON.stringify(schema.const)}.`); return;
  }
  if (Array.isArray(schema.enum) &&
      !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) {
    add('enum', `${path} must be one of ${JSON.stringify(schema.enum)}.`); return;
  }
  const types = declaredTypes(schema).filter((t) => VALID_TYPES.has(t));
  if (types.length && !types.some((t) => valueMatchesType(value, t) ||
      (t === 'number' && Number.isInteger(value)))) {
    add('type', `${path} must be ${types.join(' | ')}, got ${typeName(value)}.`);
    return;
  }
  if (typeof value === 'string') {
    const len = [...value].length;
    if (Number.isInteger(schema.minLength) && len < schema.minLength) add('min-length', `${path} is shorter than minLength ${schema.minLength}.`);
    if (Number.isInteger(schema.maxLength) && len > schema.maxLength) add('max-length', `${path} is longer than maxLength ${schema.maxLength}.`);
    if (typeof schema.pattern === 'string') {
      try { if (!new RegExp(schema.pattern, 'u').test(value)) add('pattern', `${path} does not match pattern ${schema.pattern}.`); }
      catch { add('invalid-pattern', `${path} schema pattern is not a valid regular expression.`); }
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) add('minimum', `${path} is below minimum ${schema.minimum}.`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) add('maximum', `${path} is above maximum ${schema.maximum}.`);
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) add('exclusive-minimum', `${path} is not above exclusiveMinimum ${schema.exclusiveMinimum}.`);
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) add('exclusive-maximum', `${path} is not below exclusiveMaximum ${schema.exclusiveMaximum}.`);
  }
  if (Array.isArray(value)) {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) add('min-items', `${path} has fewer than minItems ${schema.minItems}.`);
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) add('max-items', `${path} has more than maxItems ${schema.maxItems}.`);
    if (schema.items) value.forEach((v, i) => checkValue(v, schema.items, `${path}[${i}]`, root, issues, depth + 1));
  }
  if (isPlainObject(value)) {
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!Object.hasOwn(value, key))
        issues.push({ path: `${path}.${key}`, code: 'required', message: `${path}.${key} is required but missing.` });
    }
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    for (const [key, sub] of Object.entries(props))
      if (Object.hasOwn(value, key)) checkValue(value[key], sub, `${path}.${key}`, root, issues, depth + 1);
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(props, key)) continue;
      if (schema.additionalProperties === false)
        issues.push({ path: `${path}.${key}`, code: 'additional', message: `${path}.${key} is not a declared parameter.` });
      else if (isPlainObject(schema.additionalProperties))
        checkValue(value[key], schema.additionalProperties, `${path}.${key}`, root, issues, depth + 1);
    }
  }
}
