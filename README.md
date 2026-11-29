# Floor Plan Builder

A small React + TypeScript + SVG app for drawing floor plans.

```bash
npm install
npm run dev    # start the app
npm run typecheck  # TypeScript check (strict)
npm run build      # typecheck + production build
```

Set `ROBOFLOW_API_KEY` in your local `.env` file before using room or door
detection. The Python app also reads this variable from its process environment.
Keep `.env` private; it is ignored by Git.

## Modes
- **Builder**: the plan area shows a grid. Add elements from the left palette, then drag, resize, label, recolor and reorder them.
- **View**: no grid or handles. **Click anywhere on the plan** to record that spot. The popup shows:
  - the exact position (`x`, `y`, measured from the plan area's top-left corner);
  - the element under it, if any (topmost; text labels are skipped);
  - what that spot is inside (e.g. `Conference Room › Compound Wall`).

  A marker shows the spot, and the status bar shows live cursor coordinates. **Show details** calls `handlePlanAction(click)` in `src/App.tsx`, which gets `{ x, y, element, inside }`. That's the one place to hook up real actions (it shows an alert for now).

Both modes zoom with the mouse wheel or trackpad pinch, plus the +/−/Fit buttons. Drag to pan.

## Plan area
The plan is a rectangle starting at (0, 0), 1100 × 700 by default. Everything outside it is gray.
- Resize it by dragging its right edge, bottom edge or corner (Builder mode), or with **W / H** in the side panel when nothing is selected. **Fit to content** sizes it to the elements plus a small margin. It can't shrink smaller than the elements on it, and resizes can be undone.
- **Every element stays inside it.** Moving, resizing, rotating, reshaping, nudging, adding, duplicating and importing all stop at or slide back to the edge. Groups move as one.
- Plans saved before the area existed load into an area that fits them. If they had negative coordinates, the whole plan is shifted so nothing is cut off.

## Elements
Elements come in two groups, shown separately in the palette and the layer list:

- **Structure**: Boundary, Room, Wall, Partition, Pathway, Lawn
- **Annotations**: Label — display-only text placed on the plan (see below)
- **Features**: Seat, Table, Door, Stairs, Computer, Laptop, Speaker, Floodlight, Fire Extinguisher, AC Indoor, AC Outdoor, Parking

Shapes:
- **Boundary** is a polygon (hexagon by default). Drag a corner to reshape it, drag the small dot on an edge to add a corner, and double-click a corner to remove it.
- **Wall / Partition** are multi-segment lines and are edited the same way.
- **Room, Lawn, Pathway** start as rectangles but can take any shape. Drag a dot on an edge to add a corner, or pick a Hexagon, Octagon or L-shape preset in the properties panel. Rectangle switches back.
- **Boundary and Room** can also be round. Circle and Oval presets are stored as a box plus `shape: "ellipse"`, and the corner handles stretch them into any oval.
- **Seat and Table** can be Square, Rectangle, Circle or Oval (Shape section of the properties panel; also works on several selected seats/tables at once).
- **Other features** are rectangles. Small devices (Computer, Laptop, Speaker, Floodlight, Fire Extinguisher, AC Indoor/Outdoor) are drawn as an icon with the label underneath.

- **Label** (Annotations) shows its text where you place it, with no border or background by default.
  - **Text style**: font size (default 16; it does *not* change when you resize the box), **Bold**, *Italic*, and **Wrap text to box width** (lines break at spaces to fit the box; words too long for a line are split). The Text field is multi-line, so typed line breaks are kept too. The text is centered in its box. Stored as `fontSize`, `bold`, `italic`, `wrap`.
  - Color, rotation, lock, visibility, border and background all work, and text style can be set on several labels at once.
  - It's for display only: in View mode it can't be clicked or highlighted, and clicks go to whatever is underneath it. It's stored as `type: "text"`, with the text in `label`.

Editing:
- **Select several** with Shift+click (on the canvas or in the layer list), or Shift+drag on empty space to draw a box around them. Cmd/Ctrl+A selects everything and Esc clears. Drag any selected element to move them all; arrow keys, Delete, Cmd/Ctrl+D, color, line width, lock and rotate apply to the whole selection. A group rotates around its shared center. Plain-clicking one element of a selection narrows it to that element.
- **Rotate** any element with the round handle above it (snaps to 15° when Snap is on; hold Shift to toggle snapping), or with the ↺ 15° / ↻ 15° / 90° buttons and the angle box in the properties panel. Rotating a Boundary, Room or Lawn also rotates everything inside it.
- **Lock** an element with the Lock button in the properties panel or the lock icon in the layer list. A locked element:
  - can still be selected, and its label, color and line width can still be changed;
  - can't be moved, resized, rotated, reshaped or deleted (dragging it pans the canvas instead);
  - stays put when its parent is moved or rotated.
- **Display** options in the properties panel (also in bulk for a multi-selection, and allowed on locked elements):
  - **Visible**: hide any element (`hidden`). Hidden elements aren't drawn in View mode and clicks pass through them. In Builder they show as a faint ghost so they can still be selected. The eye icon in the layer list does the same. Hiding a room doesn't hide what's inside it.
  - **Label**: show or hide the label on the plan, for any element. Hidden labels still show in the View-mode popup. Stored as `hideLabel`.
  - **Border / Background**: turn off the outline or the fill of any shape (`hideBorder`, `background`). The Boundary has no background by default and can be given a light one. Elements stay clickable with both off.
  - **Fit icon to area**: for anything with an icon, the icon scales up to fill 95% of the element, keeping its proportions (`iconFit`). It uses each icon's measured line bounds (`ICON_BOUNDS` in `elements.ts`), so there's no built-in margin. Rooms and lawns show it as a faint watermark; other elements move their label below.
- **Line width** can be set per element in the properties panel (slider or number). Reset goes back to the type's default: Boundary 5, Wall 8, Partition 3, Room 2.5, Parking 2, others 1.5. It's stored as an optional `strokeWidth`.
- Each element gets a unique id like `room-k3f9a2`.
- **Nesting**: an element's `parentId` points to the smallest Room, Lawn or Boundary that contains its center. Moving a container moves everything inside it.

## Data
The plan is saved to localStorage automatically as `{ "version": 2, "size": { "w": 1100, "h": 700 }, "elements": [...] }`, and Export / Import use the same format. Older files (a bare array, or `{ "elements": [...] }`) still import. Each element is a plain object:

```json
{ "id": "seat-c00", "type": "seat", "label": "C1", "color": "#fb8c00", "parentId": "room-conf", "x": 320, "y": 130, "w": 30, "h": 30, "rotation": 45, "locked": true }
{ "id": "boundary-main", "type": "boundary", "label": "Compound Wall", "color": "#37474f", "parentId": null, "points": [[250,40],[850,40],[1000,350]] }
```

Box shapes (rectangles, circles, ovals) store `rotation` in degrees. Polygons and lines apply rotation directly to their points.

## Files
- `src/elements.ts`: the data model (`PlanElement` and friends), element types, colors, geometry helpers and the sample plan
- `src/Canvas.tsx`: SVG canvas with zoom, pan, drag, resize, corner editing and the view-mode popup
- `src/ElementShape.tsx`: how each element is drawn (lines, icons, labels)
- `src/Sidebar.tsx`: palette, properties panel and layer list (and the `Actions` interface they call)
- `src/App.tsx`: state, undo/redo, keyboard shortcuts, import/export (imports are validated)

## Shortcuts (Builder)
Shift+click / Shift+drag selects several · Ctrl/Cmd+A selects all · Delete/Backspace removes the selection · Ctrl/Cmd+D duplicates · Arrow keys nudge (hold Shift for bigger steps) · Ctrl/Cmd+Z undoes, Shift+Ctrl/Cmd+Z redoes · Esc deselects
