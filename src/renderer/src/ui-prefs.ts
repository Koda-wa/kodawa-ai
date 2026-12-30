/** Look of the app: text size, how wide the message column is and the size of everything. Saved on this PC. */
export type TextSize = 'small' | 'normal' | 'large';
export type ChatWidth = 'narrow' | 'normal' | 'wide';

export interface UiPrefs {
  textSize: TextSize;
  width: ChatWidth;
  /** Size of the whole app in percent. */
  scale: number;
}

const KEY = 'kodawa.ui';
const SIZE: Record<TextSize, string> = { small: '14px', normal: '15px', large: '16.5px' };
const WIDTH: Record<ChatWidth, string> = { narrow: '640px', normal: '760px', wide: '940px' };
/** The sizes on offer, and the steps Ctrl+Plus and Ctrl+Minus move through. */
export const SCALES = [67, 75, 80, 90, 100, 110, 125, 150, 175];

export function loadUiPrefs(): UiPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<UiPrefs>;
    return {
      textSize: v.textSize && v.textSize in SIZE ? v.textSize : 'normal',
      width: v.width && v.width in WIDTH ? v.width : 'normal',
      scale: typeof v.scale === 'number' && SCALES.includes(v.scale) ? v.scale : 100,
    };
  } catch {
    return { textSize: 'normal', width: 'normal', scale: 100 };
  }
}

export function applyUiPrefs(p: UiPrefs = loadUiPrefs()): void {
  const root = document.documentElement.style;
  root.setProperty('--chat-size', SIZE[p.textSize]);
  root.setProperty('--chat-width', WIDTH[p.width]);
  void window.kodawa?.invoke('app:setZoom', p.scale / 100);
}

export function saveUiPrefs(p: UiPrefs): void {
  localStorage.setItem(KEY, JSON.stringify(p));
  applyUiPrefs(p);
}

/** The next size up (1), down (-1) or back to 100% (0). */
export function stepScale(scale: number, dir: 1 | -1 | 0): number {
  if (dir === 0) return 100;
  const i = SCALES.indexOf(scale);
  const at = i < 0 ? SCALES.indexOf(100) : i;
  return SCALES[Math.min(SCALES.length - 1, Math.max(0, at + dir))]!;
}

/** The size change a key press asks for: Ctrl with Plus, Minus or 0. */
export function scaleKey(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'key' | 'code'>): 1 | -1 | 0 | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return 1;
  if (e.key === '-' || e.code === 'NumpadSubtract') return -1;
  if (e.key === '0' || e.code === 'Numpad0') return 0;
  return null;
}
