import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { MessagePart } from '@shared/ipc-types';
import { FLASH_MS, isBusy, LINES, pickMood, POKE_LINES, SLEEP_AFTER_MS, type Flash, type Mood, type Reaction } from './mascot-mood';

const W = 56;
const H = 63;
const WALK_PX_PER_S = 70;
const PREF_KEY = 'kodawa.mascot';
const PREF_EVENT = 'kodawa:mascot';

export function mascotOn(): boolean {
  return localStorage.getItem(PREF_KEY) !== 'off';
}

export function setMascotOn(on: boolean): void {
  localStorage.setItem(PREF_KEY, on ? 'on' : 'off');
  window.dispatchEvent(new Event(PREF_EVENT));
}

export function useMascotOn(): boolean {
  const [on, setOn] = useState(mascotOn);
  useEffect(() => {
    const update = () => setOn(mascotOn());
    window.addEventListener(PREF_EVENT, update);
    return () => window.removeEventListener(PREF_EVENT, update);
  }, []);
  return on;
}

/** Places Koda can stand: on top of the composer, beside Settings, and next to the logo. */
type Perch = 'composer' | 'sidebar' | 'header';
interface Spot {
  perch: Perch;
  x: number;
  y: number;
  /** Which way the speech bubble leans so it stays on screen. */
  edge: 'left' | 'right' | 'mid';
}

function box(selector: string): DOMRect | null {
  return document.querySelector(selector)?.getBoundingClientRect() ?? null;
}

function rangeOf(perch: Perch): { minX: number; maxX: number; y: number } | null {
  let r: { minX: number; maxX: number; y: number } | null = null;
  if (perch === 'composer') {
    const wrap = box('.composer-wrap');
    const input = box('.composer');
    // Feet on the composer's top edge (not on the cost line above it), so Koda stands instead of hovering.
    if (wrap && input) r = { minX: input.left + 6, maxX: input.right - W - 6, y: input.top - H + 5 };
  } else if (perch === 'sidebar') {
    const btn = box('.settings-btn');
    const side = box('.sidebar');
    if (btn && side) r = { minX: btn.right + 10, maxX: side.right - W - 12, y: btn.bottom - H };
  } else {
    const dot = box('.brand .dot');
    const next = box('.new-chat');
    const side = box('.sidebar');
    if (dot && next && side) r = { minX: dot.right + 18, maxX: side.right - W - 14, y: next.top - H + 3 };
  }
  return r && r.maxX >= r.minX ? r : null;
}

function spotAt(perch: Perch, wantX: number): Spot | null {
  const r = rangeOf(perch);
  if (!r) return null;
  const x = Math.round(Math.min(r.maxX, Math.max(r.minX, wantX)));
  const edge = x < 90 ? 'left' : x > window.innerWidth - 150 ? 'right' : 'mid';
  return { perch, x, y: Math.round(r.y), edge };
}

function randomSpot(): Spot | null {
  const roll = Math.random();
  const perch: Perch = roll < 0.62 ? 'composer' : roll < 0.84 ? 'sidebar' : 'header';
  const r = rangeOf(perch);
  return r ? spotAt(perch, r.minX + Math.random() * (r.maxX - r.minX)) : null;
}

const LABEL: Record<Mood, string> = {
  idle: 'hanging out',
  sleep: 'asleep',
  think: 'thinking',
  write: 'writing',
  code: 'working on files',
  browse: 'browsing',
  desktop: 'using your PC',
  ask: 'waiting for your OK',
  listen: 'listening',
  speak: 'speaking',
  happy: 'happy',
  oops: 'worried',
  poke: 'giggling',
  dizzy: 'dizzy',
  wave: 'waving',
};

interface Props {
  streaming: MessagePart[] | null;
  listening: boolean;
  speaking: boolean;
  flash: Flash | null;
}

export function Mascot({ streaming, listening, speaking, flash }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<Spot | null>(null);
  const timers = useRef(new Set<number>());
  const reactionTimer = useRef(0);
  const clicks = useRef<number[]>([]);
  const lastActive = useRef(0);
  const asleepRef = useRef(false);
  const reduced = useRef(window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const [spot, setSpot] = useState<Spot | null>(null);
  const [walkMs, setWalkMs] = useState(0);
  const [walking, setWalking] = useState(false);
  const [phase, setPhase] = useState<'here' | 'zip-out' | 'zip-in'>('here');
  const [facing, setFacing] = useState<1 | -1>(1);
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const [pokeLine, setPokeLine] = useState(POKE_LINES[0]);
  const [asleep, setAsleep] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const mood = pickMood({ streaming, listening, speaking, flash, reaction, idleMs: asleep ? SLEEP_AFTER_MS : 0, now });
  const busy = isBusy(mood);

  // A speech bubble pops up for a moment each time the mood changes.
  const [said, setSaid] = useState<{ mood: Mood; at: number }>({ mood, at: 0 });
  if (said.mood !== mood) setSaid({ mood, at: now });
  const line = mood === 'poke' ? pokeLine : LINES[mood];
  const bubble = line && (now - said.at < FLASH_MS || reaction !== null) ? line : null;

  const later = useCallback((ms: number, fn: () => void) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      fn();
    }, ms);
    timers.current.add(id);
  }, []);

  const place = useCallback((next: Spot, ms: number) => {
    spotRef.current = next;
    setWalkMs(ms);
    setSpot(next);
  }, []);

  /** Walk along the same perch, or zip into the antenna dot and pop out on another one. */
  const moveTo = useCallback(
    (next: Spot) => {
      const from = spotRef.current;
      if (!from || reduced.current) {
        place(next, 0);
        return;
      }
      if (from.perch === next.perch) {
        const dx = next.x - from.x;
        if (Math.abs(dx) < 4) return;
        const ms = Math.round((Math.abs(dx) / WALK_PX_PER_S) * 1000);
        setFacing(dx < 0 ? -1 : 1);
        setWalking(true);
        place(next, ms);
        later(ms, () => setWalking(false));
        return;
      }
      setPhase('zip-out');
      later(240, () => {
        place(next, 0);
        setFacing(next.x > from.x ? 1 : -1);
        setPhase('zip-in');
        later(340, () => setPhase('here'));
      });
    },
    [later, place],
  );

  const react = useCallback((r: Reaction, ms: number) => {
    window.clearTimeout(reactionTimer.current);
    setReaction(r);
    setNow(Date.now());
    reactionTimer.current = window.setTimeout(() => setReaction(null), ms);
  }, []);

  // First placement, a clock for moods, and keeping Koda on its perch when the layout moves.
  useEffect(() => {
    const pending = timers.current;
    lastActive.current = Date.now();
    const first = requestAnimationFrame(() => {
      const r = rangeOf('composer');
      const s = r && spotAt('composer', r.minX + 24);
      if (s) place(s, 0);
    });
    const tick = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      const sleepy = t - lastActive.current >= SLEEP_AFTER_MS;
      if (sleepy !== asleepRef.current) {
        asleepRef.current = sleepy;
        setAsleep(sleepy);
      }
      const cur = spotRef.current;
      const fixed = cur ? spotAt(cur.perch, cur.x) : spotAt('composer', 0);
      if (fixed && (!cur || fixed.x !== cur.x || fixed.y !== cur.y)) place(fixed, cur ? 220 : 0);
    }, 1000);
    return () => {
      cancelAnimationFrame(first);
      window.clearInterval(tick);
      window.clearTimeout(reactionTimer.current);
      for (const id of pending) window.clearTimeout(id);
      pending.clear();
    };
  }, [place]);

  // Eyes follow the pointer; any input wakes Koda up.
  useEffect(() => {
    let frame = 0;
    let px = 0;
    let py = 0;
    const look = () => {
      frame = 0;
      const el = rootRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const dx = px - (r.left + r.width / 2);
      const dy = py - (r.top + r.height * 0.45);
      const flip = el.classList.contains('face-left') ? -1 : 1;
      el.style.setProperty('--lx', `${(Math.max(-1, Math.min(1, dx / 160)) * 2.6 * flip).toFixed(2)}px`);
      el.style.setProperty('--ly', `${(Math.max(-1, Math.min(1, dy / 160)) * 2).toFixed(2)}px`);
    };
    const wake = () => {
      lastActive.current = Date.now();
      if (asleepRef.current) {
        asleepRef.current = false;
        setAsleep(false);
        react('wave', 1800);
      }
    };
    const onMove = (e: MouseEvent) => {
      px = e.clientX;
      py = e.clientY;
      wake();
      if (!frame) frame = requestAnimationFrame(look);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('keydown', wake);
    // Never sit between a dragged chat and its drop target.
    const dragOn = () => rootRef.current?.classList.add('dragging');
    const dragOff = () => rootRef.current?.classList.remove('dragging');
    window.addEventListener('dragstart', dragOn);
    window.addEventListener('dragend', dragOff);
    window.addEventListener('drop', dragOff);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('keydown', wake);
      window.removeEventListener('dragstart', dragOn);
      window.removeEventListener('dragend', dragOff);
      window.removeEventListener('drop', dragOff);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [react]);

  // Work happens next to the composer; when idle, wander between perches now and then.
  useEffect(() => {
    if (!spot) return;
    if (busy) {
      if (spot.perch !== 'composer') {
        const r = rangeOf('composer');
        const s = r && spotAt('composer', r.maxX - 40);
        if (s) later(0, () => moveTo(s));
      }
      return;
    }
    if (mood !== 'idle' || reduced.current) return;
    const id = window.setTimeout(
      () => {
        const s = randomSpot();
        if (s) moveTo(s);
      },
      6000 + Math.random() * 8000,
    );
    return () => window.clearTimeout(id);
  }, [busy, mood, spot, later, moveTo]);

  const onClick = () => {
    lastActive.current = Date.now();
    if (asleepRef.current || mood === 'sleep') {
      asleepRef.current = false;
      setAsleep(false);
      react('wave', 1800);
      return;
    }
    if (mood === 'dizzy') return;
    const t = Date.now();
    clicks.current = [...clicks.current.filter((c) => t - c < 1500), t];
    if (clicks.current.length >= 4) {
      clicks.current = [];
      react('dizzy', 2600);
      return;
    }
    setPokeLine(POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)]);
    react('poke', 1300);
  };

  return (
    <div
      ref={rootRef}
      className={`koda mood-${mood} ${phase}${walking ? ' walking' : ''}${busy ? ' busy' : ''}${facing < 0 ? ' face-left' : ''}`}
      data-mood={mood}
      style={{
        transform: `translate3d(${spot?.x ?? -200}px, ${spot?.y ?? -200}px, 0)`,
        transitionDuration: `${walkMs}ms`,
        visibility: spot ? 'visible' : 'hidden',
      }}
    >
      {bubble && (
        <div key={`${mood}-${said.at}-${line}`} className={`koda-bubble ${spot?.edge ?? 'mid'}${(spot?.y ?? 100) < 70 ? ' below' : ''}`}>
          {bubble}
        </div>
      )}
      <button type="button" className="koda-hit" aria-label={`Koda, ${LABEL[mood]}`} title="Koda" onClick={onClick}>
        <span className="koda-flip">
          <Figure mood={mood} />
        </span>
      </button>
    </div>
  );
}

const INK = '#ecebe6';
const FACE = '#1b1b19';
const SHELL = '#dcdad2';

function Eyes({ mood }: { mood: Mood }): ReactNode {
  const stroke = { fill: 'none', stroke: INK, strokeWidth: 2.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (mood) {
    case 'happy':
    case 'wave':
      return <path {...stroke} d="M19 34q4-6 8 0M37 34q4-6 8 0" />;
    case 'oops':
      return <path {...stroke} d="M20 29l6 6M26 29l-6 6M38 29l6 6M44 29l-6 6" />;
    case 'sleep':
      return <path {...stroke} d="M19 33q4 3.2 8 0M37 33q4 3.2 8 0" />;
    case 'poke':
      return <path {...stroke} d="M20 28.8l6 3.2-6 3.2M44 28.8l-6 3.2 6 3.2" />;
    case 'dizzy':
      return (
        <g className="k-spin" {...stroke} strokeWidth={1.8}>
          <path d="M23 32m-3.8 0a3.8 3.8 0 1 0 7.6 0a2.3 2.3 0 1 0-4.6 0" />
          <path d="M41 32m-3.8 0a3.8 3.8 0 1 0 7.6 0a2.3 2.3 0 1 0-4.6 0" />
        </g>
      );
    default: {
      const tall = mood === 'listen' ? 12 : 10.5;
      return (
        <g className="k-eyes">
          <rect className="k-eye" x="19" y={37.5 - tall} width="8" height={tall} rx="4" fill={INK} />
          <rect className="k-eye" x="37" y={37.5 - tall} width="8" height={tall} rx="4" fill={INK} />
          <g fill={FACE} opacity="0.5">
            <circle cx="24.6" cy={39.6 - tall} r="1.3" />
            <circle cx="42.6" cy={39.6 - tall} r="1.3" />
          </g>
        </g>
      );
    }
  }
}

function Mouth({ mood }: { mood: Mood }): ReactNode {
  const line = { fill: 'none', stroke: INK, strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (mood) {
    case 'happy':
    case 'wave':
      return <path d="M27.5 39q4.5 6 9 0z" fill={INK} />;
    case 'write':
    case 'speak':
      return <rect className="k-talk" x="29" y="39" width="6" height="3.4" rx="1.7" fill={INK} />;
    case 'oops':
    case 'dizzy':
      return <path {...line} d="M27 41q2.5-2 5 0t5 0" />;
    case 'sleep':
    case 'code':
      return <path {...line} d="M29.5 41h5" />;
    case 'think':
    case 'ask':
    case 'poke':
      return <circle cx="32" cy="41" r={mood === 'poke' ? 2.3 : 1.6} fill={INK} />;
    default:
      return <path {...line} d="M28.5 40q1.75 2.4 3.5 0q1.75 2.4 3.5 0" />;
  }
}

function Heart({ x, y, className }: { x: number; y: number; className?: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path className={`k-heart ${className ?? ''}`} d="M3 6.2C1.2 4.9 0 3.7 0 2.2 0 1 1 0 2.1 0c.4 0 .7.2.9.5.2-.3.5-.5.9-.5C5 0 6 1 6 2.2c0 1.5-1.2 2.7-3 4z" fill="#e0806b" />
    </g>
  );
}

function Props({ mood }: { mood: Mood }): ReactNode {
  switch (mood) {
    case 'think':
      return (
        <g className="k-dots" fill="#9a998f">
          <circle cx="49" cy="9" r="1.8" />
          <circle cx="55" cy="5.5" r="2.3" />
          <circle cx="61.5" cy="2" r="2.8" />
        </g>
      );
    case 'write':
      return (
        <g className="k-lines" fill="#9a998f">
          <rect x="62" y="30" width="9" height="1.8" rx="0.9" />
          <rect x="62" y="34" width="6" height="1.8" rx="0.9" />
          <rect x="62" y="38" width="8" height="1.8" rx="0.9" />
        </g>
      );
    case 'code':
      return (
        <g className="k-laptop">
          <rect x="16" y="47" width="32" height="12.5" rx="2" fill="#2b2b27" stroke="#4a4a44" strokeWidth="1" />
          <rect className="k-code" x="20" y="50" width="12" height="1.7" rx="0.85" fill="#8cc98c" />
          <rect className="k-code c2" x="23" y="53" width="17" height="1.7" rx="0.85" fill="#9a998f" />
          <rect className="k-code c3" x="23" y="56" width="9" height="1.7" rx="0.85" fill="#e3b35a" />
          <rect x="12" y="59.5" width="40" height="3" rx="1.5" fill="#3a3a35" />
        </g>
      );
    case 'browse':
      return (
        <g className="k-glass">
          <circle cx="64" cy="29" r="5.5" fill="rgb(127 179 230 / 0.18)" stroke={INK} strokeWidth="2.2" />
          <path d="M54 41.5l6-7.5" stroke={INK} strokeWidth="3" strokeLinecap="round" />
        </g>
      );
    case 'desktop':
      return (
        <path className="k-cursor" d="M58 45v12l3-3 2.3 5 2.2-1-2.3-5h4.2z" fill={INK} stroke="#121211" strokeWidth="1" strokeLinejoin="round" />
      );
    case 'ask':
      return (
        <text className="k-q" x="50" y="11" fill="#e3b35a">
          ?
        </text>
      );
    case 'listen':
      return (
        <g className="k-waves" fill="none" stroke="#7fb3e6" strokeWidth="2" strokeLinecap="round">
          <path d="M-1 26q-3 6 0 12" />
          <path className="w2" d="M-6 22.5q-5 9.5 0 19" />
        </g>
      );
    case 'speak':
      return (
        <g className="k-waves" fill="none" stroke="#7fb3e6" strokeWidth="2" strokeLinecap="round">
          <path d="M64 27q3 4.5 0 9" />
          <path className="w2" d="M69 23.5q5.5 8 0 16" />
        </g>
      );
    case 'happy':
      return (
        <g>
          <Heart x={-2} y={8} />
          <Heart x={56} y={4} className="h2" />
          <g className="k-sparks">
            <rect x="60" y="20" width="3.5" height="3.5" transform="rotate(45 61.75 21.75)" fill="#e3b35a" />
            </g>
        </g>
      );
    case 'poke':
    case 'wave':
      return <Heart x={52} y={6} />;
    case 'oops':
      return <path className="k-drop" d="M53 12q-3.6 5.2 0 7.4 3.6-2.2 0-7.4z" fill="#7fb3e6" />;
    case 'sleep':
      return (
        <g className="k-z" fill="#9a998f" fontWeight="700">
          <text x="47" y="12" fontSize="8">
            z
          </text>
          <text className="z2" x="54" y="5" fontSize="11">
            Z
          </text>
        </g>
      );
    case 'dizzy':
      return (
        <g className="k-orbit" fill="#e3b35a">
          <rect x="18" y="5" width="3.6" height="3.6" transform="rotate(45 19.8 6.8)" />
          <rect x="42" y="5" width="3.6" height="3.6" transform="rotate(45 43.8 6.8)" />
        </g>
      );
    default:
      return null;
  }
}

/** Koda: a chibi screen-head robot; the brand square dot is its antenna light and belly button. */
export function Figure({ mood }: { mood: Mood }) {
  const blush = mood === 'poke' || mood === 'happy' || mood === 'wave' ? 0.7 : 0.32;
  return (
    <svg viewBox="0 0 64 72" width={W} height={H} aria-hidden="true" className="koda-svg">
      <defs>
        {/* One neutral, lighter on top: light from above gives the shell some volume. */}
        <linearGradient id="k-shell" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f4f3ee" />
          <stop offset="1" stopColor="#cfcdc4" />
        </linearGradient>
        <linearGradient id="k-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e6e4dc" />
          <stop offset="1" stopColor="#c2c0b7" />
        </linearGradient>
      </defs>
      <ellipse className="k-shadow" cx="32" cy="67.6" rx="12.5" ry="1.9" fill="rgb(0 0 0 / 0.5)" />
      <rect className="k-foot l" x="21.5" y="60" width="9" height="7" rx="3.5" fill="#cfcdc4" />
      <rect className="k-foot r" x="33.5" y="60" width="9" height="7" rx="3.5" fill="#cfcdc4" />
      <g className="k-body">
        <rect x="18.5" y="46" width="27" height="17" rx="8" fill="url(#k-body)" />
        <rect x="30" y="54" width="4" height="4" rx="0.8" fill="#bdbbb2" />
        <g className="k-head">
          <g className="k-antenna">
            <path d="M32 14q-0.5-4 1-7.5" fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />
            <rect className="k-lamp" x="30" y="1" width="6" height="6" rx="1.3" />
          </g>
          <rect x="2.5" y="26" width="5" height="11" rx="2.5" fill="#cfcdc4" />
          <rect x="56.5" y="26" width="5" height="11" rx="2.5" fill="#cfcdc4" />
          <rect x="5" y="12.5" width="54" height="38" rx="17" fill="url(#k-shell)" />
          <rect x="10" y="17.5" width="44" height="28" rx="12" fill={FACE} />
          {/* The visor catches a little light in its top corner. */}
          <path d="M15.5 23.5q2-3.4 6.5-4" fill="none" stroke="rgb(255 255 255 / 0.13)" strokeWidth="1.6" strokeLinecap="round" />
          <g fill="#e0806b" opacity={blush}>
            <ellipse cx="16.5" cy="40" rx="3" ry="1.8" />
            <ellipse cx="47.5" cy="40" rx="3" ry="1.8" />
          </g>
          <Eyes mood={mood} />
          <Mouth mood={mood} />
        </g>
        <rect className="k-arm l" x="12.5" y="48.5" width="7" height="11" rx="3.5" fill={SHELL} stroke="#c4c2b9" strokeWidth="0.8" />
        <rect className="k-arm r" x="44.5" y="48.5" width="7" height="11" rx="3.5" fill={SHELL} stroke="#c4c2b9" strokeWidth="0.8" />
      </g>
      <Props mood={mood} />
    </svg>
  );
}
