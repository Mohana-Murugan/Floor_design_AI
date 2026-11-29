// Turn an uploaded image into editable plan elements.
//
// A line floor plan with solid walls becomes rooms, walls and the objects inside
// the rooms. Measurements printed on the drawing are ignored; the layout is what
// is kept. Any other image — a thin-line plan, a sketch, a scan, a photo — is
// traced into editable outlines, so the drawing still lands on the canvas.

import {
  GRID, TYPES, makeId, recomputeParents, snap,
  type ElementType, type PlanElement, type PlanSize, type Point,
} from './elements';
import { readRoomNames, type RoomName } from './roomNames';
import { detectRoomsAndDoors, type Detection } from './detect';
import { measureText } from './text';

export interface ImportedPlan {
  size: PlanSize;
  elements: PlanElement[];
  /** Short summary for the status line, e.g. "5 rooms, 14 objects". */
  summary: string;
}

interface Bar {
  /** 'h' runs along x (a horizontal wall). 'v' runs along y. */
  axis: 'h' | 'v';
  /** Range across the wall's thickness. */
  p0: number;
  p1: number;
  /** Range along the wall. */
  a0: number;
  a1: number;
}

/** A gap that was closed so two rooms stay separate. `p` is the wall center. */
interface Opening {
  axis: 'h' | 'v';
  a0: number;
  a1: number;
  p: number;
}

interface Blob {
  x: number;
  y: number;
  w: number;
  h: number;
  ink: number;
  /** Room label index the blob's center falls in, or -1. */
  room: number;
}

const ROOM_COLORS = ['#1e88e5', '#00897b', '#8e24aa', '#ef6c00', '#5e35b1', '#3949ab', '#c2185b', '#6d4c41'];

const at = (x: number, y: number, w: number) => y * w + x;

function otsu(gray: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let sumB = 0, wB = 0, best = 0, threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB || wB === total) continue;
    sumB += t * hist[t];
    const wF = total - wB;
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const variance = wB * wF * (mB - mF) ** 2;
    if (variance > best) { best = variance; threshold = t; }
  }
  return threshold;
}

/** Dark pixels of a drawing. Light paper, and the pale anti-aliased halo, stay off. */
function inkMask(gray: Uint8Array, w: number, h: number): Uint8Array {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  let threshold = otsu(gray);
  // A threshold that climbs into the paper (a faint photo, a gray scan) is pulled
  // back down so only the strokes remain.
  if (threshold > 200) threshold = 200;
  const paint = (cut: number) => {
    const mask = new Uint8Array(gray.length);
    let n = 0;
    for (let i = 0; i < gray.length; i++) if (gray[i] <= cut) { mask[i] = 1; n++; }
    return { mask, n };
  };
  let { mask: ink, n: dark } = paint(threshold);
  // Faint lines that Otsu missed: keep the darkest slice of the page instead.
  if (dark < w * h * 0.004) {
    let acc = 0;
    const target = w * h * 0.08;
    let cut = 0;
    for (; cut < 250; cut++) { acc += hist[cut]; if (acc >= target) break; }
    if (cut > threshold) ({ mask: ink, n: dark } = paint(cut));
  }
  // White ink on a dark background: flip it.
  if (dark > w * h * 0.55) {
    for (let i = 0; i < ink.length; i++) ink[i] = ink[i] ? 0 : 1;
  }
  return ink;
}

interface RunBand {
  x0: number;
  x1: number;
  y0: number;
  last: number;
  samples: [number, number][];
}

/**
 * Solid rectangular bars: strokes that keep a steady thickness for a run.
 * Walls in an architectural plan are these bars; hairlines (furniture, text,
 * dimensions) never reach `minThick`.
 */
function findBars(ink: Uint8Array, w: number, h: number, axis: 'h' | 'v', minLen: number, minThick: number, maxThick: number): Bar[] {
  const horizontal = axis === 'h';
  const nScan = horizontal ? h : w;
  const length = horizontal ? w : h;
  const active: RunBand[] = [];
  const bars: Bar[] = [];

  const lineAt = (i: number, out: number[]) => {
    const n = length;
    let x = 0;
    while (x < n) {
      const idx = horizontal ? at(x, i, w) : at(i, x, w);
      if (!ink[idx]) { x++; continue; }
      const a = x;
      while (x < n) {
        const j = horizontal ? at(x, i, w) : at(i, x, w);
        if (!ink[j]) break;
        x++;
      }
      if (x - a >= minLen) out.push(a, x);
    }
  };

  for (let i = 0; i <= nScan; i++) {
    const runs: number[] = [];
    if (i < nScan) lineAt(i, runs);
    const used: boolean[] = active.map(() => false);
    for (let r = 0; r < runs.length; r += 2) {
      const a = runs[r], b = runs[r + 1];
      let best = -1, bestOv = 0;
      for (let k = 0; k < active.length; k++) {
        if (used[k]) continue;
        const ov = Math.min(b, active[k].x1) - Math.max(a, active[k].x0);
        if (ov > bestOv) { bestOv = ov; best = k; }
      }
      const band = best >= 0 ? active[best] : undefined;
      if (band && bestOv >= Math.min(b - a, band.x1 - band.x0) * 0.45) {
        used[best] = true;
        band.x0 = a; band.x1 = b; band.last = i;
        band.samples.push([a, b]);
      } else {
        active.push({ x0: a, x1: b, y0: i, last: i, samples: [[a, b]] });
        used.push(true);
      }
    }
    const still: RunBand[] = [];
    for (let k = 0; k < active.length; k++) {
      const band = active[k];
      if (k < used.length && used[k]) { still.push(band); continue; }
      const thick = band.last - band.y0 + 1;
      const xs0 = band.samples.map((s) => s[0]).sort((p, q) => p - q);
      const xs1 = band.samples.map((s) => s[1]).sort((p, q) => p - q);
      const x0 = xs0[xs0.length >> 1];
      const x1 = xs1[xs1.length >> 1];
      if (thick >= minThick && thick <= maxThick && x1 - x0 >= Math.max(minLen, thick)) {
        bars.push({ axis, p0: band.y0, p1: band.last + 1, a0: x0, a1: x1 });
      }
    }
    active.length = 0;
    for (const b of still) active.push(b);
  }
  return bars;
}

function dominantThickness(bars: Bar[]): number {
  const weight = new Map<number, number>();
  for (const b of bars) {
    const t = b.p1 - b.p0;
    weight.set(t, (weight.get(t) ?? 0) + (b.a1 - b.a0));
  }
  let bestT = 0, bestW = 0;
  for (const [t, wt] of weight) if (wt > bestW) { bestW = wt; bestT = t; }
  return bestT;
}

/** Share of a gap that still has strokes on the wall center (a window, or a thin bit of wall). */
function coverage(ink: Uint8Array, w: number, h: number, horizontal: boolean, p: number, a0: number, a1: number): number {
  const pc = Math.round(p);
  if (a1 <= a0) return 0;
  let hit = 0, total = 0;
  if (horizontal) {
    const y0 = Math.max(0, pc - 2), y1 = Math.min(h, pc + 3);
    const x0 = Math.max(0, a0), x1 = Math.min(w, a1);
    for (let x = x0; x < x1; x++) {
      total++;
      for (let y = y0; y < y1; y++) if (ink[at(x, y, w)]) { hit++; break; }
    }
  } else {
    const x0 = Math.max(0, pc - 2), x1 = Math.min(w, pc + 3);
    const y0 = Math.max(0, a0), y1 = Math.min(h, a1);
    for (let y = y0; y < y1; y++) {
      total++;
      for (let x = x0; x < x1; x++) if (ink[at(x, y, w)]) { hit++; break; }
    }
  }
  return total ? hit / total : 0;
}

/**
 * Join collinear bars across a door or a window. A wide empty opening is left
 * open — that is a real passage, not a door. Closed gaps that were empty and
 * door-sized are recorded so a door can be drawn there.
 */
function bridge(bars: Bar[], ink: Uint8Array, w: number, h: number, doorMax: number, windowMax: number, openings: Opening[]): Bar[] {
  if (!bars.length) return [];
  const horizontal = bars[0].axis === 'h';
  const sorted = bars.map((b) => ({ ...b })).sort((a, b) => (a.p0 + a.p1) - (b.p0 + b.p1) || a.a0 - b.a0);
  const bands: { c: number; bars: Bar[] }[] = [];
  for (const bar of sorted) {
    const c = (bar.p0 + bar.p1) / 2;
    const band = bands.find((b) => Math.abs(c - b.c) <= 8);
    if (band) { band.bars.push(bar); band.c = band.bars.reduce((s, b) => s + (b.p0 + b.p1) / 2, 0) / band.bars.length; }
    else bands.push({ c, bars: [bar] });
  }
  const out: Bar[] = [];
  for (const band of bands) {
    const group = band.bars.sort((a, b) => a.a0 - b.a0);
    let cur = group[0];
    for (let i = 1; i < group.length; i++) {
      const nxt = group[i];
      const gap = nxt.a0 - cur.a1;
      if (gap <= 4) {
        cur = { ...cur, p0: Math.min(cur.p0, nxt.p0), p1: Math.max(cur.p1, nxt.p1), a1: Math.max(cur.a1, nxt.a1) };
        continue;
      }
      const cover = coverage(ink, w, h, horizontal, band.c, cur.a1, nxt.a0);
      const door = gap <= doorMax && cover < 0.45;
      const window = gap <= windowMax && cover >= 0.45;
      if (door || window) {
        if (door && gap >= 10) openings.push({ axis: cur.axis, a0: cur.a1, a1: nxt.a0, p: band.c });
        cur = { ...cur, p0: Math.min(cur.p0, nxt.p0), p1: Math.max(cur.p1, nxt.p1), a1: nxt.a1 };
      } else {
        out.push(cur);
        cur = nxt;
      }
    }
    out.push(cur);
  }
  return out;
}

function footprint(bars: Bar[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of bars) {
    if (b.axis === 'h') { x0 = Math.min(x0, b.a0); x1 = Math.max(x1, b.a1); y0 = Math.min(y0, b.p0); y1 = Math.max(y1, b.p1); }
    else { x0 = Math.min(x0, b.p0); x1 = Math.max(x1, b.p1); y0 = Math.min(y0, b.a0); y1 = Math.max(y1, b.a1); }
  }
  return { x0, y0, x1, y1 };
}

/**
 * Exterior walls are sometimes a single thin line (the porch in many plans)
 * continuing a thick wall. Extend the thick bar along that line, but never
 * past the thick-wall footprint — dimension strings run just outside it.
 */
function absorbThin(bars: Bar[], ink: Uint8Array, w: number, h: number): void {
  const box = footprint(bars);
  for (const axis of ['h', 'v'] as const) {
    const thin = findBars(ink, w, h, axis, 36, 2, 3);
    const thick = bars.filter((b) => b.axis === axis);
    for (const s of thin) {
      const pc = (s.p0 + s.p1) / 2;
      let a0 = s.a0, a1 = s.a1;
      if (axis === 'h') {
        if (pc < box.y0 || pc > box.y1) continue;
        a0 = Math.max(a0, box.x0); a1 = Math.min(a1, box.x1);
      } else {
        if (pc < box.x0 || pc > box.x1) continue;
        a0 = Math.max(a0, box.y0); a1 = Math.min(a1, box.y1);
      }
      if (a1 - a0 < 20) continue;
      for (const t of thick) {
        if (Math.abs(pc - (t.p0 + t.p1) / 2) > 4) continue;
        const overlaps = a1 >= t.a0 && a0 <= t.a1;
        const gap = overlaps ? 0 : Math.max(0, a0 - t.a1, t.a0 - a1);
        if (gap <= 14) { t.a0 = Math.min(t.a0, a0); t.a1 = Math.max(t.a1, a1); break; }
      }
    }
  }
}

/** Pull a wall end across a door-sized hole so it meets the cross wall, and record the door. */
function closeDoorHoles(bars: Bar[], doorMax: number, openings: Opening[]): void {
  const horiz = bars.filter((b) => b.axis === 'h');
  const vert = bars.filter((b) => b.axis === 'v');
  for (const hz of horiz) {
    for (const v of vert) {
      const vx = (v.p0 + v.p1) / 2;
      if (v.a1 < hz.p0 - 8 || v.a0 > hz.p1 + 8) continue;
      if (hz.a0 - doorMax <= vx && vx < hz.a0) {
        if (hz.a0 - vx >= 12) openings.push({ axis: 'h', a0: vx, a1: hz.a0, p: (hz.p0 + hz.p1) / 2 });
        hz.a0 = Math.floor(vx);
      }
      if (hz.a1 < vx && vx <= hz.a1 + doorMax) {
        if (vx - hz.a1 >= 12) openings.push({ axis: 'h', a0: hz.a1, a1: vx, p: (hz.p0 + hz.p1) / 2 });
        hz.a1 = Math.ceil(vx);
      }
    }
  }
  for (const v of vert) {
    for (const hz of horiz) {
      const hy = (hz.p0 + hz.p1) / 2;
      if (hz.a1 < v.p0 - 8 || hz.a0 > v.p1 + 8) continue;
      if (v.a0 - doorMax <= hy && hy < v.a0) {
        if (v.a0 - hy >= 12) openings.push({ axis: 'v', a0: hy, a1: v.a0, p: (v.p0 + v.p1) / 2 });
        v.a0 = Math.floor(hy);
      }
      if (v.a1 < hy && hy <= v.a1 + doorMax) {
        if (hy - v.a1 >= 12) openings.push({ axis: 'v', a0: v.a1, a1: hy, p: (v.p0 + v.p1) / 2 });
        v.a1 = Math.ceil(hy);
      }
    }
  }
}

/** Make corners and T-junctions actually touch, so the flood fill can't leak. */
function joinCorners(bars: Bar[], reach: number): void {
  const horiz = bars.filter((b) => b.axis === 'h');
  const vert = bars.filter((b) => b.axis === 'v');
  for (const hz of horiz) {
    const hy = (hz.p0 + hz.p1) / 2;
    for (const v of vert) {
      const vx = (v.p0 + v.p1) / 2;
      if (vx < hz.a0 - reach || vx > hz.a1 + reach) continue;
      if (hy < v.a0 - reach || hy > v.a1 + reach) continue;
      hz.a0 = Math.min(hz.a0, Math.floor(vx));
      hz.a1 = Math.max(hz.a1, Math.ceil(vx));
      v.a0 = Math.min(v.a0, Math.floor(hy));
      v.a1 = Math.max(v.a1, Math.ceil(hy));
    }
  }
}

function endpointHits(bar: Bar, others: Bar[], tol: number): number {
  const ends = bar.axis === 'h'
    ? [[bar.a0, (bar.p0 + bar.p1) / 2], [bar.a1, (bar.p0 + bar.p1) / 2]]
    : [[(bar.p0 + bar.p1) / 2, bar.a0], [(bar.p0 + bar.p1) / 2, bar.a1]];
  let hits = 0;
  for (const [x, y] of ends) {
    const near = others.some((o) => {
      if (o === bar) return false;
      const rx0 = o.axis === 'h' ? o.a0 : o.p0, rx1 = o.axis === 'h' ? o.a1 : o.p1;
      const ry0 = o.axis === 'h' ? o.p0 : o.a0, ry1 = o.axis === 'h' ? o.p1 : o.a1;
      return x >= rx0 - tol && x <= rx1 + tol && y >= ry0 - tol && y <= ry1 + tol;
    });
    if (near) hits++;
  }
  return hits;
}

/** Drop a short stub that doesn't connect two walls (a heavy stair line, a blot). */
function dropSpurs(bars: Bar[], thick: number): Bar[] {
  return bars.filter((b) => {
    const len = b.a1 - b.a0;
    if (len >= thick * 8) return true;
    return endpointHits(b, bars, thick) >= 2;
  });
}

/** Pull a bar end back off a thin tail (a dimension line continuing past the wall). */
function trimThinTails(bars: Bar[], ink: Uint8Array, w: number, h: number, minThick: number): void {
  const solid = (b: Bar, along: number) => {
    const pc = Math.round((b.p0 + b.p1) / 2);
    const half = Math.max(2, Math.round((b.p1 - b.p0) / 2));
    let n = 0;
    if (b.axis === 'h') {
      for (let y = pc - half; y <= pc + half; y++) if (y >= 0 && y < h && along >= 0 && along < w && ink[at(along, y, w)]) n++;
    } else {
      for (let x = pc - half; x <= pc + half; x++) if (x >= 0 && x < w && along >= 0 && along < h && ink[at(x, along, w)]) n++;
    }
    return n >= minThick * 0.55;
  };
  for (const b of bars) {
    while (b.a1 - b.a0 > 8 && !solid(b, b.a1 - 1)) b.a1--;
    while (b.a1 - b.a0 > 8 && !solid(b, b.a0)) b.a0++;
  }
}

function paint(mask: Uint8Array, w: number, h: number, bars: Bar[]): void {
  for (const b of bars) {
    if (b.axis === 'h') {
      const y0 = Math.max(0, b.p0), y1 = Math.min(h, b.p1);
      const x0 = Math.max(0, b.a0), x1 = Math.min(w, b.a1);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[at(x, y, w)] = 1;
    } else {
      const x0 = Math.max(0, b.p0), x1 = Math.min(w, b.p1);
      const y0 = Math.max(0, b.a0), y1 = Math.min(h, b.a1);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[at(x, y, w)] = 1;
    }
  }
}

function dilate(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[at(x, y, w)]) continue;
    const y0 = Math.max(0, y - radius), y1 = Math.min(h - 1, y + radius);
    const x0 = Math.max(0, x - radius), x1 = Math.min(w - 1, x + radius);
    for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) out[at(xx, yy, w)] = 1;
  }
  return out;
}

/** 4-connected labels. Returns the label count; label 0 is background. */
function labelMask(mask: Uint8Array, w: number, h: number, foreground: number): { labels: Int32Array; count: number } {
  const labels = new Int32Array(mask.length);
  const queue = new Int32Array(mask.length);
  let count = 0;
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== foreground || labels[start]) continue;
    count++;
    let head = 0, tail = 0;
    queue[tail++] = start;
    labels[start] = count;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w, y = (i - x) / w;
      const nbrs = [x > 0 ? i - 1 : -1, x + 1 < w ? i + 1 : -1, y > 0 ? i - w : -1, y + 1 < h ? i + w : -1];
      for (const n of nbrs) {
        if (n >= 0 && mask[n] === foreground && !labels[n]) { labels[n] = count; queue[tail++] = n; }
      }
    }
  }
  return { labels, count };
}

/** 8-connected labels, so a diagonal stroke stays one shape instead of a trail of pixels. */
function labelMask8(mask: Uint8Array, w: number, h: number): { labels: Int32Array; count: number } {
  const labels = new Int32Array(mask.length);
  const queue = new Int32Array(mask.length);
  let count = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    count++;
    let head = 0, tail = 0;
    queue[tail++] = start;
    labels[start] = count;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const n = at(xx, yy, w);
        if (mask[n] && !labels[n]) { labels[n] = count; queue[tail++] = n; }
      }
    }
  }
  return { labels, count };
}

function floodExterior(wall: Uint8Array, w: number, h: number): Uint8Array {
  const ext = new Uint8Array(wall.length);
  const queue = new Int32Array(wall.length);
  let tail = 0;
  const push = (x: number, y: number) => {
    const i = at(x, y, w);
    if (wall[i] || ext[i]) return;
    ext[i] = 1;
    queue[tail++] = i;
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  let head = 0;
  while (head < tail) {
    const i = queue[head++];
    const x = i % w, y = (i - x) / w;
    if (x > 0) push(x - 1, y);
    if (x + 1 < w) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < h) push(x, y + 1);
  }
  return ext;
}

/** Clockwise outline of one labeled region, as a walk around its pixels. */
function traceRegion(labels: Int32Array, w: number, h: number, id: number, seed?: number): Point[] {
  let sx = -1, sy = -1;
  if (seed !== undefined && seed >= 0 && labels[seed] === id) { sx = seed % w; sy = (seed - sx) / w; }
  else for (let y = 0; y < h && sx < 0; y++) for (let x = 0; x < w; x++) if (labels[at(x, y, w)] === id) { sx = x; sy = y; break; }
  if (sx < 0) return [];
  const nx = [1, 1, 0, -1, -1, -1, 0, 1];
  const ny = [0, 1, 1, 1, 0, -1, -1, -1];
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && labels[at(x, y, w)] === id;
  const pts: Point[] = [[sx, sy]];
  let x = sx, y = sy, back = 4;
  const limit = w * h;
  for (let step = 0; step < limit; step++) {
    let found = -1;
    for (let i = 1; i <= 8; i++) {
      const k = (back + i) % 8;
      if (on(x + nx[k], y + ny[k])) { found = k; break; }
    }
    if (found < 0) break;
    x += nx[found]; y += ny[found];
    back = (found + 5) % 8;
    if (x === sx && y === sy) break;
    pts.push([x, y]);
  }
  return pts;
}

/** Keep the pixels where the walk turns. Pixel-straight runs collapse to their ends. */
function turnPoints(pts: Point[]): Point[] {
  const n = pts.length;
  if (n < 4) return pts.slice();
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (cross !== 0) out.push(b);
  }
  return out.length >= 3 ? out : pts.slice();
}

/** Collapse centerlines that are really the same wall seen a pixel or two apart. */
function clusterCenters(values: number[], tol: number): number[] {
  if (!values.length) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  let group = [sorted[0]];
  const flush = () => { out.push(group.reduce((s, v) => s + v, 0) / group.length); };
  for (const v of sorted.slice(1)) {
    if (v - group[0] <= tol) group.push(v);
    else { flush(); group = [v]; }
  }
  flush();
  return out;
}

/**
 * A traced outline sometimes steps one pixel off a wall and then walks back.
 * Drop those out-and-back tips so the room is the space the walls actually enclose.
 */
function removeSpikes(pts: Point[]): Point[] {
  const p = pts.slice();
  let changed = true;
  while (changed && p.length > 4) {
    changed = false;
    for (let i = 0; i < p.length; i++) {
      const n = p.length;
      const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n];
      const abx = b[0] - a[0], aby = b[1] - a[1];
      const bcx = c[0] - b[0], bcy = c[1] - b[1];
      const cross = abx * bcy - aby * bcx;
      const dot = abx * bcx + aby * bcy;
      const ab = Math.hypot(abx, aby), bc = Math.hypot(bcx, bcy);
      const collinear = Math.abs(cross) <= Math.max(1, ab * bc) * 0.08;
      // A point sitting on the straight line through its neighbors, or a tip the
      // outline walked out to and straight back from.
      if (n > 4 && (Math.min(ab, bc) < 1.5 || (collinear && dot <= 0) || (collinear && Math.min(ab, bc) < 3))) {
        p.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return p;
}

function nearest(values: number[], v: number, tol: number): number | null {
  let best = Infinity, pick: number | null = null;
  for (const c of values) {
    const d = Math.abs(c - v);
    if (d < best && d <= tol) { best = d; pick = c; }
  }
  return pick;
}

/**
 * Pull the outline onto the wall centerlines. Both faces of a wall, and the two
 * rooms that share it, land on the same line, so partitions meet exactly.
 */
function snapToWalls(pts: Point[], hCenters: number[], vCenters: number[], tol: number): Point[] {
  const snapped = pts.map(([x, y]): Point => {
    const nx = nearest(vCenters, x, tol) ?? x;
    const ny = nearest(hCenters, y, tol) ?? y;
    return [nx, ny];
  });
  const dedup: Point[] = [];
  for (const p of snapped) {
    const last = dedup[dedup.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) dedup.push(p);
  }
  if (dedup.length > 1) {
    const a = dedup[0], b = dedup[dedup.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) dedup.pop();
  }
  const clean: Point[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const n = dedup.length;
    const a = dedup[(i + n - 1) % n], b = dedup[i], c = dedup[(i + 1) % n];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (cross !== 0) clean.push(b);
  }
  return clean.length >= 3 ? clean : dedup;
}

function polygonArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

function pointInPoly(x: number, y: number, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

interface RoomPoly { pts: Point[]; area: number }

function roomsFromMask(interior: Uint8Array, w: number, h: number, minArea: number, hCenters: number[], vCenters: number[], tol: number): RoomPoly[] {
  const { labels, count } = labelMask(interior, w, h, 1);
  const rooms: RoomPoly[] = [];
  for (let id = 1; id <= count; id++) {
    let area = 0;
    for (let i = 0; i < labels.length; i++) if (labels[i] === id) area++;
    if (area < minArea) continue;
    const outline = removeSpikes(snapToWalls(turnPoints(traceRegion(labels, w, h, id)), hCenters, vCenters, tol));
    const a = polygonArea(outline);
    if (outline.length >= 4 && a > minArea * 0.5) rooms.push({ pts: outline, area: a });
  }
  rooms.sort((p, q) => {
    const cy = (r: RoomPoly) => r.pts.reduce((s, pt) => s + pt[1], 0) / r.pts.length;
    const cx = (r: RoomPoly) => r.pts.reduce((s, pt) => s + pt[0], 0) / r.pts.length;
    return cy(p) - cy(q) || cx(p) - cx(q);
  });
  return rooms;
}

function countInk(ink: Uint8Array, w: number, h: number, x0: number, y0: number, bw: number, bh: number): number {
  const x1 = Math.min(w, Math.max(0, Math.floor(x0 + bw)));
  const y1 = Math.min(h, Math.max(0, Math.floor(y0 + bh)));
  const xs = Math.max(0, Math.floor(x0)), ys = Math.max(0, Math.floor(y0));
  let n = 0;
  for (let y = ys; y < y1; y++) for (let x = xs; x < x1; x++) if (ink[at(x, y, w)]) n++;
  return n;
}

/** Parallel strokes across a box: stairs read as many evenly stacked lines. */
function linePeaks(ink: Uint8Array, w: number, h: number, x: number, y: number, bw: number, bh: number): number {
  const inside = (xx: number, yy: number) => xx >= 0 && yy >= 0 && xx < w && yy < h && ink[at(xx, yy, w)];
  const peaks = (horizontal: boolean) => {
    const n = horizontal ? bh : bw;
    const other = horizontal ? bw : bh;
    let runs = 0, on = false;
    for (let i = 0; i < n; i++) {
      let hit = 0;
      if (horizontal) { const yy = y + i; for (let xx = x; xx < x + bw; xx++) if (inside(xx, yy)) hit++; }
      else { const xx = x + i; for (let yy = y; yy < y + bh; yy++) if (inside(xx, yy)) hit++; }
      const solid = hit > Math.max(3, other * 0.35);
      if (solid && !on) runs++;
      on = solid;
    }
    return runs;
  };
  return Math.max(peaks(true), peaks(false));
}

/**
 * Quarter-circle door swing. Returns the hinge corner (0 nw, 1 ne, 2 sw, 3 se)
 * when the stroke fits an arc from that corner, else -1.
 */
function doorHinge(ink: Uint8Array, w: number, x: number, y: number, bw: number, bh: number): number {
  const pts: Point[] = [];
  for (let yy = y; yy < y + bh; yy++) for (let xx = x; xx < x + bw; xx++) if (ink[at(xx, yy, w)]) pts.push([xx - x, yy - y]);
  if (pts.length < 20) return -1;
  const corners: Point[] = [[0, 0], [bw - 1, 0], [0, bh - 1], [bw - 1, bh - 1]];
  let best = -1, bestN = 0;
  const minSide = Math.min(bw, bh), maxSide = Math.max(bw, bh);
  for (let c = 0; c < 4; c++) {
    const [cx, cy] = corners[c];
    const dist = pts.map(([px, py]) => Math.hypot(px - cx, py - cy));
    const maxD = Math.max(...dist);
    const outer = dist.filter((d) => d > maxD * 0.72);
    if (outer.length < 12) continue;
    const mean = outer.reduce((s, d) => s + d, 0) / outer.length;
    const variance = outer.reduce((s, d) => s + (d - mean) ** 2, 0) / outer.length;
    const cv = Math.sqrt(variance) / mean;
    const angles = pts.map(([px, py]) => Math.atan2(py - cy, px - cx)).sort((a, b) => a - b);
    const span = angles[angles.length - 1] - angles[0];
    const radiusOk = mean >= minSide * 0.55 && mean <= maxSide * 1.25;
    if (cv < 0.12 && span > 1.15 && span < 2.15 && radiusOk && outer.length > bestN) {
      bestN = outer.length; best = c;
    }
  }
  return best;
}

function collectBlobs(detail: Uint8Array, w: number, h: number, rooms: RoomPoly[]): Blob[] {
  const grown = dilate(detail, w, h, 1);
  const { labels, count } = labelMask(grown, w, h, 1);
  const blobs: Blob[] = [];
  for (let id = 1; id <= count; id++) {
    let x0 = w, y0 = h, x1 = 0, y1 = 0, inkN = 0;
    for (let i = 0; i < labels.length; i++) if (labels[i] === id) {
      const x = i % w, y = (i - x) / w;
      if (detail[i]) inkN++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const unit = Math.min(w, h) / 700;
    if (inkN < Math.max(8, 18 * unit * unit) || bw < 8 * unit || bh < 6 * unit) continue;
    const cx = x0 + bw / 2, cy = y0 + bh / 2;
    let room = -1;
    for (let r = 0; r < rooms.length; r++) if (pointInPoly(cx, cy, rooms[r].pts)) { room = r; break; }
    if (room < 0) continue;
    blobs.push({ x: x0, y: y0, w: bw, h: bh, ink: inkN, room });
  }
  return blobs.filter((b) => !isText(b, Math.min(w, h) / 700));
}

/** Words and numbers: a short, wide, loosely filled band. A solid furniture line is dense, so it stays. */
function isText(b: Blob, unit: number): boolean {
  const density = b.ink / (b.w * b.h);
  const band = 16 * unit;
  if (b.h <= band && b.w >= b.h * 2.2 && density < 0.62) return true;
  if (b.w <= band && b.h >= b.w * 2.2 && density < 0.62) return true;
  if (Math.max(b.w, b.h) < 15 * unit && b.ink < 70 * unit * unit) return true;
  return false;
}

function overlaps(a: Blob, x: number, y: number, bw: number, bh: number): boolean {
  return a.x < x + bw && a.x + a.w > x && a.y < y + bh && a.y + a.h > y;
}

interface Frame {
  /** Ink bounds in image pixels, and the scale that mapped them onto the plan. */
  x0: number;
  y0: number;
  scale: number;
  margin: number;
}

interface Built {
  elements: PlanElement[];
  rooms: number;
  objects: number;
  size: PlanSize;
  frame: Frame;
}

/**
 * An oval table is often drawn with its chairs touching it, so they arrive as
 * one blob. Split the chairs off the oval and return each chair's own box.
 * A plain table, a bed, or a sofa does not have several compact bumps around
 * an oval, and comes back unchanged.
 */
function seatsAround(ink: Uint8Array, w: number, h: number, blob: Blob): { table: Blob; seats: Blob[] } | null {
  const x1 = Math.min(w - 1, blob.x + blob.w - 1);
  const y1 = Math.min(h - 1, blob.y + blob.h - 1);
  const pts: Point[] = [];
  for (let y = blob.y; y <= y1; y++) {
    for (let x = blob.x; x <= x1; x++) if (ink[at(x, y, w)]) pts.push([x, y]);
  }
  if (pts.length < 40) return null;
  let cx = 0, cy = 0;
  for (const [x, y] of pts) { cx += x; cy += y; }
  cx /= pts.length; cy /= pts.length;
  const band = Math.max(8, Math.round(Math.min(blob.w, blob.h) * 0.12));
  const horiz: number[] = [];
  const vert: number[] = [];
  for (const [x, y] of pts) {
    if (Math.abs(y - cy) < band) horiz.push(Math.abs(x - cx));
    if (Math.abs(x - cx) < band) vert.push(Math.abs(y - cy));
  }
  const core = (values: number[]) => {
    if (values.length < 4) return 0;
    values.sort((a, b) => a - b);
    const cut = values.slice(0, Math.max(1, Math.floor(values.length * 0.72)));
    return cut[Math.floor(cut.length / 2)];
  };
  const rx = core(horiz), ry = core(vert);
  if (rx < 8 || ry < 8) return null;
  if (rx * 2 < blob.w * 0.4 || ry * 2 < blob.h * 0.4) return null;

  const outside = new Set<string>();
  for (const [x, y] of pts) {
    const nx = (x - cx) / rx, ny = (y - cy) / ry;
    if (nx * nx + ny * ny > 1.35) outside.add(`${x},${y}`);
  }
  if (outside.size < 24) return null;

  const seats: Blob[] = [];
  const seen = new Set<string>();
  for (const key of outside) {
    if (seen.has(key)) continue;
    const stack = [key];
    seen.add(key);
    let sx0 = Infinity, sy0 = Infinity, sx1 = 0, sy1 = 0, n = 0;
    let sumX = 0, sumY = 0;
    while (stack.length) {
      const cur = stack.pop()!;
      const comma = cur.indexOf(',');
      const x = Number(cur.slice(0, comma));
      const y = Number(cur.slice(comma + 1));
      n++; sumX += x; sumY += y;
      if (x < sx0) sx0 = x; if (x > sx1) sx1 = x;
      if (y < sy0) sy0 = y; if (y > sy1) sy1 = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const next = `${x + dx},${y + dy}`;
        if (outside.has(next) && !seen.has(next)) { seen.add(next); stack.push(next); }
      }
    }
    const sw = sx1 - sx0 + 1, sh = sy1 - sy0 + 1;
    const scx = sumX / n, scy = sumY / n;
    const reach = Math.hypot((scx - cx) / rx, (scy - cy) / ry);
    if (n < 12 || sw < 6 || sh < 6 || reach > 2.2) continue;
    if (Math.max(sw, sh) > Math.min(rx, ry) * 1.3) return null;
    seats.push({ x: sx0, y: sy0, w: sw, h: sh, ink: n, room: blob.room });
  }
  if (seats.length < 2 || seats.length > 10) return null;
  return {
    table: { x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2, ink: pts.length, room: blob.room },
    seats,
  };
}

function buildPlan(rooms: RoomPoly[], bars: Bar[], openings: Opening[], blobs: Blob[], ink: Uint8Array, w: number, h: number, thick: number): Built {
  // Sizes below were tuned on a drawing about 700px on its short side. Scale them
  // so a smaller scan and a larger one classify the same furniture.
  const unit = Math.min(w, h) / 700;
  const unit2 = unit * unit;
  // Fit the building, not the page margin or the title, into the plan.
  const box = footprint(bars);
  const bw = Math.max(1, box.x1 - box.x0), bh = Math.max(1, box.y1 - box.y0);
  const scale = 1000 / Math.max(bw, bh);
  const margin = 40;
  const mapX = (x: number) => snap(margin + (x - box.x0) * scale);
  const mapY = (y: number) => snap(margin + (y - box.y0) * scale);
  const mapPt = (p: Point): Point => [mapX(p[0]), mapY(p[1])];

  const els: PlanElement[] = [];
  const wallStroke = Math.max(4, Math.round(thick * scale));

  rooms.forEach((room, i) => {
    const pts = room.pts.map(mapPt);
    // Drop a vertex that landed on its neighbor after snapping to the grid.
    const uniq: Point[] = [];
    for (const p of pts) {
      const last = uniq[uniq.length - 1];
      if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1) uniq.push(p);
    }
    if (uniq.length >= 2 && Math.hypot(uniq[0][0] - uniq[uniq.length - 1][0], uniq[0][1] - uniq[uniq.length - 1][1]) <= 1) uniq.pop();
    if (uniq.length < 4) return;
    els.push({
      id: makeId('room', els), type: 'room', label: `Room ${i + 1}`, color: ROOM_COLORS[i % ROOM_COLORS.length],
      parentId: null, points: uniq,
    });
  });
  const roomCount = els.length;

  for (const bar of bars) {
    const c = (bar.p0 + bar.p1) / 2;
    const pts: Point[] = bar.axis === 'h'
      ? [mapPt([bar.a0, c]), mapPt([bar.a1, c])]
      : [mapPt([c, bar.a0]), mapPt([c, bar.a1])];
    if (Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) < GRID) continue;
    els.push({
      id: makeId('wall', els), type: 'wall', label: 'Wall', hideLabel: true, color: '#37474f',
      parentId: null, strokeWidth: wallStroke, points: pts,
    });
  }

  // Doors from closed gaps, plus any quarter-circle swing the gap detector missed.
  const doorBoxes: { x: number; y: number; w: number; h: number }[] = [];
  const addDoor = (x: number, y: number, dw: number, dh: number) => {
    if (dw < 8 * unit || dh < 8 * unit) return;
    if (doorBoxes.some((d) => d.x < x + dw && d.x + d.w > x && d.y < y + dh && d.y + d.h > y)) return;
    doorBoxes.push({ x, y, w: dw, h: dh });
    els.push({
      id: makeId('door', els), type: 'door', label: 'Door', color: TYPES.door.color, parentId: null,
      x: mapX(x), y: mapY(y), w: Math.max(GRID, snap(dw * scale)), h: Math.max(GRID, snap(dh * scale)),
    });
  };

  for (const op of openings) {
    const len = op.a1 - op.a0;
    if (len < thick * 1.5 || len > thick * 14) continue;
    const depth = len;
    if (op.axis === 'h') {
      const above = countInk(ink, w, h, op.a0, op.p - depth, len, depth);
      const below = countInk(ink, w, h, op.a0, op.p, len, depth);
      const y = below >= above ? op.p : op.p - depth;
      addDoor(op.a0, y, len, depth);
    } else {
      const left = countInk(ink, w, h, op.p - depth, op.a0, depth, len);
      const right = countInk(ink, w, h, op.p, op.a0, depth, len);
      const x = right >= left ? op.p : op.p - depth;
      addDoor(x, op.a0, depth, len);
    }
  }

  const largest = rooms.reduce((m, r) => Math.max(m, r.area), 0);

  const pushBox = (type: ElementType, label: string, b: Blob, shape?: 'ellipse') => {
    els.push({
      id: makeId(type, els), type, label, color: TYPES[type].color, parentId: null,
      x: mapX(b.x), y: mapY(b.y),
      w: Math.max(GRID, snap(b.w * scale)), h: Math.max(GRID, snap(b.h * scale)),
      ...(shape ? { shape } : {}),
    });
  };

  for (const blob of blobs) {
    if (doorBoxes.some((d) => overlaps(blob, d.x - 4, d.y - 4, d.w + 8, d.h + 8))) continue;
    // A door swing is a quarter circle: nearly square, lightly drawn, and not a stack of lines.
    const hinge = doorHinge(ink, w, blob.x, blob.y, blob.w, blob.h);
    const blobAspect = Math.max(blob.w, blob.h) / Math.max(1, Math.min(blob.w, blob.h));
    const blobPeaks = linePeaks(ink, w, h, blob.x, blob.y, blob.w, blob.h);
    if (hinge >= 0 && blobAspect < 1.3 && blobAspect > 0.75 && blobPeaks <= 3
      && blob.ink / (blob.w * blob.h) < 0.22 && Math.max(blob.w, blob.h) < Math.min(w, h) * 0.16) {
      addDoor(blob.x, blob.y, blob.w, blob.h);
      continue;
    }
    const peaks = blobPeaks;
    const aspect = blobAspect;
    const area = blob.w * blob.h;
    const inSmallRoom = rooms[blob.room] && rooms[blob.room].area < largest * 0.55;
    if (peaks >= 5 && Math.min(blob.w, blob.h) >= 26 * unit && Math.max(blob.w, blob.h) >= 46 * unit) {
      // A long shallow run of lines along a wall is a counter. A flight of stairs
      // is a deeper block of treads, so its sides are much closer in length.
      if (aspect >= 2) pushBox('counter', 'Counter', blob);
      else pushBox('stairs', 'Stairs', blob);
      continue;
    }
    if (area >= 1600 * unit2 && aspect >= 1.25) {
      if (inSmallRoom && aspect >= 1.35) { pushBox('bed', 'Bed', blob); continue; }
      if (!inSmallRoom && aspect >= 1.45 && area < largest * 0.05) { pushBox('sofa', 'Sofa', blob); continue; }
      if (aspect < 1.7) {
        const around = aspect < 1.55 ? seatsAround(ink, w, h, blob) : null;
        if (around) {
          pushBox('table', 'Table', around.table, 'ellipse');
          for (const seat of around.seats) pushBox('seat', 'Seat', seat);
        } else {
          pushBox('table', 'Table', blob, aspect < 1.55 ? 'ellipse' : undefined);
        }
        continue;
      }
      pushBox('table', 'Table', blob);
      continue;
    }
    // A small mark that is not a chair around a table is a letter, a tick, or a
    // fragment. Leaving it out keeps seats from landing all over the room.
    if (Math.max(blob.w, blob.h) <= 46 * unit) continue;
    pushBox('table', 'Table', blob);
  }

  let maxX = margin, maxY = margin;
  for (const el of els) {
    if (el.points) for (const [x, y] of el.points) { maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    else { maxX = Math.max(maxX, el.x + el.w); maxY = Math.max(maxY, el.y + el.h); }
  }
  const size: PlanSize = { w: snap(maxX + margin), h: snap(maxY + margin) };
  const objects = els.filter((e) => e.type !== 'room' && e.type !== 'wall').length;
  return {
    elements: recomputeParents(els), rooms: roomCount, objects, size,
    frame: { x0: box.x0, y0: box.y0, scale, margin },
  };
}

/**
 * Walls are the solid bars of one thickness. Returns null when this drawing
 * doesn't have that kind of wall, so the caller can trace the strokes instead.
 */
function traceWalls(ink: Uint8Array, w: number, h: number, thick: number, minThick: number, maxThick: number, minLen: number, trim: boolean): Built | null {
  const doorMax = Math.round(thick * 11);
  const windowMax = Math.round(thick * 32);
  let bars = [...findBars(ink, w, h, 'h', minLen, minThick, maxThick), ...findBars(ink, w, h, 'v', minLen, minThick, maxThick)];
  if (bars.length < 4) return null;

  const openings: Opening[] = [];
  const horiz = bridge(bars.filter((b) => b.axis === 'h'), ink, w, h, doorMax, windowMax, openings);
  const vert = bridge(bars.filter((b) => b.axis === 'v'), ink, w, h, doorMax, windowMax, openings);
  bars = [...horiz, ...vert];
  absorbThin(bars, ink, w, h);
  closeDoorHoles(bars, doorMax, openings);
  joinCorners(bars, Math.round(thick * 3));
  bars = dropSpurs(bars, thick);
  if (trim) trimThinTails(bars, ink, w, h, Math.max(4, thick * 0.7));

  const wall = new Uint8Array(w * h);
  paint(wall, w, h, bars);
  const sealed = dilate(wall, w, h, Math.max(1, Math.round(thick * 0.28)));
  const exterior = floodExterior(sealed, w, h);
  const interior = new Uint8Array(w * h);
  for (let i = 0; i < interior.length; i++) if (!sealed[i] && !exterior[i]) interior[i] = 1;

  let interiorPx = 0;
  for (let i = 0; i < interior.length; i++) if (interior[i]) interiorPx++;
  const hCenters = clusterCenters(bars.filter((b) => b.axis === 'h').map((b) => (b.p0 + b.p1) / 2), thick * 0.8);
  const vCenters = clusterCenters(bars.filter((b) => b.axis === 'v').map((b) => (b.p0 + b.p1) / 2), thick * 0.8);
  // Small rooms (a closet, a bath) stay; thin cavities and specks do not.
  const minRoom = Math.max(Math.round(w * h * 0.0015), Math.round(interiorPx * 0.012));
  const rooms = roomsFromMask(interior, w, h, minRoom, hCenters, vCenters, thick * 1.3);
  if (!rooms.length) return null;

  const detail = new Uint8Array(w * h);
  for (let i = 0; i < detail.length; i++) if (ink[i] && !sealed[i] && interior[i]) detail[i] = 1;
  const blobs = collectBlobs(detail, w, h, rooms);
  const built = buildPlan(rooms, bars, openings, blobs, ink, w, h, thick);
  return built.rooms > 0 ? built : null;
}

function trace(ink: Uint8Array, w: number, h: number): Built | null {
  // Thickness is whatever solid bar the drawing uses for its walls. Furniture
  // and dimension lines are a pixel or two and never win this vote.
  const sample = [...findBars(ink, w, h, 'h', 16, 4, 40), ...findBars(ink, w, h, 'v', 16, 4, 40)];
  const thick = dominantThickness(sample);
  if (thick >= 4) {
    const minThick = Math.max(4, Math.round(thick * 0.6));
    const maxThick = Math.max(minThick + 2, Math.round(thick * 2.4));
    const built = traceWalls(ink, w, h, thick, minThick, maxThick, 10, true);
    if (built) return built;
  }
  // Plans drawn with a single stroke weight: the walls are only a couple of pixels wide.
  const hair = dominantThickness([...findBars(ink, w, h, 'h', 20, 2, 5), ...findBars(ink, w, h, 'v', 20, 2, 5)]);
  if (hair >= 2) {
    const built = traceWalls(ink, w, h, hair, 2, Math.max(4, Math.round(hair * 2.2)), 24, false);
    if (built && built.rooms >= 2) return built;
  }
  return null;
}

/** Douglas–Peucker. Iterative so a long outline can't blow the stack. */
function simplifyOpen(pts: Point[], eps: number): Point[] {
  const n = pts.length;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx >= 0 && maxD > eps) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: Point[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

function simplifyLoop(pts: Point[], eps: number): Point[] {
  if (pts.length < 8) return pts.slice();
  let far = 1, best = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > best) { best = d; far = i; }
  }
  if (far < 2 || far > pts.length - 2) far = Math.max(1, Math.min(pts.length - 2, Math.floor(pts.length / 2)));
  const a = simplifyOpen(pts.slice(0, far + 1), eps);
  const b = simplifyOpen(pts.slice(far).concat([pts[0]]), eps);
  const merged = a.slice(0, -1).concat(b.slice(0, -1));
  return merged.length >= 3 ? merged : pts.slice();
}

function pointLineDist(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

/** Replace a pixel staircase with one straight chord wherever the points stay within `dev`. */
function chordPoints(pts: Point[], dev: number): Point[] {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const idx: number[] = [];
  let i = 0;
  while (i < n - 1) {
    let j = i + 1;
    while (j < n - 1) {
      const a = pts[i], b = pts[j + 1];
      let ok = true;
      for (let k = i + 1; k <= j; k++) {
        if (pointLineDist(pts[k], a, b) > dev) { ok = false; break; }
      }
      if (!ok) break;
      j++;
    }
    idx.push(i);
    i = j;
  }
  if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
  return idx.map((k) => pts[k]);
}

/**
 * Turn a traced outline into straight lines. Walls that are nearly horizontal or
 * vertical become exactly that. A real diagonal, and a curve, stay a sequence of
 * straight chords instead of a pixel staircase.
 */
function straighten(pts: Point[]): Point[] {
  if (pts.length < 3) return pts.slice();
  const src = chordPoints(pts, 2.5);
  const n = src.length;
  if (n < 3) return src;
  // A circle or a diagonal stroke is mostly off-axis. Keep its straight chords
  // and don't force them onto a horizontal or vertical line.
  let axisLen = 0, totalLen = 0;
  for (let i = 0; i < n; i++) {
    const a = src[i], b = src[(i + 1) % n];
    const adx = Math.abs(b[0] - a[0]), ady = Math.abs(b[1] - a[1]);
    const len = Math.hypot(adx, ady);
    totalLen += len;
    if ((adx >= ady && ady <= Math.max(1.5, adx * 0.18)) || (ady > adx && adx <= Math.max(1.5, ady * 0.18))) axisLen += len;
  }
  if (totalLen > 0 && axisLen < totalLen * 0.65) {
    const curved: Point[] = [];
    for (const p of src) {
      const q: Point = [Math.round(p[0]), Math.round(p[1])];
      const last = curved[curved.length - 1];
      if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) <= 1.5) continue;
      curved.push(q);
    }
    if (curved.length > 1 && Math.hypot(curved[0][0] - curved[curved.length - 1][0], curved[0][1] - curved[curved.length - 1][1]) <= 1.5) curved.pop();
    return curved.length >= 3 ? curved : src;
  }
  // true = snap this edge horizontal, false = vertical, null = keep the diagonal.
  const axis: (boolean | null)[] = new Array(n);
  const lineX = new Array<number>(n);
  const lineY = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = src[i], b = src[(i + 1) % n];
    const adx = Math.abs(b[0] - a[0]), ady = Math.abs(b[1] - a[1]);
    if (adx >= ady && ady <= Math.max(1.5, adx * 0.18)) {
      axis[i] = true;
      lineY[i] = (a[1] + b[1]) / 2;
    } else if (ady > adx && adx <= Math.max(1.5, ady * 0.18)) {
      axis[i] = false;
      lineX[i] = (a[0] + b[0]) / 2;
    } else {
      axis[i] = null;
    }
  }
  // Two pieces of the same wall, running the same way, can meet a pixel apart.
  // A turn back the other way is the opposite face of the wall, so it keeps its own line.
  const dir = (i: number) => {
    const a = src[i], b = src[(i + 1) % n];
    if (axis[i] === true) return Math.sign(b[0] - a[0]);
    if (axis[i] === false) return Math.sign(b[1] - a[1]);
    return 0;
  };
  for (let pass = 0; pass < n; pass++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (axis[i] === null || axis[i] !== axis[j] || dir(i) === 0 || dir(i) !== dir(j)) continue;
      if (axis[i] === true && Math.abs(lineY[i] - lineY[j]) <= 2.5) {
        const y = (lineY[i] + lineY[j]) / 2;
        if (lineY[i] !== y || lineY[j] !== y) { lineY[i] = lineY[j] = y; changed = true; }
      } else if (axis[i] === false && Math.abs(lineX[i] - lineX[j]) <= 2.5) {
        const x = (lineX[i] + lineX[j]) / 2;
        if (lineX[i] !== x || lineX[j] !== x) { lineX[i] = lineX[j] = x; changed = true; }
      }
    }
    if (!changed) break;
  }
  const out: Point[] = [];
  const push = (x: number, y: number) => {
    const q: Point = [Math.round(x), Math.round(y)];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  };
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    const p = src[i];
    const ph = axis[prev], ch = axis[i];
    if (ph === true && ch === true) {
      push(p[0], lineY[prev]);
      if (Math.round(lineY[prev]) !== Math.round(lineY[i])) push(p[0], lineY[i]);
    } else if (ph === false && ch === false) {
      push(lineX[prev], p[1]);
      if (Math.round(lineX[prev]) !== Math.round(lineX[i])) push(lineX[i], p[1]);
    } else if (ph === true && ch === false) push(lineX[i], lineY[prev]);
    else if (ph === false && ch === true) push(lineX[prev], lineY[i]);
    else {
      const x = ch === false ? lineX[i] : ph === false ? lineX[prev] : p[0];
      const y = ch === true ? lineY[i] : ph === true ? lineY[prev] : p[1];
      push(x, y);
    }
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  const slim: Point[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) slim.push(b);
  }
  return slim.length >= 3 ? slim : out;
}

function outlineOf(labels: Int32Array, w: number, h: number, id: number, seed: number): Point[] {
  const turns = turnPoints(traceRegion(labels, w, h, id, seed));
  if (turns.length <= 2) return turns;
  const straight = straighten(turns);
  if (straight.length <= 4) return straight;
  let pts = simplifyLoop(straight, 1.35);
  if (pts.length > 280) pts = simplifyLoop(pts, 2.6);
  return straighten(pts);
}

/**
 * Trace whatever is drawn: every stroke becomes an editable outline, and any
 * space the strokes fully enclose becomes a room. Used when the drawing isn't
 * a thick-wall floor plan.
 */
function vectorize(ink: Uint8Array, w: number, h: number): Built | null {
  let inkN = 0;
  for (let i = 0; i < ink.length; i++) if (ink[i]) inkN++;
  if (inkN < 30) return null;

  const { labels, count } = labelMask8(ink, w, h);
  const seed = new Int32Array(count + 1).fill(-1);
  const area = new Int32Array(count + 1);
  const bx0 = new Int32Array(count + 1).fill(w);
  const by0 = new Int32Array(count + 1).fill(h);
  const bx1 = new Int32Array(count + 1);
  const by1 = new Int32Array(count + 1);
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let i = 0; i < labels.length; i++) {
    const id = labels[i];
    if (!id) continue;
    const x = i % w, y = (i - x) / w;
    if (seed[id] < 0) seed[id] = i;
    area[id]++;
    if (x < bx0[id]) bx0[id] = x; if (y < by0[id]) by0[id] = y;
    if (x > bx1[id]) bx1[id] = x; if (y > by1[id]) by1[id] = y;
    if (x < x0) x0 = x; if (y < y0) y0 = y;
    if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  if (x1 < x0) return null;

  const exterior = floodExterior(ink, w, h);
  const holes = new Uint8Array(w * h);
  for (let i = 0; i < holes.length; i++) if (!ink[i] && !exterior[i]) holes[i] = 1;
  const hole = labelMask(holes, w, h, 1);
  const holeSeed = new Int32Array(hole.count + 1).fill(-1);
  const holeArea = new Int32Array(hole.count + 1);
  const holeX = new Float64Array(hole.count + 1);
  const holeY = new Float64Array(hole.count + 1);
  for (let i = 0; i < hole.labels.length; i++) {
    const id = hole.labels[i];
    if (!id) continue;
    if (holeSeed[id] < 0) holeSeed[id] = i;
    holeArea[id]++;
    holeX[id] += i % w;
    holeY[id] += (i - (i % w)) / w;
  }

  const bw = Math.max(1, x1 - x0 + 1), bh = Math.max(1, y1 - y0 + 1);
  const scale = 1000 / Math.max(bw, bh);
  const margin = 40;
  // Round to a pixel of the plan, not the 10-unit grid, so a thin stroke stays visible.
  const mapPt = (p: Point): Point => [
    Math.round(margin + (p[0] - x0) * scale),
    Math.round(margin + (p[1] - y0) * scale),
  ];
  const toPlan = (pts: Point[], close: boolean): Point[] => {
    const out: Point[] = [];
    for (const p of pts) {
      const q = mapPt(p);
      const last = out[out.length - 1];
      if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
    }
    if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    if (close && out.length >= 3) out.push([out[0][0], out[0][1]]);
    return out;
  };

  const els: PlanElement[] = [];
  // Only a space that is a real share of the page becomes a room. The inside of
  // a closed symbol (a bed outline, a letter) stays part of that symbol.
  const minRoom = Math.max(180, Math.round(w * h * 0.004));
  let roomCount = 0;
  for (let id = 1; id <= hole.count; id++) {
    if (holeArea[id] < minRoom) continue;
    // A hole that nearly fills the stroke around it is the inside of a symbol
    // (a circle, a bed outline), not a room between walls.
    const cx = holeX[id] / holeArea[id], cy = holeY[id] / holeArea[id];
    let symbol = false;
    for (let c = 1; c <= count; c++) {
      if (cx < bx0[c] || cx > bx1[c] || cy < by0[c] || cy > by1[c]) continue;
      const box = (bx1[c] - bx0[c] + 1) * (by1[c] - by0[c] + 1);
      // A tight hole around a small symbol is that symbol's inside. A hole that
      // fills much of the page is the building interior, partitions and all.
      if (box < holeArea[id] * 1.7 && holeArea[id] < w * h * 0.15) { symbol = true; break; }
    }
    if (symbol) continue;
    const pts = toPlan(outlineOf(hole.labels, w, h, id, holeSeed[id]), false);
    if (pts.length < 4 || polygonArea(pts) < 80) continue;
    roomCount++;
    els.push({
      id: makeId('room', els), type: 'room', label: `Room ${roomCount}`,
      color: ROOM_COLORS[(roomCount - 1) % ROOM_COLORS.length], parentId: null, points: pts,
    });
    if (roomCount >= 80) break;
  }

  const minShape = Math.max(12, Math.round(w * h * 0.00002));
  const shapes: { id: number; ink: number }[] = [];
  for (let id = 1; id <= count; id++) if (area[id] >= minShape) shapes.push({ id, ink: area[id] });
  shapes.sort((a, b) => b.ink - a.ink);
  const kept = shapes.slice(0, 400);
  let strokes = 0;
  for (const shape of kept) {
    const pts = toPlan(outlineOf(labels, w, h, shape.id, seed[shape.id]), true);
    if (pts.length < 3) continue;
    strokes++;
    els.push({
      id: makeId('wall', els), type: 'wall', label: 'Shape', hideLabel: true, color: '#37474f',
      parentId: null, strokeWidth: 2, points: pts,
    });
  }
  if (!els.length) return null;

  let maxX = margin, maxY = margin;
  for (const el of els) {
    if (el.points) for (const [x, y] of el.points) { maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    else { maxX = Math.max(maxX, el.x + el.w); maxY = Math.max(maxY, el.y + el.h); }
  }
  return {
    elements: recomputeParents(els),
    rooms: roomCount,
    objects: strokes,
    size: { w: snap(maxX + margin), h: snap(maxY + margin) },
    frame: { x0, y0, scale, margin },
  };
}

async function readPixels(file: File): Promise<{ gray: Uint8Array; w: number; h: number }> {
  const bitmap = await createImageBitmap(file);
  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not read the image');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const data = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    // Transparent pixels are paper, not ink.
    if (data[i + 3] < 128) { gray[p] = 255; continue; }
    gray[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }
  return { gray, w, h };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** How much of the wall outline the rooms actually fill. A low share means the walls leaked and the rooms are wrong. */
function roomCoverage(built: Built): number {
  const rooms = built.elements.filter((e) => e.type === 'room' && e.points);
  const walls = built.elements.filter((e) => e.type === 'wall' && e.points);
  if (!rooms.length || walls.length < 4) return 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const wall of walls) for (const [x, y] of wall.points!) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const box = Math.max(1, (x1 - x0) * (y1 - y0));
  const area = rooms.reduce((sum, room) => sum + polygonArea(room.points!), 0);
  return area / box;
}

function shapeBox(pts: Point[]): { w: number; h: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { w: x1 - x0, h: y1 - y0 };
}

/**
 * Printed words and letters are short marks. A wall runs further, and furniture
 * stands taller than a line of type, so those outlines stay.
 */
function looksLikeLettering(el: PlanElement): boolean {
  if (el.type !== 'wall' || !el.points || el.points.length < 4) return false;
  const { w, h } = shapeBox(el.points);
  const long = Math.max(w, h), short = Math.min(w, h);
  if (long < 8 || long > 180 || short > 32) return false;
  // A hairline wall can be thin without being a letter.
  if (short <= 6 && long >= 50) return false;
  return true;
}

interface PlacedDetection {
  used: boolean;
  doors: number;
  windows: number;
}

function boxOverlapRatio(el: PlanElement, box: { x: number; y: number; w: number; h: number }): number {
  if (el.points || el.x === undefined || el.w === undefined || el.h === undefined) return 0;
  const x = Math.max(el.x, box.x);
  const y = Math.max(el.y, box.y);
  const right = Math.min(el.x + el.w, box.x + box.w);
  const bottom = Math.min(el.y + el.h, box.y + box.h);
  const inter = Math.max(0, right - x) * Math.max(0, bottom - y);
  return inter / Math.max(1, Math.min(el.w * el.h, box.w * box.h));
}

function orthogonalize(pts: Point[], tol: number, tidy = true): Point[] {
  const n = pts.length;
  if (n < 4) return pts;
  const axis: (boolean | null)[] = new Array(n);
  const lineX = new Array<number>(n);
  const lineY = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const adx = Math.abs(b[0] - a[0]), ady = Math.abs(b[1] - a[1]);
    if (adx >= ady && ady <= tol) { axis[i] = true; lineY[i] = (a[1] + b[1]) / 2; }
    else if (ady > adx && adx <= tol) { axis[i] = false; lineX[i] = (a[0] + b[0]) / 2; }
    else axis[i] = null;
  }
  const out: Point[] = [];
  const push = (x: number, y: number) => {
    const q: Point = [Math.round(x), Math.round(y)];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  };
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    const p = pts[i];
    const ph = axis[prev], ch = axis[i];
    if (ph === true && ch === true) {
      push(p[0], lineY[prev]);
      if (Math.round(lineY[prev]) !== Math.round(lineY[i])) push(p[0], lineY[i]);
    } else if (ph === false && ch === false) {
      push(lineX[prev], p[1]);
      if (Math.round(lineX[prev]) !== Math.round(lineX[i])) push(lineX[i], p[1]);
    } else if (ph === true && ch === false) push(lineX[i], lineY[prev]);
    else if (ph === false && ch === true) push(lineX[prev], lineY[i]);
    else {
      const x = ch === false ? lineX[i] : ph === false ? lineX[prev] : p[0];
      const y = ch === true ? lineY[i] : ph === true ? lineY[prev] : p[1];
      push(x, y);
    }
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  const slim: Point[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) slim.push(b);
  }
  const squared = slim.length >= 4 ? slim : out.length >= 4 ? out : pts;
  if (!tidy) return squared;
  return orthogonalize(dropShortSteps(squared, 16), tol, false);
}

function dropShortSteps(pts: Point[], min: number): Point[] {
  const cur = pts.map((p): Point => [p[0], p[1]]);
  let changed = true;
  while (changed && cur.length > 4) {
    changed = false;
    for (let i = 0; i < cur.length; i++) {
      const b = cur[i];
      const c = cur[(i + 1) % cur.length];
      const d = cur[(i + 2) % cur.length];
      const prev = cur[(i + cur.length - 1) % cur.length];
      if (Math.hypot(c[0] - b[0], c[1] - b[1]) > min) continue;
      const horizontal = Math.abs(prev[1] - b[1]) <= 1 && Math.abs(c[1] - d[1]) <= 1;
      const vertical = Math.abs(prev[0] - b[0]) <= 1 && Math.abs(c[0] - d[0]) <= 1;
      if (!horizontal && !vertical) continue;
      const keepPrev = Math.hypot(b[0] - prev[0], b[1] - prev[1]) >= Math.hypot(d[0] - c[0], d[1] - c[1]);
      // Move the whole run onto one line. Leaving the previous corner behind turns the step into a new kink.
      if (horizontal) {
        const y = keepPrev ? b[1] : d[1];
        prev[1] = y; b[1] = y; c[1] = y; d[1] = y;
      } else {
        const x = keepPrev ? b[0] : d[0];
        prev[0] = x; b[0] = x; c[0] = x; d[0] = x;
      }
      cur.splice(i, 1);
      changed = true;
      break;
    }
  }
  const out: Point[] = [];
  for (const p of cur) {
    const q: Point = [Math.round(p[0]), Math.round(p[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out.length >= 4 ? out : pts;
}

/** Move facing room edges onto one shared line so neighboring rooms meet. */
function closeRoomGaps(rooms: Point[][]): Point[][] {
  const maxGap = 56;
  interface Edge { room: number; index: number; horizontal: boolean; pos: number; a0: number; a1: number; outward: number }
  const edges: Edge[] = [];
  rooms.forEach((pts, room) => {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const horizontal = Math.abs(b[1] - a[1]) <= Math.abs(b[0] - a[0]);
      const pos = horizontal ? (a[1] + b[1]) / 2 : (a[0] + b[0]) / 2;
      const a0 = horizontal ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
      const a1 = horizontal ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
      if (a1 - a0 < 8) continue;
      const mid = (a0 + a1) / 2;
      const plusInside = horizontal ? pointInPoly(mid, pos + 4, pts) : pointInPoly(pos + 4, mid, pts);
      const minusInside = horizontal ? pointInPoly(mid, pos - 4, pts) : pointInPoly(pos - 4, mid, pts);
      let outward = 0;
      if (plusInside && !minusInside) outward = -1;
      else if (minusInside && !plusInside) outward = 1;
      else continue;
      edges.push({ room, index: i, horizontal, pos, a0, a1, outward });
    }
  });

  const parent = edges.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const join = (i: number, j: number) => { parent[find(i)] = find(j); };
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    for (let j = i + 1; j < edges.length; j++) {
      const o = edges[j];
      if (o.room === e.room || o.horizontal !== e.horizontal) continue;
      const delta = o.pos - e.pos;
      if (delta * e.outward <= 0 || o.outward * e.outward >= 0) continue;
      const dist = Math.abs(delta);
      if (dist < 1 || dist > maxGap) continue;
      if (Math.min(e.a1, o.a1) - Math.max(e.a0, o.a0) < 12) continue;
      join(i, j);
    }
  }

  const groups = new Map<number, number[]>();
  edges.forEach((_, i) => {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  });
  const shift = edges.map((e) => e.pos);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    let lo = Infinity, hi = -Infinity;
    for (const i of group) { lo = Math.min(lo, edges[i].pos); hi = Math.max(hi, edges[i].pos); }
    const shared = Math.round((lo + hi) / 2);
    for (const i of group) shift[i] = shared;
  }

  return rooms.map((pts, room) => {
    const n = pts.length;
    const edgePos: number[] = [];
    const edgeH: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const horizontal = Math.abs(b[1] - a[1]) <= Math.abs(b[0] - a[0]);
      edgeH.push(horizontal);
      const found = edges.findIndex((e) => e.room === room && e.index === i);
      edgePos.push(found >= 0 ? shift[found] : (horizontal ? (a[1] + b[1]) / 2 : (a[0] + b[0]) / 2));
    }
    const out: Point[] = [];
    for (let i = 0; i < n; i++) {
      const prev = (i + n - 1) % n;
      const p = pts[i];
      const ph = edgeH[prev], ch = edgeH[i];
      const x = !ph && ch ? edgePos[prev] : ph && !ch ? edgePos[i] : ch ? p[0] : edgePos[i];
      const y = ph && !ch ? edgePos[prev] : !ph && ch ? edgePos[i] : ph ? edgePos[i] : p[1];
      const q: Point = [Math.round(x), Math.round(y)];
      const last = out[out.length - 1];
      if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
    }
    if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    return out.length >= 3 ? out : pts;
  });
}

/**
 * A wall that continues from one room into the next can sit a few pixels apart,
 * which draws as a step. Pull those pieces onto one line. Edges that overlap for
 * a long stretch are two different walls and stay apart.
 */
function alignContinuedWalls(rooms: Point[][]): Point[][] {
  interface Edge { room: number; index: number; horizontal: boolean; pos: number; a0: number; a1: number }
  const edges: Edge[] = [];
  rooms.forEach((pts, room) => {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const adx = Math.abs(b[0] - a[0]), ady = Math.abs(b[1] - a[1]);
      if (adx < 8 && ady < 8) continue;
      const horizontal = ady <= 1 || (ady <= adx && ady <= 12);
      const vertical = adx <= 1 || (adx < ady && adx <= 12);
      if (!horizontal && !vertical) continue;
      const across = horizontal;
      edges.push({
        room, index: i, horizontal: across,
        pos: across ? (a[1] + b[1]) / 2 : (a[0] + b[0]) / 2,
        a0: across ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]),
        a1: across ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]),
      });
    }
  });
  const parent = edges.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const join = (i: number, j: number) => { parent[find(i)] = find(j); };
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    for (let j = i + 1; j < edges.length; j++) {
      const o = edges[j];
      if (e.horizontal !== o.horizontal || Math.abs(e.pos - o.pos) > 12) continue;
      const overlap = Math.min(e.a1, o.a1) - Math.max(e.a0, o.a0);
      if (overlap < -12 || overlap > 12) continue;
      join(i, j);
    }
  }
  const groups = new Map<number, number[]>();
  edges.forEach((_, i) => {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  });
  const shift = edges.map((e) => e.pos);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Keep the longer piece where it is and pull the short jog onto it, so a wall that already meets its neighbor does not move.
    let best = group[0];
    for (const i of group) if (edges[i].a1 - edges[i].a0 > edges[best].a1 - edges[best].a0) best = i;
    const shared = Math.round(edges[best].pos);
    for (const i of group) shift[i] = shared;
  }
  return rooms.map((pts, room) => {
    const n = pts.length;
    const edgePos: number[] = [];
    const edgeH: (boolean | null)[] = [];
    for (let i = 0; i < n; i++) {
      const found = edges.findIndex((e) => e.room === room && e.index === i);
      if (found < 0) { edgeH.push(null); edgePos.push(0); continue; }
      edgeH.push(edges[found].horizontal);
      edgePos.push(shift[found]);
    }
    const out: Point[] = [];
    for (let i = 0; i < n; i++) {
      const prev = (i + n - 1) % n;
      const p = pts[i];
      const ph = edgeH[prev], ch = edgeH[i];
      const x = ph === false && ch !== false ? edgePos[prev] : ch === false && ph !== false ? edgePos[i] : ch === false ? edgePos[i] : p[0];
      const y = ph === true && ch !== true ? edgePos[prev] : ch === true && ph !== true ? edgePos[i] : ch === true ? edgePos[i] : p[1];
      const q: Point = [Math.round(x), Math.round(y)];
      const last = out[out.length - 1];
      if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
    }
    if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    const slim: Point[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) slim.push(b);
    }
    const squared = slim.length >= 4 ? slim : out.length >= 3 ? out : pts;
    return orthogonalize(squared, 12);
  });
}

/**
 * Replace traced rooms and the black wall outlines with the detected rooms.
 * Doors and windows come from the detection model only.
 */
function applyDetections(built: Built, det: Detection, pixelW: number, pixelH: number): PlacedDetection {
  const { x0, y0, scale, margin } = built.frame;
  const sx = pixelW / det.width;
  const sy = pixelH / det.height;
  const map = (x: number, y: number): Point => [
    Math.round(margin + (x * sx - x0) * scale),
    Math.round(margin + (y * sy - y0) * scale),
  ];

  const roomEls: PlanElement[] = [];
  const outlines: Point[][] = [];
  const bySize = [...det.rooms].sort((a, b) => a.w * a.h - b.w * b.h);
  for (const room of bySize) {
    const source: Point[] = room.points.length >= 4
      ? straighten(room.points)
      : [[room.x, room.y], [room.x + room.w, room.y], [room.x + room.w, room.y + room.h], [room.x, room.y + room.h]];
    const pts: Point[] = [];
    for (const p of source) {
      const q = map(p[0], p[1]);
      const last = pts[pts.length - 1];
      if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    const slim: Point[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) slim.push(b);
    }
    const outline = orthogonalize(slim.length >= 4 ? slim : pts, 12);
    if (outline.length < 4 || polygonArea(outline) < 80) continue;
    outlines.push(outline);
  }
  closeRoomGaps(alignContinuedWalls(closeRoomGaps(outlines))).map((pts) => orthogonalize(pts, 12)).forEach((outline) => {
    roomEls.push({
      id: makeId('room', [...built.elements, ...roomEls]),
      type: 'room',
      label: `Room ${roomEls.length + 1}`,
      color: ROOM_COLORS[roomEls.length % ROOM_COLORS.length],
      parentId: null,
      points: outline,
    });
  });

  const openingEls: PlanElement[] = [];
  const openingBoxes: { x: number; y: number; w: number; h: number }[] = [];
  const addOpening = (type: 'door' | 'window', x: number, y: number, w: number, h: number) => {
    const box = { x, y, w, h };
    if (openingBoxes.some((have) => boxOverlapRatio({ ...have, points: undefined, id: '', type, label: '', color: '', parentId: null }, box) > 0.3)) return;
    openingBoxes.push(box);
    openingEls.push({
      id: makeId(type, [...built.elements, ...roomEls, ...openingEls]),
      type,
      label: type === 'window' ? 'Window' : 'Door',
      color: TYPES[type].color,
      parentId: null,
      x, y, w, h,
    });
  };
  for (const opening of det.openings) {
    const [x1, y1] = map(opening.x, opening.y);
    const [x2, y2] = map(opening.x + opening.w, opening.y + opening.h);
    const w = Math.max(8, x2 - x1);
    const h = Math.max(8, y2 - y1);
    addOpening(opening.kind === 'window' ? 'window' : 'door', x1, y1, w, h);
  }
  if (!roomEls.length && !openingEls.length) return { used: false, doors: 0, windows: 0 };

  const rest = built.elements.filter((el) => {
    if (roomEls.length && (el.type === 'room' || el.type === 'wall')) return false;
    // Openings come from the detection model. Drop the traced guesses.
    if (el.type === 'door' || el.type === 'window') return false;
    if (el.type === 'wall' || el.type === 'text' || el.type === 'boundary' || el.type === 'room') return true;
    return !openingBoxes.some((box) => boxOverlapRatio(el, box) > 0.45);
  });
  const rooms = roomEls.length ? roomEls : rest.filter((el) => el.type === 'room');
  const others = rest.filter((el) => el.type !== 'room');
  built.elements = recomputeParents([...rooms, ...others, ...openingEls]);

  let maxX = 0, maxY = 0;
  for (const el of built.elements) {
    if (el.points) for (const [x, y] of el.points) { maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    else { maxX = Math.max(maxX, el.x + el.w); maxY = Math.max(maxY, el.y + el.h); }
  }
  built.size = { w: snap(Math.max(built.size.w, maxX + 40)), h: snap(Math.max(built.size.h, maxY + 40)) };
  const placedNow = [...rooms, ...others, ...openingEls];
  return {
    used: true,
    doors: placedNow.filter((el) => el.type === 'door').length,
    windows: placedNow.filter((el) => el.type === 'window').length,
  };
}

/** Put each recognised name on the canvas, and name the room that contains it. */
function placeRoomNames(built: Built, names: RoomName[], imgW: number, imgH: number): void {
  const { x0, y0, scale, margin } = built.frame;
  const fontSize = 14;
  const style = { fontSize, bold: true, italic: false };
  const rooms = built.elements.filter((el) => el.type === 'room' && el.points);
  for (const room of names) {
    const label = room.name.trim();
    if (!label) continue;
    const cx = Math.round(margin + (room.x * imgW - x0) * scale);
    const cy = Math.round(margin + (room.y * imgH - y0) * scale);
    const host = rooms.find((el) => el.points && pointInPoly(cx, cy, el.points));
    // A title or a dimension sits outside the rooms. Only names on the plan stay.
    if (rooms.length && !host) continue;
    if (host && (!host.label || /^Room \d+$/.test(host.label))) {
      host.label = label;
      host.hideLabel = true;
    }
    const width = Math.max(fontSize * 2, Math.ceil(measureText(label, style) + 8));
    const height = Math.ceil(fontSize * 1.35);
    built.elements.push({
      id: makeId('text', built.elements), type: 'text', label, color: '#263238', parentId: null,
      hideBorder: true, bold: true, fontSize,
      x: cx - width / 2, y: cy - height / 2, w: width, h: height,
    });
  }
  let maxX = 0, maxY = 0;
  for (const el of built.elements) {
    if (el.points) for (const [x, y] of el.points) { maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    else { maxX = Math.max(maxX, el.x + el.w); maxY = Math.max(maxY, el.y + el.h); }
  }
  built.size = { w: snap(Math.max(built.size.w, maxX + 40)), h: snap(Math.max(built.size.h, maxY + 40)) };
  built.elements = recomputeParents(built.elements);
}

/** Trace any image into editable plan elements and place them on the canvas. */
export async function planFromImage(file: File): Promise<ImportedPlan> {
  const { gray, w, h } = await readPixels(file);
  if (w < 24 || h < 24) throw new Error('The image is too small to trace.');
  const ink = inkMask(gray, w, h);
  const planned = trace(ink, w, h);
  // A thick-wall reading is kept only when it actually recovered the spaces.
  // Anything else — a thin drawing, a sketch, a photo — is traced as outlines.
  const structuralOk = !!planned && planned.rooms >= 2 && roomCoverage(planned) >= 0.4;
  const built = (structuralOk ? planned : null) ?? vectorize(ink, w, h) ?? planned;
  if (!built) throw new Error('Nothing in that image could be traced. Use a picture with visible lines or shapes.');

  const [names, detected] = await Promise.all([
    readRoomNames(file),
    detectRoomsAndDoors(file).catch(() => null),
  ]);
  const placed = detected ? applyDetections(built, detected, w, h) : { used: false, doors: 0, windows: 0 };
  if (names.length) {
    built.elements = built.elements.filter((el) => !looksLikeLettering(el));
    placeRoomNames(built, names, w, h);
  }

  const roomCount = built.elements.filter((e) => e.type === 'room').length;
  const wallCount = built.elements.filter((e) => e.type === 'wall').length;
  const objectCount = built.elements.filter((e) => e.type !== 'room' && e.type !== 'wall' && e.type !== 'text').length;
  const nameList = built.elements.filter((e) => e.type === 'text').map((e) => e.label).join(', ');
  let summary: string;
  if (placed.used) {
    const bits = [plural(roomCount, 'room')];
    if (placed.doors) bits.push(plural(placed.doors, 'door'));
    if (placed.windows) bits.push(plural(placed.windows, 'window'));
    const other = objectCount - placed.doors - placed.windows;
    if (other > 0) bits.push(plural(other, 'object'));
    summary = bits.join(', ');
  } else {
    summary = structuralOk
      ? `${plural(roomCount, 'room')}, ${plural(objectCount, 'object')}`
      : roomCount > 0
        ? `${plural(roomCount, 'room')} and ${plural(wallCount, 'shape')}`
        : plural(wallCount, 'editable shape');
  }
  if (nameList) summary += `. Room names: ${nameList}`;
  return { size: built.size, elements: built.elements, summary };
}
