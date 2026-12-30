import { useState } from 'react';
import type { StoredMessage } from '@shared/ipc-types';
import { IconCheck, IconCopy, IconFork, IconPin, IconSideChat } from './icons';
import { messageText } from './live';
import { fullTime, timeAgo } from './time';

interface Props {
  m: StoredMessage;
  now: number;
  onFork: (m: StoredMessage) => void;
  onPin: (m: StoredMessage) => void;
  onSide: (m: StoredMessage) => void;
}

/** Copy, fork, pin and side chat under a message, with when it was sent. */
export function MessageActions({ m, now, onFork, onPin, onSide }: Props) {
  const [copied, setCopied] = useState(false);
  const saved = !m.id.startsWith('pending-');
  return (
    <div className="msg-actions">
      <button
        type="button"
        className="act"
        title={copied ? 'Copied' : 'Copy'}
        aria-label="Copy message"
        onClick={() => {
          void window.kodawa.invoke('clipboard:write', messageText(m.content, m.parts)).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          });
        }}
      >
        {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
      </button>
      {saved && (
        <button type="button" className="act" title="Fork: a new chat with everything up to here" aria-label="Fork from this message" onClick={() => onFork(m)}>
          <IconFork size={14} />
        </button>
      )}
      {saved && (
        <button
          type="button"
          className={`act${m.pinned ? ' on' : ''}`}
          title={m.pinned ? 'Unpin' : 'Pin to the top of the chat'}
          aria-pressed={!!m.pinned}
          aria-label={m.pinned ? 'Unpin message' : 'Pin message'}
          onClick={() => onPin(m)}
        >
          <IconPin size={14} />
        </button>
      )}
      <button type="button" className="act" title="Ask about this in a side chat" aria-label="Ask in side chat" onClick={() => onSide(m)}>
        <IconSideChat size={14} />
      </button>
      <time className="act-time" aria-hidden="true" dateTime={new Date(m.createdAt).toISOString()} title={fullTime(m.createdAt)}>
        {timeAgo(m.createdAt, now)}
      </time>
    </div>
  );
}
