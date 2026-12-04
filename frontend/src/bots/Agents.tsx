import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Agent, type Bot, type Provider } from './api';
import { Logo } from './Connectors';
import { Icon } from './parts';
import { EFFORTS } from './prefs';

type Notify = (t: string, bad?: boolean) => void;

// The logo for a model's source: the agent's or the provider's own mark, or Mtrini's for the free model.
const PROVIDER_LOGO: Record<string, string> = {
  'claude-code': 'claude', 'codex-cli': 'openai', 'gemini-cli': 'googlegemini', opencode: 'opencode', anthropic: 'anthropic', openai: 'openai',
  openrouter: 'openrouter', ollama: 'ollama', gemini: 'googlegemini', google: 'googlegemini',
};
export function SourceLogo({ id, label }: { id: string; label: string }) {
  if (id === 'free') return <span className="cicon logo" aria-hidden="true"><img src="/bots.png" alt="" /></span>;
  if (id === 'compiwer-free') return (
    <span className="cicon logo themed" aria-hidden="true"><img className="on-light" src="/brand/compiwer-icon-dark.png" alt="" />
      <img className="on-dark" src="/brand/compiwer-icon-light.png" alt="" /></span>);
  // Hermes Agent's own mark (Nous Research, MIT): the light squircle on a light page, the dark one on dark.
  if (id === 'hermes') return (
    <span className="cicon logo themed" aria-hidden="true"><img className="on-light" src="/brand/hermes-icon-light.png" alt="" />
      <img className="on-dark" src="/brand/hermes-icon-dark.png" alt="" /></span>);
  if (id === 'logosynth') return (
    <span className="cicon logo" aria-hidden="true"><svg viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#6467f2" />
      <rect x="8" y="14" width="3" height="9" rx="1.5" fill="#fff" /><rect x="13" y="9" width="3" height="14" rx="1.5" fill="#fff" />
      <rect x="18" y="12" width="3" height="11" rx="1.5" fill="#fff" /><rect x="23" y="16" width="3" height="7" rx="1.5" fill="#fff" /></svg></span>);
  return PROVIDER_LOGO[id] ? <Logo k={PROVIDER_LOGO[id]} title={label} /> : <span className="cicon" aria-hidden="true"><Icon name="agent" /></span>;
}
const sourceName = (p: Provider | undefined, id: string) => (id === 'free' ? 'Mtrini free model' : p?.label || p?.name || id);

// Settings → Agents: the agents on this computer a bot can run on, your own ones, and Claude Code using your bots.
export function AgentsPane({ notify, onNewBot }: { notify: Notify; onNewBot: (provider: string) => void }) {
  const [data, setData] = useState<{ agents: Agent[]; claude: boolean; mcpUrl: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ label: '', command: '', args: '', models: '' });
  const [err, setErr] = useState('');
  const [linked, setLinked] = useState(false);
  const load = useCallback(() => api.agents().then(setData).catch(() => setData({ agents: [], claude: false, mcpUrl: '' })), []);
  useEffect(() => { load(); }, [load]);
  if (!data) return null;
  const builtIn = data.agents.filter((a) => !a.custom);
  const mine = data.agents.filter((a) => a.custom);
  const add = async () => {
    setErr('');
    try {
      const a = await api.addAgent({ label: form.label, command: form.command, args: form.args.split(/\s+/).filter(Boolean),
        models: form.models.split(',').map((m) => m.trim()).filter(Boolean) });
      setAdding(false); setForm({ label: '', command: '', args: '', models: '' }); load(); notify(`${a.label} added. Pick it as a bot's model.`);
    } catch (e: any) { setErr(e.message); }
  };
  const link = async () => {
    try { await api.linkClaude(); setLinked(true); notify('Added to Claude Code. Ask it to "ask my Scout bot to…".'); }
    catch (e: any) { notify(e.message, true); }
  };
  const command = `claude mcp add --transport http --scope user mtrini-bots ${data.mcpUrl}`;
  return (
    <>
      <p className="lead">A bot can think with an agent you already use. It runs on this computer, signed in as you, in the bot's folder.</p>
      <h3>Agents on this computer</h3>
      {builtIn.map((a) => (
        <div key={a.id} className="setting conn">
          {a.logo ? <Logo k={a.logo} title={a.label} /> : <span className="cicon" aria-hidden="true"><Icon name="agent" /></span>}
          <div className="grow"><b>{a.label}</b><small>{a.installed ? 'Ready' : a.hint}</small></div>
          <button className="btn" disabled={!a.installed} onClick={() => onNewBot(a.id)}>New bot with it</button>
        </div>
      ))}
      <h3>Your own agents</h3>
      {mine.length === 0 && !adding ? <p className="hint">Any program that reads a message and prints its answer can be a bot's brain: Aider, Goose, a script of your own.</p> : null}
      {mine.map((a) => (
        <div key={a.id} className="setting conn">
          <span className="cicon" aria-hidden="true"><Icon name="agent" /></span>
          <div className="grow"><b>{a.label}</b><small className="mono">{a.command}</small></div>
          <button className="btn" onClick={() => onNewBot(a.id)}>New bot with it</button>
          <button className="btn ghost iconbtn" aria-label={`Remove ${a.label}`} onClick={() => api.removeAgent(a.id).then(load)}><Icon name="trash" /></button>
        </div>
      ))}
      {adding ? (
        <div className="addagent">
          <div className="row">
            <div className="field"><label htmlFor="ag-name">Name</label><input id="ag-name" value={form.label} placeholder="Aider" onChange={(e) => setForm({ ...form, label: e.target.value })} /></div>
            <div className="field"><label htmlFor="ag-cmd">Program</label><input id="ag-cmd" value={form.command} placeholder="aider" onChange={(e) => setForm({ ...form, command: e.target.value })} /></div>
          </div>
          <div className="field"><label htmlFor="ag-args">Arguments</label><input id="ag-args" className="mono" value={form.args} placeholder="--message-file - --yes --model {model}" onChange={(e) => setForm({ ...form, args: e.target.value })} />
            <small>The message goes in on stdin; whatever it prints is the answer. Write {'{model}'} where the model name goes.</small></div>
          <div className="field"><label htmlFor="ag-models">Models (optional, comma separated)</label><input id="ag-models" value={form.models} placeholder="sonnet, gpt-5" onChange={(e) => setForm({ ...form, models: e.target.value })} /></div>
          {err ? <div className="err" role="alert">{err}</div> : null}
          <div className="foot"><button className="btn ghost" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary" disabled={!form.label.trim() || !form.command.trim()} onClick={add}>Add agent</button></div>
        </div>
      ) : <div className="bar"><button className="btn" onClick={() => setAdding(true)}><Icon name="plus" />Add an agent</button></div>}

      <h3>Use your bots from Claude Code</h3>
      <div className="setting conn">
        <Logo k="claude" title="Claude Code" />
        <div className="grow"><b>Mtrini Bots in Claude Code</b>
          <small>Claude Code gets two tools: list your bots, and ask one to do a job. The bot still asks you here before it acts. Works while this app is open.</small></div>
        <button className="btn primary" disabled={!data.claude || linked} onClick={link}>{linked ? 'Added' : 'Add to Claude Code'}</button>
      </div>
      <p className="hint">Other MCP clients: add <code>{data.mcpUrl}</code> as an HTTP server.{data.claude ? '' : ' Or run this once Claude Code is installed:'}</p>
      {!data.claude ? <pre className="cmd">{command}</pre> : null}
    </>
  );
}

// In the prompt box: which model this bot thinks with, changed in two clicks. A row of logos picks the source.
export function ModelSwitch({ bot, notify, onChanged, disabled }: { bot: Bot; notify: Notify; onChanged: () => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Record<string, { id: string; label: string }[] | 'loading'>>({});
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<string>('');
  const [busyKey, setBusyKey] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const loadProviders = useCallback(() => api.providers().then((r) => setProviders(r.providers.filter((p) => (p.configured || p.id === 'logosynth') && (p.kind || 'chat') === 'chat'))).catch(() => {}), []);
  useEffect(() => { loadProviders(); }, [loadProviders]);
  useEffect(() => {
    if (!open) return;
    setOnly((o) => o || bot.provider);
    for (const p of providers) {
      if (models[p.id] || !p.configured) continue;
      setModels((m) => ({ ...m, [p.id]: 'loading' }));
      api.models(p.id).then((r) => setModels((m) => ({ ...m, [p.id]: r.models }))).catch(() => setModels((m) => ({ ...m, [p.id]: [] })));
    }
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open, providers]);  // eslint-disable-line react-hooks/exhaustive-deps
  const current = providers.find((p) => p.id === bot.provider);
  const list = models[bot.provider];
  const label = (Array.isArray(list) ? list.find((m) => m.id === bot.model)?.label : '') || (bot.model && bot.model !== 'default' ? bot.model : sourceName(current, bot.provider));
  const pick = async (provider: string, model: string, name: string) => {
    setOpen(false);
    try { await api.update(bot.id, { provider, model }); onChanged(); notify(`${bot.name} now thinks with ${name}.`); } catch (e: any) { notify(e.message, true); }
  };
  const effort = async (v: string) => { try { await api.update(bot.id, { effort: v }); onChanged(); } catch (e: any) { notify(e.message, true); } };
  const freeKey = async () => {
    setBusyKey(true);
    try { await api.logosynthKey(); notify('Logosynth is ready: a free key is in this computer\'s keychain.'); setModels((m) => { const n = { ...m }; delete n.logosynth; return n; }); await loadProviders(); }
    catch (e: any) { notify(e.message, true); }
    setBusyKey(false);
  };
  const words = q.trim().toLowerCase();
  const shownProviders = providers.filter((p) => words || !only || p.id === only);
  return (
    <div className="modelswitch" ref={box}>
      <button type="button" className="modelpill" aria-label={`Model: ${label}`} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        <SourceLogo id={bot.provider} label={label} /><span>{label}</span>{bot.provider === 'free' || /free/i.test(label) ? <span className="free">Free</span> : null}<Icon name="chevron" />
      </button>
      {open ? (
        <div className="modelpop" role="dialog" aria-label="Pick a model">
          <div className="sources" role="tablist" aria-label="Model sources">
            {providers.map((p) => {
              const name = sourceName(p, p.id);
              return <button key={p.id} role="tab" aria-selected={only === p.id} aria-label={name} title={name} className={only === p.id ? 'on' : ''} onClick={() => { setOnly(p.id); setQ(''); }}>
                <SourceLogo id={p.id} label={name} /></button>;
            })}
          </div>
          <div className="sidefind setfind"><Icon name="search" /><input autoFocus type="search" value={q} placeholder="Find any model" aria-label="Find a model" onChange={(e) => setQ(e.target.value)} /></div>
          <div className="modellist">
            {shownProviders.map((p) => {
              const ms = models[p.id];
              const name = sourceName(p, p.id);
              const shown = Array.isArray(ms) ? ms.filter((m) => !words || `${name} ${m.label} ${m.id}`.toLowerCase().includes(words)) : [];
              if (words && (!Array.isArray(ms) || !shown.length)) return null;
              return (
                <div key={p.id} className="modelgroup">
                  <div className="mghead"><SourceLogo id={p.id} label={name} /><b>{name}</b>{p.agentCli ? <span className="tag">Agent</span> : null}
                    {p.id === 'free' || p.id === 'logosynth' ? <span className="free">Free</span> : null}{Array.isArray(ms) ? <small>{ms.length}</small> : null}</div>
                  {!p.configured ? (
                    <div className="getkey"><small>{p.hint || 'Needs a key.'}</small>
                      <button className="btn primary" disabled={busyKey} onClick={freeKey}>{busyKey ? 'Getting a key…' : 'Get a free key'}</button></div>
                  ) : ms === 'loading' || ms === undefined ? <small className="hint">Loading…</small> : shown.length === 0 ? <small className="hint">No models listed</small>
                    : shown.map((m) => {
                      const on = p.id === bot.provider && m.id === bot.model;
                      return <button key={m.id} className={`modelrow ${on ? 'on' : ''}`} aria-pressed={on} aria-label={m.label || m.id} onClick={() => pick(p.id, m.id, `${name} · ${m.label || m.id}`)}>
                        <span className="grow">{m.label || m.id}</span>{m.label && m.label !== m.id ? <code>{m.id}</code> : null}{on ? <Icon name="check" /> : null}</button>;
                    })}
                </div>
              );
            })}
          </div>
          <div className="modelfoot"><span>Effort</span>
            <div className="seg" role="radiogroup" aria-label="Effort">
              {EFFORTS.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={(bot.effort || 'off') === v} className={(bot.effort || 'off') === v ? 'on' : ''} onClick={() => effort(v)}>{l}</button>)}
            </div></div>
        </div>
      ) : null}
    </div>
  );
}

// Settings → Bots: Logosynth, Compiwer AI's free API, ready with one click.
export function LogosynthRow({ notify }: { notify: Notify }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.logosynth().then((r) => setOn(r.connected)).catch(() => setOn(false)); }, []);
  const get = async () => {
    setBusy(true);
    try { setOn((await api.logosynthKey()).connected); notify('Logosynth is ready. Pick one of its models in any bot\'s prompt box.'); } catch (e: any) { notify(e.message, true); }
    setBusy(false);
  };
  return (
    <div className="setting conn">
      <SourceLogo id="logosynth" label="Logosynth" />
      <div className="grow"><b>Logosynth <span className="free">Free</span></b>
        <small>{on ? 'Ready. Its models are in every bot\'s model picker.' : 'Compiwer AI\'s free API: one key, 30+ models, a daily allowance. No account.'}</small></div>
      {on ? <span className="ok">Connected</span> : <button className="btn primary" disabled={busy || on === null} onClick={get}>{busy ? 'Getting a key…' : 'Get a free key'}</button>}
    </div>
  );
}
