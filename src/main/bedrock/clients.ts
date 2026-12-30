import { createHash } from 'node:crypto';
import { BedrockClient } from '@aws-sdk/client-bedrock';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { loadAws, type AwsCredentials } from '../store/secrets';

const runtime = new Map<string, BedrockRuntimeClient>();
const control = new Map<string, BedrockClient>();
let cacheKey = '';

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
    c = new BedrockRuntimeClient({ region: r, credentials: { accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey } });
    runtime.set(r, c);
  }
  return c;
}

export async function controlClient(region?: string): Promise<BedrockClient> {
  const aws = await creds();
  const r = region ?? aws.region;
  let c = control.get(r);
  if (!c) {
    c = new BedrockClient({ region: r, credentials: { accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey } });
    control.set(r, c);
  }
  return c;
}
