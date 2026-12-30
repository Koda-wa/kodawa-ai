import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));

import { createProject, openDb } from '../src/main/store/db';
import { checkLocal } from '../src/main/panes/files';

describe('panes and network shares', () => {
  beforeEach(() => {
    openDb(':memory:');
  });

  it('opens files inside a project folder on a network share, and refuses other network paths', () => {
    createProject('Shared', '\\\\nas\\share\\proj');
    expect(checkLocal('\\\\nas\\share\\proj\\src\\a.ts')).toBe('\\\\nas\\share\\proj\\src\\a.ts');
    expect(checkLocal('//NAS/share/proj/readme.md')).toBe('\\\\NAS\\share\\proj\\readme.md');
    expect(() => checkLocal('\\\\nas\\share\\other\\a.ts')).toThrow(/Network/);
    expect(() => checkLocal('\\\\nas\\share\\project2\\a.ts')).toThrow(/Network/);
    expect(() => checkLocal('\\\\evil\\x\\a.ts')).toThrow(/Network/);
  });
});
