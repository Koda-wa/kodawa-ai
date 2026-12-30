import type { AskQuestion } from '@shared/ipc-types';
/** JSON-schema object describing a tool's input. */
export type JsonSchema = {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
};

/** The image formats Bedrock accepts. */
export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';

export interface ToolImage {
  format: ImageFormat;
  bytes: Uint8Array;
}

export interface ToolResult {
  /** Text the model reads. */
  text: string;
  /** Optional images the model sees (vision models) and the chat shows. */
  images?: ToolImage[];
  isError?: boolean;
  /** Shown to the user in the chat card only (not sent to the model). */
  detail?: string;
  /** Tokens spent inside the tool (helper agents), added to the message's total. */
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
}

export interface HelperTask {
  title: string;
  prompt: string;
}

export interface HelperResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

import type { ApprovalGroup } from '@shared/ipc-types';

/** Tools in these groups can be set to ask the user before every call. */
export type { ApprovalGroup };

export interface ToolContext {
  signal: AbortSignal;
  /** Folder of the chat's project, if it has one; relative paths and commands start there. */
  workdir?: string;
  /** Chat the call belongs to (a side chat's parent), for plans and the record of file changes. */
  chatId?: string;
  /** Set for a helper agent: its own id, so it gets a browser page of its own instead of sharing its chat's. */
  agentId?: string;
  /** Puts a question with options to the user and waits for the answer (only in a chat window, never for helpers). */
  ask?: (q: AskQuestion) => Promise<string>;
  /** Starts a helper agent on a sub-task (Ultracode). */
  spawn?: (task: HelperTask) => Promise<HelperResult>;
}

export interface Tool {
  /** Must match ^[a-zA-Z][a-zA-Z0-9_-]{0,63}$ (Bedrock rule). */
  name: string;
  /** One line for the chat card, e.g. "Open a web page". */
  title: string;
  description: string;
  inputSchema: JsonSchema;
  /** Short human text for the chat card, built from the input. */
  summarize: (input: Record<string, unknown>) => string;
  group?: ApprovalGroup;
  /** True when the user must approve this call first. */
  needsApproval?: (input: Record<string, unknown>) => boolean;
  run: (input: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

/**
 * Tools of one connected app that are offered by name only, so a request does not carry every tool of every app.
 * The model loads a group with tools_load (or by calling one of its tools) and uses it for the rest of the answer.
 */
export interface ToolGroup {
  id: string;
  title: string;
  /** One line: how many tools and a few of their names. */
  summary: string;
  tools: Tool[];
}
