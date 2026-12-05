import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ago, api, until, type Attached, type Bot, type BotEvent, type Chat as PastChat, type ChatHit, type FirstRun, type InboxItem, type Message,
  type Provider, type Routine, type Upload,
} from './api';
import { MASCOT_NAMES, SHAPES, shapeKey } from './mascots';
import { Avatar, Dialog, Icon, Menu, Rich } from './parts';
import { CardCanvas, cardData, ShareCard, ShareRecipe } from './Share';
import { BotConnectors } from './Connectors';
import { BotSkills } from './Skills';
import { EFFORTS, usePrefs } from './prefs';
import { ModelSwitch } from './Agents';
import { LiveBrowser, Terminal } from './Tools';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STARTERS = ['What can you do for me?', 'Search the web for today\'s AI news and give me 5 links', 'Remember that I prefer short answers'];

type Subscribe = (fn: (ev: BotEvent) => void) => () => void;
type Notify = (t: string, bad?: boolean) => void;
const shareable = (m: Message) => m.role === 'assistant' && !m.error && !m.stopped && !m.approval && m.content.trim().length > 30;
export const doing = (b: Bot) => (b.paused ? 'Paused' : b.state.status === 'working' || b.state.status === 'queued' ? b.state.label || 'Working'
  : b.state.status === 'waiting' ? 'Waiting for your yes' : 'Ready');
const DETAILS = 'bots.details';

// One bot: a single timeline you talk in, and beside it the bot's details and library.
export function BotView({ bot, subscribe, hasBrowser, items, onInbox, onSettings, onChanged, onDeleted, notify, firstRun, onFirstRun }: {
  bot: Bot; subscribe: Subscribe; hasBrowser: boolean; items: InboxItem[]; onInbox: () => void; onSettings?: (pane: string) => void; onChanged: () => void; onDeleted: () => void;
  notify: Notify; firstRun?: FirstRun | null; onFirstRun?: (f: FirstRun) => void;
}) {
  const [details, setDetails] = useState(() => localStorage.getItem(DETAILS) !== 'closed');
  const [editing, setEditing] = useState(false);
  const [recipe, setRecipe] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [past, setPast] = useState(false);
  const [tab, setTab] = useState<Tab>('details');
  const toggleDetails = () => setDetails((d) => { localStorage.setItem(DETAILS, d ? 'closed' : 'open'); return !d; });
  const openTab = (t: Tab) => { setTab(t); setDetails(true); localStorage.setItem(DETAILS, 'open'); };
  const busy = bot.state.status === 'working' || bot.state.status === 'queued';

  const togglePause = async () => { try { await api.update(bot.id, { paused: !bot.paused }); onChanged(); } catch (e: any) { notify(e.message, true); } };
  const fresh = async () => { try { await api.newConversation(bot.id); notify(`${bot.name} starts a new conversation. The last one is in Past chats.`); onChanged(); } catch (e: any) { notify(e.message, true); } };
  const remove = async () => { try { await api.remove(bot.id); onDeleted(); } catch (e: any) { notify(e.message, true); } };

  return (
    <>
      <header className="head bothead">
        <button className="who" onClick={toggleDetails} title="View details" aria-label={`${bot.name} details`} aria-expanded={details}>
          <Avatar bot={bot} status={bot.state.status} />
          <b>{bot.name}</b>
          <span className={`status ${busy ? 'working' : bot.state.status === 'waiting' ? 'waiting' : ''}`}>{doing(bot)}</span>
        </button>
        <span className="grow" />
        <button className={`btn ghost iconbtn ${details && tab === 'browser' ? 'pressed' : ''}`} onClick={() => openTab('browser')} aria-label="Browser" title={`${bot.name}'s browser`}><Icon name="globe" /></button>
        <button className={`btn ghost iconbtn ${details && tab === 'terminal' ? 'pressed' : ''}`} onClick={() => openTab('terminal')} aria-label="Terminal" title={`${bot.name}'s terminal`}><Icon name="terminal" /></button>
        <button className={`btn ghost iconbtn ${details ? 'pressed' : ''}`} onClick={toggleDetails} aria-label="Details" aria-pressed={details} title="Details"><Icon name="panel" /></button>
        <Menu label={`More for ${bot.name}`} items={[
          { label: 'Edit bot', icon: 'edit', onClick: () => setEditing(true) },
          { label: bot.paused ? 'Resume' : 'Pause', icon: bot.paused ? 'play' : 'pause', onClick: togglePause },
          { label: 'New conversation', icon: 'plus', onClick: fresh },
          { label: 'Past chats', icon: 'history', onClick: () => setPast(true) },
          { label: 'Share recipe', icon: 'share', onClick: () => setRecipe(true) },
          { label: 'Delete bot', icon: 'trash', danger: true, onClick: () => setConfirm(true) },
        ]} />
      </header>
      <div className="pane chatwrap">
        <Chat bot={bot} subscribe={subscribe} notify={notify} items={items} onInbox={onInbox} onChanged={onChanged}
          firstRun={firstRun?.bot === bot.id ? firstRun : null} onFirstRun={onFirstRun} />
        {details ? <Details bot={bot} tab={tab} onTab={setTab} hasBrowser={hasBrowser} subscribe={subscribe} notify={notify} onChanged={onChanged} onEdit={() => setEditing(true)} onClose={toggleDetails} onConnectors={() => onSettings?.('connectors')} onSkills={() => onSettings?.('skills')} /> : null}
      </div>
      {editing ? <EditBot bot={bot} notify={notify} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} /> : null}
      {recipe ? <ShareRecipe bot={bot} notify={notify} onClose={() => setRecipe(false)} /> : null}
      {confirm ? <DeleteBot bot={bot} onClose={() => setConfirm(false)} onDelete={remove} /> : null}
      {past ? <PastChats bot={bot} notify={notify} onClose={() => setPast(false)} onOpened={() => { setPast(false); onChanged(); }} /> : null}
    </>
  );
}

// Earlier conversations: "New conversation" keeps the old one here, to read, search, carry on or delete.
export function PastChats({ bot, notify, onClose, onOpened }: { bot: Bot; notify: Notify; onClose: () => void; onOpened: () => void }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<PastChat[] | null>(null);
  const [hits, setHits] = useState<ChatHit[]>([]);
  const [view, setView] = useState<{ chat: PastChat; messages: Message[]; at?: string } | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => {
      api.chats(bot.id, q).then((r) => { setList(r.chats); setHits(r.hits); }).catch(() => setList([]));
    }, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [bot.id, q]);
  const busy = bot.state.status === 'working' || bot.state.status === 'queued';
  const show = (c: PastChat, at?: string) => api.chat(bot.id, c.n).then((r) => setView({ chat: c, messages: r.messages, at })).catch((e) => notify(e.message, true));
  const hit = (h: ChatHit) => {
    if (h.chat === null) { onClose(); return; }  // it is in the conversation on screen
    const c = list?.find((x) => x.n === h.chat);
    if (c) show(c, h.id);
  };
  const carryOn = async () => {
    if (!view) return;
    try { await api.openChat(bot.id, view.chat.n); notify(`Back in "${view.chat.title}"`); onOpened(); } catch (e: any) { notify(e.message, true); }
  };
  const remove = async () => {
    if (!view) return;
    try { setList((await api.deleteChat(bot.id, view.chat.n)).chats); setView(null); notify('Conversation deleted'); } catch (e: any) { notify(e.message, true); }
  };
  useEffect(() => { if (view?.at) document.getElementById(`past-${view.at}`)?.scrollIntoView?.({ block: 'center' }); }, [view]);

  if (view) {
    return (
      <Dialog title={view.chat.title} className="wide" onClose={onClose}>
        <div className="pastview">
          {view.messages.map((m) => (
            <div key={m.id} id={`past-${m.id}`} className={`pastmsg ${m.role} ${m.id === view.at ? 'found' : ''}`}>
              <small>{m.role === 'user' ? (m.asker ? `From ${m.asker}` : m.routine ? 'Routine' : 'You') : bot.name} · {day(m.ts)}</small>
              {m.role === 'user' ? <p>{m.content}</p> : <Rich text={m.content} className={`text ${m.error ? 'bad' : ''}`} />}
            </div>
          ))}
        </div>
        <div className="foot">
          <button className="btn danger" style={{ marginRight: 'auto' }} onClick={remove}><Icon name="trash" />Delete</button>
          <button className="btn ghost" onClick={() => setView(null)}>Back</button>
          <button className="btn primary" disabled={busy} title={busy ? `Wait until ${bot.name} has finished` : undefined} onClick={carryOn}>Carry on here</button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Past chats" intro={`Conversations with ${bot.name} before the one on screen. Carry one on and ${bot.name} picks it up where it was.`} onClose={onClose}>
      <div className="find wide"><Icon name="search" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search what was said" aria-label="Search past chats" /></div>
      {q.trim() ? (
        hits.length === 0 ? <p className="hint">Nothing found for "{q.trim()}".</p> : (
          <ul className="pastlist">
            {hits.map((h) => (
              <li key={`${h.chat}-${h.id}`}><button onClick={() => hit(h)}>
                <b>{h.title}</b><small>{h.role === 'user' ? 'You' : bot.name}: {h.snippet}</small><span className="hint">{ago(h.ts)}</span>
              </button></li>
            ))}
          </ul>
        )
      ) : list === null ? null : list.length === 0 ? (
        <p className="hint">None yet. When you start a new conversation, this one is kept here.</p>
      ) : (
        <ul className="pastlist">
          {list.map((c) => (
            <li key={c.n}><button onClick={() => show(c)}>
              <b>{c.title}</b><small>{c.count} {c.count === 1 ? 'message' : 'messages'}</small><span className="hint">{ago(c.ended)}</span>
            </button></li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function DeleteBot({ bot, onClose, onDelete }: { bot: Bot; onClose: () => void; onDelete: () => void }) {
  return (
    <Dialog title={`Delete ${bot.name}?`} intro="This removes the bot, its folder and files, its memory, its routines and its inbox. It can't be undone." onClose={onClose}>
      <div className="foot"><button className="btn ghost" onClick={onClose}>Keep it</button><button className="btn danger" onClick={onDelete}>Delete {bot.name}</button></div>
    </Dialog>
  );
}

const MAX_FILES = 8;
const MAX_FILE = 25 * 1024 * 1024;
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const upload = (f: File) => new Promise<Upload>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve({ name: f.name, mime: f.type || 'application/octet-stream', data: String(r.result).split(',', 2)[1] || '' });
  r.onerror = () => reject(new Error(`Could not read ${f.name}`));
  r.readAsDataURL(f);
});

// Files on a message you sent: pictures as small previews, the rest by name.
function Sent({ bot, files }: { bot: Bot; files: Attached[] }) {
  const [open, setOpen] = useState<{ path: string; text: string; binary?: boolean } | null>(null);
  const view = (f: Attached) => api.file(bot.id, f.text || f.path).then((r) => setOpen({ ...r, path: f.name })).catch(() => {});
  return (
    <div className="sentfiles">
      {files.map((f) => f.mime.startsWith('image/')
        ? <img key={f.path} className="thumb" src={api.imageUrl(bot.id, f.path)} alt={f.name} title={f.name} />
        : <button key={f.path} className="fchip" onClick={() => view(f)} title={`Open ${f.name}`}><Icon name="file" /><span>{f.name}</span><small>{size(f.size)}</small></button>)}
      {open ? (
        <Dialog title={open.path} className="wide" onClose={() => setOpen(null)}>
          {open.binary ? <p className="hint">This file is not text. It is in {bot.name}'s folder.</p> : <pre className="file">{open.text}</pre>}
        </Dialog>
      ) : null}
    </div>
  );
}

const day = (ts: number) => {
  const d = new Date(ts * 1000);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

function Chat({ bot, subscribe, notify, items, onInbox, onChanged, firstRun, onFirstRun }: {
  bot: Bot; subscribe: Subscribe; notify: Notify; items: InboxItem[]; onInbox: () => void; onChanged: () => void; firstRun?: FirstRun | null; onFirstRun?: (f: FirstRun) => void;
}) {
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [sharing, setSharing] = useState<Message | null>(null);
  const first = firstRun && firstRun.state !== 'seen' && firstRun.state !== 'none' ? firstRun : null;
  const firstReply = first?.state === 'done' ? first.message : undefined;
  const firstAsk = firstReply ? [...msgs].reverse().find((m) => m.role === 'user' && m.ts <= firstReply.ts) : undefined;
  const took = firstReply && firstAsk ? Math.max(1, Math.round(firstReply.ts - firstAsk.ts)) : 0;
  const firstDone = () => api.firstRunSeen().then((f) => onFirstRun?.(f)).catch(() => {});
  const firstAgain = () => api.startFirstRun().then((f) => onFirstRun?.(f)).catch((e) => notify(e.message, true));
  const [text, setText] = useState('');
  const [launch, setLaunch] = useState(false);
  const { prefs } = usePrefs();
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // The box grows with what you write, up to a point.
  useEffect(() => { const t = box.current; if (!t) return; t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 220)}px`; }, [text]);
  const copy = (m: Message) => navigator.clipboard?.writeText(m.content).then(() => notify('Copied')).catch(() => notify('Could not copy', true));
  const stamp = (ts: number) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const working = bot.state.status === 'working' || bot.state.status === 'queued';
  const asks = items.filter((i) => i.bot === bot.id && i.kind === 'approval' && i.state === 'pending');

  // A new or reopened conversation changes the session: load that one.
  const load = useCallback(() => { api.conversation(bot.id).then((r) => setMsgs(r.messages)).catch(() => {}); }, [bot.id, bot.session]);
  useEffect(() => { setMsgs([]); load(); }, [load]);
  useEffect(() => subscribe((ev) => {
    if (!('bot' in ev) || ev.bot !== bot.id) return;
    if (ev.type === 'message') setMsgs((m) => (m.some((x) => x.id === ev.message.id) ? m : [...m, ev.message]));
    if (ev.type === 'state' && ev.status !== 'working' && ev.status !== 'queued') load();  // the turn ended: make sure nothing was missed
  }), [subscribe, bot.id, load]);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [msgs, bot.state.label, asks.length]);

  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const attach = (list: FileList | File[] | null) => {
    const add = Array.from(list || []);
    if (!add.length) return;
    const big = add.find((f) => f.size > MAX_FILE);
    if (big) notify(`${big.name} is over 25 MB.`, true);
    setFiles((cur) => {
      const next = [...cur, ...add.filter((f) => f.size <= MAX_FILE)];
      if (next.length > MAX_FILES) notify(`Attach up to ${MAX_FILES} files at a time.`, true);
      return next.slice(0, MAX_FILES);
    });
  };

  const send = async (value: string) => {
    const t = value.trim();
    if ((!t && !files.length) || working) return;
    const sending = files;
    setText(''); setFiles([]);
    setLaunch(true); window.setTimeout(() => setLaunch(false), 450);
    try { await api.send(bot.id, t, await Promise.all(sending.map(upload))); }
    catch (e: any) { notify(e.message, true); setText(t); setFiles(sending); }
  };
  const answer = async (i: InboxItem, decision: 'allow' | 'always' | 'deny') => {
    try { await api.resolve(i.bot, i.id, decision); } catch (e: any) { notify(e.message, true); }
    onInbox();
  };

  let lastDay = 0;
  return (
    <div className="chat">
      <div className="msgs">
        {first ? (
          <div className={`firstrun ${first.state}`} role="status">
            {first.state === 'done' ? <><b>{took ? `Done in ${took} ${took === 1 ? 'second' : 'seconds'}.` : 'Done.'}</b> On the free built-in model: no key, no setup.</>
              : first.state === 'failed' ? <><b>The free model could not answer just now.</b> <button className="linkbtn" onClick={firstAgain}>Try again</button></>
              : <><b>{bot.name}'s first job.</b> It runs on the free built-in model: no key, no setup.</>}
          </div>
        ) : null}
        {msgs.length === 0 && !working ? (
          <div className="hello">
            <Avatar bot={bot} size="xl" status={bot.state.status} />
            <h2>{bot.name}</h2>
            <p>{bot.name} keeps its notes in its own folder, remembers what you tell it, and asks before it acts for you.</p>
            {prefs.suggestions ? <div className="starters">{STARTERS.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div> : null}
          </div>
        ) : null}
        {msgs.map((m) => {
          const sep = m.ts - lastDay > 3600 ? <div className="daysep">{day(m.ts)}</div> : null;
          lastDay = m.ts;
          return m.role === 'user' ? (
            <React.Fragment key={m.id}>{sep}
              <div className="msg user">
                {m.files?.length ? <Sent bot={bot} files={m.files} /> : null}
                <div className={`said ${m.routine || m.asker ? 'auto' : ''}`}>{m.content}</div>
                {m.routine || m.asker || m.source === 'telegram' || prefs.times
                  ? <div className="when">{[prefs.times ? stamp(m.ts) : '', m.routine ? 'on schedule' : m.asker ? `from ${m.asker}` : m.source === 'telegram' ? 'from Telegram' : ''].filter(Boolean).join(' · ')}</div> : null}
              </div>
            </React.Fragment>
          ) : (
            <React.Fragment key={m.id}>{sep}
              <div className="msg bot">
                {m.steps && m.steps.length ? (
                  <details className="trail" open={prefs.steps === 'open' || undefined}>
                    <summary><Icon name="chevron" />{m.steps.length} {m.steps.length === 1 ? 'step' : 'steps'}</summary>
                    <ol>{m.steps.map((s, i) => <li key={i} className={s.ok === false ? 'failed' : ''}>{s.label}</li>)}</ol>
                  </details>
                ) : null}
                <Rich text={m.content} className={`text ${m.error ? 'bad' : ''}`} />
                <div className="when msgacts">
                  {prefs.times ? <span>{stamp(m.ts)}</span> : null}
                  {m.content.trim() ? <button className="btn ghost iconbtn sm" aria-label="Copy" title="Copy" onClick={() => copy(m)}><Icon name="copy" /></button> : null}
                  {shareable(m) ? <button className="linkbtn" onClick={() => setSharing(m)}>Share as card</button> : null}
                </div>
                {firstReply?.id === m.id ? (
                  <div className="firstcard">
                    <CardCanvas data={cardData(bot, m.content).data} />
                    <div className="acts">
                      <button className="btn primary tall" onClick={() => setSharing(m)}><Icon name="share" />Share this card</button>
                      <button className="btn ghost tall" onClick={firstDone}>Done</button>
                    </div>
                  </div>
                ) : null}
              </div>
            </React.Fragment>
          );
        })}
        {asks.map((i) => (
          <div key={i.id} className="msg bot">
            <div className="askcard" role="group" aria-label={i.title}>
              <span className="tag">Needs approval</span>
              <b>{i.title}</b>
              <pre>{i.body}</pre>
              <p>Nothing has been done yet.</p>
              <div className="acts">
                <button className="btn primary" onClick={() => answer(i, 'allow')}>Allow once</button>
                <button className="btn" onClick={() => answer(i, 'always')}>Always allow</button>
                <button className="btn ghost" onClick={() => answer(i, 'deny')}>Deny</button>
              </div>
            </div>
          </div>
        ))}
        {working ? <div className="live" role="status"><Avatar bot={bot} status="working" /><span>{bot.state.label || 'Working'}</span><span className="dots" aria-hidden="true"><i /><i /><i /></span></div> : null}
        <div ref={end} />
      </div>
      {sharing ? <ShareCard bot={bot} text={sharing.content} title={typeof sharing.routine === 'string' ? sharing.routine : ''} notify={notify}
        onClose={() => setSharing(null)} /> : null}
      <div className={`composer ${dragging ? 'dropping' : ''}`}
        onDragOver={(e) => { if (!bot.paused && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (!bot.paused) attach(e.dataTransfer.files); }}>
        {files.length ? (
          <div className="pending" aria-label="Attached files">
            {files.map((f, i) => (
              <span key={`${f.name}-${i}`} className="fchip">
                <Icon name="file" /><span>{f.name}</span><small>{size(f.size)}</small>
                <button className="btn ghost iconbtn sm" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Icon name="x" /></button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="box">
          <input ref={picker} type="file" multiple hidden aria-hidden="true" tabIndex={-1}
            onChange={(e) => { attach(e.target.files); e.target.value = ''; }} />
          <button className="btn ghost iconbtn attach" aria-label="Attach files" title="Attach files" disabled={bot.paused} onClick={() => picker.current?.click()}><Icon name="clip" /></button>
          <textarea ref={box} rows={1} value={text} spellCheck={prefs.spellcheck} placeholder={bot.paused ? `${bot.name} is paused` : `Message ${bot.name}`} disabled={bot.paused}
            aria-label={`Message ${bot.name}`} onChange={(e) => setText(e.target.value)}
            onPaste={(e) => { const pasted = Array.from(e.clipboardData?.files || []); if (pasted.length) { e.preventDefault(); attach(pasted); } }}
            onKeyDown={(e) => {
              const enterSends = localStorage.getItem('bots.enterSends') !== 'false';
              if (e.key === 'Enter' && (enterSends ? !e.shiftKey && !e.ctrlKey : e.ctrlKey || e.metaKey)) { e.preventDefault(); send(text); }
            }} />
          <ModelSwitch bot={bot} notify={notify} onChanged={onChanged} disabled={working} />
          {working
            ? <button className="btn iconbtn" aria-label="Stop" title="Stop" onClick={() => api.stop(bot.id).catch((e) => notify(e.message, true))}><Icon name="stop" /></button>
            : <button className={`btn primary iconbtn send ${launch ? 'launch' : ''}`} aria-label="Send" disabled={(!text.trim() && !files.length) || bot.paused} onClick={() => send(text)}><Icon name="up" /></button>}
        </div>
      </div>
    </div>
  );
}

// Beside the chat: Details (who it is, its routines and memory), Library (what it wrote),
// Browser (its own browser, live) and Terminal (the commands it ran).
type Tab = 'details' | 'library' | 'browser' | 'terminal';
const TABS: [Tab, string][] = [['details', 'Details'], ['library', 'Library'], ['browser', 'Browser'], ['terminal', 'Terminal']];
function Details({ bot, tab, onTab, hasBrowser, subscribe, notify, onChanged, onEdit, onClose, onConnectors, onSkills }: {
  bot: Bot; tab: Tab; onTab: (t: Tab) => void; hasBrowser: boolean; subscribe: Subscribe; notify: Notify; onChanged: () => void; onEdit: () => void; onClose: () => void; onConnectors: () => void; onSkills: () => void;
}) {
  const setTab = onTab;
  return (
    <aside className={`details ${tab === 'browser' || tab === 'terminal' ? 'wide' : ''}`} aria-label={`About ${bot.name}`}>
      <div className="dtabs" role="tablist">
        {TABS.map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{label}</button>
        ))}
        <span className="grow" />
        <button className="btn ghost iconbtn" aria-label="Close details" onClick={onClose}><Icon name="x" /></button>
      </div>
      {tab === 'details' ? <About bot={bot} subscribe={subscribe} notify={notify} onChanged={onChanged} onEdit={onEdit} onConnectors={onConnectors} onSkills={onSkills} />
        : tab === 'library' ? <Library bot={bot} />
          : tab === 'browser' ? <LiveBrowser bot={bot} available={hasBrowser} notify={notify} />
            : <Terminal bot={bot} subscribe={subscribe} notify={notify} onChanged={onChanged} />}
    </aside>
  );
}

function About({ bot, subscribe, notify, onChanged, onEdit, onConnectors, onSkills }: { bot: Bot; subscribe: Subscribe; notify: Notify; onChanged: () => void; onEdit: () => void; onConnectors: () => void; onSkills: () => void }) {
  const [routinesList, setRoutines] = useState<Routine[]>([]);
  const [open, setOpen] = useState<Routine | null>(null);
  const [edit, setEdit] = useState<Partial<Routine> | null>(null);
  const [memory, setMemory] = useState<string | null>(null);
  const [memOpen, setMemOpen] = useState(false);
  const load = useCallback(() => { api.routines(bot.id).then((r) => setRoutines(r.routines || [])).catch(() => {}); }, [bot.id]);
  useEffect(load, [load]);
  useEffect(() => { setMemory(null); api.memory(bot.id).then((r) => setMemory(r.text)).catch(() => setMemory('')); }, [bot.id, memOpen]);
  useEffect(() => subscribe((ev) => { if ('bot' in ev && ev.bot === bot.id && ev.type === 'state' && ev.status === 'idle') load(); }), [subscribe, bot.id, load]);
  const working = bot.state.status === 'working' || bot.state.status === 'queued';
  const toggle = async (r: Routine) => { try { await api.saveRoutine(bot.id, { ...r, enabled: !r.enabled }); load(); } catch (e: any) { notify(e.message, true); } };
  const { prefs, set } = usePrefs();
  const muted = prefs.muted.includes(bot.id);
  const memLines = (memory || '').split('\n').map((l) => l.replace(/^[-*#\s]+/, '').trim()).filter(Boolean);

  return (
    <div className="dbody">
      <div className="card who">
        <Avatar bot={bot} size="xl" status={bot.state.status} title={doing(bot)} />
        <b>{bot.name}</b>
        <small>{bot.role || 'Assistant'}</small>
        <span className={`doing ${working ? 'working' : bot.state.status === 'waiting' ? 'waiting' : ''}`}>{doing(bot)}</span>
      </div>

      <section>
        <div className="dhead"><span>Routines</span><button className="btn ghost iconbtn sm" aria-label="New routine" title="New routine" onClick={() => setEdit({ ...BLANK })}><Icon name="plus" /></button></div>
        {routinesList.length === 0 ? <p className="hint">Nothing on a schedule yet. Add one: every morning, every few hours, on chosen days, or when a file lands in a folder.</p> : (
          <ul className="routinelist">
            {routinesList.map((r) => (
              <li key={r.id}>
                <button className="rname" onClick={() => setOpen(r)}><b>{r.title}</b><small>{r.enabled ? r.when : 'Paused'}</small></button>
                <button className={`switch ${r.enabled ? 'on' : ''}`} role="switch" aria-checked={r.enabled} aria-label={`${r.title} enabled`} onClick={() => toggle(r)} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <BotSkills bot={bot} notify={notify} onManage={onSkills} />

      <BotConnectors bot={bot} notify={notify} onManage={onConnectors} />

      <Allowed bot={bot} notify={notify} />

      <section>
        <div className="dhead"><span>Memory</span><button className="linkbtn" onClick={() => setMemOpen(true)}>Edit</button></div>
        {memory === null ? null : memLines.length ? <ul className="memlist">{memLines.slice(0, 4).map((l, i) => <li key={i}>{l}</li>)}</ul>
          : <p className="hint">Nothing yet. Tell {bot.name} something worth remembering.</p>}
      </section>

      <section>
        <div className="dhead"><span>Bot</span><button className="linkbtn" onClick={onEdit}>Edit</button></div>
        <dl className="facts">
          <dt>Model</dt><dd>{bot.provider === 'free' ? 'Mtrini free model' : `${bot.provider}${bot.model ? ` · ${bot.model}` : ''}`}{bot.provider === 'free' ? <span className="free">Free</span> : null}</dd>
          <dt>Effort</dt><dd>{EFFORTS.find((e) => e[0] === (bot.effort || 'off'))?.[1] || bot.effort}</dd>
          <dt>Folder</dt><dd className="mono" title={bot.folder}>{bot.folder}</dd>
        </dl>
        <div className="setting slim"><div className="grow"><b>Can ask other bots</b><small>{bot.crew === false ? `${bot.name} works alone.` : `${bot.name} can hand a question to another bot and use its answer.`}</small></div>
          <button className={`switch ${bot.crew === false ? '' : 'on'}`} role="switch" aria-checked={bot.crew !== false} aria-label={`${bot.name} can ask other bots`}
            onClick={() => api.update(bot.id, { crew: bot.crew === false }).then(onChanged).catch((e) => notify(e.message, true))} /></div>
        <div className="setting slim"><div className="grow"><b>Notifications</b><small>{muted ? 'Muted: reports still reach the inbox.' : 'As in Settings.'}</small></div>
          <button className={`switch ${muted ? '' : 'on'}`} role="switch" aria-checked={!muted} aria-label={`Notifications from ${bot.name}`}
            onClick={() => set({ muted: muted ? prefs.muted.filter((x) => x !== bot.id) : [...prefs.muted, bot.id] })} /></div>
      </section>

      {open ? <RoutineSheet bot={bot} r={routinesList.find((x) => x.id === open.id) || open} notify={notify} onClose={() => setOpen(null)}
        onEdit={(r) => { setOpen(null); setEdit({ ...r }); }} onChanged={() => { load(); onChanged(); }} /> : null}
      {edit ? <RoutineEditor bot={bot} value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); onChanged(); }} /> : null}
      {memOpen ? <MemoryDialog bot={bot} notify={notify} onClose={() => setMemOpen(false)} /> : null}
    </div>
  );
}

function RoutineSheet({ bot, r, notify, onClose, onEdit, onChanged }: {
  bot: Bot; r: Routine; notify: Notify; onClose: () => void; onEdit: (r: Routine) => void; onChanged: () => void;
}) {
  const [testing, setTesting] = useState(false);
  const toggle = async () => { try { await api.saveRoutine(bot.id, { ...r, enabled: !r.enabled }); onChanged(); } catch (e: any) { notify(e.message, true); } };
  const test = async () => {
    setTesting(true);
    try { await api.runRoutine(bot.id, r.id); notify(`${bot.name} started "${r.title}". The result lands in the inbox.`); } catch (e: any) { notify(e.message, true); }
    setTesting(false);
  };
  const remove = async () => { await api.removeRoutine(bot.id, r.id).catch(() => {}); onChanged(); onClose(); };
  return (
    <Dialog title={r.title} onClose={onClose}>
      <div className="field"><span className="label">Instruction</span><pre className="instr">{r.prompt}</pre></div>
      <div className="field"><span className="label">When to run</span>
        <div>{r.enabled ? r.when : 'Paused'}{r.enabled && r.nextRun ? <span className="hint"> · next {until(r.nextRun)}</span> : null}</div>
        {r.lastRun ? <small>Last ran {ago(r.lastRun)}{r.lastResult ? `: ${r.lastResult}` : ''}</small> : null}</div>
      <div className="foot">
        <button className="btn danger" style={{ marginRight: 'auto' }} onClick={remove}><Icon name="trash" />Delete routine</button>
        <button className="btn" onClick={toggle}>{r.enabled ? 'Pause' : 'Resume'}</button>
        <button className="btn" disabled={testing} onClick={test}>{testing ? 'Running…' : 'Test'}</button>
        <button className="btn primary" onClick={() => onEdit(r)}>Edit</button>
      </div>
    </Dialog>
  );
}

const BLANK: Partial<Routine> = { title: '', prompt: '', kind: 'daily', time: '09:00', minutes: 60, days: [0, 1, 2, 3, 4], enabled: true };

function RoutineEditor({ bot, value, onClose, onSaved }: { bot: Bot; value: Partial<Routine>; onClose: () => void; onSaved: () => void }) {
  const [edit, setEdit] = useState(value);
  const [err, setErr] = useState('');
  const [common, setCommon] = useState<{ name: string; path: string }[]>([]);
  useEffect(() => { if (edit.kind === 'folder' && !common.length) api.folders().then((r) => setCommon(r.folders)).catch(() => {}); }, [edit.kind]);  // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => { try { await api.saveRoutine(bot.id, edit); onSaved(); } catch (e: any) { setErr(e.message); } };
  const folder = edit.kind === 'folder';
  return (
    <Dialog title={edit.id ? 'Edit routine' : 'New routine'} intro={folder
      ? `${bot.name} gets each new file as a copy in its folder, and reports to your inbox. It watches while this computer is on.`
      : `What should ${bot.name} do, and when? It runs while this computer is on, and reports to your inbox.`} onClose={onClose}>
      <div className="field"><label htmlFor="r-title">Name</label>
        <input id="r-title" value={edit.title || ''} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder={folder ? 'File my invoices' : 'Morning briefing'} /></div>
      <div className="field"><label htmlFor="r-prompt">Instruction</label>
        <textarea id="r-prompt" value={edit.prompt || ''} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })}
          placeholder={folder ? 'Read each new invoice and add its date, sender and total to invoices.csv.' : 'Search the web for news on my topics and report only what is new.'} /></div>
      <div className="row">
        <div className="field"><label htmlFor="r-kind">When to run</label>
          <select id="r-kind" value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value as Routine['kind'] })}>
            <option value="daily">Every day</option><option value="weekly">On chosen days</option><option value="interval">Every few minutes or hours</option>
            <option value="folder">When a file lands in a folder</option>
          </select></div>
        {folder
          ? <div className="field"><label htmlFor="r-pattern">Only files like</label>
            <input id="r-pattern" value={edit.pattern || ''} onChange={(e) => setEdit({ ...edit, pattern: e.target.value })} placeholder="*.pdf (or leave empty for all)" /></div>
          : edit.kind === 'interval'
          ? <div className="field"><label htmlFor="r-min">Every (minutes)</label>
            <input id="r-min" type="number" min={5} value={edit.minutes ?? 60} onChange={(e) => setEdit({ ...edit, minutes: Number(e.target.value) })} /></div>
          : <div className="field"><label htmlFor="r-time">At</label>
            <input id="r-time" type="time" value={edit.time || '09:00'} onChange={(e) => setEdit({ ...edit, time: e.target.value })} /></div>}
      </div>
      {folder ? (
        <div className="field"><label htmlFor="r-folder">Folder to watch</label>
          <input id="r-folder" value={edit.folder || ''} onChange={(e) => setEdit({ ...edit, folder: e.target.value })} placeholder="C:\Users\you\Downloads" spellCheck={false} />
          {common.length ? <div className="chips" role="group" aria-label="Common folders">{common.map((c) => (
            <button key={c.path} type="button" className={edit.folder === c.path ? 'on' : ''} aria-pressed={edit.folder === c.path} onClick={() => setEdit({ ...edit, folder: c.path })}>{c.name}</button>
          ))}</div> : null}
          <small>Files already there are left alone. Each new one starts the routine once.</small></div>
      ) : null}
      {edit.kind === 'weekly' ? (
        <div className="field"><span className="label">Days</span>
          <div className="days">{DAYS.map((d, i) => {
            const on = (edit.days || []).includes(i);
            return <button key={d} type="button" className={on ? 'on' : ''} aria-pressed={on}
              onClick={() => setEdit({ ...edit, days: on ? (edit.days || []).filter((x) => x !== i) : [...(edit.days || []), i] })}>{d}</button>;
          })}</div></div>
      ) : null}
      {err ? <div className="err" role="alert">{err}</div> : null}
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save routine</button></div>
    </Dialog>
  );
}

function MemoryDialog({ bot, notify, onClose }: { bot: Bot; notify: Notify; onClose: () => void }) {
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  useEffect(() => { api.memory(bot.id).then((r) => { setText(r.text); setSaved(r.text); }).catch(() => {}); }, [bot.id]);
  const save = async () => { try { await api.saveMemory(bot.id, text); notify('Memory saved'); onClose(); } catch (e: any) { notify(e.message, true); } };
  return (
    <Dialog title="Memory" className="wide" intro={`What ${bot.name} keeps between conversations. A plain text file: read it, fix it, or delete lines. Secrets are refused.`} onClose={onClose}>
      <textarea className="memory" aria-label={`${bot.name}'s memory`} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={`Nothing yet. Tell ${bot.name} something worth remembering, or write it here.`} />
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={text === saved} onClick={save}>Save memory</button></div>
    </Dialog>
  );
}

type FileRow = { path: string; size: number; modified: number };
const KIND: Record<string, string[]> = { Pages: ['md', 'html', 'txt'], Data: ['json', 'csv', 'tsv', 'xlsx'], Media: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp3', 'mp4', 'pdf'] };

function Library({ bot }: { bot: Bot }) {
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [filter, setFilter] = useState('All');
  const [open, setOpen] = useState<{ path: string; text: string; binary?: boolean } | null>(null);
  useEffect(() => { setFiles(null); api.files(bot.id).then((r) => setFiles(r.files)).catch(() => setFiles([])); }, [bot.id]);
  if (files === null) return <div className="dbody" />;
  const ext = (p: string) => (p.split('.').pop() || '').toLowerCase();
  const shown = [...files].filter((f) => filter === 'All' || (KIND[filter] || []).includes(ext(f.path))).sort((a, b) => b.modified - a.modified);
  const now = Date.now() / 1000;
  const groups: [string, FileRow[]][] = [
    ['Today', shown.filter((f) => now - f.modified < 86400)],
    ['This week', shown.filter((f) => now - f.modified >= 86400 && now - f.modified < 7 * 86400)],
    ['Older', shown.filter((f) => now - f.modified >= 7 * 86400)],
  ];
  return (
    <div className="dbody">
      <div className="chips" role="group" aria-label="Show">
        {['All', 'Pages', 'Data', 'Media'].map((k) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{k}</button>)}
      </div>
      {files.length === 0 ? <p className="hint">Nothing in {bot.name}'s folder yet. Notes, drafts and results it writes show up here.</p> : null}
      {groups.filter(([, g]) => g.length).map(([name, g]) => (
        <section key={name}>
          <div className="dhead"><span>{name}</span></div>
          {g.map((f) => (
            <button key={f.path} className="filerow" onClick={() => api.file(bot.id, f.path).then(setOpen).catch(() => {})}>
              <Icon name="file" /><span><b>{f.path}</b><small>{f.size < 1024 ? `${f.size} B` : `${Math.round(f.size / 1024)} KB`} · {ago(f.modified)}</small></span>
            </button>
          ))}
        </section>
      ))}
      <p className="hint mono" title={bot.folder}>{bot.folder}</p>
      {open ? (
        <Dialog title={open.path} className="wide" onClose={() => setOpen(null)}>
          {open.binary ? <p className="hint">This file is not text. Open it from {bot.folder}</p> : <pre className="file">{open.text}</pre>}
        </Dialog>
      ) : null}
    </div>
  );
}

// What a bot may do without asking, because you said "Always allow". Each rule can be taken back.
const ruleLabel = (r: string) => {
  const [tool, rest] = r.split(/:(.*)/s);
  if (tool === 'execute_command') return rest ? `Run "${rest}"` : 'Run any program';
  const mcp = tool.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return `${mcp[1]}: ${mcp[2].replace(/_/g, ' ')}`;
  const t = tool.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
function Allowed({ bot, notify }: { bot: Bot; notify: Notify }) {
  const [rules, setRules] = useState<string[] | null>(null);
  useEffect(() => { setRules(null); api.rules(bot.id).then((r) => setRules(r.rules)).catch(() => setRules([])); }, [bot.id, bot.state.status]);
  const remove = async (rule: string) => {
    try { setRules((await api.removeRule(bot.id, rule)).rules); notify(rule === '*' ? `${bot.name} asks again for everything` : `${bot.name} will ask again`); }
    catch (e: any) { notify(e.message, true); }
  };
  if (!rules) return null;
  return (
    <section>
      <div className="dhead"><span>Allowed without asking</span>{rules.length > 1 ? <button className="linkbtn" onClick={() => remove('*')}>Remove all</button> : null}</div>
      {rules.length === 0 ? <p className="hint">Nothing. {bot.name} asks before every action that matters.</p> : (
        <ul className="rulelist">
          {rules.map((r) => (
            <li key={r}><Icon name="shield" /><span className="grow" title={r}>{ruleLabel(r)}</span>
              <button className="btn ghost iconbtn sm" aria-label={`Stop allowing ${ruleLabel(r)}`} title="Ask again" onClick={() => remove(r)}><Icon name="x" /></button></li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EditBot({ bot, notify, onClose, onSaved }: { bot: Bot; notify: Notify; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: bot.name, role: bot.role, instructions: bot.instructions, provider: bot.provider, model: bot.model, color: bot.color, mascot: shapeKey(bot.mascot), effort: bot.effort || 'off' });
  const dirty = (Object.keys(form) as (keyof typeof form)[]).some((k) => form[k] !== (bot as any)[k]);
  const save = async () => { try { await api.update(bot.id, form); notify('Saved'); onSaved(); } catch (e: any) { notify(e.message, true); } };
  return (
    <Dialog title="Edit bot" onClose={onClose}>
      <FacePicker name={form.name} mascot={form.mascot} color={form.color} onChange={(mascot, color) => setForm({ ...form, mascot, color })} />
      <div className="row">
        <div className="field"><label htmlFor="s-name">Name</label><input id="s-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="s-role">Role</label><input id="s-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="Researcher" /></div>
      </div>
      <div className="field"><label htmlFor="s-instr">Standing instructions</label>
        <textarea id="s-instr" value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} placeholder="What this bot is for, and how you like things done." />
        <small>Changes apply from the next new conversation.</small></div>
      <ModelPicker provider={form.provider} model={form.model} onChange={(provider, model) => setForm((f) => ({ ...f, provider, model }))} />
      <div className="field"><span className="label">Effort</span>
        <div className="seg" role="radiogroup" aria-label="Effort">
          {EFFORTS.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={form.effort === v} className={form.effort === v ? 'on' : ''} onClick={() => setForm({ ...form, effort: v })}>{l}</button>)}
        </div>
        <small>{EFFORTS.find((e) => e[0] === form.effort)?.[2]}. More effort takes longer{form.provider === 'free' ? ' and uses more of the free allowance' : ''}.</small></div>
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!dirty} onClick={save}>Save changes</button></div>
    </Dialog>
  );
}

export const COLORS = ['#4f8df7', '#f0892b', '#14b8a6', '#e5484d', '#ec4899', '#8b5cf6', '#f5a524', '#8d5a3c'];

// The face of a bot: a big preview, then its shape and colour.
export function FacePicker({ name, mascot, color, onChange }: { name: string; mascot: string; color: string; onChange: (mascot: string, color: string) => void }) {
  return (
    <div className="face">
      <Avatar bot={{ name, color, mascot }} size="xl" status="idle" />
      <div className="grow">
        <div className="shapes" role="group" aria-label="Shape">
          {MASCOT_NAMES.map((m) => (
            <button key={m} type="button" className={m === mascot ? 'on' : ''} aria-pressed={m === mascot} aria-label={SHAPES[m].label} title={SHAPES[m].label} onClick={() => onChange(m, color)}>
              <Avatar bot={{ name: m, color, mascot: m }} />
            </button>
          ))}
        </div>
        <div className="swatches" role="group" aria-label="Colour">
          {COLORS.map((c) => <button key={c} type="button" className={c === color ? 'on' : ''} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={c === color} onClick={() => onChange(mascot, c)} />)}
        </div>
      </div>
    </div>
  );
}

export function ModelPicker({ provider, model, onChange }: { provider: string; model: string; onChange: (provider: string, model: string) => void }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => { api.providers().then((r) => setProviders(r.providers.filter((p) => p.configured && (p.kind || 'chat') === 'chat'))).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    setModels([]);
    api.models(provider).then((r) => { if (alive) setModels(r.models); }).catch(() => {});
    return () => { alive = false; };
  }, [provider]);
  useEffect(() => { if (models.length && !models.some((m) => m.id === model)) onChange(provider, models[0].id); }, [models]);  // eslint-disable-line react-hooks/exhaustive-deps
  const known = providers.some((p) => p.id === provider) ? providers : [{ id: provider, configured: true } as Provider, ...providers];
  return (
    <div className="row">
      <div className="field"><label htmlFor="m-provider">Model from</label>
        <select id="m-provider" value={provider} onChange={(e) => onChange(e.target.value, '')}>
          {known.map((p) => <option key={p.id} value={p.id}>{p.id === 'free' ? 'Mtrini free model' : p.label || p.name || p.id}</option>)}
        </select>
        <small>{provider === 'free' ? 'Free, no key. One request at a time and a daily allowance, so bots take turns.'
          : known.find((p) => p.id === provider)?.agentCli ? 'This program runs its own agent in the bot\'s folder, by its own permission settings. Mtrini\'s approvals and the bot\'s browser do not apply.'
          : 'More models: install OpenCode for its free ones, or set up a key in Mtrini Workspace (the two apps share them).'}</small></div>
      <div className="field"><label htmlFor="m-model">Model</label>
        <select id="m-model" value={model} onChange={(e) => onChange(provider, e.target.value)} disabled={models.length === 0}>
          {models.length === 0 ? <option value={model}>{model || 'Default'}</option> : models.map((m) => <option key={m.id} value={m.id}>{m.label || m.id}</option>)}
        </select></div>
    </div>
  );
}
