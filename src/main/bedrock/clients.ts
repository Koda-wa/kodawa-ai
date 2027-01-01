import { createHash } from 'node:crypto';
import { BedrockClient } from '@aws-sdk/client-bedrock';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { loadAws, type AwsCredentials } from '../store/secrets';

const runtime = new Map<string, BedrockRuntimeClient>();
const control = new Map<string, BedrockClient>();
let cacheKey = '';

/**
 * Always sign with the saved access keys. Without this, an AWS_BEARER_TOKEN_BEDROCK variable in the user's
 * environment (set for another tool) makes the SDK send that API key instead, and Bedrock refuses every call.
 */
export const signWith = (aws: AwsCredentials) => ({
  region: aws.region,
  credentials: { accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey },
  authSchemePreference: ['sigv4'],
});

async function creds(): Promise<AwsCredentials> {
  const aws = await loadAws();
  if (!aws) throw new Error('No AWS keys yet. Open Settings and import them.');
  const key = `${aws.accessKeyId}:${aws.region}:${createHash('sha256').update(aws.secretAccessKey).digest('hex').slice(0, 12)}`;
  if (key !== cacheKey) {
    runtime.clear();
    control.clear();
    cacheKey = key;
  }
  return aws;
}

export async function runtimeClient(region?: string): Promise<BedrockRuntimeClient> {
  const aws = await creds();
  const r = region ?? aws.region;
  let c = runtime.get(r);
  if (!c) {
    c = new BedrockRuntimeClient({ ...signWith(aws), region: r });
    runtime.set(r, c);
  }
  return c;
}

export async function controlClient(region?: string): Promise<BedrockClient> {
  const aws = await creds();
  const r = region ?? aws.region;
  let c = control.get(r);
  if (!c) {
    c = new BedrockClient({ ...signWith(aws), region: r });
    control.set(r, c);
  }
  return c;
}
