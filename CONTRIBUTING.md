# Contributing

Thanks for helping improve tool-schema-lint. The project is deliberately
small: zero dependencies, Node ≥ 18, local-first, deterministic output.

## Ground rules

- **No runtime dependencies.** If a change seems to need one, open an issue
  first and explain why the standard library cannot do it.
- **No network, ever.** Tool definitions are checked locally; the library
  and CLI must never call a provider API or fetch a `$ref`.
- **Rules are data.** A new rule needs an entry in `RULES` (id, default
  severity, one-line description), a check that reports it, and a test with
  both a triggering and a clean example. Opinionated rules should default to
  `warning` or `info`, not `error`.
- **Provider facts vs opinions.** Rules encoding a documented provider
  constraint (name charset, strict-mode subset) may be errors; taste
  (ambiguous names, unbounded strings) stays tunable via `disabledRules`
  and `severityOverrides`.
- **Deterministic.** Same input and options must always produce the same
  issues in the same order — no randomness, no clock.

## Development

```bash
npm test                 # full suite (node --test)
npm run example          # lint the bundled examples
npm run lint:examples    # CLI over the clean examples
node src/cli.js --list-rules
```

There is nothing to install.

## Making a change

1. Add or update a test that fails without your change. For a rule change,
   include the smallest tool definition that triggers (or should not
   trigger) it — Arabic/BiDi cases should use explicit `\u2066`-style escapes
   for control characters so the test survives editors.
2. Keep the public API backwards compatible within a major version; note
   user-visible changes in `CHANGELOG.md` under `[Unreleased]`.
3. Update `src/index.d.ts` and the README if you touch the API, options, or
   rule catalogue.
4. Run `npm test` and `npm pack --dry-run` before opening the pull request.

## Reporting bugs

Include the tool definition JSON (redact anything sensitive), the options or
CLI flags used, the issues you got, and the issues you expected. A minimal
reproduction beats a full production tool set.
