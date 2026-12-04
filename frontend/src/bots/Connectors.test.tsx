import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotConnectors, ConnectorsPane } from './Connectors';

configure({ asyncUtilTimeout: 5000 });

const bot = (id: string, name: string) => ({ id, name, role: '', instructions: '', provider: 'free', model: '', effort: 'off', color: '#4f8df7', mascot: 'dune',
  created: 1, paused: false, session: 1, state: { status: 'idle', label: '', since: 0 }, busy: false, folder: 'C:/x', routines: 0, unread: 0, waiting: 0 }) as any;
const BOTS = [bot('atlas', 'Atlas'), bot('scout', 'Scout')];
const NOTION = { key: 'notion', name: 'notion', title: 'Notion', blurb: 'Search your pages.', transport: 'http', auth: 'oauth', docs: 'https://x', added: false, available: true, needsName: '', needsUrl: '' };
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
      const c = { name: 'notion', title: 'Notion', preset: 'notion', transport: 'http', url: 'https://mcp.notion.com/mcp', enabled: true,
        bots: body.bots, secrets: [], token: false, ready: true, auth: 'oauth', signedIn: false };
      connectors = [c]; return ok(c);
    }
    if (url.endsWith('/signin')) { connectors = connectors.map((c) => ({ ...c, signedIn: true })); return ok({ url: 'https://mcp.notion.com/authorize?x=1' }); }
    if (url.endsWith('/test')) return ok({ tools: [{ name: 'search', description: '' }, { name: 'fetch-page', description: '' }], error: '' });
    if (method === 'PATCH') { connectors = connectors.map((c) => ({ ...c, bots: body.on ? 'all' : ['atlas'] })); return ok(connectors[0]); }
    return ok({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Connectors', () => {
  it('connects a service by signing in on its own page, with no token to paste', async () => {
    const notify = vi.fn();
    render(<ConnectorsPane bots={BOTS} notify={notify} onTelegram={() => {}} telegramOn={false} />);
    expect(await screen.findByRole('link', { name: 'uv' })).toBeTruthy();  // Fetch needs uv, which is not installed
    expect((screen.getByRole('button', { name: 'Add Fetch' }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('input[type=password]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Notion' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/bots/connectors')?.body).toEqual({ preset: 'notion', bots: 'all' }));
    expect(await screen.findByText('Finish signing in in your browser')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the page' }).getAttribute('href')).toBe('https://mcp.notion.com/authorize?x=1');
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Notion is connected.'), { timeout: 6000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/Works: 2 tools \(search, fetch-page\)/)).toBeTruthy();
  }, 15000);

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
