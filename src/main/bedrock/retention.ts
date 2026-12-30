import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  GetAccountDataRetentionCommand,
  ListProjectsCommand,
  type ProjectSummary,
} from '@aws-sdk/client-bedrock';
import type { RetentionStatus } from '@shared/ipc-types';
import { maskSecrets } from '@shared/mask';
import { getSetting, setSetting } from '../store/db';
import { loadAws } from '../store/secrets';
import { controlClient } from './clients';

/*
 * Some models (Claude Fable, Claude Opus 5.6) need Bedrock's "AWS review" data retention, but setting that for
 * the whole account makes other models (GPT-6.3 Astra) refuse requests. So those models run in a Bedrock project
 * of their own that has that mode, and the account keeps its own setting. Only their requests are retained
 * (inside AWS, up to 30 days, for safety review); nothing goes to the model's maker.
 */

const PROJECT_NAME = 'kodawa-fable';
const REVIEW = /anthropic\.claude-(?:fable|mythos|opus-5-6)/;
/** Models Bedrock refused without AWS review retention, learned while chatting and kept across restarts. */
const LEARNED_KEY = 'reviewModels';

function learned(): Set<string> {
  try {
    const v = JSON.parse(getSetting(LEARNED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** The model runs only with AWS review retention, by name or because Bedrock said so before. */
export function needsReview(modelId: string): boolean {
  return REVIEW.test(modelId) || learned().has(modelId);
}

/** True for Bedrock's refusal of a model that needs AWS review retention. */
export function isRetentionError(message: string): boolean {
  return /data retention mode/i.test(message);
}

/**
 * Bedrock refused this model without AWS review retention: remember that, and return the review project to send
 * it through (undefined when the user has not allowed such models).
 */
export async function reviewProjectFor(modelId: string): Promise<string | undefined> {
  const list = learned();
  if (!list.has(modelId) && !REVIEW.test(modelId)) {
    list.add(modelId);
    setSetting(LEARNED_KEY, JSON.stringify([...list]));
  }
  return projectFor(modelId, true);
}

let cached: { at: number; id: string | null } | null = null;
const CACHE_MS = 10 * 60 * 1000;

async function findProject(): Promise<ProjectSummary | null> {
  const client = await controlClient();
  let nextToken: string | undefined;
  do {
    const page = await client.send(new ListProjectsCommand({ statusFilter: 'active', nextToken }), { abortSignal: AbortSignal.timeout(8000) });
    const found = page.projectSummaries?.find((p) => p.name === PROJECT_NAME);
    if (found) return found;
    nextToken = page.nextToken;
  } while (nextToken);
  return null;
}

/** Bedrock's answer about the review project; a lookup that failed (offline, a timeout) throws and is not remembered. */
async function lookUp(): Promise<string | null> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const p = await findProject();
      const entry = { at: Date.now(), id: p?.dataRetention?.mode === 'aws_review' ? (p.id ?? null) : null };
      cached = entry;
      return entry.id;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw last;
}

/**
 * The project requests of review-only models go through, or undefined for other models (or when they are off).
 * `fresh` skips the remembered answer, for a request Bedrock just refused without one.
 */
export async function projectFor(modelId: string, fresh = false): Promise<string | undefined> {
  if (!needsReview(modelId)) return undefined;
  const entry = cached;
  if (!fresh && entry && Date.now() - entry.at <= CACHE_MS) return entry.id ?? undefined;
  try {
    return (await lookUp()) ?? undefined;
  } catch {
    // Bedrock did not answer: keep using a project found before rather than sending the request without one.
    return entry?.id ?? undefined;
  }
}

export async function retentionStatus(): Promise<RetentionStatus> {
  const region = (await loadAws())?.region ?? '';
  try {
    const [account, project] = await Promise.all([(await controlClient()).send(new GetAccountDataRetentionCommand({})), findProject()]);
    const fableAllowed = project?.dataRetention?.mode === 'aws_review' || ['aws_review', 'provider_data_share'].includes(account.mode ?? '');
    return { region, mode: project ? `account ${account.mode ?? 'inherit'}, Fable project aws_review` : (account.mode ?? 'inherit'), fableAllowed };
  } catch (e) {
    return { region, mode: null, fableAllowed: false, error: maskSecrets((e as Error).message) };
  }
}

/** Turns Claude Fable on (creates its project) or off (archives it). Only the user calls this, from Settings. */
export async function allowFable(allow: boolean): Promise<RetentionStatus> {
  const client = await controlClient();
  const existing = await findProject();
  if (allow && !existing) await client.send(new CreateProjectCommand({ name: PROJECT_NAME, dataRetention: { mode: 'aws_review' } }));
  if (!allow && existing) await client.send(new ArchiveProjectCommand({ projectIdentifier: existing.id }));
  cached = null;
  return retentionStatus();
}

/** Plain-language replacement for Bedrock's retention error on review-only models. */
export function explainBedrockError(message: string): string {
  if (isRetentionError(message)) {
    return (
      'This model needs Bedrock data retention set to "AWS review" (AWS may keep its chats for up to 30 days ' +
      'for safety review; nothing is shared with the model maker). Turn on "Allow Claude Fable and Opus 5.6" in Settings, Amazon Bedrock.'
    );
  }
  if (/unable to process your request|InternalServer|ServiceUnavailable|ModelNotReady/i.test(message)) {
    return 'Bedrock had a temporary problem with this request and it still failed after three tries. Send the message again in a moment.';
  }
  return message;
}
