import { createHash } from 'node:crypto';
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { nativeImage } from 'electron';
import { listModels, modelRegion } from '../bedrock/catalog';
import { runtimeClient } from '../bedrock/clients';
import type { ToolImage } from '../tools/types';
import type { ImageReading } from './loop';

/** Claude models that read screenshots well, in the order they are tried. */
const READERS = [/claude-sonnet-5-6/, /claude-sonnet-5-5/, /claude-haiku-5-5/, /claude-sonnet-5\b/, /claude-opus-5-5/, /claude-haiku-4-5/, /claude-sonnet-4/];
/** Claude sees about this many pixels on the long side; larger images only cost upload time. */
const LONG_SIDE = 1568;

let reader: Promise<{ id: string; label: string } | null> | null = null;
/** Readings by picture, so an attachment still in the chat history is not read (and paid for) again on every message. */
const readings = new Map<string, ImageReading>();
const KEEP_READINGS = 200;

function pickReader(): Promise<{ id: string; label: string } | null> {
  reader ??= listModels()
    .then((models) => {
      for (const re of READERS) {
        const m = models.find((x) => re.test(x.id) && x.available !== false && (x.inputs ?? ['image']).includes('image'));
        if (m) return { id: m.id, label: m.label };
      }
      return null;
    })
    .catch(() => {
      reader = null;
      return null;
    });
  return reader;
}

/** A screenshot made small enough to send quickly; formats Electron cannot decode are sent as they are. */
function shrink(img: ToolImage): ToolImage {
  try {
    const n = nativeImage.createFromBuffer(Buffer.from(img.bytes));
    const { width, height } = n.getSize();
    if (!width || Math.max(width, height) <= LONG_SIDE) return img;
    const scaled = width >= height ? n.resize({ width: LONG_SIDE, quality: 'best' }) : n.resize({ height: LONG_SIDE, quality: 'best' });
    return { format: 'jpeg', bytes: scaled.toJPEG(85) };
  } catch {
    return img;
  }
}

/**
 * Lets a model that cannot see images use a screenshot anyway: a Claude model reads the images and writes down what they show,
 * every readable text included, and that description goes to the model instead.
 */
export async function readImages(
  images: ToolImage[],
  context: { question: string; tool: string; fromUser?: boolean },
  signal: AbortSignal,
): Promise<ImageReading | null> {
  if (!images.length) return null;
  const hash = createHash('sha256').update(context.fromUser ? 'user' : context.tool);
  for (const img of images) hash.update(img.bytes);
  const key = hash.digest('hex');
  const known = readings.get(key);
  if (known) return { ...known, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };
  const r = await pickReader();
  if (!r) return null;
  const client = await runtimeClient(await modelRegion(r.id));
  const one = images.length === 1;
  const source = context.fromUser
    ? `The user attached the image${one ? '' : 's'} above to their message.`
    : `It used the tool "${context.tool}", which returned the image${one ? '' : 's'} above.`;
  const prompt =
    `Another AI model that cannot see images is helping the user, who asked: "${context.question.slice(0, 600)}". ` +
    `${source} Describe what ${one ? 'it shows' : 'they show'} so that model can answer. Start with one line saying what the picture is. ` +
    'Then write down every piece of readable text exactly as it appears (window titles, browser tabs, the address bar, headings, ' +
    'menus, buttons, numbers, error messages), grouped by area from top to bottom, and describe anything else that matters ' +
    '(layout, colours, people, objects, charts). Say plainly what you cannot read; never guess.';
  const res = await client.send(
    new ConverseCommand({
      modelId: r.id,
      messages: [{ role: 'user', content: [...images.map(shrink).map((img) => ({ image: { format: img.format, source: { bytes: img.bytes } } })), { text: prompt }] }],
      inferenceConfig: { maxTokens: 2500 },
    }),
    { abortSignal: signal },
  );
  const text = (res.output?.message?.content ?? [])
    .map((c) => c.text ?? '')
    .join('')
    .trim();
  if (!text) return null;
  const u = res.usage;
  const reading: ImageReading = {
    text,
    reader: r.label,
    usage: { inputTokens: u?.inputTokens ?? 0, outputTokens: u?.outputTokens ?? 0, cacheReadTokens: u?.cacheReadInputTokens ?? 0, cacheWriteTokens: u?.cacheWriteInputTokens ?? 0 },
  };
  if (readings.size >= KEEP_READINGS) readings.delete(readings.keys().next().value as string);
  readings.set(key, reading);
  return reading;
}
