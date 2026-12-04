import React, { useCallback, useEffect, useState } from 'react';
import { api, type Bot, type FoundSkill, type Skill, type Skills } from './api';
import { Dialog, Icon, Menu } from './parts';

type Notify = (t: string, bad?: boolean) => void;
const onFor = (s: Skill, bid: string) => s.bots === 'all' || s.bots.includes(bid);
const who = (s: Skill, bots: Bot[]) => (s.bots === 'all' ? 'All bots'
  : s.bots.length === 0 ? 'No bot yet' : bots.filter((b) => s.bots.includes(b.id)).map((b) => b.name).join(', '));
const from = (s: Skill) => (s.source === 'starter' ? 'Starter' : s.source === 'yours' ? 'Yours' : s.source);

export function useSkills() {
  const [data, setData] = useState<Skills | null>(null);
  const load = useCallback(() => api.skills().then((r) => setData({ skills: r?.skills || [], starters: r?.starters || [], community: r?.community || [] }))
    .catch(() => setData({ skills: [], starters: [], community: [] })), []);
  useEffect(() => { load(); }, [load]);
  return { data, setData, load };
}

// Settings → Skills: what your bots know how to do. Starters, community skills from GitHub, any link, or your own.
export function SkillsPane({ bots, notify }: { bots: Bot[]; notify: Notify }) {
  const { data, setData } = useSkills();
  const [browse, setBrowse] = useState<{ url: string; title: string } | null>(null);
  const [link, setLink] = useState('');
  const [writing, setWriting] = useState<{ name: string; description: string; body: string } | null>(null);
  const [viewing, setViewing] = useState<{ name: string; description: string; body: string } | null>(null);
  if (!data) return null;
  const run = async (p: Promise<Skills>, done?: string) => { try { setData(await p); if (done) notify(done); } catch (e: any) { notify(e.message, true); } };
  const groups = data.starters.reduce<Record<string, typeof data.starters>>((g, s) => ({ ...g, [s.category]: [...(g[s.category] || []), s] }), {});
  const edit = async (name: string) => { try { const s = await api.skill(name); setWriting(s); } catch (e: any) { notify(e.message, true); } };
  const view = async (name: string) => { try { setViewing(await api.skill(name)); } catch (e: any) { notify(e.message, true); } };
  return (
    <>
      <p className="lead">A skill is a page of instructions for one kind of job. Your bots read the right one when it fits, or you call it with /name. Same format as Claude Code skills.</p>
      <h3>Your skills</h3>
      {data.skills.length === 0 ? <p className="hint">None yet. Add a starter below, or one from the community.</p> : null}
      {data.skills.map((s) => (
        <div key={s.name} className="setting conn">
          <span className="cicon" aria-hidden="true"><Icon name="skill" /></span>
          <div className="grow"><b>/{s.name}</b><small>{s.description}</small><small>{from(s)} · {who(s, bots)}</small></div>
          <Menu label={`More for ${s.name}`} items={[
            { label: 'Read it', icon: 'file', onClick: () => view(s.name) },
            ...(s.source === 'yours' ? [{ label: 'Edit', icon: 'edit', onClick: () => edit(s.name) }] : []),
            { label: 'Remove', icon: 'trash', danger: true, onClick: () => run(api.removeSkill(s.name), `/${s.name} removed.`) },
          ]} />
          <button className={`switch ${s.enabled ? 'on' : ''}`} role="switch" aria-checked={s.enabled} aria-label={`/${s.name} on`}
            onClick={() => run(api.updateSkill(s.name, { enabled: !s.enabled }))} />
        </div>
      ))}
      <div className="bar"><button className="btn" onClick={() => setWriting({ name: '', description: '', body: '' })}><Icon name="plus" />Write a skill</button></div>

      <h3>Starters</h3>
      {Object.entries(groups).map(([cat, list]) => (
        <details key={cat} className="skillgroup" open={cat !== 'For code'}>
          <summary>{cat} <small>{list.length}</small></summary>
          <div className="catalog">
            {list.map((s) => (
              <div key={s.name} className="preset">
                <span className="cicon" aria-hidden="true"><Icon name="skill" /></span>
                <div className="grow"><b>/{s.name}</b><small>{s.description}</small></div>
                <button className="btn" disabled={s.installed} aria-label={`Add ${s.name}`} onClick={() => run(api.addSkill({ starter: s.name }), `/${s.name} added for all bots.`)}>{s.installed ? 'Added' : 'Add'}</button>
              </div>
            ))}
          </div>
        </details>
      ))}

      <h3>Community</h3>
      <div className="catalog">
        {data.community.map((c) => (
          <div key={c.repo} className="preset">
            <span className="cicon" aria-hidden="true"><Icon name="people" /></span>
            <div className="grow"><b>{c.title}</b><small>{c.blurb}</small><small className="mono">github.com/{c.repo}</small></div>
            <button className="btn" onClick={() => setBrowse({ url: c.repo, title: c.title })}>Browse</button>
          </div>
        ))}
      </div>
      <div className="linkrow">
        <label htmlFor="sk-link" className="sr-only">GitHub link</label>
        <input id="sk-link" value={link} placeholder="Any GitHub link: github.com/owner/repo or a SKILL.md" onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && link.trim()) setBrowse({ url: link.trim(), title: link.trim() }); }} />
        <button className="btn" disabled={!link.trim()} onClick={() => setBrowse({ url: link.trim(), title: link.trim() })}>Find skills</button>
      </div>
      <p className="hint">Only the text of each SKILL.md is fetched. Scripts in a skill folder are never downloaded or run.</p>

      {browse ? <Browse {...browse} onClose={() => setBrowse(null)} onAdded={(r, names) => { setData(r); setBrowse(null); setLink(''); notify(`Added ${names.map((n) => `/${n}`).join(', ')} for all bots.`); }} /> : null}
      {writing ? <WriteSkill start={writing} onClose={() => setWriting(null)} onSaved={(r, name) => { setData(r); setWriting(null); notify(`/${name} saved.`); }} /> : null}
      {viewing ? (
        <Dialog title={`/${viewing.name}`} intro={viewing.description} onClose={() => setViewing(null)} className="skillview">
          <pre className="skillbody">{viewing.body}</pre>
          <div className="foot"><button className="btn primary" onClick={() => setViewing(null)}>Done</button></div>
        </Dialog>
      ) : null}
    </>
  );
}

function Browse({ url, title, onClose, onAdded }: { url: string; title: string; onClose: () => void; onAdded: (r: Skills, names: string[]) => void }) {
  const [found, setFound] = useState<FoundSkill[] | null>(null);
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  useEffect(() => {
    api.findSkills(url).then((r) => setFound(r.skills)).catch((e: any) => setErr(e.message));
  }, [url]);
  const flip = (n: string) => setPicked((p) => { const s = new Set(p); if (s.has(n)) s.delete(n); else s.add(n); return s; });
  const add = async () => {
    setBusy(true); setErr('');
    try { const r = await api.installSkills(url, [...picked]); onAdded(r, r.added); } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  const shown = (found || []).filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog title={title} intro="Pick the skills to add. They go to all your bots; you can switch each one off per bot." onClose={onClose} className="browse">
      {!found && !err ? <p className="hint" role="status"><span className="spinner" aria-hidden="true" /> Reading the skills on GitHub…</p> : null}
      {err ? <div className="err" role="alert">{err}</div> : null}
      {found ? (
        <>
          {found.length > 8 ? <input className="filter" aria-label="Filter skills" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
          <ul className="picklist">
            {shown.map((s) => (
              <li key={s.path}>
                <label className={!s.ok || s.installed ? 'off' : ''}>
                  <input type="checkbox" disabled={!s.ok || s.installed} checked={picked.has(s.name)} onChange={() => flip(s.name)} />
                  <span><b>/{s.name}</b><small>{s.installed ? 'Already added' : s.ok ? s.description : s.reason}</small></span>
                </label>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!picked.size || busy} onClick={add}>{picked.size ? `Add ${picked.size}` : 'Add'}</button></div>
    </Dialog>
  );
}

function WriteSkill({ start, onClose, onSaved }: { start: { name: string; description: string; body: string }; onClose: () => void; onSaved: (r: Skills, name: string) => void }) {
  const [f, setF] = useState(start);
  const [err, setErr] = useState('');
  const save = async () => {
    setErr('');
    try { const r = await api.addSkill(f); const name = f.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, ''); onSaved(r, name); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <Dialog title={start.name ? `Edit /${start.name}` : 'Write a skill'} intro="Say when to use it and the steps to follow. Short and plain works best." onClose={onClose}>
      <div className="field"><label htmlFor="sk-name">Name</label><input id="sk-name" value={f.name} disabled={!!start.name} placeholder="weekly-report" onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      <div className="field"><label htmlFor="sk-desc">When to use it</label><input id="sk-desc" value={f.description} placeholder="Write the Friday report for the team" onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      <div className="field"><label htmlFor="sk-body">Instructions</label><textarea id="sk-body" rows={9} value={f.body} placeholder={'1. Read my notes for this week.\n2. …'} onChange={(e) => setF({ ...f, body: e.target.value })} /></div>
      {err ? <div className="err" role="alert">{err}</div> : null}
      <div className="foot"><button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!f.name.trim() || !f.description.trim() || !f.body.trim()} onClick={save}>Save</button></div>
    </Dialog>
  );
}

// In a bot's details: its skills, each switched on or off for this bot.
export function BotSkills({ bot, notify, onManage }: { bot: Bot; notify: Notify; onManage: () => void }) {
  const { data, setData } = useSkills();
  if (!data) return null;
  const list = data.skills.filter((s) => s.enabled);
  const flip = async (s: Skill) => { try { setData(await api.updateSkill(s.name, { bot: bot.id, on: !onFor(s, bot.id) })); } catch (e: any) { notify(e.message, true); } };
  return (
    <section>
      <div className="dhead"><span>Skills</span><button className="linkbtn" onClick={onManage}>{list.length ? 'Manage' : 'Add some'}</button></div>
      {list.length === 0 ? <p className="hint">Teach {bot.name} a job once: research, a daily brief, watching a page.</p> : (
        <ul className="routinelist">
          {list.map((s) => (
            <li key={s.name}>
              <span className="cicon" aria-hidden="true"><Icon name="skill" /></span>
              <span className="rname"><b>/{s.name}</b><small>{s.description}</small></span>
              <button className={`switch ${onFor(s, bot.id) ? 'on' : ''}`} role="switch" aria-checked={onFor(s, bot.id)} aria-label={`/${s.name} for ${bot.name}`} onClick={() => flip(s)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
