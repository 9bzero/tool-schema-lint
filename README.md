# tool-schema-lint

[![CI](https://github.com/9bzero/tool-schema-lint/actions/workflows/ci.yml/badge.svg)](https://github.com/9bzero/tool-schema-lint/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)

A zero-dependency, local-first linter for **LLM agent tool / function
definitions** — OpenAI and Anthropic shapes — that runs before you send them
to a model. No network, no API key: the definitions that would have been
rejected by strict mode, misrouted by a vague name, or billed on every
request get flagged on your machine, in CI, with a rule id and a fix hint.

```bash
node src/cli.js tools.json
node src/cli.js --strict --fail-on warning tools.json   # CI gate
cat tools.json | node src/cli.js --json -
```

```text
tools.json
  error   strict-required-missing  search_orders · tools[0].parameters.properties.note
          Strict mode requires "note" to be listed in required.
          hint: Add it to required and make the type nullable (e.g. ["string", "null"]) if the value is optional.
  warning ambiguous-name  get_data · tools[1].name
          Tool name "get_data" is generic; models route on names as much as descriptions.
          hint: Use a specific verb_noun name (search_orders, get_weather_forecast, refund_payment).
  2 tool(s) · 1 error(s), 1 warning(s), 0 info · ~198 tokens of tool definitions
```

## What it checks

Input may mix all four shapes, as a single tool, an array, or `{ "tools": [...] }`:

- OpenAI Chat Completions — `{ type: "function", function: { name, description, parameters, strict } }`
- OpenAI Responses — `{ type: "function", name, description, parameters, strict }`
- Legacy OpenAI functions — `{ name, description, parameters }`
- Anthropic — `{ name, description, input_schema }`

| Area | Rules (selection) |
|---|---|
| Names | `missing-name`, `invalid-name` (provider charset), `name-too-long` (>64), `ambiguous-name` (`get_data`, `handle`, `tool1`), `duplicate-name`, `similar-name` (`search_order` vs `search_orders` vs `searchOrders`) |
| Descriptions | `missing-description`, `description-too-short` / `-too-long`, `tautological-description`, `vague-description` (etc./stuff/various), `secret-in-description` (live-looking API keys) |
| Strict mode | `strict-not-enabled`, `strict-additional-properties`, `strict-required-missing` (every property required; optional = nullable), `strict-unsupported-keyword` (`oneOf`, `allOf`, `not`, `patternProperties`, …) — applied recursively to nested objects |
| Object shape | `additional-properties-missing` / `-open`, `required-unknown-property`, `required-duplicate`, `missing-properties`, `too-many-properties`, `schema-too-deep` |
| Parameters | `property-missing-description`, `ambiguous-property` (`data`, `value`, `input`), `ambiguous-boolean` (not `is_`/`has_`/`include_`…), `sensitive-parameter` (`api_key`, `password` as a model-supplied argument) |
| Bounds | `unbounded-string` (no `maxLength`/`enum`/`format`/`pattern`), `unbounded-array` (no `maxItems`), `array-missing-items`, `range-inverted`, `invalid-pattern`, `unsafe-pattern` (nested quantifiers) |
| Enum / default | `enum-empty`, `enum-duplicate`, `enum-type-mismatch`, `enum-mixed-types`, `enum-too-large`, `default-type-mismatch`, `default-not-in-enum`, `default-out-of-range`, `const-type-mismatch` |
| Composition / refs | `composition-empty`, `composition-single`, `unresolved-ref` (local `#/$defs/…`), `external-ref`, `missing-type`, `invalid-type` |
| Arabic / BiDi | `bidi-override` (U+202A–U+202E spoofing controls), `bidi-unbalanced-isolate`, `bidi-mixed-direction` (Arabic description mixing Latin/digits/placeholders with no isolate), `invisible-character` |
| Cost | `token-budget-tool`, `token-budget-total`, `too-many-tools` — with a per-tool token estimate in every report |

Run `node src/cli.js --list-rules` for the full catalogue with default
severities. Every rule can be disabled or re-severitised (see API below) —
the opinionated checks are meant to be tuned, not obeyed blindly.

### Arabic descriptions and BiDi

Tool descriptions are rendered in dashboards, logs, and docs, and an Arabic
description with an embedded Latin identifier or number can display in a
scrambled order. `tool-schema-lint` flags that mix when no bidi isolate/mark
is present, and errors on override controls (U+202A–U+202E), which can make
displayed text read differently from the underlying text:

```jsonc
// flagged: bidi-mixed-direction
"description": "ابحث عن الطلبات باستخدام order_id ثم أعد النتائج مرتبة"
// clean: the Latin run is wrapped in FSI (U+2066) … PDI (U+2069)
"description": "ابحث عن الطلبات باستخدام ⁦order_id⁩ ثم أعد النتائج مرتبة"
```

See [`examples/anthropic-good.json`](examples/anthropic-good.json) for a
clean Arabic tool definition.

### Token-size estimate

Every report includes `summary.tokenEstimate` and a per-tool estimate, so a
bloated definition is visible before it is billed on every request. The
estimate is a heuristic (Latin ~4 chars/token, Arabic ~3, digit runs ~3
digits/token, JSON punctuation charged at ~1 token per 3 marks) — **not** a
model tokenizer. Use it for budgets and comparisons; verify against your
model's tokenizer when a hard limit matters.

## CLI

```bash
tool-schema-lint [options] <file.json> [more.json ...]
cat tools.json | tool-schema-lint [options] -
```

| Option | Meaning |
|---|---|
| `--json` | JSON report: `{ files: [...], summary: {...} }` |
| `--strict` | Require `strict: true` and enforce strict-mode rules for every tool |
| `--profile <name>` | `auto` (default) \| `openai` \| `anthropic` \| `both` — warn on shape/profile mismatch |
| `--fail-on <severity>` | `error` (default) \| `warning` \| `info` \| `never` |
| `--max-tool-tokens <n>` | Per-tool token-estimate budget (default 1500) |
| `--max-total-tokens <n>` | Total token-estimate budget (default: none) |
| `--disable <rule,...>` | Disable rules by id (repeatable) |
| `--list-rules` | Print every rule id with its default severity |

Exit codes: `0` below the `--fail-on` threshold, `1` threshold met,
`2` usage / I/O / JSON parse error.

## Library

```js
import { lintTools, lintTool, estimateTokens, RULES } from 'tool-schema-lint';

const result = lintTools(tools, {
  profile: 'openai',          // 'auto' | 'openai' | 'anthropic' | 'both'
  strictMode: true,           // require + enforce strict-mode rules
  maxToolTokens: 800,
  maxTotalTokens: 4000,
  disabledRules: ['unbounded-string'],
  severityOverrides: { 'ambiguous-name': 'error' },
});

result.ok;                    // true when no error-severity issues
result.issues;                // [{ ruleId, severity, toolIndex, toolName, path, message, hint? }]
result.summary;               // { toolCount, errorCount, warningCount, infoCount,
                              //   tokenEstimate, perTool: [...], byRule: {...} }
```

`lintTools` also accepts a JSON string. `lintTool` lints one definition.
`normalizeTool` exposes the detected provider shape, and `formatReport`
renders the CLI's text report. TypeScript types are included
(`src/index.d.ts`).

### Options

| Option | Default | Notes |
|---|---|---|
| `profile` | `'auto'` | Shape/profile mismatch warnings |
| `strictMode` | `false` | Strict rules also apply per-tool whenever `strict: true` is set |
| `minDescriptionLength` | `20` | Tool and parameter descriptions |
| `maxDescriptionLength` | `1024` | Sent on every request — keep it lean |
| `maxNameLength` | `64` | Provider name limit |
| `maxDepth` | `8` | Schema nesting |
| `maxProperties` | `50` | Per object schema |
| `maxEnumValues` | `100` | Per enum |
| `maxTools` | `128` | Per tool set |
| `maxToolTokens` | `1500` | Heuristic estimate |
| `maxTotalTokens` | `null` | Heuristic estimate |
| `disabledRules` | `[]` | Rule ids to silence |
| `severityOverrides` | `{}` | Rule id → `'error' \| 'warning' \| 'info'` |

## Scope and limits

This is a linter, not a JSON Schema validator and not a provider client: it
does not call any API, does not validate argument *values* against a schema,
and its strict-mode keyword list is deliberately conservative (constructs
with no strict-mode equivalent). Passing the lint means the definitions are
well-formed and routable — it cannot guarantee a model will call the right
tool. Pair it with evals of actual tool selection.

## Examples & playground

- [`examples/openai-good.json`](examples/openai-good.json) — strict-clean OpenAI tools (Chat + Responses shapes)
- [`examples/anthropic-good.json`](examples/anthropic-good.json) — Anthropic tool with an Arabic, BiDi-safe description
- [`examples/bad-tools.json`](examples/bad-tools.json) — duplicates, ambiguous names, unbounded fields, enum/default mismatches, BiDi mix
- [`examples/basic.mjs`](examples/basic.mjs) — lint all three from code: `node examples/basic.mjs`
- [`docs/index.html`](docs/index.html) — browser playground (paste definitions, toggle strict/profile, inspect issues; runs locally, imports `../src/index.js`)

## Development

```bash
npm test              # node --test, no dependencies to install
npm run example
npm run lint:examples
npm pack --dry-run
```

Node ≥ 18. MIT licensed. Issues and pull requests welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Related

- [ai-output-validator](https://github.com/9bzero/ai-output-validator) — validate model output against a schema locally
- [arabic-prompt-check](https://github.com/9bzero/arabic-prompt-check) — lint Arabic prompts for BiDi and formatting issues
- [prompt-regression](https://github.com/9bzero/prompt-regression) — snapshot-test prompt changes before they ship
- [llm-trace-redactor](https://github.com/9bzero/llm-trace-redactor) — redact secrets and PII from LLM traces
- [rag-eval-lite](https://github.com/9bzero/rag-eval-lite) — small, local RAG evaluation harness
- [arabic-chunker](https://github.com/9bzero/arabic-chunker) — Arabic-aware chunking for RAG
- [rtl-check](https://github.com/9bzero/rtl-check) — RTL/BiDi checks for web content
