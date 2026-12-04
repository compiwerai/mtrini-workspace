import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Bot, type InboxItem, type Template } from './api';
import { Avatar, Icon } from './parts';
import { PixelField } from './PixelField';

type Notify = (text: string, bad?: boolean) => void;
const PALETTE = ['#4f8df7', '#f0892b', '#14b8a6', '#e5484d', '#ec4899', '#8b5cf6', '#f5a524', '#8d5a3c'];

// One tap: the prompt goes to the bot that does that job. `send: false` fills the box so you finish the sentence.
export const QUICK: { label: string; job: string; text: string; send: boolean }[] = [
  { label: "Today's AI news", job: 'research', text: "Search the web for today's AI news and give me 3 stories with links.", send: true },
  { label: 'Plan my day', job: 'chief', text: 'Help me plan my day. Ask me what is on it, then give me my three priorities.', send: true },
  { label: 'Draft a post', job: 'writer', text: 'Draft a short post about ', send: false },
  { label: 'Watch a page', job: 'watch', text: 'Watch this page and tell me when it changes: ', send: false },
  { label: 'News digest', job: 'news', text: 'Give me a digest of the top 5 tech stories today, one line each, with links.', send: true },
];

const firstSentence = (s: string) => (s || '').split(/(?<=[.!?])\s/)[0];
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
export function matches(q: string, ...fields: string[]): boolean {
  const words = norm(q).split(/\s+/).filter(Boolean);
  const hay = norm(fields.join(' '));
  return words.every((w) => hay.includes(w));
}

/** "@quill write a post" → the bot called Quill, and the rest of the text. */
export function mention(text: string, bots: Bot[]): { bot?: Bot; rest: string } {
  const m = /^@(\S+)\s*([\s\S]*)$/.exec(text.trim());
  if (!m) return { rest: text };
  const name = norm(m[1]);
  const bot = bots.find((b) => norm(b.name.replace(/\s+/g, '')) === name) || bots.find((b) => norm(b.name).startsWith(name));
  return bot ? { bot, rest: m[2] } : { rest: text };
}

const byJob = (bots: Bot[], templates: Template[], job: string) => {
  const t = templates.find((x) => x.key === job);
  return t ? bots.find((b) => b.name === t.name) : undefined;
};

export function Home({ bots, items, loaded, openBot, notify, onImport, onCreated, searchRef }: {
  bots: Bot[]; items: InboxItem[]; loaded: boolean; openBot: (id: string) => void; notify: Notify;
  onImport: () => void; onCreated: (b: Bot) => void; searchRef: React.RefObject<HTMLInputElement>;
}) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const ask = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { api.templates().then((r) => setTemplates(r.templates)).catch(() => {}); }, []);
  useEffect(() => { if (!bots.some((b) => b.id === to) && bots.length) setTo(bots[0].id); }, [bots, to]);

  const picked = mention(text, bots);
  const target = picked.bot || bots.find((b) => b.id === to);
  const last = useMemo(() => {
    const out: Record<string, InboxItem> = {};
    for (const i of items) if (!out[i.bot] && i.kind !== 'approval') out[i.bot] = i;  // items come newest first
    return out;
  }, [items]);
  const mine = bots.filter((b) => !query || matches(query, b.name, b.role, b.instructions));
  const have = new Set(bots.map((b) => b.name.toLowerCase()));
  const gallery = templates.filter((t) => t.key !== 'blank' && !have.has(t.name.toLowerCase()) && (!query || matches(query, t.name, t.role, t.instructions)));

  const send = async (bot: Bot | undefined, value: string) => {
    const t = value.trim();
    if (!bot) { notify('Add a bot first.', true); return; }
    if (!t) { ask.current?.focus(); return; }
    if (bot.paused) { notify(`${bot.name} is paused. Resume it first.`, true); return; }
    try { await api.send(bot.id, t); setText(''); openBot(bot.id); } catch (e: any) { notify(e.message, true); }
  };
  const quick = (q: (typeof QUICK)[number]) => {
    const bot = byJob(bots, templates, q.job) || target;
    if (bot) setTo(bot.id);
    if (q.send) { send(bot, q.text); return; }
    setText(q.text);
    window.setTimeout(() => { const el = ask.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };
  const add = async (t: Template) => {
    setBusy(t.key);
    try { onCreated(await api.create({ template: t.key, provider: 'free' })); } catch (e: any) { notify(e.message, true); }
    setBusy('');
  };

  return (
    <>
      <header className="head">
        <div className="grow"><h1>Home</h1></div>
        <div className="find">
          <Icon name="search" />
          <input ref={searchRef} type="search" value={query} placeholder="Search bots" aria-label="Search bots"
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); if (e.key === 'Enter' && mine[0]) openBot(mine[0].id); }} />
          <kbd>Ctrl K</kbd>
        </div>
      </header>
      <div className="pane homepane">
        <PixelField />
        <div className="home">
          {loaded && bots.length === 0 ? (
            <div className="hometitle">
              <h2>Bots that keep working, and ask before they act</h2>
              <p>Each bot has a job, a folder and a memory of its own. Add one below, free, no key needed.</p>
            </div>
          ) : (
            <div className="askbox">
              <div className="to">
                {target ? <Avatar bot={target} size="md" /> : null}
                <select aria-label="Send to" value={target?.id || ''} onChange={(e) => { setTo(e.target.value); if (picked.bot) setText(picked.rest); }}>
                  {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <textarea ref={ask} rows={2} value={text} aria-label="Ask a bot"
                placeholder={target ? `Ask ${target.name} anything. Type @ to pick another bot.` : 'Ask a bot anything'}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(target, picked.rest); } }} />
              <button className="btn primary iconbtn send" aria-label="Send" disabled={!picked.rest.trim() || !target} onClick={() => send(target, picked.rest)}><Icon name="send" /></button>
            </div>
          )}
          {bots.length ? (
            <div className="quick" role="group" aria-label="Quick prompts">
              {QUICK.map((q) => <button key={q.label} onClick={() => quick(q)}>{q.label}</button>)}
            </div>
          ) : null}

          {bots.length ? (
            <section>
              <div className="sechead"><h3>Your bots</h3><span>{query ? `${mine.length} found` : `${bots.length}`}</span></div>
              {mine.length === 0 ? <p className="blank">No bot matches "{query}".</p> : null}
              <div className="grid">
                {mine.map((b) => {
                  const working = b.state.status === 'working' || b.state.status === 'queued';
                  const note = b.waiting ? 'Waiting for your answer' : working ? (b.state.label || 'Working') : b.paused ? 'Paused'
                    : last[b.id] ? last[b.id].title : firstSentence(b.instructions) || 'Ready when you are.';
                  return (
                    <button key={b.id} className="botcard" onClick={() => openBot(b.id)}>
                      <Avatar bot={b} size="md" status={b.state.status} />
                      <span className="t"><b>{b.name}</b><small>{b.role || 'Assistant'}</small></span>
                      {b.unread ? <span className="count" aria-label={`${b.unread} unread`}>{b.unread}</span> : null}
                      <span className={`line ${working ? 'working' : b.waiting ? 'waiting' : ''}`}>{note}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {gallery.length || !query ? (
            <section>
              <div className="sechead"><h3>{bots.length ? 'Add a ready-made bot' : 'Pick your first bot'}</h3>
                <button className="linkbtn" onClick={onImport}>Add from a recipe</button></div>
              <div className="grid">
                {gallery.map((t, i) => (
                  <div key={t.key} className="botcard tpl">
                    <Avatar bot={{ name: t.name, color: PALETTE[i % PALETTE.length], mascot: t.mascot }} size="md" />
                    <span className="t"><b>{t.name}</b><small>{t.role}</small></span>
                    <span className="line">{firstSentence(t.instructions)}</span>
                    <button className="btn" disabled={busy === t.key} aria-label={`Add ${t.name}`} onClick={() => add(t)}><Icon name="plus" />Add</button>
                  </div>
                ))}
              </div>
              {gallery.length === 0 ? <p className="blank">You have every ready-made bot. Make your own with the + in the sidebar.</p> : null}
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
