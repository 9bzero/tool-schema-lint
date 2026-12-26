# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-26

### Added

- MCP (`inputSchema`) and Gemini (`functionDeclarations`, `OBJECT`-style
  types, `parametersJsonSchema`) tool shapes, with `gemini` and `mcp`
  profiles.
- `validateArguments(tool, args)`: path-precise validation of the arguments
  a model produced, with no coercion.
- Published synthetic benchmark (`benchmark/`, 42 cases) run in CI.
- GitHub Action, pre-commit hook, and Dockerfile.
- Playground now runs a synced copy of the library (no CDN fallback); CI
  fails if the copy drifts.
- README evidence table, FAQ, honest limits, and `docs/COMPARISON.md`.

## [0.1.0] - 2026-12-22

### Added

- `lintTools` / `lintTool` for OpenAI Chat Completions, OpenAI Responses,
  legacy OpenAI function, and Anthropic (`input_schema`) tool definitions,
  freely mixed, as a single tool, an array, `{ tools: [...] }`, or a JSON
  string.
- Rule catalogue covering: name validity/ambiguity/duplicates/similarity,
  missing/short/long/vague/tautological descriptions, secrets in
  descriptions, strict-mode schema rules (`additionalProperties: false`,
  every property required, unsupported keywords) applied recursively,
  `additionalProperties` and `required` validation, parameter description
  and naming quality, unbounded strings/arrays, enum/default/const
  mismatches, inverted ranges, invalid/unsafe patterns, composition and
  local `$ref` resolution, schema depth/property/tool counts, and circular
  schema graphs.
- Arabic/BiDi description checks: bidi override controls (error),
  unbalanced isolates, Arabic text mixing Latin/digits/placeholders without
  an isolate, and invisible characters.
- Heuristic per-tool and total token-size estimates with configurable
  budgets (`maxToolTokens`, `maxTotalTokens`).
- Rule tuning via `disabledRules` and `severityOverrides`; provider
  `profile` selection (`auto`/`openai`/`anthropic`/`both`).
- CLI (`tool-schema-lint`) with `--json`, `--strict`, `--profile`,
  `--fail-on`, token budgets, `--disable`, `--list-rules`, file and stdin
  input, and exit codes 0/1/2.
- Examples (strict-clean OpenAI, Arabic Anthropic, deliberately bad set),
  browser playground (`docs/index.html`), TypeScript declarations, and a
  zero-dependency test suite.
