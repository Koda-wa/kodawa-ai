import type { Message, ToolResultContentBlock } from '@aws-sdk/client-bedrock-runtime';

/** The most text one tool result may add to the conversation (about 30k tokens). */
export const MAX_TOOL_CHARS = 120_000;
/** Runs of base64 longer than this are binary data (a video, an archive), never something to read. */
const BASE64_RUN = /[A-Za-z0-9+/]{4000,}={0,2}/g;
/** Old tool results keep this much of their text once a run has to make room. */
const KEPT_CHARS = 1_500;
/** Tokens counted for one picture in the estimate. */
const IMAGE_TOKENS = 1_600;

/**
 * Tool output that fits the conversation: binary data is left out and very long text keeps its start and end,
 * with a note so the model asks for a smaller part instead.
 */
export function capToolText(text: string, max = MAX_TOOL_CHARS): string {
  // Real base64 mixes digits with small and capital letters; a long run of one kind of character is left alone.
  let s = text.replace(BASE64_RUN, (run) =>
    /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run) ? `[${Math.round((run.length * 0.75) / 1024)} KB of binary data left out]` : run,
  );
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  const cut = s.length - head - tail;
  s =
    `${s.slice(0, head)}\n\n[... ${cut.toLocaleString('en-US')} characters left out so the conversation stays within the model's limit. ` +
    `Ask for a smaller part: a line range, a search or a filter ...]\n\n${s.slice(-tail)}`;
  return s;
}

/** Context window of a model, in tokens, until Bedrock says otherwise. */
export function contextLimit(modelId: string, learned?: number): number {
  if (learned) return learned;
  if (/anthropic\.claude-(?:opus|sonnet)-(?:4-[6-9]|5)|anthropic\.claude-(?:fable|mythos)|anthropic\.claude-haiku-5/.test(modelId)) return 1_000_000;
  if (/anthropic\./.test(modelId)) return 200_000;
  if (/openai\.gpt-(?:5|6)/.test(modelId)) return 400_000;
  return 128_000;
}

/** The limit Bedrock reported in a refusal for a prompt that was too long, if the message names one. */
export function limitFromError(message: string): number | null {
  if (!/prompt is too long|context length|context window|maximum context|too many (?:input )?tokens|input is too long/i.test(message)) return null;
  const m = message.replace(/,/g, '').match(/>\s*(\d{4,8})\s*maximum|maximum (?:context length )?(?:is |of )?(\d{4,8})|limit of (\d{4,8})/i);
  const n = m ? Number(m[1] ?? m[2] ?? m[3]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function resultChars(c: ToolResultContentBlock): number {
  if (c.text !== undefined) return c.text.length;
  if (c.json !== undefined) return JSON.stringify(c.json).length;
  if (c.image) return IMAGE_TOKENS * 3;
  return 0;
}

/** A rough, generous token count of what a request sends (about three characters a token). */
export function estimateTokens(messages: Message[], extraChars = 0): number {
  let chars = extraChars;
  for (const m of messages) {
    for (const b of m.content ?? []) {
      if (b.text !== undefined) chars += b.text.length;
      else if (b.image) chars += IMAGE_TOKENS * 3;
      else if (b.document) chars += 30_000;
      else if (b.toolUse) chars += JSON.stringify(b.toolUse.input ?? {}).length + 50;
      else if (b.toolResult) for (const c of b.toolResult.content ?? []) chars += resultChars(c);
      else if (b.reasoningContent) chars += b.reasoningContent.reasoningText?.text?.length ?? 2_000;
    }
  }
  return Math.ceil(chars / 3);
}

/**
 * Makes room in a long run: tool results older than the last `keepLast` messages keep only the start of their
 * text, and their pictures become a short note. Returns how many results were shortened.
 */
export function shrinkOldResults(messages: Message[], keepLast: number): number {
  let shortened = 0;
  const end = Math.max(0, messages.length - keepLast);
  for (let i = 0; i < end; i++) {
    for (const b of messages[i]!.content ?? []) {
      const r = b.toolResult;
      if (!r?.content) continue;
      const size = r.content.reduce((n, c) => n + resultChars(c), 0);
      if (size <= KEPT_CHARS * 2) continue;
      const text = r.content.map((c) => c.text ?? (c.json !== undefined ? JSON.stringify(c.json) : '')).join('\n');
      const pictures = r.content.filter((c) => c.image).length;
      r.content = [
        {
          text:
            `${text.slice(0, KEPT_CHARS)}\n[... the rest of this earlier result${pictures ? ` and ${pictures} picture${pictures === 1 ? '' : 's'}` : ''} ` +
            'was left out to keep the conversation within the model limit. Run the tool again if you need it.]',
        },
      ];
      shortened++;
    }
  }
  return shortened;
}

/**
 * Shrinks the run until its estimate fits `budget` tokens, newest results last. Returns false when nothing more
 * can be shortened.
 */
export function fitTo(messages: Message[], budget: number, extraChars = 0): boolean {
  for (const keep of [12, 6, 2]) {
    if (estimateTokens(messages, extraChars) <= budget) return true;
    shrinkOldResults(messages, keep);
  }
  return estimateTokens(messages, extraChars) <= budget;
}
