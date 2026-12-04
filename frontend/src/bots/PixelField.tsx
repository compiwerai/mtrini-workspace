import React, { useEffect, useRef } from 'react';

// Home's background: a quiet grid of pixels, in the language of the mascots. Pixels near the pointer light up in
// the crew's colours and leave a short trail; a click sends a ripple. Still for people who ask for less motion.
const GAP = 22;
const DOT = 2;
const REACH = 130;
const COLORS = ['#5ad1e6', '#f0892b', '#26b97a', '#8a5cf5', '#e5505b', '#e2b93b', '#4f8df7', '#d86ad0'];

export function PixelField() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    if (!canvas || !host || /jsdom/i.test(navigator.userAgent)) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = canvas.getContext('2d'); } catch { ctx = null; }
    if (!ctx) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'still';
    let w = 0, h = 0, cols = 0, rows = 0, dpr = 1;
    let heat = new Float32Array(0);
    let hue = new Uint8Array(0);
    const pointer = { x: -9999, y: -9999, inside: false };
    const ripples: { x: number; y: number; t: number }[] = [];
    let frame = 0;
    let last = performance.now();

    const size = () => {
      const r = host.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = host.clientWidth; h = Math.max(r.height, host.scrollHeight);  // clientWidth: not under the scrollbar
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      cols = Math.ceil(w / GAP) + 1; rows = Math.ceil(h / GAP) + 1;
      heat = new Float32Array(cols * rows);
      hue = new Uint8Array(cols * rows).map((_, i) => (i * 7 + ((i / cols) | 0) * 3) % COLORS.length);
    };

    const draw = (now: number) => {
      const dt = Math.max(0, Math.min(64, now - last)) / 1000;  // a frame can be stamped before the event that woke it
      last = now;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx!.clearRect(0, 0, w, h);
      const top = host.scrollTop;
      for (let i = ripples.length - 1; i >= 0; i--) if (now - ripples[i].t > 1400) ripples.splice(i, 1);
      let busy = ripples.length > 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const px = x * GAP + GAP / 2, py = y * GAP + GAP / 2;
          let target = 0;
          if (pointer.inside) {
            const d = Math.hypot(px - pointer.x, py - (pointer.y + top));
            if (d < REACH) target = 1 - d / REACH;
          }
          for (const r of ripples) {
            const front = (now - r.t) * 0.5;  // px per ms
            const d = Math.abs(Math.hypot(px - r.x, py - r.y) - front);
            if (d < 26) target = Math.max(target, (1 - d / 26) * (1 - (now - r.t) / 1400));
          }
          heat[i] = target > heat[i] ? heat[i] + (target - heat[i]) * Math.min(1, dt * 14) : heat[i] * Math.pow(0.04, dt);  // quick to light, slow to fade
          const k = heat[i];
          if (k > 0.01 || target > 0) busy = true;
          if (k < 0.02) {
            ctx!.fillStyle = 'rgba(23, 23, 23, 0.07)';
            ctx!.fillRect(px - DOT / 2, py - DOT / 2, DOT, DOT);
          } else {
            const s = DOT + Math.round(k * 7);
            ctx!.globalAlpha = 0.25 + k * 0.6;
            ctx!.fillStyle = COLORS[hue[i]];
            ctx!.fillRect(Math.round(px - s / 2), Math.round(py - s / 2), s, s);
            ctx!.globalAlpha = 1;
          }
        }
      }
      frame = busy && !still ? requestAnimationFrame(draw) : 0;
    };
    const wake = () => { if (!frame) { last = performance.now() - 16; frame = requestAnimationFrame(draw); } };

    const move = (e: PointerEvent) => {
      const r = host.getBoundingClientRect();
      pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; pointer.inside = true;
      wake();
    };
    const leave = () => { pointer.inside = false; wake(); };
    const down = (e: PointerEvent) => {
      if (still) return;
      const r = host.getBoundingClientRect();
      ripples.push({ x: e.clientX - r.left, y: e.clientY - r.top + host.scrollTop, t: performance.now() });
      wake();
    };
    const resize = () => { size(); wake(); };

    size();
    draw(performance.now());
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(host);
    if (host.firstElementChild) ro?.observe(host.lastElementChild as Element);
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerleave', leave);
    host.addEventListener('pointerdown', down);
    host.addEventListener('scroll', wake, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
      host.removeEventListener('pointerdown', down);
      host.removeEventListener('scroll', wake);
    };
  }, []);
  return <canvas ref={ref} className="pixelfield" aria-hidden="true" />;
}
