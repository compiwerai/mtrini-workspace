import { createContext, useContext } from 'react';

// How you like the app, kept on this computer. Every one of these changes something you can see or hear.
export type Prefs = {
  font: 'small' | 'medium' | 'large';
  density: 'comfortable' | 'compact';
  width: 'narrow' | 'normal' | 'wide';
  motion: 'full' | 'calm' | 'still';
  bubbles: 'bubbles' | 'plain';
  spellcheck: boolean;
  times: boolean;
  steps: 'collapsed' | 'open';
  suggestions: boolean;
  notifyApprovals: boolean;
  notifyReports: boolean;
  notifyReplies: boolean;
  sound: boolean;
  titleCount: boolean;
  muted: string[];
  news: boolean;
  sideTime: boolean;
  sort: 'pinned' | 'recent' | 'name';
  confirmDelete: boolean;
  defaultEffort: string;
};

export const DEFAULTS: Prefs = {
  font: 'medium', density: 'comfortable', width: 'normal', motion: 'full', bubbles: 'bubbles',
  spellcheck: true, times: false, steps: 'collapsed', suggestions: true,
  notifyApprovals: true, notifyReports: false, notifyReplies: false, sound: false, titleCount: true, muted: [],
  news: true, sideTime: true, sort: 'pinned', confirmDelete: true, defaultEffort: 'off',
};

export const EFFORTS: [string, string, string][] = [
  ['low', 'Quick', 'Up to 12 steps a turn'], ['off', 'Normal', 'Up to 25 steps a turn'], ['high', 'Thorough', 'Up to 30 steps, thinks harder'],
  ['xhigh', 'Deep', 'Up to 40 steps, thinks harder still'], ['max', 'Max', 'Up to 60 steps, the most thinking'],
];

export function loadPrefs(): Prefs {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('bots.prefs') || '{}') }; } catch { return DEFAULTS; }
}

export const PrefsContext = createContext<{ prefs: Prefs; set: (patch: Partial<Prefs>) => void }>({ prefs: DEFAULTS, set: () => {} });
export const usePrefs = () => useContext(PrefsContext);

// A short two-note chime, made on the spot: no sound file to ship.
export function chime() {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      o.type = 'sine';
      const t = ctx.currentTime + i * 0.12;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.3);
    });
    window.setTimeout(() => ctx.close?.(), 800);
  } catch { /* no audio here */ }
}
