// Element types, defaults and geometry helpers for the floor plan.
//
// Every element is a plain data object (see PlanElement below):
//   box shapes:   { id, type, label, color, parentId, x, y, w, h, rotation?, shape? }  (shape: 'ellipse' for round)
//   point shapes: { id, type, label, color, parentId, points: [[x, y], ...] }          (polygons and polylines)
// Rotation of point shapes is applied to the points directly, so only box shapes store `rotation`.

export const GRID = 10;

// ---- Types -----------------------------------------------------------------

export type ElementType =
  | 'boundary' | 'room' | 'wall' | 'partition' | 'pathway' | 'lawn'
  | 'seat' | 'table' | 'door' | 'window' | 'stairs' | 'computer' | 'laptop' | 'speaker'
  | 'floodlight' | 'extinguisher' | 'ac_indoor' | 'ac_outdoor' | 'parking'
  | 'bed' | 'sofa' | 'counter'
  | 'text';

export type GroupKey = 'structure' | 'feature' | 'annotation';
export type ShapePreset = 'rect' | 'square' | 'hexagon' | 'octagon' | 'lshape' | 'circle' | 'oval';

export type Point = [number, number];
export interface Vec { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

/** Fields every element has, plus optional display settings (only stored when they differ from the default). */
export interface BaseElement {
  id: string;
  type: ElementType;
  label: string;
  color: string;
  parentId: string | null;
  strokeWidth?: number;
  locked?: boolean;
  /** Hidden elements aren't drawn or clickable in View mode (Builder shows them faded). */
  hidden?: boolean;
  hideLabel?: boolean;
  hideBorder?: boolean;
  background?: boolean;
  iconFit?: boolean;
  /** Text labels only: font size in plan units (default 16), bold, italic, and wrapping to the box width. */
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  wrap?: boolean;
}

/** Rectangle, or circle/oval when shape is 'ellipse'. */
export interface BoxElement extends BaseElement, Box {
  rotation?: number;
  shape?: 'ellipse';
  points?: undefined;
}

/** Polygon (closed, for area types) or polyline (open, for line types). */
export interface PointElement extends BaseElement {
  points: Point[];
  x?: undefined;
  y?: undefined;
  w?: undefined;
  h?: undefined;
  rotation?: undefined;
  shape?: undefined;
}

export type PlanElement = BoxElement | PointElement;

/**
 * group: 'structure' (layout of the site) or 'feature' (things placed inside it).
 * kind: 'area' = closed shape, 'line' = open polyline.
 * container: other elements dropped inside become its children.
 * reshape: can become any polygon; round: can be a circle/oval; simpleShapes: square / rectangle / circle / oval.
 * iconOnly: small item drawn as a big icon with the label underneath.
 * displayOnly: just shows its label as text; can't be clicked in View mode and has no icon.
 * rank: default stacking order when a new element is added.
 */
export interface TypeDef {
  group: GroupKey;
  name: string;
  kind: 'area' | 'line';
  container: boolean;
  rank: number;
  color: string;
  icon: string;
  reshape?: boolean;
  round?: boolean;
  simpleShapes?: boolean;
  iconOnly?: boolean;
  displayOnly?: boolean;
  dashed?: boolean;
}

export interface AreaStyle { sw: number; fill: number; rx: number; dash?: string }

// ---- Definitions -----------------------------------------------------------

export const COLORS: { name: string; value: string }[] = [
  { name: 'Black', value: '#37474f' },
  { name: 'Red', value: '#e53935' },
  { name: 'Orange', value: '#fb8c00' },
  { name: 'Yellow', value: '#f9a825' },
  { name: 'Green', value: '#43a047' },
  { name: 'Blue', value: '#1e88e5' },
  { name: 'Purple', value: '#8e24aa' },
  { name: 'Gray', value: '#9e9e9e' },
];

export const GROUPS: { key: GroupKey; name: string }[] = [
  { key: 'structure', name: 'Structure' },
  { key: 'feature', name: 'Features' },
  { key: 'annotation', name: 'Annotations' },
];

export const TYPES: Record<ElementType, TypeDef> = {
  // Structure
  boundary: { group: 'structure', reshape: true, round: true, name: 'Boundary', kind: 'area', container: true, rank: 0, color: '#37474f', icon: 'M12 2l9 5v10l-9 5-9-5V7z' },
  room: { group: 'structure', reshape: true, round: true, name: 'Room', kind: 'area', container: true, rank: 2, color: '#1e88e5', icon: 'M13 20h7V4H4v16h5' },
  wall: { group: 'structure', name: 'Wall', kind: 'line', container: false, rank: 3, color: '#37474f', icon: 'M3 12h18' },
  partition: { group: 'structure', name: 'Partition', kind: 'line', container: false, rank: 3, color: '#8e24aa', icon: 'M3 12h18', dashed: true },
  pathway: { group: 'structure', reshape: true, name: 'Pathway', kind: 'area', container: false, rank: 1, color: '#9e9e9e', icon: 'M4 12h16M14 6l6 6-6 6' },
  lawn: { group: 'structure', reshape: true, name: 'Lawn', kind: 'area', container: true, rank: 1, color: '#43a047', icon: 'M12 22v-6M12 3l5 7h-3l4 6H6l4-6H7z' },
  // Features
  seat: { group: 'feature', simpleShapes: true, iconOnly: true, name: 'Seat', kind: 'area', container: false, rank: 5, color: '#fb8c00', icon: 'M7 3h10v8H7zM5 11h14v3H5zM6 14v7M18 14v7' },
  table: { group: 'feature', simpleShapes: true, name: 'Table', kind: 'area', container: false, rank: 4, color: '#37474f', icon: 'M3 9h18M5 9v10M19 9v10M3 9l2-3h14l2 3' },
  door: { group: 'feature', name: 'Door', kind: 'area', container: false, rank: 5, color: '#9e9e9e', icon: 'M4 20h16M5 20V5M5 5a15 15 0 0 1 15 15' },
  window: { group: 'feature', name: 'Window', kind: 'area', container: false, rank: 5, color: '#546e7a', icon: 'M4 4h16v16H4zM4 12h16M12 4v16' },
  stairs: { group: 'feature', name: 'Stairs', kind: 'area', container: false, rank: 4, color: '#8e24aa', icon: 'M5 21v-3h3v-3h3v-3h3V9h3V6h3v3L8 21zM3 21h2M1.5 13.5H3L14 2.5h2.5M6.5 10V18M12.5 4V12' },
  computer: { group: 'feature', iconOnly: true, name: 'Computer', kind: 'area', container: false, rank: 6, color: '#1e88e5', icon: 'M2 5h12v10H2zM8 15v3M5 18h6M16 4h6v16h-6zM18 7h2M18 10h2M19 16.5v.01' },
  laptop: { group: 'feature', iconOnly: true, name: 'Laptop', kind: 'area', container: false, rank: 6, color: '#37474f', icon: 'M5 5h14v10H5zM2 19h20l-2-4H4z' },
  speaker: { group: 'feature', iconOnly: true, name: 'Speaker', kind: 'area', container: false, rank: 6, color: '#8e24aa', icon: 'M6 2h12v20H6zM8 14a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 6.5v.01' },
  floodlight: { group: 'feature', iconOnly: true, name: 'Floodlight', kind: 'area', container: false, rank: 6, color: '#f9a825', icon: 'M4 7h5l3 4-3 4H4zM15 11h5M15 6l4-2M15 16l4 2' },
  extinguisher: { group: 'feature', iconOnly: true, name: 'Fire Extinguisher', kind: 'area', container: false, rank: 6, color: '#e53935', icon: 'M9 9h6v12H9zM10 9V6h4v3M12 6V3h4M16 3l3 2M9 13h6' },
  ac_indoor: { group: 'feature', iconOnly: true, name: 'AC Indoor', kind: 'area', container: false, rank: 6, color: '#1e88e5', icon: 'M2 5h20v8H2zM5 10h14M7 16q-1 2 0 4M12 16v4M17 16q1 2 0 4' },
  ac_outdoor: { group: 'feature', iconOnly: true, name: 'AC Outdoor', kind: 'area', container: false, rank: 6, color: '#9e9e9e', icon: 'M3 5h18v14H3zM9 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M13 8v8M9 12h8M5.5 8v8' },
  // Annotations
  text: { group: 'annotation', displayOnly: true, name: 'Label', kind: 'area', container: false, rank: 7, color: '#37474f', icon: 'M5 5h14M12 5v14M9 19h6' },
  parking: { group: 'feature', name: 'Parking', kind: 'area', container: false, rank: 2, color: '#1e88e5', icon: 'M5 3h14v18H5zM10 16V8h3a2.5 2.5 0 0 1 0 5h-3' },
  bed: { group: 'feature', simpleShapes: true, name: 'Bed', kind: 'area', container: false, rank: 4, color: '#6d4c41', icon: 'M3 18v3M21 18v3M3 18V10h18v8M3 10V8h6v2' },
  sofa: { group: 'feature', simpleShapes: true, name: 'Sofa', kind: 'area', container: false, rank: 4, color: '#5e35b1', icon: 'M4 14V10h2V7h12v3h2v4M4 14h16v5H4M7 19v2M17 19v2' },
  counter: { group: 'feature', simpleShapes: true, name: 'Counter', kind: 'area', container: false, rank: 4, color: '#6d4c41', icon: 'M2 8h20v9H2zM2 12h20M8 12v5M16 12v5M10 9h4v2h-4z' },
};

/**
 * Where each icon's lines actually sit inside its 24×24 drawing box, as [x, y, width, height]
 * (measured with the browser's getBBox). Used to scale a fitted icon so it fills its element.
 * Update this when an icon path changes.
 */
export const ICON_BOUNDS: Record<ElementType, [number, number, number, number]> = {
  boundary: [3, 2, 18, 20],
  room: [4, 4, 16, 16],
  wall: [3, 12, 18, 0],
  partition: [3, 12, 18, 0],
  pathway: [4, 6, 16, 12],
  lawn: [6, 3, 12, 19],
  seat: [5, 3, 14, 18],
  table: [3, 6, 18, 13],
  door: [4, 5, 16, 15],
  window: [4, 4, 16, 16],
  stairs: [1.5, 2.5, 18.5, 18.5],
  computer: [2, 4, 20, 16],
  laptop: [2, 5, 20, 14],
  speaker: [6, 2, 12, 20],
  floodlight: [4, 4, 16, 14],
  extinguisher: [9, 3, 10, 18],
  ac_indoor: [2, 5, 20, 15],
  ac_outdoor: [3, 5, 18, 14],
  parking: [5, 3, 14, 18],
  bed: [3, 8, 18, 13],
  sofa: [4, 7, 16, 14],
  counter: [2, 8, 20, 9],
  text: [5, 5, 14, 14],
};

/** All element types with their definitions, in palette order. */
export const typeEntries = Object.entries(TYPES) as [ElementType, TypeDef][];

export const isElementType = (v: unknown): v is ElementType => typeof v === 'string' && v in TYPES;

const AREA_STYLE: Partial<Record<ElementType, AreaStyle>> = {
  boundary: { sw: 5, fill: 0, rx: 0 },
  lawn: { sw: 1.5, fill: 0.16, rx: 12, dash: '6 4' },
  pathway: { sw: 1.5, fill: 0.12, rx: 0, dash: '10 6' },
  room: { sw: 2.5, fill: 0.06, rx: 0 },
  parking: { sw: 2, fill: 0.05, rx: 0 },
  seat: { sw: 1.5, fill: 0.18, rx: 5 },
  table: { sw: 1.5, fill: 0.1, rx: 4 },
  door: { sw: 1.5, fill: 0.05, rx: 0 },
  window: { sw: 1.5, fill: 0.12, rx: 0 },
  stairs: { sw: 1.5, fill: 0.08, rx: 0 },
  computer: { sw: 1.5, fill: 0.1, rx: 4 },
  laptop: { sw: 1.5, fill: 0.1, rx: 4 },
  speaker: { sw: 1.5, fill: 0.1, rx: 4 },
  floodlight: { sw: 1.5, fill: 0.12, rx: 4 },
  extinguisher: { sw: 1.5, fill: 0.1, rx: 4 },
  ac_indoor: { sw: 1.5, fill: 0.1, rx: 4 },
  ac_outdoor: { sw: 1.5, fill: 0.1, rx: 2 },
  text: { sw: 1, fill: 0, rx: 0 },
  bed: { sw: 1.5, fill: 0.12, rx: 2 },
  sofa: { sw: 1.5, fill: 0.12, rx: 4 },
  counter: { sw: 1.5, fill: 0.14, rx: 2 },
};

/** Drawing style for a closed-shape type (lines fall back to a neutral style). */
export const areaStyle = (type: ElementType): AreaStyle => AREA_STYLE[type] ?? { sw: 1.5, fill: 0, rx: 0 };

const DEFAULT_SIZE: Partial<Record<ElementType, [number, number]>> = {
  room: [200, 150],
  seat: [30, 30],
  lawn: [240, 160],
  pathway: [200, 40],
  parking: [50, 90],
  table: [80, 50],
  door: [40, 40],
  window: [60, 16],
  stairs: [60, 100],
  computer: [40, 30],
  laptop: [40, 30],
  speaker: [30, 30],
  floodlight: [30, 30],
  extinguisher: [30, 30],
  ac_indoor: [60, 30],
  ac_outdoor: [50, 40],
  text: [120, 30],
  bed: [90, 50],
  sofa: [70, 36],
  counter: [140, 36],
};

// ---- Display settings ------------------------------------------------------

/** Line width: an element's own strokeWidth if set, otherwise its type's default. */
export const defaultStrokeWidth = (type: ElementType): number =>
  type === 'wall' ? 8 : type === 'partition' ? 3 : areaStyle(type).sw;
export const strokeWidthOf = (el: PlanElement): number => el.strokeWidth ?? defaultStrokeWidth(el.type);

export const hasIcon = (el: PlanElement): boolean =>
  TYPES[el.type].kind === 'area' && el.type !== 'boundary' && !TYPES[el.type].displayOnly;
export const defaultBackground = (type: ElementType): boolean => areaStyle(type).fill > 0;
export const showsBackground = (el: PlanElement): boolean => el.background ?? defaultBackground(el.type);
export const backgroundOpacity = (el: PlanElement): number =>
  showsBackground(el) ? areaStyle(el.type).fill || 0.08 : 0;
/** Label drawn under the box (small icon items, or any item whose icon fills its box). */
export const labelBelow = (el: PlanElement): boolean =>
  !el.hideLabel && !!el.label && (!!TYPES[el.type].iconOnly || (!!el.iconFit && !TYPES[el.type].container));

// ---- Creating elements -----------------------------------------------------

export const snap = (v: number): number => Math.round(v / GRID) * GRID;
export const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));

export function makeId(type: ElementType, els: PlanElement[]): string {
  const ids = new Set(els.map((e) => e.id));
  let id: string;
  do {
    id = `${type}-${Math.random().toString(36).slice(2, 8)}`;
  } while (ids.has(id));
  return id;
}

export function createElement(type: ElementType, cx: number, cy: number, els: PlanElement[]): PlanElement {
  const t = TYPES[type];
  const count = els.filter((e) => e.type === type).length + 1;
  const base: BaseElement = { id: makeId(type, els), type, label: `${t.name} ${count}`, color: t.color, parentId: null };

  if (type === 'boundary') {
    const r = 250;
    const points = Array.from({ length: 6 }, (_, i): Point => {
      const a = (Math.PI / 3) * i;
      return [snap(cx + r * Math.cos(a)), snap(cy + r * Math.sin(a))];
    });
    return { ...base, points };
  }
  if (t.kind === 'line') {
    const len = type === 'wall' ? 200 : 150;
    return { ...base, points: [[snap(cx - len / 2), snap(cy)], [snap(cx + len / 2), snap(cy)]] };
  }
  const [w, h] = DEFAULT_SIZE[type] ?? [40, 40];
  // Text labels start without a border: just the text.
  const extra = t.displayOnly ? { hideBorder: true } : {};
  return { ...base, ...extra, x: snap(cx - w / 2), y: snap(cy - h / 2), w, h };
}

/** Insert a new element at its default stacking position. */
export function insertByRank(els: PlanElement[], el: PlanElement): PlanElement[] {
  const rank = TYPES[el.type].rank;
  let idx = els.length;
  for (let i = els.length - 1; i >= 0; i--) {
    if (TYPES[els[i].type].rank <= rank) { idx = i + 1; break; }
    idx = i;
  }
  return [...els.slice(0, idx), el, ...els.slice(idx)];
}

// ---- Geometry --------------------------------------------------------------

export function bbox(el: PlanElement): Box {
  if (!el.points) return { x: el.x, y: el.y, w: el.w, h: el.h };
  const xs = el.points.map((p) => p[0]);
  const ys = el.points.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function unionBox(els: PlanElement[]): Box | null {
  if (!els.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const el of els) {
    for (const [x, y] of corners(el)) {
      x1 = Math.min(x1, x); y1 = Math.min(y1, y);
      x2 = Math.max(x2, x); y2 = Math.max(y2, y);
    }
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function center(el: PlanElement): Vec {
  const b = bbox(el);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

export function translate<T extends PlanElement>(el: T, dx: number, dy: number): T {
  if (el.points) return { ...el, points: el.points.map(([x, y]): Point => [x + dx, y + dy]) };
  return { ...el, x: (el.x as number) + dx, y: (el.y as number) + dy };
}

/** Resize an element from its old bounding box to a new one. */
export function resizeTo(el: PlanElement, ob: Box, nb: Box): PlanElement {
  if (!el.points) return { ...el, ...nb };
  const sx = ob.w ? nb.w / ob.w : 1;
  const sy = ob.h ? nb.h / ob.h : 1;
  return { ...el, points: el.points.map(([x, y]): Point => [nb.x + (x - ob.x) * sx, nb.y + (y - ob.y) * sy]) };
}

const round2 = (v: number): number => Math.round(v * 100) / 100;
export const normAngle = (a: number): number => round2(((a % 360) + 360) % 360);

export function rotatePt([x, y]: Point, c: Vec, deg: number): Point {
  const r = (deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  const dx = x - c.x, dy = y - c.y;
  return [round2(c.x + dx * cos - dy * sin), round2(c.y + dx * sin + dy * cos)];
}

/** Corner points in world space (box shapes include their rotation). */
export function corners(el: PlanElement): Point[] {
  if (el.points) return el.points;
  const pts: Point[] = [[el.x, el.y], [el.x + el.w, el.y], [el.x + el.w, el.y + el.h], [el.x, el.y + el.h]];
  const rot = el.rotation;
  return rot ? pts.map((p) => rotatePt(p, center(el), rot)) : pts;
}

/** Rotate an element around a point (used for its own center and for children orbiting a parent). */
export function rotateAround(el: PlanElement, c: Vec, deg: number): PlanElement {
  if (!deg) return el;
  if (el.points) return { ...el, points: el.points.map((p) => rotatePt(p, c, deg)) };
  const oc = center(el);
  const [nx, ny] = rotatePt([oc.x, oc.y], c, deg);
  const rotation = normAngle((el.rotation || 0) + deg);
  return { ...el, x: round2(nx - el.w / 2), y: round2(ny - el.h / 2), rotation: rotation || undefined };
}

/** The element's non-geometry fields (id, label, color, display settings...). */
function baseOf(el: PlanElement): BaseElement {
  const { x: _x, y: _y, w: _w, h: _h, points: _p, rotation: _r, shape: _s, ...rest } = el;
  return rest;
}

export function toPolygon(el: PlanElement): PointElement {
  if (el.points) return el;
  return { ...baseOf(el), points: corners(el) };
}

export function toRect(el: PlanElement): BoxElement {
  if (!el.points && !el.shape) return el;
  const rotation = el.points ? undefined : el.rotation;
  return { ...baseOf(el), ...bbox(el), rotation };
}

export const isEllipse = (el: PlanElement): boolean => el.shape === 'ellipse';

// ---- Shape presets ---------------------------------------------------------

/** Shape presets offered for a type, as [key, button label]. */
export function shapePresets(type: ElementType): [ShapePreset, string][] {
  const t = TYPES[type];
  if (t.simpleShapes) return [['square', 'Square'], ['rect', 'Rectangle'], ['circle', 'Circle'], ['oval', 'Oval']];
  if (!t.reshape) return [];
  return [['rect', 'Rectangle'], ['hexagon', 'Hexagon'], ['octagon', 'Octagon'], ['lshape', 'L-shape'],
    ...(t.round ? [['circle', 'Circle'], ['oval', 'Oval']] as [ShapePreset, string][] : [])];
}

/** Which preset an element currently matches (null for a custom polygon). */
export function activePreset(el: PlanElement): ShapePreset | null {
  if (el.points) return null;
  const square = Math.abs(el.w - el.h) < 1;
  if (isEllipse(el)) return square ? 'circle' : 'oval';
  return TYPES[el.type].simpleShapes && square ? 'square' : 'rect';
}

/** Reshape an element to a preset that fits its current bounding box. */
export function applyPreset(el: PlanElement, preset: ShapePreset): PlanElement {
  const { x, y, w, h } = bbox(el);
  const base = baseOf(el);
  const rotation = el.points ? undefined : el.rotation;
  const cx = x + w / 2, cy = y + h / 2;
  const box = (nw: number, nh: number): Box =>
    ({ x: snap(cx - nw / 2), y: snap(cy - nh / 2), w: Math.max(GRID, snap(nw)), h: Math.max(GRID, snap(nh)) });

  if (preset === 'square') return { ...base, rotation, ...box(Math.min(w, h), Math.min(w, h)) };
  if (preset === 'rect') {
    // A square becomes a 3:2 rectangle so the change is visible; anything else keeps its size.
    if (TYPES[el.type].simpleShapes && Math.abs(w - h) < Math.max(w, h) * 0.15) return { ...base, rotation, ...box(h * 1.5, h) };
    return toRect(el);
  }
  // Round shapes are stored as a box plus shape: 'ellipse'.
  if (preset === 'circle' || preset === 'oval') {
    let nw = w, nh = h;
    if (preset === 'circle') nw = nh = Math.min(w, h);
    else if (Math.abs(w - h) < Math.max(w, h) * 0.15) nw = Math.round(h * 1.5); // near-square → widen so it reads as an oval
    return { ...base, rotation, shape: 'ellipse', ...box(nw, nh) };
  }
  const outlines: Record<'hexagon' | 'octagon' | 'lshape', Point[]> = {
    hexagon: [[x + w / 4, y], [x + (3 * w) / 4, y], [x + w, y + h / 2], [x + (3 * w) / 4, y + h], [x + w / 4, y + h], [x, y + h / 2]],
    octagon: [[x + w * 0.3, y], [x + w * 0.7, y], [x + w, y + h * 0.3], [x + w, y + h * 0.7], [x + w * 0.7, y + h], [x + w * 0.3, y + h], [x, y + h * 0.7], [x, y + h * 0.3]],
    lshape: [[x, y], [x + w / 2, y], [x + w / 2, y + h / 2], [x + w, y + h / 2], [x + w, y + h], [x, y + h]],
  };
  // Polygons bake the rotation into their points.
  const pts = outlines[preset].map(([px, py]): Point => [snap(px), snap(py)]);
  return { ...base, points: rotation ? pts.map((p) => rotatePt(p, { x: cx, y: cy }, rotation)) : pts };
}

// ---- Hit testing and nesting -----------------------------------------------

function pointInPolygon(p: Vec, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function containsPoint(el: PlanElement, p: Vec): boolean {
  if (TYPES[el.type].kind !== 'area') return false;
  if (el.points) return pointInPolygon(p, el.points);
  if (el.rotation) {
    const [lx, ly] = rotatePt([p.x, p.y], center(el), -el.rotation);
    p = { x: lx, y: ly };
  }
  if (isEllipse(el)) {
    const rx = el.w / 2, ry = el.h / 2;
    const dx = (p.x - el.x - rx) / rx, dy = (p.y - el.y - ry) / ry;
    return dx * dx + dy * dy <= 1;
  }
  return p.x >= el.x && p.x <= el.x + el.w && p.y >= el.y && p.y <= el.y + el.h;
}

const boxArea = (el: PlanElement): number => { const b = bbox(el); return b.w * b.h; };

export function descendants(els: PlanElement[], id: string): string[] {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift();
    for (const e of els) if (e.parentId === cur) { out.push(e.id); queue.push(e.id); }
  }
  return out;
}

/** Ids that move together when `ids` are dragged: each unlocked element plus its unlocked children. */
export function movableIds(els: PlanElement[], ids: Iterable<string>): Set<string> {
  const byId = new Map(els.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const id of ids) {
    const el = byId.get(id);
    if (!el || el.locked) continue;
    out.add(id);
    for (const d of descendants(els, id)) if (!byId.get(d)?.locked) out.add(d);
  }
  return out;
}

/** Each element's parent is the smallest container (larger than itself) that holds its center. */
export function recomputeParents(els: PlanElement[]): PlanElement[] {
  let changed = false;
  const next = els.map((el) => {
    let parentId: string | null = null;
    if (el.type !== 'boundary') {
      const c = center(el);
      const own = boxArea(el);
      let best = Infinity;
      for (const o of els) {
        if (o.id === el.id || !TYPES[o.type].container || !containsPoint(o, c)) continue;
        const a = boxArea(o);
        if (a > own && a < best) { best = a; parentId = o.id; }
      }
    }
    if ((el.parentId ?? null) === parentId) return el;
    changed = true;
    return { ...el, parentId };
  });
  return changed ? next : els;
}

// ---- Plan area ---------------------------------------------------------------
// The plan is a rectangle from (0, 0) to (w, h). Every element must stay inside it.

export interface PlanSize { w: number; h: number }
export const DEFAULT_PLAN_SIZE: PlanSize = { w: 1100, h: 700 };
const MIN_PLAN = 100;

/** Smallest plan size (on the grid) that still holds every element. */
export function minPlanSize(els: PlanElement[]): PlanSize {
  const b = unionBox(els);
  if (!b) return { w: MIN_PLAN, h: MIN_PLAN };
  return {
    w: Math.max(MIN_PLAN, Math.ceil((b.x + b.w) / GRID) * GRID),
    h: Math.max(MIN_PLAN, Math.ceil((b.y + b.h) / GRID) * GRID),
  };
}

/** Plan size that fits all elements with a small margin. */
export function fitPlanSize(els: PlanElement[]): PlanSize {
  const m = minPlanSize(els);
  return { w: m.w + GRID * 4, h: m.h + GRID * 4 };
}

/** How far `box` must move to sit inside the plan (0, 0 if it already does; aligns left/top if it's too big). */
export function shiftInto(box: Box, size: PlanSize): Vec {
  const axis = (pos: number, len: number, max: number) =>
    pos < 0 ? -pos : pos + len > max ? Math.max(max - (pos + len), -pos) : 0;
  return { x: axis(box.x, box.w, size.w), y: axis(box.y, box.h, size.h) };
}

/** Slide any element that sticks out of the plan back inside. */
export function keepInside(els: PlanElement[], size: PlanSize): PlanElement[] {
  let changed = false;
  const next = els.map((el) => {
    const s = shiftInto(unionBox([el])!, size);
    if (!s.x && !s.y) return el;
    changed = true;
    return translate(el, s.x, s.y);
  });
  return changed ? next : els;
}

/** Slide a group of elements together (keeping their layout) so the group sits inside the plan. */
export function keepGroupInside(els: PlanElement[], ids: Set<string>, size: PlanSize): PlanElement[] {
  const box = unionBox(els.filter((e) => ids.has(e.id)));
  if (!box) return els;
  const s = shiftInto(box, size);
  if (!s.x && !s.y) return els;
  return els.map((e) => (ids.has(e.id) ? translate(e, s.x, s.y) : e));
}

/** For plans saved before the plan area existed: move off negative coordinates and size the area to fit. */
export function fitToArea(els: PlanElement[]): { elements: PlanElement[]; size: PlanSize } {
  const b = unionBox(els);
  if (!b) return { elements: els, size: DEFAULT_PLAN_SIZE };
  const dx = b.x < 0 ? snap(-b.x) + GRID * 2 : 0;
  const dy = b.y < 0 ? snap(-b.y) + GRID * 2 : 0;
  const elements = dx || dy ? els.map((e) => translate(e, dx, dy)) : els;
  const fit = fitPlanSize(elements);
  return { elements, size: { w: Math.max(DEFAULT_PLAN_SIZE.w, fit.w), h: Math.max(DEFAULT_PLAN_SIZE.h, fit.h) } };
}

// ---- Finding elements at a point -----------------------------------------------

function distToSegment(p: Vec, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((p.x - ax) * dx + (p.y - ay) * dy) / len2, 0, 1) : 0;
  return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
}

/**
 * Every element under a plan point, topmost first. Lines (walls, partitions) count when the point is on or
 * very near the line. Display-only text labels and hidden elements are skipped.
 */
export function elementsAt(els: PlanElement[], p: Vec): PlanElement[] {
  const out: PlanElement[] = [];
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i];
    const t = TYPES[el.type];
    if (t.displayOnly || el.hidden) continue;
    if (t.kind === 'line') {
      const tol = strokeWidthOf(el) / 2 + 4;
      const pts = el.points ?? [];
      if (pts.some((a, j) => j < pts.length - 1 && distToSegment(p, a, pts[j + 1]) <= tol)) out.push(el);
    } else if (containsPoint(el, p)) {
      out.push(el);
    }
  }
  return out;
}

// ---- Sample plan -----------------------------------------------------------

type SampleElement = Omit<BoxElement, 'parentId'> | Omit<PointElement, 'parentId'>;

export function samplePlan(): PlanElement[] {
  const els: SampleElement[] = [
    { id: 'boundary-main', type: 'boundary', label: 'Compound Wall', color: '#37474f', points: [[250, 40], [850, 40], [1000, 350], [850, 660], [250, 660], [100, 350]] },
    { id: 'lawn-garden', type: 'lawn', label: 'Garden Lawn', color: '#43a047', x: 260, y: 400, w: 300, h: 220 },
    { id: 'pathway-main', type: 'pathway', label: 'Main Pathway', color: '#9e9e9e', x: 160, y: 310, w: 740, h: 60 },
    { id: 'room-conf', type: 'room', label: 'Conference Room', color: '#1e88e5', x: 260, y: 80, w: 260, h: 200 },
    { id: 'room-work', type: 'room', label: 'Workspace', color: '#8e24aa', x: 560, y: 80, w: 260, h: 200 },
    { id: 'parking-1', type: 'parking', label: 'P1', color: '#1e88e5', x: 620, y: 420, w: 50, h: 90 },
    { id: 'parking-2', type: 'parking', label: 'P2', color: '#1e88e5', x: 680, y: 420, w: 50, h: 90 },
    { id: 'parking-3', type: 'parking', label: 'P3', color: '#1e88e5', x: 740, y: 420, w: 50, h: 90 },
    { id: 'wall-gate', type: 'wall', label: 'Gate Wall', color: '#37474f', points: [[820, 420], [820, 540], [880, 540]] },
    { id: 'partition-lawn', type: 'partition', label: 'Hedge', color: '#8e24aa', points: [[410, 400], [410, 620]] },
  ];
  // Conference seats: 2 rows of 3
  [0, 1].forEach((r) => [0, 1, 2].forEach((c) => {
    els.push({ id: `seat-c${r}${c}`, type: 'seat', label: `C${r * 3 + c + 1}`, color: '#fb8c00', x: 320 + c * 50, y: 130 + r * 70, w: 30, h: 30 });
  }));
  // Workspace seats: 2 rows of 4
  [0, 1].forEach((r) => [0, 1, 2, 3].forEach((c) => {
    els.push({ id: `seat-w${r}${c}`, type: 'seat', label: `W${r * 4 + c + 1}`, color: '#fb8c00', x: 590 + c * 55, y: 130 + r * 70, w: 30, h: 30 });
  }));
  // Devices
  els.push(
    { id: 'ac_indoor-conf', type: 'ac_indoor', label: 'AC 1', color: '#1e88e5', x: 450, y: 90, w: 60, h: 20 },
    { id: 'ac_indoor-work', type: 'ac_indoor', label: 'AC 2', color: '#1e88e5', x: 750, y: 90, w: 60, h: 20 },
    { id: 'ac_outdoor-1', type: 'ac_outdoor', label: 'AC Unit', color: '#9e9e9e', x: 830, y: 190, w: 50, h: 40 },
    { id: 'speaker-conf', type: 'speaker', label: 'Speaker', color: '#8e24aa', x: 480, y: 230, w: 30, h: 30 },
    { id: 'extinguisher-1', type: 'extinguisher', label: 'Fire Ext.', color: '#e53935', x: 200, y: 400, w: 30, h: 30 },
    { id: 'floodlight-1', type: 'floodlight', label: 'Light 1', color: '#f9a825', x: 200, y: 250, w: 30, h: 30 },
    { id: 'floodlight-2', type: 'floodlight', label: 'Light 2', color: '#f9a825', x: 910, y: 270, w: 30, h: 30 },
  );
  // Text label
  els.push({ id: 'text-parking', type: 'text', label: 'PARKING AREA', color: '#1e88e5', hideBorder: true, fontSize: 18, bold: true, x: 620, y: 385, w: 170, h: 26 });
  // Garden benches
  els.push({ id: 'seat-g1', type: 'seat', label: 'Bench 1', color: '#43a047', x: 300, y: 480, w: 60, h: 30 });
  els.push({ id: 'seat-g2', type: 'seat', label: 'Bench 2', color: '#43a047', x: 460, y: 480, w: 60, h: 30 });
  return recomputeParents(els.map((e) => ({ ...e, parentId: null }) as PlanElement));
}
