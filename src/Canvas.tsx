import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState,
  type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, type SVGAttributes,
} from 'react';
import ElementShape, { type ElementPointerHandler, type Mode } from './ElementShape';
import {
  TYPES, GRID, snap, clamp, bbox, center, unionBox, translate, resizeTo, recomputeParents, toPolygon,
  rotatePt, rotateAround, corners, movableIds, strokeWidthOf, isEllipse, labelBelow,
  keepInside, keepGroupInside, minPlanSize, elementsAt,
  type Box, type PlanElement, type PlanSize, type Point, type Vec,
} from './elements';

type HandleKey = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const HANDLES: Record<HandleKey, CSSProperties['cursor']> = {
  nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize',
  se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize',
};
const HANDLE_KEYS = Object.keys(HANDLES) as HandleKey[];
const MIN_SIZE = 10;
const ROTATE_SNAP = 15; // degrees
const LOCK_ICON = 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4';

function handlePos(b: Box, h: HandleKey): Point {
  const x = h.includes('w') ? b.x : h.includes('e') ? b.x + b.w : b.x + b.w / 2;
  const y = h.includes('n') ? b.y : h.includes('s') ? b.y + b.h : b.y + b.h / 2;
  return [x, y];
}

interface View { x: number; y: number; k: number }

/** What a View-mode click on the plan found: the exact position and the elements under it. */
export interface PlanClick {
  /** Plan coordinates, measured from the plan area's top-left corner. */
  x: number;
  y: number;
  /** Topmost element under the point (null on empty plan). */
  element: PlanElement | null;
  /** Other elements under the point, from the next one down (e.g. the room, then the boundary). */
  inside: PlanElement[];
}

type AreaHandle = 'e' | 's' | 'se';
const AREA_HANDLES: Record<AreaHandle, CSSProperties['cursor']> = { e: 'ew-resize', s: 'ns-resize', se: 'nwse-resize' };

const round2 = (v: number) => Math.round(v * 100) / 100;

/** What a drag is doing; each kind carries only the data it needs. */
type DragSpec =
  | { kind: 'pan'; targetId: string | null }
  | { kind: 'marquee'; baseSelection: string[] }
  | { kind: 'move'; id: string; ids: Set<string>; clickSelect: string | null; bounds: Box | null }
  | { kind: 'area'; handle: AreaHandle; size0: PlanSize; min: PlanSize }
  | { kind: 'resize'; id: string; handle: HandleKey; box: Box; rot: number; c: Vec }
  | { kind: 'rotate'; id: string; c: Vec; rot0: number; a0: number; ids: Set<string> }
  | { kind: 'vertex'; id: string; index: number; forceCommit?: boolean };

/** State shared by every drag. `before` is the plan when the drag started (for undo). */
type DragState = DragSpec & {
  before: PlanElement[];
  base: PlanElement[];
  last?: PlanElement[];
  sx: number; sy: number;
  lastX: number; lastY: number;
  start: Vec;
  view: View;
  moved: boolean;
};

/** Anything with a pointer position that can stop propagation (React or native events). */
interface PointerLike { clientX: number; clientY: number; stopPropagation(): void }

export interface CanvasHandle {
  fit(): void;
  /** World coordinates of the middle of the visible canvas. */
  center(): Vec;
}

interface CanvasProps {
  elements: PlanElement[];
  /** Size of the plan area; elements are kept inside it. */
  size: PlanSize;
  selectedIds: string[];
  mode: Mode;
  snapOn: boolean;
  showGrid: boolean;
  onSelect: (ids: string[]) => void;
  /** Live change (during a drag); no undo entry. */
  onChange: (els: PlanElement[]) => void;
  /** End of a change: record `before` for undo. */
  onCommit: (before: PlanElement[]) => void;
  /** Live plan-area resize, and its end (with the size before, for undo). */
  onSizeChange: (size: PlanSize) => void;
  onSizeCommit: (before: PlanSize) => void;
  /** "Show details" in the View-mode popup. */
  onPlanAction: (click: PlanClick) => void;
}

const Canvas = forwardRef<CanvasHandle, CanvasProps>(function Canvas(
  { elements, size: plan, selectedIds, mode, snapOn, showGrid, onSelect, onChange, onCommit, onSizeChange, onSizeCommit, onPlanAction },
  ref
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [popover, setPopover] = useState<PlanClick | null>(null);
  const [cursor, setCursor] = useState<Vec | null>(null); // pointer position on the plan
  const [marquee, setMarquee] = useState<Box | null>(null); // selection box in world coords

  // Refs so window listeners always see fresh values.
  const viewRef = useRef(view); viewRef.current = view;
  const sizeRef = useRef(size); sizeRef.current = size;
  const elsRef = useRef(elements); elsRef.current = elements;
  const propsRef = useRef({ mode, snapOn, plan, selectedIds, onSelect, onChange, onCommit, onSizeChange, onSizeCommit });
  propsRef.current = { mode, snapOn, plan, selectedIds, onSelect, onChange, onCommit, onSizeChange, onSizeCommit };
  const drag = useRef<DragState | null>(null);

  const toWorld = (cx: number, cy: number): Vec => {
    const r = svgRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k };
  };

  const zoomAt = (sx: number, sy: number, factor: number) =>
    setView((v) => {
      const k = clamp(v.k * factor, 0.1, 8);
      return { k, x: sx - ((sx - v.x) * k) / v.k, y: sy - ((sy - v.y) * k) / v.k };
    });

  const fit = useCallback(() => {
    const { w, h } = sizeRef.current;
    // Fit the whole plan area on screen.
    const area = propsRef.current.plan;
    const b = { x: 0, y: 0, w: area.w, h: area.h };
    if (!w) return setView({ x: 40, y: 40, k: 1 });
    const pad = 50;
    const k = clamp(Math.min((w - pad * 2) / (b.w || 1), (h - pad * 2) / (b.h || 1)), 0.1, 4);
    setView({ k, x: (w - b.w * k) / 2 - b.x * k, y: (h - b.h * k) / 2 - b.y * k });
  }, []);

  useImperativeHandle(ref, () => ({
    fit,
    center: () => {
      const v = viewRef.current, s = sizeRef.current, area = propsRef.current.plan;
      return { x: clamp((s.w / 2 - v.x) / v.k, 0, area.w), y: clamp((s.h / 2 - v.y) / v.k, 0, area.h) };
    },
  }), [fit]);

  // Track canvas size; fit the plan once on first measure.
  const fitted = useRef(false);
  useEffect(() => {
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      sizeRef.current = { w: width, h: height };
      setSize({ w: width, h: height });
      if (!fitted.current && width > 0) { fitted.current = true; fit(); }
    });
    ro.observe(wrapRef.current!);
    return () => ro.disconnect();
  }, [fit]);

  // Wheel / pinch zoom around the cursor (non-passive so we can block page scroll).
  useEffect(() => {
    const svg = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => setPopover(null), [mode]);
  useEffect(() => {
    if (popover?.element && !elements.some((e) => e.id === popover.element!.id)) setPopover(null);
  }, [elements, popover]);

  // ---- Dragging -----------------------------------------------------------

  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.lastX = e.clientX; d.lastY = e.clientY;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
    d.moved = true;
    const P = propsRef.current;
    const sn = (v: number) => (P.snapOn ? snap(v) : v);
    const p = toWorld(e.clientX, e.clientY);
    let next: PlanElement[] | null = null;

    switch (d.kind) {
      case 'pan':
        setView((v) => ({ ...v, x: d.view.x + e.clientX - d.sx, y: d.view.y + e.clientY - d.sy }));
        return;
      case 'marquee':
        setMarquee({ x: Math.min(d.start.x, p.x), y: Math.min(d.start.y, p.y), w: Math.abs(p.x - d.start.x), h: Math.abs(p.y - d.start.y) });
        return;
      case 'move': {
        let dx = sn(p.x - d.start.x), dy = sn(p.y - d.start.y);
        // Stop the group at the plan edge.
        if (d.bounds) {
          dx = clamp(dx, -d.bounds.x, P.plan.w - (d.bounds.x + d.bounds.w));
          dy = clamp(dy, -d.bounds.y, P.plan.h - (d.bounds.y + d.bounds.h));
        }
        next = d.base.map((el) => (d.ids.has(el.id) ? translate(el, dx, dy) : el));
        break;
      }
      case 'area': {
        // Resize the plan area; it can't get smaller than the elements on it.
        const w = d.handle.includes('e') ? Math.max(d.min.w, snap(p.x)) : d.size0.w;
        const h = d.handle.includes('s') ? Math.max(d.min.h, snap(p.y)) : d.size0.h;
        P.onSizeChange({ w, h });
        return;
      }
      case 'resize': {
        const ob = d.box;
        // Rotated boxes are resized in their own (unrotated) frame.
        const lp = d.rot ? rotatePt([p.x, p.y], d.c, -d.rot) : [p.x, p.y];
        const snL = d.rot ? (v: number) => v : sn;
        let x1 = ob.x, y1 = ob.y, x2 = ob.x + ob.w, y2 = ob.y + ob.h;
        // Unrotated boxes stop at the plan edge; rotated ones are slid back inside below.
        const px = d.rot ? snL(lp[0]) : clamp(snL(lp[0]), 0, P.plan.w);
        const py = d.rot ? snL(lp[1]) : clamp(snL(lp[1]), 0, P.plan.h);
        if (d.handle.includes('w')) x1 = Math.min(px, x2 - MIN_SIZE);
        if (d.handle.includes('e')) x2 = Math.max(px, x1 + MIN_SIZE);
        if (d.handle.includes('n')) y1 = Math.min(py, y2 - MIN_SIZE);
        if (d.handle.includes('s')) y2 = Math.max(py, y1 + MIN_SIZE);
        let nb: Box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
        if (d.rot) {
          const [wx, wy] = rotatePt([nb.x + nb.w / 2, nb.y + nb.h / 2], d.c, d.rot);
          nb = { ...nb, x: wx - nb.w / 2, y: wy - nb.h / 2 };
        }
        next = d.base.map((el) => (el.id === d.id ? resizeTo(el, ob, nb) : el));
        if (d.rot) next = keepGroupInside(next, new Set([d.id]), P.plan);
        break;
      }
      case 'rotate': {
        const a = (Math.atan2(p.y - d.c.y, p.x - d.c.x) * 180) / Math.PI;
        let delta = a - d.a0;
        if (P.snapOn !== e.shiftKey) delta = Math.round((d.rot0 + delta) / ROTATE_SNAP) * ROTATE_SNAP - d.rot0;
        next = keepGroupInside(d.base.map((el) => (d.ids.has(el.id) ? rotateAround(el, d.c, delta) : el)), d.ids, P.plan);
        break;
      }
      case 'vertex':
        next = d.base.map((el) => (el.id === d.id && el.points
          ? { ...el, points: el.points.map((q, i): Point => (i === d.index ? [clamp(sn(p.x), 0, P.plan.w), clamp(sn(p.y), 0, P.plan.h)] : q)) }
          : el));
        break;
    }
    if (next) { d.last = next; P.onChange(next); }
  };

  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const P = propsRef.current;

    if (d.kind === 'marquee') {
      setMarquee(null);
      if (!d.moved) return;
      // Select everything fully inside the box (added to what was already selected).
      const end = toWorld(d.lastX, d.lastY);
      const x1 = Math.min(d.start.x, end.x), x2 = Math.max(d.start.x, end.x);
      const y1 = Math.min(d.start.y, end.y), y2 = Math.max(d.start.y, end.y);
      const inside = elsRef.current
        .filter((el) => corners(el).every(([x, y]) => x >= x1 && x <= x2 && y >= y1 && y <= y2))
        .map((el) => el.id);
      P.onSelect([...new Set([...d.baseSelection, ...inside])]);
      return;
    }
    if (d.kind === 'area') {
      if (d.moved) P.onSizeCommit(d.size0);
      return;
    }
    if (d.kind === 'pan') {
      if (d.moved) return;
      // View mode: a click anywhere on the plan records its position and the elements under it.
      if (P.mode === 'view') {
        const { x, y } = d.start;
        if (x < 0 || y < 0 || x > P.plan.w || y > P.plan.h) { P.onSelect([]); setPopover(null); return; }
        const [element = null, ...inside] = elementsAt(elsRef.current, d.start);
        P.onSelect(element ? [element.id] : []);
        setPopover({ x: round2(x), y: round2(y), element, inside });
      } else if (d.targetId) {
        P.onSelect([d.targetId]);
      } else {
        P.onSelect([]);
        setPopover(null);
      }
      return;
    }
    // Clicking (not dragging) one element of a multi-selection selects just that element.
    if (d.kind === 'move' && !d.moved && d.clickSelect) P.onSelect([d.clickSelect]);
    const forceCommit = d.kind === 'vertex' && d.forceCommit;
    const result = d.last ?? (forceCommit ? d.base : null);
    if (result) {
      P.onChange(recomputeParents(keepInside(result, P.plan)));
      P.onCommit(d.before);
    }
  };

  const startDrag = (e: PointerLike, d: DragSpec & { before?: PlanElement[]; base?: PlanElement[] }) => {
    e.stopPropagation();
    const before = d.before ?? elsRef.current;
    drag.current = {
      ...d, before, base: d.base ?? before,
      sx: e.clientX, sy: e.clientY, lastX: e.clientX, lastY: e.clientY,
      start: toWorld(e.clientX, e.clientY), view: viewRef.current, moved: false,
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const startDragRef = useRef(startDrag); startDragRef.current = startDrag;

  // Stable handler so memoized shapes don't re-render on every frame.
  const onElementDown = useCallback<ElementPointerHandler>((e, el) => {
    if (e.button !== 0) return;
    const P = propsRef.current;
    if (P.mode === 'view') return startDragRef.current(e, { kind: 'pan', targetId: el.id });
    const cur = P.selectedIds;
    const inSelection = cur.includes(el.id);
    // Shift+click adds or removes the element from the selection.
    if (e.shiftKey) {
      e.stopPropagation();
      P.onSelect(inSelection ? cur.filter((id) => id !== el.id) : [...cur, el.id]);
      return;
    }
    // Locked elements can be selected but not moved: dragging them pans the canvas instead.
    if (el.locked) return startDragRef.current(e, { kind: 'pan', targetId: el.id });
    // Dragging any selected element moves the whole selection.
    const ids = inSelection ? cur : [el.id];
    if (!inSelection) P.onSelect([el.id]);
    const moving = movableIds(elsRef.current, ids);
    startDragRef.current(e, {
      kind: 'move', id: el.id, ids: moving,
      clickSelect: inSelection && cur.length > 1 ? el.id : null,
      bounds: unionBox(elsRef.current.filter((x) => moving.has(x.id))),
    });
  }, []);

  const onBackgroundDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    // Shift+drag on empty space draws a selection box.
    if (e.shiftKey && e.button === 0 && mode === 'builder') {
      return startDrag(e, { kind: 'marquee', baseSelection: selectedIds });
    }
    startDrag(e, { kind: 'pan', targetId: null });
  };

  const onHover = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toWorld(e.clientX, e.clientY);
    setCursor(p.x >= 0 && p.y >= 0 && p.x <= plan.w && p.y <= plan.h ? p : null);
  };

  // ---- Selection handles (builder only) ----------------------------------

  const selSet = new Set(selectedIds);
  const sel = mode === 'builder' && selectedIds.length === 1 ? elements.find((el) => el.id === selectedIds[0]) : undefined;
  const k = view.k;
  const hs = 9 / k;

  const renderHandles = (): ReactElement | ReactElement[] | null => {
    if (!sel) return null;
    const t = TYPES[sel.type];
    const b = bbox(sel);
    const c = center(sel);
    const rot = sel.points ? 0 : sel.rotation || 0;
    const out: ReactElement[] = [];
    const outline = (
      <rect key="outline" x={b.x} y={b.y} width={b.w} height={b.h} fill="none"
        stroke={sel.locked ? '#9e9e9e' : '#2962ff'} strokeWidth={1 / k} strokeDasharray={`${4 / k} ${3 / k}`} pointerEvents="none" />
    );

    if (sel.locked) {
      const s = 14 / k;
      return (
        <g transform={rot ? `rotate(${rot} ${c.x} ${c.y})` : undefined}>
          {outline}
          <svg x={b.x + b.w + 3 / k} y={b.y - s - 3 / k} width={s} height={s} viewBox="0 0 24 24" pointerEvents="none">
            <rect width="24" height="24" rx="5" fill="#37474f" />
            <path d={LOCK_ICON} transform="translate(4.8 3.6) scale(0.6)" fill="none" stroke="#fff" strokeWidth={2.5} strokeLinejoin="round" />
          </svg>
        </g>
      );
    }

    // Box handles and the rotate handle live in the element's rotated frame.
    const boxed: ReactElement[] = [];
    if (t.kind === 'area') {
      boxed.push(outline);
      for (const h of HANDLE_KEYS) {
        const [x, y] = handlePos(b, h);
        boxed.push(<rect key={h} x={x - hs / 2} y={y - hs / 2} width={hs} height={hs} className="handle"
          strokeWidth={1.5 / k} style={{ cursor: HANDLES[h] }}
          onPointerDown={(e) => startDrag(e, { kind: 'resize', id: sel.id, handle: h, box: b, rot, c })} />);
      }
    }
    const ry = b.y - 28 / k;
    boxed.push(
      <line key="rot-line" x1={c.x} y1={b.y} x2={c.x} y2={ry} stroke="#2962ff" strokeWidth={1 / k} pointerEvents="none" />,
      <circle key="rot" cx={c.x} cy={ry} r={hs * 0.65} className="rotate-handle" strokeWidth={1.5 / k}
        onPointerDown={(e) => {
          const start = toWorld(e.clientX, e.clientY);
          startDrag(e, {
            kind: 'rotate', id: sel.id, c, rot0: rot, ids: movableIds(elsRef.current, [sel.id]),
            a0: (Math.atan2(start.y - c.y, start.x - c.x) * 180) / Math.PI,
          });
        }}>
        <title>Drag to rotate (snaps to 15°, hold Shift to toggle snapping)</title>
      </circle>
    );
    out.push(<g key="boxed" transform={rot ? `rotate(${rot} ${c.x} ${c.y})` : undefined}>{boxed}</g>);

    // Rectangles of reshapeable types get edge dots too; using one turns the rectangle into a polygon.
    const pts = sel.points ?? (t.reshape && !sel.shape ? toPolygon(sel).points : null);
    if (pts) {
      const closed = t.kind === 'area';
      const minPts = closed ? 3 : 2;
      const edges = closed ? pts.length : pts.length - 1;
      // Where the resize handles are, so edge dots never sit on top of them.
      const handleSpots = t.kind === 'area'
        ? HANDLE_KEYS.map((h) => (rot ? rotatePt(handlePos(b, h), c, rot) : handlePos(b, h)))
        : [];
      for (let i = 0; i < edges; i++) {
        const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
        const at = (f: number): Point => [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
        const mid = at(0.5);
        const crowded = handleSpots.some(([hx, hy]) => Math.hypot(hx - mid[0], hy - mid[1]) < hs * 1.5);
        const [mx, my] = crowded ? at(0.3) : mid;
        out.push(<circle key={`m${i}`} cx={mx} cy={my} r={hs * 0.4} className="midpoint"
          strokeWidth={1 / k}
          onPointerDown={(e) => {
            const before = elsRef.current;
            const base = before.map((el) => (el.id === sel.id
              ? { ...toPolygon(el), points: [...pts.slice(0, i + 1), [mx, my] as Point, ...pts.slice(i + 1)] }
              : el));
            onChange(base);
            startDrag(e, { kind: 'vertex', id: sel.id, index: i + 1, before, base, forceCommit: true });
          }}>
          <title>Drag to add a corner</title>
        </circle>);
      }
      if (sel.points) pts.forEach(([x, y], i) => {
        out.push(<circle key={`v${i}`} cx={x} cy={y} r={hs * 0.6} className="vertex" strokeWidth={1.5 / k}
          onPointerDown={(e) => startDrag(e, { kind: 'vertex', id: sel.id, index: i })}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (pts.length <= minPts) return;
            const before = elsRef.current;
            onChange(recomputeParents(before.map((el) => (el.id === sel.id
              ? { ...toPolygon(el), points: pts.filter((_, j) => j !== i) } : el))));
            onCommit(before);
          }}>
          <title>Drag to move · double-click to remove</title>
        </circle>);
      });
    }
    return out;
  };

  // With several elements selected: a bold padded outline around each (white halo + blue line + light tint),
  // and a count badge above the group. Locked members get a gray dashed outline instead.
  const renderMultiOutlines = (): ReactElement[] | null => {
    if (mode !== 'builder' || selectedIds.length < 2) return null;
    const chosen = elements.filter((el) => selSet.has(el.id));
    if (chosen.length < 2) return null;
    const out: ReactElement[] = [];
    let minX = Infinity, minY = Infinity;
    for (const el of chosen) {
      const pad = 5 / k + strokeWidthOf(el) / 2;
      const b = bbox(el);
      const c = center(el);
      const rot = el.points ? 0 : el.rotation || 0;
      // Small icon items have their label underneath: wrap it too so the outline never crosses the text.
      const below = labelBelow(el) ? 16 : 0;
      const x = b.x - pad, y = b.y - pad, w = b.w + pad * 2, h = b.h + pad * 2 + Math.max(0, below - pad);
      const color = el.locked ? '#78909c' : '#2962ff';
      const draw = (key: string, extra: SVGAttributes<SVGElement>) => {
        const props: SVGAttributes<SVGElement> = {
          pointerEvents: 'none',
          transform: rot ? `rotate(${rot} ${c.x} ${c.y})` : undefined,
          ...extra,
        };
        return isEllipse(el) && !below
          ? <ellipse key={key} cx={c.x} cy={c.y} rx={w / 2} ry={h / 2} {...props} />
          : <rect key={key} x={x} y={y} width={w} height={h} rx={4 / k} {...props} />;
      };
      out.push(
        draw(`halo-${el.id}`, { fill: 'none', stroke: '#fff', strokeWidth: 5 / k }),
        draw(`sel-${el.id}`, {
          fill: el.locked ? 'rgba(120, 144, 156, 0.10)' : 'rgba(41, 98, 255, 0.12)',
          stroke: color, strokeWidth: 2.5 / k,
          strokeDasharray: el.locked ? `${5 / k} ${3 / k}` : undefined,
        }),
      );
      for (const [px, py] of corners(el)) { minX = Math.min(minX, px - pad); minY = Math.min(minY, py - pad); }
    }
    // Count badge
    const label = `${chosen.length} selected`;
    const fs = 11 / k, bw = (label.length * 6.4 + 14) / k, bh = 18 / k;
    out.push(
      <g key="sel-badge" pointerEvents="none">
        <rect x={minX} y={minY - bh - 4 / k} width={bw} height={bh} rx={bh / 2} fill="#2962ff" />
        <text x={minX + bw / 2} y={minY - 4 / k - bh / 2 + fs * 0.36} fontSize={fs} fill="#fff" textAnchor="middle"
          fontWeight="600" className="label">{label}</text>
      </g>
    );
    return out;
  };

  // Plan-area resize handles (right edge, bottom edge, corner), builder only.
  const renderAreaHandles = () => {
    if (mode !== 'builder') return null;
    const s = 10 / k;
    const spots: Record<AreaHandle, Point> = { e: [plan.w, plan.h / 2], s: [plan.w / 2, plan.h], se: [plan.w, plan.h] };
    return (
      <g className="area-handles">
        {(Object.keys(spots) as AreaHandle[]).map((h) => (
          <rect key={h} x={spots[h][0] - s / 2} y={spots[h][1] - s / 2} width={s} height={s} rx={2 / k}
            className="area-handle" strokeWidth={1.5 / k} style={{ cursor: AREA_HANDLES[h] }}
            onPointerDown={(e) => startDrag(e, { kind: 'area', handle: h, size0: plan, min: minPlanSize(elsRef.current) })}>
            <title>Drag to resize the plan area</title>
          </rect>
        ))}
        <text x={plan.w} y={plan.h + 18 / k} fontSize={11 / k} textAnchor="end" fill="#78909c" className="label">
          {plan.w} × {plan.h}
        </text>
      </g>
    );
  };

  // ---- Render -------------------------------------------------------------


  return (
    <div ref={wrapRef} className={`canvas-wrap ${mode}`}>
      <svg ref={svgRef} className="canvas" onPointerDown={onBackgroundDown} onPointerMove={onHover} onPointerLeave={() => setCursor(null)}>
        <defs>
          <pattern id="grid-major" width={GRID * 5} height={GRID * 5} patternUnits="userSpaceOnUse">
            {k >= 0.5 && (<>
              <path d={`M ${GRID} 0 V ${GRID * 5} M ${GRID * 2} 0 V ${GRID * 5} M ${GRID * 3} 0 V ${GRID * 5} M ${GRID * 4} 0 V ${GRID * 5}`} stroke="#eceff1" strokeWidth={1 / k} />
              <path d={`M 0 ${GRID} H ${GRID * 5} M 0 ${GRID * 2} H ${GRID * 5} M 0 ${GRID * 3} H ${GRID * 5} M 0 ${GRID * 4} H ${GRID * 5}`} stroke="#eceff1" strokeWidth={1 / k} />
            </>)}
            <path d={`M ${GRID * 5} 0 L 0 0 0 ${GRID * 5}`} fill="none" stroke="#cfd8dc" strokeWidth={1 / k} />
          </pattern>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${k})`}>
          {/* The plan area: white, with the grid in builder mode. Everything outside it is off the plan. */}
          <rect x={0} y={0} width={plan.w} height={plan.h} fill="#fff" stroke="#b0bec5" strokeWidth={1 / k} pointerEvents="none" />
          {mode === 'builder' && showGrid && (
            <rect x={0} y={0} width={plan.w} height={plan.h} fill="url(#grid-major)" pointerEvents="none" />
          )}
          {elements.map((el) => (
            <ElementShape key={el.id} el={el} mode={mode} selected={selSet.has(el.id)} onPointerDown={onElementDown} />
          ))}
          {renderHandles()}
          {renderMultiOutlines()}
          {renderAreaHandles()}
          {mode === 'view' && popover && (
            <g pointerEvents="none" className="click-marker">
              <circle cx={popover.x} cy={popover.y} r={7 / k} fill="rgba(229, 57, 53, 0.15)" stroke="#e53935" strokeWidth={2 / k} />
              <path d={`M ${popover.x - 11 / k} ${popover.y} h ${22 / k} M ${popover.x} ${popover.y - 11 / k} v ${22 / k}`} stroke="#e53935" strokeWidth={1.5 / k} />
            </g>
          )}
          {marquee && (
            <rect x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} fill="rgba(41, 98, 255, 0.14)"
              stroke="#2962ff" strokeWidth={1.5 / k} strokeDasharray={`${6 / k} ${4 / k}`} pointerEvents="none" />
          )}
        </g>
      </svg>

      {popover && (
        <div className="popover" style={{ left: popover.x * k + view.x, top: popover.y * k + view.y }}>
          <div className="popover-head">
            {popover.element
              ? <span className="chip" style={{ background: popover.element.color }}>{TYPES[popover.element.type].name}</span>
              : <span className="chip" style={{ background: '#78909c' }}>Plan</span>}
            <button className="icon-btn" onClick={() => { setPopover(null); onSelect([]); }} aria-label="Close">×</button>
          </div>
          {popover.element ? (
            <>
              <div className="popover-label">{popover.element.label || <em>Unlabeled</em>}</div>
              <div className="mono muted">{popover.element.id}</div>
            </>
          ) : (
            <div className="popover-label">Empty spot</div>
          )}
          <div className="popover-pos">x {Math.round(popover.x)} · y {Math.round(popover.y)}</div>
          {popover.inside.length > 0 && (
            <div className="small muted">Inside: {popover.inside.map((e) => e.label || e.id).join(' › ')}</div>
          )}
          <button className="primary" onClick={() => onPlanAction(popover)}>Show details</button>
        </div>
      )}

      <div className="status-bar">
        {mode === 'view' ? 'Click anywhere on the plan' : `Plan ${plan.w} × ${plan.h}`}
        {cursor && <span className="mono"> · x {Math.round(cursor.x)}, y {Math.round(cursor.y)}</span>}
      </div>

      <div className="zoom-controls">
        <button onClick={() => zoomAt(size.w / 2, size.h / 2, 1 / 1.25)} title="Zoom out">−</button>
        <span className="zoom-level">{Math.round(k * 100)}%</span>
        <button onClick={() => zoomAt(size.w / 2, size.h / 2, 1.25)} title="Zoom in">+</button>
        <button onClick={fit} title="Fit to screen">Fit</button>
      </div>
    </div>
  );
});

export default Canvas;
