import {
  ConverseStreamCommand,
  type ContentBlock,
  type ConverseStreamOutput,
  type Message,
  type ToolResultContentBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { randomUUID } from 'node:crypto';
import type { AskQuestion } from '@shared/ipc-types';
import { maskSecrets } from '@shared/mask';
import { formatUsd } from '@shared/prices';
import { effortFields, maxTokensFor, type Effort, type PermissionMode } from '@shared/modes';
import { runtimeClient } from '../bedrock/clients';
import { toBedrockMessages } from '../providers/bedrock';
import type { ChatTurn } from '../providers/types';
import { validateInput } from '../tools/registry';
import { repairMessages, wellFormed } from './well-formed';
import { capToolText, contextLimit, estimateTokens, fitTo, limitFromError } from './context';
import { bedrockHost, isNetworkError, waitForNetwork } from './network';
import { fitImages, IMAGE_LONG_SIDE, IMAGE_SMALL_SIDE, IMAGE_TOO_LARGE, loadResizer } from './fit-images';
import type { HelperResult, HelperTask, Tool, ToolGroup, ToolImage } from '../tools/types';

export interface ToolEvent {
  toolUseId: string;
  name: string;
  title: string;
  summary: string;
  status: 'waiting' | 'running' | 'done' | 'error';
  error?: string;
  images?: ToolImage[];
  detail?: string;
  /** ask_user: the question shown with its buttons while it waits. */
  ask?: AskQuestion;
}

export interface AgentRequest {
  modelId: string;
  system: string;
  turns: ChatTurn[];
  tools: Tool[];
  signal: AbortSignal;
  /** Working folder passed to tools (the chat's project folder). */
  workdir?: string;
  maxSteps?: number;
  effort?: Effort;
  /** 'full' skips every approval; 'edits' skips them for file changes. */
  mode?: PermissionMode;
  onText: (delta: string) => void;
  onTool: (event: ToolEvent) => void;
  /** Waits for the user's answer to an ask_user question; resolves null when the question was dropped. */
  answer?: (event: ToolEvent, signal?: AbortSignal) => Promise<string | null>;
  /** Asks the user to allow a call; resolves false when declined. */
  approve?: (event: ToolEvent, signal?: AbortSignal) => Promise<boolean>;
  /** AWS Region for this model; unset uses the saved region. */
  region?: string;
  /** Bedrock project for this model (Claude Fable runs in its own, with AWS review retention). */
  project?: string;
  /** Bedrock refused the model without AWS review retention: the project to send it through, if the user allowed it. */
  reviewProject?: (modelId: string) => Promise<string | undefined>;
  /** Describe tools in text and read <tool_call> blocks (for models without native tool use). */
  textTools?: boolean;
  /** False for text-only models: tool images are described instead of sent. */
  vision?: boolean;
  /** System prompt for helper agents (without voice or Ultracode instructions); defaults to system. */
  helperSystem?: string;
  /** Token counts, filled in as the run goes, so a stopped or failed run still reports what it used. */
  usage?: Usage;
  /** Called with each model call's token counts as they arrive (helpers use it to credit their parent's run). */
  onUsage?: (delta: Usage) => void;
  /** Characters the model streamed (text, thinking and tool input), for a live estimate of tokens written. */
  onStream?: (chars: number) => void;
  /**
   * Spending limit for the whole answer, helpers included (they inherit it): no model call starts once `spent()`
   * reaches `usd`, so a long or runaway job cannot run up the bill.
   */
  budget?: { usd: number; spent: () => number };
  /** Chat the run belongs to, handed to tools. */
  chatId?: string;
  /** Tools of connected apps offered by name only; the model loads them with tools_load when it needs them. */
  toolGroups?: ToolGroup[];
  /** Set for a helper agent, so its tools can keep things of their own (a browser page) apart from its chat's. */
  agentId?: string;
  /** Called before every model call. */
  onStep?: () => void;
  /** Reports helper agents as they start, work and finish; `stop` ends one helper without the rest of the run. */
  onHelper?: (state: HelperState, stop: () => void) => void;
  /** Messages the user sent while this run works. Taken at each step boundary; only the main run takes them, never a helper. */
  takeMessages?: () => Array<string | LateMessage>;
  /** Reads images for a model that cannot see them (tests replace it); defaults to a Claude model on Bedrock. */
  readImages?: (images: ToolImage[], context: { question: string; tool: string; fromUser?: boolean }, signal: AbortSignal) => Promise<ImageReading | null>;
  /** Called with true while the run waits for a lost internet connection, and false when it goes on. */
  onOffline?: (offline: boolean) => void;
  /** Lets tests replace the check that the connection is back. */
  online?: (host: string) => Promise<boolean>;
  /** Lets tests replace Bedrock. */
  send?: (input: ConstructorParameters<typeof ConverseStreamCommand>[0], signal: AbortSignal) => Promise<AsyncIterable<ConverseStreamOutput>>;
}

export interface HelperState {
  id: string;
  title: string;
  status: 'running' | 'done' | 'error' | 'stopped';
  startedAt: number;
  endedAt: number | null;
  steps: number;
  tools: number;
  lastTool: string | null;
  usage: Usage;
  report: string | null;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export const newUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

function addUsage(to: Usage, from: Usage): void {
  to.inputTokens += from.inputTokens;
  to.outputTokens += from.outputTokens;
  to.cacheReadTokens += from.cacheReadTokens;
  to.cacheWriteTokens += from.cacheWriteTokens;
}

/**
 * Errors Bedrock gives now and then for a request that is fine: the same request passes on a retry. GPT-6.3 Astra sometimes
 * answers "The provided request is not valid", and any model can hit an internal error ("Bedrock is unable to process your request").
 */
const TRANSIENT = /The provided request is not valid|unable to process your request|InternalServer|ServiceUnavailable|ModelNotReady|ModelStreamError|Throttling|Too many requests|ECONNRESET|socket hang up/i;

export function isTransientError(e: unknown): boolean {
  const err = e as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } } | null;
  const status = err?.$metadata?.httpStatusCode ?? 0;
  return TRANSIENT.test(`${err?.name ?? ''} ${err?.message ?? ''}`) || status === 429 || status >= 500;
}

const TRANSIENT_RETRIES = 2;
/** Lost connections one run waits out; each wait lasts until the internet is back or OFFLINE_WAIT_MS passes. */
const OFFLINE_TRIES = 20;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Settles with the promise, or rejects as soon as the signal aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** What the approval card shows: the whole command or change, not just the one-line summary. */
function previewInput(tool: Tool, input: Record<string, unknown>): string {
  if (tool.name === 'shell_run') return `${input.admin === true ? '[as administrator]\n' : ''}${String(input.command ?? '')}`;
  if (tool.name === 'files_write') return `${String(input.path)}\n\n${String(input.content ?? '').slice(0, 6000)}`;
  if (tool.name === 'files_edit') return `${String(input.path)}\n\n- ${String(input.old_text ?? '').slice(0, 3000)}\n+ ${String(input.new_text ?? '').slice(0, 3000)}`;
  return JSON.stringify(input, null, 2).slice(0, 6000);
}

export interface AgentResult {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  steps: number;
  stopReason: string;
}

type Pending =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string; signature?: string; redacted?: Uint8Array }
  | { kind: 'tool'; toolUseId: string; name: string; input: string };

function parseToolInput(raw: string): Record<string, unknown> | null {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function defaultSend(input: ConstructorParameters<typeof ConverseStreamCommand>[0], signal: AbortSignal, region?: string) {
  const res = await (await runtimeClient(region)).send(new ConverseStreamCommand(input), { abortSignal: signal });
  return res.stream ?? [];
}

/** Models that turned out not to take tools, a system prompt or a large output budget; remembered for the session. */
const noTools = new Set<string>();
const noSystem = new Set<string>();
const maxTokensCap = new Map<string, number>();
const noCache = new Set<string>();
/** Models that refuse images in tool results even though Bedrock lists image input for them (GPT-6.3 Astra). */
const noVision = new Set<string>();
/** Known to refuse images in tool results on Bedrock ("doesn't support the image field for user messages"). */
const REFUSES_TOOL_IMAGES = /\.openai\.gpt-/;
const NO_IMAGE_NOTE = '(an image was shown to the user; this model cannot see images)';
const NO_ATTACHMENT_NOTE = '(the user attached an image; this model cannot see images and no reader was available, so ask the user to describe it)';

export interface ImageReading {
  text: string;
  reader: string;
  usage: Usage;
}

async function defaultReadImages(images: ToolImage[], context: { question: string; tool: string; fromUser?: boolean }, signal: AbortSignal): Promise<ImageReading | null> {
  return (await import('./vision')).readImages(images, context, signal);
}

/** How a message the user sent mid-run reaches the model. */
/** Steps one answer may take before it pauses. High on purpose: it only stops a run that never ends. */
export const MAX_STEPS = 1000;
/** The same calls with the same results this many steps in a row is a stuck run, not work. */
export const STUCK_REPEATS = 8;

/** A message the user sent while the answer was being made: its words, and any pictures it carries. */
export interface LateMessage {
  text: string;
  images?: ToolImage[];
}

export function userNote(texts: string[]): string {
  const what = texts.length === 1 ? 'this message' : 'these messages';
  return `[The user sent ${what} while you were working. Read it, then carry on or change course as it asks.]\n\n${texts.join('\n\n')}`;
}

/** Text that stands in for images: another model's reading of them, or a short note when none can read them. */
function readingNote(count: number, reading: ImageReading | null, fromUser = false): string {
  if (!reading) return fromUser ? NO_ATTACHMENT_NOTE : NO_IMAGE_NOTE;
  const what = count === 1 ? 'an image' : `${count} images`;
  const lead = fromUser ? `The user attached ${what}.` : `The tool returned ${what}, shown to the user.`;
  return `(${lead} You cannot see images, so ${reading.reader} read ${count === 1 ? 'it' : 'them'} for you:)\n${reading.text}`;
}
/** Claude models that take prompt cache points on Bedrock (3.7 and later). */
const CACHEABLE = /anthropic\.claude-(?:3-7-sonnet|(?:opus|sonnet|haiku)-[45]|fable|mythos)/;


const stripFences = (raw: string) => raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');

/** JSON.parse that also accepts lone backslashes, as in unescaped Windows paths. */
function parseLoose(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (first) {
    try {
      return JSON.parse(raw.replace(/\\(?!["\\/bfnrtu])/g, '\\\\'));
    } catch {
      throw first;
    }
  }
}

/** Hides tagged tool-call blocks from streamed text while keeping the rest flowing. */
export class ToolCallFilter {
  private buffer = '';
  private inCall = false;
  private readonly open: string;
  private readonly close: string;

  constructor(tag = 'tool_call') {
    this.open = `<${tag}>`;
    this.close = `</${tag}>`;
  }

  push(delta: string): string {
    this.buffer += delta;
    let out = '';
    let moved = true;
    while (moved) {
      moved = false;
      const marker = this.inCall ? this.close : this.open;
      const at = this.buffer.indexOf(marker);
      if (at >= 0) {
        if (!this.inCall) out += this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + marker.length);
        this.inCall = !this.inCall;
        moved = true;
      }
    }
    if (!this.inCall) {
      // Keep a tail that could be the start of a marker split across deltas.
      const keep = Math.min(this.buffer.length, this.open.length - 1);
      out += this.buffer.slice(0, this.buffer.length - keep);
      this.buffer = this.buffer.slice(this.buffer.length - keep);
    }
    return out;
  }

  /** The rest of the text. An unclosed block is shown again unless it is a call (cut off by the stop sequence). */
  flush(): string {
    const rest = this.buffer;
    const wasCall = this.inCall;
    this.buffer = '';
    this.inCall = false;
    if (!wasCall) return rest;
    try {
      parseLoose(stripFences(rest));
      return '';
    } catch {
      return this.open + rest;
    }
  }
}

export interface TextToolCall {
  name: string;
  input: Record<string, unknown> | null;
  raw: string;
  /** Why the call could not be read, told back to the model. */
  error?: string;
}

/** Tool calls written as <tag>{"name": ..., "input": {...}}</tag>; a last block cut off by the stop sequence counts too. */
export function parseTextToolCalls(text: string, tag = 'tool_call'): TextToolCall[] {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const bodies: string[] = [];
  let at = text.indexOf(open);
  while (at >= 0) {
    const from = at + open.length;
    const end = text.indexOf(close, from);
    if (end < 0) {
      bodies.push(text.slice(from));
      break;
    }
    bodies.push(text.slice(from, end));
    at = text.indexOf(open, end + close.length);
  }
  return bodies.map((body) => {
    const raw = stripFences(body);
    try {
      const v = parseLoose(raw) as { name?: unknown; input?: unknown; arguments?: unknown; parameters?: unknown };
      const input = v.input ?? v.arguments ?? v.parameters ?? {};
      return { name: String(v.name ?? ''), input: typeof input === 'object' && input && !Array.isArray(input) ? (input as Record<string, unknown>) : null, raw };
    } catch (e) {
      return {
        name: '',
        input: null,
        raw,
        error: `The tool call was not valid JSON (${(e as Error).message}). Write it again as valid JSON; in Windows paths write every backslash twice.`,
      };
    }
  });
}

/** The tools, described for a model that calls them in text. */
export function textToolGuide(tools: Tool[], tag = 'tool_call'): string {
  const lines = tools.map((t) => {
    const props = Object.entries(t.inputSchema.properties).map(([k, v]) => {
      const spec = v as { type?: string; description?: string };
      return `${k} (${spec.type ?? 'any'}${t.inputSchema.required?.includes(k) ? ', required' : ''})${spec.description ? `: ${spec.description}` : ''}`;
    });
    return `- ${t.name}: ${t.description}${props.length ? `\n  Input: ${props.join('; ')}` : ''}`;
  });
  return [
    `You can use tools. To call one, write it exactly like this, with valid JSON, on its own lines (the tag name matters):`,
    `<${tag}>{"name": "shell_run", "input": {"command": "Get-Date"}}</${tag}>`,
    'You may write several calls in a row. Stop after your calls: the results come back in the next message inside',
    '<tool_result> tags, and then you continue. When the task is done, answer normally with no tool call.',
    'Available tools:',
    ...lines,
  ].join('\n');
}

/** Tool results as text, for a model that called tools in text. The call tag is broken up so results cannot call tools. */
function resultsAsText(results: ContentBlock[], calls: Array<{ toolUseId: string; name: string }>, tag: string): string {
  const nameOf = new Map(calls.map((c) => [c.toolUseId, c.name]));
  const parts = results.map((b) => {
    const r = b.toolResult;
    if (!r) return '';
    const body = (r.content ?? [])
      .map((c) => ('text' in c && c.text ? c.text : 'image' in c ? '(an image was returned; it is shown to the user)' : ''))
      .join('\n')
      .split(tag)
      .join(`${tag.slice(0, 4)}_${tag.slice(4)}`);
    return `<tool_result name="${nameOf.get(r.toolUseId ?? '') ?? ''}" status="${r.status ?? 'success'}">\n${body}\n</tool_result>`;
  });
  return `Tool results:\n${parts.filter(Boolean).join('\n\n')}`;
}

/** Context windows Bedrock reported for models, learned from refusals of prompts that were too long. */
const contextCap = new Map<string, number>();

/** Bedrock's refusal of a thinking block whose conversation changed since it was made. */
export const THINKING_BINDING = /Invalid `?signature`? in `?thinking`? block|bound to a different conversation/i;
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';
type ThinkingBinding = 'keep' | 'drop' | 'strip';

/** The model fields, asking Claude to drop thinking blocks it cannot use instead of refusing the request. */
export function withBinding(fields: Record<string, unknown> | undefined, binding: ThinkingBinding): Record<string, unknown> | undefined {
  if (binding !== 'drop') return fields;
  const thinking = (fields?.thinking as Record<string, unknown> | undefined) ?? { type: 'adaptive' };
  return { ...fields, anthropic_beta: [BINDING_BETA], thinking: { ...thinking, block_binding: { prefix_mismatch_behavior: 'drop_block' } } };
}

/** Leaves every thinking block out of the conversation; the replies and tool calls stay. */
export function stripThinking(messages: Message[]): void {
  for (const m of messages) {
    if (!m.content?.some((b) => b.reasoningContent)) continue;
    const rest = m.content.filter((b) => !b.reasoningContent);
    m.content = rest.length ? rest : [{ text: '…' }];
  }
}

/** A copy of the conversation with one cache point after the newest message, so each step reuses the last. */
function withCachePoint(messages: Message[]): Message[] {
  if (!messages.length) return messages;
  const last = messages[messages.length - 1]!;
  return [...messages.slice(0, -1), { ...last, content: [...(last.content ?? []), { cachePoint: { type: 'default' } }] }];
}

/** A copy of the conversation with the system text at the top of the first user message (for models without one). */
function withSystemInFirstTurn(messages: Message[], system: string): Message[] {
  const i = messages.findIndex((m) => m.role === 'user');
  if (i < 0) return messages;
  const first = messages[i]!;
  return [...messages.slice(0, i), { ...first, content: [{ text: `${system}\n\n---\n\n` }, ...(first.content ?? [])] }, ...messages.slice(i + 1)];
}

/** Whether this call must wait for the user's Allow, given the chat's permission mode. */
export function needsApproval(tool: Tool, input: Record<string, unknown>, mode: PermissionMode | undefined): boolean {
  if (mode === 'full') return false;
  if (mode === 'edits' && tool.group === 'files') return false;
  return !!tool.needsApproval?.(input);
}

const HELPER_BRIEF =
  'You are a helper agent working on one part of a bigger task for the main assistant. The user does not see your messages. ' +
  'Do your part with your tools, check your own work, then reply with a short, factual report: what you did, what you found, ' +
  'files you changed (full paths) and anything left undone. Do not ask questions; make reasonable choices and say which.';

/** Tools a helper does not get: it cannot start more helpers or change the chat's plan. */
const MAIN_ONLY = new Set(['agents_run', 'plan_update', 'ask_user']);

/** Runs one helper agent with the parent's model, tools and permissions. It can be stopped on its own. */
async function runHelper(req: AgentRequest, task: HelperTask): Promise<HelperResult> {
  let text = '';
  const usage = newUsage();
  const controller = new AbortController();
  const stopWithParent = () => controller.abort();
  if (req.signal.aborted) controller.abort();
  else req.signal.addEventListener('abort', stopWithParent, { once: true });
  const state: HelperState = {
    id: randomUUID(), title: task.title, status: 'running', startedAt: Date.now(), endedAt: null, steps: 0, tools: 0, lastTool: null, usage, report: null,
  };
  const report = () => req.onHelper?.({ ...state, usage: { ...usage } }, () => controller.abort());
  report();
  try {
    await runAgent({
      ...req,
      usage,
      // Tokens reach the parent's run as they arrive, so a stopped chat has already counted them.
      onUsage: (delta) => {
        if (req.usage) addUsage(req.usage, delta);
        req.onUsage?.(delta);
      },
      signal: controller.signal,
      system: `${req.helperSystem ?? req.system}\n\n${HELPER_BRIEF}`,
      turns: [{ role: 'user', text: task.prompt }],
      tools: req.tools.filter((t) => !MAIN_ONLY.has(t.name)),
      maxSteps: 60,
      agentId: `helper-${state.id}`,
      onHelper: undefined,
      takeMessages: undefined,
      onStep: () => {
        state.steps++;
        report();
      },
      onText: (delta) => {
        text += delta;
      },
      onTool: (e) => {
        if (e.status === 'running') {
          state.tools++;
          state.lastTool = e.summary;
          report();
        }
        req.onTool({ ...e, title: `${task.title} · ${e.title}` });
      },
    });
    state.status = 'done';
    state.report = text.trim() || null;
    return { text: text.trim(), inputTokens: 0, outputTokens: 0 };
  } catch (e) {
    const stopped = controller.signal.aborted;
    state.status = stopped ? 'stopped' : 'error';
    state.report = stopped ? (req.signal.aborted ? 'Stopped with the chat.' : 'Stopped by the user.') : maskSecrets((e as Error).message);
    // Stopped on its own: the main agent goes on with the other helpers' reports.
    if (stopped && !req.signal.aborted) throw new Error(`Stopped by the user before it finished.${text.trim() ? ` Partial report:\n${text.trim()}` : ''}`, { cause: e });
    throw e;
  } finally {
    state.endedAt = Date.now();
    req.signal.removeEventListener('abort', stopWithParent);
    report();
  }
}

/** The one tool that stands for every app whose tools load on demand. */
export function loaderTool(groups: ToolGroup[], load: (g: ToolGroup) => Tool[]): Tool {
  return {
    name: 'tools_load',
    title: 'Load app tools',
    description:
      'These connected apps have tools that are not loaded yet, so each request stays small. Load an app to use its tools ' +
      '(they stay available for the rest of this answer):\n' +
      groups.map((g) => `- ${g.id}: ${g.title}. ${g.summary}`).join('\n'),
    inputSchema: {
      type: 'object',
      properties: { app: { type: 'string', enum: groups.map((g) => g.id), description: 'The app to load' } },
      required: ['app'],
      additionalProperties: false,
    },
    summarize: (i) => `Loaded ${groups.find((g) => g.id === i.app)?.title ?? String(i.app)} tools`,
    run: async (i) => {
      const g = groups.find((x) => x.id === i.app);
      if (!g) return { text: `There is no app "${String(i.app)}". Choose one of: ${groups.map((x) => x.id).join(', ')}.`, isError: true };
      const tools = load(g);
      return { text: `${g.title} is ready, ${tools.length} tools:\n${tools.map((t) => `- ${t.name}: ${t.description.replace(/\s+/g, ' ').slice(0, 140)}`).join('\n')}` };
    },
  };
}

/** Model -> tools -> model loop over Bedrock ConverseStream, until the model stops asking for tools. */
export async function runAgent(req: AgentRequest): Promise<AgentResult> {
  const send = req.send ?? ((input, signal) => defaultSend(input, signal, req.region));
  // A lost connection does not end the run: it waits for the internet to come back and asks again.
  let offlineTries = 0;
  const waitOnline = async (): Promise<boolean> => {
    if (req.signal.aborted || offlineTries >= OFFLINE_TRIES) return false;
    offlineTries++;
    req.onOffline?.(true);
    try {
      const back = await waitForNetwork({ signal: req.signal, host: bedrockHost(req.region), check: req.online });
      if (back) await pause(Math.min(offlineTries, 5) * 1_000);
      return back && !req.signal.aborted;
    } finally {
      req.onOffline?.(false);
    }
  };
  const sendOnline = async (input: ConstructorParameters<typeof ConverseStreamCommand>[0]) => {
    for (;;) {
      try {
        return await send(input, req.signal);
      } catch (e) {
        if (!isNetworkError(e) || !(await waitOnline())) throw e;
      }
    }
  };
  const messages: Message[] = toBedrockMessages(req.turns);
  // Tools in the request: the run's own, plus apps the model loads on demand. Every tool can be called by name.
  const groups = req.toolGroups ?? [];
  const loadedGroups = new Set<string>();
  const groupOf = new Map(groups.flatMap((g) => g.tools.map((t) => [t.name, g] as const)));
  let active: Tool[] = groups.length ? [...req.tools, loaderTool(groups, (g) => loadGroup(g))] : [...req.tools];
  const specs = (list: Tool[]) => ({ tools: list.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.inputSchema as never } } })) });
  let toolConfig = active.length && !noTools.has(req.modelId) ? specs(active) : undefined;
  // The system text goes in the system field, or at the top of the first user message for models without one.
  let systemInFirstTurn = noSystem.has(req.modelId);
  // Models without native tool use get the tools described in text and answer with tagged blocks. The tag is new
  // for every run, so a tool call quoted from a file, a web page or an earlier chat never runs.
  const tag = `tool_call_${randomUUID().slice(0, 6)}`;
  let textTools = false;
  let systemText = req.system;
  const switchToTextTools = () => {
    textTools = true;
    toolConfig = undefined;
    systemText = `${req.system}\n\n${textToolGuide(active, tag)}`;
  };
  if (active.length && (req.textTools || noTools.has(req.modelId))) switchToTextTools();
  /** Adds an app's tools to every request from now on; returns them. */
  function loadGroup(g: ToolGroup): Tool[] {
    if (!loadedGroups.has(g.id)) {
      loadedGroups.add(g.id);
      active = [...active, ...g.tools.filter((t) => !active.some((a) => a.name === t.name))];
      if (textTools) systemText = `${req.system}\n\n${textToolGuide(active, tag)}`;
      else if (toolConfig) toolConfig = specs(active);
    }
    return g.tools;
  }
  const byName = new Map([...active, ...groups.flatMap((g) => g.tools)].map((t) => [t.name, t]));
  // A backstop so a run cannot spend credits forever, not a working limit: long jobs (an SEO pass, a refactor) take hundreds of steps.
  const maxSteps = req.maxSteps ?? MAX_STEPS;
  const usage = req.usage ?? newUsage();
  const self: AgentRequest = { ...req, usage };
  let stopReason = 'end_turn';
  let finished = false;
  // Claude (3.7 and later) caches the prompt only where told; other Bedrock models (GPT) cache on their own.
  let cache = CACHEABLE.test(req.modelId) && !noCache.has(req.modelId);
  let steps = 0;
  let wroteText = false;
  let lastStep = '';
  let repeats = 0;
  let stuck = false;
  let overBudget = false;
  const callIdBase = randomUUID().slice(0, 8);
  const question = [...req.turns].reverse().find((t) => t.role === 'user')?.text ?? '';

  /** A Claude model reads images for this model; its tokens count toward the run. */
  async function readFor(images: ToolImage[], tool: string, fromUser = false): Promise<string> {
    const reading = await (req.readImages ?? defaultReadImages)(images, { question, tool, fromUser }, req.signal).catch(() => null);
    if (reading) {
      addUsage(usage, reading.usage);
      req.onUsage?.(reading.usage);
    }
    return readingNote(images.length, reading, fromUser);
  }

  /** The user's mid-answer messages as blocks: their words, then their pictures, or a reading of them for a model that cannot see. */
  async function lateBlocks(list: Array<string | LateMessage>): Promise<ContentBlock[]> {
    const items = list.map((m) => (typeof m === 'string' ? { text: m } : m));
    const blocks: ContentBlock[] = [{ text: userNote(items.map((m) => m.text)) }];
    const images = items.flatMap((m) => m.images ?? []);
    if (!images.length) return blocks;
    const blind = textTools || req.vision === false || noVision.has(req.modelId) || REFUSES_TOOL_IMAGES.test(req.modelId);
    if (blind) blocks.push({ text: await readFor(images, 'an attachment', true) });
    else for (const img of images) blocks.push({ image: { format: img.format, source: { bytes: img.bytes } } });
    return blocks;
  }

  /** Replaces the images already in the conversation with readings of them; returns how many were replaced. */
  async function replaceImages(list: Message[]): Promise<number> {
    let replaced = 0;
    for (const m of list) {
      for (const block of m.content ?? []) {
        const content = block.toolResult?.content;
        if (!content?.some((c) => c.image)) continue;
        const images: ToolImage[] = content.flatMap((c) =>
          c.image?.source?.bytes && c.image.format ? [{ format: c.image.format as ToolImage['format'], bytes: c.image.source.bytes }] : [],
        );
        replaced += content.filter((c) => c.image).length;
        const note = await readFor(images, 'a tool');
        block.toolResult!.content = [...content.filter((c) => !c.image), { text: note }];
      }
      if (m.content?.some((b) => b.image)) {
        replaced += m.content.filter((b) => b.image).length;
        // The user's own pictures are read, so the model still knows what they show.
        const attached: ToolImage[] = m.content.flatMap((b) =>
          b.image?.source?.bytes && b.image.format ? [{ format: b.image.format as ToolImage['format'], bytes: b.image.source.bytes }] : [],
        );
        const note = m.role === 'user' && attached.length ? await readFor(attached, 'an attachment', true) : NO_IMAGE_NOTE;
        m.content = [{ text: note }, ...m.content.filter((b) => !b.image)];
      }
    }
    return replaced;
  }

  // A model that cannot see gets the user's pictures as a reading, made once before the first request.
  const blindFromStart = req.vision === false || noVision.has(req.modelId) || REFUSES_TOOL_IMAGES.test(req.modelId);
  if (blindFromStart && messages.some((m) => m.role === 'user' && m.content?.some((b) => b.image))) await replaceImages(messages);

  // Thinking blocks from earlier steps go back as they came. Once Bedrock refuses one (the tool list or the history
  // changed in this run), it is asked to drop the blocks it cannot use; as a last resort they are left out.
  let binding: ThinkingBinding = 'keep';
  // Pictures go out no larger than this; Claude refuses big ones once a request carries many.
  const resize = await loadResizer();
  let imageSide = IMAGE_LONG_SIDE;
  for (; steps < maxSteps; steps++) {
    if (req.signal.aborted) throw new Error('aborted');
    if (req.budget && req.budget.spent() >= req.budget.usd) {
      overBudget = true;
      break;
    }
    req.onStep?.();
    const blocks = new Map<number, Pending>();
    const request = () => {
      // Text cut in the middle of an emoji (a file, a command's output) makes Bedrock refuse the whole request.
      repairMessages(messages);
      if (resize) fitImages(messages, resize, imageSide);
      systemText = wellFormed(systemText);
      const turnMessages = systemInFirstTurn && systemText ? withSystemInFirstTurn(messages, systemText) : messages;
      const system = !systemInFirstTurn && systemText ? [{ text: systemText }] : undefined;
      return {
        modelId: req.modelId,
        ...(req.project ? { projectIdentifier: req.project } : {}),
        messages: cache ? withCachePoint(turnMessages) : turnMessages,
        system: cache && system ? [...system, { cachePoint: { type: 'default' as const } }] : system,
        toolConfig: cache && toolConfig ? { tools: [...toolConfig.tools, { cachePoint: { type: 'default' as const } }] } : toolConfig,
        inferenceConfig: {
          maxTokens: Math.min(maxTokensFor(req.effort), maxTokensCap.get(req.modelId) ?? Infinity),
          ...(textTools ? { stopSequences: [`</${tag}>`] } : {}),
        },
        additionalModelRequestFields: withBinding(effortFields(req.modelId, req.effort), binding) as never,
      };
    };
    // A long run stays inside the model's context window: old tool results are shortened before it would overflow.
    const extraChars = () => systemText.length + (toolConfig ? JSON.stringify(toolConfig).length : 0);
    const budget = Math.floor(contextLimit(req.modelId, contextCap.get(req.modelId)) * 0.8);
    if (estimateTokens(messages, extraChars()) > budget) fitTo(messages, budget, extraChars());
    let stream: AsyncIterable<ConverseStreamOutput> | ConverseStreamOutput[] | null = null;
    // Some models on Bedrock take no tools, no system prompt or fewer output tokens. Adjust and retry, on the first step only.
    for (let attempt = 0; !stream; attempt++) {
      try {
        stream = await send(request(), req.signal);
      } catch (e) {
        const msg = String((e as Error)?.message ?? '');
        if (!req.signal.aborted && isNetworkError(e) && (await waitOnline())) {
          attempt--;
          continue;
        }
        if (attempt >= 3 || req.signal.aborted) throw e;
        if (isTransientError(e) && attempt < TRANSIENT_RETRIES) {
          await pause(800 * (attempt + 1));
          continue;
        }
        // The model turned out not to take images: describe them in text from now on and ask again (at any step).
        if (/support (?:the )?image|image (?:input|field|content)s? (?:is |are )?not supported/i.test(msg) && (await replaceImages(messages)) > 0) {
          noVision.add(req.modelId);
          continue;
        }
        // A picture was still too large for this request (at any step): send every picture smaller.
        if (resize && imageSide > IMAGE_SMALL_SIDE && IMAGE_TOO_LARGE.test(msg)) {
          imageSide = IMAGE_SMALL_SIDE;
          continue;
        }
        // The request was over the model's context window (at any step): learn the limit, make room and ask again.
        const max = limitFromError(msg);
        if (max !== null) {
          if (max) contextCap.set(req.modelId, max);
          const target = Math.floor((max || contextLimit(req.modelId, contextCap.get(req.modelId))) * 0.6);
          if (!fitTo(messages, target, extraChars()) && attempt > 0) throw e;
          continue;
        }
        // A replayed thinking block was refused (at any step): drop what cannot be used, then, if that is refused
        // too, send the history without thinking. The rest of the run keeps that setting.
        if (binding === 'keep' && THINKING_BINDING.test(msg)) {
          binding = 'drop';
          continue;
        }
        if (binding === 'drop' && (THINKING_BINDING.test(msg) || /block_binding|anthropic_beta|beta/i.test(msg))) {
          binding = 'strip';
          stripThinking(messages);
          continue;
        }
        if (steps > 0) throw e;
        if (!req.project && req.reviewProject && /data retention mode/i.test(msg)) {
          // The model only runs with AWS review retention: send it through the review project from now on.
          const project = await req.reviewProject(req.modelId);
          if (!project) throw e;
          req.project = project;
        } else if (toolConfig && /doesn'?t support (?:tool use|tools|the toolconfig)|tool use is not supported|does not support tool/i.test(msg)) {
          noTools.add(req.modelId);
          switchToTextTools();
        } else if (!systemInFirstTurn && /doesn'?t support system|system (?:messages?|prompts?) (?:is|are) not supported|does not support system/i.test(msg)) {
          noSystem.add(req.modelId);
          systemInFirstTurn = true;
        } else if (/max(?:imum)?[_ ]?(?:tokens|new tokens|output tokens|gen[_ ]len)|exceeds? the (?:model'?s )?(?:max|limit)/i.test(msg)) {
          const current = Math.min(maxTokensFor(req.effort), maxTokensCap.get(req.modelId) ?? Infinity);
          // The limit is the smallest plausible number in the message below what was asked for.
          const numbers = (msg.replace(/,/g, '').match(/\d{3,6}/g) ?? []).map(Number).filter((n) => n >= 256 && n < current);
          const next = numbers.length ? Math.min(...numbers) : Math.max(512, Math.floor(current / 4));
          if (next >= current) throw e;
          maxTokensCap.set(req.modelId, next);
        } else if (cache && /cache/i.test(msg)) {
          noCache.add(req.modelId);
          cache = false;
        } else throw e;
      }
    }

    let separatorPending = wroteText;
    let filter = new ToolCallFilter(tag);
    /** Text of this step already shown to the user; once there is some, a failed stream cannot be retried without repeating it. */
    let shown = false;
    const show = (text: string) => {
      if (!text) return;
      if (separatorPending) {
        req.onText('\n\n');
        separatorPending = false;
      }
      req.onText(text);
      wroteText = true;
      shown = true;
    };
    // An internal error can also arrive in the middle of the stream. Before anything was shown, the step is simply asked again.
    for (let retry = 0; ; retry++) {
      try {
        await consume(stream);
        offlineTries = 0;
        break;
      } catch (e) {
        // The connection dropped mid-answer: wait for it, then ask for the step again. Text already shown stays,
        // and the new attempt starts on a new paragraph.
        if (!req.signal.aborted && isNetworkError(e) && (await waitOnline())) {
          blocks.clear();
          stopReason = 'end_turn';
          filter = new ToolCallFilter(tag);
          if (shown) separatorPending = true;
          retry--;
          stream = await sendOnline(request());
          continue;
        }
        if (req.signal.aborted || shown || retry >= TRANSIENT_RETRIES || !isTransientError(e)) throw e;
        blocks.clear();
        stopReason = 'end_turn';
        filter = new ToolCallFilter(tag);
        await pause(800 * (retry + 1));
        if (req.signal.aborted) throw new Error('aborted', { cause: e });
        stream = await send(request(), req.signal);
      }
    }
    async function consume(events: AsyncIterable<ConverseStreamOutput> | ConverseStreamOutput[]): Promise<void> {
      for await (const ev of events) {
        const idx = ev.contentBlockStart?.contentBlockIndex ?? ev.contentBlockDelta?.contentBlockIndex ?? -1;
        const start = ev.contentBlockStart?.start;
        if (start?.toolUse) {
          blocks.set(idx, { kind: 'tool', toolUseId: start.toolUse.toolUseId ?? '', name: start.toolUse.name ?? '', input: '' });
        }
        const delta = ev.contentBlockDelta?.delta;
        const streamed = (delta?.text?.length ?? 0) + (delta?.reasoningContent?.text?.length ?? 0) + (delta?.toolUse?.input?.length ?? 0);
        if (streamed) req.onStream?.(streamed);
        if (delta?.text) {
          const b = blocks.get(idx);
          if (b?.kind === 'text') b.text += delta.text;
          else blocks.set(idx, { kind: 'text', text: delta.text });
          show(textTools ? filter.push(delta.text) : delta.text);
        }
        if (delta?.toolUse?.input) {
          const b = blocks.get(idx);
          if (b?.kind === 'tool') b.input += delta.toolUse.input;
        }
        if (delta?.reasoningContent) {
          let b = blocks.get(idx);
          if (b?.kind !== 'reasoning') {
            b = { kind: 'reasoning', text: '' };
            blocks.set(idx, b);
          }
          if (delta.reasoningContent.text) b.text += delta.reasoningContent.text;
          if (delta.reasoningContent.signature) b.signature = delta.reasoningContent.signature;
          if (delta.reasoningContent.redactedContent) b.redacted = delta.reasoningContent.redactedContent;
        }
        if (ev.messageStop?.stopReason) stopReason = ev.messageStop.stopReason;
        if (ev.metadata?.usage) {
          const delta: Usage = {
            inputTokens: ev.metadata.usage.inputTokens ?? 0,
            outputTokens: ev.metadata.usage.outputTokens ?? 0,
            cacheReadTokens: ev.metadata.usage.cacheReadInputTokens ?? 0,
            cacheWriteTokens: ev.metadata.usage.cacheWriteInputTokens ?? 0,
          };
          addUsage(usage, delta);
          req.onUsage?.(delta);
        }
      }
    }

    if (textTools) show(filter.flush());
    const ordered = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
    const content: ContentBlock[] = [];
    const calls: Array<{ toolUseId: string; name: string; input: Record<string, unknown> | null; raw: string; error?: string }> = [];
    for (const b of ordered) {
      if (b.kind === 'text' && b.text.trim()) content.push({ text: b.text });
      if (b.kind === 'reasoning' && !textTools) {
        // Reasoning blocks go back unchanged; some models require them next to their tool calls.
        if (b.redacted) content.push({ reasoningContent: { redactedContent: b.redacted } });
        else content.push({ reasoningContent: { reasoningText: { text: b.text, signature: b.signature } } });
      }
      if (b.kind === 'tool') {
        const input = parseToolInput(b.input);
        calls.push({ toolUseId: b.toolUseId, name: b.name, input, raw: b.input });
        content.push({ toolUse: { toolUseId: b.toolUseId, name: b.name, input: (input ?? {}) as never } });
      }
    }
    if (textTools) {
      const raw = ordered.map((b) => (b.kind === 'text' ? b.text : '')).join('');
      parseTextToolCalls(raw, tag).forEach((c, n) => calls.push({ toolUseId: `txt_${callIdBase}_${steps}_${n}`, ...c }));
    }
    if (content.length) messages.push({ role: 'assistant', content });
    if ((!textTools && stopReason !== 'tool_use') || calls.length === 0) {
      if (stopReason === 'max_tokens') req.onText('\n\n[The reply hit the length limit and was cut off. Say "continue" for the rest.]');
      // A message the user sent while this answer was written becomes the next step instead of waiting for a new run.
      const late = steps + 1 < maxSteps ? (req.takeMessages?.() ?? []) : [];
      if (late.length) {
        const blocks = await lateBlocks(late);
        if (content.length) messages.push({ role: 'user', content: blocks });
        else {
          // Nothing to answer was produced: the new text joins the last user turn so the roles keep alternating.
          const lastTurn = messages[messages.length - 1];
          lastTurn?.content?.push(...blocks);
        }
        continue;
      }
      finished = true;
      break;
    }

    const results: ContentBlock[] = [];
    for (const call of calls) {
      if (req.signal.aborted) throw new Error('aborted');
      const tool = byName.get(call.name);
      // A tool of an app that was not loaded yet: load the app, so its tools are in the next requests too.
      const owner = groupOf.get(call.name);
      if (owner && !loadedGroups.has(owner.id)) loadGroup(owner);
      const base = { toolUseId: call.toolUseId, name: call.name, title: tool?.title ?? call.name };
      const fail = (error: string) => {
        req.onTool({ ...base, summary: tool?.summarize(call.input ?? {}) ?? call.name, status: 'error', error });
        results.push({ toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ text: error }] } });
      };
      if (call.error) {
        fail(call.error);
        continue;
      }
      if (!tool) {
        fail(`Unknown tool "${call.name}".`);
        continue;
      }
      if (!call.input) {
        fail('The tool input was not valid JSON. Send the call again with valid JSON.');
        continue;
      }
      const invalid = validateInput(tool, call.input);
      if (invalid) {
        fail(invalid);
        continue;
      }
      const summary = tool.summarize(call.input);
      if (needsApproval(tool, call.input, req.mode)) {
        const waiting: ToolEvent = { ...base, summary, status: 'waiting', detail: previewInput(tool, call.input) };
        req.onTool(waiting);
        const stopped = new Promise<boolean>((resolve) => {
          if (req.signal.aborted) resolve(false);
          else req.signal.addEventListener('abort', () => resolve(false), { once: true });
        });
        const allowed = req.approve ? await Promise.race([req.approve(waiting, req.signal), stopped]) : false;
        if (req.signal.aborted) {
          req.onTool({ ...base, summary, status: 'error', error: 'Stopped' });
          throw new Error('aborted');
        }
        if (!allowed) {
          fail('The user declined this action. Do not retry it; ask what they want instead.');
          continue;
        }
      }
      req.onTool({ ...base, summary, status: 'running' });
      try {
        // ask_user: the card turns into the question with its buttons, and the answer comes back as the result.
        const ask = req.answer
          ? async (q: AskQuestion): Promise<string> => {
              const waiting: ToolEvent = { ...base, summary, status: 'waiting', ask: q };
              req.onTool(waiting);
              const stopped = new Promise<null>((resolve) => {
                if (req.signal.aborted) resolve(null);
                else req.signal.addEventListener('abort', () => resolve(null), { once: true });
              });
              const given = await Promise.race([req.answer!(waiting, req.signal), stopped]);
              if (given === null || req.signal.aborted) throw new Error('aborted');
              req.onTool({ ...base, summary, status: 'running', ask: q });
              return given;
            }
          : undefined;
        const r = await raceAbort(
          tool.run(call.input, { signal: req.signal, workdir: req.workdir, chatId: req.chatId, agentId: req.agentId, spawn: (task) => runHelper(self, task), ask }),
          req.signal,
        );
        const blocksOut: ToolResultContentBlock[] = [{ text: capToolText(r.text || '(empty)') }];
        const images = (r.images ?? []).filter((img) => img.bytes.length);
        const blind = req.vision === false || noVision.has(req.modelId) || REFUSES_TOOL_IMAGES.test(req.modelId);
        if (images.length && blind) blocksOut.push({ text: await readFor(images, tool.title) });
        else for (const img of images) blocksOut.push({ image: { format: img.format, source: { bytes: img.bytes } } });
        req.onTool({ ...base, summary, status: r.isError ? 'error' : 'done', error: r.isError ? r.text : undefined, images: r.images, detail: r.detail });
        results.push({ toolResult: { toolUseId: call.toolUseId, status: r.isError ? 'error' : 'success', content: blocksOut } });
      } catch (e) {
        if (req.signal.aborted) {
          req.onTool({ ...base, summary, status: 'error', error: 'Stopped' });
          throw e;
        }
        fail(maskSecrets((e as Error).message));
      }
    }
    // Messages the user sent while the tools ran go to the model with their results.
    const sent = req.takeMessages?.() ?? [];
    const note: ContentBlock[] = sent.length ? await lateBlocks(sent) : [];
    const noteText = note.map((b) => b.text ?? '').filter(Boolean).join('\n\n');
    messages.push({
      role: 'user',
      content: textTools ? [{ text: resultsAsText(results, calls, tag) + (noteText ? `\n\n${noteText}` : '') }] : [...results, ...note],
    });
    // The same calls with the same results again and again means the model is stuck, so stop instead of spending steps.
    const step = JSON.stringify([
      calls.map((c) => [c.name, c.raw]),
      results.map((r) => r.toolResult?.content?.map((c) => c.text ?? (c.image ? 'image' : ''))),
    ]);
    repeats = step === lastStep ? repeats + 1 : 1;
    lastStep = step;
    if (repeats >= STUCK_REPEATS && !sent.length) {
      stuck = true;
      break;
    }
  }

  if (overBudget && req.budget) {
    const limit = formatUsd(req.budget.usd);
    req.onText(`\n\n[Stopped: this answer reached its spending limit of ${limit} (about ${formatUsd(req.budget.spent())} used, helpers included). Say "continue" to allow another ${limit}.]`);
  } else if (stuck) req.onText(`\n\n[Stopped: the same step ran ${STUCK_REPEATS} times in a row with the same result. Say "continue" to try another way.]`);
  else if (!finished && !req.signal.aborted) req.onText(`\n\n[Paused after ${maxSteps} steps, the safety limit for one answer. Say "continue" to keep going.]`);
  return { ...usage, steps: finished || stuck ? steps + 1 : steps, stopReason };
}
