/** Removes AWS key IDs, secret-looking values and AWS account IDs from text shown to the user. */
export function maskSecrets(text: string): string {
  return String(text)
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '<access-key-id>')
    // Account IDs only where they are clearly account IDs (ARNs, "account ..."), not every 12-digit number such as a disk size.
    .replace(/(arn:aws[\w-]*:[\w-]*:[\w-]*:)\d{12}(?=:)/g, '$1<account-id>')
    .replace(/(account(?:[ _-]?id)?["'\s:=]+)\d{12}\b/gi, '$1<account-id>')
    .replace(/(secret[_-]?access[_-]?key["'\s:=]+)[A-Za-z0-9/+=]{30,}/gi, '$1<hidden>')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, '$1<hidden>');
}

const STORAGE_RULES: Array<[RegExp, string]> = [
  // A private key block, also when it was cut off before its END line.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,20000}?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g, '[REDACTED:private-key]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED:aws-key-id]'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/g, '[REDACTED:anthropic-key]'],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g, '[REDACTED:openai-key]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g, '[REDACTED:github-token]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack-token]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:google-key]'],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g, '[REDACTED:stripe-key]'],
  [/\b(?:hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{30,})\b/g, '[REDACTED:token]'],
  [/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g, '[REDACTED:telegram-token]'],
  [/https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/g, '[REDACTED:discord-webhook]'],
  // Bounded lengths keep these fast on long runs of dots or dashes.
  [/\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}\b/g, '[REDACTED:discord-token]'],
  [/\beyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10,4000}\.[A-Za-z0-9_-]{10,1000}/g, '[REDACTED:jwt]'],
  [/(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:@/]{1,100}:)[^\s@]{3,200}(@)/gi, '$1[REDACTED]$2'],
  [/((?:^|[\s"'{,;])(?:x-api-key|api-key|apikey|authorization)["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"'`,;}{]{8,}/gim, '$1[REDACTED]'],
];
/** Passwords of any length, including ones with spaces when quoted. */
const PASSWORD = /((?:^|[\s"'{,;])[A-Za-z0-9_.-]{0,40}(?:PASSWORD|PASSWD|PWD)[A-Za-z0-9_.-]{0,40}["']?\s*[:=]\s*)("[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"'`,;}{]{1,200})/gim;
const NAMED_SECRET =
  /((?:^|[\s"'{,;])[A-Za-z0-9_.-]{0,40}(?:SECRET|TOKEN|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CLIENT_SECRET|CREDS_KEY|CREDS_IV|AUTH_KEY|WEBHOOK)[A-Za-z0-9_.-]{0,40}["']?\s*[:=]\s*["']?)([^\s"'`,;}{]{8,})/gim;
const PLACEHOLDER = /^(?:\[REDACTED|<|\$\{|process\.env|env\.|true|false|null|undefined|your_|xxx|\*{3})/i;

/** Stronger masking for text that is stored, such as imported chats: keys, tokens, passwords. */
export function maskForStorage(text: string): string {
  let out = String(text);
  for (const [re, rep] of STORAGE_RULES) out = out.replace(re, rep);
  out = out.replace(PASSWORD, (m, prefix: string, value: string) => (PLACEHOLDER.test(value.replace(/^["']/, '')) ? m : `${prefix}[REDACTED]`));
  return out.replace(NAMED_SECRET, (m, prefix: string, value: string) => (PLACEHOLDER.test(value) ? m : `${prefix}[REDACTED]`));
}

const AWS_KEY_ID = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/;
const AWS_SECRET = /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;

/** Marker that masked text carries; writing it back into a file would destroy the real value. */
export const MASK_MARK = '[REDACTED';

/**
 * Masking for text the model reads (files, command output): everything maskForStorage hides, plus
 * 40-character AWS secret keys when the text also holds an access key ID (as in a downloaded key CSV).
 */
export function maskForModel(text: string): string {
  const raw = String(text);
  const withSecrets = AWS_KEY_ID.test(raw) ? raw.replace(AWS_SECRET, '[REDACTED:aws-secret]') : raw;
  return maskForStorage(withSecrets);
}
