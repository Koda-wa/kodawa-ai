import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import type { BrowserState, ChatActivity, ChatPrefs, ChatSummary, MessagePart, PaneId, Project, SecretsStatus, StoredMessage, Toolsets } from '@shared/ipc-types';
import type { ModelInfo } from '@shared/models';
import { DEFAULT_EFFORT, DEFAULT_MODE, isEffort, isMode, type Effort, type PermissionMode } from '@shared/modes';
import { Mascot, useMascotOn } from './Mascot';
import type { Flash } from './mascot-mood';
import { BrowserPane } from './BrowserPanel';
import { SidePanel } from './SidePanel';
import { PaneMenu } from './PaneMenu';
import { MessageActions } from './MessageActions';
import { ChangesPane } from './panes/ChangesPane';
import { FilesPane } from './panes/FilesPane';
import { PlanPane } from './panes/PlanPane';
import { SideChatPane, quote } from './panes/SideChatPane';
import { TasksPane } from './panes/TasksPane';
import { TerminalPane } from './panes/TerminalPane';
import { changeTotals, num, usePaneData } from './panes/data';
import { isPaneId, paneForKey } from './panes/meta';
import { IconPin } from './icons';
import { applyLive, isLiveEvent, messageText } from './live';
import { useNow } from './time';
import { Markdown } from './Markdown';
import { Parts } from './Parts';
import { Fold } from './Fold';
import { PlanCard } from './PlanCard';
import { ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_FILES, MAX_PASTED_FILE_BYTES } from '@shared/attachments';
import { Settings, type SettingsSection } from './Settings';
import { Sidebar } from './Sidebar';
import { Composer } from './Composer';
import { afterWakeWord, loadVoicePrefs, useVoice } from './voice';
import { splitSpoken, visiblePart } from '@shared/speech';
import { costOf, formatUsd } from '@shared/prices';
import { LiveMeter, nextProgress, type Progress } from './LiveMeter';
import { loadUiPrefs, saveUiPrefs, scaleKey, stepScale } from './ui-prefs';
import { chime } from './sounds';

const MODEL_KEY = 'kodawa.model';
const TOOLSETS_KEY = 'kodawa.toolsets';
const MODE_KEY = 'kodawa.mode';
const EFFORT_KEY = 'kodawa.effort';
const PANEL_KEY = 'kodawa.panel';
const NO_BROWSER: BrowserState = { visible: false, reveal: 0, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, tabs: [] };

interface PanelState {
  /** Open panes in tab order. The Browser tab also needs the AI browser to be visible. */
  tabs: PaneId[];
  active: PaneId | null;
  /** Width in px after the user resized it; null is the default width. */
  width: number | null;
}

function loadPanel(): PanelState {
  try {
    const v = JSON.parse(localStorage.getItem(PANEL_KEY) ?? '{}') as Partial<PanelState>;
    const tabs: PaneId[] = Array.isArray(v.tabs) ? v.tabs.filter(isPaneId).filter((t) => t !== 'browser') : [];
    return { tabs, active: isPaneId(v.active) && tabs.includes(v.active) ? v.active : (tabs[0] ?? null), width: typeof v.width === 'number' ? v.width : null };
  } catch {
    return { tabs: [], active: null, width: null };
  }
}

/** "15.6k in (14k cached) / 8 out": prompt tokens include those served from the cache. */
/** Old chats got their own copy of the shared settings once, so changing a setting later never reaches them. */
const PREFS_BACKFILLED_KEY = 'kodawa.prefsPerChat';

/** The settings a new chat starts with: the last ones chosen in any chat. */
function defaultPrefs(): { modelId: string; effort: Effort; mode: PermissionMode; toolsets: Toolsets } {
  const m = localStorage.getItem(MODE_KEY);
  const e = localStorage.getItem(EFFORT_KEY);
  let toolsets: Toolsets = { desktop: false, zen: false };
  try {
    toolsets = { desktop: false, zen: false, ...(JSON.parse(localStorage.getItem(TOOLSETS_KEY) ?? '{}') as Partial<Toolsets>) };
  } catch {
    // A broken saved value starts with no extra tools.
  }
  return { modelId: localStorage.getItem(MODEL_KEY) ?? 'global.openai.gpt-6.3-astra', effort: isEffort(e) ? e : DEFAULT_EFFORT, mode: isMode(m) ? m : DEFAULT_MODE, toolsets };
}

/** A picture or file waiting in the message box. */
interface Attachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  size: number;
  mime: string;
  /** A picture's or a pasted file's bytes. A file with a place on disk has none: it is never copied. */
  bytes?: Uint8Array;
  /** A file's place on disk. */
  path?: string;
  /** A picture's thumbnail (a blob: address). */
  url?: string;
}

/** True when a step of the answer waits for the user to press Allow. */
function waitsForUser(parts: MessagePart[]): boolean {
  return parts.some((p) => p.type === 'tool' && p.status === 'waiting');
}

/** The activity map with one chat set or cleared; the same object when nothing changes, so React skips the render. */
function withActivity(cur: Record<string, ChatActivity>, id: string, next: ChatActivity | null): Record<string, ChatActivity> {
  if ((cur[id] ?? null) === next) return cur;
  const copy = { ...cur };
  if (next) copy[id] = next;
  else delete copy[id];
  return copy;
}

/** What a saved message shows: its parts (text, steps, pictures) or its plain text. */
function MessageBody({ m }: { m: StoredMessage }) {
  return m.parts ? <Parts parts={m.parts} /> : <Markdown text={visiblePart(m.content)} />;
}

function tokenText(m: StoredMessage): string {
  const cached = (m.cacheReadTokens ?? 0) + (m.cacheWriteTokens ?? 0);
  const inTotal = (m.inputTokens ?? 0) + cached;
  const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 100) / 10}k` : String(n));
  return `${k(inTotal)} in${m.cacheReadTokens ? ` (${k(m.cacheReadTokens)} cached)` : ''} / ${k(m.outputTokens ?? 0)} out`;
}

export function App() {
  const [status, setStatus] = useState<SecretsStatus | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelError, setModelError] = useState('');
  const [modelId, setModelId] = useState(() => localStorage.getItem(MODEL_KEY) ?? 'global.openai.gpt-6.3-astra');
  const [chats, setChats] = useState<ChatSummary[]>([]);
  /** The chat list as of now, for code that runs right after a reload (a fork opens before the next render). */
  const chatsRef = useRef<ChatSummary[]>([]);
  /** Unsent text and pictures by chat ('new:<project>' for a chat not sent yet), so each chat keeps its own draft. */
  const drafts = useRef(new Map<string, { text: string; attachments: Attachment[] }>());
  /** Unsent side chat text by the chat it is about. */
  const sideDrafts = useRef(new Map<string, string>());
  const [projects, setProjects] = useState<Project[]>([]);
  const [draftProjectId, setDraftProjectId] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [streaming, setStreaming] = useState<MessagePart[] | null>(null);
  /** Live meters of running answers, by chat. */
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [browser, setBrowser] = useState<BrowserState>(NO_BROWSER);
  const [toolsets, setToolsets] = useState<Toolsets>(() => {
    try {
      return { desktop: false, zen: false, ...(JSON.parse(localStorage.getItem(TOOLSETS_KEY) ?? '{}') as Partial<Toolsets>) };
    } catch {
      return { desktop: false, zen: false };
    }
  });
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  /** What each chat is doing, for the sidebar: an answer running, a step waiting for Allow, or a reply not seen yet. */
  const [activity, setActivity] = useState<Record<string, ChatActivity>>({});
  const markActivity = useCallback((id: string, next: ChatActivity | null) => setActivity((cur) => withActivity(cur, id, next)), []);
  /** Pictures waiting in the message box: pasted, dropped or picked. */
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const addFilesRef = useRef<(files: File[]) => Promise<void>>(async () => {});
  const [showSettings, setShowSettings] = useState(false);
  const [settingsAt, setSettingsAt] = useState<SettingsSection | undefined>(undefined);
  const [mode, setMode] = useState<PermissionMode>(() => {
    const v = localStorage.getItem(MODE_KEY);
    return isMode(v) ? v : DEFAULT_MODE;
  });
  const [effort, setEffort] = useState<Effort>(() => {
    const v = localStorage.getItem(EFFORT_KEY);
    return isEffort(v) ? v : DEFAULT_EFFORT;
  });
  const [flash, setFlash] = useState<Flash | null>(null);
  const [panel, setPanel] = useState<PanelState>(loadPanel);
  const [resizing, setResizing] = useState(false);
  const [sideDraft, setSideDraft] = useState('');
  /** Messages sent while a chat answers, by chat, until the answer takes them. */
  const [queued, setQueued] = useState<Record<string, string[]>>({});
  const [sideFocus, setSideFocus] = useState(0);
  const [terminalFocus, setTerminalFocus] = useState(0);
  const showMascot = useMascotOn();
  const now = useNow();
  const paneData = usePaneData(chatId);
  const browserShown = useRef(false);
  const browserReveal = useRef<number | null>(null);
  const paneKey = useRef<(id: PaneId) => void>(() => undefined);
  const chatIdRef = useRef<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLElement>(null);
  /** True while the user is at the bottom of the chat; their own scrolling sets it (see onListScroll). */
  const stick = useRef(true);
  const lastTop = useRef(0);
  /** Chat whose saved messages are loading after a mid-answer turn; its live part waits so both change in one render. */
  const turnLoading = useRef<string | null>(null);
  /** The answer being built for every running chat, also ones not on screen, so switching back shows it. */
  const liveParts = useRef(new Map<string, MessagePart[]>());
  /** Counts history loads, so a slow load for a chat the user already left cannot fill the view. */
  const loadSeq = useRef(0);
  const streamingRef = useRef<MessagePart[] | null>(null);

  useEffect(() => {
    chatIdRef.current = chatId;
  }, [chatId]);

  useEffect(() => {
    streamingRef.current = streaming;
  }, [streaming]);

  /** The chat whose next finished answer is read aloud (set by a voice command). */
  const speakNext = useRef<string | null>(null);
  const sayRef = useRef<(text: string, voiceId: string) => Promise<void>>(async () => {});
  const armed = useRef(false);
  /** Latest status setter and sender, read by the voice callback (which is created once). */
  const voiceToggle = useRef<() => void>(() => undefined);
  const voiceLinks = useRef<{ setStatus: (s: string) => void; sendText: (text: string, lang: 'hi' | 'en') => Promise<void> } | null>(null);
  const voice = useVoice((heard) => {
    const links = voiceLinks.current;
    if (!links) return;
    const prefs = loadVoicePrefs();
    let text = afterWakeWord(heard, prefs.requireWake && !armed.current);
    if (text === null) {
      links.setStatus(`Heard "${heard}". Start with "Kodawa" to give a command.`);
      return;
    }
    if (!text) {
      armed.current = true;
      links.setStatus('Haan bolo…');
      return;
    }
    armed.current = false;
    if (streamingRef.current !== null) {
      links.setStatus(`Still answering the last message; say "${heard}" again when it is done.`);
      return;
    }
    text = text.charAt(0).toUpperCase() + text.slice(1);
    void links.sendText(text, prefs.voiceId.startsWith('hi') ? 'hi' : 'en');
  });

  useEffect(() => {
    sayRef.current = voice.say;
  }, [voice.say]);

  const loadStatus = useCallback(async () => {
    const s = await window.kodawa.invoke('secrets:status', undefined);
    setStatus(s);
    if (!s.aws) setShowSettings(true);
    return s;
  }, []);

  const loadModels = useCallback(async (refresh = false) => {
    try {
      setModels(await window.kodawa.invoke('models:list', { refresh }));
      setModelError('');
    } catch (e) {
      setModelError((e as Error).message);
    }
  }, []);

  const loadChats = useCallback(async () => {
    const [c, p] = await Promise.all([window.kodawa.invoke('chats:list', undefined), window.kodawa.invoke('projects:list', undefined)]);
    if (!localStorage.getItem(PREFS_BACKFILLED_KEY)) {
      // Chats from before settings were kept per chat get today's shared settings as their own, once.
      const base = defaultPrefs();
      const prefs: ChatPrefs = { effort: base.effort, mode: base.mode, toolsets: base.toolsets };
      for (const chat of c.filter((x) => !x.prefs)) {
        await window.kodawa.invoke('chats:setPrefs', { chatId: chat.id, modelId: chat.modelId, prefs });
        chat.prefs = prefs;
      }
      localStorage.setItem(PREFS_BACKFILLED_KEY, '1');
    }
    chatsRef.current = c;
    setChats(c);
    setProjects(p);
  }, []);

  useEffect(() => {
    void (async () => {
      await loadStatus();
      // Chats come from this PC and show at once; the model list asks Bedrock in several regions and can take seconds.
      // Without keys the list still has the local Kodava model.
      await Promise.all([loadChats(), loadModels()]);
    })();
  }, [loadStatus, loadModels, loadChats]);

  // A saved model that is no longer offered falls back to the first one that is.
  useEffect(() => {
    if (!models.length || models.some((m) => m.id === modelId)) return;
    const next = models.find((m) => m.available && !m.local) ?? models.find((m) => m.available);
    if (next) {
      localStorage.setItem(MODEL_KEY, next.id);
      void Promise.resolve().then(() => setModelId(next.id));
    }
  }, [models, modelId]);

  // Ctrl+Space toggles voice inside the window (Ctrl+Alt+Space works from any app); pane shortcuts open panes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Space') {
        e.preventDefault();
        voiceToggle.current();
        return;
      }
      // Ctrl+Plus, Ctrl+Minus and Ctrl+0 change the size of the whole app.
      const zoom = scaleKey(e);
      if (zoom !== null) {
        e.preventDefault();
        const ui = loadUiPrefs();
        saveUiPrefs({ ...ui, scale: stepScale(ui.scale, zoom) });
        return;
      }
      const pane = paneForKey(e);
      if (pane) {
        e.preventDefault();
        paneKey.current(pane);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    return window.kodawa.onChatEvent((event) => {
      if (event.type === 'progress') {
        const { chatId: id, startedAt, input, cached, output, usd, offline } = event;
        setProgress((cur) => ({ ...cur, [id]: nextProgress(cur[id], { startedAt, input, cached, output, usd, offline }) }));
        return;
      }
      const mine = event.chatId === chatIdRef.current;
      const live = liveParts.current;
      if (isLiveEvent(event)) {
        const next = applyLive(live.get(event.chatId) ?? [], event);
        // The AI waits for an Allow or for an answer to its question.
        if (event.type === 'approval') chime('ask');
        live.set(event.chatId, next);
        markActivity(event.chatId, waitsForUser(next) ? 'waiting' : 'working');
        if (event.type === 'turn') {
          // The answer took the waiting messages: they are saved now, between what it said before and after.
          setQueued((q) => (q[event.chatId] ? Object.fromEntries(Object.entries(q).filter(([k]) => k !== event.chatId)) : q));
          if (mine) {
            // The saved part of the answer and the fresh live part change places in one render once the saved copy has
            // loaded. Until then the old live part stays on screen, so the list never shrinks for a moment.
            turnLoading.current = event.chatId;
            const seq = ++loadSeq.current;
            const swap = (list: StoredMessage[] | null) => {
              if (turnLoading.current === event.chatId) turnLoading.current = null;
              if (seq !== loadSeq.current || chatIdRef.current !== event.chatId) return;
              if (list) setMessages(list);
              setStreaming(live.get(event.chatId) ?? null);
            };
            void window.kodawa.invoke('chats:messages', event.chatId).then(swap, () => swap(null));
            return;
          }
        }
        if (mine && turnLoading.current !== event.chatId) setStreaming(next);
        return;
      }
      live.delete(event.chatId);
      setProgress((cur) => {
        if (!(event.chatId in cur)) return cur;
        const next = { ...cur };
        delete next[event.chatId];
        return next;
      });
      // A reply that lands in another chat stays marked until that chat is opened.
      markActivity(event.chatId, mine ? null : 'done');
      // A stopped answer arrives as done with no token counts; it is not read aloud.
      const speakIt = speakNext.current === event.chatId && event.type === 'done' && event.inputTokens !== null;
      if (speakNext.current === event.chatId) speakNext.current = null;
      // A finished answer chimes, unless it is about to be read aloud; a stopped one stays quiet.
      if (event.type === 'done' && event.inputTokens !== null && !speakIt) chime('done');
      if (mine) {
        if (event.type === 'error') setError(event.message);
        setFlash({ mood: event.type === 'error' ? 'oops' : 'happy', at: Date.now() });
        turnLoading.current = null;
        const seq = ++loadSeq.current;
        // The finished answer stays on screen until its saved copy has loaded, then both change places in one render.
        // Clearing it first made the list shrink for a moment, and the view jumped far up when an answer arrived.
        void window.kodawa.invoke('chats:messages', event.chatId).then(
          (list) => {
            if (seq !== loadSeq.current || chatIdRef.current !== event.chatId) return;
            setMessages(list);
            if (!live.has(event.chatId)) setStreaming(null);
            const last = [...list].reverse().find((m) => m.role === 'assistant');
            if (speakIt && last) void sayRef.current(splitSpoken(last.content).spoken, loadVoicePrefs().voiceId);
          },
          () => {
            if (seq === loadSeq.current && chatIdRef.current === event.chatId && !live.has(event.chatId)) setStreaming(null);
          },
        );
      }
      void loadChats();
    });
  }, [loadChats, markActivity]);

  useEffect(() => window.kodawa.onChatsChanged(() => void loadChats()), [loadChats]);
  // A background check found models of a signed-in agent app.
  useEffect(() => window.kodawa.onModelsChanged(() => void loadModels()), [loadModels]);

  // Each chat has its own page in the AI browser: the panel shows the page of the chat on screen.
  useEffect(() => {
    void window.kodawa.invoke('browser:focus', chatId);
  }, [chatId]);

  // Answers that were already running when this window loaded (for example after a reload) are marked too.
  useEffect(() => {
    void window.kodawa.invoke('chats:running', undefined).then(async (ids) => {
      for (const id of ids) {
        const state = await window.kodawa.invoke('chat:live', id);
        if (state.running) setActivity((cur) => withActivity(cur, id, waitsForUser(state.parts) ? 'waiting' : 'working'));
      }
    });
  }, []);

  useEffect(() => {
    const show = (s: BrowserState) => {
      // The AI used the browser: bring its Browser tab to the front, whichever pane is showing.
      const revealed = browserReveal.current !== null && s.reveal !== browserReveal.current;
      browserReveal.current = s.reveal;
      if (s.visible && (!browserShown.current || revealed))
        setPanel((p) => ({ ...p, tabs: p.tabs.includes('browser') ? p.tabs : [...p.tabs, 'browser'], active: 'browser' }));
      browserShown.current = s.visible;
      setBrowser(s);
    };
    void window.kodawa.invoke('browser:state', undefined).then(show);
    return window.kodawa.onBrowserState(show);
  }, []);

  useEffect(() => {
    localStorage.setItem(PANEL_KEY, JSON.stringify({ ...panel, tabs: panel.tabs.filter((t) => t !== 'browser') }));
  }, [panel]);

  // Follow the answer while it streams, unless the user scrolled up to read. Whether they did comes from their own
  // scrolling, not from measuring after an update, so a list that changes size never counts as the user leaving.
  // A layout effect moves the view in the same frame the content grows, before any scroll event can see the gap.
  useLayoutEffect(() => {
    const box = listRef.current;
    if (!box || !stick.current) return;
    box.scrollTop = box.scrollHeight;
    lastTop.current = box.scrollTop;
  }, [messages, streaming, queued, error]);

  // The list can also change size with no new messages: the side panel opens, the box grows, text wraps again.
  useEffect(() => {
    const box = listRef.current;
    if (!box) return;
    const follow = new ResizeObserver(() => {
      if (!stick.current) return;
      box.scrollTop = box.scrollHeight;
      lastTop.current = box.scrollTop;
    });
    follow.observe(box);
    return () => follow.disconnect();
  }, []);

  // Pictures dropped anywhere on the window go into the message box, and a dropped file never replaces the app.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) void addFilesRef.current(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  /** Back near the bottom follows again; only moving up stops following. Content growing below never does. */
  function onListScroll() {
    const box = listRef.current;
    if (!box) return;
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 160) stick.current = true;
    else if (box.scrollTop < lastTop.current) stick.current = false;
    lastTop.current = box.scrollTop;
  }

  const current = models.find((m) => m.id === modelId);
  const tabs = panel.tabs.filter((t) => t !== 'browser' || browser.visible);
  if (browser.visible && !tabs.includes('browser')) tabs.push('browser');
  const activeTab = panel.active && tabs.includes(panel.active) ? panel.active : (tabs[tabs.length - 1] ?? null);
  const chatTitle = chats.find((c) => c.id === chatId)?.title ?? 'New chat';
  // A new chat is not in the list until loadChats() returns; until then it still belongs to the draft project.
  const chat = chatId ? chats.find((c) => c.id === chatId) : undefined;
  const projectId = chatId ? (chat ? chat.projectId : draftProjectId) : draftProjectId;
  const projectFolder = projects.find((p) => p.id === projectId)?.folder ?? null;
  const pinned = messages.filter((m) => m.pinned);
  const totals = changeTotals(paneData.changes);
  const runningTasks = paneData.tasks.filter((t) => t.status === 'running').length;
  const planDone = paneData.plan ? paneData.plan.steps.filter((s) => s.status === 'completed').length : 0;
  const changeBadge = paneData.changes.length ? (
    <span className="badge-count">
      <span className="plus">+{num(totals.added)}</span> <span className="minus">−{num(totals.removed)}</span>
    </span>
  ) : null;
  const paneMeta: Partial<Record<PaneId, React.ReactNode>> = {
    changes: changeBadge,
    tasks: runningTasks ? `${runningTasks} running` : paneData.tasks.length ? `${paneData.tasks.length} done` : null,
    plan: paneData.plan?.steps.length ? `${planDone}/${paneData.plan.steps.length}` : null,
    browser: browser.visible && browser.url ? browser.title || browser.url : null,
  };
  const tabBadges: Partial<Record<PaneId, React.ReactNode>> = {
    changes: changeBadge,
    tasks: runningTasks ? <span className="badge-dot" aria-label={`${runningTasks} running`} /> : null,
    plan: paneData.plan?.steps.length ? (
      <span className="badge-count">
        {planDone}/{paneData.plan.steps.length}
      </span>
    ) : null,
  };

  function openPane(id: PaneId) {
    if (id === 'browser' && !browser.visible) void window.kodawa.invoke('browser:setVisible', true);
    if (id === 'terminal') setTerminalFocus((n) => n + 1);
    setPanel((p) => ({ ...p, tabs: p.tabs.includes(id) ? p.tabs : [...p.tabs, id], active: id }));
  }

  function closePane(id: PaneId) {
    if (id === 'browser') void window.kodawa.invoke('browser:setVisible', false);
    setPanel((p) => {
      const left = p.tabs.filter((t) => t !== id);
      return { ...p, tabs: left, active: p.active === id ? (left[left.length - 1] ?? null) : p.active };
    });
  }

  /** Menu and shortcuts: a pane in front closes, any other comes to the front. */
  function togglePane(id: PaneId) {
    if (activeTab === id) closePane(id);
    else openPane(id);
  }

  async function forkFrom(m: StoredMessage) {
    if (!chatId) return;
    try {
      const { chatId: id } = await window.kodawa.invoke('chats:fork', { chatId, messageId: m.id });
      await loadChats();
      await openChat(id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function togglePin(m: StoredMessage) {
    await window.kodawa.invoke('messages:pin', { messageId: m.id, pinned: !m.pinned });
    setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, pinned: !m.pinned } : x)));
  }

  function askAside(m: StoredMessage) {
    const q = quote(messageText(m.content, m.parts));
    setSideDraft((d) => (d.trim() ? `${d.trimEnd()}\n\n${q}` : q));
    setSideFocus((n) => n + 1);
    openPane('side');
  }

  function jumpTo(id: string) {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  function renderPane(id: PaneId) {
    switch (id) {
      case 'changes':
        return <ChangesPane chatId={chatId} changes={paneData.changes} rev={paneData.changesRev} />;
      case 'browser':
        return <BrowserPane state={browser} suspended={showSettings || resizing} />;
      case 'files':
        return <FilesPane folder={projectFolder} onMention={(p) => setDraft((d) => `${d ? `${d.trimEnd()} ` : ''}"${p}" `)} />;
      case 'terminal':
        return <TerminalPane startIn={projectFolder} focusKey={terminalFocus} />;
      case 'side':
        return (
          <SideChatPane
            parentId={chatId}
            parentTitle={chatTitle}
            modelId={modelId}
            toolsets={toolsets}
            mode={mode}
            effort={effort}
            canSend={!!status?.aws}
            draft={sideDraft}
            onDraft={setSideDraft}
            focusKey={sideFocus}
          />
        );
      case 'tasks':
        return <TasksPane chatId={chatId} tasks={paneData.tasks} />;
      case 'plan':
        return <PlanPane chatId={chatId} plan={paneData.plan} />;
    }
  }
  const chatCost = useMemo(() => {
    let total = 0;
    let counted = 0;
    let unknown = false;
    for (const m of messages) {
      if (m.role !== 'assistant' || !(m.outputTokens ?? 0)) continue;
      const c = costOf(m.modelId, m.inputTokens, m.outputTokens, m.cacheReadTokens, m.cacheWriteTokens);
      if (c === null) unknown = true;
      else {
        total += c;
        counted++;
      }
    }
    return counted || unknown ? { total, unknown } : null;
  }, [messages]);

  async function openChat(id: string | null, projectId: string | null = null) {
    if (id && id === chatIdRef.current) return;
    // Each chat keeps its own unsent text and pictures.
    const leaving = chatIdRef.current ?? `new:${draftProjectId ?? ''}`;
    if (draft.trim() || attachments.length) drafts.current.set(leaving, { text: draft, attachments });
    else drafts.current.delete(leaving);
    const arriving = id ?? `new:${projectId ?? ''}`;
    const kept = drafts.current.get(arriving);
    drafts.current.delete(arriving);
    setDraft(kept?.text ?? '');
    setAttachments(kept?.attachments ?? []);
    if (sideDraft.trim()) sideDrafts.current.set(leaving, sideDraft);
    else sideDrafts.current.delete(leaving);
    setSideDraft(sideDrafts.current.get(arriving) ?? '');
    sideDrafts.current.delete(arriving);
    showPrefs(id);
    chatIdRef.current = id;
    stick.current = true;
    turnLoading.current = null;
    if (id) setActivity((cur) => (cur[id] === 'done' ? withActivity(cur, id, null) : cur));
    setChatId(id);
    setDraftProjectId(id ? null : projectId);
    setError('');
    setStreaming(id ? (liveParts.current.get(id) ?? null) : null);
    const seq = ++loadSeq.current;
    if (!id) {
      setMessages([]);
      return;
    }
    const [list, state] = await Promise.all([window.kodawa.invoke('chats:messages', id), window.kodawa.invoke('chat:live', id)]);
    if (seq !== loadSeq.current) return;
    setMessages(list);
    setQueued((q) => ({ ...q, [id]: state.queued }));
    // Still answering (for example after a reload): show what it has so far, with any approval waiting.
    if (state.running) {
      const parts = liveParts.current.get(id) ?? state.parts;
      liveParts.current.set(id, parts);
      setStreaming(parts);
    }
  }

  async function send() {
    const text = draft.trim();
    const pictures = attachments;
    if (!text && !pictures.length) return;
    setDraft('');
    setAttachments([]);
    stick.current = true;
    if (streaming !== null && chatId) await sendWhileWorking(chatId, text, pictures);
    else await sendText(text, undefined, true, pictures);
  }

  /** Shows one chat's own settings in the composer: its saved ones, else the last ones chosen. */
  function showPrefs(id: string | null) {
    const base = defaultPrefs();
    const chat = id ? chatsRef.current.find((c) => c.id === id) : undefined;
    setModelId(chat?.modelId || base.modelId);
    setEffort(chat?.prefs?.effort ?? base.effort);
    setMode(chat?.prefs?.mode ?? base.mode);
    setToolsets(chat?.prefs?.toolsets ?? base.toolsets);
  }

  /** A setting changed in the composer or in Settings: it is this chat's own, and new chats start from it. */
  function changePrefs(patch: { modelId?: string; effort?: Effort; mode?: PermissionMode; toolsets?: Toolsets }) {
    const next = { modelId: patch.modelId ?? modelId, effort: patch.effort ?? effort, mode: patch.mode ?? mode, toolsets: patch.toolsets ?? toolsets };
    if (patch.modelId) {
      setModelId(patch.modelId);
      localStorage.setItem(MODEL_KEY, patch.modelId);
    }
    if (patch.effort) {
      setEffort(patch.effort);
      localStorage.setItem(EFFORT_KEY, patch.effort);
    }
    if (patch.mode) {
      setMode(patch.mode);
      localStorage.setItem(MODE_KEY, patch.mode);
    }
    if (patch.toolsets) {
      setToolsets(patch.toolsets);
      localStorage.setItem(TOOLSETS_KEY, JSON.stringify(patch.toolsets));
    }
    const id = chatIdRef.current;
    if (!id) return;
    const prefs: ChatPrefs = { effort: next.effort, mode: next.mode, toolsets: next.toolsets };
    chatsRef.current = chatsRef.current.map((c) => (c.id === id ? { ...c, modelId: next.modelId, prefs } : c));
    setChats(chatsRef.current);
    void window.kodawa.invoke('chats:setPrefs', { chatId: id, modelId: next.modelId, prefs });
  }

  /**
   * Adds pasted, dropped or picked files to the message box. Pictures go to the model as images; anything else
   * (videos, audio, documents) goes as a file the model works with through its tools. Problems are explained once.
   */
  async function addFiles(files: File[]) {
    const isPicture = (f: File) => ATTACHMENT_TYPES.includes(f.type) && f.size <= MAX_ATTACHMENT_BYTES;
    const pictures = files.filter(isPicture);
    const others = files.filter((f) => !isPicture(f));
    const havePictures = attachments.filter((a) => a.kind === 'image').length;
    const haveFiles = attachments.length - havePictures;
    const takenPictures = pictures.slice(0, Math.max(0, MAX_ATTACHMENTS - havePictures));
    const takenFiles = others.slice(0, Math.max(0, MAX_FILES - haveFiles));
    if (takenPictures.length < pictures.length) setError(`At most ${MAX_ATTACHMENTS} pictures go with one message.`);
    else if (takenFiles.length < others.length) setError(`At most ${MAX_FILES} files go with one message.`);
    const read: Attachment[] = [];
    for (const f of takenPictures) {
      read.push({ id: crypto.randomUUID(), kind: 'image', name: f.name || 'Pasted image', size: f.size, mime: f.type, bytes: new Uint8Array(await f.arrayBuffer()), url: URL.createObjectURL(f) });
    }
    for (const f of takenFiles) {
      const where = window.kodawa.pathForFile(f);
      if (!where && f.size > MAX_PASTED_FILE_BYTES) {
        setError(`"${f.name}" is too big to paste. Drop it from its folder or pick it with Add files instead.`);
        continue;
      }
      const base = { id: crypto.randomUUID(), kind: 'file' as const, name: f.name || 'Pasted file', size: f.size, mime: f.type };
      read.push(where ? { ...base, path: where } : { ...base, bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    if (read.length) setAttachments((cur) => [...cur, ...read]);
  }

  function removeAttachment(id: string) {
    const gone = attachments.find((a) => a.id === id);
    if (gone?.url) URL.revokeObjectURL(gone.url);
    setAttachments((cur) => cur.filter((a) => a.id !== id));
  }

  /** The chat is answering: the message waits for its next step (or starts the next answer if this one is ending). */
  async function sendWhileWorking(id: string, text: string, pictures: Attachment[] = []) {
    setError('');
    try {
      const { images, files } = uploadsOf(pictures);
      const r = await window.kodawa.invoke('chat:send', { chatId: id, modelId, text, toolsets, mode, effort, images, files });
      // It answered the question the model was asking; the question card shows the answer.
      if (r.answered) return;
      const shown = pictures.length ? `${text}${text ? '\n\n' : ''}(${pictures.length} attached)` : text;
      if (r.queued) setQueued((q) => ({ ...q, [id]: [...(q[id] ?? []), shown] }));
      else {
        // The answer ended in the meantime, so this message started a new one.
        liveParts.current.set(id, []);
        if (chatIdRef.current === id) setStreaming([]);
        const list = await window.kodawa.invoke('chats:messages', id);
        if (chatIdRef.current === id) setMessages(list);
      }
    } catch (e) {
      setDraft((d) => d || text);
      if (pictures.length) setAttachments((cur) => (cur.length ? cur : pictures));
      setError((e as Error).message);
    }
  }

  /** What goes to the app with a message: picture bytes, and files by their place on disk (or bytes when pasted). */
  function uploadsOf(pictures: Attachment[]) {
    const shots = pictures.filter((a) => a.kind === 'image' && a.bytes);
    const docs = pictures.filter((a) => a.kind === 'file');
    return {
      shots,
      images: shots.length ? shots.map((a) => a.bytes!) : undefined,
      files: docs.length ? docs.map((a) => ({ name: a.name, size: a.size, mime: a.mime, ...(a.path ? { path: a.path } : { bytes: a.bytes }) })) : undefined,
    };
  }

  async function sendText(text: string, voiceReply?: 'hi' | 'en', fromDraft = false, pictures: Attachment[] = []) {
    if (streaming !== null) return;
    setError('');
    const optimistic: StoredMessage = {
      id: `pending-${Date.now()}`,
      chatId: chatId ?? '',
      role: 'user',
      content: text,
      parts: pictures.length
        ? [
            ...pictures.filter((a) => a.kind === 'image').map((a) => ({ type: 'image' as const, src: a.url ?? '' })),
            ...pictures.filter((a) => a.kind === 'file').map((a) => ({ type: 'file' as const, path: a.path ?? '', name: a.name, size: a.size, mime: a.mime })),
            ...(text ? [{ type: 'text' as const, text }] : []),
          ]
        : null,
      modelId: null,
      inputTokens: null,
      outputTokens: null,
      createdAt: Date.now(),
    };
    try {
      setMessages((m) => [...m, optimistic]);
      setStreaming([]);
      const { shots, images, files } = uploadsOf(pictures);
      const { chatId: id } = await window.kodawa.invoke('chat:send', { chatId, modelId, text, toolsets, projectId: draftProjectId, voiceReply, mode, effort, images, files });
      // The saved copy shows the pictures from the image store; the thumbnails' blob addresses can go soon after.
      if (shots.length) setTimeout(() => shots.forEach((a) => a.url && URL.revokeObjectURL(a.url)), 60_000);
      if (voiceReply) speakNext.current = id;
      if (id !== chatId) {
        chatIdRef.current = id;
        setChatId(id);
        void loadChats();
      }
    } catch (e) {
      // Take the unsent message back out, and give typed text back to the box.
      setMessages((m) => m.filter((x) => x.id !== optimistic.id));
      if (fromDraft) setDraft((d) => d || text);
      if (fromDraft && pictures.length) setAttachments((cur) => (cur.length ? cur : pictures));
      setStreaming(null);
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    addFilesRef.current = addFiles;
    paneKey.current = togglePane;
    voiceLinks.current = { setStatus: voice.setStatus, sendText };
    voiceToggle.current = () => {
      voice.hush();
      voice.toggle();
    };
  });

  return (
    <div
      className={`app${activeTab ? ' with-panel' : ''}${resizing ? ' resizing' : ''}`}
      style={activeTab && panel.width ? ({ '--panel-w': `${panel.width}px` } as React.CSSProperties) : undefined}
    >
      <Sidebar
        chats={chats}
        projects={projects}
        chatId={chatId}
        draftProjectId={draftProjectId}
        activity={activity}
        onOpenChat={(id) => void openChat(id)}
        onNewChat={(projectId) => void openChat(null, projectId)}
        onChanged={() => void loadChats()}
        onSettings={() => setShowSettings(true)}
      />

      <main className="main">
        <header className="topbar">
          <h1 className="chat-title">{chatTitle}</h1>
          {current?.note && <span className="muted small">{current.note}</span>}
          {modelError && <span className="error small">{modelError}</span>}
          <div className="topbar-actions">
            <button type="button" className="ghost small" title="Refresh model list" onClick={() => void loadModels(true)}>
              Refresh
            </button>
            <PaneMenu tabs={tabs} meta={paneMeta} onPick={togglePane} />
          </div>
        </header>

        <section className="messages" aria-live="polite" ref={listRef} onScroll={onListScroll}>
          {pinned.length > 0 && (
            <nav className="pinned-strip" aria-label="Pinned messages">
              <IconPin size={14} />
              {pinned.map((m) => (
                <button key={m.id} type="button" className="pin-chip" title="Go to this message" onClick={() => jumpTo(m.id)}>
                  {messageText(m.content, m.parts).replace(/\s+/g, ' ').slice(0, 60) || 'Message'}
                </button>
              ))}
            </nav>
          )}
          {messages.length === 0 && streaming === null && (
            <div className="empty">
              <h1>Kya scene hai?</h1>
              <p className="muted">Pick a model and ask anything. Kodava (local) costs nothing; Bedrock models use your AWS credits.</p>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={m.id} id={`msg-${m.id}`} className={`msg-row ${m.role}${m.pinned ? ' pinned' : ''}${i === messages.length - 1 ? ' last' : ''}`}>
              <article className={`msg ${m.role}`}>
                {m.role === 'user' ? (
                  <Fold text={m.content}>
                    <MessageBody m={m} />
                  </Fold>
                ) : (
                  <MessageBody m={m} />
                )}
                {/* Imported answers have no model of ours to name; forked copies keep the label but have no tokens or cost of their own. */}
                {m.role === 'assistant' && m.modelId && !m.modelId.startsWith('imported:') && (
                  <footer className="meta">
                    {models.find((x) => x.id === m.modelId)?.label ?? m.modelId}
                    {(m.outputTokens ?? 0) > 0 && ` · ${tokenText(m)}`}
                    {(m.outputTokens ?? 0) > 0 &&
                      (() => {
                        const c = costOf(m.modelId, m.inputTokens, m.outputTokens, m.cacheReadTokens, m.cacheWriteTokens);
                        return c === null ? '' : ` · ${formatUsd(c)}`;
                      })()}
                  </footer>
                )}
              </article>
              <MessageActions m={m} now={now} onFork={(x) => void forkFrom(x)} onPin={(x) => void togglePin(x)} onSide={askAside} />
            </div>
          ))}
          {streaming !== null && (
            <article className="msg assistant streaming">{streaming.length ? <Parts parts={streaming} live /> : <p className="muted">Thinking…</p>}</article>
          )}
          {streaming !== null && chatId && progress[chatId] && <LiveMeter p={progress[chatId]} />}
          {(() => {
            // The plan of the latest turn sits under the answer, like a task list; a new message without a plan leaves it in the Plan pane.
            const plan = paneData.plan;
            if (!chatId || !plan?.steps.length) return null;
            const lastAsk = [...messages].reverse().find((m) => m.role === 'user')?.createdAt ?? 0;
            if (streaming === null && plan.updatedAt < lastAsk) return null;
            return <PlanCard plan={plan} working={streaming !== null} />;
          })()}
          {chatId &&
            (queued[chatId] ?? []).map((text, i) => (
              <div key={`queued-${i}`} className="msg-row user queued">
                <article className="msg user">
                  <Fold text={text}>
                    <Markdown text={text} />
                  </Fold>
                </article>
                <p className="queued-note">Sent while it works · the AI reads it at its next step</p>
              </div>
            ))}
          {error && <p className="error">{error}</p>}
          <div ref={endRef} />
        </section>

        <Composer
          draft={draft}
          onDraft={setDraft}
          onSend={() => void send()}
          onStop={() => chatId && void window.kodawa.invoke('chat:abort', chatId)}
          busy={streaming !== null}
          canSend={(!!draft.trim() || attachments.length > 0) && !!status?.aws}
          attachments={attachments}
          onFiles={(files) => void addFiles(files)}
          onRemoveAttachment={removeAttachment}
          dragging={dragging}
          toolsets={toolsets}
          onToolsets={(next) => changePrefs({ toolsets: next })}
          projectName={(() => {
            return projects.find((p) => p.id === projectId)?.name ?? null;
          })()}
          models={models}
          modelId={modelId}
          onModel={(id) => changePrefs({ modelId: id })}
          cost={chatCost}
          mode={mode}
          onMode={(m) => changePrefs({ mode: m })}
          effort={effort}
          onEffort={(e) => changePrefs({ effort: e })}
          onConnectors={() => {
            setSettingsAt('connectors');
            setShowSettings(true);
          }}
          voice={{
            listening: voice.listening,
            speaking: voice.speaking,
            status: voice.status,
            onToggle: () => {
              voice.hush();
              voice.toggle();
            },
          }}
        />
      </main>

      {activeTab && (
        <SidePanel
          tabs={tabs}
          active={activeTab}
          badges={tabBadges}
          onActivate={(id) => setPanel((p) => ({ ...p, active: id }))}
          onClose={closePane}
          onWidth={(w) => setPanel((p) => ({ ...p, width: w }))}
          onResizing={setResizing}
        >
          {renderPane(activeTab)}
        </SidePanel>
      )}

      {showMascot && <Mascot streaming={streaming} listening={voice.listening} speaking={voice.speaking} flash={flash} />}

      {showSettings && (
        <Settings
          status={status}
          models={models}
          mode={mode}
          onMode={(m) => changePrefs({ mode: m })}
          effort={effort}
          onEffort={(e) => changePrefs({ effort: e })}
          section={settingsAt}
          onClose={() => {
            setShowSettings(false);
            setSettingsAt(undefined);
          }}
          onChanged={() => {
            // Agent apps can add models without any AWS keys, so the list is read again either way.
            void loadStatus().then(() => void loadModels(true));
            void loadChats();
          }}
        />
      )}
    </div>
  );
}
