import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BotsApp from './BotsApp';
import { toHtml } from './parts';

configure({ asyncUtilTimeout: 5000 });  // a slow machine running the whole suite needs more than the default second

const bot = (over: Record<string, unknown> = {}) => ({
  id: 'scout', name: 'Scout', role: 'Researcher', instructions: '', provider: 'free', model: 'm', effort: 'off', color: '#5ad1e6', mascot: 'fennec',
  created: 1, paused: false, session: 1, state: { status: 'idle', label: '', since: 0 }, busy: false, folder: 'C:/bots/scout/files',
  routines: 1, unread: 0, waiting: 0, ...over,
});

type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let state: { bots: any[]; inbox: any[]; conversation: any[] };

function mockApi() {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
    if (url === '/api/bots' && method === 'GET') return ok({ bots: state.bots, unread: 0, browser: true, colors: [] });
    if (url === '/api/bots' && method === 'POST') { const b = bot({ id: 'atlas', name: body.name }); state.bots.push(b); return ok(b); }
    if (url === '/api/bots/inbox') return ok({ items: state.inbox, unread: state.inbox.filter((i) => !i.read).length });
    if (url === '/api/bots/background' && method === 'GET') return ok({ keepRunning: false, autostart: false, installed: false, desktop: false, hasWork: true, staysOn: false });
    if (url === '/api/bots/background' && method === 'POST') return ok({ keepRunning: !!body.keepRunning, autostart: false, installed: false, desktop: false, hasWork: true, staysOn: !!body.keepRunning });
    if (url === '/api/bots/telegram') return ok({ connected: false, paired: false, pairCode: '', defaultBot: '', username: '', running: false, error: '' });
    if (url === '/api/bots/templates') return ok({ templates: [
      { key: 'chief', name: 'Atlas', role: 'Chief of staff', instructions: 'Keep me on top of my day.', mascot: 'camel', routines: ['Morning briefing'] },
      { key: 'blank', name: '', role: '', instructions: '', mascot: '', routines: [] }] });
    if (url === '/api/providers') return ok({ providers: [{ id: 'free', configured: true, kind: 'chat', free: true },
      { id: 'claude-code', label: 'Claude Code (your subscription)', configured: true, kind: 'chat', agentCli: true }] });
    if (url.startsWith('/api/models?provider=claude-code')) return ok({ models: [{ id: 'default', label: 'Claude Code default' }, { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }, { id: 'opus', label: 'Opus' }] });
    if (url.startsWith('/api/models')) return ok({ models: [{ id: 'm', label: 'Mtrini Free' }] });
    if (url === '/api/bots/agents') return ok({ claude: true, mcpUrl: 'http://127.0.0.1:8789/api/bots/mcp', agents: [
      { id: 'claude-code', label: 'Claude Code (your subscription)', installed: true, hint: '', logo: 'claude', custom: false, command: '' },
      { id: 'hermes', label: 'Hermes Agent (your setup)', installed: false, hint: 'Not installed.', logo: '', custom: false, command: '' }] });
    if (url.endsWith('/conversation')) return ok({ messages: state.conversation, state: { status: 'idle', label: '', since: 0 }, busy: false });
    if (url.endsWith('/message')) return ok({ ok: true });
    if (url.endsWith('/resolve')) { state.inbox = state.inbox.map((i) => (i.kind === 'approval' ? { ...i, state: 'approved', read: true } : i)); return ok({}); }
    if (url.endsWith('/rules')) return ok({ rules: ['execute_command:git status', 'mcp__github__create_issue'] });
    if (url.endsWith('/rules/remove')) return ok({ rules: ['mcp__github__create_issue'] });
    if (url.startsWith('/api/bots/scout/chats?')) {
      const q = new URL(url, 'http://x').searchParams.get('q');
      return ok({ chats: [{ n: 7, title: 'Flights to Lisbon', started: 1, ended: 2, count: 2 }],
        hits: q ? [{ chat: 7, title: 'Flights to Lisbon', id: 'p2', role: 'assistant', ts: 2, snippet: 'TAP has one at 9:40' }] : [] });
    }
    if (url === '/api/bots/scout/chats/7' && method === 'GET') return ok({ messages: [
      { id: 'p1', role: 'user', content: 'Find flights to Lisbon', ts: 1 }, { id: 'p2', role: 'assistant', content: 'TAP has one at 9:40', ts: 2 }] });
    if (url === '/api/bots/scout/chats/7/open') return ok(bot({ session: 7 }));
    if (url === '/api/bots/scout/terminal' && method === 'GET') return ok({ running: '', folder: 'C:/bots/scout/files', entries: [
      { id: 't1', who: 'bot', command: 'python report.py', output: 'Saved report.md', exit: 0, at: 1 }] });
    if (url === '/api/bots/scout/terminal' && method === 'POST') return ok({ ok: true });
    if (url === '/api/bots/scout/browser/frame') return ok({ open: true, image: 'data:image/jpeg;base64,AAAA', url: 'https://example.com/', title: 'Example', back: false, forward: false, last: {} });
    if (url === '/api/bots/scout/browser/input') return ok({ ok: true });
    if (url === '/api/bots/scout' && method === 'PATCH') return ok(bot(body));
    if (url === '/api/bots/folders') return ok({ folders: [{ name: 'Downloads', path: 'C:/Users/you/Downloads' }] });
    if (url.endsWith('/routines') && method === 'POST') return ok({ ...body, id: 'r2', when: 'When a file lands in Downloads', nextRun: 0 });
    if (url.endsWith('/routines')) return ok({ routines: [{ id: 'r1', title: 'What\'s new', prompt: 'x', kind: 'daily', time: '09:00', enabled: true, when: 'Every day at 09:00', nextRun: Date.now() / 1000 + 7200 }] });
    return ok({});
  }));
}

beforeEach(() => { localStorage.clear(); state = { bots: [], inbox: [], conversation: [] }; mockApi(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Mtrini Bots', () => {
  it('invites you to make a first bot, then creates one from a template', async () => {
    render(<BotsApp />);
    expect(await screen.findByText('Bots that keep working, and ask before they act')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'New bot' })[0]);
    const name = await screen.findByLabelText('Name') as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('Atlas'));
    expect(screen.getByText('Comes with a routine: Morning briefing')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/bots' && c.method === 'POST')).toBe(true));
    const made = calls.find((c) => c.url === '/api/bots' && c.method === 'POST')!;
    expect(made.body).toMatchObject({ name: 'Atlas', role: 'Chief of staff', template: 'chief', provider: 'free', mascot: 'dune' });
    expect(await screen.findByText(/Atlas keeps its notes in its own folder/)).toBeTruthy();
  });

  it('puts approvals first in the inbox and sends your answer', async () => {
    state.bots = [bot({ waiting: 1 })];
    state.inbox = [
      { id: 'b1', bot: 'scout', botName: 'Scout', botColor: '#5ad1e6', kind: 'briefing', title: 'What\'s new', body: 'Two releases:\n- A\n- B', ts: 10, read: false },
      { id: 'a1', bot: 'scout', botName: 'Scout', botColor: '#5ad1e6', kind: 'approval', title: 'Scout wants to: send the form', body: 'In its browser, on element [3].', ts: 5, read: false, state: 'pending' },
    ];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: /Inbox/ }));
    expect(await screen.findByText('Needs you')).toBeTruthy();
    const titles = [...document.querySelectorAll('.mailrow .t b')].map((b) => b.textContent);
    expect(titles).toEqual(['Scout wants to: send the form', 'What\'s new']);
    expect(screen.getByLabelText('2 unread')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Scout wants to: send the form/ }));
    expect(screen.getByText(/Nothing has been done yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/inbox/scout/a1/resolve')?.body).toEqual({ decision: 'allow' }));
    expect(await screen.findByText('approved')).toBeTruthy();
  });

  it('asks for approval right in the chat', async () => {
    state.bots = [bot({ waiting: 1, state: { status: 'waiting', label: '', since: 1 } })];
    state.inbox = [{ id: 'a1', bot: 'scout', botName: 'Scout', botColor: '#5ad1e6', kind: 'approval', title: 'Scout wants to: send the form', body: 'On element [3].', ts: 5, read: false, state: 'pending' }];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    const card = await screen.findByRole('group', { name: 'Scout wants to: send the form' });
    expect(card.textContent).toContain('Nothing has been done yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/inbox/scout/a1/resolve')?.body).toEqual({ decision: 'allow' }));
  });

  it('shows a bot\'s conversation with its steps and sends a message', async () => {
    state.bots = [bot()];
    state.conversation = [
      { id: 'm1', role: 'user', content: 'What is new?', ts: 1 },
      { id: 'm2', role: 'assistant', content: 'Here is **one** thing: https://example.com', ts: 2, steps: [{ tool: 'web_search', label: 'Searched the web: news', ok: true }] },
    ];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    expect(await screen.findByText('What is new?')).toBeTruthy();
    expect(screen.getByText('1 step')).toBeTruthy();
    expect(screen.getByText('Searched the web: news')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://example.com' })).toBeTruthy();
    const box = screen.getByLabelText('Message Scout');
    fireEvent.change(box, { target: { value: 'Thanks' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/message')?.body).toEqual({ text: 'Thanks', files: [] }));
    expect(await screen.findByText(/Every day at 09:00/)).toBeTruthy();  // its routines, in the details beside the chat
    fireEvent.click(screen.getByRole('button', { name: /What's new/ }));
    expect(await screen.findByRole('button', { name: 'Test' })).toBeTruthy();
  });

  it('shows a reply even when another live update arrives in the same moment', async () => {
    let stream: { onmessage: ((m: { data: string }) => void) | null } | null = null;
    vi.stubGlobal('EventSource', class { onmessage = null; onerror = null; constructor() { stream = this as any; } close() {} });
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    await screen.findByLabelText('Message Scout');
    const emit = (ev: unknown) => stream!.onmessage!({ data: JSON.stringify(ev) });
    act(() => {
      emit({ type: 'message', bot: 'scout', message: { id: 'm9', role: 'assistant', content: 'Found it.', ts: 5 } });
      emit({ type: 'state', bot: 'scout', status: 'idle', label: '', since: 5 });
    });
    expect(await screen.findByText('Found it.')).toBeTruthy();
  });

  it('lets you keep bots running, and is honest about what that means', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: /^Settings/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Always on' }));
    expect(await screen.findByText(/can't run while it is off/)).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Start when I sign in' }) as HTMLButtonElement).disabled).toBe(true);  // not the installed app
    const keep = screen.getByRole('switch', { name: 'Keep running when I close the window' });
    expect(keep.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(keep);
    await waitFor(() => expect(keep.getAttribute('aria-checked')).toBe('true'));
    expect(calls.find((c) => c.url === '/api/bots/background' && c.method === 'POST')?.body).toEqual({ keepRunning: true });
    expect(screen.queryByRole('button', { name: 'Stop bots and quit' })).toBeNull();
  });

  it('finds a setting by searching, and every choice shows at once', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: /^Settings/ }));
    fireEvent.change(await screen.findByLabelText('Search settings'), { target: { value: 'bubbles' } });
    expect(screen.queryByRole('button', { name: 'Notifications' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Plain' }));
    expect(document.documentElement.dataset.bubbles).toBe('plain');
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'General' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(JSON.parse(localStorage.getItem('bots.prefs')!)).toMatchObject({ bubbles: 'plain', density: 'compact' });
    fireEvent.click(screen.getByRole('button', { name: 'Bots' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Thorough' }));
    expect(screen.getByText('Up to 30 steps, thinks harder')).toBeTruthy();
  });

  it('shows what a bot may do without asking, and takes it back', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    expect(await screen.findByText('Run "git status"')).toBeTruthy();
    expect(screen.getByText('github: create issue')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop allowing Run "git status"' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/rules/remove')?.body).toEqual({ rule: 'execute_command:git status' }));
    await waitFor(() => expect(screen.queryByText('Run "git status"')).toBeNull());
    fireEvent.click(screen.getByRole('switch', { name: 'Notifications from Scout' }));
    expect(JSON.parse(localStorage.getItem('bots.prefs')!).muted).toEqual(['scout']);
  });

  it('sets the effort of a bot in Edit bot', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'More for Scout' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit bot' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Deep' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout' && c.method === 'PATCH')?.body).toMatchObject({ effort: 'xhigh' }));
  });

  it('switches the model right from the prompt box, agents included', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Model: / }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Claude Code (your subscription)' }));
    expect(await screen.findByText('Agent')).toBeTruthy();
    expect(await screen.findByText('claude-opus-5-5')).toBeTruthy();  // the full model id, not only its name
    fireEvent.click(await screen.findByRole('button', { name: 'Claude Opus 5.5' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout' && c.method === 'PATCH')?.body).toEqual({ provider: 'claude-code', model: 'claude-opus-5-5' }));
  });

  it('lists agents on this computer and adds Mtrini Bots to Claude Code', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: /^Settings/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Agents' }));
    expect(await screen.findByText('Hermes Agent (your setup)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to Claude Code' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/bots/agents/claude-code/link' && c.method === 'POST')).toBe(true));
    fireEvent.click(screen.getAllByRole('button', { name: 'New bot with it' })[0]);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'New bot' })).toBeTruthy());
  });

  it('sends attached files with the message and shows what another bot asked', async () => {
    state.bots = [bot()];
    state.conversation = [{ id: 'm1', role: 'user', content: 'Top story today?', ts: 1, source: 'crew', asker: 'Atlas' },
      { id: 'm2', role: 'user', content: 'Read this', ts: 2, files: [{ name: 'notes.txt', path: 'attachments/2026-12-05/notes.txt', mime: 'text/plain', size: 2048 }] }];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    expect(await screen.findByText('from Atlas')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Open notes.txt|notes.txt/ })).toBeTruthy();
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByRole('button', { name: 'Remove hello.txt' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));  // a file alone is enough to send
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/message')?.body).toEqual(
      { text: '', files: [{ name: 'hello.txt', mime: 'text/plain', data: btoa('hello') }] }));
    expect(screen.queryByRole('button', { name: 'Remove hello.txt' })).toBeNull();
  });

  it('finds an old conversation in past chats and carries it on', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'More for Scout' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Past chats/ }));
    expect(await screen.findByText('Flights to Lisbon')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search past chats'), { target: { value: 'tap' } });
    fireEvent.click(await screen.findByRole('button', { name: /TAP has one at 9:40/ }));
    expect(await screen.findByText('Find flights to Lisbon')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Carry on here' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/bots/scout/chats/7/open' && c.method === 'POST')).toBe(true));
  });

  it('makes a routine that runs when a file lands in a folder, and turns asking other bots off', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New routine' }));
    fireEvent.change(screen.getByLabelText('When to run'), { target: { value: 'folder' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }));
    fireEvent.change(screen.getByLabelText('Only files like'), { target: { value: '*.pdf' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Invoices' } });
    fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'File each invoice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save routine' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/routines' && c.method === 'POST')?.body).toMatchObject(
      { kind: 'folder', folder: 'C:/Users/you/Downloads', pattern: '*.pdf', title: 'Invoices' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Scout can ask other bots' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout' && c.method === 'PATCH')?.body).toEqual({ crew: false }));
  });

  it('shows the commands a bot ran, runs yours in its folder, and sets what it may run without asking', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal' }));
    expect(await screen.findByText('python report.py')).toBeTruthy();
    expect(screen.getByText('Saved report.md')).toBeTruthy();
    expect(screen.getByText('Scout asks before every command.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'dir' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/terminal' && c.method === 'POST')?.body).toEqual({ command: 'dir' }));
    fireEvent.click(screen.getByRole('radio', { name: 'In its folder' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout' && c.method === 'PATCH')?.body).toEqual({ commands: 'folder' }));
  });

  it('shows the bot browser live and passes on your clicks and addresses', async () => {
    state.bots = [bot()];
    render(<BotsApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Browser' }));
    const page = await screen.findByAltText('Example');
    await waitFor(() => expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('https://example.com/'));
    fireEvent.click(page, { clientX: 10, clientY: 10 });
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/scout/browser/input')?.body.type).toBe('click'));
    fireEvent.focus(screen.getByLabelText('Address'));
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'cheap flights' } });
    fireEvent.submit(screen.getByLabelText('Address').closest('form')!);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/bots/scout/browser/input' && c.body?.type === 'navigate' && c.body.url === 'cheap flights')).toBe(true));
    expect(screen.getByText(/Scout never types passwords/)).toBeTruthy();
  });

  it('renders bot text safely', () => {
    expect(toHtml('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(toHtml('# Title\n- one\n- two\n\nSee [docs](https://a.b/c).')).toBe(
      '<h4>Title</h4><ul><li>one</li><li>two</li></ul><p>See <a href="https://a.b/c" target="_blank" rel="noreferrer noopener">docs</a>.</p>');
    expect(toHtml('[x](javascript:alert(1))')).not.toContain('<a');
    expect(toHtml(['Output:', '```', '$ echo <b>', '```', 'Done.'].join('\n'))).toBe('<p>Output:</p><pre>$ echo &lt;b&gt;</pre><p>Done.</p>');
  });
});
