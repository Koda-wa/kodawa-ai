import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SecretsStatus } from '@shared/ipc-types';
import type { ModelInfo } from '@shared/models';
import type { Effort, PermissionMode } from '@shared/modes';
import { IconClose } from './icons';
import { ConnectorsSection } from './settings/ConnectorsSection';
import { MemorySection } from './settings/MemorySection';
import { UsageSection } from './settings/UsageSection';
import { DataSection, GeneralSection, ModelsSection, PermissionsSection, ProjectsSection, SkillsSection, VoiceSection } from './settings/sections';
import { SettingsCtx, type SettingsTools } from './settings/ui';

export type SettingsSection = 'general' | 'models' | 'connectors' | 'permissions' | 'memory' | 'projects' | 'skills' | 'voice' | 'usage' | 'data';

const SECTIONS: Array<{ id: SettingsSection; label: string; desc: string }> = [
  { id: 'general', label: 'General', desc: 'Defaults, look and keyboard shortcuts.' },
  { id: 'models', label: 'Models & AWS', desc: 'Your Bedrock keys, Claude Fable and the local model.' },
  { id: 'connectors', label: 'Connectors', desc: 'Apps and tools the AI can use for you.' },
  { id: 'permissions', label: 'Permissions', desc: 'What asks before it runs.' },
  { id: 'memory', label: 'Memory', desc: 'What the AI remembers about you.' },
  { id: 'projects', label: 'Projects', desc: 'Notes the AI gets in each project.' },
  { id: 'skills', label: 'Skills', desc: 'Playbooks the AI can load.' },
  { id: 'voice', label: 'Voice', desc: 'Speaking and listening, on this PC.' },
  { id: 'usage', label: 'Usage', desc: 'Tokens and spend by model.' },
  { id: 'data', label: 'Data & import', desc: 'Import, export and the AI browser.' },
];

const LAST_KEY = 'kodawa.settingsSection';

interface Props {
  status: SecretsStatus | null;
  models: ModelInfo[];
  mode: PermissionMode;
  onMode: (m: PermissionMode) => void;
  effort: Effort;
  onEffort: (e: Effort) => void;
  onClose: () => void;
  onChanged: () => void;
  section?: SettingsSection;
}

export function Settings({ status, models, mode, onMode, effort, onEffort, onClose, onChanged, section }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState<SettingsSection>(() => {
    if (section) return section;
    if (status && !status.aws) return 'models';
    const last = sessionStorage.getItem(LAST_KEY);
    return SECTIONS.some((s) => s.id === last) ? (last as SettingsSection) : 'general';
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState('');

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      // A menu inside closes first.
      if (e.key === 'Escape' && !e.defaultPrevented) onCloseRef.current();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('app:info', undefined).then((i) => alive && setVersion(i.version));
    return () => {
      alive = false;
    };
  }, []);

  const tools: SettingsTools = {
    busy,
    notify: setMessage,
    run: async (fn) => {
      setBusy(true);
      try {
        const r = await fn();
        if (r) setMessage(r.message);
      } catch (e) {
        setMessage((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
  };

  const pick = (id: SettingsSection) => {
    setActive(id);
    setMessage('');
    sessionStorage.setItem(LAST_KEY, id);
  };

  const current = SECTIONS.find((s) => s.id === active) ?? SECTIONS[0]!;
  let body: ReactNode;
  switch (active) {
    case 'general':
      body = <GeneralSection mode={mode} onMode={onMode} effort={effort} onEffort={onEffort} />;
      break;
    case 'models':
      body = <ModelsSection status={status} onChanged={onChanged} />;
      break;
    case 'connectors':
      body = <ConnectorsSection />;
      break;
    case 'permissions':
      body = <PermissionsSection mode={mode} />;
      break;
    case 'memory':
      body = <MemorySection />;
      break;
    case 'projects':
      body = <ProjectsSection />;
      break;
    case 'skills':
      body = <SkillsSection />;
      break;
    case 'voice':
      body = <VoiceSection />;
      break;
    case 'usage':
      body = <UsageSection models={models} />;
      break;
    case 'data':
      body = <DataSection onChanged={onChanged} />;
      break;
  }

  return (
    <div className="overlay settings-overlay" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          <h2>Settings</h2>
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" className={`settings-tab${s.id === active ? ' on' : ''}`} aria-current={s.id === active ? 'page' : undefined} onClick={() => pick(s.id)}>
              {s.label}
            </button>
          ))}
          <p className="settings-version">Kodawa AI {version}</p>
        </nav>
        <div className="settings-main">
          <header className="settings-head">
            <div>
              <h2>{current.label}</h2>
              <p className="set-desc">{current.desc}</p>
            </div>
            <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose} ref={closeRef}>
              <IconClose />
            </button>
          </header>
          {message && (
            <p className="settings-note" role="status">
              <span>{message}</span>
              <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setMessage('')}>
                <IconClose size={14} />
              </button>
            </p>
          )}
          <SettingsCtx.Provider value={tools}>
            <div className="settings-body" key={active}>
              {body}
            </div>
          </SettingsCtx.Provider>
        </div>
      </div>
    </div>
  );
}
