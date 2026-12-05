// Client for the Mtrini Bots API (/api/bots). Plain fetch: the app runs on the same machine as its backend.
const BASE = (import.meta as any).env?.VITE_API || '';

export type BotState = { status: 'idle' | 'queued' | 'working' | 'waiting'; label: string; since: number };
export type Bot = {
  id: string; name: string; role: string; instructions: string; provider: string; model: string; effort: string;
  color: string; mascot: string; created: number; paused: boolean; session: number; crew?: boolean;
  commands?: Commands; agentCli?: boolean; state: BotState; busy: boolean; folder: string;
  routines: number; unread: number; waiting: number;
};
export type Commands = 'ask' | 'folder' | 'all';
export type TermEntry = { id: string; who: 'bot' | 'you'; command: string; output: string; exit: number | null; at: number; running?: boolean };
export type Frame = {
  open: boolean; image?: string; url?: string; title?: string; back?: boolean; forward?: boolean;
  last?: { what?: 'open' | 'click' | 'type'; label?: string; box?: { x: number; y: number; w: number; h: number } | null };
};
export type BrowserInput =
  | { type: 'click'; x: number; y: number } | { type: 'scroll'; x: number; y: number; dy: number }
  | { type: 'text'; text: string } | { type: 'key'; key: string; shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean }
  | { type: 'navigate'; url: string } | { type: 'back' } | { type: 'forward' } | { type: 'reload' };
export type Step = { tool: string; label: string; ok: boolean | null };
export type Message = {
  id: string; role: 'user' | 'assistant'; content: string; ts: number; source?: string; steps?: Step[];
  error?: boolean; stopped?: boolean; approval?: string; routine?: string | boolean;
  files?: Attached[]; asker?: string;
};
export type Attached = { name: string; path: string; mime: string; size: number; text?: string };
export type Upload = { name: string; mime: string; data: string };
export type Chat = { n: number; title: string; started: number; ended: number; count: number };
export type ChatHit = { chat: number | null; title: string; id: string; role: Message['role']; ts: number; snippet: string };
export type InboxItem = {
  id: string; bot: string; botName: string; botColor: string; botMascot?: string; kind: 'briefing' | 'result' | 'message' | 'approval' | 'error';
  title: string; body: string; ts: number; read: boolean; state?: 'pending' | 'approved' | 'denied' | 'expired'; quiet?: boolean;
};
export type Routine = {
  id: string; title: string; prompt: string; kind: 'interval' | 'daily' | 'weekly' | 'folder'; time?: string; minutes?: number;
  days?: number[]; folder?: string; pattern?: string; enabled: boolean; when: string; nextRun: number; lastRun?: number | null; lastResult?: string;
};
export type Template = { key: string; name: string; role: string; instructions: string; mascot: string; routines: string[] };
export type Telegram = { connected: boolean; paired: boolean; pairCode: string; defaultBot: string; username: string; running: boolean; error: string };
export type Background = { keepRunning: boolean; autostart: boolean; installed: boolean; desktop: boolean; hasWork: boolean; staysOn: boolean };
export type Provider = { id: string; label?: string; name?: string; configured: boolean; kind?: string; free?: boolean; agentCli?: boolean; hint?: string };
export type FirstRun = { state: 'none' | 'pending' | 'running' | 'done' | 'failed' | 'seen'; bot?: string; botName?: string; provider?: string; message?: Message };
export type Recipe = {
  mtriniBot: 1; name: string; role: string; instructions: string; mascot: string; color: string;
  routines: { title: string; prompt: string; kind: Routine['kind']; time?: string; minutes?: number; days?: number[] }[];
};
export type Saved = { path: string; folder: string };
export type BotEvent =
  | { type: 'hello' } | { type: 'bots' }
  | { type: 'state'; bot: string; status: BotState['status']; label: string; since: number }
  | { type: 'message'; bot: string; message: Message }
  | { type: 'live'; bot: string; text: string }
  | { type: 'step'; bot: string; step: Step }
  | { type: 'inbox'; item: InboxItem; botName: string }
  | { type: 'terminal'; bot: string; entry?: TermEntry; id?: string; chunk?: string; error?: string };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch { /* not JSON */ }
    throw new Error(detail);
  }
  return res.json();
}
const post = <T,>(path: string, body?: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });

export const api = {
  bots: () => call<{ bots: Bot[]; unread: number; browser: boolean; colors: string[] }>('/api/bots'),
  templates: () => call<{ templates: Template[] }>('/api/bots/templates'),
  create: (body: Partial<Bot> & { template?: string }) => post<Bot>('/api/bots', body),
  update: (id: string, patch: Partial<Bot>) => call<Bot>(`/api/bots/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (id: string) => call<{ ok: boolean }>(`/api/bots/${id}`, { method: 'DELETE' }),
  conversation: (id: string) => call<{ messages: Message[]; state: BotState; busy: boolean }>(`/api/bots/${id}/conversation`),
  send: (id: string, text: string, files: Upload[] = []) => post<{ ok: boolean }>(`/api/bots/${id}/message`, { text, files }),
  chats: (id: string, q = '') => call<{ chats: Chat[]; hits: ChatHit[] }>(`/api/bots/${id}/chats?q=${encodeURIComponent(q)}`),
  chat: (id: string, n: number) => call<{ messages: Message[] }>(`/api/bots/${id}/chats/${n}`),
  openChat: (id: string, n: number) => post<Bot>(`/api/bots/${id}/chats/${n}/open`),
  deleteChat: (id: string, n: number) => call<{ chats: Chat[] }>(`/api/bots/${id}/chats/${n}`, { method: 'DELETE' }),
  imageUrl: (id: string, path: string) => `${BASE}/api/bots/${id}/image?path=${encodeURIComponent(path)}`,
  folders: () => call<{ folders: { name: string; path: string }[] }>('/api/bots/folders'),
  stop: (id: string) => post<{ stopped: boolean }>(`/api/bots/${id}/stop`),
  newConversation: (id: string) => post<Bot>(`/api/bots/${id}/new-conversation`),
  memory: (id: string) => call<{ text: string; path: string }>(`/api/bots/${id}/memory`),
  saveMemory: (id: string, text: string) => call<{ ok: boolean }>(`/api/bots/${id}/memory`, { method: 'PUT', body: JSON.stringify({ text }) }),
  routines: (id: string) => call<{ routines: Routine[] }>(`/api/bots/${id}/routines`),
  saveRoutine: (id: string, r: Partial<Routine>) => post<Routine>(`/api/bots/${id}/routines`, r),
  removeRoutine: (id: string, rid: string) => call<{ ok: boolean }>(`/api/bots/${id}/routines/${rid}`, { method: 'DELETE' }),
  runRoutine: (id: string, rid: string) => post<{ ok: boolean }>(`/api/bots/${id}/routines/${rid}/run`),
  files: (id: string) => call<{ files: { path: string; size: number; modified: number }[]; folder: string }>(`/api/bots/${id}/files`),
  file: (id: string, path: string) => call<{ path: string; text: string; binary?: boolean }>(`/api/bots/${id}/file?path=${encodeURIComponent(path)}`),
  showBrowser: (id: string) => post<{ running: boolean; visible: boolean }>(`/api/bots/${id}/browser/show`),
  hideBrowser: (id: string) => post<{ running: boolean; visible: boolean }>(`/api/bots/${id}/browser/hide`),
  frame: (id: string) => call<Frame>(`/api/bots/${id}/browser/frame`),
  browserInput: (id: string, ev: BrowserInput) => post<{ ok: boolean }>(`/api/bots/${id}/browser/input`, ev),
  terminal: (id: string) => call<{ entries: TermEntry[]; running: string; folder: string }>(`/api/bots/${id}/terminal`),
  runCommand: (id: string, command: string) => post<{ ok: boolean }>(`/api/bots/${id}/terminal`, { command }),
  stopCommand: (id: string) => post<{ stopped: boolean }>(`/api/bots/${id}/terminal/stop`),
  clearTerminal: (id: string) => call<{ entries: TermEntry[] }>(`/api/bots/${id}/terminal`, { method: 'DELETE' }),
  inbox: () => call<{ items: InboxItem[]; unread: number }>('/api/bots/inbox'),
  markRead: (bot: string, id: string, read = true) => post<InboxItem>(`/api/bots/inbox/${bot}/${id}/read`, { read }),
  readAll: () => post<{ unread: number }>('/api/bots/inbox/read-all'),
  clearInbox: () => post<{ removed: number }>('/api/bots/inbox/clear'),
  resolve: (bot: string, id: string, decision: 'allow' | 'always' | 'deny') => post<InboxItem>(`/api/bots/inbox/${bot}/${id}/resolve`, { decision }),
  background: () => call<Background>('/api/bots/background'),
  saveBackground: (patch: Partial<Pick<Background, 'keepRunning' | 'autostart'>>) => post<Background>('/api/bots/background', patch),
  quit: () => post<{ ok: boolean }>('/api/bots/background/quit'),
  telegram: () => call<Telegram>('/api/bots/telegram'),
  telegramConnect: (token: string) => post<Telegram>('/api/bots/telegram', { token }),
  telegramDefault: (defaultBot: string) => post<Telegram>('/api/bots/telegram', { defaultBot }),
  telegramDisconnect: () => call<Telegram>('/api/bots/telegram', { method: 'DELETE' }),
  firstRun: () => call<FirstRun>('/api/bots/first-run'),
  startFirstRun: () => post<FirstRun>('/api/bots/first-run/start'),
  firstRunSeen: () => post<FirstRun>('/api/bots/first-run/seen'),
  saveCard: (png: string, name: string) => post<Saved>('/api/bots/cards', { png, name }),
  reveal: (path: string) => post<{ ok: boolean }>('/api/bots/reveal', { path }),
  open: (url: string) => post<{ ok: boolean }>('/api/bots/open', { url }),
  recipe: (id: string) => call<{ recipe: Recipe; link: string }>(`/api/bots/${id}/recipe`),
  saveRecipe: (id: string) => post<Saved>(`/api/bots/${id}/recipe/save`),
  previewRecipe: (text: string) => post<{ recipe: Recipe }>('/api/bots/recipes/preview', { text }),
  importRecipe: (text: string) => post<Bot>('/api/bots/recipes/import', { text }),
  connectors: () => call<{ connectors: Connector[]; catalog: Preset[] }>('/api/bots/connectors'),
  addConnector: (body: Record<string, unknown>) => post<Connector>('/api/bots/connectors', body),
  importConnectors: (text: string, bots?: 'all' | string[]) => post<{ added: Connector[]; errors: string[] }>('/api/bots/connectors/import', { text, bots }),
  updateConnector: (name: string, patch: Record<string, unknown>) => call<Connector>(`/api/bots/connectors/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  removeConnector: (name: string) => call<{ ok: boolean }>(`/api/bots/connectors/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  signIn: (name: string) => post<{ url?: string; signedIn?: boolean }>(`/api/bots/connectors/${encodeURIComponent(name)}/signin`),
  signOut: (name: string) => post<Connector>(`/api/bots/connectors/${encodeURIComponent(name)}/signout`),
  logosynth: () => call<{ connected: boolean; site: string }>('/api/bots/logosynth'),
  logosynthKey: (key?: string) => post<{ connected: boolean; site: string }>('/api/bots/logosynth/key', key ? { key } : {}),
  agents: () => call<{ agents: Agent[]; claude: boolean; mcpUrl: string }>('/api/bots/agents'),
  addAgent: (body: { label: string; command: string; args: string[]; models: string[] }) => post<Agent>('/api/bots/agents', body),
  removeAgent: (id: string) => call<{ ok: boolean }>(`/api/bots/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  linkClaude: () => post<{ ok: boolean }>('/api/bots/agents/claude-code/link'),
  communityConnectors: (q: string, cursor = '') => call<{ servers: Community[]; next: string }>(`/api/bots/connectors/community?q=${encodeURIComponent(q)}&cursor=${encodeURIComponent(cursor)}`),
  skills: () => call<Skills>('/api/bots/skills'),
  addSkill: (body: Record<string, unknown>) => post<Skills>('/api/bots/skills', body),
  skill: (name: string) => call<{ name: string; description: string; body: string }>(`/api/bots/skills/${encodeURIComponent(name)}`),
  updateSkill: (name: string, patch: Record<string, unknown>) => call<Skills>(`/api/bots/skills/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  removeSkill: (name: string) => call<Skills>(`/api/bots/skills/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  findSkills: (url: string) => post<{ source: string; ref: string; skills: FoundSkill[] }>('/api/bots/skills/github', { url }),
  installSkills: (url: string, names: string[]) => post<Skills & { added: string[] }>('/api/bots/skills/github/install', { url, names }),
  testConnector: (name: string) => post<{ tools: { name: string; description: string }[]; error: string }>(`/api/bots/connectors/${encodeURIComponent(name)}/test`),
  health: () => call<{ ok: boolean; version: string }>('/api/health'),
  rules: (id: string) => call<{ rules: string[] }>(`/api/bots/${id}/rules`),
  removeRule: (id: string, rule: string) => post<{ rules: string[] }>(`/api/bots/${id}/rules/remove`, { rule }),
  providers: () => call<{ providers: Provider[] }>('/api/providers'),
  models: (provider: string) => call<{ models: { id: string; label: string }[] }>(`/api/models?provider=${encodeURIComponent(provider)}`),
};

// Live updates. Returns a function that closes the stream.
export function listen(onEvent: (ev: BotEvent) => void, onDrop?: () => void): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  const es = new EventSource(BASE + '/api/bots/events');
  es.onmessage = (m) => {
    try { onEvent(JSON.parse(m.data)); } catch { /* a keep-alive or a broken line */ }
  };
  es.onerror = () => onDrop?.();
  return () => es.close();
}

export function ago(ts: number, now = Date.now() / 1000): string {
  const s = Math.max(0, now - ts);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function until(ts: number, now = Date.now() / 1000): string {
  const s = ts - now;
  if (s <= 60) return 'in a moment';
  if (s < 3600) return `in ${Math.round(s / 60)} min`;
  if (s < 86400) return `in ${Math.round(s / 3600)} h`;
  return new Date(ts * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

export type Connector = {
  name: string; title: string; preset: string; transport: 'stdio' | 'http'; command?: string; args?: string[]; url?: string;
  enabled: boolean; bots: 'all' | string[]; secrets: { key: string; set: boolean }[]; token: boolean; ready: boolean; auth?: '' | 'oauth' | 'gh'; signedIn?: boolean;
};
export type Preset = {
  key: string; name: string; title: string; blurb: string; transport: 'stdio' | 'http'; docs: string; token?: string; folder?: string; auth?: '' | 'oauth' | 'gh';
  secrets?: { key: string; label: string }[]; added: boolean; available: boolean; needsName: string; needsUrl: string;
};
export type Skill = { name: string; description: string; source: string; bots: 'all' | string[]; enabled: boolean; chars: number };
export type Starter = { name: string; category: string; description: string; installed: boolean };
export type Skills = { skills: Skill[]; starters: Starter[]; community: { repo: string; title: string; blurb: string }[] };
export type FoundSkill = { name: string; description: string; path: string; ok: boolean; installed: boolean; reason: string };
export type Community = {
  id: string; name: string; title: string; description: string; website: string; transport: 'stdio' | 'http'; url?: string; command?: string; args?: string[];
  where: string; added: boolean; needs?: string; missing?: string;
};
export type Agent = { id: string; label: string; installed: boolean; hint: string; logo: string; custom: boolean; command: string; configured?: boolean };
