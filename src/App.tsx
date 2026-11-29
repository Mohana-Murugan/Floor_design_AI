import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import Canvas, { type CanvasHandle, type PlanClick } from './Canvas';
import { Palette, Properties, Layers, PlanAreaPanel, type Actions } from './Sidebar';
import type { Mode } from './ElementShape';
import {
  GRID, createElement, insertByRank, makeId, translate, rotateAround, center, applyPreset,
  recomputeParents, samplePlan, isElementType, movableIds, unionBox, TYPES,
  keepInside, keepGroupInside, minPlanSize, fitPlanSize, fitToArea, shiftInto, DEFAULT_PLAN_SIZE,
  type ElementType, type PlanElement, type PlanSize,
} from './elements';

import { planFromImage } from './imageImport';

const STORAGE_KEY = 'floor-plan-builder:v1';
const HISTORY_LIMIT = 100;

/** Everything that's saved and undoable: the plan area's size and the elements on it. */
interface Plan { size: PlanSize; elements: PlanElement[] }
interface History { past: Plan[]; present: Plan; future: Plan[] }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint = (p: unknown): boolean => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);

/** Checks data from storage or an imported file looks like a plan: known types and valid geometry. */
function isValidPlan(els: unknown): els is PlanElement[] {
  return Array.isArray(els) && els.every((e) => {
    if (!e || typeof e !== 'object') return false;
    const o = e as Record<string, unknown>;
    if (typeof o.id !== 'string' || !isElementType(o.type)) return false;
    return Array.isArray(o.points) ? o.points.every(isPoint) : [o.x, o.y, o.w, o.h].every(isNum);
  });
}

/** Fill in fields older or hand-written files may leave out. */
const normalize = (els: PlanElement[]): PlanElement[] =>
  recomputeParents(els.map((e) => ({ ...e, label: e.label ?? '', color: e.color ?? TYPES[e.type].color, parentId: e.parentId ?? null })));

const isSize = (v: unknown): v is PlanSize =>
  !!v && typeof v === 'object' && isNum((v as PlanSize).w) && isNum((v as PlanSize).h) && (v as PlanSize).w > 0 && (v as PlanSize).h > 0;

/**
 * Turn saved or imported data into a plan. Accepts the current { version, size, elements } format,
 * the older { elements } export, or a bare array. Plans without a size get an area that fits them.
 */
function toPlan(data: unknown): Plan | null {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? data as { size?: unknown; elements?: unknown } : null;
  const els = Array.isArray(data) ? data : obj?.elements;
  if (!isValidPlan(els)) return null;
  const elements = normalize(els);
  if (obj && isSize(obj.size)) {
    const min = minPlanSize(elements);
    const size = { w: Math.max(obj.size.w, min.w), h: Math.max(obj.size.h, min.h) };
    return { size, elements: recomputeParents(keepInside(elements, size)) };
  }
  const fitted = fitToArea(elements);
  return { size: fitted.size, elements: recomputeParents(fitted.elements) };
}

function loadInitial(): Plan {
  try {
    const plan = toPlan(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
    if (plan) return plan;
  } catch { /* ignore */ }
  return { size: DEFAULT_PLAN_SIZE, elements: samplePlan() };
}

export default function App() {
  const [hist, setHist] = useState<History>(() => ({ past: [], present: loadInitial(), future: [] }));
  const { elements, size } = hist.present;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('builder');
  const [snapOn, setSnapOn] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const canvasRef = useRef<CanvasHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, size, elements })); } catch { /* ignore */ }
  }, [elements, size]);

  const push = (h: History, before: Plan, present: Plan): History =>
    ({ past: [...h.past, before].slice(-HISTORY_LIMIT), present, future: [] });

  // Live update (during a drag) — no history entry.
  const setLive = useCallback((els: PlanElement[]) => setHist((h) => ({ ...h, present: { ...h.present, elements: els } })), []);
  // End of a drag: record the elements from before it started.
  const commitFrom = useCallback((before: PlanElement[]) => setHist((h) => (before === h.present.elements ? h
    : push(h, { ...h.present, elements: before }, h.present))), []);
  // Plan-area resize: live, then commit with the size from before.
  const setSizeLive = useCallback((s: PlanSize) => setHist((h) => ({ ...h, present: { ...h.present, size: s } })), []);
  const commitSize = useCallback((before: PlanSize) => setHist((h) => (before === h.present.size ? h
    : push(h, { ...h.present, size: before }, h.present))), []);
  // One-shot change to the elements, with history. Anything pushed past the plan edge slides back inside.
  const apply = useCallback((fn: (els: PlanElement[]) => PlanElement[]) => setHist((h) => {
    const changed = fn(h.present.elements);
    if (changed === h.present.elements) return h;
    const next = recomputeParents(keepInside(changed, h.present.size));
    return push(h, h.present, { ...h.present, elements: next });
  }), []);
  // Replace the whole plan (size and elements), with history.
  const applyPlan = useCallback((plan: Plan) => setHist((h) => push(h, h.present, plan)), []);
  /** Resize the plan area (never smaller than the elements on it). */
  const resizePlan = (s: PlanSize) => {
    const min = minPlanSize(elements);
    const next = { w: Math.max(min.w, Math.round(s.w)), h: Math.max(min.h, Math.round(s.h)) };
    if (next.w !== size.w || next.h !== size.h) applyPlan({ size: next, elements });
  };
  const undo = () => setHist((h) => (h.past.length
    ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h));
  const redo = () => setHist((h) => (h.future.length
    ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h));

  // Selection (ids that no longer exist, e.g. after undo, are ignored).
  const selection = elements.filter((e) => selectedIds.includes(e.id)); // in stacking order
  const selIds = new Set(selection.map((e) => e.id));
  const selected = selection.length === 1 ? selection[0] : null;
  const liveSelectedIds = useMemo(() => selectedIds.filter((id) => selIds.has(id)), [selectedIds, elements]); // eslint-disable-line react-hooks/exhaustive-deps
  const select = useCallback((ids: string | string[] | null) => setSelectedIds(Array.isArray(ids) ? ids : ids ? [ids] : []), []);

  const updateSelected = (fn: (el: PlanElement) => PlanElement) => apply((els) => recomputeParents(els.map((e) => (selIds.has(e.id) ? fn(e) : e))));

  const addElement = (type: ElementType) => {
    const c = canvasRef.current?.center() ?? { x: 400, y: 300 };
    const el = createElement(type, c.x, c.y, elements);
    apply((els) => recomputeParents(insertByRank(els, el)));
    select(el.id);
  };

  // Actions work on the whole selection. Locked elements are skipped for anything that changes position.
  const actions: Actions = {
    select,
    // Layer list: Shift+click toggles, plain click selects one.
    pick: (id, additive) => select(additive
      ? (selectedIds.includes(id) ? selectedIds.filter((i) => i !== id) : [...selectedIds, id])
      : [id]),
    // Box fields (x/y/w/h) are only offered for box shapes, so the result is still a valid element.
    patch: (p) => updateSelected((e) => ({ ...e, ...p }) as PlanElement),
    update: (fn) => updateSelected(fn),
    // Rotating carries along everything inside (except locked children). A group turns around its shared center.
    rotate: (deg) => {
      const ids = movableIds(elements, [...selIds]);
      if (!ids.size || !deg) return;
      const box = unionBox(elements.filter((e) => ids.has(e.id) && selIds.has(e.id)));
      if (!box) return;
      const c = selected ? center(selected) : { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      apply((els) => keepGroupInside(els.map((e) => (ids.has(e.id) ? rotateAround(e, c, deg) : e)), ids, size));
    },
    rotateTo: (angle) => { if (selected) actions.rotate(angle - (selected.rotation || 0)); },
    toggleLock: (id) => apply((els) => els.map((e) => (e.id === id ? { ...e, locked: !e.locked || undefined } : e))),
    toggleHidden: (id) => apply((els) => els.map((e) => (e.id === id ? { ...e, hidden: !e.hidden || undefined } : e))),
    setLocked: (locked) => updateSelected((e) => ({ ...e, locked: locked || undefined })),
    setShape: (preset) => updateSelected((e) => (e.locked ? e : applyPreset(e, preset))),
    duplicate: () => {
      if (!selection.length) return;
      let all = elements;
      const copies: [string, PlanElement][] = [];
      for (const src of selection) {
        const copy: PlanElement = {
          ...translate(src, GRID * 2, GRID * 2), id: makeId(src.type, all),
          label: `${src.label} copy`, locked: undefined,
        };
        all = [...all, copy];
        copies.push([src.id, copy]);
      }
      apply((els) => {
        let next = els;
        for (const [srcId, copy] of copies) {
          const i = next.findIndex((e) => e.id === srcId);
          next = [...next.slice(0, i + 1), copy, ...next.slice(i + 1)];
        }
        return recomputeParents(next);
      });
      select(copies.map(([, c]) => c.id));
    },
    toFront: () => apply((els) => [...els.filter((e) => !selIds.has(e.id)), ...els.filter((e) => selIds.has(e.id))]),
    toBack: () => apply((els) => [...els.filter((e) => selIds.has(e.id)), ...els.filter((e) => !selIds.has(e.id))]),
    remove: () => {
      const gone = new Set(selection.filter((e) => !e.locked).map((e) => e.id));
      if (!gone.size) return;
      apply((els) => recomputeParents(els.filter((e) => !gone.has(e.id)).map((e) => (e.parentId && gone.has(e.parentId) ? { ...e, parentId: null } : e))));
      select(selection.filter((e) => e.locked).map((e) => e.id));
    },
  };

  const nudge = (dx: number, dy: number) => {
    const ids = movableIds(elements, [...selIds]);
    if (!ids.size) return;
    // Stop at the plan edge, moving the group as one.
    const box = unionBox(elements.filter((e) => ids.has(e.id)));
    if (box) {
      const s = shiftInto({ ...box, x: box.x + dx, y: box.y + dy }, size);
      dx += s.x; dy += s.y;
      if (!dx && !dy) return;
    }
    apply((els) => recomputeParents(els.map((e) => (ids.has(e.id) ? translate(e, dx, dy) : e))));
  };

  // Keyboard shortcuts (builder only, ignored while typing in inputs).
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e) => {
    // Leave keys alone while typing in a text/number box (checkboxes don't count, so undo works after a toggle).
    if (e.target instanceof Element && e.target.closest('textarea, input:not([type=checkbox]):not([type=radio])')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mode !== 'builder') return;
    if (e.key === 'Escape') select([]);
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); select(elements.map((el) => el.id)); return; }
    if (!selection.length) return;
    const step = e.shiftKey ? GRID * 5 : GRID;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); actions.remove(); }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); actions.duplicate(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); nudge(-step, 0); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); nudge(step, 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); nudge(0, -step); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); nudge(0, step); }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  /**
   * View mode: "Show details" on a clicked spot. `click` has the exact plan position (x, y) and the elements
   * under it (topmost first). This is the place to hook up real actions later.
   */
  const handlePlanAction = (click: PlanClick) => {
    const lines = [];
    if (click.element) lines.push(`ID: ${click.element.id}`, `Label: ${click.element.label}`);
    else lines.push('No element here');
    lines.push(`Position: x=${click.x}, y=${click.y}`);
    if (click.inside.length) lines.push(`Inside: ${click.inside.map((e) => `${e.label || e.id} (${e.id})`).join(', ')}`);
    alert(lines.join('\n'));
  };

  const switchMode = (m: Mode) => { setMode(m); select([]); };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ version: 2, size, elements }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'floor-plan.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const importFloorImage = async (file: File) => {
    if (importing) return;
    setImporting(true);
    setNotice(null);
    // Let the "converting" overlay paint before the trace locks the page.
    await new Promise((resolve) => setTimeout(resolve, 40));
    try {
      const plan = await planFromImage(file);
      replacePlan({ size: plan.size, elements: plan.elements });
      setNotice(`Imported ${plan.summary}. Drag any shape to adjust the layout. Undo brings the previous plan back.`);
    } catch (err) {
      alert(`Could not convert that image: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const importImage = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void importFloorImage(file);
  };

  const imageFile = (list: FileList | null) => [...(list ?? [])].find((f) => f.type.startsWith('image/'));

  const onStageDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (mode !== 'builder') return;
    const file = imageFile(e.dataTransfer.files);
    if (file) void importFloorImage(file);
  };

  const importJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const plan = toPlan(JSON.parse(await file.text()));
      if (!plan) throw new Error('Not a floor plan file');
      applyPlan(plan);
      select([]);
      setTimeout(() => canvasRef.current?.fit(), 0);
    } catch (err) {
      alert(`Could not import: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const replacePlan = (plan: Plan) => {
    applyPlan(plan);
    select([]);
    setTimeout(() => canvasRef.current?.fit(), 0);
  };

  return (
    <div className={`app ${mode}`}>
      <header className="topbar">
        <div className="brand">Floor Plan Builder</div>
        <div className="segmented">
          <button className={mode === 'builder' ? 'active' : ''} onClick={() => switchMode('builder')}>Builder</button>
          <button className={mode === 'view' ? 'active' : ''} onClick={() => switchMode('view')}>View</button>
        </div>
        {mode === 'builder' && (
          <div className="tools">
            <button onClick={undo} disabled={!hist.past.length} title="Undo (Ctrl/Cmd+Z)">Undo</button>
            <button onClick={redo} disabled={!hist.future.length} title="Redo (Ctrl/Cmd+Shift+Z)">Redo</button>
            <label className="check"><input type="checkbox" checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} /> Snap</label>
            <label className="check"><input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} /> Grid</label>
          </div>
        )}
        <div className="spacer" />
        <div className="tools">
          {mode === 'builder' && (
            <>
              <button onClick={() => replacePlan({ size: DEFAULT_PLAN_SIZE, elements: samplePlan() })}>Sample</button>
              <button onClick={() => confirm('Clear the whole plan?') && replacePlan({ size, elements: [] })}>Clear</button>
              <button onClick={() => fileRef.current?.click()}>Import</button>
              <button onClick={() => imageRef.current?.click()} disabled={importing} title="Convert an image into editable shapes on the canvas">
                {importing ? 'Converting…' : 'Import image'}
              </button>
            </>
          )}
          <button onClick={exportJson}>Export JSON</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={importJson} />
          <input ref={imageRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={importImage} />
        </div>
      </header>

      {notice && (
        <div className="notice">
          <span>{notice}</span>
          <button className="icon-btn" onClick={() => setNotice(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      <div className="body">
        {mode === 'builder' && (
          <aside className="sidebar left">
            <Palette onAdd={addElement} />
          </aside>
        )}

        <main className={`stage${dragOver ? ' dragover' : ''}`}
          onDragOver={(e) => {
            if (mode !== 'builder' || ![...e.dataTransfer.types].includes('Files')) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onStageDrop}>
          <Canvas
            ref={canvasRef}
            elements={elements}
            size={size}
            selectedIds={liveSelectedIds}
            mode={mode}
            snapOn={snapOn}
            showGrid={showGrid}
            onSelect={select}
            onChange={setLive}
            onCommit={commitFrom}
            onSizeChange={setSizeLive}
            onSizeCommit={commitSize}
            onPlanAction={handlePlanAction}
          />
          {importing && <div className="import-overlay">Detecting rooms and doors, then placing them on the canvas…</div>}
        </main>

        {mode === 'builder' && (
          <aside className="sidebar right">
            {selection.length === 0 && (
              <PlanAreaPanel size={size} minSize={minPlanSize(elements)} onResize={resizePlan}
                onFit={() => resizePlan(fitPlanSize(elements))} />
            )}
            <Properties el={selected} selection={selection} elements={elements} actions={actions} />
            <Layers elements={elements} selectedIds={selIds} onPick={actions.pick} onToggleLock={actions.toggleLock} onToggleHidden={actions.toggleHidden} />
          </aside>
        )}
      </div>
    </div>
  );
}
