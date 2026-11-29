// Rooms, doors and windows from the same models app.py calls.
// The dev server forwards /api/rooms and /api/doors, so the key stays on the server.

import type { Point } from './elements';

export interface DetectedRoom {
  confidence: number;
  /** Outline in the uploaded image, in pixels. Empty when the model only returned a box. */
  points: Point[];
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectedOpening {
  kind: 'door' | 'window';
  confidence: number;
  /** Top-left of the box, in image pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Detection {
  /** Pixel size of the image the model measured. */
  width: number;
  height: number;
  rooms: DetectedRoom[];
  openings: DetectedOpening[];
}

interface Prediction {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  confidence?: number;
  class?: string;
  points?: { x: number; y: number }[];
}

interface Inference {
  image?: { width?: number; height?: number };
  predictions?: Prediction[];
}

const MIN_CONFIDENCE = 0.4;

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  });
}

async function infer(path: string, body: string): Promise<Inference | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) return null;
    return await res.json() as Inference;
  } catch {
    return null;
  }
}

/** Ask the floor-plan model for rooms and for doors and windows. Null when it can't be reached. */
export async function detectRoomsAndDoors(file: File): Promise<Detection | null> {
  const body = await fileToBase64(file);
  const [roomsRes, doorsRes] = await Promise.all([
    infer('/api/rooms', body),
    infer('/api/doors', body),
  ]);
  const width = roomsRes?.image?.width || doorsRes?.image?.width || 0;
  const height = roomsRes?.image?.height || doorsRes?.image?.height || 0;
  if (!width || !height) return null;

  const rooms: DetectedRoom[] = [];
  for (const pred of roomsRes?.predictions ?? []) {
    if ((pred.class ?? '').toLowerCase() !== 'room') continue;
    if ((pred.confidence ?? 0) < MIN_CONFIDENCE) continue;
    const w = pred.width ?? 0;
    const h = pred.height ?? 0;
    if (w < 12 || h < 12) continue;
    const points = (pred.points ?? [])
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      .map((p): Point => [p.x, p.y]);
    rooms.push({
      confidence: pred.confidence ?? 0,
      points,
      x: (pred.x ?? 0) - w / 2,
      y: (pred.y ?? 0) - h / 2,
      w,
      h,
    });
  }

  const openings: DetectedOpening[] = [];
  const ranked = [...(doorsRes?.predictions ?? [])].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
  for (const pred of ranked) {
    const name = (pred.class ?? '').toLowerCase();
    if (name !== 'door' && name !== 'window') continue;
    if ((pred.confidence ?? 0) < MIN_CONFIDENCE) continue;
    const w = pred.width ?? 0;
    const h = pred.height ?? 0;
    if (w < 6 || h < 6) continue;
    const box = { x: (pred.x ?? 0) - w / 2, y: (pred.y ?? 0) - h / 2, w, h };
    const same = openings.filter((o) => o.kind === name);
    if (same.some((o) => overlapRatio(o, box) > 0.5)) continue;
    openings.push({ kind: name, confidence: pred.confidence ?? 0, ...box });
  }

  if (!rooms.length && !openings.length) return null;
  return { width, height, rooms, openings };
}

function overlapRatio(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w);
  const btm = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, r - x) * Math.max(0, btm - y);
  const smaller = Math.max(1, Math.min(a.w * a.h, b.w * b.h));
  return inter / smaller;
}
