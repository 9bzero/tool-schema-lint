# Security Policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

Please report vulnerabilities privately via GitHub's
[private vulnerability reporting](https://github.com/9bzero/tool-schema-lint/security/advisories/new)
instead of opening a public issue. Include a minimal reproduction.

## Threat model notes

tool-schema-lint is a local, zero-dependency library and CLI:

- It makes **no network calls** and reads only the files you pass to the CLI
  (or stdin), writing only to stdout/stderr. External `$ref` values are
  reported, never fetched.
- Input is treated as data. The library never evaluates it, and the browser
  playground renders issue text with `textContent`, not `innerHTML`.
- The `secret-in-description` rule flags live-looking credentials in tool
  descriptions; it is a safety net, not a secret scanner, and it never
  transmits what it finds.
- Pathological inputs (deeply nested or circular schema graphs, huge enums,
  catastrophic-backtracking patterns) are handled with bounded work;
  reports of super-linear behaviour or hangs on crafted input are welcome
  as security issues.
