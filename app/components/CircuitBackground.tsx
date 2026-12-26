"use client";

import { useEffect, useRef } from "react";

const GRID = 80;
const PULSES = 22;
/** Milliseconds between frames: 30 a second is smooth enough for pulses this small. */
const FRAME = 1000 / 30;
const TAIL = 0.22 * GRID;
const GLOW = 12;
const COLORS = ["34,211,238", "168,85,247"];

interface Line { x1: number; y1: number; x2: number; y2: number }
interface Pulse { line: Line; t: number; speed: number; color: number }

function sprite(w: number, h: number, paint: (c: CanvasRenderingContext2D) => void) {
  const s = document.createElement("canvas");
  s.width = w;
  s.height = h;
  const c = s.getContext("2d");
  if (c) paint(c);
  return s;
}

/** The glowing head of a pulse, painted once per color. */
const headSprite = (rgb: string) => sprite(GLOW * 2, GLOW * 2, (c) => {
  const g = c.createRadialGradient(GLOW, GLOW, 0, GLOW, GLOW, GLOW);
  g.addColorStop(0, `rgba(${rgb},0.85)`);
  g.addColorStop(0.45, `rgba(${rgb},0.28)`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  c.fillStyle = g;
  c.fillRect(0, 0, GLOW * 2, GLOW * 2);
  c.beginPath();
  c.arc(GLOW, GLOW, 2.2, 0, Math.PI * 2);
  c.fillStyle = `rgba(${rgb},1)`;
  c.fill();
});

/**
 * The circuit board behind every page. The board itself never changes, so it's drawn once on its own canvas;
 * only the small areas around the moving pulses are redrawn. With Reduce Motion on, there are no pulses.
 * This file is the same in every app.
 */
export default function CircuitBackground() {
  const boardRef = useRef<HTMLCanvasElement>(null);
  const pulseRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const board = boardRef.current, top = pulseRef.current;
    const boardCtx = board?.getContext("2d"), ctx = top?.getContext("2d");
    if (!board || !top || !boardCtx || !ctx) return;

    const heads = COLORS.map(headSprite);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lines: Line[] = [];
    let pulses: Pulse[] = [];
    let dirty: [number, number, number, number][] = [];
    let width = 0, height = 0, raf = 0, last = 0;

    const newPulse = (t = 0): Pulse => ({
      line: lines[Math.floor(Math.random() * lines.length)],
      t,
      speed: 0.003 + Math.random() * 0.007,
      color: Math.random() < 0.55 ? 0 : 1,
    });

    function build() {
      width = window.innerWidth;
      // A little extra, so a phone's address bar sliding away doesn't uncover a bare strip.
      height = window.innerHeight + 120;
      for (const c of [board!, top!]) {
        c.width = width;
        c.height = height;
        c.style.width = `${width}px`;
        c.style.height = `${height}px`;
      }
      lines = [];
      dirty = [];
      const cols = Math.ceil(width / GRID) + 2, rows = Math.ceil(height / GRID) + 2;
      const g = boardCtx!;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = c * GRID, y = r * GRID;
          if (c < cols - 1 && Math.abs(Math.sin(r * 127.1 + c * 311.7)) < 0.28) lines.push({ x1: x, y1: y, x2: x + GRID, y2: y });
          if (r < rows - 1 && Math.abs(Math.sin(c * 191.3 + r * 73.5)) < 0.2) lines.push({ x1: x, y1: y, x2: x, y2: y + GRID });
        }
      }
      g.lineWidth = 1;
      g.strokeStyle = "rgba(34,211,238,0.055)";
      for (const l of lines) {
        g.beginPath();
        g.moveTo(l.x1, l.y1);
        g.lineTo(l.x2, l.y2);
        g.stroke();
      }
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (Math.abs(Math.sin(r * 53.1 + c * 97.3)) >= 0.14) continue;
          for (const [radius, alpha] of [[2.5, 0.28], [6, 0.05]]) {
            g.beginPath();
            g.arc(c * GRID, r * GRID, radius, 0, Math.PI * 2);
            g.fillStyle = `rgba(168,85,247,${alpha})`;
            g.fill();
          }
        }
      }
      pulses = lines.length ? Array.from({ length: Math.min(PULSES, lines.length) }, () => newPulse(Math.random())) : [];
    }

    function draw(now: number) {
      raf = requestAnimationFrame(draw);
      if (now - last < FRAME - 2) return;
      // Speeds are per 1/60 s. Capped, so coming back to the tab doesn't make every pulse jump.
      const step = Math.min(now - last, 100) / (1000 / 60);
      last = now;
      const c = ctx!;
      for (const [x, y, w, h] of dirty) c.clearRect(x, y, w, h);
      dirty = [];
      c.lineWidth = 1.5;
      for (let i = 0; i < pulses.length; i++) {
        let p = pulses[i];
        p.t += p.speed * step;
        if (p.t > 1.15) p = pulses[i] = newPulse();
        const t = Math.min(p.t, 1), l = p.line;
        const dx = (l.x2 - l.x1) / GRID, dy = (l.y2 - l.y1) / GRID;
        const x = l.x1 + dx * GRID * t, y = l.y1 + dy * GRID * t;
        const tail = Math.min(TAIL, GRID * t);
        const x0 = x - dx * tail, y0 = y - dy * tail;
        if (tail > 0) {
          const grad = c.createLinearGradient(x0, y0, x, y);
          grad.addColorStop(0, `rgba(${COLORS[p.color]},0)`);
          grad.addColorStop(1, `rgba(${COLORS[p.color]},0.55)`);
          c.strokeStyle = grad;
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x, y);
          c.stroke();
        }
        c.drawImage(heads[p.color], x - GLOW, y - GLOW);
        const left = Math.floor(Math.min(x - GLOW, x0)) - 1, up = Math.floor(Math.min(y - GLOW, y0)) - 1;
        dirty.push([left, up, Math.ceil(x + GLOW) + 1 - left, Math.ceil(y + GLOW) + 1 - up]);
      }
    }

    function start() {
      cancelAnimationFrame(raf);
      ctx!.clearRect(0, 0, width, height);
      dirty = [];
      if (still.matches) return;
      last = performance.now();
      raf = requestAnimationFrame(draw);
    }

    function resize() {
      // Phones fire this every time the address bar slides; only a real change needs a new board.
      if (window.innerWidth === width && window.innerHeight <= height) return;
      build();
      start();
    }

    build();
    start();
    window.addEventListener("resize", resize);
    still.addEventListener("change", start);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      still.removeEventListener("change", start);
    };
  }, []);

  const style = { position: "fixed", top: 0, left: 0, pointerEvents: "none", zIndex: 0 } as const;
  return (
    <>
      <canvas ref={boardRef} aria-hidden="true" style={style} />
      <canvas ref={pulseRef} aria-hidden="true" style={style} />
    </>
  );
}
