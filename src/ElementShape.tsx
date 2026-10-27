import { memo, type PointerEvent as ReactPointerEvent, type SVGAttributes } from 'react';
import {
  TYPES, ICON_BOUNDS, areaStyle, bbox, clamp, strokeWidthOf, isEllipse, backgroundOpacity,
  type Box, type ElementType, type PlanElement,
} from './elements';
import { DEFAULT_FONT_SIZE, LINE_HEIGHT, fontWeight, layoutText } from './text';

export type Mode = 'builder' | 'view';
export type ElementPointerHandler = (e: ReactPointerEvent<SVGGElement>, el: PlanElement) => void;

export function TypeIcon({ type, size = 18, color = 'currentColor' }: { type: ElementType; size?: number; color?: string }) {
  const t = TYPES[type];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={type === 'wall' ? 4 : 2}
      strokeLinecap="round" strokeLinejoin="round" strokeDasharray={t.dashed ? '4 3' : undefined}>
      <path d={t.icon} />
    </svg>
  );
}

// `flip` turns the text 180° around its middle so labels on rotated shapes never read upside down.
interface LabelProps { x: number; y: number; size: number; text: string; anchor?: 'start' | 'middle'; flip?: boolean; fill?: string }

function Label({ x, y, size, text, anchor = 'middle', flip = false, fill = '#263238' }: LabelProps) {
  const midX = anchor === 'start' ? x + (String(text).length * size * 0.55) / 2 : x;
  return (
    <text x={x} y={y} fontSize={size} textAnchor={anchor} fill={fill} stroke="#fff"
      transform={flip ? `rotate(180 ${midX} ${y - size * 0.35})` : undefined}
      strokeWidth={size / 4} paintOrder="stroke" pointerEvents="none" className="label">
      {text}
    </text>
  );
}

interface ShapeIconProps { type: ElementType; x: number; y: number; size: number; color: string; opacity?: number }

function ShapeIcon({ type, x, y, size, color, opacity }: ShapeIconProps) {
  if (size < 6) return null;
  // Keep the drawn line about 2 units thick whatever the icon size, so big fitted icons stay "line drawings".
  const sw = clamp((2 * 24) / size, 0.4, 1.8);
  return (
    <svg x={x} y={y} width={size} height={size} viewBox="0 0 24 24" overflow="visible" pointerEvents="none" opacity={opacity}>
      <path d={TYPES[type].icon} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Share of the element's box a fitted icon fills. */
const FIT_FILL = 0.95;
/** Line thickness of a fitted icon, in plan units, so big icons stay simple line drawings. */
const FIT_LINE = 2;

/**
 * Icon scaled up as far as it goes inside `box` (95%), keeping its proportions and centered.
 * Uses the icon's measured line bounds rather than its 24×24 drawing box, so there is no built-in margin,
 * and leaves room for the line thickness so nothing pokes past the edge.
 */
function FittedIcon({ type, box, color, opacity }: { type: ElementType; box: Box; color: string; opacity?: number }) {
  const [ix, iy, iw0, ih0] = ICON_BOUNDS[type];
  const iw = Math.max(iw0, 1), ih = Math.max(ih0, 1);
  const availW = box.w * FIT_FILL - FIT_LINE, availH = box.h * FIT_FILL - FIT_LINE;
  const scale = Math.max(0.01, Math.min(availW / iw, availH / ih));
  const w = iw * scale, h = ih * scale;
  const sw = FIT_LINE / scale; // line width in icon units
  return (
    <svg x={box.x + (box.w - w) / 2 - FIT_LINE / 2} y={box.y + (box.h - h) / 2 - FIT_LINE / 2}
      width={w + FIT_LINE} height={h + FIT_LINE} viewBox={`${ix - sw / 2} ${iy - sw / 2} ${iw + sw} ${ih + sw}`}
      overflow="visible" pointerEvents="none" opacity={opacity} className="fitted-icon">
      <path d={TYPES[type].icon} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface ElementShapeProps {
  el: PlanElement;
  selected: boolean;
  mode: Mode;
  onPointerDown: ElementPointerHandler;
}

function ElementShape({ el, selected, mode, onPointerDown }: ElementShapeProps) {
  // Hidden: not drawn in View mode; a faint ghost in Builder so it can still be found and edited.
  if (el.hidden && mode === 'view') return null;
  const t = TYPES[el.type];
  const label = el.hideLabel ? '' : el.label;
  const color = el.color || t.color;
  const b = bbox(el);
  const emphasize = mode === 'view' && selected;
  const cls = `el el-${el.type}${selected ? ' selected' : ''}${el.hidden ? ' ghost' : ''}`;
  const down = (e: ReactPointerEvent<SVGGElement>) => onPointerDown(e, el);

  if (t.kind === 'line' && el.points) {
    const pts = el.points.map((p) => p.join(',')).join(' ');
    const sw = strokeWidthOf(el) * (emphasize ? 1.6 : 1);
    // Put the label on the longest segment.
    let best = -1, lx = 0, ly = 0, vertical = false;
    for (let i = 0; i < el.points.length - 1; i++) {
      const [x1, y1] = el.points[i], [x2, y2] = el.points[i + 1];
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len > best) {
        best = len; lx = (x1 + x2) / 2; ly = (y1 + y2) / 2;
        vertical = Math.abs(x2 - x1) < Math.abs(y2 - y1);
      }
    }
    return (
      <g className={cls} onPointerDown={down} data-id={el.id}>
        <polyline points={pts} fill="none" stroke="transparent" strokeWidth={Math.max(18, sw + 8)} strokeLinecap="round" strokeLinejoin="round" pointerEvents="stroke" />
        <polyline points={pts} fill="none" stroke={color} strokeWidth={sw} pointerEvents="none"
          strokeLinecap={el.type === 'wall' ? 'square' : 'butt'} strokeLinejoin="miter"
          strokeDasharray={el.type === 'partition' ? '10 6' : undefined} />
        {label && (vertical
          ? <Label x={lx + sw / 2 + 5} y={ly + 4} size={11} text={label} anchor="start" />
          : <Label x={lx} y={ly - sw / 2 - 6} size={11} text={label} />)}
      </g>
    );
  }

  const st = areaStyle(el.type);
  const rot = el.points ? 0 : el.rotation || 0;
  const flip = rot > 90 && rot < 270;
  const isBoundary = el.type === 'boundary';
  const props: SVGAttributes<SVGElement> = {
    fill: color,
    fillOpacity: backgroundOpacity(el),
    stroke: el.hideBorder ? 'none' : color,
    strokeWidth: strokeWidthOf(el) * (emphasize ? 1.8 : 1),
    strokeDasharray: st.dash,
    // The boundary is only grabbable on its outline so the inside stays free for panning.
    // Text labels ignore clicks in View mode (set here too: a child's value overrides its group's).
    pointerEvents: isBoundary || (t.displayOnly && mode === 'view') ? 'none' : 'all',
  };
  const pts = el.points && el.points.map((p) => p.join(',')).join(' ');
  const round = isEllipse(el);
  const ellipse = (p: SVGAttributes<SVGElement>) => <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} {...p} />;
  const shape = el.points
    ? <polygon points={pts} strokeLinejoin="round" {...props} />
    : round ? ellipse(props)
    : <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={st.rx} {...props} />;

  const minSide = Math.min(b.w, b.h);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  let content = null;
  if (t.displayOnly) {
    // Text label: fixed font size (resizing the box doesn't change it), centered in the box.
    // With wrap on, lines break to fit the box width; typed line breaks are always kept.
    const style = { fontSize: el.fontSize ?? DEFAULT_FONT_SIZE, bold: !!el.bold, italic: !!el.italic };
    const fs = style.fontSize;
    const lines = label ? layoutText(label, style, el.wrap ? b.w - 4 : undefined) : [];
    const lh = fs * LINE_HEIGHT;
    const firstBaseline = cy - ((lines.length - 1) * lh) / 2 + fs * 0.35;
    content = lines.length > 0 && (
      <text x={cx} fontSize={fs} textAnchor="middle" fill={color} stroke="#fff" strokeWidth={fs / 4} paintOrder="stroke"
        // Inline style so it wins over the .label class's font-weight.
        style={{ fontWeight: fontWeight(style.bold), fontStyle: style.italic ? 'italic' : 'normal' }}
        transform={flip ? `rotate(180 ${cx} ${cy})` : undefined} pointerEvents="none" className="label text-block">
        {lines.map((line, i) => <tspan key={i} x={cx} y={firstBaseline + i * lh}>{line || '\u00a0'}</tspan>)}
      </text>
    );
  } else if (isBoundary) {
    content = label && <Label x={cx} y={b.y - 12} size={14} text={label} flip={flip} />;
  } else if (el.iconFit) {
    // Icon scaled to fill the element. Containers keep their label in the corner; others put it below.
    const fs = t.container ? clamp(minSide / 10, 9, 13) : clamp(minSide / 6, 9, 13);
    content = (
      <>
        <FittedIcon type={el.type} box={b} color={color} opacity={t.container ? 0.45 : 1} />
        {label && (t.container
          ? <Label x={b.x + 8} y={b.y + 8 + fs} size={fs} text={label} anchor="start" flip={flip} />
          : <Label x={cx} y={b.y + b.h + fs + 1} size={fs} text={label} flip={flip} />)}
      </>
    );
  } else if (t.iconOnly) {
    const s = minSide * 0.65;
    content = (
      <>
        <ShapeIcon type={el.type} x={cx - s / 2} y={cy - s / 2} size={s} color={color} />
        {label && <Label x={cx} y={b.y + b.h + 10} size={9} text={label} flip={flip} />}
      </>
    );
  } else if (t.container) {
    // Rooms and lawns hold other elements, so label them near the top edge, out of the way.
    const fs = clamp(minSide / 10, 9, 13);
    const is = fs * 1.3;
    if (round) {
      const textW = (label?.length ?? 0) * fs * 0.55;
      const left = cx - (is + 4 + textW) / 2;
      const y0 = b.y + Math.max(8, b.h * 0.12);
      content = (
        <>
          <ShapeIcon type={el.type} x={left} y={y0} size={is} color={color} />
          {label && <Label x={left + is + 4} y={y0 + is * 0.78} size={fs} text={label} anchor="start" flip={flip} />}
        </>
      );
    } else if (el.points) {
      // Center under the topmost edge so the label stays inside hexagons, L-shapes, etc.
      const poly = el.points;
      let top = { x: 0, y: Infinity };
      let topAvg = Infinity;
      poly.forEach((p, i) => {
        const q = poly[(i + 1) % poly.length];
        const avgY = (p[1] + q[1]) / 2;
        if (avgY < topAvg) { topAvg = avgY; top = { x: (p[0] + q[0]) / 2, y: Math.max(p[1], q[1]) }; }
      });
      const textW = (label?.length ?? 0) * fs * 0.55;
      const left = top.x - (is + 4 + textW) / 2;
      content = (
        <>
          <ShapeIcon type={el.type} x={left} y={top.y + 6} size={is} color={color} />
          {label && <Label x={left + is + 4} y={top.y + 6 + is * 0.78} size={fs} text={label} anchor="start" flip={flip} />}
        </>
      );
    } else {
      content = (
        <>
          <ShapeIcon type={el.type} x={b.x + 6} y={b.y + 6} size={is} color={color} />
          {label && <Label x={b.x + 10 + is} y={b.y + 6 + is * 0.78} size={fs} text={label} anchor="start" flip={flip} />}
        </>
      );
    }
  } else {
    const fs = clamp(minSide / 6, 8, 14);
    const is = clamp(minSide * 0.3, 0, 26);
    const top = cy - (is + 4 + fs) / 2;
    content = (
      <>
        <ShapeIcon type={el.type} x={cx - is / 2} y={top} size={is} color={color} />
        {label && <Label x={cx} y={top + is + 4 + fs * 0.8} size={fs} text={label} flip={flip} />}
      </>
    );
  }

  return (
    <g className={cls} onPointerDown={down} data-id={el.id}
      // Display-only elements (text labels) can't be clicked in View mode; clicks go to whatever is underneath.
      pointerEvents={t.displayOnly && mode === 'view' ? 'none' : undefined}
      transform={rot ? `rotate(${rot} ${cx} ${cy})` : undefined}>
      {shape}
      {isBoundary && (round
        ? ellipse({ fill: 'none', stroke: 'transparent', strokeWidth: Math.max(18, strokeWidthOf(el) + 8), pointerEvents: 'stroke' })
        : el.points
        ? <polygon points={pts} fill="none" stroke="transparent" strokeWidth={Math.max(18, strokeWidthOf(el) + 8)} pointerEvents="stroke" />
        : <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="none" stroke="transparent" strokeWidth={Math.max(18, strokeWidthOf(el) + 8)} pointerEvents="stroke" />)}
      {content}
    </g>
  );
}

export default memo(ElementShape);
