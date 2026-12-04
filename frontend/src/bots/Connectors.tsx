import React, { useCallback, useEffect, useState } from 'react';
import { api, type Bot, type Community, type Connector, type Preset } from './api';
import { Dialog, Icon, Menu } from './parts';
import { LOGOS } from './logos';

type Notify = (t: string, bad?: boolean) => void;
const onFor = (c: Connector, bid: string) => c.bots === 'all' || c.bots.includes(bid);
const who = (c: Connector, bots: Bot[]) => (c.bots === 'all' ? 'All bots'
  : c.bots.length === 0 ? 'No bot yet' : bots.filter((b) => c.bots.includes(b.id)).map((b) => b.name).join(', '));

export function useConnectors() {
  const [data, setData] = useState<{ connectors: Connector[]; catalog: Preset[] } | null>(null);
  const load = useCallback(() => api.connectors().then((r) => setData({ connectors: r.connectors || [], catalog: r.catalog || [] })).catch(() => setData({ connectors: [], catalog: [] })), []);
  useEffect(() => { load(); }, [load]);
  return { data, load };
}

const LOCAL_ICON: Record<string, string> = { filesystem: 'folder', fetch: 'globe', time: 'clock', memory: 'brain', thinking: 'spark' };

// Gemini's current mark: the four-point spark in blue, with red, yellow and green blooming from its tips.
function GeminiSpark({ d }: { d: string }) {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 24 24">
      <defs>
        <clipPath id={`gs${id}`}><path d={d} /></clipPath>
        <radialGradient id={`gr${id}`} cx="12" cy="0" r="10" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#FF4641" /><stop offset="1" stopColor="#FF4641" stopOpacity="0" /></radialGradient>
        <radialGradient id={`gy${id}`} cx="0" cy="12" r="10" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#FFD500" /><stop offset="1" stopColor="#FFD500" stopOpacity="0" /></radialGradient>
        <radialGradient id={`gg${id}`} cx="12" cy="24" r="11" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#00B95C" /><stop offset="1" stopColor="#00B95C" stopOpacity="0" /></radialGradient>
      </defs>
      <g clipPath={`url(#gs${id})`}>
        <rect width="24" height="24" fill="#3186FF" />
        <rect width="24" height="24" fill={`url(#gy${id})`} /><rect width="24" height="24" fill={`url(#gg${id})`} /><rect width="24" height="24" fill={`url(#gr${id})`} />
      </g>
    </svg>
  );
}

// A connector's face: the service's own logo when it has one, else a plain line icon.
export function Logo({ k, title }: { k: string; title: string }) {
  const logo = LOGOS[k];
  if (k === 'googlegemini' && logo) return <span className="cicon logo" aria-hidden="true"><GeminiSpark d={logo.d} /></span>;
  if (logo) {
    const dark = ['#000000', '#181717', '#191919'].includes(logo.color);
    return <span className="cicon logo" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={logo.d} fill={dark ? 'currentColor' : logo.color} /></svg></span>;
  }
  return <span className="cicon" aria-hidden="true">{LOCAL_ICON[k] ? <Icon name={LOCAL_ICON[k]} /> : (title || '?').charAt(0).toUpperCase()}</span>;
}

// Settings → Connectors: the MCP servers your bots can use, and ready-made ones to add.
export function ConnectorsPane({ bots, notify, onTelegram, telegramOn }: { bots: Bot[]; notify: Notify; onTelegram: () => void; telegramOn: boolean }) {
  const { data, load } = useConnectors();
  const [adding, setAdding] = useState<Preset | 'custom' | 'json' | null>(null);
  const [tested, setTested] = useState<Record<string, { tools: { name: string; description: string }[]; error: string } | 'busy'>>({});
  const [waiting, setWaiting] = useState<{ name: string; url: string } | null>(null);
  // While you sign in on the service's page, check every couple of seconds whether it is done.
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(async () => {
      const r = await api.connectors().catch(() => null);
      const c = r?.connectors.find((x) => x.name === waiting.name);
      if (c?.signedIn) { setWaiting(null); load(); notify(`${c.title} is connected.`); }
    }, 2000);
    const stop = window.setTimeout(() => setWaiting(null), 600000);
    return () => { window.clearInterval(t); window.clearTimeout(stop); };
  }, [waiting, load, notify]);
  if (!data) return null;
  const toggle = async (c: Connector) => { try { await api.updateConnector(c.name, { enabled: !c.enabled }); load(); } catch (e: any) { notify(e.message, true); } };
  const test = async (c: Connector) => {
    setTested((t) => ({ ...t, [c.name]: 'busy' }));
    try { const r = await api.testConnector(c.name); setTested((t) => ({ ...t, [c.name]: r })); }
    catch (e: any) { setTested((t) => ({ ...t, [c.name]: { tools: [], error: e.message } })); }
  };
  const remove = async (c: Connector) => { await api.removeConnector(c.name).catch(() => {}); load(); notify(`${c.title} removed. Its sign-in is gone from this computer.`); };
  const signIn = async (name: string, title: string) => {
    try {
      const r = await api.signIn(name);
      if (r.url) setWaiting({ name, url: r.url });
      else { load(); notify(`${title} is connected.`); }
    } catch (e: any) { notify(e.message, true); load(); }
  };
  const connect = async (p: Preset) => {
    if (p.transport === 'stdio') { setAdding(p); return; }
    try { const c = await api.addConnector({ preset: p.key, bots: 'all' }); load(); await signIn(c.name, c.title); }
    catch (e: any) { notify(e.message, true); }
  };
  const online = data.catalog.filter((p) => p.transport === 'http');
  const local = data.catalog.filter((p) => p.transport !== 'http');
  const card = (p: Preset) => (
    <div key={p.key} className="preset">
      <Logo k={p.key} title={p.title} />
      <div className="grow"><b>{p.title}</b><small>{p.blurb}</small>
        {!p.available ? <small>Needs <a href={p.needsUrl} target="_blank" rel="noreferrer noopener">{p.needsName}</a> on this computer.</small> : null}</div>
      <button className="btn" disabled={p.added || !p.available} aria-label={`Add ${p.title}`} onClick={() => connect(p)}>{p.added ? 'Added' : p.transport === 'http' ? 'Connect' : 'Add'}</button>
    </div>
  );
  return (
    <>
      <p className="lead">Connectors give your bots new tools. Online services sign in on their own page: no keys or tokens to copy. A bot asks you before it uses one.</p>
      {waiting ? (
        <div className="signing" role="status">
          <span className="spinner" aria-hidden="true" />
          <div className="grow"><b>Finish signing in in your browser</b><small>The page opened in your browser. Come back here when it says connected.</small></div>
          <a className="btn" href={waiting.url} target="_blank" rel="noreferrer noopener">Open the page</a>
          <button className="btn ghost" onClick={() => setWaiting(null)}>Cancel</button>
        </div>
      ) : null}
      <h3>Your connectors</h3>
      {data.connectors.length === 0 ? <p className="hint">None yet. Connect one below.</p> : null}
      {data.connectors.map((c) => {
        const t = tested[c.name];
        const out = c.auth && c.signedIn === false;
        return (
          <div key={c.name} className="setting conn">
            <Logo k={c.preset || c.name} title={c.title || c.name} />
            <div className="grow">
              <b>{c.title || c.name}</b>
              <small>{out ? (c.auth === 'gh' ? 'Sign in to the GitHub CLI: run gh auth login' : 'Not signed in') : c.auth === 'gh' ? 'Signed in with your GitHub CLI' : c.auth === 'oauth' ? 'Signed in' : c.transport === 'http' ? c.url : [c.command, ...(c.args || [])].join(' ')}</small>
              <small>{who(c, bots)}{c.secrets.some((s) => !s.set) ? ' · a key is missing' : ''}{!c.ready ? ` · ${c.command} is not installed` : ''}</small>
              {t === 'busy' ? <small>Starting it…</small> : t ? (t.error ? <small className="bad">{t.error}</small>
                : <small className="good">Works: {t.tools.length} {t.tools.length === 1 ? 'tool' : 'tools'}{t.tools.length ? ` (${t.tools.slice(0, 4).map((x) => x.name).join(', ')}${t.tools.length > 4 ? '…' : ''})` : ''}</small>) : null}
            </div>
            {out ? <button className="btn primary" onClick={() => signIn(c.name, c.title)}>Sign in</button>
              : <button className="btn" onClick={() => test(c)} disabled={t === 'busy'}>Test</button>}
            <Menu label={`More for ${c.title || c.name}`} items={[
              ...(c.auth === 'oauth' && c.signedIn ? [{ label: 'Sign in again', icon: 'edit', onClick: () => signIn(c.name, c.title) },
                { label: 'Sign out', icon: 'x', onClick: () => api.signOut(c.name).then(load) }] : []),
              { label: 'Remove', icon: 'trash', danger: true, onClick: () => remove(c) },
            ]} />
            <button className={`switch ${c.enabled ? 'on' : ''}`} role="switch" aria-checked={c.enabled} aria-label={`${c.title || c.name} on`} onClick={() => toggle(c)} />
          </div>
        );
      })}

      <h3>Sign in to a service</h3>
      <div className="catalog">{online.map(card)}</div>
      <h3>On this computer</h3>
      <div className="catalog">
        {local.map(card)}
        <div className="preset">
          <span className="cicon" aria-hidden="true"><Icon name="phone" /></span>
          <div className="grow"><b>Telegram</b><small>Text your bots from your phone and approve with a tap.</small></div>
          <button className="btn" onClick={onTelegram}>{telegramOn ? 'Connected' : 'Set up'}</button>
        </div>
      </div>
      <CommunityConnectors notify={notify} onAdded={(c) => { load(); if (c.transport === 'http') signIn(c.name, c.title || c.name); else notify(`${c.title} added for all bots.`); }} />
      <div className="bar">
        <button className="btn" onClick={() => setAdding('custom')}><Icon name="plus" />Your own server</button>
        <button className="btn ghost" onClick={() => setAdding('json')}>Paste a config</button>
      </div>
      {adding ? <AddConnector what={adding} bots={bots} onClose={() => setAdding(null)} onAdded={(text, c) => {
        setAdding(null); load(); notify(text);
        if (c && c.transport === 'http') signIn(c.name, c.title || c.name);
      }} /> : null}
    </>
  );
}

// Community connectors: any server in the official MCP Registry that signs in on its own page or needs no account.
function CommunityConnectors({ notify, onAdded }: { notify: Notify; onAdded: (c: Connector) => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ servers: Community[]; next: string; q: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const search = async (more = false) => {
    setBusy(true); setErr('');
    try {
      const r = await api.communityConnectors(q, more && res ? res.next : '');
      setRes((old) => ({ servers: more && old ? [...old.servers, ...r.servers] : r.servers, next: r.next, q }));
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const add = async (s: Community) => {
    try {
      const c = await api.addConnector({ name: s.name, title: s.title, transport: s.transport, url: s.url, command: s.command, args: s.args, bots: 'all' });
      setRes((old) => old && { ...old, servers: old.servers.map((x) => (x.id === s.id ? { ...x, added: true } : x)) });
      onAdded(c);
    } catch (e: any) { notify(e.message, true); }
  };
  return (
    <>
      <h3>Community</h3>
      <p className="hint">Thousands of servers people published to the official MCP Registry. Anyone can publish there, so add the ones you trust.</p>
      <form className="linkrow" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <label htmlFor="cc-q" className="sr-only">Search community connectors</label>
        <input id="cc-q" value={q} placeholder="Search: weather, calendar, maps, docs…" onChange={(e) => setQ(e.target.value)} />
        <button className="btn" type="submit" disabled={busy}>{busy && !res ? 'Searching…' : 'Search'}</button>
      </form>
      {err ? <div className="err" role="alert">{err}</div> : null}
      {res ? (res.servers.length === 0 ? <p className="hint">Nothing that signs in or runs without a key matched{res.q ? ` "${res.q}"` : ''}.</p> : (
        <div className="catalog community">
          {res.servers.map((s) => (
            <div key={s.id} className="preset">
              <span className="cicon letter" aria-hidden="true">{(s.title || s.name).slice(0, 1).toUpperCase()}</span>
              <div className="grow"><b>{s.title}</b><small>{s.description || s.id}</small>
                <small>{s.where}{s.website ? <> · <a href={s.website} target="_blank" rel="noreferrer noopener">Site</a></> : null}{s.missing ? ` · needs ${s.missing}` : ''}</small></div>
              <button className="btn" disabled={s.added || !!s.missing} aria-label={`Add ${s.title}`} onClick={() => add(s)}>{s.added ? 'Added' : s.transport === 'http' ? 'Connect' : 'Add'}</button>
            </div>
          ))}
        </div>
      )) : null}
      {res?.next ? <div className="bar"><button className="btn ghost" disabled={busy} onClick={() => search(true)}>{busy ? 'Loading…' : 'Show more'}</button></div> : null}
    </>
  );
}

function AddConnector({ what, bots, onClose, onAdded }: { what: Preset | 'custom' | 'json'; bots: Bot[]; onClose: () => void; onAdded: (t: string, c?: Connector) => void }) {
  const preset = typeof what === 'object' ? what : null;
  const [form, setForm] = useState({ name: preset?.name || '', transport: preset?.transport || 'stdio', command: '', args: '', url: '', token: '', folder: '', json: '' });
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [envText, setEnvText] = useState('');
  const [scope, setScope] = useState<'all' | string[]>('all');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr('');
    try {
      if (what === 'json') {
        const r = await api.importConnectors(form.json, scope);
        if (!r.added.length) throw new Error(r.errors.join(' ') || 'Nothing to add.');
        onAdded(`Added ${r.added.map((c) => c.title || c.name).join(', ')}.${r.errors.length ? ` Skipped: ${r.errors.join('; ')}` : ''}`);
        return;
      }
      const env: Record<string, string> = { ...secrets };
      for (const line of envText.split('\n')) { const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line); if (m) env[m[1]] = m[2].trim(); }
      const body: Record<string, unknown> = preset
        ? { preset: preset.key, token: form.token, folder: form.folder, secrets: env, bots: scope }
        : { name: form.name, transport: form.transport, command: form.command, args: form.args.split(/\s+/).filter(Boolean), url: form.url, token: form.token, secrets: env, bots: scope };
      const c = await api.addConnector(body);
      onAdded(c.transport === 'http' ? `${c.title || c.name} added.` : `${c.title || c.name} added. Use Test to check it starts.`, c);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  const title = preset ? `Add ${preset.title}` : what === 'json' ? 'Paste a config' : 'Your own MCP server';
  return (
    <Dialog title={title} intro={preset ? preset.blurb : what === 'json' ? 'From Claude Desktop, Cursor or Mtrini Workspace: the JSON with "mcpServers". Values under env are kept as secrets.' : 'A program on this computer, or a URL.'} onClose={onClose}>
      {preset ? (
        <>
          {preset.token ? <div className="field"><label htmlFor="c-token">{preset.token}</label><input id="c-token" type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} /></div> : null}
          {(preset.secrets || []).map((s) => (
            <div key={s.key} className="field"><label htmlFor={`c-${s.key}`}>{s.label}</label>
              <input id={`c-${s.key}`} type="password" autoComplete="off" value={secrets[s.key] || ''} onChange={(e) => setSecrets({ ...secrets, [s.key]: e.target.value })} /></div>
          ))}
          {preset.folder ? <div className="field"><label htmlFor="c-folder">{preset.folder}</label><input id="c-folder" value={form.folder} placeholder="C:\Users\you\Documents\Notes" onChange={(e) => setForm({ ...form, folder: e.target.value })} /></div> : null}
          <p className="hint">Runs on this computer. <a href={preset.docs} target="_blank" rel="noreferrer noopener">About this server</a></p>
        </>
      ) : what === 'json' ? (
        <div className="field"><label htmlFor="c-json">Config</label>
          <textarea id="c-json" className="mono" rows={8} value={form.json} onChange={(e) => setForm({ ...form, json: e.target.value })} placeholder={'{\n  "mcpServers": {\n    "name": { "command": "npx", "args": ["-y", "..."] }\n  }\n}'} /></div>
      ) : (
        <>
          <div className="row">
            <div className="field"><label htmlFor="c-name">Name</label><input id="c-name" value={form.name} placeholder="my-server" onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="field"><label htmlFor="c-kind">Runs as</label>
              <select id="c-kind" value={form.transport} onChange={(e) => setForm({ ...form, transport: e.target.value as 'stdio' | 'http' })}>
                <option value="stdio">A program on this computer</option><option value="http">A URL (streamable HTTP)</option>
              </select></div>
          </div>
          {form.transport === 'http' ? (
            <>
              <div className="field"><label htmlFor="c-url">URL</label><input id="c-url" value={form.url} placeholder="https://example.com/mcp" onChange={(e) => setForm({ ...form, url: e.target.value })} />
                <small>If the server asks you to sign in, its sign-in page opens next.</small></div>
            </>
          ) : (
            <>
              <div className="row">
                <div className="field"><label htmlFor="c-cmd">Command</label><input id="c-cmd" value={form.command} placeholder="npx" onChange={(e) => setForm({ ...form, command: e.target.value })} /></div>
                <div className="field"><label htmlFor="c-args">Arguments</label><input id="c-args" value={form.args} placeholder="-y @scope/server" onChange={(e) => setForm({ ...form, args: e.target.value })} /></div>
              </div>
              <details className="more">
                <summary><Icon name="chevron" />Settings for the program</summary>
                <div className="field"><label htmlFor="c-env">Environment (one NAME=value per line, kept in the keychain)</label>
                  <textarea id="c-env" className="mono" rows={3} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder="NAME=value" /></div>
              </details>
            </>
          )}
        </>
      )}
      <div className="field"><span className="label">Which bots can use it</span>
        <div className="chips" role="group" aria-label="Which bots">
          <button type="button" className={scope === 'all' ? 'on' : ''} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All bots</button>
          {bots.map((b) => {
            const on = scope !== 'all' && scope.includes(b.id);
            return <button key={b.id} type="button" className={on ? 'on' : ''} aria-pressed={on}
              onClick={() => setScope(scope === 'all' ? [b.id] : on ? scope.filter((x) => x !== b.id) : [...scope, b.id])}>{b.name}</button>;
          })}
        </div></div>
      {err ? <div className="err" role="alert">{err}</div> : null}
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Add</button></div>
    </Dialog>
  );
}

// In a bot's details: which connectors this bot can use, each with a switch.
export function BotConnectors({ bot, notify, onManage }: { bot: Bot; notify: Notify; onManage: () => void }) {
  const { data, load } = useConnectors();
  if (!data) return null;
  const list = data.connectors.filter((c) => c.enabled);
  const flip = async (c: Connector) => { try { await api.updateConnector(c.name, { bot: bot.id, on: !onFor(c, bot.id) }); load(); } catch (e: any) { notify(e.message, true); } };
  return (
    <section>
      <div className="dhead"><span>Connectors</span><button className="linkbtn" onClick={onManage}>{list.length ? 'Manage' : 'Add one'}</button></div>
      {list.length === 0 ? <p className="hint">Give {bot.name} tools like GitHub, Notion or a folder on this PC.</p> : (
        <ul className="routinelist">
          {list.map((c) => (
            <li key={c.name}>
              <Logo k={c.preset || c.name} title={c.title || c.name} />
              <span className="rname"><b>{c.title || c.name}</b><small>{c.auth && c.signedIn === false ? 'Not signed in' : c.transport === 'http' ? 'Online' : 'On this computer'}</small></span>
              <button className={`switch ${onFor(c, bot.id) ? 'on' : ''}`} role="switch" aria-checked={onFor(c, bot.id)} aria-label={`${c.title || c.name} for ${bot.name}`} onClick={() => flip(c)} />
            </li>
          ))}
        </ul>
      )}
      {(['claude-code', 'codex-cli', 'gemini-cli', 'opencode', 'hermes'].includes(bot.provider) || bot.provider.startsWith('agent-')) ? <p className="hint">This bot runs on its own agent, which uses its own MCP settings, not these.</p> : null}
    </section>
  );
}
