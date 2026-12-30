/** A chat model the app can talk to. */
export interface ModelInfo {
  /** Bedrock inference-profile ID, or `kodava-local` for the local model. */
  id: string;
  label: string;
  provider: string;
  pinned: boolean;
  /** True for models that run on this PC and cost no credits. */
  local: boolean;
  /** False when the model is listed but cannot be reached right now (e.g. local server off). */
  available: boolean;
  note?: string;
  /** AWS Region to call; unset means the region saved in Settings. */
  region?: string;
  /** What the model takes in (from Bedrock's model list); unknown when missing. */
  inputs?: Modality[];
  /** True for models that think before answering (reasoning). */
  thinks?: boolean;
}

export type Modality = 'text' | 'image' | 'video' | 'audio';

/** Bedrock modality names to ours. */
export function toModalities(list: readonly string[] | undefined): Modality[] | undefined {
  if (!list?.length) return undefined;
  const out = new Set<Modality>();
  for (const m of list) {
    const v = m.toUpperCase();
    if (v === 'TEXT') out.add('text');
    else if (v === 'IMAGE') out.add('image');
    else if (v === 'VIDEO') out.add('video');
    else if (v === 'SPEECH' || v === 'AUDIO') out.add('audio');
  }
  return [...out];
}

/** Model families on Bedrock that reason before answering. */
export function thinks(id: string): boolean {
  return /claude-(?:opus|sonnet)-4-[6-9]|claude-(?:opus|sonnet|haiku)-5|claude-fable|claude-mythos|gpt-5|gpt-6|gpt-oss|grok-4|kimi-k2-thinking|kimi-k2\.5|kimi-k3|glm-4\.7|glm-5|deepseek\.(r1|v3)|minimax-m2|magistral|nemotron-nano-3|ergo|nova-2-lite/i.test(id);
}

export const KODAVA_LOCAL_ID = 'kodava-local';

/** Models of agent apps signed in with the user's own account: "agent:<app>:<model>". */
export const AGENT_PREFIX = 'agent:';
export const isAgentModel = (id: string | null | undefined): boolean => !!id && id.startsWith(AGENT_PREFIX);

/** Shown first, in this order. */
export const PINNED_IDS = ['global.openai.gpt-6.3-astra', 'global.anthropic.claude-opus-5-6', 'global.anthropic.claude-fable-5-2', KODAVA_LOCAL_ID];

const PROVIDER_ORDER = ['OpenAI', 'Anthropic', 'Kodava', 'xAI', 'Moonshot AI', 'Z.AI', 'Amazon', 'TwelveLabs'];

const PROVIDER_BY_PREFIX: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  xai: 'xAI',
  moonshotai: 'Moonshot AI',
  zai: 'Z.AI',
  amazon: 'Amazon',
  twelvelabs: 'TwelveLabs',
  cohere: 'Cohere',
};

/** Profile IDs that are not chat models. */
const NON_CHAT = /embed|pegasus|rerank|marengo|sonic|canvas|reel|titan-image|stable-|stability|sd3/i;

function baseId(profileId: string): string {
  // "global.openai.gpt-6.3-astra" -> "openai.gpt-6.3-astra"
  return profileId.replace(/^(global|us|eu|apac|in|jp|au)\./, '');
}

export function prettyLabel(profileId: string): string {
  const id = baseId(profileId).replace(/^[a-z]+\./, '').replace(/-v\d+(:\d+)?$/, '').replace(/-\d{8}$/, '');
  let m;
  if ((m = id.match(/^gpt-([\d.]+)(?:-(\w+))?$/))) return `GPT-${m[1]}${m[2] ? ' ' + cap(m[2]) : ''}`;
  if ((m = id.match(/^claude-(\w+)-(\d+)(?:-(\d+))?$/))) return `Claude ${cap(m[1]!)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
  if ((m = id.match(/^grok-([\d.]+)$/))) return `Grok ${m[1]}`;
  if ((m = id.match(/^kimi-(k[\d.]+)$/))) return `Kimi ${m[1]!.toUpperCase()}`;
  if ((m = id.match(/^glm-([\d.]+)$/))) return `GLM ${m[1]}`;
  if ((m = id.match(/^ergo-([\d.]+)$/))) return `Ergo ${m[1]}`;
  return id;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function providerOf(profileId: string): string {
  const prefix = baseId(profileId).split('.')[0] ?? '';
  return PROVIDER_BY_PREFIX[prefix] ?? prefix;
}

/**
 * Turns the account's inference profiles into the picker list: chat models only, one entry per model
 * (a global profile wins over a regional one), pinned models first, then by provider, newest first.
 */
export interface ExtraModel {
  id: string;
  label: string;
  provider: string;
  region: string;
  inputs?: Modality[];
}

/** A key that is the same for one model across regions and ID styles ("us.meta.x-v1:0" and "meta.x-v1"). */
export function modelKey(id: string): string {
  return baseId(id)
    .toLowerCase()
    .replace(/(-v\d+)?(:\d+)*$/, '')
    .replace(/-\d{8}$/, '');
}

const REGION_NAME: Record<string, string> = {
  'ap-south-1': 'Mumbai',
  'ap-south-2': 'Hyderabad',
  'us-east-1': 'US East',
  'us-east-2': 'US East (Ohio)',
  'us-west-2': 'US West',
};

export function regionName(region: string): string {
  return REGION_NAME[region] ?? region;
}

export function buildCatalog(
  profileIds: string[],
  kodava: { available: boolean; note?: string },
  extras: ExtraModel[] = [],
  /** Inputs per modelKey, for the home region's profiles. */
  modalities?: Map<string, Modality[]>,
): ModelInfo[] {
  const byBase = new Map<string, string>();
  for (const id of profileIds) {
    if (NON_CHAT.test(id)) continue;
    const base = baseId(id);
    const existing = byBase.get(base);
    if (!existing || (id.startsWith('global.') && !existing.startsWith('global.'))) byBase.set(base, id);
  }
  const models: ModelInfo[] = [...byBase.values()].map((id) => ({
    id,
    label: prettyLabel(id),
    provider: providerOf(id),
    pinned: PINNED_IDS.includes(id),
    local: false,
    available: true,
    inputs: modalities?.get(modelKey(id)),
    thinks: thinks(id),
  }));
  // Models from other regions fill in what the home region lacks, first region first.
  const have = new Set(models.map((m) => modelKey(m.id)));
  for (const x of extras) {
    if (NON_CHAT.test(x.id)) continue;
    const key = modelKey(x.id);
    if (have.has(key)) continue;
    have.add(key);
    models.push({ id: x.id, label: x.label, provider: x.provider, pinned: false, local: false, available: true, region: x.region, note: regionName(x.region), inputs: x.inputs, thinks: thinks(x.id) });
  }
  models.push({
    id: KODAVA_LOCAL_ID,
    label: 'Kodava (local)',
    provider: 'Kodava',
    pinned: true,
    local: true,
    available: kodava.available,
    note: kodava.note,
  });
  return sortCatalog(models);
}

export function sortCatalog(models: ModelInfo[]): ModelInfo[] {
  const rank = (m: ModelInfo) => {
    const p = PINNED_IDS.indexOf(m.id);
    return p >= 0 ? p : PINNED_IDS.length;
  };
  const providerRank = (m: ModelInfo) => {
    const i = PROVIDER_ORDER.indexOf(m.provider);
    return i >= 0 ? i : PROVIDER_ORDER.length;
  };
  return [...models].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      providerRank(a) - providerRank(b) ||
      a.provider.localeCompare(b.provider) ||
      b.label.localeCompare(a.label, 'en', { numeric: true }),
  );
}
