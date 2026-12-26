export type Severity = 'error' | 'warning' | 'info';
export type Profile = 'auto' | 'openai' | 'anthropic' | 'gemini' | 'mcp' | 'both';
export type ToolFormat =
  | 'openai-chat'
  | 'openai-responses'
  | 'openai-legacy'
  | 'anthropic'
  | 'gemini'
  | 'mcp'
  | 'unknown'
  | 'invalid';

export interface LintOptions {
  profile?: Profile;
  /** Require strict: true and enforce strict-mode schema rules for every tool. */
  strictMode?: boolean;
  minDescriptionLength?: number;
  maxDescriptionLength?: number;
  maxNameLength?: number;
  maxDepth?: number;
  maxProperties?: number;
  maxEnumValues?: number;
  maxTools?: number;
  maxToolTokens?: number;
  maxTotalTokens?: number | null;
  disabledRules?: string[];
  severityOverrides?: Record<string, Severity>;
}

export interface Issue {
  ruleId: string;
  severity: Severity;
  toolIndex: number | null;
  toolName: string | null;
  path: string;
  message: string;
  hint?: string;
}

export interface ToolSummary {
  index: number;
  name: string | null;
  format: ToolFormat;
  tokenEstimate: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

export interface LintResult {
  /** True when there are no error-severity issues. */
  ok: boolean;
  issues: Issue[];
  tools: Array<{
    index: number;
    format: ToolFormat;
    name: string | null;
    strict: boolean | null;
  }>;
  summary: {
    toolCount: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
    /** Heuristic estimate — see estimateTokens. */
    tokenEstimate: number;
    perTool: ToolSummary[];
    byRule: Record<string, number>;
  };
}

export interface NormalizedTool {
  index: number;
  format: ToolFormat;
  name: unknown;
  description: unknown;
  parameters: unknown;
  strict: boolean | null;
  raw: unknown;
}

export const RULES: Readonly<Record<string, { severity: Severity; description: string }>>;
export const DEFAULT_OPTIONS: Readonly<Required<Omit<LintOptions, 'disabledRules' | 'severityOverrides'>> & {
  disabledRules: string[];
  severityOverrides: Record<string, Severity>;
}>;

/** Heuristic token estimate for a string or any JSON-serialisable value. */
export function estimateTokens(value: unknown): number;
export function normalizeTool(tool: unknown, index?: number): NormalizedTool;
export function lintTools(
  input: object | object[] | string,
  options?: LintOptions,
): LintResult;
export function lintTool(tool: object, options?: LintOptions): LintResult;
export interface ArgumentIssue { path: string; code: string; message: string; }
/** Validate model-produced arguments against a tool definition or bare schema. No coercion. */
export function validateArguments(
  toolOrSchema: object,
  args: unknown,
): { ok: boolean; issues: ArgumentIssue[] };
export function formatReport(result: LintResult, options?: { source?: string }): string;
