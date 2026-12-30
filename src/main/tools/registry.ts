import type { Tool } from './types';

const tools = new Map<string, Tool>();

const NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export function registerTool(tool: Tool): void {
  if (!NAME_RE.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
  tools.set(tool.name, tool);
}

export function getTool(name: string): Tool | undefined {
  return tools.get(name);
}

export function allTools(): Tool[] {
  return [...tools.values()];
}

/** Checks required fields and primitive types against the schema before a tool runs. */
export function validateInput(tool: Tool, input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'Input must be an object.';
  const obj = input as Record<string, unknown>;
  for (const key of tool.inputSchema.required ?? []) {
    // An empty string is a real value (an empty file, deleting text); only absent fields are missing.
    if (obj[key] === undefined || obj[key] === null) return `Missing required field "${key}".`;
  }
  for (const [key, value] of Object.entries(obj)) {
    const spec = tool.inputSchema.properties[key] as { type?: string; enum?: unknown[] } | undefined;
    if (!spec) {
      if (tool.inputSchema.additionalProperties === false) return `Unknown field "${key}".`;
      continue;
    }
    if (spec.type === 'string' && typeof value !== 'string') return `Field "${key}" must be a string.`;
    if ((spec.type === 'number' || spec.type === 'integer') && typeof value !== 'number') return `Field "${key}" must be a number.`;
    if (spec.type === 'boolean' && typeof value !== 'boolean') return `Field "${key}" must be true or false.`;
    if (spec.type === 'array' && !Array.isArray(value)) return `Field "${key}" must be a list.`;
    if (spec.enum && !spec.enum.includes(value)) return `Field "${key}" must be one of ${spec.enum.join(', ')}.`;
  }
  return null;
}
