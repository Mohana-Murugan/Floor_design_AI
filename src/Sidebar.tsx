import { useEffect, useRef } from 'react';
import {
  TYPES, GROUPS, COLORS, bbox, strokeWidthOf, defaultStrokeWidth, shapePresets, activePreset,
  hasIcon, showsBackground, defaultBackground, typeEntries,
  type BaseElement, type Box, type ElementType, type GroupKey, type PlanElement, type PlanSize, type ShapePreset,
} from './elements';
import { TypeIcon } from './ElementShape';
import { DEFAULT_FONT_SIZE } from './text';

/** Fields the panels can set directly. Position/size only apply to box shapes. */
export type ElementPatch = Partial<Pick<BaseElement, 'label' | 'color' | 'strokeWidth'>> & Partial<Box>;

/** Everything the panels can ask the app to do. Most act on the whole selection. */
export interface Actions {
  select(id: string | string[] | null): void;
  /** Layer list click: additive (Shift) toggles, otherwise selects just this one. */
  pick(id: string, additive: boolean): void;
  patch(p: ElementPatch): void;
  update(fn: (el: PlanElement) => PlanElement): void;
  rotate(deg: number): void;
  rotateTo(angle: number): void;
  toggleLock(id: string): void;
  toggleHidden(id: string): void;
  setLocked(locked: boolean): void;
  setShape(preset: ShapePreset): void;
  duplicate(): void;
  toFront(): void;
  toBack(): void;
  remove(): void;
}

const EYE_PATH = 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6';
const EYE_OFF_PATH = 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6';

export function EyeIcon({ visible, size = 14 }: { visible: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={visible ? EYE_PATH : EYE_OFF_PATH} />
    </svg>
  );
}

const LOCKED_PATH = 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4';
const UNLOCKED_PATH = 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 7.5-2';

export function LockIcon({ locked, size = 14 }: { locked: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={locked ? LOCKED_PATH : UNLOCKED_PATH} />
    </svg>
  );
}

// Checkbox that can also show a "mixed" state for multi-selections.
/** `checked` is null when a multi-selection is mixed. */
function Toggle({ label, checked, onChange }: { label: string; checked: boolean | null; onChange: (v: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = checked === null; }, [checked]);
  return (
    <label className="toggle">
      <input ref={ref} type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

// Display options shared by the single and multi panels. `els` is the list being edited.
function DisplayOptions({ els, actions }: { els: PlanElement[]; actions: Actions }) {
  const state = (fn: (e: PlanElement) => boolean): boolean | null => (els.every(fn) ? true : els.some(fn) ? null : false);
  const areas = els.filter((e) => TYPES[e.type].kind === 'area');
  const withIcon = els.filter(hasIcon);
  return (
    <div className="field">
      <span>Display</span>
      <div className="toggles">
        <Toggle label="Visible" checked={state((e) => !e.hidden)}
          onChange={(v) => actions.update((e) => ({ ...e, hidden: v ? undefined : true }))} />
        {/* A text label *is* its label, so hiding it isn't offered. */}
        {!els.some((e) => TYPES[e.type].displayOnly) && (
          <Toggle label="Label" checked={state((e) => !e.hideLabel)}
            onChange={(v) => actions.update((e) => ({ ...e, hideLabel: v ? undefined : true }))} />
        )}
        {areas.length === els.length && (
          <>
            <Toggle label="Border" checked={state((e) => !e.hideBorder)}
              onChange={(v) => actions.update((e) => ({ ...e, hideBorder: v ? undefined : true }))} />
            <Toggle label="Background" checked={state(showsBackground)}
              onChange={(v) => actions.update((e) => ({ ...e, background: v === defaultBackground(e.type) ? undefined : v }))} />
          </>
        )}
        {withIcon.length === els.length && (
          <Toggle label="Fit icon to area" checked={state((e) => !!e.iconFit)}
            onChange={(v) => actions.update((e) => ({ ...e, iconFit: v || undefined }))} />
        )}
      </div>
    </div>
  );
}

/** Font size, bold, italic and wrapping for text labels (one or several). */
function TextStyleOptions({ els, actions }: { els: PlanElement[]; actions: Actions }) {
  const same = <T,>(fn: (e: PlanElement) => T): T | null => (els.every((e) => fn(e) === fn(els[0])) ? fn(els[0]) : null);
  const size = same((e) => e.fontSize ?? DEFAULT_FONT_SIZE);
  const bold = els.every((e) => e.bold);
  const italic = els.every((e) => e.italic);
  const wrapState = els.every((e) => e.wrap) ? true : els.some((e) => e.wrap) ? null : false;
  return (
    <div className="field">
      <span>Text style</span>
      <div className="text-style-row">
        <label className="num font-size" title="Font size">
          <input type="number" min={4} max={400} step={1} value={size ?? ''} placeholder="—"
            onChange={(e) => {
              const v = Number(e.target.value);
              if (v > 0) actions.update((x) => ({ ...x, fontSize: Math.min(400, Math.max(4, v)) }));
            }} />
          <span>px</span>
        </label>
        <button className={`style-btn${bold ? ' active' : ''}`} title="Bold" aria-pressed={bold}
          onClick={() => actions.update((x) => ({ ...x, bold: !bold || undefined }))}><b>B</b></button>
        <button className={`style-btn${italic ? ' active' : ''}`} title="Italic" aria-pressed={italic}
          onClick={() => actions.update((x) => ({ ...x, italic: !italic || undefined }))}><i>I</i></button>
      </div>
      <Toggle label="Wrap text to box width" checked={wrapState}
        onChange={(v) => actions.update((x) => ({ ...x, wrap: v || undefined }))} />
    </div>
  );
}

const typesIn = (group: GroupKey) => typeEntries.filter(([, t]) => t.group === group);

export function Palette({ onAdd }: { onAdd: (type: ElementType) => void }) {
  return (
    <div className="panel">
      {GROUPS.map((g) => (
        <div key={g.key} className="palette-group">
          <h3>{g.name}</h3>
          <div className="palette">
            {typesIn(g.key).map(([type, t]) => (
              <button key={type} className="palette-item" onClick={() => onAdd(type)} title={`Add ${t.name}`}>
                <TypeIcon type={type} size={22} color={t.color} />
                <span>{t.name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="hint">
        Drag to move · square handles resize · round handle on top rotates · on shapes with corners, drag the small
        dots to add a corner, double-click a corner to remove it. Scroll to zoom, drag empty space to pan.
      </p>
    </div>
  );
}

interface NumberFieldProps { label: string; value: number; onChange: (v: number) => void; disabled?: boolean }

function NumberField({ label, value, onChange, disabled }: NumberFieldProps) {
  return (
    <label className="num">
      <span>{label}</span>
      <input type="number" value={Math.round(value)} disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value) || 0)} />
    </label>
  );
}

// Panel shown when several elements are selected: only settings that make sense in bulk.
function MultiProperties({ selection, actions }: { selection: PlanElement[]; actions: Actions }) {
  const counts = new Map<ElementType, number>();
  for (const e of selection) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const summary = [...counts].map(([type, n]) => `${n} ${TYPES[type].name}${n > 1 ? 's' : ''}`).join(', ');
  const allLocked = selection.every((e) => e.locked);
  const someLocked = selection.some((e) => e.locked);
  const same = <T,>(fn: (e: PlanElement) => T): T | null =>
    (selection.every((e) => fn(e) === fn(selection[0])) ? fn(selection[0]) : null);
  const color = same((e) => e.color);
  const width = same(strokeWidthOf);

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>{selection.length} selected</h3>
        <button className={`lock-toggle${allLocked ? ' on' : ''}`} onClick={() => actions.setLocked(!allLocked)}
          title={allLocked ? 'Unlock all' : 'Lock all'}>
          <LockIcon locked={allLocked} /> {allLocked ? 'Unlock all' : 'Lock all'}
        </button>
      </div>
      <p className="muted small multi-summary">{summary}</p>
      {someLocked && !allLocked && (
        <p className="locked-note">Locked elements stay in place when the others are moved, rotated or deleted.</p>
      )}

      <div className="field">
        <span>Color</span>
        <div className="swatches">
          {COLORS.map((c) => (
            <button key={c.value} className={`swatch${color === c.value ? ' active' : ''}`}
              style={{ background: c.value }} title={c.name} onClick={() => actions.patch({ color: c.value })} />
          ))}
        </div>
      </div>

      <div className="field">
        <span>Line width {width == null && <em className="muted">(mixed)</em>}</span>
        <div className="width-row">
          <input type="range" min="0.5" max="20" step="0.5" value={width ?? 2}
            onChange={(e) => actions.patch({ strokeWidth: Number(e.target.value) })} />
          <input type="number" min="0.5" max="50" step="0.5" value={width ?? ''} placeholder="—"
            onChange={(e) => actions.patch({ strokeWidth: Math.max(0.5, Number(e.target.value) || 0.5) })} />
          <button onClick={() => actions.patch({ strokeWidth: undefined })} title="Each back to its type's default">Reset</button>
        </div>
      </div>

      {selection.every((e) => TYPES[e.type].displayOnly) && <TextStyleOptions els={selection} actions={actions} />}

      <DisplayOptions els={selection} actions={actions} />

      {selection.every((e) => TYPES[e.type].simpleShapes) && (
        <div className="field">
          <span>Shape</span>
          <div className="presets">
            {shapePresets(selection[0].type).map(([key, name]) => (
              <button key={key} disabled={allLocked}
                className={selection.every((e) => activePreset(e) === key) ? 'active' : ''}
                onClick={() => actions.setShape(key)}>{name}</button>
            ))}
          </div>
        </div>
      )}

      <div className="field">
        <span>Rotate together</span>
        <div className="rotate-row">
          <button disabled={allLocked} onClick={() => actions.rotate(-15)}>↺ 15°</button>
          <button disabled={allLocked} onClick={() => actions.rotate(15)}>↻ 15°</button>
          <button disabled={allLocked} onClick={() => actions.rotate(90)}>90°</button>
        </div>
      </div>

      <div className="actions">
        <button onClick={actions.duplicate}>Duplicate</button>
        <button onClick={actions.toFront}>To front</button>
        <button onClick={actions.toBack}>To back</button>
        <button className="danger" disabled={allLocked} onClick={actions.remove}
          title={someLocked ? 'Locked elements are kept' : undefined}>Delete</button>
      </div>
      <p className="hint">Shift+click adds or removes elements. Drag any selected element to move them all.</p>
    </div>
  );
}

interface PlanAreaPanelProps {
  size: PlanSize;
  /** The area can't be smaller than this (the elements' extent). */
  minSize: PlanSize;
  onResize: (size: PlanSize) => void;
  onFit: () => void;
}

/** Shown when nothing is selected: the plan area's size. */
export function PlanAreaPanel({ size, minSize, onResize, onFit }: PlanAreaPanelProps) {
  return (
    <div className="panel">
      <h3>Plan area</h3>
      <div className="grid4">
        <label className="num"><span>W</span>
          <input type="number" step="10" min={minSize.w} defaultValue={size.w} key={`w${size.w}`}
            onBlur={(e) => onResize({ w: Number(e.target.value) || size.w, h: size.h })}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
        <label className="num"><span>H</span>
          <input type="number" step="10" min={minSize.h} defaultValue={size.h} key={`h${size.h}`}
            onBlur={(e) => onResize({ w: size.w, h: Number(e.target.value) || size.h })}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
      </div>
      <div className="actions">
        <button onClick={onFit} title="Shrink or grow the area to just fit the elements">Fit to content</button>
      </div>
      <p className="hint">
        All elements stay inside this area. Drag its right or bottom edge on the canvas to resize it.
        It can't be smaller than {minSize.w} × {minSize.h} (the elements' extent).
      </p>
    </div>
  );
}

interface PropertiesProps {
  /** The selected element when exactly one is selected. */
  el: PlanElement | null;
  selection: PlanElement[];
  elements: PlanElement[];
  actions: Actions;
}

export function Properties({ el, selection, elements, actions }: PropertiesProps) {
  if (selection.length > 1) return <MultiProperties selection={selection} actions={actions} />;
  if (!el) {
    return (
      <div className="panel">
        <h3>Properties</h3>
        <p className="muted">Select an element to edit it.</p>
        <p className="hint">Shift+click or Shift+drag on empty space to select several.</p>
      </div>
    );
  }
  const t = TYPES[el.type];
  const parent = el.parentId ? elements.find((e) => e.id === el.parentId) : undefined;
  const b = bbox(el);
  const locked = !!el.locked;

  return (
    <div className="panel">
      <div className="panel-head">
        <h3><TypeIcon type={el.type} size={16} color={el.color} /> {t.name}</h3>
        <button className={`lock-toggle${locked ? ' on' : ''}`} onClick={() => actions.toggleLock(el.id)}
          title={locked ? 'Unlock to move, resize or rotate' : 'Lock position'}>
          <LockIcon locked={locked} /> {locked ? 'Locked' : 'Lock'}
        </button>
      </div>
      {locked && <p className="locked-note">Position is locked. Label, color and line width can still be changed.</p>}

      <label className="field">
        <span>ID</span>
        <input className="mono" value={el.id} readOnly onFocus={(e) => e.target.select()} />
      </label>

      <label className="field">
        <span>{t.displayOnly ? 'Text' : 'Label'}</span>
        {t.displayOnly
          ? <textarea rows={3} value={el.label} onChange={(e) => actions.patch({ label: e.target.value })}
              placeholder="Text to show (Enter for a new line)" />
          : <input value={el.label} onChange={(e) => actions.patch({ label: e.target.value })} placeholder="Label" />}
      </label>

      <div className="field">
        <span>Color</span>
        <div className="swatches">
          {COLORS.map((c) => (
            <button key={c.value} className={`swatch${el.color === c.value ? ' active' : ''}`}
              style={{ background: c.value }} title={c.name} onClick={() => actions.patch({ color: c.value })} />
          ))}
        </div>
      </div>

      {el.points ? (
        <div className="field">
          <span>Size</span>
          <div className="muted small">
            {Math.round(b.w)} × {Math.round(b.h)} · {el.points.length} corners
          </div>
        </div>
      ) : (
        <div className="grid4">
          <NumberField label="X" value={el.x} disabled={locked} onChange={(x) => actions.patch({ x })} />
          <NumberField label="Y" value={el.y} disabled={locked} onChange={(y) => actions.patch({ y })} />
          <NumberField label="W" value={el.w} disabled={locked} onChange={(w) => actions.patch({ w: Math.max(10, w) })} />
          <NumberField label="H" value={el.h} disabled={locked} onChange={(h) => actions.patch({ h: Math.max(10, h) })} />
        </div>
      )}

      <div className="field">
        <span>Rotation</span>
        <div className="rotate-row">
          <button disabled={locked} onClick={() => actions.rotate(-15)} title="Rotate 15° left">↺ 15°</button>
          <button disabled={locked} onClick={() => actions.rotate(15)} title="Rotate 15° right">↻ 15°</button>
          <button disabled={locked} onClick={() => actions.rotate(90)} title="Rotate 90° right">90°</button>
          {!el.points && (
            <label className="num angle">
              <input type="number" step="1" value={Math.round(el.rotation || 0)} disabled={locked}
                onChange={(e) => actions.rotateTo(Number(e.target.value) || 0)} />
              <span>°</span>
            </label>
          )}
        </div>
      </div>

      {shapePresets(el.type).length > 0 && (
        <div className="field">
          <span>Shape</span>
          <div className="presets">
            {shapePresets(el.type).map(([key, name]) => (
              <button key={key} className={activePreset(el) === key ? 'active' : ''} disabled={locked}
                onClick={() => actions.setShape(key)}>{name}</button>
            ))}
          </div>
          {t.reshape && (
            <div className="muted small">
              {el.shape === 'ellipse' ? 'Drag the corner handles to stretch it.' : 'Or drag the dots on any edge to add corners.'}
            </div>
          )}
        </div>
      )}

      <div className="field">
        <span>Line width</span>
        <div className="width-row">
          <input type="range" min="0.5" max="20" step="0.5" value={strokeWidthOf(el)}
            onChange={(e) => actions.patch({ strokeWidth: Number(e.target.value) })} />
          <input type="number" min="0.5" max="50" step="0.5" value={strokeWidthOf(el)}
            onChange={(e) => actions.patch({ strokeWidth: Math.max(0.5, Number(e.target.value) || 0.5) })} />
          <button disabled={el.strokeWidth == null} title={`Default: ${defaultStrokeWidth(el.type)}`}
            onClick={() => actions.patch({ strokeWidth: undefined })}>Reset</button>
        </div>
      </div>

      {t.displayOnly && <TextStyleOptions els={[el]} actions={actions} />}

      <DisplayOptions els={[el]} actions={actions} />

      <div className="field">
        <span>Placed inside</span>
        <div className="small">
          {parent
            ? <button className="link" onClick={() => actions.select(parent.id)}>{parent.label || parent.id}</button>
            : <span className="muted">—</span>}
        </div>
      </div>

      <div className="actions">
        <button onClick={actions.duplicate}>Duplicate</button>
        <button onClick={actions.toFront}>To front</button>
        <button onClick={actions.toBack}>To back</button>
        <button className="danger" disabled={locked} title={locked ? 'Unlock to delete' : undefined}
          onClick={actions.remove}>Delete</button>
      </div>
    </div>
  );
}

interface LayersProps {
  elements: PlanElement[];
  selectedIds: Set<string>;
  onPick: (id: string, additive: boolean) => void;
  onToggleLock: (id: string) => void;
  onToggleHidden: (id: string) => void;
}

export function Layers({ elements, selectedIds, onPick, onToggleLock, onToggleHidden }: LayersProps) {
  const reversed = [...elements].reverse(); // topmost first
  return (
    <div className="panel layers">
      <h3>Layers <span className="muted small">({elements.length})</span></h3>
      <ul>
        {GROUPS.map((g) => {
          const items = reversed.filter((el) => TYPES[el.type].group === g.key);
          return [
            <li key={`h-${g.key}`} className="layer-group">{g.name} <span className="muted">({items.length})</span></li>,
            ...items.map((el) => (
              <li key={el.id} className={`${selectedIds.has(el.id) ? 'active' : ''}${el.hidden ? ' is-hidden' : ''}`}
                onClick={(e) => onPick(el.id, e.shiftKey)}>
                <TypeIcon type={el.type} size={14} color={el.color} />
                <span className="layer-label">{el.label || <em>Unlabeled</em>}</span>
                <span className="mono muted small">{el.id}</span>
                <button className={`layer-eye${el.hidden ? ' on' : ''}`} title={el.hidden ? 'Show' : 'Hide'}
                  onClick={(e) => { e.stopPropagation(); onToggleHidden(el.id); }}>
                  <EyeIcon visible={!el.hidden} size={12} />
                </button>
                <button className={`layer-lock${el.locked ? ' on' : ''}`} title={el.locked ? 'Unlock' : 'Lock'}
                  onClick={(e) => { e.stopPropagation(); onToggleLock(el.id); }}>
                  <LockIcon locked={!!el.locked} size={12} />
                </button>
              </li>
            )),
          ];
        })}
      </ul>
    </div>
  );
}
