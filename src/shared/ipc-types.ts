import type { Effort, PermissionMode } from './modes';
import type { ModelInfo } from './models';

export type Role = 'user' | 'assistant';

export interface ChatSummary {
  id: string;
  title: string;
  modelId: string;
  updatedAt: number;
  projectId: string | null;
  /** The chat's own composer settings; null for chats from before they were kept per chat. */
  prefs: ChatPrefs | null;
}

/** Settings a chat keeps for itself, so changing them in one chat leaves the others as they were. */
export interface ChatPrefs {
  effort?: Effort;
  mode?: PermissionMode;
  toolsets?: Toolsets;
}

export interface Project {
  id: string;
  name: string;
  /** Folder the files tools work in for this project's chats; null uses Documents\Kodawa AI. */
  folder: string | null;
  /** Notes the user wrote for this project; given to the model in its chats. */
  notes: string;
  /** Size of the Claude Code folder memory kept for this project (imported, read-only). */
  memoryChars: number;
  /** Rule files found at the top of the folder (CLAUDE.md, AGENTS.md, GEMINI.md). */
  ruleFiles: string[];
  createdAt: number;
}

/** A project with the imported texts the system prompt uses. Main process only. */
export interface ProjectContext extends Project {
  memoryNotes: string;
  rules: string;
  rulesStamp: string;
}

/** A question the model puts to the user with buttons for its options (ask_user). */
export interface AskQuestion {
  question: string;
  options: Array<{ label: string; description?: string }>;
  /** The user may pick several. */
  multi?: boolean;
}

export interface ToolPart {
  type: 'tool';
  toolUseId: string;
  name: string;
  title: string;
  summary: string;
  status: 'waiting' | 'running' | 'done' | 'error';
  error?: string;
  /** Output shown in the chat card, e.g. what a command printed. */
  detail?: string;
  /** kodawa-img:// URLs */
  images?: string[];
  /** Set for ask_user: the question and its options; the answer is in detail once given. */
  ask?: AskQuestion;
}

/** What a chat is doing while it is not open: an answer running, a step waiting for Allow, or a reply not seen yet. */
export type ChatActivity = 'working' | 'waiting' | 'done';

/** A picture the user attached to a message, kept in the image store (kodawa-img://). */
export interface ImagePart {
  type: 'image';
  src: string;
}

/** A file the user attached (video, audio, document...). It stays where it is on disk; the model gets its path. */
export interface FilePart {
  type: 'file';
  path: string;
  name: string;
  size: number;
  mime: string;
}

export type MessagePart = { type: 'text'; text: string } | ToolPart | ImagePart | FilePart;

/** A file going with a message: its place on disk, or its bytes when it has none (pasted from the clipboard). */
export interface FileUpload {
  name: string;
  size: number;
  mime: string;
  path?: string;
  bytes?: Uint8Array;
}

export interface BrowserState {
  visible: boolean;
  /** Goes up each time the AI uses the browser, so the app can bring the Browser tab to the front. */
  reveal: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Tabs of the chat on screen, in order. */
  tabs: BrowserTab[];
}

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  active: boolean;
  loading: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StoredMessage {
  id: string;
  chatId: string;
  role: Role;
  content: string;
  /** Text and tool cards in order; null for plain text messages. */
  parts: MessagePart[] | null;
  modelId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Prompt tokens read from or written to the model's prompt cache (not in inputTokens). */
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  createdAt: number;
  /** Kept in the chat's Pinned strip. */
  pinned?: boolean;
}

export interface SecretsStatus {
  aws: boolean;
  region: string | null;
  canImportLibreChat: boolean;
}

export interface AwsKeysInput {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export type ApprovalGroup = 'desktop' | 'zen' | 'files' | 'shell' | 'connectors';

export interface ChatLive {
  running: boolean;
  /** The answer so far, including tool cards waiting for Allow. */
  parts: MessagePart[];
  /** Messages sent while it answers, not yet handed to it. */
  queued: string[];
}

/** An agent app the user signs in to with their own account (Antigravity, Gemini CLI, Codex). */
export interface AgentAppStatus {
  id: string;
  name: string;
  account: string;
  site: string;
  installed: boolean;
  signedIn: boolean;
  canSignIn: boolean;
  /** What to install when it is not on this PC. */
  missing: string;
  models: Array<{ id: string; name: string }>;
  /** Taken out of the model menu by the user. */
  hidden?: boolean;
  error?: string;
}

export interface RetentionStatus {
  region: string;
  /** Account data-retention mode on bedrock-runtime, or null when it could not be read. */
  mode: string | null;
  fableAllowed: boolean;
  error?: string;
}

export interface ProfileImportResult {
  added: number;
  updated: number;
  /** Memories the user forgot earlier; they stay forgotten. */
  skippedDeleted: number;
  /** Memories the user changed; their version is kept. */
  skippedEdited: number;
  files: string[];
}

export interface SkillInfo {
  name: string;
  description: string;
  /** SKILL.md path; empty for skills built into the app. */
  file: string;
  source: 'kodawa' | 'built-in' | 'claude' | 'antigravity';
  /** Family of an Antigravity skill: gsd, aws, firebase or other. */
  group?: string;
}

export interface MemoryEntry {
  key: string;
  value: string;
  updatedAt: number;
}

export interface AppSettings {
  /** true = ask before each action in this group */
  ask: Record<ApprovalGroup, boolean>;
  mcp: Array<{ id: string; label: string; status: 'connected' | 'off' | 'error'; tools: number; error?: string }>;
}

export interface VoiceInfo {
  id: string;
  label: string;
  lang: 'hi' | 'en';
}

export interface VoiceStatus {
  dir: string;
  /** Speech recognition models present. */
  listen: boolean;
  voices: Array<VoiceInfo & { available: boolean }>;
}

export type VoiceEvent =
  | { type: 'speech-start' }
  | { type: 'transcribing' }
  | { type: 'nothing' }
  | { type: 'heard'; text: string }
  | { type: 'error'; message: string }
  | { type: 'toggle' };

export type ImportScan = Array<{ source: string; label: string; total: number; fresh: number; error?: string }>;

export interface ImportResult {
  imported: number;
  skipped: number;
  projects: string[];
}

export interface Toolsets {
  /** Real Windows mouse, keyboard and screen (Windows-MCP). */
  desktop: boolean;
  /** The user's own Zen browser. */
  zen: boolean;
  /** Ultracode: the AI may split big jobs across parallel helper agents. */
  ultracode?: boolean;
}

export interface SendInput {
  chatId: string | null;
  modelId: string;
  text: string;
  /** Extra tool groups for this message. Their tool lists cost input tokens, so they are opt-in. */
  toolsets?: Toolsets;
  /** Project for a new chat (ignored when chatId is set). */
  projectId?: string | null;
  /** Set when the message was spoken: the reply will be read aloud in this language. */
  voiceReply?: 'hi' | 'en';
  effort?: Effort;
  mode?: PermissionMode;
  /** Starts a side chat about this chat (ignored when chatId is set). */
  parentId?: string | null;
  /** Pictures attached to the message: PNG, JPEG, GIF or WebP bytes (see shared/attachments). */
  images?: Uint8Array[];
  /** Other files attached to the message: videos, audio, documents and anything else. */
  files?: FileUpload[];
}

/** Panes the right-side panel can show. */
export type PaneId = 'changes' | 'browser' | 'files' | 'terminal' | 'side' | 'tasks' | 'plan';

/** A helper agent (Ultracode) running for a chat, shown under Background tasks. */
export interface TaskInfo {
  id: string;
  chatId: string;
  title: string;
  status: 'running' | 'done' | 'error' | 'stopped';
  startedAt: number;
  endedAt: number | null;
  /** Model calls so far. */
  steps: number;
  /** Tool calls so far, and the latest one. */
  tools: number;
  lastTool: string | null;
  inputTokens: number;
  outputTokens: number;
  /** The helper's report when it finished, or why it did not. */
  report: string | null;
}

export type PlanStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanStep {
  content: string;
  status: PlanStatus;
}

export interface ChatPlan {
  steps: PlanStep[];
  updatedAt: number;
}

/** A file the AI wrote or edited in a chat, with the net change since before its first write. */
export interface ChangedFile {
  path: string;
  /** The file did not exist before the AI's first write. */
  created: boolean;
  added: number;
  removed: number;
  /** Writes and edits to this file in the chat. */
  edits: number;
  updatedAt: number;
  /** Something else changed the file between the AI's writes, so the counts may include edits made outside this chat. */
  broken: boolean;
  /** The AI's first write was not kept (not UTF-8 text or too big): no diff, no revert. */
  unrestorable: boolean;
  /** The AI's latest write was not kept (not UTF-8 text or too big), so the diff stops at its write before that. */
  stale: boolean;
}

export interface FileChangeDetail {
  path: string;
  /** Content before the AI's first write in this chat; null when it created the file. */
  before: string | null;
  /** Content after its latest write. */
  after: string;
  /** The file on disk now (null when missing); differs from `after` when something changed it since. */
  current: string | null;
  /** See ChangedFile.broken. */
  broken: boolean;
  /** See ChangedFile.unrestorable. */
  unrestorable: boolean;
  /** See ChangedFile.stale. */
  stale: boolean;
}

export interface DirEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number | null;
}

export interface FilePreview {
  path: string;
  size: number;
  kind: 'text' | 'image' | 'binary' | 'missing';
  text?: string;
  /** Only the start of a long text file is shown. */
  truncated?: boolean;
  dataUrl?: string;
}

export interface TerminalLine {
  kind: 'cmd' | 'out' | 'err' | 'info';
  text: string;
  /** Folder a command ran in (cmd lines). */
  cwd?: string;
}

export interface TerminalState {
  cwd: string;
  running: boolean;
  command: string | null;
  lines: TerminalLine[];
}

export type TerminalEvent =
  | { type: 'lines'; lines: TerminalLine[] }
  | { type: 'state'; cwd: string; running: boolean; command: string | null }
  | { type: 'clear' };

export interface UsageSummary {
  days: number;
  /** Estimated spend in USD for models with a known price. */
  total: number;
  /** Answers from models without a price, left out of the total. */
  unpriced: number;
  byModel: Array<{ modelId: string; messages: number; inputTokens: number; outputTokens: number; cost: number | null }>;
  byDay: Array<{ day: string; cost: number; messages: number }>;
}

export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  userData: string;
  packaged: boolean;
}

export type ConnectorAuth = 'none' | 'oauth' | 'token';

/** A connector the user added. Secret values (tokens, keys, sign-ins) stay in the main process, encrypted. */
export interface ConnectorConfig {
  id: string;
  name: string;
  /** Directory entry it came from. */
  catalogId?: string;
  kind: 'http' | 'stdio';
  /** Redacted display form (origin and masked path). The real address is kept encrypted in the main process. */
  url?: string;
  command?: string;
  /** How many arguments the command has; the arguments themselves are kept encrypted in the main process. */
  argCount?: number;
  cwd?: string;
  /** Keyed hash of the real address or command line. Used only in the main process; it is never sent to the window. */
  sig?: string;
  auth: ConnectorAuth;
  /** Names of the secret headers (http) or environment variables (stdio). */
  secretNames: string[];
  /** Its tools are offered in chats. */
  enabled: boolean;
  addedAt: number;
}

export interface ConnectorTool {
  name: string;
  description: string;
  readOnly: boolean;
}

export interface ConnectorState {
  config: ConnectorConfig;
  status: 'connected' | 'connecting' | 'signin' | 'waiting' | 'off' | 'error';
  tools: ConnectorTool[];
  error?: string;
  /** A browser sign-in is saved for it. */
  signedIn: boolean;
}

export interface ConnectorInput {
  /** Set to change an existing connector. */
  id?: string;
  name: string;
  catalogId?: string;
  kind: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  auth: ConnectorAuth;
  /** Header (http) or environment variable (stdio) name -> value. Empty values keep what is saved. */
  secrets?: Record<string, string>;
}

/** An MCP server found in Claude's settings on this PC; values are never sent to the window. */
export interface ClaudeServer {
  key: string;
  name: string;
  source: string;
  kind: 'http' | 'stdio';
  /** Redacted address (no query, long path segments masked), or the program name only. */
  where: string;
  secretNames: string[];
  /** Already added here. */
  added: boolean;
}

/** Background tasks, plans and file changes of a chat changed. */
export type PaneEvent =
  | { type: 'tasks'; chatId: string; tasks: TaskInfo[] }
  | { type: 'plan'; chatId: string; plan: ChatPlan | null }
  | { type: 'changes'; chatId: string };

export type ChatEvent =
  | { chatId: string; type: 'start'; messageId: string }
  | { chatId: string; type: 'delta'; text: string }
  | { chatId: string; type: 'tool'; part: ToolPart }
  | { chatId: string; type: 'approval'; part: ToolPart }
  | { chatId: string; type: 'done'; messageId: string; inputTokens: number | null; outputTokens: number | null }
  /** Saved messages changed mid-run (a message sent while it worked was handed over): reload them; the live answer starts over. */
  | { chatId: string; type: 'turn' }
  /** The answer so far: tokens read and written (written includes an estimate for the step still streaming) and cost. */
  | { chatId: string; type: 'progress'; startedAt: number; input: number; cached: number; output: number; usd: number; offline?: boolean }
  | { chatId: string; type: 'error'; message: string };

/** The app's own update: a new version found, downloading, or ready to install on restart. */
export interface UpdateState {
  status: 'idle' | 'checking' | 'downloading' | 'ready';
  version?: string;
  percent?: number;
}

/** Request/response channels: name -> [argument, result]. */
export interface InvokeMap {
  'models:list': [{ refresh?: boolean }, ModelInfo[]];
  'secrets:status': [void, SecretsStatus];
  'secrets:importLibreChat': [void, { ok: boolean; message: string }];
  'secrets:setAws': [AwsKeysInput, { ok: boolean; message: string }];
  'chats:list': [void, ChatSummary[]];
  'chats:messages': [string, StoredMessage[]];
  'chats:delete': [string, void];
  'chats:move': [{ chatId: string; projectId: string | null }, void];
  /** Saves a chat's own model and composer settings. */
  'chats:setPrefs': [{ chatId: string; modelId: string; prefs: ChatPrefs }, void];
  'projects:list': [void, Project[]];
  'projects:create': [{ name: string; pickFolder: boolean }, Project | null];
  'projects:rename': [{ id: string; name: string }, void];
  'projects:setNotes': [{ id: string; notes: string }, void];
  'projects:delete': [string, void];
  /** queued: the chat was answering, so the message waits for its next step. */
  'chat:send': [SendInput, { chatId: string; queued?: boolean; answered?: boolean }];
  /** The user's answer to a question the model asked with buttons. */
  'chat:answer': [{ toolUseId: string; answer: string }, void];
  'chat:abort': [string, void];
  'chat:approve': [{ toolUseId: string; allow: boolean }, void];
  'settings:get': [void, AppSettings];
  'settings:setAsk': [{ group: ApprovalGroup; ask: boolean }, void];
  'mcp:connect': [void, AppSettings];
  'memories:list': [void, MemoryEntry[]];
  'memories:save': [{ key: string; value: string }, void];
  'memories:delete': [string, void];
  'memories:importLibreChat': [void, { ok: boolean; message: string }];
  'memories:importProfiles': [void, ProfileImportResult];
  'skills:list': [void, SkillInfo[]];
  'bedrock:retention': [void, RetentionStatus];
  'chat:live': [string, ChatLive];
  'chats:running': [void, string[]];
  'bedrock:allowFable': [boolean, RetentionStatus];
  'skills:openFolder': [void, void];
  'import:scan': [void, ImportScan];
  'import:run': [void, ImportResult];
  'voice:status': [void, VoiceStatus];
  'voice:speak': [{ text: string; voiceId: string }, { samples: Float32Array; sampleRate: number }];
  'voice:reset': [void, void];
  'voice:flush': [void, void];
  'voice:warmup': [void, void];
  'browser:state': [void, BrowserState];
  'browser:setVisible': [boolean, void];
  'browser:setBounds': [Rect, void];
  'browser:navigate': [string, void];
  /** The chat the window shows (null for a new chat), so the panel shows that chat's page. */
  'browser:focus': [string | null, void];
  'browser:back': [void, void];
  'browser:forward': [void, void];
  'browser:reload': [void, void];
  'tasks:list': [string, TaskInfo[]];
  'tasks:stop': [string, void];
  'plan:get': [string, ChatPlan | null];
  'changes:list': [string, ChangedFile[]];
  'changes:file': [{ chatId: string; path: string }, FileChangeDetail];
  'changes:revert': [{ chatId: string; path: string; force?: boolean }, { ok: boolean; message: string }];
  /** Folder the Files pane starts in for a chat: its project folder, else the home folder. */
  'files:root': [string | null, string];
  'files:list': [string, DirEntry[]];
  'files:preview': [string, FilePreview];
  'files:open': [string, void];
  'files:reveal': [string, void];
  /** The terminal; a folder given here is where it starts if nothing ran in it yet. */
  'terminal:state': [string | null, TerminalState];
  'terminal:run': [string, void];
  'terminal:stop': [void, void];
  'terminal:clear': [void, void];
  /** The newest side chat of a chat, if any. */
  'chats:side': [string, string | null];
  'chats:fork': [{ chatId: string; messageId: string }, { chatId: string }];
  'messages:pin': [{ messageId: string; pinned: boolean }, void];
  'clipboard:write': [string, void];
  'app:info': [void, AppInfo];
  'app:openData': [void, void];
  'app:loginItem': [void, { available: boolean; on: boolean }];
  'app:setLoginItem': [boolean, { available: boolean; on: boolean }];
  /** Size of the whole window's contents, 1 = 100%. */
  'app:setZoom': [number, void];
  'app:updateState': [void, UpdateState];
  'browser:newTab': [string | undefined, void];
  'browser:switchTab': [string, void];
  'browser:closeTab': [string, void];
  'app:installUpdate': [void, void];
  'agents:list': [{ refresh?: boolean }, AgentAppStatus[]];
  'agents:signIn': [string, void];
  'agents:setHidden': [{ id: string; hidden: boolean }, AgentAppStatus[]];
  'usage:summary': [number, UsageSummary];
  'chats:export': [void, { folder: string; count: number }];
  'memories:export': [void, { file: string }];
  'browser:clearData': [void, void];
  'kodava:status': [void, { available: boolean; note?: string }];
  'connectors:list': [void, ConnectorState[]];
  'connectors:add': [ConnectorInput, ConnectorState];
  /** Connects; for a browser sign-in this opens the browser and waits for it. */
  'connectors:connect': [string, ConnectorState];
  'connectors:cancel': [string, void];
  'connectors:signOut': [string, ConnectorState];
  'connectors:remove': [string, void];
  'connectors:setEnabled': [{ id: string; enabled: boolean }, ConnectorState];
  'connectors:claudeScan': [void, ClaudeServer[]];
  'connectors:claudeImport': [string[], ConnectorState[]];
}

export type InvokeChannel = keyof InvokeMap;

/** The API the preload script exposes on `window.kodawa`. */
export interface KodawaApi {
  invoke<C extends InvokeChannel>(channel: C, arg: InvokeMap[C][0]): Promise<InvokeMap[C][1]>;
  onChatEvent(listener: (event: ChatEvent) => void): () => void;
  onBrowserState(listener: (state: BrowserState) => void): () => void;
  /** Streams 16 kHz mono microphone audio to the voice engine. */
  voiceFeed(samples: Float32Array): void;
  onVoiceEvent(listener: (event: VoiceEvent) => void): () => void;
  /** Fires when chats were added in the background (e.g. by the start-up import). */
  onChatsChanged(listener: () => void): () => void;
  onUpdate(listener: (state: UpdateState) => void): () => void;
  onModelsChanged(listener: () => void): () => void;
  onPaneEvent(listener: (event: PaneEvent) => void): () => void;
  onTerminalEvent(listener: (event: TerminalEvent) => void): () => void;
  onConnectorsEvent(listener: (list: ConnectorState[]) => void): () => void;
  /** Where a dropped or picked file is on disk ('' for one with no place, such as a pasted picture). */
  pathForFile(file: File): string;
}
