#!/usr/bin/env node
// tool-schema-lint CLI — lint tool/function definition JSON files (or stdin).
// Exit codes: 0 = below the --fail-on threshold, 1 = threshold met,
// 2 = usage / I/O / JSON parse error.

import { readFile } from 'node:fs/promises';
import { lintTools, formatReport, RULES } from './index.js';

const VERSION = '0.2.0';

const HELP = `tool-schema-lint ${VERSION} — lint LLM agent tool/function definitions locally.

Usage:
  tool-schema-lint [options] <file.json> [more.json ...]
  cat tools.json | tool-schema-lint [options] -

Input per file: one tool, an array of tools, or { "tools": [...] }.
OpenAI Chat / Responses / legacy, Anthropic (input_schema), MCP
(inputSchema), and Gemini (functionDeclarations) shapes may be mixed.

Options:
  --json                 Print a JSON report instead of text.
  --strict               Require strict: true and enforce strict-mode rules.
  --profile <name>       auto (default) | openai | anthropic | gemini | mcp | both
  --fail-on <severity>   error (default) | warning | info | never
  --max-tool-tokens <n>  Per-tool token-estimate budget (default 1500).
  --max-total-tokens <n> Total token-estimate budget (default: none).
  --disable <rule,...>   Disable rules by id (repeatable).
  --list-rules           Print every rule id with its default severity.
  -h, --help             Show this help.
  -v, --version          Show version.

Exit codes: 0 below threshold, 1 threshold met, 2 usage/IO/parse error.
`;

function usageError(message) {
  process.stderr.write(`tool-schema-lint: ${message}\nRun with --help for usage.\n`);
  process.exitCode = 2;
}

function parseArgs(argv) {
  const args = {
    files: [], json: false, strictMode: false, profile: 'auto',
    failOn: 'error', maxToolTokens: undefined, maxTotalTokens: undefined,
    disabledRules: [], listRules: false,
  };
  const valueFlags = new Set(['--profile', '--fail-on', '--max-tool-tokens', '--max-total-tokens', '--disable']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      args.files.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      args.files.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    let value = eq === -1 ? undefined : arg.slice(eq + 1);
    if (valueFlags.has(flag) && value === undefined) {
      value = argv[++i];
      if (value === undefined) throw new Error(`${flag} needs a value`);
    }
    switch (flag) {
      case '--json': args.json = true; break;
      case '--strict': args.strictMode = true; break;
      case '--list-rules': args.listRules = true; break;
      case '--profile':
        if (!['auto', 'openai', 'anthropic', 'gemini', 'mcp', 'both'].includes(value)) {
          throw new Error(`--profile must be auto, openai, anthropic, gemini, mcp, or both (got "${value}")`);
        }
        args.profile = value;
        break;
      case '--fail-on':
        if (!['error', 'warning', 'info', 'never'].includes(value)) {
          throw new Error(`--fail-on must be error, warning, info, or never (got "${value}")`);
        }
        args.failOn = value;
        break;
      case '--max-tool-tokens':
      case '--max-total-tokens': {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} must be a non-negative integer`);
        if (flag === '--max-tool-tokens') args.maxToolTokens = n;
        else args.maxTotalTokens = n;
        break;
      }
      case '--disable':
        for (const id of value.split(',').map((s) => s.trim()).filter(Boolean)) {
          if (!Object.hasOwn(RULES, id)) throw new Error(`unknown rule id "${id}" (see --list-rules)`);
          args.disabledRules.push(id);
        }
        break;
      default:
        throw new Error(`unknown option "${flag}"`);
    }
  }
  return args;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(HELP);
    return;
  }
  if (argv.includes('-v') || argv.includes('--version')) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    usageError(err.message);
    return;
  }

  if (args.listRules) {
    for (const [id, rule] of Object.entries(RULES)) {
      process.stdout.write(`${rule.severity.padEnd(7)} ${id} — ${rule.description}\n`);
    }
    return;
  }

  if (args.files.length === 0) {
    if (process.stdin.isTTY) {
      usageError('no input file given');
      return;
    }
    args.files = ['-'];
  }

  const options = {
    profile: args.profile,
    strictMode: args.strictMode,
    disabledRules: args.disabledRules,
    ...(args.maxToolTokens !== undefined ? { maxToolTokens: args.maxToolTokens } : {}),
    ...(args.maxTotalTokens !== undefined ? { maxTotalTokens: args.maxTotalTokens } : {}),
  };

  const reports = [];
  for (const file of args.files) {
    let text;
    try {
      text = file === '-' ? await readStdin() : await readFile(file, 'utf8');
    } catch (err) {
      usageError(`cannot read ${file === '-' ? 'stdin' : file}: ${err.message}`);
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      usageError(`${file === '-' ? 'stdin' : file} is not valid JSON: ${err.message}`);
      return;
    }
    try {
      reports.push({ source: file === '-' ? '<stdin>' : file, ...lintTools(parsed, options) });
    } catch (err) {
      usageError(err.message);
      return;
    }
  }

  const totals = {
    toolCount: reports.reduce((n, r) => n + r.summary.toolCount, 0),
    errorCount: reports.reduce((n, r) => n + r.summary.errorCount, 0),
    warningCount: reports.reduce((n, r) => n + r.summary.warningCount, 0),
    infoCount: reports.reduce((n, r) => n + r.summary.infoCount, 0),
    tokenEstimate: reports.reduce((n, r) => n + r.summary.tokenEstimate, 0),
  };

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ files: reports, summary: totals }, null, 2)}\n`);
  } else {
    const blocks = reports.map((r) => formatReport(r, { source: r.source }));
    if (reports.length > 1) {
      blocks.push(
        `total: ${totals.toolCount} tool(s) · ${totals.errorCount} error(s), ` +
        `${totals.warningCount} warning(s), ${totals.infoCount} info · ~${totals.tokenEstimate} tokens`,
      );
    }
    process.stdout.write(`${blocks.join('\n\n')}\n`);
  }

  const thresholdMet =
    (args.failOn === 'error' && totals.errorCount > 0) ||
    (args.failOn === 'warning' && totals.errorCount + totals.warningCount > 0) ||
    (args.failOn === 'info' && totals.errorCount + totals.warningCount + totals.infoCount > 0);
  process.exitCode = thresholdMet ? 1 : 0;
}

main().catch((err) => {
  process.stderr.write(`tool-schema-lint: ${err.message}\n`);
  process.exitCode = 2;
});
