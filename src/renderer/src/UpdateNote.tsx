import { useEffect, useState } from 'react';
import type { UpdateState } from '@shared/ipc-types';

/** A quiet line in the sidebar while a new version downloads, and a Restart button once it is ready. */
export function UpdateNote() {
  const [s, setS] = useState<UpdateState>({ status: 'idle' });
  useEffect(() => {
    void window.kodawa.invoke('app:updateState', undefined).then(setS, () => undefined);
    return window.kodawa.onUpdate(setS);
  }, []);
  if (s.status === 'downloading')
    return (
      <p className="update-note" role="status">
        Updating to {s.version ?? 'a new version'} · {s.percent ?? 0}%
      </p>
    );
  if (s.status !== 'ready') return null;
  return (
    <div className="update-note ready" role="status">
      <span>Version {s.version} is ready</span>
      <button type="button" className="small" onClick={() => void window.kodawa.invoke('app:installUpdate', undefined)}>
        Restart
      </button>
    </div>
  );
}
