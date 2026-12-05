import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Bot, type BotEvent, type Commands, type Frame, type TermEntry } from './api';
import { Icon } from './parts';

type Subscribe = (fn: (ev: BotEvent) => void) => () => void;
type Notify = (t: string, bad?: boolean) => void;
const KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const DID = { open: 'Opened', click: 'Clicked', type: 'Typed in' } as const;

// The bot's own browser, live: what it shows, what the bot just did, and the user's own clicks and typing.
export function LiveBrowser({ bot, available, notify }: { bot: Bot; available: boolean; notify: Notify }) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const soon = useRef<() => void>(() => {});
  const wheel = useRef({ dy: 0, x: 0.5, y: 0.5, timer: 0 });
  const working = bot.state.status === 'working' || bot.state.status === 'queued';

  useEffect(() => {
    if (!available) return;
    let alive = true;
    let timer = 0;
    const tick = async () => {
      window.clearTimeout(timer);
      try {
        const f = await api.frame(bot.id);
        if (!alive) return;
        setFrame(f);
        timer = window.setTimeout(tick, f.open ? (document.hidden ? 3000 : 600) : 2000);
      } catch {
        if (alive) timer = window.setTimeout(tick, 3000);
      }
    };
    soon.current = () => { window.clearTimeout(timer); timer = window.setTimeout(tick, 120); };
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [bot.id, available]);
  useEffect(() => { if (!editing) setAddress(frame?.url && frame.url !== 'about:blank' ? frame.url : ''); }, [frame?.url, editing]);

  const send = useCallback(async (ev: Parameters<typeof api.browserInput>[1]) => {
    try { await api.browserInput(bot.id, ev); soon.current(); } catch (e: any) { notify(e.message, true); }
  }, [bot.id, notify]);
  const at = (e: { clientX: number; clientY: number }) => {
    const r = view.current!.querySelector('img')!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const go = (e: React.FormEvent) => { e.preventDefault(); if (address.trim()) { setEditing(false); send({ type: 'navigate', url: address.trim() }); (document.activeElement as HTMLElement)?.blur(); } };
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return; // paste arrives as text
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); send({ type: 'text', text: e.key }); }
    else if (KEYS.has(e.key)) { e.preventDefault(); send({ type: 'key', key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey }); }
  };
  const onWheel = (e: React.WheelEvent) => {
    const w = wheel.current;
    w.dy += e.deltaY; Object.assign(w, at(e));
    if (!w.timer) w.timer = window.setTimeout(() => { send({ type: 'scroll', x: w.x, y: w.y, dy: w.dy }); w.dy = 0; w.timer = 0; }, 90);
  };
  const openWindow = async () => {
    try { await api.showBrowser(bot.id); notify(`${bot.name}'s browser is open in its own window. Close it when you are done.`); soon.current(); }
    catch (e: any) { notify(e.message, true); }
  };

  if (!available) return <div className="dbody"><p className="hint">No Edge or Chrome was found on this computer, so {bot.name} has no browser. Install one and restart Mtrini Bots.</p></div>;
  const last = frame?.last;
  return (
    <div className="livebrowser">
      <form className="addr" onSubmit={go}>
        <button type="button" className="btn ghost iconbtn sm" aria-label="Back" title="Back" disabled={!frame?.back} onClick={() => send({ type: 'back' })}><Icon name="back" /></button>
        <button type="button" className="btn ghost iconbtn sm" aria-label="Reload" title="Reload" disabled={!frame?.open} onClick={() => send({ type: 'reload' })}><Icon name="reload" /></button>
        <input value={address} onChange={(e) => setAddress(e.target.value)} onFocus={(e) => { setEditing(true); e.target.select(); }} onBlur={() => setEditing(false)}
          placeholder="Search or type an address" aria-label="Address" spellCheck={false} />
        <button type="button" className="btn ghost iconbtn sm" aria-label="Open in a window" title="Open in its own window" onClick={openWindow}><Icon name="expand" /></button>
      </form>
      <div className={`doingbar ${working ? 'on' : ''}`} aria-live="polite">
        {working ? <><span className="dot" />{bot.name} is using it{last?.what ? ` · ${DID[last.what]} ${last.label ? `“${last.label.slice(0, 60)}”` : ''}` : ''}</> : frame?.title || ' '}
      </div>
      {frame?.open && frame.image ? (
        <div className="screen" ref={view} tabIndex={0} aria-label={`${bot.name}'s browser. Click and type to use it.`}
          onKeyDown={onKey} onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t) { e.preventDefault(); send({ type: 'text', text: t }); } }}
          onWheel={onWheel}>
          <div className="shot">
            <img src={frame.image} alt={frame.title || 'Browser page'} draggable={false}
              onClick={(e) => { view.current?.focus(); send({ type: 'click', ...at(e) }); }} />
            {last?.box && working ? <i className="ring" style={{ left: `${last.box.x * 100}%`, top: `${last.box.y * 100}%`, width: `${last.box.w * 100}%`, height: `${last.box.h * 100}%` }} /> : null}
          </div>
        </div>
      ) : (
        <div className="screen empty"><p>{frame ? `${bot.name}'s browser is closed. It opens when ${bot.name} browses, or type an address above.` : 'Loading…'}</p></div>
      )}
      <p className="hint foot">Click and type here to use it yourself, for example to sign in. The sign-in stays in {bot.name}'s own profile. {bot.name} never types passwords.</p>
    </div>
  );
}

const LEVELS: [Commands, string][] = [['ask', 'Ask first'], ['folder', 'In its folder'], ['all', 'Anything']];
const levelHint = (b: Bot) => b.agentCli
  ? `${b.name} runs its own agent, by that program's own permission settings. This setting does not apply.`
  : (b.commands || 'ask') === 'ask' ? `${b.name} asks before every command.`
    : b.commands === 'folder' ? 'Commands that stay in its folder run without asking. Deleting, installing or reaching outside the folder still asks. This reads the command; it is not a sandbox.'
      : `Any command runs without asking, deleting too. Only for a bot you trust.`;

// Every command the bot ran, with its output, and a prompt to run your own in its folder.
export function Terminal({ bot, subscribe, notify, onChanged }: { bot: Bot; subscribe: Subscribe; notify: Notify; onChanged: () => void }) {
  const [entries, setEntries] = useState<TermEntry[] | null>(null);
  const [running, setRunning] = useState('');
  const [cmd, setCmd] = useState('');
  const [back, setBack] = useState(-1);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setEntries(null);
    api.terminal(bot.id).then((r) => { setEntries(r.entries); setRunning(r.running); }).catch(() => setEntries([]));
  }, [bot.id]);
  useEffect(() => subscribe((ev) => {
    if (ev.type !== 'terminal' || ev.bot !== bot.id) return;
    if (ev.error) { notify(ev.error, true); return; }
    if (ev.entry) {
      const e = ev.entry;
      if (e.who === 'you') setRunning(e.running ? e.id : '');
      setEntries((l) => { const list = l || []; const i = list.findIndex((x) => x.id === e.id); return i < 0 ? [...list, e] : list.map((x, j) => (j === i ? e : x)); });
    } else if (ev.id && ev.chunk) {
      setEntries((l) => (l || []).map((x) => (x.id === ev.id ? { ...x, output: (x.output + ev.chunk).slice(-20000) } : x)));
    }
  }), [subscribe, bot.id, notify]);
  useEffect(() => { const el = log.current; if (el) el.scrollTop = el.scrollHeight; }, [entries]);

  const mine = (entries || []).filter((e) => e.who === 'you').map((e) => e.command);
  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = cmd.trim();
    if (!c || running) return;
    try { await api.runCommand(bot.id, c); setCmd(''); setBack(-1); } catch (err: any) { notify(err.message, true); }
  };
  const recall = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const n = e.key === 'ArrowUp' ? Math.min(back + 1, mine.length - 1) : back - 1;
    setBack(n); setCmd(n >= 0 ? mine[mine.length - 1 - n] || '' : '');
  };
  const setLevel = (commands: Commands) => api.update(bot.id, { commands }).then(onChanged).catch((e) => notify(e.message, true));
  const clear = async () => { try { setEntries((await api.clearTerminal(bot.id)).entries); } catch (e: any) { notify(e.message, true); } };

  return (
    <div className="terminal">
      <div className="termset">
        <div className="seg" role="radiogroup" aria-label={`Commands ${bot.name} runs without asking`}>
          {LEVELS.map(([k, label]) => (
            <button key={k} role="radio" aria-checked={(bot.commands || 'ask') === k} className={(bot.commands || 'ask') === k ? 'on' : ''}
              disabled={bot.agentCli} onClick={() => setLevel(k)}>{label}</button>
          ))}
        </div>
        <small>{levelHint(bot)}</small>
      </div>
      <div className="termlog mono" ref={log} role="log" aria-label={`${bot.name}'s terminal`}>
        {entries === null ? null : entries.length === 0 ? <p className="hint">Nothing ran yet. Commands {bot.name} runs show here with their output, and you can run your own below.</p>
          : entries.map((e) => (
            <div key={e.id} className="tentry">
              <div className="tcmd"><span className={`who ${e.who}`}>{e.who === 'you' ? 'you' : bot.name}</span><span className="grow">{e.command}</span>
                {e.running ? <span className="tstate">running</span> : e.exit ? <span className="tstate bad">exit {e.exit}</span> : null}</div>
              {e.output ? <pre>{e.output}</pre> : null}
            </div>
          ))}
      </div>
      <form className="termin" onSubmit={run}>
        <span className="mono prompt" aria-hidden="true">›</span>
        <input className="mono" value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={recall} placeholder={`Run a command in ${bot.name}'s folder`}
          aria-label="Command" spellCheck={false} autoComplete="off" />
        {running ? <button type="button" className="btn ghost stopbtn" onClick={() => api.stopCommand(bot.id).catch(() => {})}>Stop</button>
          : <button type="submit" className="btn ghost iconbtn sm" aria-label="Run" disabled={!cmd.trim()}><Icon name="send" /></button>}
      </form>
      <div className="termfoot"><small className="mono" title={bot.folder}>{bot.folder}</small>{entries?.length ? <button className="linkbtn" onClick={clear}>Clear</button> : null}</div>
    </div>
  );
}
