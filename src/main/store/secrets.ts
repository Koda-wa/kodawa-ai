import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { AwsKeysInput, SecretsStatus } from '@shared/ipc-types';
import { getSetting, setSetting } from './db';

const KEY = 'secret.aws';
export const LIBRECHAT_ENV = path.join(os.homedir(), 'LibreChat', '.env');

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

let cache: AwsCredentials | null | undefined;

/** Stores AWS keys encrypted with Windows DPAPI (Electron safeStorage). */
export async function saveAws(keys: AwsKeysInput): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows encryption (DPAPI) is not available.');
  const clean = {
    accessKeyId: keys.accessKeyId.trim(),
    secretAccessKey: keys.secretAccessKey.trim(),
    region: keys.region.trim(),
  };
  if (/^ASIA/.test(clean.accessKeyId)) throw new Error('This is a temporary (STS) key, which also needs a session token. Use a long-term access key (it starts with AKIA).');
  if (!/^AKIA[0-9A-Z]{16}$/.test(clean.accessKeyId)) throw new Error('The access key ID does not look valid.');
  if (clean.secretAccessKey.length < 30) throw new Error('The secret access key looks too short.');
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(clean.region)) throw new Error('The region does not look valid (example: ap-south-2).');
  setSetting(KEY, (await safeStorage.encryptStringAsync(JSON.stringify(clean))).toString('base64'));
  cache = clean;
}

/** Decrypts once, then serves the keys from memory. */
export async function loadAws(): Promise<AwsCredentials | null> {
  if (cache !== undefined) return cache;
  const stored = getSetting(KEY);
  if (!stored) return (cache = null);
  try {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'));
    return (cache = JSON.parse(result) as AwsCredentials);
  } catch {
    return (cache = null);
  }
}

function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

/** One-time copy of the Bedrock keys from LibreChat's .env. The keys are never sent to the renderer. */
export async function importFromLibreChat(): Promise<{ ok: boolean; message: string }> {
  if (!fs.existsSync(LIBRECHAT_ENV)) return { ok: false, message: `LibreChat .env not found at ${LIBRECHAT_ENV}.` };
  const env = readEnvFile(LIBRECHAT_ENV);
  const keys = {
    accessKeyId: env.BEDROCK_AWS_ACCESS_KEY_ID ?? '',
    secretAccessKey: env.BEDROCK_AWS_SECRET_ACCESS_KEY ?? '',
    region: env.BEDROCK_AWS_DEFAULT_REGION ?? '',
  };
  try {
    await saveAws(keys);
    return { ok: true, message: `Imported Bedrock keys (region ${keys.region}).` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function secretsStatus(): Promise<SecretsStatus> {
  const aws = await loadAws();
  return { aws: !!aws, region: aws?.region ?? null, canImportLibreChat: fs.existsSync(LIBRECHAT_ENV) };
}
