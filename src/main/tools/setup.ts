import os from 'node:os';
import type { AppSettings, ApprovalGroup, Toolsets } from '@shared/ipc-types';
import type { PermissionMode } from '@shared/modes';
import type { Tool, ToolGroup } from './types';
import { maskSecrets } from '@shared/mask';
import type { AiBrowser } from '../browser/ai-browser';
import { isConnected, loadServerTools, SERVERS } from '../mcp/manager';
import { connectorGroups, ensureConnectors } from '../mcp/connectors';
import { getSetting, setSetting } from '../store/db';
import { skillTools } from '../skills';
import { memoryTools } from '../store/memory';
import { agentTools } from './agents-tools';
import { browserTools } from './browser-tools';
import { mediaTools } from './media-tools';
import { askTools } from './ask-tools';
import { filesTools } from './files-tools';
import { allTools, registerTool } from './registry';
import { shellTools } from './shell-tools';
import { planTools } from '../panes/plan';
import { terminalTools } from '../panes/terminal';

const GROUPS: ApprovalGroup[] = ['shell', 'files', 'desktop', 'zen', 'connectors'];
const mcpState = new Map<string, { status: 'connected' | 'off' | 'error'; tools: number; error?: string }>();

/** "Ask before acting" is on unless the user switched it off for that group. */
export function asks(group: ApprovalGroup): boolean {
  return getSetting(`ask.${group}`) !== 'false';
}

export function setAsk(group: ApprovalGroup, ask: boolean): void {
  if (!GROUPS.includes(group)) throw new Error(`Unknown group ${group}`);
  setSetting(`ask.${group}`, String(ask));
}

export function registerBuiltInTools(browser: AiBrowser): void {
  for (const t of browserTools(browser)) registerTool(t);
  for (const t of mediaTools()) registerTool(t);
  for (const t of askTools()) registerTool(t);
  // Without a project, file tools and shell_run both start in the home folder.
  for (const t of filesTools(os.homedir(), () => asks('files'))) registerTool(t);
  for (const t of memoryTools()) registerTool(t);
  for (const t of shellTools(() => asks('shell'))) registerTool(t);
  for (const t of agentTools()) registerTool(t);
  for (const t of skillTools()) registerTool(t);
  for (const t of planTools()) registerTool(t);
  for (const t of terminalTools()) registerTool(t);
}

/** Connects the given MCP servers (all by default) if needed. Failures are kept for Settings, never thrown. */
/** When a server last failed to connect; implicit connects skip it for a while instead of making every message wait. */
const lastFailure = new Map<string, number>();
const RETRY_AFTER_MS = 2 * 60 * 1000;

export async function connectMcp(ids: string[] = SERVERS.map((s) => s.id)): Promise<void> {
  await Promise.all(
    SERVERS.filter((s) => ids.includes(s.id)).map(async (cfg) => {
      // A connection that went away is noticed by its tools; reconnect then.
      if (mcpState.get(cfg.id)?.status === 'connected' && isConnected(cfg.id)) return;
      try {
        const tools = await loadServerTools(cfg, asks);
        for (const t of tools) registerTool(t);
        mcpState.set(cfg.id, { status: 'connected', tools: tools.length });
      } catch (e) {
        lastFailure.set(cfg.id, Date.now());
        mcpState.set(cfg.id, { status: 'error', tools: 0, error: maskSecrets((e as Error).message) });
      }
    }),
  );
}

/** Resolves when the connect finishes or the time is up, whichever is first; the connect keeps going. */
function within(ms: number, work: Promise<void>): Promise<void> {
  return Promise.race([work, new Promise<void>((r) => setTimeout(r, ms))]);
}

export function appSettings(): AppSettings {
  return {
    ask: Object.fromEntries(GROUPS.map((g) => [g, asks(g)])) as Record<ApprovalGroup, boolean>,
    mcp: SERVERS.map((s) => ({ id: s.id, label: s.label, ...(mcpState.get(s.id) ?? { status: 'off' as const, tools: 0 }) })),
  };
}

/**
 * Tools for one message: built-ins always; desktop when switched on or in Full access; Zen when switched on;
 * helper agents only with Ultracode.
 */
/**
 * Above this many tools in one request, connected apps are offered by name instead (tools_load). Requests stay small,
 * and models with a cap on tools (OpenAI models take at most 128) keep working with many apps connected.
 */
export const DIRECT_TOOL_LIMIT = 90;

export async function toolsFor(toolsets: Toolsets | undefined, mode?: PermissionMode): Promise<{ tools: Tool[]; groups: ToolGroup[] }> {
  const zen = !!toolsets?.zen;
  const asked = [toolsets?.desktop ? 'windows-desktop' : '', zen ? 'zen-browser' : ''].filter(Boolean);
  // Switched on in the + menu: wait for the connection. Implied by Full access: wait a little, and not at all
  // right after a failure, so a desktop server that will not start does not slow every message down.
  if (asked.length) await connectMcp(asked);
  if (mode === 'full' && !toolsets?.desktop) {
    const failed = Date.now() - (lastFailure.get('windows-desktop') ?? 0) < RETRY_AFTER_MS;
    if (!failed) await within(4000, connectMcp(['windows-desktop']));
  }
  const desktop = !!toolsets?.desktop || (mode === 'full' && isConnected('windows-desktop'));
  // Connectors that are on but not connected yet get a moment; ones that failed lately are skipped.
  await within(3000, ensureConnectors());
  const own = allTools().filter((t) => {
    if (t.name.startsWith('desktop_')) return desktop;
    if (t.name.startsWith('zen_')) return zen;
    if (t.name === 'agents_run') return !!toolsets?.ultracode;
    return true;
  });
  const names = new Set(own.map((t) => t.name));
  const groups = connectorGroups(asks).map((g) => ({ ...g, tools: g.tools.filter((t) => !names.has(t.name)) })).filter((g) => g.tools.length);
  const count = own.length + groups.reduce((n, g) => n + g.tools.length, 0);
  if (count <= DIRECT_TOOL_LIMIT) return { tools: [...own, ...groups.flatMap((g) => g.tools)], groups: [] };
  return { tools: own, groups };
}
