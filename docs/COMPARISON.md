# How tool-schema-lint compares

Neighbouring tools solve overlapping problems differently. This page is a
maintainer's honest read, not a benchmark against them — no head-to-head
numbers are claimed, because none were run.

| | tool-schema-lint | FerrowAI/tool-schema-validator | SchemaGuard OSS | flowschema |
| --- | --- | --- | --- | --- |
| Focus | Lint definitions + validate call arguments | Validate definitions + arguments, with coercion | Validate output, lint 3 providers, repair JSON | Full JSON Schema validation for agents |
| Shapes | OpenAI, Anthropic, Gemini, MCP | OpenAI-style | OpenAI, Anthropic, Gemini | Provider strict-mode fitting |
| Language / deps | JS, zero deps | TS, zero deps | Python stdlib | Rust |
| Arabic/BiDi checks | Yes | No | No | No |
| Token-cost estimate | Yes (heuristic) | No | No | No |
| Argument coercion | No, deliberately | Yes | Repair-focused | No |
| Full JSON Schema drafts | No — a linter | Subset | Subset | Yes, test-suite verified |

Where the others are stronger: flowschema is a real JSON Schema engine
(official test suite, performance work) — use it when draft compliance is
the requirement. FerrowAI's coercion mode is handy when you would rather
fix sloppy model output than reject it. SchemaGuard also repairs broken
JSON. tool-schema-lint's niche is the pre-flight check across four provider
shapes with routing-quality rules, Arabic/BiDi findings, and token budgets,
in a file you can run anywhere Node runs.
