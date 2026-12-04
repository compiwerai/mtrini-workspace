import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotSkills, SkillsPane } from './Skills';
import { ConnectorsPane } from './Connectors';

configure({ asyncUtilTimeout: 5000 });

const bot = (id: string, name: string) => ({ id, name, role: '', instructions: '', provider: 'free', model: '', effort: 'off', color: '#4f8df7', mascot: 'dune',
  created: 1, paused: false, session: 1, state: { status: 'idle', label: '', since: 0 }, busy: false, folder: 'C:/x', routines: 0, unread: 0, waiting: 0 }) as any;
const BOTS = [bot('atlas', 'Atlas'), bot('scout', 'Scout')];
const STARTERS = [{ name: 'research', category: 'Research', description: 'Answer from good sources', installed: false }];
const COMMUNITY = [{ repo: 'anthropics/skills', title: 'Anthropic skills', blurb: 'The official examples.' }];

let calls: { url: string; method: string; body: any }[] = [];
let mine: any[] = [];
beforeEach(() => {
  calls = []; mine = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
    const list = () => ({ skills: mine, starters: STARTERS.map((s) => ({ ...s, installed: mine.some((m) => m.name === s.name) })), community: COMMUNITY });
    if (url === '/api/bots/skills' && method === 'GET') return ok(list());
    if (url === '/api/bots/skills' && method === 'POST') { mine = [...mine, { name: body.starter, description: 'Answer from good sources', source: 'starter', bots: 'all', enabled: true, chars: 9 }]; return ok(list()); }
    if (url === '/api/bots/skills/github') return ok({ source: 'anthropics/skills', ref: 'main', skills: [
      { name: 'pdf', description: 'Work with PDF files', path: 'skills/pdf/SKILL.md', ok: true, installed: false, reason: '' },
      { name: 'huge', description: '', path: 'skills/huge/SKILL.md', ok: false, installed: false, reason: 'Too long' }] });
    if (url === '/api/bots/skills/github/install') { mine = [...mine, { name: 'pdf', description: 'Work with PDF files', source: 'anthropics/skills', bots: 'all', enabled: true, chars: 9 }]; return ok({ ...list(), added: ['pdf'] }); }
    if (url.startsWith('/api/bots/skills/') && method === 'PATCH') { mine = mine.map((m) => ({ ...m, bots: body.on ? 'all' : ['atlas'] })); return ok(list()); }
    if (url === '/api/bots/connectors' && method === 'GET') return ok({ connectors: [], catalog: [] });
    if (url.startsWith('/api/bots/connectors/community')) return ok({ next: '', servers: [
      { id: 'ai.example/weather', name: 'weather', title: 'Weather', description: 'Forecasts', website: '', transport: 'http', url: 'https://weather.example/mcp', where: 'Online', added: false }] });
    if (url === '/api/bots/connectors' && method === 'POST') return ok({ name: 'weather', title: 'Weather', transport: 'http', url: body.url, enabled: true, bots: 'all', secrets: [], token: false, ready: true });
    if (url.endsWith('/signin')) return ok({ signedIn: true });
    return ok({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Skills', () => {
  it('adds a starter, then community skills from GitHub', async () => {
    const notify = vi.fn();
    render(<SkillsPane bots={BOTS} notify={notify} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add research' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/bots/skills')?.body).toEqual({ starter: 'research' }));
    expect(await screen.findByText('/research', { selector: '.setting b' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    const pdf = await screen.findByRole('checkbox', { name: /\/pdf/ });
    expect((screen.getByRole('checkbox', { name: /\/huge/ }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(pdf);
    fireEvent.click(screen.getByRole('button', { name: 'Add 1' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/skills/github/install')?.body).toEqual({ url: 'anthropics/skills', names: ['pdf'] }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Added /pdf for all bots.'));
  }, 15000);

  it('switches a skill off for one bot', async () => {
    mine = [{ name: 'research', description: 'Answer from good sources', source: 'starter', bots: 'all', enabled: true, chars: 9 }];
    render(<BotSkills bot={BOTS[1]} notify={() => {}} onManage={() => {}} />);
    const sw = await screen.findByRole('switch', { name: '/research for Scout' });
    fireEvent.click(sw);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ bot: 'scout', on: false }));
    await waitFor(() => expect(screen.getByRole('switch', { name: '/research for Scout' }).getAttribute('aria-checked')).toBe('false'));
  });

  it('finds community connectors and connects one', async () => {
    render(<ConnectorsPane bots={BOTS} notify={() => {}} onTelegram={() => {}} telegramOn={false} />);
    fireEvent.change(await screen.findByLabelText('Search community connectors'), { target: { value: 'weather' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Weather' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/bots/connectors')?.body)
      .toMatchObject({ name: 'weather', transport: 'http', url: 'https://weather.example/mcp', bots: 'all' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/weather/signin'))).toBe(true));
    expect(calls.find((c) => c.url.startsWith('/api/bots/connectors/community'))?.url).toContain('q=weather');
  });
});
