import { useEffect, useMemo, useState } from 'react';
import type { AgentAppStatus, AppInfo, ApprovalGroup, AppSettings, ImportScan, Project, RetentionStatus, SecretsStatus, SkillInfo, VoiceStatus } from '@shared/ipc-types';
import { EFFORTS, MODES, type Effort, type PermissionMode } from '@shared/modes';
import { mascotOn, setMascotOn } from '../Mascot';
import { loadVoicePrefs, saveVoicePrefs, type VoicePrefs } from '../voice';
import { chime, setSoundsOn, soundsOn } from '../sounds';
import { loadUiPrefs, saveUiPrefs, SCALES, type ChatWidth, type TextSize, type UiPrefs } from '../ui-prefs';
import { Dot, Group, Row, Segmented, Switch, useSettings } from './ui';

/* General */

const SHORTCUTS: Array<[string, string]> = [
  ['Enter', 'Send the message (Shift+Enter for a new line)'],
  ['Shift+Tab', 'Switch permission mode in the message box'],
  ['Ctrl+Space', 'Voice on or off (Ctrl+Alt+Space works from any app)'],
  ['Ctrl+Shift+D', 'Changes pane'],
  ['Ctrl+Shift+P', 'Browser pane'],
  ['Ctrl+Shift+F', 'Files pane'],
  ['Ctrl+`', 'Terminal pane'],
  ['Ctrl+;', 'Side chat'],
  ['Ctrl+Plus / Ctrl+Minus', 'Make the app bigger or smaller (Ctrl+0 resets)'],
  ['Esc', 'Close menus and this window'],
];

export function GeneralSection(p: { mode: PermissionMode; onMode: (m: PermissionMode) => void; effort: Effort; onEffort: (e: Effort) => void }) {
  const { run } = useSettings();
  const [koda, setKoda] = useState(mascotOn);
  const [sounds, setSounds] = useState(soundsOn);
  const [ui, setUi] = useState<UiPrefs>(loadUiPrefs);
  const [login, setLogin] = useState<{ available: boolean; on: boolean } | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([window.kodawa.invoke('app:loginItem', undefined), window.kodawa.invoke('app:info', undefined)]).then(([l, i]) => {
      if (!alive) return;
      setLogin(l);
      setInfo(i);
    });
    return () => {
      alive = false;
    };
  }, []);

  const setPrefs = (next: UiPrefs) => {
    setUi(next);
    saveUiPrefs(next);
  };

  return (
    <>
      <Group title="Defaults" desc="What a new message uses. You can change both for each message in the message box.">
        <Row label="Permission mode" desc={MODES.find((m) => m.id === p.mode)?.note}>
          <Segmented label="Permission mode" value={p.mode} options={MODES.map((m) => ({ value: m.id, label: m.label }))} onChange={p.onMode} />
        </Row>
        <Row label="Effort" desc={`${EFFORTS.find((e) => e.id === p.effort)?.note ?? ''}. Higher is slower and costs more.`}>
          <Segmented label="Effort" value={p.effort} options={EFFORTS.map((e) => ({ value: e.id, label: e.label }))} onChange={p.onEffort} />
        </Row>
      </Group>

      <Group title="Appearance">
        <Row label="App size" desc="Makes everything bigger or smaller. Ctrl+Plus, Ctrl+Minus and Ctrl+0 work anywhere in the app.">
          <select className="set-select" aria-label="App size" value={ui.scale} onChange={(e) => setPrefs({ ...ui, scale: Number(e.target.value) })}>
            {SCALES.map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </select>
        </Row>
        <Row label="Text size">
          <Segmented<TextSize>
            label="Text size"
            value={ui.textSize}
            options={[
              { value: 'small', label: 'Small' },
              { value: 'normal', label: 'Normal' },
              { value: 'large', label: 'Large' },
            ]}
            onChange={(textSize) => setPrefs({ ...ui, textSize })}
          />
        </Row>
        <Row label="Chat width">
          <Segmented<ChatWidth>
            label="Chat width"
            value={ui.width}
            options={[
              { value: 'narrow', label: 'Narrow' },
              { value: 'normal', label: 'Normal' },
              { value: 'wide', label: 'Wide' },
            ]}
            onChange={(width) => setPrefs({ ...ui, width })}
          />
        </Row>
        <Row label="Sounds" desc="A short chime when an answer is done, and another when the AI asks you something or waits for an Allow.">
          <Switch
            label="Sounds"
            checked={sounds}
            onChange={(on) => {
              setSounds(on);
              setSoundsOn(on);
              if (on) chime('done', true);
            }}
          />
        </Row>
        <Row label="Show Koda" desc="The little helper that walks around and reacts to what the AI is doing. Click it to say hi.">
          <Switch
            label="Show Koda"
            checked={koda}
            onChange={(on) => {
              setKoda(on);
              setMascotOn(on);
            }}
          />
        </Row>
      </Group>

      <Group title="Start-up">
        <Row label="Start with Windows" desc={login && !login.available ? 'Works in the installed app.' : 'Opens Kodawa AI when you sign in to Windows.'}>
          <Switch
            label="Start with Windows"
            checked={!!login?.on}
            disabled={!login?.available}
            onChange={(on) => void run(async () => setLogin(await window.kodawa.invoke('app:setLoginItem', on)))}
          />
        </Row>
      </Group>

      <Group title="Keyboard shortcuts">
        <dl className="shortcuts">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k}>
              <dt>
                <kbd>{k}</kbd>
              </dt>
              <dd>{d}</dd>
            </div>
          ))}
        </dl>
      </Group>

      <Group title="About">
        <Row label={`Kodawa AI ${info?.version ?? ''}`} desc={info ? `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}` : ''} />
        <Row label="Data folder" desc={info?.userData}>
          <button type="button" className="ghost small" onClick={() => void window.kodawa.invoke('app:openData', undefined)}>
            Open
          </button>
        </Row>
      </Group>
    </>
  );
}

/* Models & AWS */

export function ModelsSection({ status, onChanged }: { status: SecretsStatus | null; onChanged: () => void }) {
  const { busy, run } = useSettings();
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [region, setRegion] = useState(status?.region ?? 'ap-south-2');
  const [retention, setRetention] = useState<RetentionStatus | null>(null);
  const [local, setLocal] = useState<{ available: boolean; note?: string } | null>(null);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('kodava:status', undefined).then((s) => alive && setLocal(s));
    if (status?.aws) void window.kodawa.invoke('bedrock:retention', undefined).then((r) => alive && setRetention(r));
    return () => {
      alive = false;
    };
  }, [status?.aws]);

  return (
    <>
      <Group title="Amazon Bedrock" desc="Your AWS keys run every cloud model. They are encrypted with Windows and never shown again.">
        <Row label="Keys" desc={status?.aws ? `Saved. Region ${status.region}.` : 'No keys saved yet.'}>
          <Dot state={status?.aws ? 'on' : 'off'} />
        </Row>
        {status?.canImportLibreChat && (
          <Row label="Import from LibreChat" desc="Copies the keys from your LibreChat setup on this PC.">
            <button type="button" className="small" disabled={busy} onClick={() =>
                void run(async () => {
                  const r = await window.kodawa.invoke('secrets:importLibreChat', undefined);
                  if (r.ok) onChanged();
                  return r;
                })
              }>
              Import
            </button>
          </Row>
        )}
        <form
          className="set-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await window.kodawa.invoke('secrets:setAws', { accessKeyId: keyId, secretAccessKey: secret, region });
              if (r.ok) {
                setSecret('');
                onChanged();
              }
              return r;
            });
          }}
        >
          <label>
            Access key ID
            <input value={keyId} onChange={(e) => setKeyId(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label>
            Secret access key
            <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
          </label>
          <label>
            Region
            <input value={region} onChange={(e) => setRegion(e.target.value)} spellCheck={false} />
          </label>
          <button type="submit" className="small" disabled={busy || !keyId || !secret}>
            Save keys
          </button>
        </form>
      </Group>

      {status?.aws && (
        <Group title="Claude Fable and Opus 5.6">
          <Row
            label="Allow Claude Fable and Opus 5.6"
            desc={
              <>
                These models need AWS review retention: AWS may keep their chats for up to 30 days for safety review, inside AWS. Only
                they run this way, in their own Bedrock project. Now: {retention ? (retention.fableAllowed ? 'on' : 'off') : '…'}
                {retention?.error ? ` (${retention.error})` : ''}.
              </>
            }
          >
            <Switch
              label="Allow Claude Fable and Opus 5.6"
              checked={!!retention?.fableAllowed}
              disabled={busy || !retention || retention.mode === null}
              onChange={(allow) =>
                void run(async () => {
                  const r = await window.kodawa.invoke('bedrock:allowFable', allow);
                  setRetention(r);
                  onChanged();
                  return { ok: true, message: r.fableAllowed ? 'Claude Fable and Opus 5.6 are on.' : 'Claude Fable and Opus 5.6 are off.' };
                })
              }
            />
          </Row>
        </Group>
      )}

      <Group title="Models">
        <Row label="Model list" desc={count === null ? 'Every chat model your account can use, from every Region that has one.' : `${count} models available.`}>
          <button
            type="button"
            className="ghost small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const list = await window.kodawa.invoke('models:list', { refresh: true });
                setCount(list.length);
                onChanged();
              })
            }
          >
            Refresh
          </button>
        </Row>
        <Row label="Kodava (local)" desc={local ? (local.available ? 'Running on this PC. Free, nothing leaves your PC.' : local.note) : 'Checking…'}>
          <span className="row-inline">
            <Dot state={local?.available ? 'on' : 'off'} />
            <button type="button" className="ghost small" onClick={() => void window.kodawa.invoke('kodava:status', undefined).then(setLocal)}>
              Check again
            </button>
          </span>
        </Row>
      </Group>
      <AgentAppsGroup onChanged={onChanged} />
    </>
  );
}

function agentDesc(a: AgentAppStatus): string {
  if (!a.installed) return a.missing;
  if (!a.signedIn) return a.error ?? `Installed. Sign in with your ${a.account}, then press Check again.`;
  const names = a.models.map((m) => m.name);
  const shown = names.slice(0, 4).join(', ') + (names.length > 4 ? ', …' : '');
  if (a.hidden) return `Signed in with your ${a.account}. Hidden from the model menu.`;
  return `Signed in with your ${a.account}. ${names.length} model${names.length === 1 ? '' : 's'}: ${shown}`;
}

/** Agent apps signed in with the user's own account. Kodawa AI starts them; they sign in and keep their own limits. */
function AgentAppsGroup({ onChanged }: { onChanged: () => void }) {
  const { busy, run } = useSettings();
  const [apps, setApps] = useState<AgentAppStatus[] | null>(null);
  useEffect(() => {
    void window.kodawa.invoke('agents:list', {}).then(
      (list) => {
        setApps(list);
        onChanged();
      },
      () => setApps([]),
    );
    // Once, when the section opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const check = () =>
    void run(async () => {
      setApps(await window.kodawa.invoke('agents:list', { refresh: true }));
      onChanged();
    });
  return (
    <Group
      title="Agent apps"
      desc="Use Antigravity, Gemini CLI or Codex with your own Google or ChatGPT account. The app signs you in and keeps its own limits; its models then show in the model menu at no Bedrock cost."
      actions={
        <button type="button" className="ghost small" disabled={busy} onClick={check}>
          Check again
        </button>
      }
    >
      {!apps && <p className="muted small">Checking…</p>}
      {apps?.map((a) => (
        <Row key={a.id} label={a.name} desc={agentDesc(a)}>
          <span className="row-inline">
            <Dot state={a.signedIn && !a.hidden ? 'on' : 'off'} />
            {a.signedIn && (
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setApps(await window.kodawa.invoke('agents:setHidden', { id: a.id, hidden: !a.hidden }));
                    onChanged();
                  })
                }
              >
                {a.hidden ? 'Show in menu' : 'Hide from menu'}
              </button>
            )}
            {a.installed ? (
              <button type="button" className="ghost small" disabled={busy} onClick={() => void run(async () => { await window.kodawa.invoke('agents:signIn', a.id); })}>
                {a.signedIn ? 'Switch account' : 'Sign in'}
              </button>
            ) : (
              <a className="ghost small" href={a.site} target="_blank" rel="noreferrer noopener">
                Get it
              </a>
            )}
          </span>
        </Row>
      ))}
    </Group>
  );
}

/* Permissions */

const GROUP_LABEL: Record<ApprovalGroup, [string, string]> = {
  shell: ['Running commands', 'PowerShell commands the AI runs on this PC.'],
  files: ['Writing and editing files', 'Files the AI creates or changes.'],
  desktop: ['Mouse, keyboard and screen', 'Clicks and typing on your real desktop.'],
  zen: ['Your Zen browser', 'Pages the AI drives in your own browser.'],
  connectors: ['Connectors', 'Actions in your connected apps that change something (reading never asks).'],
};

export function PermissionsSection({ mode }: { mode: PermissionMode }) {
  const { run } = useSettings();
  const [app, setApp] = useState<AppSettings | null>(null);
  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('settings:get', undefined).then((a) => alive && setApp(a));
    return () => {
      alive = false;
    };
  }, []);
  const note =
    mode === 'full'
      ? 'Full access is on, so nothing asks right now. These switches apply in Ask first (Shift+Tab in the message box).'
      : mode === 'edits'
        ? 'Auto edits is on: file changes run without asking; the rest asks when its switch is on.'
        : 'Ask first is on: the AI waits for your Allow before each action in a group that is on.';
  return (
    <Group title="Ask before acting" desc={note}>
      {app &&
        (Object.keys(GROUP_LABEL) as ApprovalGroup[])
          .filter((g) => g in app.ask)
          .map((g) => (
            <Row key={g} label={GROUP_LABEL[g][0]} desc={GROUP_LABEL[g][1]}>
              <span className={mode === 'full' ? 'dim' : ''}>
                <Switch
                  label={`Ask before: ${GROUP_LABEL[g][0]}`}
                  checked={app.ask[g]}
                  onChange={(ask) =>
                    void run(async () => {
                      await window.kodawa.invoke('settings:setAsk', { group: g, ask });
                      setApp(await window.kodawa.invoke('settings:get', undefined));
                    })
                  }
                />
              </span>
            </Row>
          ))}
    </Group>
  );
}

/* Projects */

export function ProjectsSection() {
  const { busy, run } = useSettings();
  const [projects, setProjects] = useState<Project[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('projects:list', undefined).then((p) => alive && setProjects(p));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Group
      title="Project notes"
      desc="What the AI gets in each project's chats: your notes, the folder's rule files (CLAUDE.md, AGENTS.md, GEMINI.md) and Claude Code's memory of the folder. The last two are read from disk and stay current on their own."
    >
      {projects.length === 0 && <p className="set-empty">No projects yet. Make one with the + next to Projects in the sidebar.</p>}
      {projects.map((p) => (
        <details key={p.id} className="set-details">
          <summary>
            <span className="set-label">{p.name}</span>
            <span className="set-desc">
              {[p.folder, p.notes ? 'your notes' : '', p.ruleFiles.join(', '), p.memoryChars ? `Claude memory ${Math.round(p.memoryChars / 100) / 10}k` : '']
                .filter(Boolean)
                .join(' · ') || 'No folder'}
            </span>
          </summary>
          <textarea
            aria-label={`Notes for ${p.name}`}
            value={drafts[p.id] ?? p.notes}
            placeholder="Anything the AI should know in this project: goals, rules, people, links."
            onChange={(e) => setDrafts({ ...drafts, [p.id]: e.target.value })}
            rows={7}
          />
          <button
            type="button"
            className="small"
            disabled={busy || drafts[p.id] === undefined}
            onClick={() =>
              void run(async () => {
                await window.kodawa.invoke('projects:setNotes', { id: p.id, notes: drafts[p.id] ?? p.notes });
                setProjects(await window.kodawa.invoke('projects:list', undefined));
                setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== p.id)));
                return { ok: true, message: `Saved the notes for ${p.name}.` };
              })
            }
          >
            Save notes
          </button>
        </details>
      ))}
    </Group>
  );
}

/* Skills */

const SKILL_SOURCE: Record<SkillInfo['source'], string> = { kodawa: 'Yours', 'built-in': 'Built in', claude: 'Claude', antigravity: 'Antigravity' };

export function SkillsSection() {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [q, setQ] = useState('');
  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('skills:list', undefined).then((s) => alive && setSkills(s));
    return () => {
      alive = false;
    };
  }, []);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return skills.filter((s) => words.every((w) => `${s.name} ${s.description}`.toLowerCase().includes(w)));
  }, [skills, q]);
  const main = shown.filter((s) => s.source !== 'antigravity');
  const ag = shown.filter((s) => s.source === 'antigravity');
  const groups = [...new Set(ag.map((s) => s.group ?? 'other'))];
  return (
    <>
      <Group
        title="Skills"
        desc="Playbooks the AI loads when a task matches. Type /name in a message to use one. Add your own as a folder with a SKILL.md."
        actions={
          <button type="button" className="ghost small" onClick={() => void window.kodawa.invoke('skills:openFolder', undefined)}>
            Open my skills folder
          </button>
        }
      >
        <input className="set-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${skills.length} skills`} aria-label="Search skills" />
        <ul className="skill-list">
          {main.map((s) => (
            <li key={s.name} title={s.description}>
              <span className="skill-name">{s.name}</span>
              <span className="muted small">{SKILL_SOURCE[s.source]}</span>
            </li>
          ))}
          {!main.length && <li className="muted small">No match.</li>}
        </ul>
      </Group>
      {ag.length > 0 && (
        <Group title={`From Antigravity (${ag.length})`} desc="The AI finds these by searching, so they do not add to every message.">
          {groups.map((g) => {
            const list = ag.filter((s) => (s.group ?? 'other') === g);
            return (
              <details key={g} className="set-details" open={!!q}>
                <summary>
                  <span className="set-label">{g}</span>
                  <span className="set-desc">{list.length}</span>
                </summary>
                <ul className="skill-list">
                  {list.map((s) => (
                    <li key={s.name} title={s.description}>
                      <span className="skill-name">{s.name}</span>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </Group>
      )}
    </>
  );
}

/* Voice */

const TEST_LINE = {
  hi: 'नमस्ते, मैं कोडावा हूँ। बताओ आज क्या करना है?',
  en: 'Hey, I am Kodawa. What are we building today?',
};

async function playTest(voiceId: string, lang: 'hi' | 'en') {
  const audio = await window.kodawa.invoke('voice:speak', { text: TEST_LINE[lang], voiceId });
  const ctx = new AudioContext();
  const buf = ctx.createBuffer(1, audio.samples.length, audio.sampleRate);
  buf.copyToChannel(new Float32Array(audio.samples), 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.onended = () => void ctx.close();
  src.start();
}

export function VoiceSection() {
  const { busy, run } = useSettings();
  const [voice, setVoice] = useState<VoiceStatus | null>(null);
  const [prefs, setPrefs] = useState<VoicePrefs>(loadVoicePrefs);
  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('voice:status', undefined).then((v) => alive && setVoice(v));
    return () => {
      alive = false;
    };
  }, []);
  const save = (next: VoicePrefs) => {
    setPrefs(next);
    saveVoicePrefs(next);
  };
  return (
    <Group
      title="Voice"
      desc={
        <>
          Runs on this PC, no credits. Press the mic (Ctrl+Space in the app, Ctrl+Alt+Space from any app), speak in Hindi or English, press again
          to stop.
          {voice && !voice.listen && <span className="error"> Speech models are missing in {voice.dir}.</span>}
        </>
      }
    >
      <Row label="Reply voice" desc="The voice that reads answers to spoken messages.">
        <span className="row-inline">
          <select className="set-select" value={prefs.voiceId} aria-label="Reply voice" onChange={(e) => save({ ...prefs, voiceId: e.target.value })}>
            {voice?.voices.map((v) => (
              <option key={v.id} value={v.id} disabled={!v.available}>
                {v.label}
                {v.available ? '' : ' (missing)'}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="small"
            disabled={busy || !voice}
            onClick={() => {
              const v = voice?.voices.find((x) => x.id === prefs.voiceId);
              if (v) void run(async () => playTest(v.id, v.lang));
            }}
          >
            Test voice
          </button>
        </span>
      </Row>
      <Row label="Wake word" desc="Only act on what you say after “Kodawa” (or “Jarvis”).">
        <Switch label="Only listen after the wake word" checked={prefs.requireWake} onChange={(requireWake) => save({ ...prefs, requireWake })} />
      </Row>
    </Group>
  );
}

/* Data & import */

export function DataSection({ onChanged }: { onChanged: () => void }) {
  const { busy, run, notify } = useSettings();
  const [scan, setScan] = useState<ImportScan | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const fresh = scan ? scan.reduce((n, s) => n + s.fresh, 0) : 0;
  return (
    <>
      <Group
        title="Import chats from this PC"
        desc="Brings in conversations from Claude Code, Codex CLI, Antigravity, opencode and Aider, one project per folder. Only messages come over, keys and passwords are masked, and running it again skips what is already here."
      >
        {scan && (
          <ul className="set-list">
            {scan.map((s) => (
              <li key={s.source}>
                <span className="set-label">{s.label}</span>
                <span className="set-desc">
                  {s.total} chats{s.total ? `, ${s.fresh} new` : ''}
                  {s.error && <span className="error"> ({s.error})</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="set-actions">
          <button
            type="button"
            className="ghost small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                notify('Scanning… large histories can take a minute.');
                setScan(await window.kodawa.invoke('import:scan', undefined));
                notify('');
              })
            }
          >
            Scan
          </button>
          <button
            type="button"
            className="small"
            disabled={busy || !fresh}
            onClick={() =>
              void run(async () => {
                notify('Importing… keep this window open.');
                const r = await window.kodawa.invoke('import:run', undefined);
                setScan(await window.kodawa.invoke('import:scan', undefined));
                onChanged();
                return { ok: true, message: `Imported ${r.imported} chats into ${r.projects.length} projects${r.skipped ? ` (${r.skipped} were already here)` : ''}.` };
              })
            }
          >
            Import {fresh || ''} chats
          </button>
        </div>
      </Group>

      <Group title="Export">
        <Row label="Export all chats" desc="Every chat as a Markdown file, one folder per project, in Documents\Kodawa AI\Exports.">
          <button
            type="button"
            className="small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await window.kodawa.invoke('chats:export', undefined);
                return { ok: true, message: `Exported ${r.count} chats to ${r.folder}.` };
              })
            }
          >
            Export
          </button>
        </Row>
      </Group>

      <Group title="AI browser">
        <Row label="Clear browsing data" desc="Signs the AI's own browser out of every site and empties its cache. Your Zen browser is not touched.">
          {confirmClear ? (
            <span className="row-inline">
              <button
                type="button"
                className="small danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await window.kodawa.invoke('browser:clearData', undefined);
                    setConfirmClear(false);
                    return { ok: true, message: 'The AI browser is signed out of everything.' };
                  })
                }
              >
                Clear now
              </button>
              <button type="button" className="ghost small" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <button type="button" className="ghost small" onClick={() => setConfirmClear(true)}>
              Clear…
            </button>
          )}
        </Row>
      </Group>
    </>
  );
}
