import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api, listen, type Background, type Bot, type BotEvent, type FirstRun, type InboxItem, type Telegram, type Template } from './api';
import { BotView, COLORS, DeleteBot, doing, FacePicker, ModelPicker } from './BotView';
import { Avatar, Dialog, Icon, MenuList, Rich } from './parts';
import { Home, matches } from './Home';
import { ImportRecipe, ShareCard } from './Share';
import { shapeKey } from './mascots';
import { ConnectorsPane } from './Connectors';
import { AgentsPane, LogosynthRow } from './Agents';
import { SkillsPane } from './Skills';
import { chime, DEFAULTS, EFFORTS, loadPrefs, PrefsContext, type Prefs } from './prefs';

type View = { kind: 'home' } | { kind: 'inbox' } | { kind: 'bot'; id: string };
type Pane = 'general' | 'chat' | 'notifications' | 'sidebar' | 'bots' | 'agents' | 'skills' | 'connectors' | 'always' | 'telegram' | 'keyboard' | 'about';
const waiting = (i: InboxItem) => i.kind === 'approval' && i.state === 'pending';
const CREW: [string, string, string][] = [['Atlas', '#4f8df7', 'dune'], ['Scout', '#f0892b', 'arch'], ['Sentinel', '#14b8a6', 'moon'],
  ['Quill', '#8b5cf6', 'leaf'], ['Bazaar', '#e5484d', 'diamond'], ['Sage', '#f5a524', 'shield'], ['Herald', '#ec4899', 'bell'], ['Patch', '#8d5a3c', 'zellige']];

// Text on a bot's colour: white, unless the colour is light enough that black reads better.
const ink = (hex: string) => {
  const n = parseInt((hex || '').replace('#', ''), 16);
  if (Number.isNaN(n)) return '#ffffff';
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#111113' : '#ffffff';
};

// Small things this computer remembers about how you like the app: pins, hidden bots, theme, accent.
const stored = <T,>(key: string, fallback: T): T => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
function useStored<T>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => stored(key, fallback));
  return [v, (next: T) => { setV(next); try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode */ } }];
}

export default function BotsApp() {
  const [bots, setBots] = useState<Bot[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasBrowser, setHasBrowser] = useState(true);
  const [items, setItems] = useState<InboxItem[]>([]);
  const [view, setView] = useState<View>({ kind: 'home' });
  const search = useRef<HTMLInputElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState('');
  // Live events go to whoever subscribed, one by one. (Keeping only "the latest event" in state loses
  // all but the last when several arrive together.)
  const subs = useRef(new Set<(ev: BotEvent) => void>());
  const subscribe = useCallback((fn: (ev: BotEvent) => void) => { subs.current.add(fn); return () => { subs.current.delete(fn); }; }, []);
  const [creating, setCreating] = useState(false);
  const [newWith, setNewWith] = useState<{ provider: string; model: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [firstRun, setFirstRun] = useState<FirstRun | null>(null);
  const firstBot = useRef('');
  const [telegram, setTelegram] = useState<Telegram | null>(null);
  const [background, setBackground] = useState<Background | null>(null);
  const [settings, setSettings] = useState<Pane | null>(null);
  const [pinned, setPinned] = useStored<string[]>('bots.pinned', []);
  const [hidden, setHidden] = useStored<string[]>('bots.hidden', []);
  const [showHidden, setShowHidden] = useState(false);
  const [theme, setTheme] = useStored<'system' | 'light' | 'dark'>('bots.theme', 'system');
  const [accent, setAccent] = useStored<'bot' | 'black'>('bots.accent', 'bot');
  const [enterSends, setEnterSends] = useStored<boolean>('bots.enterSends', true);
  const [defaultModel, setDefaultModel] = useStored<{ provider: string; model: string }>('bots.defaultModel', { provider: 'free', model: '' });
  const [menu, setMenu] = useState<{ bot: Bot; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<Bot | null>(null);
  const [deleting, setDeleting] = useState<Bot | null>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const toastTimer = useRef<number>();
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const setPref = useCallback((patch: Partial<Prefs>) => setPrefs((p) => {
    const next = { ...p, ...patch };
    try { localStorage.setItem('bots.prefs', JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  }), []);
  // The live stream handler is set up once; it reads the latest prefs, view and bots from here.
  const live = useRef({ prefs, view, bots });
  live.current = { prefs, view, bots };

  const notify = useCallback((text: string, bad?: boolean) => {
    setToast({ text, bad });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), bad ? 7000 : 4000);
  }, []);
  const loadBots = useCallback(() => api.bots().then((r) => { setBots(r.bots); setHasBrowser(r.browser); setLoaded(true); }).catch(() => setLoaded(true)), []);
  // Tell you about what happened while you were looking elsewhere: a desktop notification, and a chime if you want one.
  const ping = (ev: BotEvent) => {
    const { prefs: p, view: v, bots: all } = live.current;
    const away = typeof document !== 'undefined' && (document.hidden || !document.hasFocus?.());
    let bot = '', title = '', body = '';
    if (ev.type === 'inbox' && !ev.item.quiet) {
      const ask = ev.item.kind === 'approval' && ev.item.state === 'pending';
      if (ask ? !p.notifyApprovals : !p.notifyReports) return;
      bot = ev.item.bot; title = ask ? `${ev.item.botName || ev.botName} needs your yes` : `${ev.item.botName || ev.botName}: ${ev.item.title}`;
      body = ask ? ev.item.title : ev.item.body.replace(/[#*`]+/g, '').slice(0, 140);
    } else if (ev.type === 'message' && ev.message.role === 'assistant' && !ev.message.routine && p.notifyReplies) {
      if (!away && v.kind === 'bot' && v.id === ev.bot) return;  // you are already reading it
      bot = ev.bot; title = `${all.find((b) => b.id === ev.bot)?.name || 'Your bot'} replied`; body = ev.message.content.replace(/[#*`]+/g, '').slice(0, 140);
    } else return;
    if (p.muted.includes(bot)) return;
    if (p.sound) chime();
    if (!away || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, { body, tag: `${bot}:${title}`, icon: '/bots.png' });
      n.onclick = () => { window.focus(); setView({ kind: 'bot', id: bot }); n.close(); };
    } catch { /* this browser will not show one */ }
  };
  const loadInbox = useCallback(() => api.inbox().then((r) => setItems(r.items)).catch(() => {}), []);

  useEffect(() => {
    loadBots(); loadInbox();
    api.telegram().then(setTelegram).catch(() => {});
    api.background().then(setBackground).catch(() => {});
    // First launch: a starter bot does a real job right away, on the free model, and you watch it happen.
    api.firstRun().then(async (f) => {
      if (f.state === 'none' || f.state === 'seen' || !f.bot) return;
      firstBot.current = f.bot;
      setView({ kind: 'bot', id: f.bot });
      setFirstRun(f.state === 'pending' ? await api.startFirstRun() : f);
    }).catch(() => {});
    const close = listen((ev) => {
      subs.current.forEach((fn) => fn(ev));
      if ((ev.type === 'message' || ev.type === 'state') && ev.bot === firstBot.current) api.firstRun().then(setFirstRun).catch(() => {});
      if (ev.type === 'bots' || ev.type === 'hello') loadBots();
      if (ev.type === 'state') setBots((all) => all.map((b) => (b.id === ev.bot ? { ...b, state: { status: ev.status, label: ev.label, since: ev.since } } : b)));
      if (ev.type === 'inbox') { loadInbox(); loadBots(); }
      ping(ev);
    });
    const poll = window.setInterval(() => { loadBots(); loadInbox(); }, 30000);  // a safety net if the live stream drops
    return () => { close(); window.clearInterval(poll); };
  }, [loadBots, loadInbox]);

  // Light, dark, or whatever the system says; and whether buttons take the bot's colour.
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (media?.matches ? 'dark' : 'light') : theme; };
    apply();
    media?.addEventListener?.('change', apply);
    return () => media?.removeEventListener?.('change', apply);
  }, [theme]);
  useEffect(() => { document.documentElement.dataset.accent = accent; }, [accent]);
  useEffect(() => {
    const d = document.documentElement.dataset;
    d.font = prefs.font; d.density = prefs.density; d.width = prefs.width; d.motion = prefs.motion; d.bubbles = prefs.bubbles;
  }, [prefs.font, prefs.density, prefs.width, prefs.motion, prefs.bubbles]);

  const unread = items.filter((i) => !i.read).length;
  const current = view.kind === 'bot' ? bots.find((b) => b.id === view.id) : undefined;
  // Each bot's latest news, for the roster: what needs you, what it is doing, or what it last reported.
  const latest: Record<string, InboxItem> = {};
  for (const i of items) if (!latest[i.bot] && !(i.kind === 'approval' && i.state !== 'pending')) latest[i.bot] = i;
  const found = bots.filter((b) => !filter || matches(filter, b.name, b.role, b.instructions));
  const recent = (b: Bot) => Math.max(latest[b.id]?.ts || 0, b.state.since || 0, b.created || 0);
  const sorted = (list: Bot[]) => (prefs.sort === 'name' ? [...list].sort((a, b) => a.name.localeCompare(b.name))
    : prefs.sort === 'recent' ? [...list].sort((a, b) => recent(b) - recent(a)) : list);
  const order = (list: Bot[]) => { const l = sorted(list); return [...l.filter((b) => pinned.includes(b.id)), ...l.filter((b) => !pinned.includes(b.id))]; };
  const roster = order(found.filter((b) => filter || !hidden.includes(b.id)));
  const tucked = filter ? [] : order(found.filter((b) => hidden.includes(b.id)));
  const open = (id: string) => setView({ kind: 'bot', id });
  useEffect(() => { document.title = unread && prefs.titleCount ? `(${unread}) Mtrini Bots` : 'Mtrini Bots'; }, [unread, prefs.titleCount]);

  // Ctrl+K search, Ctrl+N new bot, Ctrl+1 to 9 a bot, Ctrl+, settings. (Cmd on a Mac.)
  const keys = useRef({ roster, open });
  keys.current = { roster, open };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'k') { e.preventDefault(); find.current?.focus(); find.current?.select(); }
      else if (k === 'n') { e.preventDefault(); setCreating(true); }
      else if (k === ',') { e.preventDefault(); setSettings('general'); }
      else if (k === 'i' && !e.shiftKey) { e.preventDefault(); setView({ kind: 'inbox' }); }
      else if (/^[1-9]$/.test(k)) { const b = keys.current.roster[Number(k) - 1]; if (b) { e.preventDefault(); keys.current.open(b.id); } }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const row = (b: Bot) => {
    const busy = b.state.status === 'working' || b.state.status === 'queued';
    const news = latest[b.id];
    const line = b.waiting ? 'Needs attention' : busy ? (b.state.label || 'Working') : b.paused ? 'Paused' : news && prefs.news ? news.title : b.role || 'Ready';
    const when = busy || b.waiting ? b.state.since : news?.ts;
    return (
      <button key={b.id} aria-label={b.name} className={`rosterrow ${view.kind === 'bot' && view.id === b.id ? 'on' : ''} ${news && !news.read ? 'fresh' : ''}`}
        title={doing(b)} onClick={() => open(b.id)} onContextMenu={(e) => { e.preventDefault(); setMenu({ bot: b, x: e.clientX, y: e.clientY }); }}>
        <Avatar bot={b} status={b.state.status} />
        <span className="t">
          <span className="top"><b>{b.name}</b>{pinned.includes(b.id) ? <span className="pinned" aria-label="Pinned"><Icon name="pin" /></span> : null}{when && prefs.sideTime ? <time>{ago(when)}</time> : null}{prefs.muted.includes(b.id) ? <span className="pinned" aria-label="Muted"><Icon name="bellOff" /></span> : null}</span>
          <small className={busy ? 'working' : b.waiting ? 'waiting' : ''}>{line}</small>
        </span>
      </button>
    );
  };
  const removeBot = async (b: Bot) => {
    try { await api.remove(b.id); notify('Bot deleted'); if (view.kind === 'bot' && view.id === b.id) setView({ kind: 'home' }); }
    catch (e: any) { notify(e.message, true); }
    setDeleting(null); loadBots(); loadInbox();
  };
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <PrefsContext.Provider value={{ prefs, set: setPref }}>
    <div className="app" style={current ? { ['--bot' as string]: current.color, ['--bot-ink' as string]: ink(current.color) } : undefined}>
      <aside className="side">
        <div className="sidetop">
          <button className="brand" onClick={() => setView({ kind: 'home' })} title="Home"><img src="/bots.png" alt="" /><b>Mtrini Bots</b></button>
          <button className="btn ghost iconbtn" aria-label="New bot" title="New bot (Ctrl+N)" onClick={() => setCreating(true)}><Icon name="plus" /></button>
        </div>
        <div className="sidefind">
          <Icon name="search" />
          <input ref={find} type="search" value={filter} placeholder="Search" aria-label="Find a bot" onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { setFilter(''); e.currentTarget.blur(); }
              if (e.key === 'Enter' && roster[0]) { open(roster[0].id); setFilter(''); e.currentTarget.blur(); }
            }} />
          <kbd>Ctrl K</kbd>
        </div>
        <div className="botlist">
          {roster.map(row)}
          {filter && roster.length === 0 ? <p className="blank">No bot matches "{filter}".</p> : null}
          {tucked.length ? (
            <>
              <button className="hiddenhead" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)}>
                <Icon name="chevron" />Hidden bots<span>{tucked.length}</span>
              </button>
              {showHidden ? tucked.map(row) : null}
            </>
          ) : null}
        </div>
        <div className="sidefoot">
          <button className={`navrow ${view.kind === 'home' ? 'on' : ''}`} onClick={() => setView({ kind: 'home' })}><Icon name="home" /><span className="grow">Home</span></button>
          <button className={`navrow ${view.kind === 'inbox' ? 'on' : ''}`} title="Inbox" onClick={() => setView({ kind: 'inbox' })}>
            <Icon name="inbox" /><span className="grow">Inbox</span>{unread ? <span key={unread} className="count" aria-label={`${unread} unread`}>{unread}</span> : null}
          </button>
          <button className="navrow" onClick={() => setSettings('connectors')}><Icon name="apps" /><span className="grow">Connect apps</span></button>
          <button className="navrow" onClick={() => setSettings('general')}><Icon name="gear" /><span className="grow">Settings</span><kbd>Ctrl ,</kbd></button>
        </div>
      </aside>

      <main className="main" key={view.kind === 'bot' ? `bot-${view.id}` : view.kind}>
        {view.kind === 'home' || (view.kind === 'bot' && !current) ? (
          <Home bots={bots} items={items} loaded={loaded} openBot={open} notify={notify} searchRef={search}
            onImport={() => setImporting(true)} onCreated={(b) => loadBots().then(() => open(b.id))} />
        ) : view.kind === 'inbox' || !current ? (
          <Inbox items={items} bots={bots} loaded={loaded} onNew={() => setCreating(true)} onImport={() => setImporting(true)} reload={() => { loadInbox(); loadBots(); }}
            openBot={open} notify={notify} />
        ) : (
          <BotView bot={current} subscribe={subscribe} hasBrowser={hasBrowser} items={items} onSettings={(p) => setSettings(p as Pane)} onInbox={() => { loadInbox(); loadBots(); }} onChanged={loadBots} notify={notify}
            firstRun={firstRun} onFirstRun={setFirstRun}
            onDeleted={() => { setView({ kind: 'home' }); loadBots(); loadInbox(); notify('Bot deleted'); }} />
        )}
      </main>

      {menu ? (
        <MenuList label={`${menu.bot.name} menu`} at={{ x: menu.x, y: menu.y }} onClose={() => setMenu(null)} items={[
          { label: 'Rename bot', icon: 'edit', onClick: () => setRenaming(menu.bot) },
          { label: pinned.includes(menu.bot.id) ? 'Unpin' : 'Pin to top', icon: 'pin', onClick: () => setPinned(toggle(pinned, menu.bot.id)) },
          { label: hidden.includes(menu.bot.id) ? 'Show in sidebar' : 'Hide from sidebar', icon: 'hide', onClick: () => setHidden(toggle(hidden, menu.bot.id)) },
          { label: prefs.muted.includes(menu.bot.id) ? 'Unmute' : 'Mute notifications', icon: 'bellOff', onClick: () => setPref({ muted: toggle(prefs.muted, menu.bot.id) }) },
          { label: 'Delete', icon: 'trash', danger: true, onClick: () => (prefs.confirmDelete ? setDeleting(menu.bot) : removeBot(menu.bot)) },
        ]} />
      ) : null}
      {renaming ? <Rename bot={renaming} onClose={() => setRenaming(null)} onDone={() => { setRenaming(null); loadBots(); }} /> : null}
      {deleting ? <DeleteBot bot={deleting} onClose={() => setDeleting(null)} onDelete={() => removeBot(deleting)} /> : null}
      {creating ? <NewBot model={newWith || defaultModel} effort={prefs.defaultEffort} onClose={() => { setCreating(false); setNewWith(null); }} onImport={() => { setCreating(false); setImporting(true); }}
        onCreated={(b) => { setCreating(false); setNewWith(null); loadBots().then(() => open(b.id)); }} /> : null}
      {importing ? <ImportRecipe onClose={() => setImporting(false)}
        onImported={(b) => { setImporting(false); notify(`${b.name} is ready. Its routines are off until you switch them on.`); loadBots().then(() => open(b.id)); }} /> : null}
      {settings ? (
        <SettingsDialog pane={settings} setPane={setSettings} onClose={() => setSettings(null)}>
          {settings === 'general' ? (
            <>
              <h3>Look</h3>
              <Choice label="Theme" value={theme} onChange={setTheme} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} />
              <Choice label="Accent" help="Buttons and your messages take the colour of the bot you are talking to, or stay black." value={accent} onChange={setAccent}
                options={[['bot', 'Bot colour'], ['black', 'Black']]} />
              <Choice label="Message text" value={prefs.font} onChange={(font) => setPref({ font })} options={[['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]} />
              <Choice label="Density" help="Compact fits more bots and messages on screen." value={prefs.density} onChange={(density) => setPref({ density })}
                options={[['comfortable', 'Comfortable'], ['compact', 'Compact']]} />
              <Choice label="Conversation width" value={prefs.width} onChange={(width) => setPref({ width })} options={[['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']]} />
              <Choice label="Motion" help="Calm keeps the faces blinking but stops the hopping. Still turns every animation off." value={prefs.motion}
                onChange={(motion) => setPref({ motion })} options={[['full', 'Full'], ['calm', 'Calm'], ['still', 'Still']]} />
              <h3>Start over</h3>
              <div className="setting"><div className="grow"><b>Reset settings</b><small>Puts every setting on this page and the others back as they came. Your bots are not touched.</small></div>
                <button className="btn" onClick={() => { setPref({ ...DEFAULTS }); setTheme('system'); setAccent('bot'); setEnterSends(true); notify('Settings reset'); }}>Reset</button></div>
            </>
          ) : settings === 'chat' ? (
            <>
              <h3>Writing</h3>
              <Toggle label="Enter sends" help={enterSends ? 'Shift+Enter for a new line.' : 'Ctrl+Enter sends; Enter makes a new line.'} on={enterSends} onChange={setEnterSends} />
              <Toggle label="Check spelling" help="Underline misspelled words while you write." on={prefs.spellcheck} onChange={(spellcheck) => setPref({ spellcheck })} />
              <Toggle label="Suggestions" help="Show a few things to ask when a conversation is empty." on={prefs.suggestions} onChange={(suggestions) => setPref({ suggestions })} />
              <h3>Messages</h3>
              <Choice label="Style" value={prefs.bubbles} onChange={(bubbles) => setPref({ bubbles })} options={[['bubbles', 'Bubbles'], ['plain', 'Plain']]} />
              <Toggle label="Show times" help="The time under every message, not only between days." on={prefs.times} onChange={(times) => setPref({ times })} />
              <Choice label="What the bot did" help="Each reply lists the steps it took: searches, pages, files." value={prefs.steps} onChange={(steps) => setPref({ steps })}
                options={[['collapsed', 'Folded'], ['open', 'Open']]} />
            </>
          ) : settings === 'notifications' ? <NotifyPane prefs={prefs} setPref={setPref} bots={bots} />
            : settings === 'sidebar' ? (
              <>
                <h3>Each bot</h3>
                <Toggle label="Latest news" help="Show what a bot last reported under its name." on={prefs.news} onChange={(news) => setPref({ news })} />
                <Toggle label="Time" help="How long ago it last did something." on={prefs.sideTime} onChange={(sideTime) => setPref({ sideTime })} />
                <Choice label="Order" help="Pinned bots stay on top." value={prefs.sort} onChange={(sort) => setPref({ sort })}
                  options={[['pinned', 'As made'], ['recent', 'Recent'], ['name', 'A to Z']]} />
                <h3>Pinned and hidden</h3>
                <div className="setting"><div className="grow"><b>Pinned and hidden bots</b><small>{pinned.length} pinned, {hidden.length} hidden. Right-click a bot to change it.</small></div>
                  <button className="btn" disabled={!pinned.length && !hidden.length} onClick={() => { setPinned([]); setHidden([]); }}>Reset</button></div>
                <Toggle label="Ask before deleting" help="Deleting a bot removes its folder, memory and routines." on={prefs.confirmDelete} onChange={(confirmDelete) => setPref({ confirmDelete })} />
              </>
            )
            : settings === 'bots' ? (
              <>
                <h3>Main provider</h3>
                <LogosynthRow notify={notify} />
                <h3>New bots</h3>
                <p className="hint">The model a new bot starts on. Each bot can change it later in Edit bot.</p>
                <ModelPicker provider={defaultModel.provider} model={defaultModel.model} onChange={(provider, model) => setDefaultModel({ provider, model })} />
                <Choice label="Effort" help={EFFORTS.find((e) => e[0] === prefs.defaultEffort)?.[2]} value={prefs.defaultEffort}
                  onChange={(defaultEffort) => setPref({ defaultEffort })} options={EFFORTS.map(([v, l]) => [v, l])} />
                <h3>Approvals</h3>
                <div className="setting"><div className="grow"><b>Bots ask before they act</b>
                  <small>Sending, buying, deleting, running a program or using a connector waits for your yes, in the chat and in the inbox. "Always allow" saves a rule for that bot; take it back in the bot's details.</small></div></div>
              </>
            )
            : settings === 'agents' ? <AgentsPane notify={notify} onNewBot={(provider) => { setSettings(null); setNewWith({ provider, model: 'default' }); setCreating(true); }} />
            : settings === 'skills' ? <SkillsPane bots={bots} notify={notify} />
            : settings === 'connectors' ? <ConnectorsPane bots={bots} notify={notify} onTelegram={() => setSettings('telegram')} telegramOn={!!telegram?.paired} />
            : settings === 'always' ? <BackgroundPane status={background} onChange={setBackground} notify={notify} onDone={() => setSettings(null)} />
            : settings === 'keyboard' ? (
              <dl className="keys">
                <dt><kbd>Ctrl K</kbd></dt><dd>Find a bot</dd><dt><kbd>Ctrl N</kbd></dt><dd>New bot</dd>
                <dt><kbd>Ctrl 1</kbd>–<kbd>9</kbd></dt><dd>Open a bot from the sidebar</dd><dt><kbd>Ctrl I</kbd></dt><dd>Inbox</dd>
                <dt><kbd>Ctrl ,</kbd></dt><dd>Settings</dd><dt><kbd>{enterSends ? 'Enter' : 'Ctrl Enter'}</kbd></dt><dd>Send a message</dd>
                <dt><kbd>Esc</kbd></dt><dd>Close a dialog or clear the search</dd><dt><kbd>Right-click</kbd></dt><dd>Rename, pin, hide, mute or delete a bot</dd>
              </dl>
            )
            : settings === 'about' ? <AboutPane bots={bots} notify={notify} reload={() => { loadInbox(); loadBots(); }} />
            : <TelegramPane status={telegram} bots={bots} onChange={setTelegram} />}
        </SettingsDialog>
      ) : null}
      {toast ? <div className={`toast ${toast.bad ? 'bad' : ''}`} role="status">{toast.text}</div> : null}
    </div>
    </PrefsContext.Provider>
  );
}

function AboutPane({ bots, notify, reload }: { bots: Bot[]; notify: (t: string, bad?: boolean) => void; reload: () => void }) {
  const [version, setVersion] = useState('');
  useEffect(() => { api.health().then((h) => setVersion(h.version)).catch(() => {}); }, []);
  const folder = bots[0]?.folder.replace(/[\\/][^\\/]+[\\/]files$/, '') || '';
  return (
    <>
      <div className="setting"><div className="grow"><b>Mtrini Bots{version ? ` ${version}` : ''}</b><small>By Compiwer AI. Bots run on this computer, while it is on.</small></div></div>
      <h3>Your data</h3>
      <div className="setting"><div className="grow"><b>Where bots keep things</b><small className="mono">{folder || 'Each bot gets a folder when you make it.'}</small>
        <small>Each bot has its own folder for files, memory and conversations. Keys and tokens stay in this computer's keychain.</small></div></div>
      <div className="setting"><div className="grow"><b>Read reports</b><small>Remove reports you have read from the inbox. Approvals waiting for you stay.</small></div>
        <button className="btn" onClick={() => api.clearInbox().then((r) => { notify(`${r.removed} removed`); reload(); }).catch((e) => notify(e.message, true))}>Clear read</button></div>
      <h3>Models</h3>
      <div className="setting"><div className="grow"><b>Mtrini free model</b><small>Free, no key, labelled Free wherever it is used. One request at a time and a daily allowance.</small></div></div>
    </>
  );
}

// One setting that is on or off.
function Toggle({ label, help, on, onChange, disabled }: { label: string; help?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="setting"><div className="grow"><b>{label}</b>{help ? <small>{help}</small> : null}</div>
      <button className={`switch ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} /></div>
  );
}

// One setting with a few choices, side by side.
function Choice<T extends string>({ label, help, value, options, onChange }: { label: string; help?: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="setting"><div className="grow"><b>{label}</b>{help ? <small>{help}</small> : null}</div>
      <div className="seg" role="radiogroup" aria-label={label}>
        {options.map(([v, l]) => <button key={v} role="radio" aria-checked={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
      </div></div>
  );
}

function NotifyPane({ prefs, setPref, bots }: { prefs: Prefs; setPref: (p: Partial<Prefs>) => void; bots: Bot[] }) {
  const can = typeof Notification !== 'undefined';
  const [perm, setPerm] = useState(can ? Notification.permission : 'denied');
  const ask = () => { if (can) Notification.requestPermission().then(setPerm).catch(() => {}); };
  const turn = (patch: Partial<Prefs>) => { setPref(patch); if (Object.values(patch).some(Boolean) && perm === 'default') ask(); };
  return (
    <>
      <p className="lead">When this window is in the background, a notification tells you what happened. Bots only run while this computer is on.</p>
      {!can ? <div className="note">Notifications are not available here.</div>
        : perm === 'denied' ? <div className="note">Notifications are blocked for this app. Allow them in your browser or system settings.</div>
        : perm === 'default' ? <div className="setting"><div className="grow"><b>Allow notifications</b><small>Your system asks once.</small></div><button className="btn primary" onClick={ask}>Allow</button></div>
        : null}
      <h3>Tell me when</h3>
      <Toggle label="A bot needs my yes" help="An approval is waiting: nothing happens until you answer." on={prefs.notifyApprovals} onChange={(notifyApprovals) => turn({ notifyApprovals })} />
      <Toggle label="A report arrives" help="A routine finished, or something failed." on={prefs.notifyReports} onChange={(notifyReports) => turn({ notifyReports })} />
      <Toggle label="A bot replies" help="Only for a bot you are not looking at." on={prefs.notifyReplies} onChange={(notifyReplies) => turn({ notifyReplies })} />
      <h3>How</h3>
      <Toggle label="Sound" help="A short chime, even when the window is open." on={prefs.sound} onChange={(sound) => { setPref({ sound }); if (sound) chime(); }} />
      <Toggle label="Unread count in the title" help="Shows on the tab or taskbar, like (3) Mtrini Bots." on={prefs.titleCount} onChange={(titleCount) => setPref({ titleCount })} />
      {bots.length ? (
        <>
          <h3>Muted bots</h3>
          <div className="chips" role="group" aria-label="Muted bots">
            {bots.map((b) => {
              const m = prefs.muted.includes(b.id);
              return <button key={b.id} className={m ? 'on' : ''} aria-pressed={m} onClick={() => setPref({ muted: m ? prefs.muted.filter((x) => x !== b.id) : [...prefs.muted, b.id] })}>
                <Avatar bot={b} />{b.name}</button>;
            })}
          </div>
          <p className="hint">A muted bot still reports to the inbox, quietly.</p>
        </>
      ) : null}
    </>
  );
}

const PANES: [Pane, string, string, string][] = [
  ['general', 'General', 'gear', 'theme dark light accent colour text size font density compact width motion animation reset'],
  ['chat', 'Chat', 'chat', 'enter send spelling spellcheck suggestions bubbles plain times steps messages'],
  ['notifications', 'Notifications', 'bell', 'notify sound chime mute title count approvals reports replies'],
  ['sidebar', 'Sidebar', 'panel', 'news time order sort pinned hidden delete confirm'],
  ['bots', 'Bots', 'home', 'model default effort approvals rules always allow'],
  ['agents', 'Agents', 'agent', 'claude code codex gemini opencode hermes aider goose agent cli mcp models providers'],
  ['skills', 'Skills', 'skill', 'skills instructions skill.md starter community github research brief write slash'],
  ['connectors', 'Connectors', 'apps', 'mcp plugins github notion brave search fetch folder server tools community registry'],
  ['always', 'Always on', 'clock', 'background keep running start sign in quit'],
  ['telegram', 'Telegram', 'phone', 'phone message pair botfather'],
  ['keyboard', 'Keyboard', 'keyboard', 'keys shortcuts ctrl'],
  ['about', 'About', 'info', 'version data folder clear reports free model'],
];

function SettingsDialog({ pane, setPane, onClose, children }: { pane: Pane; setPane: (p: Pane) => void; onClose: () => void; children: React.ReactNode }) {
  const [q, setQ] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = PANES.filter(([, label, , keys]) => words.every((w) => `${label} ${keys}`.toLowerCase().includes(w)));
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog settings" role="dialog" aria-modal="true" aria-label="Settings">
        <nav>
          <h2>Settings</h2>
          <div className="sidefind setfind"><Icon name="search" />
            <input type="search" value={q} placeholder="Search settings" aria-label="Search settings" onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) setPane(shown[0][0]); if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} /></div>
          {shown.map(([id, label, icon]) => (
            <button key={id} className={`navrow ${pane === id ? 'on' : ''}`} aria-current={pane === id} onClick={() => setPane(id)}><Icon name={icon} /><span className="grow">{label}</span></button>
          ))}
          {shown.length === 0 ? <p className="blank">Nothing matches.</p> : null}
        </nav>
        <section>
          <div className="sethead"><h2>{PANES.find((p) => p[0] === pane)?.[1]}</h2><button className="btn ghost iconbtn" aria-label="Close settings" onClick={onClose}><Icon name="x" /></button></div>
          {children}
        </section>
      </div>
    </div>
  );
}

function Rename({ bot, onClose, onDone }: { bot: Bot; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(bot.name);
  const [err, setErr] = useState('');
  const save = async () => { try { await api.update(bot.id, { name }); onDone(); } catch (e: any) { setErr(e.message); } };
  return (
    <Dialog title="Rename bot" onClose={onClose}>
      <div className="field"><label htmlFor="rn-name">Name</label>
        <input id="rn-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} /></div>
      {err ? <div className="err" role="alert">{err}</div> : null}
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!name.trim() || name === bot.name} onClick={save}>Rename</button></div>
    </Dialog>
  );
}

// Create a bot: a name, a face, and the job it starts from. You tell it the rest in chat.
function NewBot({ model, effort, onClose, onCreated, onImport }: { model: { provider: string; model: string }; effort: string; onClose: () => void; onCreated: (b: Bot) => void; onImport: () => void }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [tpl, setTpl] = useState('chief');
  const [form, setForm] = useState({ name: '', role: '', instructions: '', provider: model.provider || 'free', model: model.model || '', color: COLORS[0], mascot: 'dune', effort: effort || 'off' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.templates().then((r) => { setTemplates(r.templates); const t = r.templates.find((x) => x.key === 'chief'); if (t) setForm((f) => ({ ...f, name: t.name, role: t.role, instructions: t.instructions, mascot: shapeKey(t.mascot || f.mascot) })); }).catch(() => {});
  }, []);
  const pick = (t: Template) => { setTpl(t.key); setForm({ ...form, name: t.name, role: t.role, instructions: t.instructions, mascot: t.mascot ? shapeKey(t.mascot) : form.mascot }); };
  const create = async () => {
    setBusy(true); setErr('');
    try { onCreated(await api.create({ ...form, template: tpl })); } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  const chosen = templates.find((t) => t.key === tpl);
  return (
    <Dialog title="New bot" onClose={onClose}>
      <FacePicker name={form.name} mascot={form.mascot} color={form.color} onChange={(mascot, color) => setForm({ ...form, mascot, color })} />
      <div className="field"><label htmlFor="n-name">Name</label><input id="n-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Atlas" /></div>
      <div className="field"><span className="label">Start from</span>
        <div className="jobs" role="group" aria-label="Job">
          {templates.map((t) => (
            <button key={t.key} type="button" className={tpl === t.key ? 'on' : ''} aria-pressed={tpl === t.key} onClick={() => pick(t)}>{t.role || 'Blank'}</button>
          ))}
        </div>
        <small>{chosen?.routines.length ? `Comes with a routine: ${chosen.routines.join(', ')}` : chosen ? 'No routine to start with' : ''}</small>
      </div>
      <details className="more">
        <summary><Icon name="chevron" />Job and model</summary>
        <div className="field"><label htmlFor="n-role">Role</label><input id="n-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="Chief of staff" /></div>
        <div className="field"><label htmlFor="n-instr">What is it for?</label>
          <textarea id="n-instr" value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} placeholder="What this bot is for, and how you like things done." /></div>
        <ModelPicker provider={form.provider} model={form.model} onChange={(provider, model) => setForm((f) => ({ ...f, provider, model }))} />
      </details>
      {form.provider === 'free' ? <p className="hint">Runs on the Mtrini free model: no key, no account.</p> : null}
      {err ? <div className="err" role="alert">{err}</div> : null}
      <div className="foot"><button className="btn ghost" style={{ marginRight: 'auto' }} onClick={onImport}>From a recipe</button>
        <button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !form.name.trim()} onClick={create}>Create bot</button></div>
    </Dialog>
  );
}

function Inbox({ items, bots, loaded, onNew, onImport, reload, openBot, notify }: {
  items: InboxItem[]; bots: Bot[]; loaded: boolean; onNew: () => void; onImport: () => void; reload: () => void; openBot: (id: string) => void;
  notify: (t: string, bad?: boolean) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [sharing, setSharing] = useState<InboxItem | null>(null);
  const need = items.filter(waiting);
  const rest = items.filter((i) => !waiting(i));
  const open = items.find((i) => i.id === openId) || null;
  const who = (i: InboxItem) => ({ name: i.botName, color: i.botColor || bots.find((b) => b.id === i.bot)?.color || '#5ad1e6',
    mascot: i.botMascot || bots.find((b) => b.id === i.bot)?.mascot });
  const hasRead = rest.some((i) => i.read);
  const hasUnread = rest.some((i) => !i.read);

  const pick = (i: InboxItem) => {
    setOpenId(i.id);
    if (!i.read && !waiting(i)) api.markRead(i.bot, i.id, true).then(reload).catch(() => {});
  };
  const answer = async (i: InboxItem, decision: 'allow' | 'deny') => {
    try { await api.resolve(i.bot, i.id, decision); notify(decision === 'allow' ? `Approved. ${i.botName} carries on.` : `Denied. ${i.botName} will not do it.`); }
    catch (e: any) { notify(e.message, true); }
    reload();
  };

  const row = (i: InboxItem) => (
    <button key={i.id} className={`mailrow ${waiting(i) ? 'need' : i.read ? '' : 'unread'} ${open?.id === i.id ? 'on' : ''}`} onClick={() => pick(i)}>
      <span className="mark" />
      <Avatar bot={who(i)} />
      <span className="t"><b>{i.title}</b><small>{i.botName} · {waiting(i) ? 'needs your answer' : i.kind === 'approval' ? (i.state === 'approved' ? 'you approved' : i.state === 'denied' ? 'you denied' : 'closed') : i.body.replace(/[#*`\n]+/g, ' ').trim().slice(0, 80)}</small></span>
      <time>{ago(i.ts)}</time>
    </button>
  );

  if (loaded && bots.length === 0) {
    return (
      <>
        <header className="head"><div className="grow"><h1>Inbox</h1></div></header>
        <div className="pane">
          <div className="intro">
            <div className="crew">{CREW.map(([name, color, mascot]) => <Avatar key={name} bot={{ name, color, mascot }} size="lg" />)}</div>
            <h2>Bots that keep working, and ask before they act</h2>
            <p>Each bot has a job, a folder and a memory of its own. It reports here.</p>
            <ul>
              <li><b>Routines</b>Work on a schedule: a morning briefing, a page to watch, news on a topic.</li>
              <li><b>Own browser</b>It reads and clicks through sites. You sign in yourself, once.</li>
              <li><b>Approvals</b>Sending, buying or deleting waits here for your yes.</li>
              <li><b>Yours</b>Runs on this computer. Files and memory are plain text you can open.</li>
            </ul>
            <div className="acts" style={{ marginTop: 0 }}>
              <button className="btn primary tall" onClick={onNew}><Icon name="plus" />New bot</button>
              <button className="btn ghost tall" onClick={onImport}>Add from a recipe</button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <header className="head">
        <div className="grow"><h1>Inbox</h1><span className="sub">{need.length ? `${need.length} waiting for you` : hasUnread ? 'New reports' : 'All read'}</span></div>
        {hasUnread ? <button className="btn ghost" onClick={() => api.readAll().then(reload)}>Mark all read</button> : null}
        {hasRead ? <button className="btn ghost" onClick={() => { setOpenId(null); api.clearInbox().then(reload); }}>Clear read</button> : null}
      </header>
      <div className={`pane mail ${open ? 'reading' : ''}`}>
        <div className="maillist">
          {items.length === 0 ? <p className="blank">Nothing yet. Reports from routines and anything that needs your yes will land here.</p> : null}
          {need.length ? <><div className="mailgroup">Needs you</div>{need.map(row)}</> : null}
          {rest.length ? <><div className="mailgroup">Reports</div>{rest.map(row)}</> : null}
        </div>
        <div className="reader">
          {open ? (
            <article className="letter">
              <button className="btn ghost back" onClick={() => setOpenId(null)}>← Inbox</button>
              <h2>{open.title}</h2>
              <div className="by">
                <Avatar bot={who(open)} /><b>{open.botName}</b><span>{new Date(open.ts * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                {open.state === 'approved' ? <span className="verdict ok">approved</span> : null}
                {open.state === 'denied' ? <span className="verdict no">denied</span> : null}
                {open.state === 'expired' ? <span className="verdict off">closed</span> : null}
                {open.kind === 'error' ? <span className="verdict no">failed</span> : null}
              </div>
              {open.kind === 'approval' ? (
                <div className={`ask ${waiting(open) ? '' : 'done'}`}>
                  <p>{waiting(open) ? `${open.botName} stopped here and is waiting. Nothing has been done yet.` : 'What was asked:'}</p>
                  <pre>{open.body}</pre>
                  {waiting(open) ? (
                    <div className="acts" style={{ marginTop: 0 }}>
                      <button className="btn primary tall" onClick={() => answer(open, 'allow')}><Icon name="check" />Approve</button>
                      <button className="btn tall" onClick={() => answer(open, 'deny')}><Icon name="x" />Deny</button>
                    </div>
                  ) : null}
                </div>
              ) : <Rich text={open.body} />}
              <div className="acts">
                {open.kind !== 'approval' && open.kind !== 'error' ? <button className="btn" onClick={() => setSharing(open)}><Icon name="share" />Share as card</button> : null}
                <button className="btn" onClick={() => openBot(open.bot)}>Open {open.botName}</button>
                {!waiting(open) && open.read ? <button className="btn ghost" onClick={() => { api.markRead(open.bot, open.id, false).then(reload); setOpenId(null); }}>Mark unread</button> : null}
              </div>
            </article>
          ) : items.length ? <p className="blank">Pick a report to read it.</p> : null}
        </div>
      </div>
      {sharing ? (() => {
        const b = bots.find((x) => x.id === sharing.bot);
        const face = { name: sharing.botName, role: b?.role || '', color: who(sharing).color, mascot: who(sharing).mascot || 'camel', provider: b?.provider || '' };
        return <ShareCard bot={face} text={sharing.body} title={sharing.title} notify={notify} onClose={() => setSharing(null)} />;
      })() : null}
    </>
  );
}

function BackgroundPane({ status, onChange, onDone, notify }: { status: Background | null; onChange: (b: Background) => void; onDone: () => void; notify: (t: string, bad?: boolean) => void }) {
  const [err, setErr] = useState('');
  const set = async (patch: { keepRunning?: boolean; autostart?: boolean }) => {
    setErr('');
    try { onChange(await api.saveBackground(patch)); } catch (e: any) { setErr(e.message); }
  };
  const quit = async () => { try { await api.quit(); notify('Bots stopped. You can close this window.'); onDone(); } catch (e: any) { setErr(e.message); } };
  return (
    <>
      <p className="lead">Let your bots keep their schedule when you are not looking.</p>
      <div className="table">
        <div className="item">
          <button className={`switch ${status?.keepRunning ? 'on' : ''}`} role="switch" aria-checked={!!status?.keepRunning} aria-label="Keep running when I close the window"
            onClick={() => set({ keepRunning: !status?.keepRunning })} />
          <div className="grow"><b>Keep running when I close the window</b>
            <small className="last">The app stays in the background while a routine is switched on or Telegram is connected.</small></div>
        </div>
        <div className="item">
          <button className={`switch ${status?.autostart ? 'on' : ''}`} role="switch" aria-checked={!!status?.autostart} aria-label="Start when I sign in"
            disabled={!status?.installed} onClick={() => set({ autostart: !status?.autostart })} />
          <div className="grow"><b>Start when I sign in to this computer</b>
            <small className="last">{status?.installed ? 'Starts quietly, with no window, so routines run from the moment you sign in.' : 'Works in the installed app, not in this development copy.'}</small></div>
        </div>
      </div>
      <p className="hint" style={{ marginTop: 16 }}>
        {status?.keepRunning && !status.hasWork ? 'Nothing to keep running yet: switch on a routine or connect Telegram. ' : ''}
        Bots run while this computer is on and awake. They can't run while it is off: that would need a server, and Mtrini Bots runs on your own machine.
      </p>
      {err ? <div className="err" role="alert">{err}</div> : null}
      {status?.desktop ? <div className="foot"><button className="btn danger" onClick={quit}>Stop bots and quit</button></div> : null}
    </>
  );
}

function TelegramPane({ status, bots, onChange }: { status: Telegram | null; bots: Bot[]; onChange: (t: Telegram) => void }) {
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!status?.connected || status.paired) return;
    const t = window.setInterval(() => api.telegram().then(onChange).catch(() => {}), 3000);  // wait for the pairing message
    return () => window.clearInterval(t);
  }, [status?.connected, status?.paired, onChange]);
  const connect = async () => {
    setBusy(true); setErr('');
    try { onChange(await api.telegramConnect(token)); setToken(''); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <>
      <p className="lead">Text your bots from your phone, get their reports there, and approve or deny with one tap.</p>
      {!status?.connected ? (
        <>
          <ol className="howto">
            <li>In Telegram, open a chat with <b>@BotFather</b> and send <code>/newbot</code>.</li>
            <li>Pick a name. BotFather gives you a token.</li>
            <li>Paste the token here. It is kept in this computer's keychain.</li>
          </ol>
          <div className="field"><label htmlFor="t-token">Bot token</label>
            <input id="t-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste the token from BotFather" /></div>
          {err ? <div className="err" role="alert">{err}</div> : null}
          <div className="foot"><button className="btn primary" disabled={busy || !token.trim()} onClick={connect}>Connect</button></div>
        </>
      ) : !status.paired ? (
        <>
          <p className="hint">Send this code to {status.username ? <b>@{status.username}</b> : 'your bot'} in Telegram. Only the chat that sends it is ever answered.</p>
          <div className="code" aria-label="Pairing code">{status.pairCode}</div>
          {status.error ? <div className="err" role="alert">{status.error}</div> : <p className="hint">Waiting for your message</p>}
          <div className="foot"><button className="btn danger" onClick={() => api.telegramDisconnect().then(onChange)}>Disconnect</button></div>
        </>
      ) : (
        <>
          <div className="note">Connected{status.username ? <> to <b>@{status.username}</b></> : null}. Write a message there and your default bot answers. Start it with @name to reach another bot.</div>
          <div className="field" style={{ marginTop: 16 }}><label htmlFor="t-default">Default bot</label>
            <select id="t-default" value={status.defaultBot || bots[0]?.id || ''} onChange={(e) => api.telegramDefault(e.target.value).then(onChange).catch((x) => setErr(x.message))}>
              {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
          {status.error ? <div className="err" role="alert">{status.error}</div> : null}
          {err ? <div className="err" role="alert">{err}</div> : null}
          <div className="foot"><button className="btn danger" onClick={() => api.telegramDisconnect().then(onChange)}>Disconnect</button></div>
        </>
      )}
    </>
  );
}
