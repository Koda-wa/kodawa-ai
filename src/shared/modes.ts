/** How hard the model thinks before answering. Claude and GPT-6 models on Bedrock take all five levels. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** What the AI may do without asking: everything asks, file edits run freely, or nothing asks. */
export type PermissionMode = 'ask' | 'edits' | 'full';

export const EFFORTS: ReadonlyArray<{ id: Effort; label: string; note: string }> = [
  { id: 'low', label: 'Low', note: 'Fastest and cheapest, for quick questions' },
  { id: 'medium', label: 'Medium', note: 'Balanced, for everyday chat' },
  { id: 'high', label: 'High', note: 'Thinks it through before answering' },
  { id: 'xhigh', label: 'Extra high', note: 'Best for coding and long tasks' },
  { id: 'max', label: 'Max', note: 'Deepest thinking, uses the most tokens' },
];

export const MODES: ReadonlyArray<{ id: PermissionMode; label: string; note: string }> = [
  { id: 'ask', label: 'Ask first', note: 'Asks before commands, file changes and PC control' },
  { id: 'edits', label: 'Auto edits', note: 'Writes and edits files freely, asks for the rest' },
  { id: 'full', label: 'Full access', note: 'Never asks. Commands, files and PC control run at once' },
];

export const DEFAULT_EFFORT: Effort = 'high';
/** The user asked for no limits by default; Ask first and Auto edits stay one Shift+Tab away. */
export const DEFAULT_MODE: PermissionMode = 'full';

export function isEffort(v: unknown): v is Effort {
  return EFFORTS.some((e) => e.id === v);
}

export function isMode(v: unknown): v is PermissionMode {
  return MODES.some((m) => m.id === v);
}

/** Claude 4.7 and later (all five levels) and the GPT-6 family. */
export function supportsEffort(modelId: string): boolean {
  const claude = /anthropic\.claude-(?:opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/.exec(modelId);
  if (claude) {
    const major = Number(claude[1]);
    const minor = claude[2] && claude[2].length <= 2 ? Number(claude[2]) : 0;
    return major > 4 || (major === 4 && minor >= 7);
  }
  return /openai\.gpt-([6-9]|\d{2,})/.test(modelId);
}

/** Claude 4.6 and later think adaptively when asked; 4.7 and 4.8 do not think at all unless asked. */
function claudeThinks(modelId: string): boolean {
  const m = /anthropic\.claude-(?:opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/.exec(modelId);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = m[2] && m[2].length <= 2 ? Number(m[2]) : 0;
  return major > 4 || (major === 4 && minor >= 6 && !/haiku-4/.test(modelId));
}

/** Extra Converse request fields: adaptive thinking for Claude 4.6+, and the effort level where the model takes one. */
export function effortFields(modelId: string, effort: Effort | undefined): Record<string, unknown> | undefined {
  const thinking = claudeThinks(modelId) ? { thinking: { type: 'adaptive' } } : {};
  if (!effort || !supportsEffort(modelId)) return Object.keys(thinking).length ? thinking : undefined;
  if (modelId.includes('anthropic.')) return { ...thinking, output_config: { effort } };
  return { reasoning: { effort } };
}

/** Thinking at higher effort needs room, so the reply cap grows with it. */
export function maxTokensFor(effort: Effort | undefined): number {
  // Streaming, so large caps are safe; models with a lower limit are retried with theirs.
  return effort === 'xhigh' || effort === 'max' ? 64_000 : effort === 'high' ? 32_000 : 16_000;
}
