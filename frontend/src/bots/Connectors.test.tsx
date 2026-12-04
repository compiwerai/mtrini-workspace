import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotConnectors, ConnectorsPane } from './Connectors';

configure({ asyncUtilTimeout: 5000 });

const bot = (id: string, name: string) => ({ id, name, role: '', instructions: '', provider: 'free', model: '', effort: 'off', color: '#4f8df7', mascot: 'dune',
  created: 1, paused: false, session: 1, state: { status: 'idle', label: '', since: 0 }, busy: false, folder: 'C:/x', routines: 0, unread: 0, waiting: 0 }) as any;
const BOTS = [bot('atlas', 'Atlas'), bot('scout', 'Scout')];
const NOTION = { key: 'notion', name: 'notion', title: 'Notion', blurb: 'Search your pages.', transport: 'stdio', docs: 'https://x', added: false, available: true,
  needsName: 'Node.js', needsUrl: '', secrets: [{ key: 'NOTION_TOKEN', label: 'Notion integration token' }] };
const FETCH = { key: 'fetch', name: 'fetch', title: 'Fetch', blurb: 'Read pages.', transport: 'stdio', docs: '', added: false, available: false, needsName: 'uv', needsUrl: 'https://uv' };

let calls: { url: string; method: string; body: any }[] = [];
let connectors: any[] = [];
beforeEach(() => {
  calls = []; connectors = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
    if (url === '/api/bots/connectors' && method === 'GET') return ok({ connectors, catalog: [NOTION, FETCH] });
    if (url === '/api/bots/connectors' && method === 'POST') {
      const c = { name: 'notion', title: 'Notion', preset: 'notion', transport: 'stdio', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], enabled: true,
        bots: body.bots, secrets: [{ key: 'NOTION_TOKEN', set: true }], token: false, ready: true };
      connectors = [c]; return ok(c);
    }
    if (url.endsWith('/test')) return ok({ tools: [{ name: 'search', description: '' }, { name: 'fetch-page', description: '' }], error: '' });
    if (method === 'PATCH') { connectors = connectors.map((c) => ({ ...c, bots: body.on ? 'all' : ['atlas'] })); return ok(connectors[0]); }
    return ok({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Connectors', () => {
  it('adds a ready-made connector with its key, for chosen bots, and tests it', async () => {
    const notify = vi.fn();
    render(<ConnectorsPane bots={BOTS} notify={notify} onTelegram={() => {}} telegramOn={false} />);
    expect(await screen.findByRole('link', { name: 'uv' })).toBeTruthy();  // Fetch needs uv, which is not installed
    expect((screen.getByRole('button', { name: 'Add Fetch' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add Notion' }));
    fireEvent.change(await screen.findByLabelText('Notion integration token'), { target: { value: 'ntn_123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Scout' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/bots/connectors')?.body)
      .toMatchObject({ preset: 'notion', secrets: { NOTION_TOKEN: 'ntn_123' }, bots: ['scout'] }));
    expect(await screen.findByText('Scout')).toBeTruthy();  // who can use it
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/Works: 2 tools \(search, fetch-page\)/)).toBeTruthy();
  });

  it('switches a connector on and off for one bot', async () => {
    connectors = [{ name: 'notion', title: 'Notion', preset: 'notion', transport: 'stdio', enabled: true, bots: 'all', secrets: [], token: false, ready: true }];
    render(<BotConnectors bot={BOTS[1]} notify={() => {}} onManage={() => {}} />);
    const sw = await screen.findByRole('switch', { name: 'Notion for Scout' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ bot: 'scout', on: false }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Notion for Scout' }).getAttribute('aria-checked')).toBe('false'));
  });
});
