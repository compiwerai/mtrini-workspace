import React from 'react';
import type { Bot } from './api';
import { EYE, shapeOf } from './mascots';

// One line-icon set, one stroke.
const PATHS: Record<string, string> = {
  inbox: 'M3 13l2.5-8h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5zm0 0h5l1 2h6l1-2h5',
  plus: 'M12 5v14M5 12h14',
  clip: 'M20 11.500l-8.300 8.300a5 5 0 0 1-7.100-7.100l8.700-8.700a3.300 3.300 0 0 1 4.700 4.700l-8.700 8.700a1.700 1.700 0 0 1-2.400-2.400L15 7',
  back: 'M19 12H5M11 6l-6 6 6 6',
  reload: 'M20 12a8 8 0 1 1-2.300-5.700M20 4v4.500h-4.500',
  expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  terminal: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM7 10l3 2-3 2M12 15h5',
  history: 'M3 12a9 9 0 1 0 2.600-6.400M3 4v4h4M12 8v4l3 2',
  send: 'M5 12h14M13 6l6 6-6 6',
  stop: 'M7 7h10v10H7z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.500 5.6 12 3z',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5l11 7-11 7V5z',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm3 15h2',
  code: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  check: 'M5 12.5l4.5 4.500L19 7.500',
  x: 'M6 6l12 12M18 6L6 18',
  chevron: 'M9 6l6 6-6 6',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 4.500V12l3 2',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1v-8z',
  share: 'M12 15V4M8 8l4-4 4 4M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6',
  download: 'M12 4v11M8 11l4 4 4-4M5 19h14',
  folder: 'M3 6.500a1 1 0 0 1 1-1h5l2 2.500h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.500z',
  panel: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM15 5v14',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.500 6.500l4 4',
  up: 'M12 19V5M6 11l6-6 6 6',
  file: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5',
  more: 'M6 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM12 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM18 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2z',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.400 15a1.700 1.700 0 0 0 .3 1.800l.1.1a2 2 0 1 1-2.800 2.800l-.1-.1a1.700 1.700 0 0 0-1.800-.3 1.700 1.700 0 0 0-1 1.500V21a2 2 0 1 1-4 0v-.1a1.700 1.700 0 0 0-1.100-1.500 1.700 1.700 0 0 0-1.800.3l-.1.1a2 2 0 1 1-2.800-2.800l.1-.1a1.700 1.700 0 0 0 .3-1.800 1.700 1.700 0 0 0-1.500-1H3a2 2 0 1 1 0-4h.1a1.700 1.700 0 0 0 1.500-1.100 1.700 1.700 0 0 0-.3-1.800l-.1-.1a2 2 0 1 1 2.800-2.800l.1.1a1.700 1.700 0 0 0 1.800.3H9a1.700 1.700 0 0 0 1-1.500V3a2 2 0 1 1 4 0v.1a1.700 1.700 0 0 0 1 1.500 1.700 1.700 0 0 0 1.800-.3l.1-.1a2 2 0 1 1 2.800 2.800l-.1.1a1.700 1.700 0 0 0-.3 1.800V9a1.700 1.700 0 0 0 1.500 1H21a2 2 0 1 1 0 4h-.1a1.700 1.700 0 0 0-1.500 1z',
  pin: 'M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 15v5',
  hide: 'M3 3l18 18M10.600 6.100A9.800 9.800 0 0 1 12 6c5 0 8.500 4 9.500 6a13 13 0 0 1-2.400 3.100M6.600 6.600C4.400 8 3 10 2.500 12c1 2 4.500 6 9.500 6 1.600 0 3-.4 4.300-1M9.900 9.900a3 3 0 0 0 4.200 4.200',
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01',
  chat: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  bell: 'M6 10a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6zM10 20a2 2 0 0 0 4 0',
  bellOff: 'M6 10a6 6 0 0 1 9.700-4.700M18 10c0 5 2 6 2 6H8M6 10c0 3-.7 4.600-1.300 5.400M10 20a2 2 0 0 0 4 0M3 3l18 18',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a3 3 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1',
  spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.500 2.500M15.500 15.500L18 18M18 6l-2.500 2.500M8.500 15.500L6 18',
  agent: 'M12 3l8 4.500v9L12 21l-8-4.500v-9L12 3zM12 12l8-4.500M12 12v9M12 12L4 7.500',
  shield: 'M12 3l7 3v6c0 4.500-3 7.500-7 9-4-1.500-7-4.500-7-9V6l7-3z',
  skill: 'M6 4h9a4 4 0 0 1 4 4v12H10a4 4 0 0 1-4-4V4zM10 9h5M10 13h5',
  people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3 2.700-5 6-5s6 2 6 5M16 5.200a3 3 0 0 1 0 5.600M18 15.300c1.800.6 3 2.300 3 4.700',
};

export function Icon({ name }: { name: keyof typeof PATHS | string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.500" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] || ''} />
    </svg>
  );
}

// A bot's face: a flat shape in its colour and two eyes. The eyes do the acting: they blink at rest, squint and
// bounce while it works, look around while it waits for you, and close halfway when it is paused.
export function Avatar({ bot, size, status, title }: {
  bot: Pick<Bot, 'name' | 'color'> & { mascot?: string; paused?: boolean }; size?: 'lg' | 'md' | 'xl'; status?: string; title?: string;
}) {
  const s = shapeOf(bot.mascot);
  const fill = bot.paused ? '#a1a1aa' : bot.color || '#4f8df7';
  const [ex, ey] = s.eyes;
  const mood = bot.paused ? 'is-paused' : status === 'queued' ? 'is-working' : status ? `is-${status}` : '';
  return (
    <span className={`avatar ${size || ''} ${mood}`} aria-hidden={title ? undefined : true} title={title}>
      <svg viewBox="0 0 64 64">
        <g className="body"><path d={s.d} fill={fill} stroke={fill} strokeWidth="5" strokeLinejoin="round" fillRule="evenodd" />
          <g className="eyes">
            <rect x={ex - EYE.w / 2} y={ey - EYE.h / 2} width={EYE.w} height={EYE.h} rx={EYE.w / 2} fill="#ffffff" />
            <rect x={ex + EYE.gap - EYE.w / 2} y={ey - EYE.h / 2} width={EYE.w} height={EYE.h} rx={EYE.w / 2} fill="#ffffff" />
          </g></g>
      </svg>
    </span>
  );
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(s: string): string {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer noopener">$2</a>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  return out;
}

// Small Markdown: paragraphs, bullet and numbered lists, headings, links, bold, inline code. Everything else is text.
export function toHtml(text: string): string {
  const blocks: string[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (list.length) { blocks.push('<ul>' + list.map((l) => `<li>${inline(l)}</li>`).join('') + '</ul>'); list = []; }
    if (para.length) { blocks.push('<p>' + para.map(inline).join('<br/>') + '</p>'); para = []; }
  };
  let code: string[] | null = null;
  for (const raw of (text || '').split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {  // a fenced block: shown as written
      if (code) { blocks.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else { flush(); code = []; }
      continue;
    }
    if (code) { code.push(raw); continue; }
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    const head = line.match(/^#{1,6}\s+(.*)$/);
    if (!line.trim()) flush();
    else if (head) { flush(); blocks.push(`<h4>${inline(head[1])}</h4>`); }
    else if (bullet) { if (para.length) flush(); list.push(bullet[1]); }
    else { if (list.length) flush(); para.push(line); }
  }
  flush();
  if (code) blocks.push(`<pre>${esc(code.join('\n'))}</pre>`);  // a fence left open
  return blocks.join('');
}

export function Rich({ text, className }: { text: string; className?: string }) {
  return <div className={`rich ${className || ''}`} dangerouslySetInnerHTML={{ __html: toHtml(text) }} />;
}

export type MenuItem = { label: string; icon?: string; danger?: boolean; onClick: () => void };

// A small floating menu at a point: a right-click on a bot, or the "more" button.
export function MenuList({ items, at, onClose, label }: { items: MenuItem[]; at: { x: number; y: number }; onClose: () => void; label: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [onClose]);
  const x = Math.min(at.x, (window.innerWidth || 1200) - 220);
  return (
    <div ref={ref} className="menu" role="menu" aria-label={label} style={{ left: Math.max(8, x), top: at.y }}>
      {items.map((it) => (
        <button key={it.label} role="menuitem" className={it.danger ? 'danger' : ''} onClick={() => { onClose(); it.onClick(); }}>
          {it.icon ? <Icon name={it.icon} /> : null}{it.label}
        </button>
      ))}
    </div>
  );
}

export function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button className="btn ghost iconbtn" aria-label={label} title="More" aria-haspopup="menu" aria-expanded={!!at}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(at ? null : { x: r.right - 200, y: r.bottom + 6 }); }}>
        <Icon name="more" />
      </button>
      {at ? <MenuList label={label} items={items} at={at} onClose={() => setAt(null)} /> : null}
    </>
  );
}

export function Dialog({ title, intro, onClose, children, className }: { title: string; intro?: string; onClose: () => void; children: React.ReactNode; className?: string }) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`dialog ${className || ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {intro ? <p>{intro}</p> : <p />}
        {children}
      </div>
    </div>
  );
}
