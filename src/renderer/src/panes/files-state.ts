import type { DirEntry } from '@shared/ipc-types';

export interface TreeNode {
  entries: DirEntry[] | null;
  error?: string;
}

/** Only where the user was is kept; listings and previews are fetched again, since the AI may have changed files meanwhile. */
export interface FilesState {
  root: string | null;
  open: Set<string>;
  selected: string | null;
}

const saved = new Map<string, FilesState>();

/** The home folder (no project) is stored under the empty key. */
const keyOf = (folder: string | null) => folder ?? '';

export const emptyFilesState = (): FilesState => ({ root: null, open: new Set(), selected: null });

/** The tree as the user left it for this folder, so a tab switch does not collapse it. */
export function loadFilesState(folder: string | null): FilesState {
  return saved.get(keyOf(folder)) ?? emptyFilesState();
}

export function saveFilesState(folder: string | null, state: FilesState): void {
  saved.set(keyOf(folder), state);
}

export function clearFilesState(): void {
  saved.clear();
}
