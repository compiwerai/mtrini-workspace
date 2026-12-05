import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BotsApp from './BotsApp';
import { matches, mention } from './Home';

configure({ asyncUtilTimeout: 5000 });

const bot = (id: string, name: string, role: string, over: Record<string, unknown> = {}) => ({
  id, name, role, instructions: '', provider: 'free', model: 'm', effort: 'off', color: '#5ad1e6', mascot: 'fennec',
  created: 1, paused: false, session: 1, state: { status: 'idle', label: '', since: 0 }, busy: false, folder: 'C:/x',
  routines: 0, unread: 0, waiting: 0, ...over,
});
const TEMPLATES = [
  { key: 'chief', name: 'Atlas', role: 'Chief of staff', instructions: 'Keep me on top of my day. More.', mascot: 'camel', routines: [] },
  { key: 'research', name: 'Scout', role: 'Researcher', instructions: 'Research topics on the web for me.', mascot: 'fennec', routines: [] },
  { key: 'deals', name: 'Bazaar', role: 'Price watcher', instructions: 'Watch prices for things I want to buy.', mascot: 'cat', routines: [] },
  { key: 'blank', name: '', role: '', instructions: '', mascot: '', routines: [] },
];

type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let bots: any[] = [];

beforeEach(() => {
  localStorage.clear();
  calls = [];
  bots = [bot('atlas', 'Atlas', 'Chief of staff'), bot('scout', 'Scout', 'Researcher', { unread: 2 }), bot('quill', 'Quill', 'Writer')];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
    if (url === '/api/bots' && method === 'GET') return ok({ bots, unread: 0, browser: true, colors: [] });
    if (url === '/api/bots' && method === 'POST') { const b = bot('bazaar', 'Bazaar', 'Price watcher'); bots = [...bots, b]; return ok(b); }
    if (url === '/api/bots/inbox') return ok({ items: [{ id: 'i1', bot: 'scout', botName: 'Scout', botColor: '', kind: 'briefing', title: '3 new AI stories', body: 'x', ts: 5, read: false }], unread: 1 });
    if (url === '/api/bots/templates') return ok({ templates: TEMPLATES });
    if (url.endsWith('/conversation')) return ok({ messages: [], state: { status: 'idle', label: '', since: 0 }, busy: false });
    return ok({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Home', () => {
  it('finds bots by any word and by @name', () => {
    const all = bots as any[];
    expect(matches('chief STAFF', 'Atlas', 'Chief of staff')).toBe(true);
    expect(matches('writer', 'Atlas', 'Chief of staff')).toBe(false);
    expect(mention('@quill draft a post', all)).toMatchObject({ bot: { id: 'quill' }, rest: 'draft a post' });
    expect(mention('@sc what is new', all)).toMatchObject({ bot: { id: 'scout' }, rest: 'what is new' });
    expect(mention('@nobody hi', all)).toEqual({ rest: '@nobody hi' });
    expect(mention('mail me@x.com', all)).toEqual({ rest: 'mail me@x.com' });
  });

  it('opens on Home, with your bots, their latest report, and bots to add', async () => {
    render(<BotsApp />);
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
    expect(await screen.findAllByText('3 new AI stories')).toHaveLength(2);  // on its card, and in the sidebar
    expect(screen.getByLabelText('2 unread')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Add Bazaar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Atlas' })).toBeNull();  // already yours
  });

  it('asks a bot from the box, and @name picks another', async () => {
    render(<BotsApp />);
    const box = await screen.findByLabelText('Ask a bot');
    fireEvent.change(box, { target: { value: '@quill draft a post about tea' } });
    await waitFor(() => expect((screen.getByLabelText('Send to') as HTMLSelectElement).value).toBe('quill'));
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/quill/message')?.body).toEqual({ text: 'draft a post about tea', files: [] }));
    expect(await screen.findByLabelText('Message Quill')).toBeTruthy();  // the chat opens to watch it work
  });

  it('sends a quick prompt to the bot that does that job', async () => {
    render(<BotsApp />);
    await screen.findByRole('button', { name: 'Add Bazaar' });  // the jobs are known
    fireEvent.click(screen.getByRole('button', { name: "Today's AI news" }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/message')?.body.text).toMatch(/today's AI news/));
    expect(await screen.findByLabelText('Message Scout')).toBeTruthy();
  });

  it('fills the box for prompts you finish yourself', async () => {
    render(<BotsApp />);
    await screen.findByRole('button', { name: 'Add Bazaar' });
    fireEvent.click(screen.getByRole('button', { name: 'Draft a post' }));
    expect(((await screen.findByLabelText('Ask a bot')) as HTMLTextAreaElement).value).toBe('Draft a short post about ');
    expect(calls.some((c) => c.url.endsWith('/message'))).toBe(false);
  });

  it('searches bots and ready-made bots on Home', async () => {
    render(<BotsApp />);
    const find = await screen.findByLabelText('Search bots');
    fireEvent.change(find, { target: { value: 'price' } });
    expect(await screen.findByText('0 found')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Bazaar' })).toBeTruthy();
    fireEvent.change(find, { target: { value: 'research' } });
    expect(await screen.findByText('1 found')).toBeTruthy();
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(await screen.findByLabelText('Message Scout')).toBeTruthy();
  });

  it('lists bots with their latest news, and Ctrl+K finds one from anywhere', async () => {
    render(<BotsApp />);
    const row = await screen.findByRole('button', { name: 'Scout' });
    await waitFor(() => expect(row.textContent).toContain('3 new AI stories'));
    expect(row.className).toContain('fresh');
    fireEvent.click(screen.getByRole('button', { name: 'Quill' }));
    await screen.findByLabelText('Message Quill');
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const find = screen.getByLabelText('Find a bot');
    expect(document.activeElement).toBe(find);
    fireEvent.change(find, { target: { value: 'chief' } });
    expect(screen.queryByRole('button', { name: 'Scout' })).toBeNull();
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(await screen.findByLabelText('Message Atlas')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scout' })).toBeTruthy();  // the list is whole again
  });

  it('pins and hides bots from a right-click, and Ctrl+2 opens the second one', async () => {
    render(<BotsApp />);
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'Quill' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin to top' }));
    expect(document.querySelector('.rosterrow')?.getAttribute('aria-label')).toBe('Quill');
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Scout' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from sidebar' }));
    expect(screen.queryByRole('button', { name: 'Scout' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Hidden bots/ }));
    expect(screen.getByRole('button', { name: 'Scout' })).toBeTruthy();
    fireEvent.keyDown(window, { key: '2', ctrlKey: true });
    expect(await screen.findByLabelText('Message Atlas')).toBeTruthy();  // Quill is pinned first, Atlas second
  });

  it('adds a ready-made bot in one click and opens it', async () => {
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Bazaar' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots' && c.method === 'POST')?.body).toEqual({ template: 'deals', provider: 'free' }));
    expect(await screen.findByLabelText('Message Bazaar')).toBeTruthy();
  });
});
