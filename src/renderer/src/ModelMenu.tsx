import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isAgentModel, prettyLabel, type Modality, type ModelInfo } from '@shared/models';
import { supportsEffort } from '@shared/modes';
import { formatUsd, priceFor } from '@shared/prices';

interface Props {
  models: ModelInfo[];
  value: string;
  onChange: (id: string) => void;
}

/** One-line notes for the pinned models, like Claude's model menu. */
const NOTES: Record<string, string> = {
  'global.openai.gpt-6.3-astra': "OpenAI's newest Astra model",
  'global.anthropic.claude-opus-5-6': 'Newest Opus, most capable for ambitious work',
  'global.anthropic.claude-fable-5-2': "Anthropic's most capable model",
  'kodava-local': 'Your own model, runs on this PC',
};

const STAR_KEY = 'kodawa.starredModels';
const MODALITY_LABEL: Record<Modality, string> = {
  text: 'Text',
  image: 'Images',
  video: 'Video',
  audio: 'Audio',
};
/** A sample request for the cost line: about what one message with tools and memory sends in this app. */
const SAMPLE = { in: 10_000, out: 1_000 };

type Filter = 'all' | 'starred' | 'thinks' | 'images' | 'video' | 'budget' | 'local';
const FILTERS: Array<{
  id: Filter;
  label: string;
  test: (m: ModelInfo, starred: Set<string>) => boolean;
}> = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'starred', label: '★ Starred', test: (m, s) => s.has(m.id) },
  { id: 'thinks', label: 'Thinks', test: (m) => !!m.thinks },
  { id: 'images', label: 'Images', test: (m) => !!m.inputs?.includes('image') },
  { id: 'video', label: 'Video', test: (m) => !!m.inputs?.includes('video') },
  {
    id: 'budget',
    label: 'Budget',
    test: (m) => (sampleCost(m) ?? Infinity) < 0.005,
  },
  { id: 'local', label: 'On this PC', test: (m) => m.local },
];

function sampleCost(m: ModelInfo): number | null {
  if (m.local) return 0;
  const p = priceFor(m.id);
  return p ? (SAMPLE.in * p.in + SAMPLE.out * p.out) / 1_000_000 : null;
}

/** 1 (cheapest) to 5 (dearest) on a log scale of the sample cost, 0 when free, null when unknown. */
function costLevel(m: ModelInfo): number | null {
  const c = sampleCost(m);
  if (c === null) return null;
  if (c === 0) return 0;
  return c < 0.002 ? 1 : c < 0.008 ? 2 : c < 0.03 ? 3 : c < 0.1 ? 4 : 5;
}

function priceText(m: ModelInfo): string {
  if (m.local) return 'Free';
  if (isAgentModel(m.id)) return 'Your plan';
  const p = priceFor(m.id);
  return p ? `$${p.in} · $${p.out}` : '';
}

function loadStars(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(STAR_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

export function ModalityIcon({ kind, size = 13 }: { kind: Modality; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': true,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  if (kind === 'text')
    return (
      <svg {...common}>
        <path d="M3.5 4h9M8 4v8.5" />
      </svg>
    );
  if (kind === 'image')
    return (
      <svg {...common}>
        <rect x="2.5" y="3" width="11" height="10" rx="1.6" />
        <circle cx="6" cy="6.5" r="1.1" />
        <path d="m3 12 3.2-3.2 2.3 2.3 1.6-1.6L13 12" />
      </svg>
    );
  if (kind === 'video')
    return (
      <svg {...common}>
        <rect x="2" y="4.2" width="8.5" height="7.6" rx="1.4" />
        <path d="m10.5 7 3.5-2v6l-3.5-2" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M3 7v2M5.5 5v6M8 3v10M10.5 5.5v5M13 7v2" />
    </svg>
  );
}

/** Official provider logos, bundled with the app (see assets/logos/LICENSE.md). */
const LOGO_FILES = import.meta.glob('./assets/logos/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const LOGO_OF: Record<string, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  xAI: 'xai',
  SpaceXAI: 'xai',
  'Moonshot AI': 'moonshot',
  'Z.AI': 'zai',
  Amazon: 'amazon',
  Qwen: 'qwen',
  'Mistral AI': 'mistral',
  DeepSeek: 'deepseek',
  Google: 'google',
  NVIDIA: 'nvidia',
  MiniMax: 'minimax',
  Meta: 'meta',
  Cohere: 'cohere',
};

function logoFor(provider: string): string | undefined {
  const name = LOGO_OF[provider];
  return name ? LOGO_FILES[`./assets/logos/${name}.svg`] : undefined;
}

/** Monogram and hue for providers without a logo; the hue tints a quiet badge. */
const BRAND: Record<string, { mark: string; hue: number }> = {
  OpenAI: { mark: 'OA', hue: 165 },
  Anthropic: { mark: 'A', hue: 22 },
  xAI: { mark: 'x', hue: 0 },
  SpaceXAI: { mark: 'x', hue: 0 },
  'Moonshot AI': { mark: 'K', hue: 250 },
  'Z.AI': { mark: 'Z', hue: 205 },
  Amazon: { mark: 'a', hue: 36 },
  Qwen: { mark: 'Q', hue: 268 },
  'Mistral AI': { mark: 'M', hue: 16 },
  DeepSeek: { mark: 'DS', hue: 222 },
  Google: { mark: 'G', hue: 140 },
  NVIDIA: { mark: 'N', hue: 92 },
  MiniMax: { mark: 'MM', hue: 330 },
  Writer: { mark: 'W', hue: 48 },
  Meta: { mark: 'Me', hue: 214 },
  TwelveLabs: { mark: '12', hue: 175 },
  Cohere: { mark: 'Co', hue: 300 },
};

function hueOf(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/** A provider badge: our own square-dot mark for Kodava, a tinted monogram for everyone else. */
export function ProviderBadge({ m, size = 26 }: { m: ModelInfo; size?: number }) {
  if (m.local) {
    return (
      <span className="provider-badge kodava" style={{ width: size, height: size, fontSize: size * 0.46 }} aria-hidden="true">
        k<i />
      </span>
    );
  }
  const logo = logoFor(m.provider);
  if (logo) {
    return (
      <span className="provider-badge logo" style={{ width: size, height: size }} aria-hidden="true">
        <img src={logo} alt="" draggable={false} />
      </span>
    );
  }
  const brand = BRAND[m.provider] ?? {
    mark: (m.provider.match(/[A-Za-z0-9]/g) ?? ['?']).slice(0, 2).join(''),
    hue: hueOf(m.provider),
  };
  return (
    <span
      className="provider-badge"
      style={{
        width: size,
        height: size,
        fontSize: size * (brand.mark.length > 1 ? 0.36 : 0.46),
        background: `hsl(${brand.hue} 16% 19%)`,
        color: `hsl(${brand.hue} 38% 76%)`,
        borderColor: `hsl(${brand.hue} 16% 27%)`,
      }}
      aria-hidden="true"
    >
      {brand.mark}
    </span>
  );
}

function CostBars({ level }: { level: number | null }) {
  if (level === null) return <span className="cost-bars unknown" title="Price not listed" />;
  return (
    <span className="cost-bars" title={level === 0 ? 'Free' : `Cost ${level} of 5`} aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => (
        <i key={n} className={n <= level ? 'on' : ''} />
      ))}
    </span>
  );
}

/** The right-hand panel: everything about the model under the cursor. */
function Detail({ m, starred, onStar, onChoose, selected }: { m: ModelInfo; starred: boolean; onStar: () => void; onChoose: () => void; selected: boolean }) {
  const p = priceFor(m.id);
  const cost = sampleCost(m);
  const inputs = m.local ? (['text'] as Modality[]) : (m.inputs ?? ['text']);
  const caps = [
    { on: !!m.thinks, label: 'Thinks before answering' },
    {
      on: true,
      label: m.local ? 'Runs tools (described in text)' : isAgentModel(m.id) ? `Runs ${m.provider}'s own tools` : 'Runs tools: shell, files, web, PC',
    },
    { on: supportsEffort(m.id), label: 'Effort levels, Low to Max' },
  ];
  return (
    <div className="model-detail" key={m.id}>
      <div className="detail-head">
        <ProviderBadge m={m} size={40} />
        <div className="detail-title">
          <div className="detail-name">{m.label}</div>
          <div className="detail-sub">
            {m.provider}
            {m.local ? ' · this PC' : isAgentModel(m.id) ? ` · ${m.note ?? 'your account'}` : m.region ? ` · ${m.note ?? m.region}` : ' · your region'}
          </div>
        </div>
        <button
          type="button"
          className={`star-btn${starred ? ' on' : ''}`}
          aria-pressed={starred}
          aria-label={starred ? 'Unstar model' : 'Star model'}
          onClick={onStar}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M8 1.8l1.8 4 4.4.4-3.3 2.9 1 4.3L8 11.1l-3.9 2.3 1-4.3-3.3-2.9 4.4-.4z" />
          </svg>
        </button>
      </div>
      {NOTES[m.id] && <p className="detail-note">{NOTES[m.id]}</p>}
      {!m.available && <p className="detail-note warn">{m.note ?? 'Not reachable right now'}</p>}

      <div className="detail-label">Reads</div>
      <div className="detail-io">
        {inputs.map((x) => (
          <span key={x} className="io-chip">
            <ModalityIcon kind={x} size={14} />
            {MODALITY_LABEL[x]}
          </span>
        ))}
        <span className="io-arrow" aria-hidden="true">
          →
        </span>
        <span className="io-chip">
          <ModalityIcon kind="text" size={14} />
          Text
        </span>
      </div>

      <div className="detail-label">Can</div>
      <ul className="detail-caps">
        {caps.map((c) => (
          <li key={c.label} className={c.on ? 'on' : ''}>
            <span className="tick" aria-hidden="true">
              {c.on ? '✓' : '–'}
            </span>
            {c.label}
          </li>
        ))}
      </ul>

      <div className="detail-label">Price</div>
      {m.local ? (
        <p className="detail-price">Free, runs on your GPU</p>
      ) : isAgentModel(m.id) ? (
        <p className="detail-price">No AWS cost. It runs in {m.provider} and uses {m.note ? m.note.replace(/^Your /, 'your ') : 'your account'}'s plan.</p>
      ) : p ? (
        <>
          <p className="detail-price">
            <strong>${p.in}</strong> in · <strong>${p.out}</strong> out <span className="muted">per 1M tokens</span>
          </p>
          <div className="detail-meter">
            <CostBars level={costLevel(m)} />
            <span className="muted">
              {SAMPLE.in / 1000}k in + {SAMPLE.out / 1000}k out ≈ {formatUsd(cost ?? 0)}
            </span>
          </div>
        </>
      ) : (
        <p className="detail-price muted">Not in the AWS price list yet</p>
      )}

      <div className="detail-actions">
        <button type="button" className="detail-use" disabled={!m.available || selected} onClick={onChoose}>
          {selected ? 'In use' : 'Use this model'}
          {!selected && <kbd>Enter</kbd>}
        </button>
      </div>
    </div>
  );
}

/** The list for a query and filter: starred first, then pinned, then the catalog order (by provider). */
function orderModels(models: ModelInfo[], query: string, filter: Filter, stars: Set<string>): ModelInfo[] {
  const test = FILTERS.find((f) => f.id === filter)?.test ?? (() => true);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = models.filter((m) => {
    const hay = `${m.label} ${m.provider} ${m.note ?? ''} ${m.thinks ? 'thinks reasoning' : ''} ${(m.inputs ?? []).join(' ')}`.toLowerCase();
    return test(m, stars) && words.every((w) => hay.includes(w));
  });
  const rank = (m: ModelInfo) => (stars.has(m.id) ? 0 : m.pinned ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b));
}

/** Model picker: search, quick filters, a grouped list and a detail panel for the model under the cursor. */
export function ModelMenu({ models, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [cursor, setCursor] = useState(0);
  const [stars, setStars] = useState<Set<string>>(loadStars);
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hlRef = useRef<HTMLDivElement>(null);
  /** Hover waits a moment, so moving the pointer across rows toward the detail panel does not change it. */
  const dwell = useRef(0);
  const pointer = useRef({ x: -1, y: -1 });
  const searchRef = useRef<HTMLInputElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  /** Only a pointer that really moved picks a row; scrolling or a re-render under a resting pointer does not. */
  const hoverRow = (i: number, e: { clientX: number; clientY: number }) => {
    const moved = Math.abs(e.clientX - pointer.current.x) + Math.abs(e.clientY - pointer.current.y) > 2;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!moved) return;
    window.clearTimeout(dwell.current);
    dwell.current = window.setTimeout(() => setCursor(i), 110);
  };
  const current = models.find((m) => m.id === value);

  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.id, models.filter((m) => f.test(m, stars)).length])) as Record<Filter, number>,
    [models, stars],
  );

  const visible = useMemo(() => orderModels(models, query, filter, stars), [models, query, filter, stars]);
  const indexOf = useMemo(() => new Map(visible.map((m, i) => [m.id, i])), [visible]);

  const groups = useMemo(() => {
    const out = new Map<string, ModelInfo[]>();
    for (const m of visible) {
      const key = stars.has(m.id) ? 'Starred' : m.pinned ? 'Pinned' : m.provider;
      out.set(key, [...(out.get(key) ?? []), m]);
    }
    return [...out.entries()];
  }, [visible, stars]);

  const hovered = visible[Math.min(cursor, visible.length - 1)] ?? current;

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // Esc closes the menu wherever focus went.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', outside);
    window.addEventListener('keydown', esc);
    // With the browser panel open the main column is narrow: keep the menu inside it.
    const pop = popRef.current;
    const main = document.querySelector('.main')?.getBoundingClientRect();
    const trigger = boxRef.current?.getBoundingClientRect();
    if (pop && main && trigger) {
      const room = trigger.right - main.left - 16;
      pop.style.maxWidth = `${Math.max(300, room)}px`;
      pop.classList.toggle('narrow', room < 640);
    }
    return () => {
      window.removeEventListener('mousedown', outside);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  // The highlight glides to the cursor row; the row scrolls into view.
  useLayoutEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>('[data-cursor="true"]');
    const hl = hlRef.current;
    if (!hl) return;
    if (!row) {
      hl.style.opacity = '0';
      return;
    }
    hl.style.opacity = '1';
    hl.style.transform = `translateY(${row.offsetTop}px)`;
    hl.style.height = `${row.offsetHeight}px`;
    row.scrollIntoView({ block: 'nearest' });
  }, [cursor, open, visible]);

  const choose = (m: ModelInfo | undefined) => {
    if (!m || !m.available) return;
    onChange(m.id);
    setOpen(false);
    setQuery('');
  };

  const toggleStar = (id: string) => {
    const next = new Set(stars);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setStars(next);
    localStorage.setItem(STAR_KEY, JSON.stringify([...next]));
  };

  const close = () => {
    window.clearTimeout(dwell.current);
    setOpen(false);
  };

  const openMenu = () => {
    setQuery('');
    setFilter('all');
    setCursor(
      Math.max(
        0,
        orderModels(models, '', 'all', stars).findIndex((m) => m.id === value),
      ),
    );
    setOpen(true);
  };

  return (
    <div className="model-menu" ref={boxRef}>
      <button
        type="button"
        className="model-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Model: ${current?.label ?? prettyLabel(value)}`}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        {current && <ProviderBadge m={current} size={18} />}
        {current?.label ?? prettyLabel(value)}
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M3 4.5 6 7.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div
          className="model-pop"
          ref={popRef}
          // Keys work wherever focus is inside the menu, not only in the search box.
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setCursor((c) => Math.min(visible.length - 1, c + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setCursor((c) => Math.max(0, c - 1));
            } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
              e.preventDefault();
              choose(visible[cursor]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              close();
            }
          }}
        >
          <div className="model-search-row">
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" className="search-icon">
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="m10.4 10.4 3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              autoFocus
              className="model-search"
              placeholder={`Search ${models.length} models`}
              aria-label="Search models"
              value={query}
              ref={searchRef}
              onChange={(e) => {
                setQuery(e.target.value);
                setCursor(0);
                window.clearTimeout(dwell.current);
                listRef.current?.scrollTo({ top: 0 });
              }}
            />
            <kbd className="esc">Esc</kbd>
          </div>
          <div className="model-filters" role="group" aria-label="Filter models">
            {FILTERS.filter((f) => f.id === 'all' || counts[f.id] > 0).map((f) => (
              <button
                key={f.id}
                type="button"
                className={`filter-chip${filter === f.id ? ' on' : ''}`}
                aria-pressed={filter === f.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setFilter(f.id);
                  setCursor(0);
                  window.clearTimeout(dwell.current);
                  listRef.current?.scrollTo({ top: 0 });
                  searchRef.current?.focus();
                }}
              >
                {f.label}
                <span className="n">{counts[f.id]}</span>
              </button>
            ))}
          </div>

          <div className="model-body">
            <div className="model-list" role="listbox" aria-label="Models" ref={listRef}>
              <div className="model-hl" ref={hlRef} aria-hidden="true" />
              {groups.map(([group, list]) => (
                <div key={group} role="group" aria-label={group}>
                  <div className="model-group">{group}</div>
                  {list.map((m) => {
                    const i = indexOf.get(m.id) ?? 0;
                    return (
                      <div
                        key={m.id}
                        role="option"
                        aria-selected={m.id === value}
                        aria-disabled={!m.available}
                        data-cursor={i === cursor}
                        style={{ ['--i' as string]: Math.min(i, 18) }}
                        className={`model-row${m.id === value ? ' selected' : ''}${i === cursor ? ' cursor' : ''}${m.available ? '' : ' off'}`}
                        onMouseMove={(e) => hoverRow(i, e)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(m)}
                      >
                        <ProviderBadge m={m} />
                        <span className="model-main">
                          <span className="model-name">{m.label}</span>
                          <span className="model-mini" aria-hidden="true">
                            {(m.local ? (['text'] as Modality[]) : (m.inputs ?? ['text'])).map((x) => (
                              <ModalityIcon key={x} kind={x} size={11} />
                            ))}
                            {m.thinks && <span className="think-dot" title="Thinks" />}
                            {m.region && <span className="region-tag">{m.note}</span>}
                          </span>
                        </span>
                        <span className="model-price">{priceText(m)}</span>
                        <span
                          className={`row-star${stars.has(m.id) ? ' on' : ''}`}
                          aria-hidden="true"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleStar(m.id);
                          }}
                        >
                          ★
                        </span>
                        <span className="model-check" aria-hidden="true">
                          {m.id === value ? '✓' : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
              {models.length === 0 && <p className="model-empty">Loading models…</p>}
              {models.length > 0 && visible.length === 0 && <p className="model-empty">No model matches{query ? ` “${query}”` : ' this filter'}.</p>}
            </div>
            {hovered && (
              <div className="detail-wrap" onMouseEnter={() => window.clearTimeout(dwell.current)}>
                <Detail
                  m={hovered}
                  starred={stars.has(hovered.id)}
                  selected={hovered.id === value}
                  onStar={() => toggleStar(hovered.id)}
                  onChoose={() => choose(hovered)}
                />
              </div>
            )}
          </div>
          <div className="model-foot">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> move <kbd>Enter</kbd> choose <kbd>Esc</kbd> close
            </span>
            <span>Prices per 1M tokens (in · out), AWS list price</span>
          </div>
        </div>
      )}
    </div>
  );
}
