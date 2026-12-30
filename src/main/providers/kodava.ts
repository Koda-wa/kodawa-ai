import type { ConverseStreamCommandInput, ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';
import type { ChatStreamer } from './types';

/** The local Kodava model, served by llama-server (`serve\serve.ps1 kodava`) with an OpenAI-style API. */
export const KODAVA_BASE_URL = 'http://127.0.0.1:8080/v1';

export async function kodavaStatus(): Promise<{ available: boolean; note?: string }> {
  try {
    const res = await fetch(`${KODAVA_BASE_URL}/models`, { signal: AbortSignal.timeout(800) });
    if (res.ok) return { available: true, note: 'Runs on this PC, no credits' };
    return { available: false, note: `Local server answered ${res.status}` };
  } catch {
    return { available: false, note: 'Start it with serve\\serve.ps1 kodava' };
  }
}

type ChatMessage = { role: string; content: string };
type Piece = { text: string } | { usage: { inputTokens: number | null; outputTokens: number | null } };

/** Streams one chat completion from the local server: text pieces as they come, then the token counts. */
async function* complete(messages: ChatMessage[], signal: AbortSignal, maxTokens?: number, stop?: string[]): AsyncGenerator<Piece> {
  const res = await fetch(`${KODAVA_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'kodava',
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(stop?.length ? { stop } : {}),
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    // The server says why (for example the context is too long); pass that on.
    const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);
    throw new Error(`Local Kodava server error ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const data = line.replace(/^data:\s*/, '').trim();
      if (!data || data === '[DONE]' || !line.startsWith('data:')) continue;
      let json: { choices?: Array<{ delta?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } | string };
      try {
        json = JSON.parse(data) as typeof json;
      } catch {
        continue; // Partial line; the rest arrives with the next chunk.
      }
      if (json.error) throw new Error(`Local Kodava server: ${typeof json.error === 'string' ? json.error : (json.error.message ?? 'error')}`);
      const text = json.choices?.[0]?.delta?.content;
      if (text) yield { text };
      if (json.usage) yield { usage: { inputTokens: json.usage.prompt_tokens ?? null, outputTokens: json.usage.completion_tokens ?? null } };
    }
  }
}

export const streamKodava: ChatStreamer = async ({ system, turns, signal, onText }) => {
  const messages = [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...turns.filter((t) => t.text.trim()).map((t) => ({ role: t.role, content: t.text })),
  ];
  let usage = { inputTokens: null as number | null, outputTokens: null as number | null };
  for await (const piece of complete(messages, signal)) {
    if ('text' in piece) onText(piece.text);
    else usage = piece.usage;
  }
  return usage;
};

/**
 * The local model in the shape of Bedrock's ConverseStream, so the agent loop can drive it with tools
 * (described in text: tool calling in llama-server depends on the model's chat template).
 */
export async function* kodavaSend(input: ConverseStreamCommandInput, signal: AbortSignal): AsyncGenerator<ConverseStreamOutput> {
  const textOf = (content: unknown) => ((content ?? []) as Array<{ text?: string }>).map((c) => c.text ?? '').join('');
  const messages: ChatMessage[] = [
    ...(input.system?.length ? [{ role: 'system', content: textOf(input.system) }] : []),
    ...(input.messages ?? []).map((m) => ({ role: String(m.role), content: textOf(m.content) })).filter((m) => m.content.trim()),
  ];
  let usage = { inputTokens: 0, outputTokens: 0 };
  for await (const piece of complete(messages, signal, input.inferenceConfig?.maxTokens, input.inferenceConfig?.stopSequences)) {
    if ('text' in piece) yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: piece.text } } } as ConverseStreamOutput;
    else usage = { inputTokens: piece.usage.inputTokens ?? 0, outputTokens: piece.usage.outputTokens ?? 0 };
  }
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
  yield { metadata: { usage: { ...usage, totalTokens: usage.inputTokens + usage.outputTokens }, metrics: { latencyMs: 0 } } } as ConverseStreamOutput;
}
