// Bot faces: one flat shape in the bot's colour and two eyes. The construction never changes, so the crew reads
// as one family; the shape tells them apart at sidebar size. Shapes come from home: a camel's humps, a horseshoe
// arch, a zellige star, a lantern. Drawn on a 64x64 grid; `eyes` is the centre of the left eye.
export type Shape = { label: string; d: string; eyes: [number, number] };

const star = (() => {  // the eight-point zellige star: two squares, one turned 45 degrees
  const pts: string[] = [];
  for (let i = 0; i < 16; i++) {
    const r = i % 2 ? 22 : 28.5;
    const a = (i * Math.PI) / 8 - Math.PI / 2;
    pts.push(`${(32 + r * Math.cos(a)).toFixed(1)} ${(32 + r * Math.sin(a)).toFixed(1)}`);
  }
  return `M${pts.join(' L')} Z`;
})();

export const SHAPES: Record<string, Shape> = {
  dune: { label: 'Dune', eyes: [42, 30], d: 'M6 54 C6 40 10 30 18 30 C24 30 26 36 30 36 C34 36 36 18 46 18 C55 18 58 32 58 46 L58 54 Q58 58 54 58 L10 58 Q6 58 6 54 Z' },
  arch: { label: 'Arch', eyes: [33, 28], d: 'M12 58 L12 34 C12 20 20 11 32 5 C44 11 52 20 52 34 L52 58 Z' },
  moon: { label: 'Moon', eyes: [15, 31], d: 'M44 10 A26 26 0 1 0 56 46 A20 20 0 0 1 44 10 Z' },
  leaf: { label: 'Leaf', eyes: [30, 29], d: 'M8 56 C8 28 26 8 56 8 C56 38 36 56 8 56 Z' },
  diamond: { label: 'Diamond', eyes: [31, 27], d: 'M32 5 L59 32 L32 59 L5 32 Z' },
  bell: { label: 'Bell', eyes: [31, 28], d: 'M32 6 C45 6 50 17 50 30 C50 40 53 45 58 49 L58 52 L6 52 L6 49 C11 45 14 40 14 30 C14 17 19 6 32 6 Z M26 55 L38 55 C38 58 35 60 32 60 C29 60 26 58 26 55 Z' },
  zellige: { label: 'Zellige', eyes: [31, 28], d: star },
  bean: { label: 'Bean', eyes: [19, 22], d: 'M22 8 C34 8 36 18 44 20 C55 22 60 32 58 44 C56 56 44 60 32 58 C16 56 6 46 6 30 C6 16 12 8 22 8 Z' },
  lantern: { label: 'Lantern', eyes: [31, 33], d: 'M32 4 C34 8 38 10 42 13 C51 19 56 28 56 38 C56 50 46 58 32 58 C18 58 8 50 8 38 C8 28 13 19 22 13 C26 10 30 8 32 4 Z' },
  shield: { label: 'Shield', eyes: [31, 25], d: 'M32 5 L54 13 C54 38 46 52 32 59 C18 52 10 38 10 13 Z' },
};

export const MASCOT_NAMES = Object.keys(SHAPES);
// Bots made before the shapes had animals. Each keeps a face of its own.
export const OLD_MASCOTS: Record<string, string> = {
  camel: 'dune', fennec: 'arch', owl: 'moon', stork: 'leaf', cat: 'diamond',
  tortoise: 'shield', parrot: 'bell', beetle: 'zellige', bee: 'bean', gecko: 'lantern',
};
export const shapeKey = (m?: string): string => (m && SHAPES[m] ? m : (m && OLD_MASCOTS[m]) || 'dune');
export const shapeOf = (m?: string): Shape => SHAPES[shapeKey(m)];
export const EYE = { w: 5, h: 10, gap: 8 };  // two capsules, side by side

export function shade(hex: string, k = 0.62): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#3a7f8c';
  const n = parseInt(m[1], 16);
  const part = (s: number) => Math.round(((n >> s) & 255) * k).toString(16).padStart(2, '0');
  return `#${part(16)}${part(8)}${part(0)}`;
}
