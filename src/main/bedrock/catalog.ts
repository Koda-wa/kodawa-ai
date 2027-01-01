import { ListFoundationModelsCommand, ListInferenceProfilesCommand, type FoundationModelSummary } from '@aws-sdk/client-bedrock';
import { buildCatalog, modelKey, prettyLabel, providerOf, toModalities, type ExtraModel, type Modality, type ModelInfo } from '@shared/models';
import { loadAws } from '../store/secrets';
import { controlClient } from './clients';
import { kodavaStatus } from '../providers/kodava';
import { agentModels } from '../providers/agents';

let cached: { at: number; models: ModelInfo[]; ttl: number } | null = null;
const TTL_MS = 10 * 60 * 1000;
/** A list missing a region (it failed or timed out) is kept only briefly, so the next open tries again. */
const PARTIAL_TTL_MS = 60 * 1000;
const REGION_TIMEOUT_MS = 8000;
/** Last region seen for each model, so a model keeps working while one region's list is unavailable. */
const lastRegion = new Map<string, string>();
/** Regions checked for models the home region does not have, nearest first. */
const EXTRA_REGIONS = ['ap-south-1', 'us-east-1'];

async function profileIds(region?: string): Promise<string[]> {
  const ids: string[] = [];
  let nextToken: string | undefined;
  do {
    const page = await (await controlClient(region)).send(new ListInferenceProfilesCommand({ maxResults: 100, nextToken }), { abortSignal: AbortSignal.timeout(REGION_TIMEOUT_MS) });
    for (const p of page.inferenceProfileSummaries ?? []) if (p.inferenceProfileId && p.status === 'ACTIVE') ids.push(p.inferenceProfileId);
    nextToken = page.nextToken;
  } while (nextToken);
  return ids;
}

async function foundationModels(region: string): Promise<FoundationModelSummary[]> {
  const r = await (await controlClient(region)).send(new ListFoundationModelsCommand({ byOutputModality: 'TEXT' }), { abortSignal: AbortSignal.timeout(REGION_TIMEOUT_MS) });
  return r.modelSummaries ?? [];
}

const isChat = (m: FoundationModelSummary) =>
  !!m.modelId && m.modelLifecycle?.status === 'ACTIVE' && (m.inputModalities ?? []).includes('TEXT') && (m.outputModalities ?? []).includes('TEXT');

/**
 * Chat models one region offers beyond its inference profiles: on-demand models called by their own ID, and
 * cross-region profiles (such as us.meta.*) for models that have no on-demand entry. Names come from the model list.
 */
export function extrasFor(region: string, models: FoundationModelSummary[], profiles: string[]): ExtraModel[] {
  const chat = models.filter(isChat);
  const byKey = new Map(models.filter((m) => m.modelId).map((m) => [modelKey(m.modelId!), m]));
  const out: ExtraModel[] = [];
  for (const m of chat) {
    if (!(m.inferenceTypesSupported ?? []).includes('ON_DEMAND')) continue;
    out.push({ id: m.modelId!, label: (m.modelName ?? prettyLabel(m.modelId!)).trim(), provider: m.providerName ?? providerOf(m.modelId!), region, inputs: toModalities(m.inputModalities) });
  }
  for (const id of profiles) {
    const fm = byKey.get(modelKey(id));
    // Only profiles of active chat models that have no on-demand entry; legacy ones are refused by Bedrock.
    if (!fm || !isChat(fm) || (fm.inferenceTypesSupported ?? []).includes('ON_DEMAND')) continue;
    out.push({ id, label: (fm.modelName ?? prettyLabel(id)).trim(), provider: fm.providerName ?? providerOf(id), region, inputs: toModalities(fm.inputModalities) });
  }
  return out;
}

/** Inputs of every model in a region's list, by modelKey. */
function modalitiesOf(models: FoundationModelSummary[]): Map<string, Modality[]> {
  const out = new Map<string, Modality[]>();
  for (const m of models) {
    const inputs = toModalities(m.inputModalities);
    if (m.modelId && inputs) out.set(modelKey(m.modelId), inputs);
  }
  return out;
}

let inflight: Promise<ModelInfo[]> | null = null;
/** Bumped when keys or region change, so a slow fetch for the old ones cannot overwrite the cache. */
let generation = 0;

export function resetModelCache(): void {
  generation++;
  cached = null;
  inflight = null;
}

/**
 * A list fetched while the internet was down (or a region did not answer) misses models, and the window only asks
 * once. So the list is fetched again in the background until it is complete, and the window hears when it changed.
 */
let changed: (() => void) | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const RETRY_FIRST_MS = 15_000;
const RETRY_MAX_MS = 2 * 60_000;
let retryMs = RETRY_FIRST_MS;

export function onModelListChanged(listener: (() => void) | null): void {
  changed = listener;
}

const idsOf = (models: ModelInfo[]) => models.map((m) => m.id).join('\n');

function retryLater(): void {
  if (retryTimer || !changed) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // Each try waits longer than the one before, up to two minutes.
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    const before = cached ? idsOf(cached.models) : '';
    void listModels(true)
      .then((models) => {
        if (idsOf(models) !== before) changed?.();
      })
      // fetchModels schedules the next try itself while the list is still partial.
      .catch(() => undefined);
  }, retryMs);
  retryTimer.unref?.();
}

async function fetchModels(): Promise<ModelInfo[]> {
  const gen = generation;
  const aws = await loadAws();
  const home = aws?.region ?? '';
  let partial = false;
  let homeIds: string[] = [];
  try {
    homeIds = home ? await profileIds() : [];
  } catch {
    // Offline or bad keys: still offer the local model and whatever other regions answer.
    partial = true;
  }
  // Other regions are best effort: one that fails (no access, network) just adds nothing.
  const regions = [home, ...EXTRA_REGIONS.filter((r) => r !== home)].filter(Boolean);
  let homeModalities = new Map<string, Modality[]>();
  const extraLists = await Promise.all(
    regions.map(async (region) => {
      try {
        const [models, ids] = await Promise.all([foundationModels(region), region === home ? Promise.resolve([] as string[]) : profileIds(region)]);
        if (region === home) homeModalities = modalitiesOf(models);
        return extrasFor(region, models, ids);
      } catch {
        partial = true;
        return [];
      }
    }),
  );
  const models = [
    ...buildCatalog(homeIds, await kodavaStatus(), extraLists.flat(), homeModalities).map((m) => (m.region === home ? { ...m, region: undefined, note: undefined } : m)),
    // Agent apps the user signed in to with their own account, from the last check in Settings.
    ...agentModels(),
  ];
  if (gen === generation) {
    for (const m of models) if (m.region) lastRegion.set(m.id, m.region);
    cached = { at: Date.now(), models, ttl: partial ? PARTIAL_TTL_MS : TTL_MS };
    // Without AWS keys there is nothing more to fetch.
    if (partial && aws) retryLater();
    else if (!partial) retryMs = RETRY_FIRST_MS;
  }
  return models;
}

export async function listModels(refresh = false): Promise<ModelInfo[]> {
  if (!refresh && cached && Date.now() - cached.at < cached.ttl) {
    // The local server can start or stop at any time, so its state is always fresh.
    const kodava = await kodavaStatus();
    return cached.models.map((m) => (m.local ? { ...m, available: kodava.available, note: kodava.note } : m));
  }
  if (refresh) inflight = null;
  inflight ??= fetchModels().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** The cached entry for a model; never waits for a refresh when an older list exists. */
export async function modelInfo(modelId: string): Promise<ModelInfo | undefined> {
  if (cached) {
    if (Date.now() - cached.at >= cached.ttl) void listModels().catch(() => undefined);
    return cached.models.find((m) => m.id === modelId);
  }
  const models = await listModels().catch(() => [] as ModelInfo[]);
  return models.find((m) => m.id === modelId);
}

/** Region a model is served from, or undefined for the saved region. */
export async function modelRegion(modelId: string): Promise<string | undefined> {
  const listed = await modelInfo(modelId);
  if (listed) return listed.region;
  // Not in the current list (a region failed to load): use where it was last seen, then its ID's geography.
  if (lastRegion.has(modelId)) return lastRegion.get(modelId);
  if (modelId.startsWith('us.')) return 'us-east-1';
  if (modelId.startsWith('apac.')) return 'ap-south-1';
  return undefined;
}
