# Good first issues

Small, well-scoped starter tasks. Each should land with a test and, where it
adds a defect class, a benchmark case in `benchmark/cases.json`.

- A false-positive fixture: a real-world-shaped tool definition that lints
  noisy today, with the rule you would tune and why.
- A benchmark case for a rule that has none yet (see `benchmark/cases.json`).
- Playground: a preset picker (clean OpenAI / MCP / Gemini / deliberately bad).
- Docs: an example of wiring `--fail-on warning` into a monorepo CI job.
- A new provider shape, with a public example definition to test against.
