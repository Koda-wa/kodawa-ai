import { explainBedrockError, projectFor, reviewProjectFor } from './bedrock/retention';
import type { ChatEvent, ChatLive, FilePart, MessagePart, SendInput, ToolPart } from '@shared/ipc-types';
import { isAgentModel, KODAVA_LOCAL_ID } from '@shared/models';
import { maskForModel, maskSecrets } from '@shared/mask';
import { splitSpoken } from '@shared/speech';
import { addMessage, chatParent, chatProject, chatTitle, createChat, getSetting, listMessages, setChatPrefs, touchChat } from './store/db';
import { trackHelper } from './panes/tasks';
import { loadImage, saveImage } from './store/images';
import { filesNote, saveAttachments, saveFileAttachments } from './attachments';
import { releaseAll } from './mcp/lease';
import type { ToolImage } from './tools/types';
import { refreshProjectRules } from './importers/rules';
import { systemPrompt } from './persona';
import { newUsage, runAgent, type LateMessage, type ToolEvent, type Usage } from './agent/loop';
import { runAgentApp } from './providers/agents';
import { callCost, spendLimitFrom } from './agent/budget';
import { kodavaSend } from './providers/kodava';
import { toolsFor } from './tools/setup';
import { modelInfo, modelRegion } from './bedrock/catalog';

const running = new Map<string, AbortController>();
/** The answer each running chat is building, so a reopened or reloaded window can show it again. */
const live = new Map<string, PartsBuilder>();
/** Messages sent to a chat while it answers; the answer takes them at its next step. */
/** Messages sent while a chat answers, with the pictures (image store addresses) and files they carry. */
const inbox = new Map<string, Array<{ text: string; input: SendInput; attached: string[]; files: FilePart[] }>>();

/** A user message's parts: its pictures, then its files, then its words; none for plain text. */
function userParts(text: string, attached: string[], files: FilePart[]): { parts: MessagePart[] } | Record<string, never> {
  if (!attached.length && !files.length) return {};
  return { parts: [...attached.map((src) => ({ type: 'image' as const, src })), ...files, ...(text ? [{ type: 'text' as const, text }] : [])] };
}
/** Calls waiting for the user's Allow / Deny, by toolUseId. */
const approvals = new Map<string, { chatId: string; resolve: (allow: boolean) => void }>();
/** ask_user questions waiting for the user, by tool call. */
const questions = new Map<string, { chatId: string; resolve: (answer: string | null) => void }>();

/** The user picked an option, or typed an answer, for a question the model asked. */
export function answerQuestion(toolUseId: string, answer: string): void {
  const q = questions.get(toolUseId);
  const text = answer.trim();
  if (!q || !text) return;
  q.resolve(text.slice(0, 4000));
}

function chatProjectId(chatId: string): string | null {
  return chatProject(chatId)?.id ?? null;
}

function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57)}...` : t || 'New chat';
}

/** Collects the answer as ordered parts (text runs and tool cards) while it streams. */
class PartsBuilder {
  readonly parts: MessagePart[] = [];

  text(delta: string): void {
    const last = this.parts[this.parts.length - 1];
    if (last?.type === 'text') last.text += delta;
    else this.parts.push({ type: 'text', text: delta });
  }

  tool(e: ToolEvent): ToolPart {
    const images = e.images?.map((img) => saveImage(img.bytes, img.format).url);
    const existing = this.parts.find((p): p is ToolPart => p.type === 'tool' && p.toolUseId === e.toolUseId);
    const part: ToolPart = {
      type: 'tool',
      toolUseId: e.toolUseId,
      name: e.name,
      title: e.title,
      summary: e.summary,
      status: e.status,
      ...(e.error ? { error: e.error } : {}),
      ...(e.detail ? { detail: e.detail } : {}),
      ...(images?.length ? { images } : existing?.images ? { images: existing.images } : {}),
      ...(e.ask ? { ask: e.ask } : existing?.ask ? { ask: existing.ask } : {}),
    };
    if (existing) Object.assign(existing, part);
    else this.parts.push(part);
    return part;
  }

  plainText(): string {
    return this.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('').trim();
  }
}

const SIDE_CONTEXT_CHARS = 20_000;
const SIDE_MESSAGE_CHARS = 1_500;

/** The main conversation, newest last, for a side chat about it. */
function sideChatContext(parentId: string): string {
  const msgs = listMessages(parentId);
  const blocks: string[] = [];
  let total = 0;
  for (let i = msgs.length - 1; i >= 0 && total < SIDE_CONTEXT_CHARS; i--) {
    const m = msgs[i]!;
    const tools = (m.parts ?? []).flatMap((p) => (p.type === 'tool' ? [`[${p.title}: ${p.summary}]`] : [])).join(' ');
    const body = (m.role === 'assistant' ? splitSpoken(m.content).shown : m.content).trim();
    let block = `${m.role === 'user' ? 'User' : 'Assistant'}: ${body}${tools ? `\n${tools}` : ''}`;
    if (block.length > SIDE_MESSAGE_CHARS) block = `${block.slice(0, SIDE_MESSAGE_CHARS)} [...]`;
    blocks.unshift(block);
    total += block.length;
  }
  const title = chatTitle(parentId) ?? 'the main chat';
  return (
    `\n\n# Side chat\nThis is a side chat next to the user's main conversation "${title}". Answer questions about it and help ` +
    'without steering the main conversation; the user reads you in a narrow pane, so keep answers short. ' +
    `The main conversation${blocks.length < msgs.length ? ' (its latest part)' : ''}:\n\n<main_conversation>\n${maskForModel(blocks.join('\n\n'))}\n</main_conversation>`
  );
}

/** A user message as the model reads it: its words, then where its attached files are. */
function withFiles(content: string, parts: MessagePart[] | null): string {
  const files = (parts ?? []).filter((p): p is FilePart => p.type === 'file');
  const note = filesNote(files);
  return note ? (content ? `${content}\n\n${note}` : note) : content;
}

/** The pictures a user message carries, read back from the image store; missing files are skipped. */
function attachedImages(parts: MessagePart[]): ToolImage[] {
  return parts.flatMap((p) => {
    const img = p.type === 'image' ? loadImage(p.src) : null;
    return img ? [img] : [];
  });
}

/**
 * Saves the user message, runs the model (with tools for Bedrock models) and streams events through
 * `emit`. Returns as soon as the chat exists; the answer continues in the background.
 */
export function sendMessage(input: SendInput, emit: (e: ChatEvent) => void): { chatId: string; queued?: boolean; answered?: boolean } {
  const text = input.text.trim();
  const pictures = input.images ?? [];
  const uploads = input.files ?? [];
  if (!text && !pictures.length && !uploads.length) throw new Error('Message is empty.');
  // Checked and saved before the chat exists, so a bad picture or file never leaves an empty chat behind.
  const attached = saveAttachments(pictures);
  const files = saveFileAttachments(uploads);
  const parentFor = input.chatId ? null : (input.parentId ?? null);
  const chatId = input.chatId ?? createChat(titleFrom(text || files[0]?.name || 'Image'), input.modelId, parentFor ? (chatProjectId(parentFor) ?? null) : (input.projectId ?? null), parentFor);
  // A side chat records its file changes and helpers under the chat it is about.
  const parentId = chatParent(chatId);
  const ownerId = parentId ?? chatId;
  // A side chat works in its main chat's project, which may have been moved since the side chat was created.
  const found = chatProject(ownerId);
  // Rule files may have changed since the last message; three stat calls tell.
  const project = found ? refreshProjectRules(found) : null;
  // A message typed while the model waits for an answer to its question is that answer.
  const asked = [...questions.entries()].find(([, q]) => q.chatId === chatId);
  if (asked && running.has(chatId) && text) {
    asked[1].resolve(text.slice(0, 4000));
    return { chatId, answered: true };
  }
  if (running.has(chatId)) {
    // The running answer reads it at its next step, or it starts the next answer if this one ends first.
    inbox.set(chatId, [...(inbox.get(chatId) ?? []), { text, input, attached, files }]);
    return { chatId, queued: true };
  }

  // The chat keeps the settings it was last sent with, so reopening it later brings them back.
  setChatPrefs(chatId, input.modelId, { effort: input.effort, mode: input.mode, toolsets: input.toolsets });
  addMessage({
    chatId,
    role: 'user',
    content: text,
    modelId: null,
    ...userParts(text, attached, files),
  });
  touchChat(chatId, input.modelId);

  const controller = new AbortController();
  running.set(chatId, controller);
  const turns = listMessages(chatId).map((m) => ({
    role: m.role,
    text: m.role === 'assistant' ? splitSpoken(m.content).shown : withFiles(m.content, m.parts),
    ...(m.role === 'user' && m.parts?.some((p) => p.type === 'image') ? { images: attachedImages(m.parts) } : {}),
  }));
  let parts = new PartsBuilder();
  live.set(chatId, parts);
  const onText = (delta: string) => {
    parts.text(delta);
    emit({ chatId, type: 'delta', text: delta });
  };

  void (async () => {
    emit({ chatId, type: 'start', messageId: '' });
    const usage = newUsage();
    // What this answer has cost so far, helpers and image readings included. Unlike `usage`, it is never reset mid-run.
    const spent = { usd: 0 };
    // The live meter under the answer: exact tokens of finished steps plus an estimate for the step still streaming.
    const meter = { startedAt: Date.now(), input: 0, cached: 0, output: 0, streamed: 0, sent: 0, offline: false };
    const progress = (force = false) => {
      const now = Date.now();
      if (!force && now - meter.sent < 250) return;
      meter.sent = now;
      const { startedAt, input, cached, output, streamed, offline } = meter;
      emit({ chatId, type: 'progress', startedAt, input, cached, output: output + Math.round(streamed / 4), usd: spent.usd, offline });
    };
    const charge = (delta: Usage) => {
      spent.usd += callCost(input.modelId, delta);
      meter.input += delta.inputTokens + delta.cacheReadTokens + delta.cacheWriteTokens;
      meter.cached += delta.cacheReadTokens;
      meter.output += delta.outputTokens;
      meter.streamed = 0;
      progress(true);
    };
    progress(true);
    let failed = false;
    /** Hands the waiting messages to the answer: what it said so far is saved as its own message, then the user's, so history keeps the real order. */
    const takeMessages = (): LateMessage[] => {
      const waiting = inbox.get(chatId);
      if (!waiting?.length) return [];
      inbox.delete(chatId);
      try {
        if (parts.parts.length) {
          addMessage({ chatId, role: 'assistant', content: parts.plainText(), parts: parts.parts, modelId: input.modelId, ...usage });
          Object.assign(usage, newUsage());
        }
        for (const w of waiting) addMessage({ chatId, role: 'user', content: w.text, modelId: null, ...userParts(w.text, w.attached, w.files) });
      } catch {
        // The chat was deleted while it ran.
      }
      parts = new PartsBuilder();
      live.set(chatId, parts);
      emit({ chatId, type: 'turn' });
      return waiting.map((w) => ({
        text: withFiles(w.text, w.files),
        images: w.attached.flatMap((src) => {
          const img = loadImage(src);
          return img ? [img] : [];
        }),
      }));
    };
    try {
      {
        // Every model gets the tools: Bedrock models natively (or in text when they lack tool use),
        // the local Kodava model in text through its OpenAI-style server.
        const local = input.modelId === KODAVA_LOCAL_ID;
        const offered = await toolsFor(input.toolsets, input.mode);
        const tools = offered.tools.filter((t) => !(parentId && t.name === 'plan_update'));
        const base = systemPrompt(true, project, input.voiceReply, { mode: input.mode, ultracode: !!input.toolsets?.ultracode, plan: !parentId });
        // Agent apps (Antigravity and others, on the user's own account) run the answer with their own tools.
        await (isAgentModel(input.modelId) ? runAgentApp : runAgent)({
          ...(local ? { send: async (i: Parameters<typeof kodavaSend>[0], s: AbortSignal) => kodavaSend(i, s), textTools: true } : {}),
          modelId: input.modelId,
          system: parentId ? base + sideChatContext(parentId) : base,
          chatId: ownerId,
          onHelper: (state, stop) => trackHelper(ownerId, state, stop),
          // Helpers report to the main agent: no voice style and no Ultracode instructions for them.
          helperSystem: systemPrompt(true, project, undefined, { mode: input.mode, plan: false }),
          toolGroups: offered.groups,
          usage,
          onUsage: charge,
          onStream: (chars) => {
            meter.streamed += chars;
            progress();
          },
          onOffline: (offline) => {
            meter.offline = offline;
            if (offline) meter.streamed = 0;
            progress(true);
          },
          budget: { usd: spendLimitFrom(getSetting('spendLimitUsd')), spent: () => spent.usd },
          vision: local ? false : (await modelInfo(input.modelId))?.inputs?.includes('image') ?? true,
          effort: input.effort,
          mode: input.mode,
          region: local ? undefined : await modelRegion(input.modelId),
          project: local ? undefined : await projectFor(input.modelId),
          reviewProject: local ? undefined : reviewProjectFor,
          workdir: project?.folder ?? undefined,
          turns,
          tools,
          signal: controller.signal,
          takeMessages,
          onText,
          onTool: (e) => {
            const part = parts.tool(e);
            emit({ chatId, type: e.status === 'waiting' ? 'approval' : 'tool', part });
          },
          answer: (e, signal) =>
            new Promise<string | null>((resolve) => {
              const drop = () => {
                questions.delete(e.toolUseId);
                resolve(null);
              };
              if (signal?.aborted) return drop();
              questions.set(e.toolUseId, {
                chatId,
                resolve: (given) => {
                  signal?.removeEventListener('abort', drop);
                  questions.delete(e.toolUseId);
                  resolve(given);
                },
              });
              signal?.addEventListener('abort', drop, { once: true });
            }),
          approve: (e, signal) =>
            new Promise<boolean>((resolve) => {
              // A stopped helper (or chat) releases its pending approval.
              const drop = () => {
                approvals.delete(e.toolUseId);
                resolve(false);
              };
              if (signal?.aborted) return drop();
              approvals.set(e.toolUseId, {
                chatId,
                resolve: (allow) => {
                  signal?.removeEventListener('abort', drop);
                  resolve(allow);
                },
              });
              signal?.addEventListener('abort', drop, { once: true });
            }),
        });
      }
      const saved = addMessage({ chatId, role: 'assistant', content: parts.plainText(), parts: parts.parts, modelId: input.modelId, ...usage });
      emit({ chatId, type: 'done', messageId: saved.id, ...usage });
    } catch (e) {
      const aborted = controller.signal.aborted;
      failed = !aborted;
      if (aborted) parts.text('\n\n[stopped]');
      // Cards still waiting or running are saved as stopped, so history never shows live buttons.
      for (const p of parts.parts) if (p.type === 'tool' && (p.status === 'waiting' || p.status === 'running')) Object.assign(p, { status: 'error', error: 'Stopped' });
      let savedId = '';
      try {
        // Tokens used before the stop or error still count.
        if (parts.parts.length) savedId = addMessage({ chatId, role: 'assistant', content: parts.plainText(), parts: parts.parts, modelId: input.modelId, ...usage }).id;
      } catch {
        // The chat was deleted while it ran.
      }
      if (aborted) emit({ chatId, type: 'done', messageId: savedId, inputTokens: null, outputTokens: null });
      else {
        // KODAWA_DEBUG=1 prints the error class and AWS request id, which the chat message leaves out.
        const err = e as Error & { $metadata?: { requestId?: string; httpStatusCode?: number } };
        if (process.env.KODAWA_DEBUG) console.error(`[chat] ${err.name}: ${maskSecrets(err.message)} (status ${err.$metadata?.httpStatusCode ?? '-'}, request ${err.$metadata?.requestId ?? '-'})`);
        emit({ chatId, type: 'error', message: explainBedrockError(maskSecrets(err.message)) });
      }
    } finally {
      running.delete(chatId);
      live.delete(chatId);
      // The answer ended: its hold on the user's Zen and desktop goes to whichever chat needs them next.
      releaseAll(ownerId);
      try {
        touchChat(chatId, input.modelId);
      } catch {
        // The chat was deleted while it ran.
      }
      const left = inbox.get(chatId);
      inbox.delete(chatId);
      if (left?.length) {
        try {
          // Sent too late for this answer: they start the next one with the latest settings. After a stop or an error they stay in
          // the chat unanswered.
          if (!controller.signal.aborted && !failed) {
            // Every waiting message's pictures and files go with the next answer.
            const images = left.flatMap((w) => w.input.images ?? []);
            const files = left.flatMap((w) => w.input.files ?? []);
            sendMessage({ ...left[left.length - 1]!.input, chatId, text: left.map((w) => w.text).join('\n\n'), images, files }, emit);
          } else for (const w of left) addMessage({ chatId, role: 'user', content: w.text, modelId: null, ...userParts(w.text, w.attached, w.files) });
        } catch {
          // The chat was deleted while it ran.
        }
        emit({ chatId, type: 'turn' });
      }
    }
  })();

  return { chatId };
}

export function abortChat(chatId: string): void {
  running.get(chatId)?.abort();
  for (const [id, a] of approvals) {
    if (a.chatId === chatId) {
      approvals.delete(id);
      a.resolve(false);
    }
  }
}

/** Stops every running chat (on quit), so commands they started are killed too. */
export function abortAll(): void {
  for (const id of [...running.keys()]) abortChat(id);
}

/** Whether a chat is answering right now, and what it has so far (with any approval waiting). */
/** Chats with an answer running now, so a reloaded window can mark them in the sidebar. */
export function runningChatIds(): string[] {
  return [...running.keys()];
}

export function chatLive(chatId: string): ChatLive {
  const parts = live.get(chatId);
  return { running: running.has(chatId), parts: parts ? structuredClone(parts.parts) : [], queued: (inbox.get(chatId) ?? []).map((w) => w.text) };
}

export function answerApproval(toolUseId: string, allow: boolean): void {
  const a = approvals.get(toolUseId);
  if (!a) return;
  approvals.delete(toolUseId);
  a.resolve(allow);
}
