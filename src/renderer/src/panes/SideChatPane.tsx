import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MessagePart, StoredMessage, Toolsets } from '@shared/ipc-types';
import type { Effort, PermissionMode } from '@shared/modes';
import { visiblePart } from '@shared/speech';
import { Markdown } from '../Markdown';
import { Parts } from '../Parts';
import { IconPlus, IconStop, IconUp } from '../icons';
import { applyLive, isLiveEvent } from '../live';
import { Empty } from './Empty';

interface Props {
  parentId: string | null;
  parentTitle: string;
  modelId: string;
  toolsets: Toolsets;
  mode: PermissionMode;
  effort: Effort;
  canSend: boolean;
  /** The draft lives in the app, so a quote can be added from a message and it survives tab switches. */
  draft: string;
  onDraft: (text: string | ((d: string) => string)) => void;
  /** Changes when the box should take the focus (a quote was added). */
  focusKey: number;
}

/** Quotes a message as Markdown, cut to a readable length. */
export function quote(text: string): string {
  const t = text.trim();
  const cut = t.length > 600 ? `${t.slice(0, 600)}…` : t;
  return `${cut
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')}\n\n`;
}

/** A second, smaller conversation about the open chat; it sees that chat but does not change it. */
export function SideChatPane({ parentId, parentTitle, modelId, toolsets, mode, effort, canSend, draft, onDraft, focusKey }: Props) {
  const [sideId, setSideId] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [streaming, setStreaming] = useState<MessagePart[] | null>(null);
  const [error, setError] = useState('');
  const sideRef = useRef<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // The newest side chat of this chat, if there is one.
  useEffect(() => {
    let alive = true;
    sideRef.current = null;
    void (async () => {
      const id = parentId ? await window.kodawa.invoke('chats:side', parentId) : null;
      if (!alive) return;
      sideRef.current = id;
      setSideId(id);
      setError('');
      const [list, live] = id ? await Promise.all([window.kodawa.invoke('chats:messages', id), window.kodawa.invoke('chat:live', id)]) : [[], null];
      if (!alive) return;
      setMessages(list);
      setStreaming(live?.running ? live.parts : null);
    })();
    return () => {
      alive = false;
    };
  }, [parentId]);

  useEffect(
    () =>
      window.kodawa.onChatEvent((e) => {
        if (!sideRef.current || e.chatId !== sideRef.current) return;
        if (isLiveEvent(e)) {
          setStreaming((p) => applyLive(p ?? [], e));
          return;
        }
        if (e.type === 'error') setError(e.message);
        setStreaming(null);
        void window.kodawa.invoke('chats:messages', e.chatId).then((list) => sideRef.current === e.chatId && setMessages(list));
      }),
    [],
  );

  // Opened from a message's "Ask in side chat": the quote is in the box, the cursor after it.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusKey]);

  useLayoutEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, streaming]);

  async function send() {
    const text = draft.trim();
    if (!text || !parentId || streaming !== null || !canSend) return;
    onDraft('');
    setError('');
    const pending: StoredMessage = {
      id: `pending-${messages.length}`,
      chatId: sideId ?? '',
      role: 'user',
      content: text,
      parts: null,
      modelId: null,
      inputTokens: null,
      outputTokens: null,
      createdAt: Date.now(),
    };
    setMessages((m) => [...m, pending]);
    setStreaming([]);
    try {
      const { chatId } = await window.kodawa.invoke('chat:send', { chatId: sideId, parentId, modelId, text, toolsets, mode, effort });
      if (chatId !== sideRef.current) {
        sideRef.current = chatId;
        setSideId(chatId);
        // Events sent before the id was known are in the live state.
        const live = await window.kodawa.invoke('chat:live', chatId);
        if (live.running) setStreaming(live.parts);
      }
    } catch (e) {
      setMessages((m) => m.filter((x) => x.id !== pending.id));
      onDraft((d) => d || text);
      setStreaming(null);
      setError((e as Error).message);
    }
  }

  if (!parentId) return <Empty title="No chat yet">A side chat is about a chat. Send something in the main chat first, then ask about it here.</Empty>;

  return (
    <div className="side-chat">
      <div className="side-head">
        <span className="muted small side-about" title={parentTitle}>
          About “{parentTitle}”
        </span>
        <button
          type="button"
          className="ghost small"
          disabled={streaming !== null || (!sideId && !messages.length)}
          onClick={() => {
            sideRef.current = null;
            setSideId(null);
            setMessages([]);
            setError('');
          }}
        >
          <IconPlus size={14} /> New
        </button>
      </div>
      <div className="side-messages">
        {!messages.length && streaming === null && (
          <p className="muted small side-hint">Ask about the chat without adding to it: what a step did, what an error means, what to try next.</p>
        )}
        {messages.map((m) => (
          <article key={m.id} className={`msg ${m.role}`}>
            {m.parts ? <Parts parts={m.parts} /> : <Markdown text={visiblePart(m.content)} />}
          </article>
        ))}
        {streaming !== null && (
          <article className="msg assistant streaming">{streaming.length ? <Parts parts={streaming} live /> : <p className="muted">Thinking…</p>}</article>
        )}
        {error && <p className="error small">{error}</p>}
        <div ref={endRef} />
      </div>
      <form
        className="side-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={boxRef}
          value={draft}
          rows={2}
          placeholder="Ask in the side chat"
          aria-label="Side chat message"
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {streaming !== null ? (
          <button
            type="button"
            className="icon-btn send"
            title="Stop"
            aria-label="Stop the side chat"
            onClick={() => sideId && void window.kodawa.invoke('chat:abort', sideId)}
          >
            <IconStop size={14} />
          </button>
        ) : (
          <button type="submit" className="icon-btn send" title="Send" aria-label="Send in side chat" disabled={!draft.trim() || !canSend}>
            <IconUp size={14} />
          </button>
        )}
      </form>
    </div>
  );
}
