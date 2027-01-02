# Architecture Decision Records

> **Public edition.** This is the historical decision record. Some research notes referenced
> in the text (`spec/evidence`, `spec/capture`, `spec/interaction-notes.md`, `spec/roadmap*`,
> `MVP.md`, `SPEC.md`) were internal working material and are kept in a private archive, not
> in this repository. The decisions and their consequences remain; the evidence is not
> republished.

## ADR-001: Canvas Coordinate System

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Miro uses a center-origin coordinate system where (0,0) is the canvas center. Widgets have `origin: "center"` and `relativeTo: "canvas_center"`. This differs from typical top-left origin systems.

### Decision
Adopt Miro's center-origin coordinate system for the clone:
- Canvas center = (0, 0)
- Positive X = right, Positive Y = down
- Widget position = center point of widget
- Viewport transforms via translation + scale matrix

### Consequences
- Simplifies zoom/pan (transform around center)
- Requires conversion for top-left based rendering libraries
- Consistent with Miro's API for potential interoperability

### Amendment (2026-10-23, measured)

Miro mixes two reference systems:

| Widget | `relativeTo` | `x`/`y` meaning |
|---|---|---|
| Frame, kanban, connector, root sticker | `canvas_center` | centre from canvas origin |
| Child of a frame | `parent_top_left` | centre from parent's top-left |

`absolute = parent_center − parent_size/2 + child_local`. `origin` stays `center` in both
cases. The clone stores **only absolute** coordinates and derives local ones at render
time; importers must convert (see `spec/capture/extract.py`).

---

## ADR-002: Widget Type System

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Miro has 9 widget types with distinct properties. Need a type-safe but extensible system.

### Decision
Use discriminated union with shared base interface:
```typescript
type Widget = TextWidget | StickyNoteWidget | FrameWidget | CardWidget | KanbanWidget | ConnectorWidget | ShapeWidget | ImageWidget;
```
Each type has a `type` discriminant field and type-specific properties in `style` and `metadata`.

### Consequences
- Type-safe access to widget properties
- Easy to add new widget types
- Serialization/deserialization requires type guards

---

## ADR-003: State Management — CRDT vs Operational Transform

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Real-time collaboration requires conflict-free concurrent editing.

### Decision
Use **Yjs (CRDT)** for shared state:
- Y.Doc per board
- Y.Map for widgets (key = widget ID)
- Y.Array for ordered lists (kanban columns, selection)
- Awareness protocol for cursors/presence

### Consequences
- Automatic conflict resolution
- Offline-first capable
- Requires WebSocket/WebRTC provider
- Learning curve for CRDT patterns

---

## ADR-004: Rendering Engine — Canvas vs SVG vs DOM

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Infinite canvas with 1000+ widgets needs performant rendering.

### Decision
**Hybrid approach**:
- **HTML Canvas** for widget rendering (high performance, transforms)
- **DOM overlay** for text editing, inputs, context menus
- **SVG** for connectors (path calculation, arrowheads)

### Consequences
- Canvas: fast pan/zoom, but text editing complex
- DOM overlay: native text editing, accessibility
- SVG connectors: crisp at any zoom, easy path math

---

## ADR-005: Template System Architecture

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Templates are parametric widget generators. Need to support official + community templates.

### Decision
Templates as **pure functions** + metadata:
```typescript
interface Template {
  id: string;
  metadata: TemplateMetadata;
  generate: (params: TemplateParams) => Widget[];
}
```
Registry loads at startup. Community templates via dynamic import.

### Consequences
- Templates are testable pure functions
- Versionable, shareable as npm packages
- Params allow customization (board size, color theme, etc.)

---

## ADR-006: Kanban Layout Algorithm

**Status**: Accepted — revised 2026-10-23 after live capture  
**Date**: 2026-10-22

### Context
A Miro kanban is **not** a simple ordered list of columns. The shipped templates show it
as a **matrix**: columns × swimlanes, with per-cell and per-header counts, per-cell `+`
add affordances, and swimlane operations (rename/add/delete/move up/down).

Miro's public API exposes the kanban widget as a bare `{x, y, width, height}` box:
columns, swimlane names and card membership are **not** returned. Waiting on an external
API for essential state is not an option, so the clone owns that state.

### Decision
Model the kanban explicitly and keep it in the widget's own document:

```typescript
interface KanbanState {
  columns:  { id: string; title: string; accent: string; wipLimit?: number }[];
  swimlanes:{ id: string; title: string; collapsed?: boolean }[];
  cards: Record<string, { columnId: string; swimlaneId: string; order: number }>;
}
```

- Card widget carries only presentation + content; placement lives in `KanbanState`.
- `order` is a fractional index (LexoRank-style) so drag-drop is a single-row update and
  concurrent moves rarely conflict.
- Layout is computed, never stored: `x = columnLeft(col)`, `y = laneTop(row) + order * h`.
- Header counts derive from `cards`, never from a stored counter.
- Swimlane operations are first-class commands (`renameSwimlane`, `addSwimlane`,
  `deleteSwimlane`, `moveSwimlane`), mirroring the observed context menu.

### Consequences
- Columns/swimlanes survive reload and collaboration (they are not inferred from colours).
- WIP limits and per-cell counts become cheap to enforce and test.
- Drag-drop is optimistic: update `order`/`columnId`, animate with FLIP, reconcile on sync.
- Two sources of truth are deliberately avoided: the canvas position of a card is always
  derived, so a stray `x`/`y` on a kanban card is ignored.
- **One gesture = one undo unit** (verified in the source product, `spec/interaction-notes.md`
  §10.2): `moveCard` writes `columnId`, `swimlaneId` and `order` in a single transaction, and
  `addColumn` also writes the container resize (`width += columnWidth`). Neither is split
  into several writes, otherwise undo would need several presses.
- Column width is **stored**, not derived from content: the source board widens the whole
  widget by exactly one column when a column is added (1474.6 → 2049.2).
- Swimlanes have no collapsed state (§10.3).

---

## ADR-007: Connector Routing

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Connectors link widgets with orthogonal or curved paths. Must avoid overlapping widgets.

### Decision
**Orthogonal routing with obstacle avoidance**:
- Start/end at widget edge centers (8 compass points)
- A* pathfinding on grid (cell size = 20px)
- Obstacles = widget bounding boxes + padding
- Fallback: direct bezier if no path found

### Consequences
- Clean professional look
- Performance: cache paths, invalidate on widget move
- Configurable routing style (orthogonal, curved, straight)

---

## ADR-008: Data Persistence — Backend

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Need durable storage with real-time sync.

### Decision
**PostgreSQL + Yjs WebSocket server**:
- Primary: PostgreSQL (widgets, boards, users)
- Real-time: y-websocket server (Yjs awareness + updates)
- Sync: Yjs updates → PostgreSQL (batched, eventual consistency)
- Export: JSON dump of Y.Doc state

### Consequences
- Single source of truth in PostgreSQL
- Real-time via proven Yjs infrastructure
- Horizontal scaling via y-websocket rooms

---

## ADR-009: AI Integration Pattern

**Status**: Deferred (2026-10-23) — not in scope for the first release  
**Date**: 2026-10-22

> Product decision: AI features are explicitly postponed. Keep the door open by
> isolating any future generator behind the `Template`/`Command` boundary — no AI code
> in the MVP, no provider chosen yet.

### Context
Miro AI features: "Generate roadmap from stickies", "Split epic", "Cluster by theme".

### Decision
**Client-side prompt templates + serverless function**:
- Pre-built prompts per AI action
- User selection → extract widget data → prompt → LLM → parse → create widgets
- Stream results for progressive UI
- Cache embeddings for clustering

### Consequences
- No vendor lock-in (swap LLM provider)
- Prompts versioned with code
- Cost control via prompt templates

---

## ADR-010: Export Pipeline

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Export formats: PDF, PNG, CSV, Embed code.

### Decision
**Headless Chrome (Puppeteer) for raster/vector + direct serialization for data**:
- PDF/PNG: Puppeteer renders board at target scale
- CSV: Direct widget serialization (cards, stickies)
- Embed: iframe with read-only mode + public token

### Consequences
- High-fidelity exports matching screen
- Server cost for Puppeteer
- Embed requires public board sharing logic

---

## ADR-011: Keyboard Shortcut System

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Miro has extensive shortcuts (⌘+K, ⌘+Z, M, ⌥+1, etc.)

### Decision
**Mousetrap-style declarative registry**:
```typescript
shortcuts.register({
  'meta+k': () => openCommandPalette(),
  'meta+z': () => undo(),
  'm': () => toggleMinimap(),
  'alt+1': () => fitToScreen(),
});
```
Context-aware (disabled in inputs, text editing).

### Consequences
- Centralized, testable shortcut definitions
- Easy to customize per user
- Prevents conflicts with browser shortcuts

---

## ADR-012: Color System — Named Palettes

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Miro uses named colors (`dark_blue`, `light_blue`, `yellow`) mapped to hex.

### Decision
**Named palette with theme support**:
```typescript
const PALETTES = {
  sticky: { dark_blue: '#0047BB', light_blue: '#2D9BF0', yellow: '#FFDD33', ... },
  card: { '#652CB3': 'Purple', '#FFDD33': 'Yellow', ... },
  dark: { ... },  // dark mode mappings
};
```
Widgets reference names; renderer resolves to hex.

### Consequences
- Easy theming (dark mode, high contrast)
- Consistent colors across widgets
- User-customizable palettes

---

## ADR-013: Undo/Redo — Command Pattern + Yjs

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Undo/Redo must work with real-time collaboration.

### Decision
**Yjs UndoManager per user**:
- Each user gets isolated undo stack
- Commands wrapped in Yjs transactions
- Remote changes don't pollute local undo

### Consequences
- Standard UX expectations met
- No conflicts between users' undo stacks
- Integrates with Yjs awareness

---

## ADR-014: Selection Model

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Multi-select, marquee select, shift-click, grouped selection.

### Decision
**Selection as Y.Set<widgetId> + primary selection**:
- `selection: Y.Set<string>` — all selected IDs
- `primarySelection: string | null` — last clicked (for alignment, properties panel)
- Marquee: rectangle intersection test on viewport-transformed bounds

### Consequences
- Real-time shared selection
- Properties panel binds to primarySelection
- Marquee works at any zoom level

---

## ADR-015: Viewport & Zoom

**Status**: Accepted  
**Date**: 2026-10-22

### Context
Smooth zoom/pan with minimap, fit-to-screen, preset zooms.

### Decision
**Transform matrix + CSS transform for canvas**:
```typescript
viewport = { x: 0, y: 0, zoom: 1 };
canvas.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`;
```
Minimap: separate canvas, same scene, fixed scale, viewport indicator rect.

### Consequences
- GPU-accelerated pan/zoom
- Sub-pixel rendering
- Minimap stays crisp at any zoom

---
---

## ADR-016: Real-time Collaboration (multi-user from day one)

**Status**: Accepted (2026-10-23)
**Date**: 2026-10-23

### Context
The product is built for a small circle of collaborators, not a single user. Retrofitting
multiplayer later would touch every state path, so it is designed in from the first commit.

### Decision
- **Yjs** document per board as the single realtime source of truth.
- `y-websocket` server in the same monorepo (`apps/sync`), deployed next to the API.
- Widgets live in `Y.Map<widgetId, Widget>`; kanban placement in nested `Y.Map`s.
- Presence and cursors via the Yjs **awareness** protocol (ephemeral, never persisted).
- Undo scoped per user with `Y.UndoManager` and `trackedOrigins`.
- Postgres is a durable projection written by a debounced persistence worker; the room
  can always be rebuilt from the log.

### Consequences
- Offline editing and reconnect work without a custom merge algorithm.
- Server needs sticky sessions per room; scaling follows room count.
- Every mutation must be expressed as a Yjs transaction — no ad-hoc React state that
  bypasses the doc.

### Implementation note (2026-10-23)

The document layer shipped **before** the transport, on purpose: `packages/doc` wraps a
`Y.Doc` in-process, so the app already reads and writes the shared document with no local
mirror of widget state. Adding the WebSocket transport later was a transport change, not a
rewrite.

Undo is configured with `trackedOrigins: new Set(["local-ui"])` and `captureTimeout: 0`, and
every command issues exactly one transaction. That is what reproduces the source product's
"one gesture = one step" behaviour (verified: cross-cell card move and add-column each undo
in a single press), while template import uses a separate `import` origin so it stays out of
the history and a remote client's edits are never rolled back by a local undo.

### Transport (2026-10-23)

`apps/sync` is a small `ws` server: `setupWSConnection` per room, awareness relayed by the
same library, and rooms mirrored to disk behind `bindState`/`writeState`. Those two hooks are
the seam where the Postgres projection will land, so the stand-in is not a detour.

Three things the implementation had to get right, all found by testing:

1. **Version pairing.** `@y/websocket-server` currently depends on a Yjs 14 prerelease and
   cannot decode Yjs 13 updates (`store.getClock is not a function`). The server therefore
   uses `y-websocket@1.5.4` utilities, matching the client exactly. It also resolves Yjs
   through `createRequire`, because the utilities are CommonJS and an ESM import of the same
   package loads a second copy of the library (dual package hazard).
2. **Seeding a room must be conditional.** A client loading a template on mount would erase
   the room's content for everyone. Seeding now waits for the first `sync` and happens only
   if the document is empty; loading a template afterwards is an explicit user action.
3. **Presence keepalive lives on the server.** Awareness entries age out after 30 s of
   silence. The protocol library renews a client's own state every ~15 s, but a hidden tab
   has its timers throttled to a minute or worse, so an idle tab vanished from everyone's
   roster — including for people who joined later, which is why reloading "lost" peers. The
   sync service now renews the clock on behalf of clients that have been quiet for 20 s and
   re-broadcasts. Clocks only increase and the owner receives the same broadcast, so its
   subsequent updates stay consistent. Verified with a frozen client
   (`apps/sync/keepalive-test.mjs`).

### Durable store (2026-10-23)

Rooms now live in Postgres when `DATABASE_URL` is set (disk fallback otherwise), behind the
same two hooks, so the sync service is unchanged:

- `board_updates` is an append-only log of Yjs updates and `boards.snapshot` is a compacted
  checkpoint with `snapshot_through`; a room is rebuilt by applying the snapshot and then the
  newer log entries. The projection is therefore disposable — which is what "durable
  projection" has to mean to be worth anything.
- `widgets`, `kanban_columns`, `kanban_swimlanes` and `kanban_cards` are the queryable
  projection, refreshed on a 1.5 s debounce and written **as a diff** against the previous
  in-memory projection, so ordinary editing touches a handful of rows rather than rewriting
  the board.
- Compaction folds the log into the snapshot after 200 updates and on shutdown; `writeState`
  flushes the log, refreshes the projection and compacts, so a restart never loses anything.
- `scripts/db-check.mjs` is the preflight: version, schema creation, write/read round trip.
  Verified end to end: edit in the browser → rows in `widgets`/`kanban_cards` → restart the
  service → the client reloads the same board from Postgres instead of re-seeding a template.

### Seed once, not on every reload (2026-10-28)

The conditional seed above was still conditional on `widgets.length === 0` at the moment
sync flipped. A reload can expose one frame where the local document is empty before the
server state lands; the template then seeds over the arriving board. M1's card fields made
the race visible: a named board lost its card status, assignee and dates on reload.

- A **named board** opened **without `?template=`** is never seeded. It is a board someone
  already created; if it is empty, it stays empty and the template buttons add content.
- An explicit `?template=<key>` always seeds once; `?template=empty` suppresses the default.
- Only a legacy room with no server title gets the default template.
- The round-trip is covered by `e2e/cards.spec.ts`: status, assignee and a date range survive
  a reload of a named board.


### Rendering and caching (2026-10-23)

The board is painted on two canvases, because the two kinds of change have wildly different
frequencies:

- **Board layer** — frames, stickies, cards, kanban matrices, selection. Repainted only when
  the document, the camera or the selection changes.
- **Overlay layer** — remote cursors, marquee, kanban cell hover, drag ghost. Repainted on
  its own, so cursor traffic never touches the board.

Three details make it hold:

1. **Coalescing.** State changes only mark a layer dirty; one `requestAnimationFrame` paints
   whatever is dirty. A burst of events costs one paint per frame — measured: 60 pointer
   moves produced 30 overlay paints and **0** board paints.
2. **Stable scheduler.** The painters are looked up through a ref, so `invalidate` keeps its
   identity. Putting the painter functions in the dependency array instead made every cursor
   update re-run the board effect — the same measurement showed 20 board repaints before the
   fix and 0 after.
3. **A timer backs up the animation frame.** A window that is occluded produces no frames at
   all, and a canvas app that only paints on `requestAnimationFrame` would stay blank; the
   fallback guarantees the first paint happens regardless.
4. **Culling.** Objects outside the visible world rectangle (plus a margin) are skipped, so
   board size stops mattering to paint cost.

Every scheduling bug here was silent — the canvas simply stayed empty with no exception — so
the dev probe reports counters (`__remo.perf()`: paints per layer, invalidations, last
paint duration, last error) instead of leaving it to guesswork.

### Inline text editing (2026-10-23)

Text is not a field on the widget record. Each widget's text lives in its own `Y.Text`
inside a `texts` map:

- **Streaming.** The editor writes on every keystroke — the source product does the same
  (measured: the title is readable mid-typing, `spec/interaction-notes.md` §1) — so remote
  participants watch the sentence appear instead of receiving it on blur.
- **Character-wise merge.** Edits are applied as a prefix/suffix diff, so two people typing
  in one note do not overwrite each other the way a whole-string write would.
- **One editing session is one undo step.** `captureTimeout` is 400 ms, which merges
  keystrokes, and every command calls `stopCapturing()` first so a drag or a menu action
  stays a single step. Timing is never what separates two gestures.
- **Materialized for painting and storage.** Snapshots fold the shared text back onto
  `title`/`content` for the renderer, and the Postgres projection reads the `Y.Text`
  directly, so the database cannot go stale between a keystroke and the next snapshot.
- The editor is a DOM `textarea` positioned over the object in screen space (a canvas cannot
  receive real text input); the canvas keeps painting the text underneath it.

### Interaction notes (2026-10-23, from review)

- **A drag is one transaction.** Writing a position on every pointer move made undo replay
  the path like a reverse movie and broadcast every frame to peers. The move is now local
  paint state and lands as a single `moveWidgets` transaction on drop — one undo step, one
  message.
- **Header menus beat hidden toolbar buttons.** Column and swimlane actions are behind a
  right-click on the header (rename / add / move / delete), matching the source product, with
  the same actions mirrored in the sidebar for discoverability.
- **An empty room explains itself.** With no sync service reachable the app falls back to
  local-only instead of showing a blank canvas, and an empty board says so and offers the
  templates.

---

## ADR-017: No Miro SDK compatibility layer

**Status**: Accepted (2026-10-23)
**Date**: 2026-10-23

### Context
A Miro-shaped API (`miro.board.createStickyNote`, …) was considered for portability.
Miro's own API cannot read kanban columns, swimlanes or card placement, and its widget
model mixes two coordinate systems. Copying it would import those limitations into our
core.

### Decision
Define our own domain API, optimized for what the UI needs:

```typescript
createWidget(kind, props)   // discriminated union by kind
patchWidget(id, patch)      // partial update, one Yjs transaction
moveSelection(dx, dy)
groupSelection() / ungroup()
```

Miro's API stays a **research oracle only**: it tells us what a template contains and
what a widget looks like, never how our data model should be shaped.

### Consequences
- No legacy baggage; kanban state, groups and templates are first class.
- If import from Miro is ever needed, it is a one-way adapter (`miroDump → our doc`),
  which the capture files already prove is straightforward.

---

## ADR-018: Application stack

**Status**: Accepted (2026-10-23)
**Date**: 2026-10-23

### Context
Confirmed by the product owner: React + TypeScript + Vite, Canvas renderer per ADR-004.

### Decision
| Layer | Choice |
|---|---|
| Build | Vite + TypeScript (strict) |
| UI | React 18, Zustand for editor-local state, TanStack Query for server data |
| Canvas | Custom renderer over Canvas 2D with a scene graph; DOM overlay for text editing |
| Realtime | Yjs (ADR-016) |
| Storage | PostgreSQL + Drizzle migrations |
| Monorepo | pnpm workspaces: `apps/web`, `apps/sync`, `apps/api`, `packages/canvas`, `packages/model`, `packages/templates` |
| Tests | Vitest (model/layout), Playwright (canvas + collaboration) |

### Consequences
- `packages/model` has zero React dependency, so layout and document logic are unit-testable.
- Template generators are plain functions producing a widget tree — the captured
  `spec/templates.json` can be loaded in tests to assert pixel parity.
- Canvas keeps 1000+ widgets interactive; the DOM overlay keeps text input accessible.

---

## ADR-019: Applying a template adds to the board

**Status**: Accepted (2026-10-23)
**Date**: 2026-10-23

### Context

The clone originally replaced the whole board when a template was loaded. The source product
does not: applying a template **adds** it and leaves the existing board alone (measured —
`spec/client-path.md` §1.1: a board went from 20 to 94 widgets with both sets intact). The
product owner's authoring path is exactly this: create a board, use a template, add another
one, and then add plain stickies, shapes and connections on top.

Two consequences fall out of that:

1. Widget ids from two templates can collide — both captures ship the ids they were created
   with — so an insert has to remap every id and every parent link.
2. Placement is a clone decision, not a compatibility requirement: the source anchors the new
   template and lets it overlap (`spec/client-path.md` §1.2).

### Decision

- `insertTemplate(board, template, kanbanStates)` adds content, remapping ids and kanban
  placements, in one transaction (one undo step). It places the template to the right of the
  existing content, aligned to its top, because a readable board beats overlap.
- Loading a template remains available as an explicit **Replace board** action, behind a
  confirmation, for the empty-room seed and for deliberate replacement.
- Applying the same template twice is safe by construction.

### Consequences

- A board can hold several templates, which is what the authoring path needs.
- The kanban matrix of the *second* template points at the new kanban widget, so counts and
  drag-and-drop keep working per board.
- Undo after an insert removes exactly that template's widgets.

---

## ADR-020: Authoring widgets — stickies, shapes and connectors

**Status**: Accepted (2026-10-23)
**Date**: 2026-10-23

### Context

The owner's authoring path (`spec/client-path.md` §2) is not only templates: a board is built
by adding stickies, recolouring them, connecting them, and composing shapes into diagrams
joined with arrows. `MVP.md` §3 had connectors and shapes out of scope; that was wrong for
this product.

### Decision

- **Sticky colour** is a *name* (`yellow`, `green`, …), because that is what the source stores
  in `style.fillColor` for stickies while card themes are hex (`SPEC.md` §3.3). The palette
  lives in `packages/model/src/palette.ts` and only applies to stickies.
- **Connectors store endpoints, never geometry.** `start.item` / `end.item` reference two
  widgets; the line, its clipping to both boxes and its arrow head are derived at paint time
  (`packages/canvas/src/connectors.ts`). This is the kanban rule again (ADR-006): the visible
  layout is not stored state, so moving an object cannot leave a stale line behind.
- **Deleting an object deletes the connectors attached to it** — a line to nothing is
  meaningless. Template insertion remaps endpoints like any other reference, and drops a
  connector whose endpoint did not come along.
- **Shapes** are a `shape` widget with a `shapeKind` (rectangle, round rectangle, ellipse,
  diamond, triangle) and sensible default sizes per kind.
- **Connecting two shapes gives an arrow** (`arrow: "end"`); between plain notes it stays a
  plain line, matching the diagramming path.

### Interaction

Both ways the source offers are supported: two selected objects expose a **Connect** button,
and a single selection shows an **anchor** on its right edge that can be dragged onto another
object. The canvas decides what a click means by *paint* order, not insertion order — an
object dropped on top of a kanban is picked before the kanban, which is what makes authoring
over a template possible.

### Amendment (2026-10-23, after the owner's first run)

- **Kanban cards are not connectable** (second run, 2026-10-24 — reverses the first-run
  decision above). A card stores no coordinates of its own (ADR-006), so its box has to be
  resolved from the matrix; that made an anchor possible, and it was briefly offered. In use it
  was noise: the source product has no anchor on a card, and a card-to-card link means nothing
  when a card's position is a column, not a place. Cards were removed from `canConnect`, and a
  connector is never created to or from one. The matrix-resolution code stays: connectors still
  need a card's box if one was linked before this decision.
- **A connector can be selected and deleted.** It stores the bounding box of its two ends, so a
  hit test against that box either swallows a large empty rectangle (diagonal line) or has zero
  height (horizontal line). Connectors are therefore picked by distance to their line
  (`pickConnector`, 8 px at any zoom) and can be selected with a click and removed with Delete,
  or with the right-click menu. This was a real bug: a line could be created but not deleted.
- **Everything under the cursor follows paint order.** Both picking *and* double-click now ask
  which widget is painted on top before falling through to the kanban matrix. Before this, a
  note dropped over a kanban could not be selected and a double-click on it created a card in
  the cell beneath it.
- **Typing never shrinks a note.** Until there is a resize affordance, a text edit only grows a
  note: typing one word into a template sticky must not collapse it to the minimum height.
- **Only leaves can be endpoints** (`canConnect`: notes, text, shapes, cards, stickers, images).
  A first run produced a line attached to the *whole kanban widget* after a drag was released
  over an empty cell; because that box spans the board, it drew as a stray line. Containers are
  now refused, and a drop inside a kanban attaches to the card under the cursor instead.
- **Trackpad gestures follow the platform**: two-finger scroll pans, pinch (reported as
  `ctrlKey` + wheel) or ⌘/Ctrl + scroll zooms around the pointer. Zooming only ever scales the
  board; every panel is DOM and stays fixed.
- **Wheel handling is a native, non-passive listener.** React registers `wheel` as passive, so
  `preventDefault()` inside `onWheel` is ignored: the browser is free to zoom the *page*, after
  which the canvas no longer matches pointer coordinates and the board appears to stop
  responding. A `passive: false` listener on the canvas claims the gesture, and Safari's
  `gesturestart`/`gesturechange` are cancelled as well. This was the "sometimes the whole sheet
  zooms" instability.

### Consequences

- Connectors are cheap: joining two objects writes one small widget, and dragging either end
  writes nothing extra.
- The projection records `startItem`, `endItem`, `arrow` and `shapeKind` in `widgets.props`,
  so the read path knows what is linked to what.
- Routing is straight-line only. Orthogonal routing, labels on connectors and arrow style
  choices stay out of the MVP.

## ADR-021: Interface language is a client-side dictionary

**Status:** accepted (2026-10-24)

**Context.** The workspace is used by a small circle whose working language is Russian, while
the domain vocabulary (templates, swimlanes, story maps) is English. A full i18n framework
would add a dependency, a build step and pluralisation rules for a single extra language; a
language server or per-board language would make two people see the interface differently on
the same board.

**Decision.** The interface is translated by one flat dictionary in `apps/web/src/i18n.tsx`
(English and Russian), reached through a `useI18n()` hook. The choice is per browser, stored in
`localStorage` under `remo.lang`, defaults to the browser's preferred language, and is switched
with an EN/RU control in the header. `<html lang>` follows the choice.

**Consequences.**

- Adding a string means adding one key to both languages; a missing translation is a type error.
- Counted phrases use a small plural helper (Russian needs one/few/many); there is no ICU
  dependency.
- Board content is never translated: widget text, board names and template titles stay as
  written. The interface language is not shared through the room.
- A third language is a new record in the same table, not a new mechanism.
- `?lang=en|ru` in the address is a one-off override for links and screenshots. Choosing a
  language in the header removes it, so the stored choice is what the next reload reads.

## ADR-022: Groups are membership, not containers

**Status:** accepted (2026-10-24)

**Context.** People need to move a caption with its note, or a pair of stickies, as one thing.
The obvious model is a group object with a box that owns its members. The source product has
such an object, and the capture confirms it: one `group` widget in `product-roadmap-basic`, with
`x`, `y`, `width` and `height` all `null` and a list of `itemsIds`. A container would have to
answer geometry questions — what is the group's box, what happens when a member is deleted, what
happens when a frame and its child are both grouped — and every answer would add a state the
document can disagree about.

**Decision.** A group is a property of its members: `Widget.groupId`, one level, no group object
(`packages/model/src/groups.ts`, `groupWidgets`/`ungroupWidgets` in `@remo/doc`).

- Grouping a selection assigns one new id to every root of the selection. Selecting a descendant
  whose ancestor is also selected is ignored: a frame and its sticky are already one item, and
  giving the sticky its own membership would make a click on it select a different group from
  the frame around it.
- Grouping a selection that is already exactly one group is a no-op rather than a new id, so
  ⌘G cannot silently dissolve and recreate a group.
- Grouping merges: members of an older group get the new id.
- Cards and connectors are never grouped. A card's place is a column in its kanban, and a
  connector follows two endpoints; neither has a meaningful group.
- Ungrouping any member dissolves the whole group — half a group is never a state a person asked
  for — and so does deleting any member.
- Clicking, Shift-clicking, marqueeing or dragging any member selects the whole group, and the
  whole group draws one union box labelled "Group" instead of an outline per member.

**Consequences.**

- Nothing has to be migrated: existing boards simply have no `groupId`.
- A group has no box on the canvas, so clicking the empty space between two members selects
  nothing. That is the behaviour of every membership-based grouping, and it is honest: the box
  is a selection affordance, not an object.
- Nested groups do not exist. Grouping a group with something else merges both into one group.
- One level means the selection model stays a flat list of ids, and undo stays one step per
  gesture.

## ADR-023: Clipboard fragments are our own JSON

**Status:** accepted (2026-10-24)

**Context.** Copy and paste has to work inside one board, between two boards in different rooms,
and between two machines. It also has to survive the case that matters most in practice: a
selection that is not self-contained — a frame whose stickies are inside it, a kanban whose cards
live in its own matrix, a connector whose endpoints are two of the copied objects. The system
clipboard is the only transport that crosses browsers and machines without a server.

**Decision.** A copy is serialized as a `BoardFragment` (`copyFragment`/`pasteFragment` in
`@remo/doc`) and written to `text/plain` as JSON tagged `{kind: "remo/fragment", version: 1}`
(`apps/web/src/clipboard.ts`).

- A copy includes everything the selection owns, transitively: a frame takes its contents, a
  kanban takes its columns, swimlanes and card placements. A connector is included only when
  both of its endpoints are included — a line to an object that was not copied has nothing to
  join.
- Paste remaps every id, then every parent link, connector endpoint and group id, and writes a
  fresh kanban matrix whose card ids are the remapped ones. All of it is one transaction, so a
  paste is one undo step.
- A card copied on its own is appended to the end of the same cell in the target kanban. If that
  kanban or that cell is gone, the card is dropped rather than left floating outside a matrix.
- A right-click paste lands where the click was, applying the fragment's own top-left corner;
  ⌘V cascades by a small offset so the copy never lands exactly on the original.
- Text that is not a fragment is pasted as a sticky note, which is what the source product does
  with foreign text. A page served over plain HTTP on a LAN has no `navigator.clipboard.readText`,
  so the tab keeps its last fragment in memory and pastes that.

**Consequences.**

- The payload is readable and diffable, and a wrong or foreign clipboard simply falls through to
  the plain-text path instead of failing.
- Nothing about the format depends on the receiving board: ids are remapped, never reused.
- A copy from another product is not understood as a fragment, which is the intended behaviour —
  there is no compatibility layer (ADR-017).
- The fragment carries text deltas, so formatting (ADR-024) survives a copy.

## ADR-024: Rich text is per-character marks on a shared `Y.XmlText`

**Status:** accepted (2026-10-24)

**Context.** Notes need bold, italic, underline and strikethrough, and they are edited by several
people at once. The document already stores each note's text in a shared `Y.Text`, and height
growth, paint order and the editor all read from there. A second parallel representation (HTML in
a widget field, say) would have to be merged by hand and would fight the CRDT.

**Decision.** A note's text may be a shared `Y.XmlText` carrying the four marks; the plain case
stays a `Y.Text` (`packages/model/src/types.ts`, `setWidgetDelta` in `@remo/doc`).

- Migration is lazy: a note keeps its `Y.Text` for as long as it has no marks, and the value is
  replaced by an `Y.XmlText` inside the same transaction as the first mark. Boards that exist
  today are untouched.
- `Y.XmlText.toString()` serializes tags (`<bold>Hello</bold>`), so display, height and the
  clipboard read the delta (`plainOf`/`deltaOf`/`runsOf`), never `toString()`.
- The editor sends the whole delta on every input event; the document reconciles it against what
  it holds as a common-prefix / common-suffix diff over characters *and* their marks, then
  deletes and reinserts only the changed middle. Insertions pass explicit marks (`bold: null`
  when unset) so a plain run never inherits the formatting to its left.
- A delta with no marks and no shared rich text takes the plain path: the cheap `Y.Text` merge and
  the existing layout, byte for byte.
- The widget materializes the runs for the painter (`Widget.runs`), which is `undefined` when
  nothing is formatted, so an ordinary note paints exactly as before.
- The editor is a `contentEditable` element with a formatting toolbar (and ⌘B/⌘I/⌘U). Only the
  four marks cross the DOM boundary: what the painter draws is derived from the delta, and
  foreign HTML cannot leak into a note.

**Consequences.**

- One edit is still one undo step, and two people typing in the same note still merge
  character-wise.
- Height is measured from the runs, so a note with a bold line is as tall on screen as in the
  painter.
- The rich value wins over a concurrent plain edit to the same note (the upgrade replaces the
  map entry); a plain-typed note is never upgraded twice because the check reads the live value.
- Cards keep the plain path: a card's title is a kanban cell's content, and the source product
  offers no formatting affordance there.

## ADR-025: Operational reliability — metrics and backups

**Status:** accepted (2026-10-24)

**Context.** The service is a long-running process holding every board in memory, and the
database is the only durable copy. "It felt fine yesterday" is not an operational story: when a
room stops syncing, the first questions are how many connections are open, how many rooms are
resident, whether writes are failing, and how far back the data goes.

**Decision.** Two small, dependency-free pieces.

- `apps/sync/metrics.mjs` is a counter/gauge registry with a Prometheus text renderer, scraped at
  `GET /metrics` (also reachable as `/api/metrics` through the dev proxy). It reports HTTP
  requests per route, WebSocket connections accepted/closed/open, rooms in memory, boards in the
  store, store writes, failed writes, compactions and projection refreshes, plus process uptime,
  memory and event-loop lag.
- `GET /health` answers the operator's first questions in one call: ok, store kind, connections,
  rooms, uptime, and the store's own detail (database version, board count). The status code
  follows the store, so a shallow probe can use it either way.
- `scripts/db-backup.mjs` (`pnpm db:backup`, `pnpm db:backup:list`, `pnpm db:restore`) dumps the
  database with `pg_dump --format=custom`, writes a JSON manifest beside each dump (size, sha256,
  per-table row counts), and prunes to the newest `REMO_BACKUP_KEEP` (14) dumps. It uses
  `pg_dump` from `PATH` when present and otherwise asks the compose container to run it, so a
  machine with only Docker still gets a real dump.
- A restore is destructive and is treated that way: it prints what it would replace and changes
  nothing without `--yes`; it takes a safety backup of the current state first; and it refuses to
  overwrite a database that holds boards unless `--force` says the loss is intended.

**Consequences.**

- No new dependency and no sidecar: the metrics endpoint is the same process that must stay up.
- Route labels are normalized (`/boards/:id`) so a registry cannot grow a series per board.
- A restore from a custom-format dump requires `pg_restore`, which the same fallback path
  provides; the archive is streamed into the container over stdin.
- Dumps live in `backups/` (git-ignored). They are the copy of last resort, not the only copy:
  the update log and snapshot still make a room rebuildable from the database itself.

## ADR-026: Alignment is computed from the drag footprint, not from the widget

**Status:** accepted (2026-10-24)

**Context.** Dragging an object near another one leaves it a few pixels off, which is
the difference between a tidy board and a messy one. The source product solves this
while you drag: dashed lines appear, and the object is pulled onto the line it is
near. Cards are a special case — their place is decided by a kanban cell, not by the
pixel under the cursor.

**Decision.** `snapMove` in `packages/canvas/src/guides.ts` takes the box of the drag
and the boxes it can line up with, and returns a correction plus the guides that
correction produced.

- The drag footprint is the union box of everything lifted, captured once at the start
  of the gesture. A group of notes therefore snaps as one object, and recomputing the
  box from the moved widgets cannot feed the snap back into itself.
- Each axis is decided independently: an object can line up horizontally with one
  neighbour and vertically with another, which is the dashed cross the source product
  shows.
- Left edge, centre and right edge (top, middle, bottom) are all candidates. The
  smallest correction within the tolerance wins; every candidate that agrees with it
  becomes a line, so the lines always describe where the object actually went.
- The tolerance is six screen pixels divided by the zoom, so snapping feels the same
  at 20 % and at 200 %.
- Guides are drawn across the whole viewport, not just between the two boxes: an
  alignment is a line across the board, and a segment hidden under the dragged object
  would explain nothing.
- Kanban columns are snap targets too, but edges only (`centers: false`): lining a
  note up with a column's edge is the grid people work in, while a column's centre is
  where its cards sit and is noise as a target.
- The place an object came from keeps a dashed outline (`drawDragOrigin`), so a drag
  cannot be mistaken for a copy, and the carried object gets a shadow so it reads as
  lifted. A carried card is hidden from its matrix and shows only that ghost.
- A card is not snapped: its cell decides the result. While it is over a cell, the
  guides show the card edges of that cell (`cellGuides`) — the lines it will really
  land on, not a promise the drop does not keep.
- Connectors resolve their endpoints through the drag offset, so a line stays attached
  to a note while the note is carried.

**Consequences.**

- One gesture is still one transaction: the snap changes the offset that is committed,
  never the number of undo steps.
- A drag with no nearby neighbours produces no lines, because there is nothing to
  align to.
- `guides.ts` is pure geometry, so the cases that are hard to reproduce by hand
  (ties, both axes, deduplication) are covered by unit tests.

## ADR-027: A note keeps its size, and Auto fits the text to it

**Status:** accepted (2026-10-24)

**Context.** The first version of sticky notes grew taller as text was typed. That
fixed clipping, but it makes a board of notes ragged: three stickies in a column end
up three different heights, and the story-map and kanban templates - which place
notes on a grid - stop being a grid. The source product does the opposite: a note is a
fixed physical object, and the text fits inside it.

**Decision.** A note's text size is a property, and Auto is the default.

- Auto (`style.fontSize` absent) picks the largest whole-pixel size that fits the
  text inside the note's box, searched between 8 px and a cap that depends on the
  note's preset (S 13, M 16, L 20). The search is a binary search because "does it
  fit" is monotonic in size.
- An explicit size (the `+`/`−` controls, 6-96 px) is honoured as chosen; the note
  clips the overflow at its border, exactly like a physical note.
- Typing no longer resizes the note. Resizing is a deliberate gesture: four corner
  handles on a singly selected note, the opposite corner staying put, committed as one
  transaction.
- The note carries `stickySize` (S/M/L presets: 120², the captured 161.2×184.7, 224²)
  and `textAlign`/`textVAlign` (default centre/centre, as the source product shows).
- The floating note bar exposes these properties: colour, size, text size, B/I/U/S,
  a 3×3 alignment grid and the buttons that grow a chain of connected notes. It stays
  visible while the note is open for editing; there, the marks apply to the selection
  and everywhere else to the whole note.

**Consequences.**

- Notes stop growing, so the earlier "notes grow with their text" decision is
  superseded. Existing boards are unaffected visually until text is edited; a note
  whose text no longer fits now shrinks its letters instead of its neighbours moving.
- Auto is recomputed from the widget and its text, never stored, so resizing a note or
  zooming does not write anything.
- The painter and the editor share `noteFontSizeFor`, so the caret is the same size as
  the letters around it.
- Bold/italic/underline/strike on the whole note are one undo step and apply to every
  character, which is what the toolbar button means when there is no caret.

## ADR-028: A chain of connected notes in four directions

**Status:** accepted (2026-10-24)

**Context.** Thinking in notes is a flow: one idea leads to the next, and drawing the
connector by hand every time breaks it. The source product lets Tab grow a chain and
draws the link itself; the captured board shows the result - two notes with an arrow
between them.

**Decision.** `createConnectedNote` creates a note beside the source and a connector
between them, in one transaction.

- Directions are `left`, `right`, `up`, `down`; the new note is placed one gap (28
  units) away, outside the source's box, so the pair never overlaps.
- The new note inherits colour, size preset, text size and alignment. A chain grown
  with Tab therefore reads as one thought instead of a rainbow.
- The connector's arrow points at the new note and its line is derived from the two
  boxes, so the existing edge-clipping already makes it leave the facing side - right
  to left for a horizontal pair, bottom to top for a vertical one.
- Keys, while editing: `Tab` right, `Shift+Tab` left, `Alt+Enter` below,
  `Alt+Shift+Enter` above. `Enter` alone stays a newline, which is what makes a note
  multi-line. With a note selected but not open, `Tab`/`Shift+Tab` grow the chain too.
- The same four directions are buttons in the note bar, so the feature is discoverable
  without knowing a shortcut.
- After creating, the new note is selected and opened for typing, and the camera
  centres on it if it would land outside the viewport - a chain walks off-screen after
  a few steps otherwise.

**Consequences.**

- One gesture, one undo step: the note and its connector arrive and disappear together.
- A connector created this way is an ordinary connector: it can be picked by its line,
  deleted, and it disappears with either endpoint.
- Growing a chain from something that holds no text (a kanban, a card, a connector) is
  refused rather than creating a meaningless link.

## ADR-029: A connector is a side, a shape and a stroke — not just two ids

**Status:** accepted (2026-10-24)

**Context.** The first version of connectors stored two widget ids and drew a straight
line clipped to both boxes. The source product's own model is richer, and reading it
from a live board shows exactly how rich (`window.miro.board.get()` on the captured
board):

```
connector: { shape: "curved" | "elbowed" | "straight",
             start: { item, snapTo: "right"|"left"|"top"|"bottom", position: {x,y} },
             end:   { item, snapTo: "left", position: {...} },
             style: { startStrokeCap, endStrokeCap, strokeStyle, strokeWidth,
                      strokeColor, color, textOrientation },
             captions: [] }
```

Its line-type menu offers STRAIGHT / SQUARE / BEZIER plus NORMAL / DASHED / DOTTED and
a "Line jumps" toggle; its colour dialog carries 21 colours in light/base/dark
triples. The screenshots the owner supplied show all of it: a straight arrow between
two notes, an elbow between the same two, anchor dots on a note's edges, and the
colour palette.

**Decision.** The model follows the source product where it matters for drawing and
stops short of what we do not implement.

- `ConnectorEnd` carries `side` (`left`/`right`/`top`/`bottom`) and an optional
  `offset` along it. Absent side means "whichever side faces the other end", which is
  what a line drawn without an explicit anchor means, and it keeps old boards working.
- `connectorShape` is `straight` | `elbowed` | `curved`, the same three names.
- `style.strokeStyle` is `normal` | `dashed` | `dotted`; `style.strokeWidth` and
  `style.strokeColor` are honoured. The colour palette in the connector bar is the
  source product's own list, copied value for value.
- Routing lives in `packages/canvas/src/connectors.ts` and is derived on every paint:
  a straight line joins the two anchors; an elbow leaves each object along its side's
  normal for a stub, then turns on the axis both sides share (or at one corner when
  the sides are on different axes); a curve is a cubic bezier whose control points sit
  on those same normals, so it leaves and enters perpendicular.
- Picking measures the distance to the whole path, so an elbow is grabbed by its leg
  and a curve by its arc, not by the straight chord between its ends.
- A selected note shows four anchors — one per side — while the pointer is over it, so
  a line can leave from the side that faces its target. The far end anchors on the
  side facing the source, which is what makes the line arrive perpendicular.
- The connector bar exposes the type, the dash, the colour, both arrow ends, swap ends
  and delete. "Swap ends" moves the arrow with the direction.
- Copy style / Paste style travel between objects: for a note that is colour, size
  preset, text size, alignment and emphasis; for a connector it is shape, dashes,
  colour and arrow. Text, geometry and links are not part of a style. Pasting a sticky
  size preset resizes the note, because the preset *is* geometry.
- "Clear content" empties a note or card's text in one step.

**Consequences.**

- Existing connectors keep working: without a side they behave exactly as before.
- The auto-created chain from ADR-028 now records the facing sides, so a chain of
  notes is anchored right-to-left and bottom-to-top rather than clipped by geometry.
- Line jumps, captions on a line, "insert shape" on a line, lock and translate stay
  out; they are separate features, not properties of the anchor model.
- Connector geometry is still never stored: `start`/`end` plus the two boxes are the
  only inputs, so dragging a note keeps the line attached with no extra writes.

## ADR-030: One colour palette, and the UI rules that keep it that way

**Status:** accepted (2026-10-24)

**Context.** The first pass had two colour pickers: one for note fills with named
pastel colours, one for connector strokes with 21 hex values. Two lists, two popovers,
two ideas of "green". That is the kind of duplication that turns into debt: someone
adds a colour to one list, the other one drifts, and the same board ends up with two
greens that were meant to be the same. The owner named it directly: one decision for
everything, differences are an antipattern.

**Decision.** One palette and one picker serve every object that has a colour.

- `BOARD_COLORS` in `packages/model` is the only list. It is the source product's
  connector palette, read from its colour dialog: light / base / dark triples, which
  is why the same value works as a note fill and as a line stroke.
- `apps/web/src/ColorPicker.tsx` is the only picker: a round trigger, a 6-column grid,
  and a thin ring on each swatch so pale colours stay visible on white.
- Notes and connectors store the chosen hex directly. The old named colours
  (`yellow`, `light_blue`, …) stay in `STICKY_COLORS` purely as a translation table for
  captured boards, and `stickyFill` resolves both forms, so nothing recolours itself.
- The inspector's duplicate swatch row is gone: the floating bar is where colour is
  chosen, and there is exactly one of it.

**Other UI decisions taken in the same pass, recorded so they are not lost:**

- **Connectors elbow by default.** A route that turns reads as a diagram; a chord
  between two boxes reads as a line that happens to touch them. `straight` and
  `curved` remain one click away.
- **Line width is a property.** 1 / 2 / 4, in the same popover as the type, with the
  dash styles.
- **Anchors sit outside the note.** Nine world units out from each side, drawn on the
  hovered note. On the edge they fight the border and the resize handles; outside they
  read as "pull a line from here" and leave the note's own edge visible.
- **A note has a visible edge.** A hairline in the fill's own colour, darkened by 16 %,
  and a 3-unit corner radius. A pale note on the pale board is otherwise a rectangle
  you have to guess at.
- **Properties live on the object, not in the sidebar.** Colour, size, text size,
  alignment, emphasis and connections are in a bar above the selection; the sidebar is
  for document facts. A property that exists in two places will disagree with itself.
- **Every one of these is a single component.** A bar, a picker or a popover is written
  once and reused; a second copy is a bug even when it looks right today.

**Second pass, from the owner's review of the first one.**

- **Width is its own control.** Inside the type popover it was invisible; it now has a
  button in the bar (a sample of the stroke) and a popover that names the three widths
  (thin / normal / thick, 1 / 2 / 4). A control nobody finds is not a feature.
- **Anchors survive the approach.** They sit outside the note, so the pointer leaves
  the note's box on the way to one — and the hover, which was computed from the box,
  hid them exactly when they were reached. The anchor ring now wins over whatever is
  under the pointer.
- **Selection chrome is not doubled.** A single selected note shows four handles just
  outside its corners and no outline; an outline plus handles plus anchors on the same
  rectangle reads as noise. Multi-selection keeps outlines, because then the box is
  the only thing that explains what is selected.
- **A resize paints the note, not just the dots.** The live box was only invalidating
  the overlay layer, so the board kept the old picture; it is now a board dependency
  like a drag offset. The cell tint and the anchors are hidden while resizing, so the
  note being resized is not sitting under a leftover highlight.
- **Underline and strikethrough use the baseline.** They were placed by guessing from
  the top of the line box, which put the underline through the letters. The painter
  now takes the ascent from the font metrics and draws both lines relative to the
  baseline, for top-aligned notes and vertically centred text alike.

**Consequences.**

- A new colour, a new width, a new line type is one edit in one list.
- Captured boards keep their colours; new choices are hexes, which is what the source
  product stores as well.
- The note edge, the shared picker and the chrome rules are visual decisions with no
  test that can see them, so they live here, next to the reasoning.

## ADR-031: Remember the line style, give chained notes room, and let the grid be optional

**Status:** accepted (2026-10-24)

**Context.** Three things from the owner's review of the second pass. A new connector
was always drawn with the default arrow, so drawing five links in a row meant picking
the arrow five times. A note created with Tab landed almost against its parent, which
also left no room for the connector's stubs — the route doubled back on itself and
read as a doubled line. And the source product shows a faint grid that can be turned
off, which the clone only had as dots, always on.

**Decision.**

- **The last connector style is remembered.** `lastConnector` in the app holds shape,
  arrow, colour, dash and width; `createConnector` and `createConnectedNote` take it as
  their defaults, and every control in the connector bar writes back to it. A link
  drawn now looks like the one drawn before it, without a dialog. This is a per-person,
  per-tab preference: it is a habit, not a document property, so it is not synced.
- **The chain gap is proportional.** `noteGap` returns
  `max(56, max(width, height) × 0.36)` — about a third of the note, the spacing the
  source product uses. A fixed gap looks right for one note size and cramped for
  another, and 28 units on a 160-unit note left no room for anything.
- **Elbow stubs shrink with the gap.** The stub used to be a constant 24 units; in a
  narrow gap two stubs crossed and the elbow doubled back. `stubFor(distance)` keeps it
  between 6 and 24 units, at most 28 % of the distance, so the turn always fits inside
  the gap. A long gap keeps full-length stubs.
- **The background grid is a view preference with three states.** Lines (default,
  matching the source product), dots, or off; a button in the canvas HUD cycles them
  and the choice is stored in `localStorage` under `remo.grid`. The grid is drawn
  with a world-fixed step of 40 units that doubles or halves so it stays between 12 and
  90 screen pixels at any zoom — it never becomes a moiré pattern when zoomed out.
- **A note being typed in is not also outlined.** While the inline editor is open its
  own frame is the selection affordance; drawing the selection outline under it put two
  blue rectangles around the same note, which is the "double line" that pulled the eye.

**Consequences.**

- Nothing about the grid reaches the document or another person: it is one person's
  reading aid.
- The remembered style is not reset by undoing a connector: undo is about content, and
  a habit survives it.
- The gap change only affects notes created from now on; existing boards are untouched.

## ADR-032: The numbers that decide how the board feels are settings

**Status:** accepted (2026-10-24)

**Context.** The owner kept asking for "more gap", then "a bit more", and was right
each time: the distance a chained note lands at is a judgement call, not a fact. The
same is true of the grid step, the snap radius, the elbow's stub, the default line
style and the font. Each was a constant buried in a painter or a doc function, so
tuning meant editing code, rebuilding and reloading — and the person who cares about
the feel could not tune anything.

**Decision.** One `BoardSettings` object, with defaults, bounds and a dialog.

- The shape of it is documented field by field in `apps/web/src/settings.ts`: grid
  size and style, snap distance and guides, chain gap ratio and minimum, text caps per
  note size, connector shape/width/colour/dash and its stub, shape outline defaults,
  font family.
- `normalizeSettings` validates and clamps everything: unknown keys are dropped, a
  number out of range is pulled into range, an unknown enum falls back, a colour that
  is not a colour is ignored, and numbers written as strings are accepted. The JSON
  tab is therefore safe to paste into.
- The dialog shows every field with a sentence about what it changes, plus the whole
  object as JSON with Apply and Reset. A teammate's tuned numbers can be copied
  between browsers.
- Settings are stored in `localStorage` (`remo.settings`): they are a person's
  reading habits, not a document property, so they are never written to the board.
- They reach the code by parameters, not globals: `noteGap(w, h, options)`,
  `connectorPath(…, stubOptions)`, a `PaintTheme` in `drawWidget`, and the snapping
  threshold passed to `snapMove`. Nothing in the canvas or doc packages reads a global
  setting, so the packages stay usable on their own.

**Consequences.**

- A stub asked to be longer than half the gap is clamped to half: two stubs that cross
  make a line double back, and no setting should be able to produce that.
- Two people on the same board may have different grids and gaps; content is still
  shared, so nothing they see contradicts anything anybody else sees.
- The defaults became the tuned ones the owner settled on after using the board: gap
  1.2 of a note with a 72 minimum, curved one-pixel lines, one-pixel shape outlines.
  A fresh browser therefore starts where he left off, and a person who wants something
  else changes it in the dialog rather than editing code.

## ADR-033: Shapes get the same chrome as notes, from the same code

**Status:** accepted (2026-10-24)

**Context.** A shape could not be recoloured and its text had no size, alignment or
emphasis — not because shapes are different, but because the note bar was built for
notes and nobody went back. Two implementations of "the properties of an object" is
exactly the drift the owner called out for colour palettes.

**Decision.** One bar, one set of commands, one text painter.

- `StickyBar` became the object bar: `kind: "note" | "shape"` decides which controls
  appear. Both get the fill colour and the text controls (size, alignment, emphasis);
  shapes additionally get outline colour and outline width; only notes get the S/M/L
  size presets, because only a sticky has them.
- The doc commands are shared where they can be: `setFillColor` paints notes and
  shapes, `setNoteFontSize`/`setNoteTextAlign`/`setNoteTextVAlign`/`toggleNoteMark`
  already applied to anything that holds text, and `setShapeStyle` adds the outline
  fields.
- Text is drawn by one function, `drawTextInBox`, used by sticky notes and shapes: the
  same Auto fitting, the same three alignments, the same runs and the same underline
  placement. A shape's text used to be a separate four-line painter with hard-coded
  metrics.
- A new shape takes its fill, outline and outline width from settings.

**Consequences.**

- Adding a text property means adding it once.
- A shape behaves like a note for text and like a shape for its outline, which is what
  it is.
- Cards keep their own painter: a card's face is a kanban cell, not an object people
  decorate.

## ADR-034: The object being connected shows its anchors

**Status:** accepted (2026-10-24)

**Context.** Dragging a line to a target left the target unmarked: the line's end side
was guessed from geometry, so the result could arrive on a side the person did not aim
at, and nothing on screen said where it would land.

**Decision.** While a connector is being dragged, the object under the pointer shows
its four anchors; the nearest one is filled in and the draft line ends exactly there.

- The chosen side is stored on the connector, so what the line did during the drag is
  what it does afterwards.
- If the drop never came near an anchor, the facing side is used — the old behaviour is
  the fallback, not the rule.
- The anchor's own (edge) position is used for the choice, not the drawn dot outside
  the object, so "filled in" and "attached" mean the same point.

**Consequences.**

- The person can aim at the side they mean, including the far side, and the elbow
  routes around to it.
- Selection anchors (hover, from ADR-030) and target anchors (while dragging) are the
  same dots, so the affordance is learned once.

## ADR-035: An anchor is a button, and a drag from it is a line

**Status:** accepted (2026-10-25)

**Context.** The four anchors could only be dragged from: to get a note beside a note
you had to find the bar's arrow, or the Tab key, or the context menu. The owner asked,
plainly, why a click on the dot does not do the thing the dot is for. He was right —
the dots are the most direct way to say "a note goes on this side", and they were
inert to a click.

**Decision.** A press on an anchor is both gestures, told apart by travel.

- Under four screen pixels of movement it is a click: it runs the same command as the
  bar's arrow for that side, `createConnectedNote`, which adds the note one tuned gap
  away, joins it with a connector, selects it and opens the editor — one undo step.
- Past that it is a connector drag, as before.
- A hovered anchor is filled dark (`#1a1a1a`) with a slightly larger dot; the other
  three stay white rings. Blue was the selection colour and read as "selected" rather
  than "this one, here".

**Consequences.**

- The threshold means the first few pixels of a real drag do not cancel the click.
- The same four dots now carry three meanings — hover, click to grow, drag to connect —
  which is one affordance with three outcomes, not three controls.
- A click can never produce a zero-length connector: if the person did not travel, the
  action is the note, not a line to nowhere.

## ADR-036: Arrange works on units, not on objects

**Status:** accepted (2026-10-25)

**Context.** A multi-selection could only be moved and snapped. The owner asked for
Miro's Arrange menu: align to six edges, distribute with equal gaps. The obvious
implementation — move every selected widget — breaks groups (a group aligned to the
left becomes a column) and fights frames (a frame would move away from its contents).

**Decision.** Two document commands, `alignWidgets` and `distributeWidgets`, that work
on *units*.

- A unit is a root widget plus its group: a selection of two grouped notes and a third
  note has two units, and a group moves as one box with its inner layout intact.
- Children are never units of their own; they follow their container because the
  command moves the container.
- Cards and connectors are not units: a card's position is its cell, and a line's is
  derived from its endpoints.
- The reference for alignment is the selection's own union box, so the outermost object
  never moves and the rest comes to it.
- Distribution keeps the outer units still and equalises the *gaps*, computed from the
  union's ends minus the occupied widths — equal centres would change the gaps whenever
  sizes differ, which is not what "equal gaps" promises.
- The entry point is a bar above the multi-selection, with six alignment icons and two
  distribution icons. Six words would be wider than the selection.

**Consequences.**

- Distributing three objects that are exactly on top of each other produces equal
  negative gaps: the command is honest about impossible input rather than silently
  doing something else.
- One gesture, one undo step, like every other command.

## ADR-037: The HUD is a control, not a caption

**Status:** accepted (2026-10-25)

**Context.** The owner reported that "Fit" and "Grid" in the bottom-left panel did not
respond to clicks. They were not broken handlers: the canvas overlay (`z-index: 1`) is
painted over the whole canvas area and the HUD had no stacking context of its own, so
every press went to the canvas. Separately, "Fit" fitted the whole board even when
something was selected, and "Grid" cycled three states under a label that named one,
which made a single click mean three different things.

**Decision.**

- The HUD sits above the canvas (`z-index: 7`, as the hint and the badge already do).
  Anything floating over the canvas has to out-rank it or it is decoration.
- "Fit" fits the selection when there is one and the whole board when there is not:
  the button answers "show me what I am working on", and the selection is what the
  person is working on. A kanban's cards are measured in their cells, not at the origin
  they do not occupy.
- The grid button is an on/off switch with the state in its label ("Сетка" / "Без
  сетки"); lines vs dots moved to settings. Turning it back on restores the last
  visible style, so the switch does not quietly change the look.
- Zoom in and out buttons join the percentage, which is now the readout they act on.

**Consequences.**

- The HUD is the only place a view-level control lives; the settings dialog owns the
  look of the grid, as it owns every other number (ADR-032).
- Bar placement is a shared helper: above the object, below it when there is no room,
  and clamped into the viewport in both cases. A tall selection used to push its bar off
  the bottom of the screen.

## ADR-038: Text is edited in the object's own colours

**Status:** accepted (2026-10-25)

**Context.** Double-clicking a note opened a white editor over it. On a pale note that
looked like a hole in the board, and on a deep note it was worse: the painter had been
setting the text colour to the note's *edge* colour, so a dark note could be painted
with dark text and nobody could read it. The owner hit exactly that and asked for the
editor to keep the fill, and for a sensible text colour when there is no explicit one.

**Decision.** One ink rule, used by the painter and the editor.

- `inkFor(fill, explicit)`: an explicit `style.textColor` wins; otherwise the ink is
  the readable one for the fill (dark on pale, white on deep). `readableInk` now also
  understands three-digit hex, which hand-written settings can produce.
- Sticky notes and shapes both paint their text with it. Before this, notes inherited
  whatever `fillStyle` was left over from drawing their edge.
- The inline editor takes `fill`, `ink` and `radius` from the object it covers, so
  typing looks like the result: same background, same colour, same corners. A text
  block is edited on a transparent background (it has no fill), a card on white (it
  is a kanban cell, not an object people colour).
- The note bar gained a text-colour picker with an "A" swatch that goes back to
  automatic. Choosing a colour is a decision and is never overwritten; the automatic
  answer is recomputed from the fill every time the fill changes.

**Consequences.**

- A note can no longer be painted in a colour that hides its own text.
- Changing a fill from yellow to black flips the text to white by itself, in the
  editor as well as on the board.
- The text colour is stored per object, so two notes on the same fill can still differ
  when someone chose to.

## ADR-039: The stacking order belongs to the document

**Status:** accepted (2026-10-25)

**Context.** What covered what was decided by the widget's type: frames at the bottom,
lines, shapes, notes, text on top. That is a good default and a bad rule — the owner
asked for bring-to-front, and no amount of clicking can put a shape above a note when
the painter sorts by type.

**Decision.** Painting order is a stored property with a type-based default.

- `layerKey(widget) = widget.z ?? rankOf(widget) * 1000`. Without a `z` the type still
  decides, so every existing board looks exactly as it did.
- `reorderWidgets(board, ids, "front" | "forward" | "backward" | "back")` works on the
  current paint order: `front`/`back` move the selection as a block, `forward`/
  `backward` pass exactly one neighbour. Only the objects whose key would not keep the
  new order are rewritten, so the command stays cheap on a large board.
- Both painting and hit-testing use the same key, so what looks on top is what gets
  clicked.
- Cards are not part of the stack: their position in the matrix is not a layer.
- Entry points: the context menu, ⌘] / ⌘[ (with Shift for the ends) and four buttons
  in the selection panel.

**Consequences.**

- A board's appearance is no longer implied by its types; it is written down.
- The base layers are thousands apart, which leaves room to slot an object between two
  others without renumbering the board.

## ADR-040: Lock is a property of the object

**Status:** accepted (2026-10-25)

**Context.** There was no way to pin something down. A template's frame, a legend, a
finished area — all of it could be dragged away by accident, and a group is not a lock:
it still moves as a whole.

**Decision.** `widget.locked` plus one toggle, checked by every gesture that changes
geometry or content.

- Locked objects do not move, resize, take part in align/distribute, accept an anchor
  drag, open the editor, or get deleted by the delete key.
- They can still be selected — that is how you unlock them — and the badge says 🔒, with
  the property bar hidden because there is nothing to change.
- `deleteWidgets(..., { force: true })` exists for the internal cases (replacing a
  board); the UI never passes it.
- One toggle in the context menu, one in the selection panel, and ⌘⇧L, which is the
  shortcut the source product uses.

**Consequences.**

- A locked object is not a dead object: it still carries its connectors and moves
  nothing around it.
- Deleting a selection that contains a locked object deletes the rest and keeps the
  locked one, which is the least surprising half-success.

## ADR-041: A connector has text, stored like any other text

**Status:** accepted (2026-10-25)

**Context.** Lines carried no words. In the source product a line can be labelled, and
that is how a diagram says *why* one thing points at another.

**Decision.** The label is the connector's text.

- `holdsText` includes connectors, so the label lives in the same `Y.XmlText` map as a
  note's text: same editing, same marks, same undo merging.
- The painter draws it as a chip at the middle of the line's own path
  (`pathMidpoint`, measured along the flattened path), so the label follows when
  either end moves and never drifts off a curve or an elbow.
- Double-clicking a line, or the "Aa" button in its bar, opens the same inline editor
  every other text uses, positioned on the midpoint. The editor has a minimum screen
  size so it stays usable at a zoom where the painted chip is a few pixels tall.
- The text is part of a copied fragment, because it is the connector's text.

**Consequences.**

- A labelled line is one object, not a line plus a floating note that has to be
  positioned again whenever the line moves.
- The label is world-scaled like the rest of the board; at 20% zoom it is as legible
  as the note text at 20% zoom — that is, not at all, and zooming in is the answer.

## ADR-042: A selected line is lit along itself

**Status:** accepted (2026-10-25)

**Context.** Selecting a curved connector drew a blue rectangle around it. That
rectangle is the widget's box — the chord between the endpoints — and a curve bows
outside it, so the outline showed a *second, straight line* that was not the object.
The owner read it as a rendering bug, and it was one.

**Decision.** Connectors are selected along their path.

- A wider translucent stroke in the selection blue, drawn under the line, over its
  whole length. No box, ever.
- The generic box outline skips connectors explicitly, because the halo is the
  selection.

**Consequences.**

- What is highlighted is exactly what was clicked, which matters most for the shapes
  that leave the box: curves and elbows.
- The halo also makes a one-pixel line findable when it is selected, which the box
  never did.

## ADR-043: A label knows where it sits on its line

**Status:** accepted (2026-10-25)

**Context.** A connector's text was always in the middle, at one fixed size and one
fixed colour. Three complaints at once: a label often wants to sit nearer one end, the
text has to be its own size, and it should follow the object's colour rules like every
other text on the board (ADR-038).

**Decision.** The label is placed by a fraction and an offset, and styled like text.

- `labelAt: { t, offset }`: `t` from 0 at the start to 1 at the end, `offset` a
  perpendicular nudge in canvas units. Absent means the middle.
- The pair is stored instead of a point, so moving either end carries the label with
  it and keeps it on the same side of the line — the whole reason for storing a
  fraction.
- Dragging the white handle on the label writes both: `t` projects the pointer onto
  the path, `offset` is its signed distance from it (`closestOnPath`).
- `style.fontSize` and `style.textColor` apply to the chip exactly as they do to a
  note; the connector bar grew a size step and a colour picker that appear once the
  line has text. The painter pads the chip proportionally to the font size, so a big
  label does not look like a small one with more space around it.

**Consequences.**

- A label can point at the part of the line it belongs to, and keeps pointing there.
- Two lines between the same two objects can carry their labels at different places
  instead of stacking in the middle.

## ADR-044: Reshaping a line is dragging two dots

**Status:** accepted (2026-10-25)

**Context.** The owner asked for the source product's ability to change a line's
curvature and to move the straight part of an elbow. The full answer is a free-form
path editor; the useful answer is much smaller.

**Decision.** Two handles per line, and one stored number each.

- **Curved:** two blue dots at a third and two thirds of the path. Dragging one writes
  `curve.from` / `curve.to` — the length of that side's bezier control, measured along
  the side's normal. The default stays "42% of the distance", so an untouched curve is
  exactly what it was.
- **Elbow with both ends on the same axis:** two dots at the ends of the middle run.
  Dragging either writes `bend` (0…1), the position of that run between the two stubs.
  The route stays orthogonal; only the corner moves.
- **Elbow with ends on different axes:** one dot at the corner. Dragging it toward the
  other diagonal writes `elbowFlip`, which is the only freedom that shape has.
- **Straight:** no handles. Its only meaningful change is where it ends.
- The document is written once, on release; during the drag the canvas paints a draft.
  Forty transactions for one gesture would fill everyone's undo stack.
- The handles are drawn on the overlay, and a press on one wins over everything else,
  because it sits on the line the press would otherwise select.

**Consequences.**

- Reshaping cannot disconnect a line or change its endpoints: the dot only moves the
  numbers in between.
- What you see while dragging is what the document stores — the draft is the same
  geometry the painter will use after the commit.

## ADR-045: Floating panels measure before they place themselves

**Status:** accepted (2026-10-25)

**Context.** The context menu opened at the click and ran off the bottom of the window,
cutting off its last items. On a contextual menu the last items are Delete and the
layer commands — the destructive or structural ones, exactly the ones you must not
lose. The owner hit this on a screenshot.

**Decision.** Measure, then clamp, then show.

- The menu renders hidden, is measured in a layout effect (before paint, so no flash),
  and is placed inside the viewport with an 8 px margin.
- If it does not fit downwards it flips above the click, so its first items stay next
  to the pointer and its last items stay on screen.
- A menu taller than the viewport scrolls instead of overflowing.
- The Info card uses the same rule (ADR-046).

**Consequences.**

- No panel can be unreachable because of where it was opened; the clamp is shared
  logic, not a per-menu special case.
- Flipping is a decision, not a guess: it happens only when the down direction does not
  fit.

## ADR-046: Info is stamped at creation and shown on demand

**Status:** accepted (2026-10-25)

**Context.** The owner asked for an "Info" panel with author and time. The board has no
accounts: a person is a name in their own browser (ADR-021), and the same browser can
be used by someone else tomorrow.

**Decision.** Record who and when at creation, and show it in a small card.

- `createdBy` / `createdAt` are written by `createWidget` from `board.author`, a
  per-browser value the app sets from the local identity. Nothing about identity is
  synced; the stamp is.
- Existing objects without a stamp are shown as "Unknown" rather than guessed.
- The card opens from the context menu's Info item for a single object, listing type,
  size, position, author and creation time, in the same clamped placement as the menu.
- "Changed" is deliberately absent: a last-edited field would be written on every
  keystroke and every drag, which is a lot of churn for a line of text nobody opens
  often; the projection already keeps `updated_at` on the server for anything that
  needs it.

**Consequences.**

- A stamped object keeps the name of its maker even if that person renames themselves
  later, which is what "created by" should mean.
- Objects from imported templates honestly say Unknown.

## ADR-047: Double-click enters a group

**Status:** accepted (2026-10-25)

**Context.** Clicking a member selected the whole group (ADR-022), which is right for
moving it. But it also meant a member could never be restyled, re-layered or edited on
its own — the group's own furniture was frozen.

**Decision.** A double-click on a member selects that member alone.

- One click still selects the group; that is how it is moved.
- Double-clicking a member narrows the selection to it, and opens its editor if it has
  text. The sticky bar reappears, and the layer commands now act on that member.
- Escape clears the selection, which is also how you leave the group.

**Consequences.**

- Groups keep behaving as one object for movement, and stop being opaque for
  everything else.
- Deleting a member still deletes the group, as decided in ADR-022; entering is for
  editing, not for taking the group apart.

## ADR-048: The line follows the dot, and the dot is where the line is

**Status:** accepted (2026-10-25)

**Context.** Reshaping was unusable in two different ways, and both were bugs rather
than missing features.

1. The board painter drew each widget from the document array while the handle was
   positioned from the draft. The dot moved with the pointer and the line stayed
   behind — it looked like a detached control, and the gesture read as broken.
2. The elbow's drag axis was read only from paths with six vertices. The path is
   simplified, so a normal Z-shaped elbow has four, the axis came back empty, and
   every move was ignored: dragging an elbow's dot did nothing at all.

The label had a third problem: it could only be dragged after its line was selected,
even though the chip is a visible, separate thing on the board.

**Decision.**

- The painter applies the reshape draft to the widget it draws, not only to the
  overlay: a preview that does not preview is worse than no preview.
- The elbow's slide axis is derived from the *turns* of the simplified path plus the
  real stub length (`stubLength`, the same function the geometry uses), so it works for
  the shapes people actually make.
- The label chip is its own grab target on any connector, selected or not: a press on
  the chip selects the line and starts dragging the label in one gesture.
- The hint line now mentions both affordances, because a blue dot does not explain
  itself.

**Consequences.**

- What is under the pointer is what moves; the dot, the line and the label are always
  the same geometry.
- The class of bug "the preview lives in another place than the result" is called out
  in the painter, so the next preview has a pattern to follow.

**Why two dots and not three.** The source product shows four dots on a line: two
white ones on the ends and two blue ones for the curve. The white ones move an endpoint
to another object, which our model does not support yet, so drawing them would be an
affordance that does nothing. The two blue ones are the ones that change the shape.

## ADR-049: A kind's capabilities are one table

**Status:** accepted (2026-10-25)

**Context.** After four rounds of features the same question was answered in five
places: `canConnect` in the model, `holdsText` in the document, `isEditable` in the
app, `PAINT_RANK` in the model, and a scattering of `type === "…"` checks in arrange,
layering, grouping and the resize handles. By the time of the review the registry
counted 18 checks for "connector" and 18 for "card" across the workspace, and three
lists that were *almost* the same list of text-bearing kinds. Adding the label on a
connector meant editing four of them; a fifth would have been missed.

The review's verdict was that the domain model is sound and the extension surface is
not. This is the first of the three registries that fix that.

**Decision.** `packages/model/src/kinds.ts` holds a `WIDGET_KINDS` table, one row per
kind, and every module asks it instead of re-deciding.

- Capabilities, and only the ones at least two modules already needed: `rank` (paint
  layer), `text` (holds text), `connectable` (can be a line's endpoint), `editable`
  (opens the inline editor), `layered` (takes part in `z`), `movable` (has a free
  position, so arrange may move it), `groupable`, `resizable`.
- It is a `Record<WidgetType, KindSpec>`, not a lookup with a default: adding a member
  to `WidgetType` fails the build until it is given an answer. That is the reminder the
  five scattered lists never gave.
- `kindOf(type)` stays tolerant for data off the wire: an unknown type falls back to a
  conservative spec — visible, movable, selectable, but no text, no anchors, no editor.
  Refusing to draw an unknown object would hide someone's data.
- `canConnect` and `PAINT_RANK` remain as the public names they were; they are now
  views on the table, so no caller had to change.

**What deliberately did not move.**

- *Where* text lands (a card's title versus a note's content) is a materialisation
  detail of the document, not a capability.
- "A chain starts from a note" (Tab) is a product policy, not a kind property: a shape
  could arguably grow a chain, and deciding that deserves its own ADR with a behaviour
  change, not a silent refactor.
- New-object defaults (a shape's fill and outline) come from settings, which the model
  must not import; they belong with the command layer (ADR-050, planned).
- Painting-only distinctions (a note is drawn with its own chrome instead of a
  selection box) stay in the painter: they are about looks, not abilities.

**Consequences.**

- A new kind of object is: one row here, one case in the painter, and — if it holds
  text — nothing else, because the editor, the style commands and the arrange
  algorithms now ask the table.
- The table is pinned by tests that record today's answers for all eleven kinds, so the
  migration itself is provably behaviour-preserving (223 tests, of which 9 are new).
- The next two registries are queued: commands (`ADR-050`) and one interaction preview
  (`ADR-051`). Until they exist, a new *command* still costs a bespoke function.

## ADR-050: One command list for the menu, the keys and the panel

**Status:** accepted (2026-10-25)

**Context.** Fifteen actions on a selection were written three times: as context-menu
items, as branches in the keydown handler, and as buttons in the right panel. Each copy
carried its own answer to "is it available" — the panel even computed groupability with
a private predicate, while the menu computed it again and ⌘G assumed a third. Adding
⌘⇧L for lock meant editing two of the three places, and nothing would have caught the
third drifting.

**Decision.** `apps/web/src/commands.ts` is the list.

- A command is a descriptor: `id`, `label` (an i18n key, or a function when the label
  depends on state — Lock/Unlock), `shortcut`, `surfaces`, `danger`, `enabled(ctx)`,
  `run(ctx)`.
- The registry owns the document changes (layers, lock, grouping, delete, clear,
  copy/paste of a look). The app injects only what a command cannot do by itself: the
  system clipboard, the selection setter, opening the editor and the Info card.
- The context menu is generated from `commandsFor("menu", ctx)`; the panel reads the
  same `enabled`/`run`; the keyboard asks `commandForShortcut(event, ctx)`. One rule,
  three surfaces.
- A shortcut may set `always`. This is the difference between keys that must fall
  through to the browser when they would do nothing (⌘C with an empty selection must
  stay the browser's copy) and keys that must be claimed regardless (⌘G must never open
  the browser's "find next"). That decision is now written per command instead of being
  an accident of branch order.
- The card, column and swimlane menus stay bespoke: they are contextual (a rename
  field, a column index), not actions on a selection.

**Consequences.**

- A new action is one descriptor and one i18n key; the menu, the keys and the panel pick
  it up with no further wiring. A command palette is now a rendering of the same list.
- Disabled states cannot drift apart, because there is one `enabled` per command.
- Still outside the registry, deliberately: paste (needs a world point and an async
  clipboard read), nudge, connect and edit-text. They need an *intent* argument, which
  the descriptor does not have yet; they join when it does, not before.
- Found while unifying, not fixed here: right-clicking one of several selected objects
  acts on that object, while the keyboard and the panel act on the whole selection
  (`resolveContextTarget`). That is a decision about context menus, and it will get its
  own ADR instead of being changed inside a refactor.

## ADR-051: One preview, read by everything that draws or measures

**Status:** accepted (2026-10-25)

**Context.** Every gesture that changed an object had its own live state: a drag offset
(`dragDelta` + `dragIds`), a resize box (`resizeBox`), a connector patch
(`connectorDraft`). They were painted differently, measured differently, and only some
of them reached hit-testing and connector endpoints. Two bugs came straight out of that:
the painter drew the document while the handle came from the draft, so a reshaped line
did not move; and a connector's size in the badge came from a stored box that the
preview never updated. By the review the file had 55 reads and writes of these refs.

**Decision.** One map: `Preview = Map<widgetId, Partial<Widget>>`.

- Gestures write patches: a drag writes positions, a resize writes a box, a reshape
  writes `bend`, `curve` or `labelAt`. There is no "translation mechanism" and no
  "resize mechanism" — only patches.
- Everything downstream reads it through one lookup: the painter draws the patched
  widget, `widgetById` returns the patched widget (so hit-testing, connector endpoints,
  anchors, reshape handles and the group box are all live), and `paintBoard` no longer
  has a branch per gesture.
- The document is written once, on release, from the same map; then the map is cleared.
  Cancelling a gesture is clearing it — there is nothing else to unwind.
- Card dragging stays separate: a card's position is its cell, not a coordinate, so it
  is drawn on the overlay as a floating card and committed through the matrix. The
  marquee and the connector draft are also separate: they are gesture *visuals*, not
  patches on a widget.

**Why a map of patches rather than one delta.** A translation could be a pair of
numbers, but a resize and a reshape cannot. One general form removes the choice — and
with it the chance that the next gesture invents a fourth mechanism.

**Consequences.**

- The class of bug "the preview is drawn here and measured there" is closed by
  construction: there is only one place.
- A future group resize or rotation writes patches into the same map and every
  consumer follows without changes.
- The map is allocated per pointer move. For one object that is trivial and for the
  sizes this board has it is invisible; if it ever shows up in a profile, the map can
  be mutated in place instead — a local change, because only the setter touches it.

**Cleanups that came with it.**

- `widgetById` used two linear scans on the whole board and was called ~20 times per
  paint; it now reads a memoised `Map`.
- Three toolbars had their own copy of the popover lifecycle (open state, click
  outside, Escape, reset on target change). One `usePopover` hook now owns it — and the
  copy that had lost its Escape handler is gone.
- The card placeholder ("Type something") lived inside the canvas package; it is UI
  copy, so it now comes from the paint theme and from the kanban painter's options,
  translated by the app.

## ADR-052: Line geometry scales with the board; chrome does not

**Status:** accepted (2026-10-25)

**Context.** Arrow heads were drawn at `14 / zoom` world units, which is 14 *screen*
pixels at every scale. On a board fitted to 13% the heads were bigger than the text and
nearly the size of the notes they pointed at — the owner saw exactly that. The same
mistake was in the line width and in the dash pattern, so a "thin" line stayed visually
thick while the board shrank around it.

**Decision.** A line's thickness, dashes and heads belong to the object, not the screen.

- Width, dashes and the arrow head are in canvas units: zooming out makes the whole line
  smaller, which is what "the board got smaller" should look like.
- A one-device-pixel floor is kept (`max(width, 1 / zoom)`), because a 2-unit line at
  13% would otherwise be a quarter of a pixel and disappear. The floor is a rendering
  guarantee, not a stored value.
- Shape outlines follow the same rule, so "an object's stroke is its own property" is
  true for every stroke on the board.
- Chrome that exists for the screen — selection halos, resize handles, anchor dots,
  hairlines used as edges — stays screen-scaled on purpose. It is UI, and UI that shrinks
  with the content becomes unusable.

**Consequences.**

- A board at 13% now looks like a photograph of a board, not like one with oversized
  arrow stickers on it.
- Very thin lines stay visible at any zoom; very thick ones still look thick when zoomed
  in, because the floor only applies from below.

## ADR-053: The document module is split by feature, and stays the public door

**Status:** accepted (2026-10-25)

**Context.** `packages/doc/src/board.ts` had reached 2492 lines: the document class, the
text storage, every style command, the clipboard, connectors, groups, layers, arranging,
widget authoring, kanban operations and template loading. It changed for a dozen
unrelated reasons, which is the definition of divergent change — and it was the file a
newcomer had to read in full to find anything.

**Decision.** Feature modules, with `board.ts` kept as the public door.

- `text.ts` owns text: `Y.Text` versus `Y.XmlText`, `plainOf`/`deltaOf`/`runsOf`, the
  materialisation that the painter reads, and the commands that change text, size,
  alignment, emphasis and content.
- `styles.ts` owns looks: fill, outline, text colour, size preset, and the Copy/Paste
  style snapshot.
- `origins.ts` holds the transaction origins, so a feature module can name them without
  importing the class.
- Modules take a `BoardDocument` **as a type** and receive an instance; nothing imports
  the class at runtime, so the dependency stays one-way and there is no initialisation
  cycle to reason about (the smoke test is that the sync server, which imports the
  document, still boots).
- `board.ts` re-exports everything (`export * from "./text"`), so every caller — the app,
  the tests, the sync service — keeps importing from `@remo/doc` and nothing else
  changed. That re-export is deliberate: it is the package's door, not a leftover.

**Consequences.**

- `board.ts` went from 2492 to 1831 lines in this first slice, with no behavioural change
  and the same 233 tests passing.
- The next slices have their dependencies mapped: clipboard needs `descendants` and the
  kanban-state readers first; then connectors, groups, layers, arranging and notes.
- The rule for the following slices: a module owns one *reason to change*, may import
  another feature module, and must never reach into the class's private maps except
  through what the class already exposes (`widgets`, `texts`, `transact`).

**What this does not fix.** The file is still the place where the class lives, and the
class exposes its Yjs maps directly. That is acceptable for now — the maps are the
document — but if a second consumer appears (a public API, a plugin), the class should
grow intent methods instead of map access. That is a later decision, not a silent one.

### ADR-053, result of the first pass

The document package now reads as features rather than one file:

| Module | Lines | Owns |
|---|---|---|
| `board.ts` | 608 | the document class, template insertion, kanban/card/column/swimlane commands, helpers |
| `text.ts` | 492 | `Y.Text`/`Y.XmlText`, `plainOf`/`deltaOf`/`runsOf`, materialisation, text commands |
| `clipboard.ts` | 263 | fragments, copy, paste with id remapping |
| `styles.ts` | 210 | fill, outline, ink, size preset, Copy/Paste style |
| `notes.ts` | 200 | authoring notes and shapes, sizing, the Tab chain |
| `widgets.ts` | 181 | create/patch/move/resize/delete, container rules |
| `connectors.ts` | 161 | creation, look, endpoint questions |
| `kanbanState.ts` | 150 | reading and writing the matrix out of Yjs |
| `arrange.ts` | ~150 | align and distribute over units |
| `layers.ts` | ~110 | lock and stacking order |
| `groups.ts` | ~75 | membership groups |
| `tree.ts` | 25 | descendants |
| `origins.ts` | 10 | transaction origins |

2492 lines became 608 in the door file, with the same public API (`export *`) and the
same 233 tests. The class still exposes its Yjs maps; that is the next decision, not an
accident — a public API or a plugin consumer would justify intent methods, and until then
the maps *are* the document.

## ADR-054: The canvas keeps gestures; geometry moves out

**Status:** accepted (2026-10-25)

**Context.** `BoardCanvas.tsx` reached 2799 lines and its bottom third was pure geometry:
anchors and which side a line attaches to, the axis an elbow slides on, where a floating
bar can sit without leaving the viewport, resize handles and the box a corner drag
produces. None of it needed React, none of it was tested, and all of it changed whenever a
gesture did — the recent "handle lags the line" and "bar off-screen" bugs both lived
there.

**Decision.** `apps/web/src/canvasGeometry.ts` owns the geometry; the component owns the
gestures.

- Pure functions, explicit arguments, no hooks, no DOM: `anchorsOf`, `nearestAnchor`,
  `directionOfSide`, `bendAxis`, `barTop`, `cornerPoints`, `cornerAt`, `resizedBox`,
  `hoveredCell`, `placementOfCard`, `connectTargetAt`, and the two gaps (`ANCHOR_GAP`,
  `HANDLE_GAP`).
- The component imports them and keeps what genuinely needs its state: the pointer state
  machine, the preview map, painting and the floating bars.
- Fourteen unit tests cover the moved functions: anchor choice, the edge-versus-dot
  distinction, bar placement in all four room situations, handle hit-testing, the
  opposite-corner rule, the minimum size, and the elbow's slide axis.

**Consequences.**

- `BoardCanvas.tsx` went from 2799 to 2552 lines; its remaining bulk is the gesture state
  machine and the two painters, which is the next slice.
- A geometry bug can now be reproduced in a unit test instead of a manual drag.
- The rule for the rest of the split: anything that can be answered from arguments alone
  leaves the component; anything that needs the gesture state stays until that state is
  itself extracted.

## ADR-055: Floating bars are placed by a function, not by the component

**Status:** accepted (2026-10-25)

**Context.** `BoardCanvas.tsx` computed where each floating bar goes — the note bar, the
arrange bar, the connector bar — inside three `useMemo` blocks of screen-space arithmetic:
clamping to the viewport, centring on the object, measuring a connector by its path. Two
hundred lines that could not be tested except by opening a bar and looking at it, in the
file that was already the hardest to read.

**Decision.** `apps/web/src/floatingTargets.ts` holds the three placements.

- Each is a function of a `Frame` (camera + viewport) and the object(s): no component
  state, no DOM, no hooks.
- The component keeps only the wiring: pick the selected widget, call, pass the result to
  the bar.
- The connector bar measures the line's **path**, not the stored rectangle, for the reason
  ADR-042 gives: a curve leaves the chord behind.
- Thirteen tests pin the behaviour: centring and clamping, the top-edge flip, a narrow
  viewport, locked objects, which kinds get a bar at all, group-as-one-unit in arrange,
  and the controls the connector bar reports.

**Consequences.**

- `BoardCanvas.tsx` went from 2552 to 2421 lines; the remaining bulk is the painter and
  the pointer state machine, which is the next slice.
- A bar that ends up off-screen is now a failing unit test rather than a screenshot
  someone has to notice.

## ADR-056: The two canvas layers are painted by functions

**Status:** accepted (2026-10-25)

**Context.** `BoardCanvas.tsx` carried both painters inline: the board layer (grid, culling,
widgets, kanban matrices, group box) and the overlay (cell tint, anchors, the connector
draft, the carried card, resize handles, reshape handles, guides, marquee, remote cursors).
They were `useCallback`s reading a dozen pieces of component state through the closure, so
neither could be called from anywhere else, and the component could only be read top to
bottom.

**Decision.** Painting lives in `apps/web/src/painters.ts` (and `remoteCursor.ts`).

- Each layer is a function over an explicit input object: `BoardPaintInput`,
  `OverlayPaintInput`. The component assembles the input and updates its paint statistics;
  it does not know what a grid line or an anchor ring looks like.
- `prepareLayer` owns the one thing both layers must agree on: sizing the backing store to
  the viewport and setting the device-pixel transform.
- The paint theme — fonts, text caps, the card placeholder — is built once in the
  component from settings and the translation, and passed in. The painters no longer reach
  for `t()`.
- `drawRemoteCursor` moved to its own module: it is the only painter that belongs to
  somebody else's pointer.

**Consequences.**

- `BoardCanvas.tsx` went from 2421 to 2092 lines; what is left is the gesture state
  machine, the bar wiring and the JSX — the parts that genuinely need the component.
- A painter can now be exercised with a stub context (the next test slice) and reused by
  an export or a renderer later.
- The remaining split is the pointer state machine, which is the part that needs gesture
  tests before it moves (ADR-054's rule).

## ADR-057: A gesture's arithmetic is tested before the gesture moves

**Status:** accepted (2026-10-25)

**Context.** The plan said "Playwright first, then extract the pointer machine". Playwright is
the right long-term answer, but it needs the whole stack (Vite, the sync service, Postgres)
and it is slow; meanwhile the arithmetic that actually broke — a bend's coordinate, a curve
handle's projection, a flip's comparison, a drag's snap — was buried in `pointerMove` where
no test could reach it. Two of the last three interaction bugs were exactly this code.

**Decision.** Extract the arithmetic now, as functions, and test it directly.

- `apps/web/src/gestureSteps.ts`: `moveStep` (raw travel plus snap), `bendStep` (position of
  an elbow's middle run, clamped to its ends), `flipStep` (which of two corners is nearer),
  `curveStep` (a control length projected onto its side's normal, clamped to `MAX_CURVE`).
- The component keeps the state machine: which handle is held, what the preview map says,
  when the document is written.
- Thirteen tests pin the parts that used to be a manual drag: the snap engaging and not
  engaging, the clamp at both ends of a run, no division by a zero span, the flip at and
  around the diagonal, a control length that ignores movement along the line, and one end
  of a curve moving without the other.

**Consequences.**

- The pointer machine can now be extracted into a hook with its arithmetic already covered;
  the risk left in that move is plumbing, not geometry.
- Playwright is still worth adding for the end-to-end gestures (create, connect, drag,
  reshape), but it is a CI decision that needs the stack, not a prerequisite for reading the
  component. That remains on the list.

## ADR-058: A right-click inside the selection acts on the selection

**Status:** accepted (2026-10-25)

**Context.** Found while unifying the menus (ADR-050): right-clicking one of five selected
objects opened the menu for that object alone, while the keyboard and the right panel acted
on all five. Grouping was the visible symptom — "Group" was disabled in a context menu even
though ⌘G would have grouped everything.

**Decision.** The context menu follows the selection when the click lands inside it.

- A right-click on an object that is part of the current selection (directly, or through a
  group whose member is selected) keeps the whole selection.
- A right-click outside it replaces the selection with what was clicked, expanded to its
  group — the same rule a plain click uses.
- A connector follows the same rule: inside the selection, the selection stays.
- The rule lives in `canvasTargets.ts` as a pure function, so it is tested rather than
  discovered: six tests cover inside/outside, group membership, empty canvas and a
  connector in a multi-selection.

**Consequences.**

- What the menu says and what the menu does now match: "Group", "Delete" and the layer
  commands act on the same set the keys would.
- The rule is one function instead of three branches inside the canvas component.

## ADR-059: The pointer machine is a hook, and it owns its state

**Status:** accepted (2026-10-25)

**Context.** After the geometry, the bars, the painters and the gesture arithmetic had
moved out, what remained in `BoardCanvas.tsx` was the state machine: nine pieces of state,
six refs and seven hundred lines of press/move/release for widgets, cards, the marquee, a
new connector, a reshaped line and a resize. None of it could be read without the component,
and the component could not be read without it.

**Decision.** `apps/web/src/useGestures.ts` is that machine.

- It owns the interaction state — the preview map, the live refs, the hover, the marquee,
  the connector draft — and returns the values the painter and the chrome need, plus the
  four handlers.
- The component passes twenty dependencies: the camera, the viewport, the document's
  widgets and layouts, the selection and the callbacks that write to the document. The
  machine never touches the document itself; it commits through those callbacks.
- `widgetById` moved **into** the hook. The resolver applies the preview the machine
  produces, so splitting them would have created a cycle; the component receives it back as
  `resolve` and uses it for the bars and the painters.
- `isEditable` moved to `editable.ts`: it is a rule about a widget (kind + lock), needed by
  the machine and by the app, and it had no business being exported from a canvas component.
- `worldToScreenPoint` is passed in: the machine needs the same client-coordinate mapping
  the component uses for its 14-pixel anchor and handle targets.

**Consequences.**

- `BoardCanvas.tsx` went from 2030 to 1169 lines. What is left is the canvas elements, the
  paint wiring, the floating bars, the camera effects and the JSX — the parts that are
  actually about being a React component.
- `useGestures.ts` is 1052 lines with one reason to change: how a gesture is interpreted.
  It is the largest file in the app and the honest size of the problem.
- Verified in the browser after the move: selection, drag (a note moved 191×149 units),
  double-click to edit, right-click menu, a corner resize (161×185 → 353×338) and a marquee
  that clears the selection.

## ADR-060: The app keeps composition; the board commands move to a hook

**Status:** accepted (2026-10-25)

**Context.** `App.tsx` was 1507 lines: state, sync, templates, forty-four callbacks and the
JSX. Two thirds of the callbacks were the same shape — a thin wrapper over a document
command, needing the same board, selection and settings. Reading the app meant scrolling
past thirty functions to find the one effect that mattered.

**Decision.** `apps/web/src/useBoardCommands.ts` holds every callback that writes to the
board: text, moves, resize, arrange, connectors, clipboard, groups, authoring, the note and
line bars, and the command context.

- It takes eleven dependencies: the board, the widgets, the selection, the camera, the
  settings, three refs it must write through (the clipboard fragment, the last line style,
  the copied style), two setters, the Info opener and the menu anchor.
- Pasting is the one command that must reach the **system** clipboard, so the hook reads it;
  the app still owns the in-memory fallback ref it passes in.
- What stayed: the author stamp (it needs the local identity), the keyboard listener (it
  needs the boards panel and the editor), `openInfo` (it owns the card state), the join
  predicate used by the panel, and the JSX.

**Consequences.**

- `App.tsx` went from 1507 to 1193 lines and now reads as: state → commands → keyboard →
  menu → render.
- Verified in the browser after the move: create a note, ⌘D duplicates it, Delete removes
  it, the context menu is still generated from the command list, and Info opens with four
  rows.
- This closes the file-splitting pass. The remaining work in the app is composition, which
  is what a top-level component should be.

## ADR-061: IAM v1 is a capability model over organisations, teams and boards

**Status:** accepted (2026-10-25)

**Context.** The product had no authentication at all: a display name in `localStorage`, the
room name in the URL as the only access control, and a sync server that accepted any
connection to any room. The owner asked for an Enterprise-style role model based on
`spec/Enterprise_IAM_Miro.md`, and chose four scoping decisions: organisations **and** teams
from the start, password login, public links kept, no separate commenter capability.

That research document is a map of the domain, not a backlog: its P0 is a full IAM product
(SAML, SCIM, policy engine, access requests, licensing) that presumes email delivery, a
test IdP tenant, pub/sub and per-tenant key management — none of which exist here.

**Decision.** Build `spec/IAM-v1.md` as the normative target, and treat the rest as deferred.

- Separations kept from the research: authentication ≠ provisioning ≠ membership ≠ admin
  roles ≠ content access ≠ entitlement. No global `user.role`.
- Resources: **organisation → team → board**. A user may belong to several organisations;
  v1 shows one active at a time.
- **The board is the unit of authorisation.** Yjs updates are not per-object, so per-widget
  rights are impossible by construction; every capability is evaluated for a board.
- Access is one deterministic function, `effective(board, viewer)`, not a policy language:
  ordered rules, max role over sources, deny-overrides for suspension, an explicit `sources`
  list for "why", and fail-closed on error.
- Deferred with reasons: SAML/JIT and SCIM (need an IdP tenant and support), email and
  magic-link (no mail infrastructure), Spaces, groups, access requests, licensing,
  `content_admin` (private-board access is a privacy decision, not a feature to slip in),
  10-second revocation (needs pub/sub), policy-as-code.

**Consequences.**

- 60–70% of the research document's value lands without any enterprise integration.
- `commenter` exists as a role but equals `viewer` until comments exist; the document says so
  instead of pretending the capability is enforced.
- The claim flow (ADR-064) is what keeps existing rooms from breaking on the day auth ships.

## ADR-062: Sessions in a cookie, enforcement in the resource service

**Status:** accepted (2026-10-25). Session listing and individual revocation are added by
ADR-153.

**Context.** Rights must be enforced where the data is: HTTP handlers and the Yjs socket.
There is no email, no SSO, and the dev app talks to the sync service through a proxy, so the
browser and the API share an origin.

**Decision.**

- **Password authentication:** `scrypt` (stdlib, no native dependency), per-user salt,
  constant-time comparison, 10-character minimum. Registration also creates the user's
  personal organisation and a `General` team, so every board has an owner and a team from
  the first second.
- **Sessions:** opaque 32-byte token, only its SHA-256 stored; cookie `remo_session`,
  `httpOnly`, `SameSite=Lax`, `Secure` in production, 30-day sliding expiry. CSRF is
  `SameSite=Lax` plus an `Origin` check on mutations plus a double-submit `X-CSRF-Token`.
- **The socket authenticates the same way.** The client connects to `/sync?room=<boardId>`
  on the same origin; the server resolves the cookie, computes `effective()` and closes with
  `4403`/`4404` when there is no `board.read`. A public link is presented as `&link=<token>`.
- **Read-only is enforced, not implied.** For a role below `editor` (and any link), the
  server drops `sync` messages of the *update* subtype while still serving `syncStep1/2`
  (the client must receive the document) and `awareness` (cursors). A viewer that writes is
  therefore refused at the protocol level; attempts are counted.
- **Revocation:** a mutation that can change access bumps `boards.acl_version` and the server
  immediately recomputes open connections for that board, closing or downgrading them; a
  30-second sweep is the backstop for anything missed (session expiry, org suspension).
  SLO v1 is 30 seconds, and 10 seconds is explicitly deferred to the pub/sub stage.
- **No email** means no verification, no reset link and no magic link in v1. That is stated
  as a limitation, compensated by the rate limit (10 attempts per 15 minutes per ip+email,
  in memory) and a change-password endpoint that requires the current password.

**Consequences.**

- A stolen cookie is a session; there is no token in URLs and no localStorage credentials.
- A read-only viewer sees everything and writes nothing, which is what "viewer" must mean.
- Because the socket re-evaluates on every access-affecting mutation, a shared board does not
  keep working for someone who was just removed — the case the research document calls out
  as the hard part.

## ADR-063: Five board roles, guests as a relation, links as a separate subject

**Status:** accepted (2026-10-25)

**Context.** The research document's board matrix has viewer, commenter, editor, co-owner
and owner, plus guests and public visitors. Our product has no comments and no accounts yet,
so two of those need a decision rather than a copy.

**Decision.**

- Roles: `viewer`, `commenter`, `editor`, `coowner`, and `owner` as `boards.owner_id` — not a
  fifth value in the role column, so "exactly one owner" is structural.
- Capabilities per role are fixed in `spec/IAM-v1.md` §3. `owner`/`coowner` add management
  capabilities; they are not "editor with a flag".
- **`commenter` equals `viewer` in v1.** Comments are not an object type here; giving the role
  write access would be a lie. The role stays in the model so the day comments exist, the
  behaviour is already named.
- **Guest is a relation, not a role:** `org_memberships.relation = guest` plus personal board
  grants, no team membership, no board creation, no sharing. A guest of organisation A can be
  a member of organisation B.
- **A public link is its own grant subject** (`board_links`), always read-only, off by
  default, rotatable, and impossible to revoke for one person — which the sharing UI says out
  loud instead of promising a revocation it cannot deliver.
- `board.share` for an editor requires the organisation policy `can_share`; co-owner always
  has it.

**Amendment after P2.** The organisation policy `public_links` is not consulted yet: v1 has
no settings screen to set it, so a default of `false` would make the feature impossible
rather than safe. A link is off until a board manager turns it on, and that explicit act is
the decision. The column stays for the admin stage, where an organisation can ban links.

**Consequences.**

- The role set matches the research document, so migrating later to comments or Spaces does
  not rename anything.
- Guests cannot accidentally inherit team access, which was the research document's explicit
  warning about modelling them as reduced members.

### Amendment 28.10.2026 — the commenter role is real

ADR-063 made `commenter` equal `viewer` because comments did not exist. M4 adds them as
server records (ADR-104/105), so the role now carries `board.comment`: it reads the board
and writes threads, but still cannot edit objects. A viewer reads comments and cannot
write; a link visitor sees no discussion. The role name and rank stay unchanged.


## ADR-064: Existing rooms are claimed, not migrated in bulk

**Status:** accepted (2026-10-25)

**Context.** Today a room is an unauthenticated Yjs document keyed by a name in the URL. On the
day authentication ships, those rooms have no owner, no organisation and no grants; bulk
migration would either invent an owner or expose every board.

**Decision.** A claim flow, one board at a time.

- A legacy room gets a `board_claims` row with a hashed token; the token is the secret that
  was the room name plus a one-time claim value. Until it is claimed, the room runs in
  `unclaimed` mode: access by knowing the room, read-write, with a banner saying it is not
  protected.
- `POST /boards/{id}/claim` with the token, by an authenticated user, makes them the **owner**
  and moves the board into their personal organisation and `General` team.
- The claim is terminal: one use, hashed token, `410` afterwards.
- Everyone else is invited as a guest afterwards — knowing the old room name does not grant
  access once claimed.
- Deprovisioning is honest: a room whose owner never claims stays in `unclaimed` mode and is
  listed in the admin view as unprotected, rather than silently deleted.

**Consequences.**

- No board changes hands without a person performing the act.
- The first deploy is safe: nothing is deleted, nothing is silently protected, and the banner
  tells the owner what to do.
- A lost claim token means the board cannot be claimed by anyone but remains readable — the
  same failure mode as a lost room link today, and it is visible in the admin list.

### ADR-064, amendment after P1

The decision said "claim by a one-time claim token". In v1 there is nobody to hand the
token to: a legacy room has no creator record, and a board created through the API already
has an owner.

So v1 claims by **knowing the room, while signed in**. That grants nothing new — knowing the
room name is exactly what access means today — it only stops being true for everybody else.
The first claim wins (`update … where owner_id is null`), repeats get `409`, and the schema
keeps `claim_token_hash` plus the check in `claimBoard` for the day rooms can be created
without an account.

## ADR-065: The organisation screen is one dialog with two questions

**Status:** accepted (2026-10-25)

**Context.** P3 left the membership model working through HTTP and the invitation link, but
nothing in the interface answered the two questions an organisation actually has: *who is
here, with what rights* and *what has been done*. The account button had a worse problem: it
signed the person out on a single click, which is a destructive action disguised as
navigation.

**Decision.**

- The account button opens one dialog, not a menu of screens: **People** and **History**
  (the audit). Signing out moves to the dialog footer, where it is explicit and reversible
  by signing in again.
- The People tab is a directory with roles, not a form. Administrator roles are three
  independent checkboxes (`org_admin`, `user_admin`, `security_admin`), because the model
  has three independent roles and a single-select "role" control would invent a hierarchy
  that the server does not have.
- **Members** see the people directory. **Guests** see only their own seat and a sentence
  explaining what a guest is; their email is never listed for an ordinary member. A guest
  is an external collaborator of one board, not a colleague (IAM-09).
- The screen hides what the server would refuse, and never re-implements the decision: each
  action goes to the API, and the refusal code becomes the sentence (`LAST_ADMIN`,
  `OWNER_TRANSFER_REQUIRED`, `FORBIDDEN`). After a mutation the screen reloads, so it shows
  the server's truth rather than a local guess.
- Suspension is reversible (`restore`), and restoring does **not** restore sessions: the
  person signs in again. A one-way suspend would be a trap in an interface.
- Offboarding a board owner is refused with the board list and an instruction. Ownership
  handover lives in **Share**, where the board and its audience already are; the people
  screen cannot become a second place to manage board access. Keeping transfer owner-only
  preserves IAM-07 and the separation "admin roles ≠ content access".
- The server resolves display names for grants and audit events (`subject_name`, `actor_name`,
  `board_title`). The client does not fetch the directory to decorate ids: a co-owner who is
  not an organisation administrator must still see who they are sharing with.

**Consequences.**

- One dialog, one set of actions, no second member picker and no duplicate "organisation
  settings" area.
- An organisation administrator cannot hand over a board they do not own. If a departing
  owner is unreachable, offboarding stays blocked — deliberately: the alternative is an
  administrator moving content between people, which the access model does not grant. The
  screen says so instead of failing silently.
- Guests remain invisible to members, so a shared board does not leak the external
  collaborator's address through the people directory.
- Audit rows join users and boards at read time: renaming a person or a board updates the
  journal's presentation, while `subject` keeps the snapshot of what happened.

## ADR-066: An AI agent is a principal with no rights of its own

**Status:** accepted (2026-10-26)

**Context.** The next feature is an AI participant that draws diagrams on a board. The
easy version — a server-side button with a model call — hides the hard questions: whose
rights does the model use, what stops a prompt from reading another board, how is cost
bounded, and how does a person see that a machine made a change. The IAM model already
has one deterministic access function and a rule that a board is the unit of
authorisation; agents must extend that, not bypass it.

**Decision.**

- An **agent** is a principal owned by exactly one person. It has no seat, no password,
  no grants and no team membership. Its rights are derived from the owner's current
  access, never stored.
- **A task is the unit of authority.** No task, no board access. A task fixes one board,
  a mode (`read | propose | write`), capabilities, a budget and an expiry.
- `agentEffective()` is a second deterministic function next to `effective()`: it takes
  the owner's decision and can only narrow it. `board.share`, `board.manage`,
  `board.transfer` and `board.delete` are forbidden to agents unconditionally. Any error
  denies.
- **Three switches, all off by default:** the organisation policy, the board flag and
  the agent's own state. An org admin can stop every agent; a board owner can stop them
  on one board; an owner can stop one agent. Disabling cancels queued tasks; a running
  task re-checks before touching the document.
- **Skills declare capabilities.** A task resolves a published skill; the server
  verifies that the skill's `required_capabilities` fit the task and the owner's role.
  The model chooses from a filtered catalogue but cannot grant itself anything: a prompt
  is not a permission. Only built-in handlers run in v1.
- **The built-in diagram skill** turns a description into a small graph, lays it out
  deterministically (language models are bad at coordinates), and writes shapes and
  connectors in one Yjs transaction. Collaborators see a complete diagram rather than
  half of one; the result is a normal set of objects a person can select and delete, but
  it is not in the client's undo stack, because its transaction is remote.
- **Budgets are hard.** Tokens are capped before the call and checked after; money,
  actions and seconds are checked before anything is written. Exceeding a budget fails
  the task without a partial diagram.
- **Writes are direct in v1, under budget.** The owner explicitly allows agents on the
  board; the person asking chooses the limits. Approval queues are deferred to the
  skills that need them (`propose`, `destructive`), not imposed on a low-risk diagram.
- **Provenance is part of the object**: `createdBy`, `agent {id, taskId, skill}`, plus
  `agent_actions` and audit events. A reader can always answer "who made this, for whom,
  with which skill".
- **Schedules are intervals** (60 seconds to 30 days), not cron, and run without a
  person online. A process that dies mid-task marks the task failed on restart instead
  of leaving it running forever.
- **Agent tokens are keys, not sessions.** They are hashed, scoped to the agent, expire,
  and are revocable. In v1 a bearer key only reads identity and task history; it cannot
  open a board. Short-lived task tickets arrive with the external runtime.
- **An agent is not a seat, does not mention people, and works on one board per task.**
  These are product decisions, not omissions to fix silently.

**Consequences.**

- An agent can never exceed the person it belongs to: demote the owner and the next task
  is read-only; suspend the owner and tasks fail.
- A leaked agent key exposes a name and a history, not content. Content still requires a
  task created by a human.
- Prompt injection is bounded by capability scope and by the absence of tools that can
  reach other boards or the network, not by asking the model to behave.
- Custom skills need a runtime and a review process; publishing a draft today is not
  enough to execute it. This is deliberate: publishing code is a security decision.
- Direct writes mean a bad diagram is possible; the budget and the one-transaction apply
  bound the damage, and removing a wrong diagram is an ordinary selection delete. A task
  cannot be undone as one step from the client: Yjs undo is local, and the agent's edit
  arrives as a remote update. Destructive skills will need approvals before they exist.
- One sync process runs one task at a time; a slow model delays the queue, not the
  canvas. Horizontal scaling would need a queue and shared room ownership, which v1 does
  not pretend to have.

## ADR-067: Provider keys live in the database behind a KEK; the agent journal is chained

**Status:** accepted (2026-10-26)

**Context.** v1 read one provider key from the environment. That cannot serve a product
where a person or an organisation brings its own key and pays for its own model, and it
makes every agent share one identity at the provider. At the same time, a database that
holds provider keys is a new class of secret: a dump or a backup must not be enough to
spend somebody's credits. The requirement also asks for an evidential record of every
agent session and its parameters.

**Decision.**

- **Keys belong to a scope**: `user` or `org`. A task resolves one in order — task,
  agent, owner default, organisation default, installation environment. An explicit
  choice that policy forbids fails; a forbidden default is skipped. `ai_key_mode` is
  `either`, `org` or `personal`, and an organisation can restrict providers and models.
- **Envelope encryption.** Every credential gets a random 32-byte DEK; the secret is
  AES-256-GCM with AAD binding scope, owner, provider and credential id. The DEK is
  wrapped by a KEK that is **not in the database** (environment in v1, KMS/HSM next).
  A dump or backup therefore contains ciphertext and wrapped keys, not usable secrets.
- **Write-only API.** The secret goes up once; the API returns metadata and a
  fingerprint, never the secret. An organisation admin can manage the organisation key
  but cannot read any personal key. The runner decrypts a key only for the duration of a
  call and never logs it.
- **Provider endpoints are untrusted input.** HTTPS only, no credentials in the URL,
  preset providers for OpenRouter/Cerebras/OpenAI, literal private and loopback hosts
  refused, custom hosts resolved and checked against private ranges before storing, and
  redirects refused at call time.
- **The evidential journal is append-only and hash-chained.** Each model call writes one
  `ai_runs` row with agent, owner, task, board, skill/version, capabilities, ACL version,
  provider, model, key fingerprint, temperature, max tokens, toolset, prompt hash, input
  object ids, tokens, cost, latency, status and error. The hash covers the previous hash;
  `seq` is per organisation and serialised with an advisory lock. Prompt and board
  content are not stored.
- **The chain is anchored outside the database** — a file outside the database directory
  or an append-only endpoint — daily and on start. Verification recomputes the chain and
  reports the first bad row. Without an anchor, a database administrator can rewrite the
  whole chain; with one, that rewrite is visible somewhere else.

**Consequences.**

- Losing the KEK makes stored keys unreadable; that is a deliberate trade for the fact
  that a database dump is useless without it. The KEK must be backed up separately and
  rotated by re-wrapping DEKs (a migration, not a restart).
- A compromised application process can use a key while it is active; encryption cannot
  prevent that. KMS, short-lived decryption, egress allowlists, limits, anomaly
  detection and fast revocation are the remaining controls.
- An anchor on the same host protects against database-only tampering, not against the
  application user. A remote append-only destination is the honest version of
  "evidence"; the file is a minimum, not a guarantee.
- Organisation admins can see that a key exists and when it was last used, not what it
  is. Support cannot retrieve it. A user who loses a key rotates it.
- The journal is more useful than prompt storage for the questions we ask after an
  incident ("which model, whose key, which task, what did it change"), and it does not
  turn the database into a copy of every board that ever used an agent.

## ADR-068: Bulk work is a change set; MCP is a façade over it

**Status:** accepted (2026-10-26)

**Context.** Cards are the first operation that touches many objects. A loop of
single-object tool calls is slow, unobservable and impossible to resume; a single
all-or-nothing request of arbitrary size is a load and correctness risk. External agents
also need a standard way in. `spec/AI-agents.md` argues for MCP + typed SDK + change
sets + jobs over one domain layer, not for one protocol replacing the others.

**Decision.**

- A **change set** is a first-class, organisation-scoped package of deterministic
  operations on one board: operations, estimate, status, progress, result, error, ACL
  version and an optional idempotency key.
- Flow: **validate → estimate (dry run) → preview (draft) → execute → progress →
  applied | failed | cancelled**. Execution runs in chunks of 50; a failure after a
  partial batch reports how many cards exist and can be resumed from the recorded
  processed sources.
- The **task queue executes a change set**. The existing agent task supplies the actor,
  budget, permissions, audit and the runner; a change set cannot bypass them.
- v1 has one operation, `create_cards`; the contract is generic so `layout`, frames or
  imports can join it without a second permission path.
- **MCP is a façade**, not a second domain layer. The v0 server is stdio-only and
  exposes boards, skills and change sets. It has no board-text reader, no SQL, no
  arbitrary HTTP and no database credentials. A remote OAuth server comes later with
  audience-bound tokens and per-tool scopes.
- Tool calls use an agent token; task creation uses the same `agentEffective()` and the
  same three switches (organisation, board, agent). A leaked MCP token can create
  change sets for its owner's readable boards only, and every one is audited.

**Consequences.**

- Large work is observable: progress, chunks, partial results and resume are part of the
  record, not a long-running HTTP request.
- A preview is an honest approval step: it writes nothing and stores the estimate; the
  execute call re-checks permissions and the budget.
- The first operation is cards; until other operations exist, "change set" is not a
  general scripting language. That is deliberate: every new operation needs its own
  validation and tests.
- MCP clients can queue and follow work but cannot browse board content. The safe way to
  give an agent context remains a task with a capability, not a standing read token.
- The stdio server is a local process and inherits the user's environment; for a hosted
  MCP endpoint the remaining work is OAuth, transport and rate limiting, not the
  domain model.

## ADR-069: The public link is one board property, not a capability

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F11-public-link` tested Miro's public link on a Business
trial. `Copy board link` mints a new `share_link_id` on every copy, but **every older id
keeps working** with the current role, dies at "No access" and **comes back to life**
when access is re-enabled — without a new copy. The id looks like a capability token and
is not one: access is decided by `board.public` + `board.sharingPolicy` at request time.
The same test showed an anonymous `Editor` writing to the board with no account, an
anonymous `Viewer` seeing owner names and presence, and an export button that ends at a
sign-up wall.

**Decision.**

- A board has **one public link subject**: `{role, enabled, password_hash,
  password_version, expires_at}`. The URL carries no secret id; it is the same URL
  whether it was copied today or last month.
- `enabled = false` revokes every copy in one step, and the UI says so in one sentence
  instead of pretending each copy is a token. Re-enabling makes the same URL live again
  **and the UI says that before the owner turns it on** — no silent resurrection.
- Public roles are `viewer` and `commenter`. An **`editor` link requires an account**:
  the link prompts sign-in and grants by link afterwards, because an anonymous write has
  no audit subject (ADR-064).
- Password unlock is bound to `password_version` in an httpOnly cookie, so changing the
  password invalidates every earlier unlock; the wrong-password message never claims the
  password "was recently changed" unless the version moved.
- Expiry is validated **server-side against `now`**, rejects past times with an explicit
  message, shows the exact moment and a countdown, and has an honest "link expired"
  state.
- A link that is off discloses **nothing**: no board title, no owner name.
- A link visitor sees **no member names, avatars or presence**; if they comment, they get
  an opaque visitor name.
- Export and AI are **not** available to a link visitor (see ADR-071, ADR-066).

**Consequences.**

- Link revocation is one decision, not a hunt for copies; "rotate the link" is not a
  feature we need.
- The Share dialog must show the link as one row with its role, password state and
  expiry — and state that the same URL comes back when re-enabled.
- Anonymous editing is not part of v1, so the sync layer never has to decide who wrote
  what for a nameless subject.

## ADR-070: Frames are layout containers, not owners

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F09-frame-delete` deleted a frame from Miro's frames panel
with 120 stickies on it: the frame disappeared, **all 120 objects survived**, and no
confirmation was shown. Frames are also the unit of presentation and export, and Miro
offers `Hide` as a frame command separate from delete.

**Decision.**

- A frame is a **container**: `delete(frame)` never deletes its objects, and undo restores
  it in one step.
- Deleting objects is a separate, named command `delete_with_content(frame)` that shows
  the object count, requires the frame's delete right, and puts the objects in the trash
  as their own entries so they can be restored individually.
- `hidden` is a frame property, not a delete: hidden frames stay listed as hidden and
  are skipped by presentation.
- Frame numbering is a stable presentation order stored on the frame, not derived from
  canvas position.

**Consequences.**

- Two commands, two permissions, two audit lines; the destructive one can never be
  reached by the same gesture as the layout one.
- Export by frame (ADR-071) uses the same container boundary, so "what a frame contains"
  has exactly one definition.

## ADR-071: Export is two grants and a job

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F17-export-formats` found seven destinations in Miro's
`Board → Export`: PDF, image, template, CSV, **`Download board backup`**, `Embed`,
Google Drive. A picture, a spreadsheet, a live embed and a full backup sit in one menu,
so the real grant ("this person may take the whole board away") is invisible at the
moment of the decision. An anonymous viewer's export button is a sign-up wall. The
backup is a ZIP with a **plain** `board.json`/`resources.json` and **encrypted**
`canvas.json`/`tables.json`; the CSV is a single column of text. There is no usable
import path from Miro except its REST API.

**Decision.**

- Two permissions: **`board.export`** — a visible-scope artefact (selection, frame or
  board as seen) in PDF/PNG; **`board.backup`** — the whole board in a
  machine-readable form. A viewer may hold the first; the second is editor/owner-level
  and always audited.
- The dialog asks **scope first, format second**, and shows the object count. There is no
  implicit "whole board".
- Export is a **job**: queued, with progress, a result link and
  `export.requested/completed` in the audit, so a large board never blocks the canvas and
  a leaked file has a trail.
- **Embed is its own subject** with its own token and revocation, never a variant of
  export.
- A link visitor gets **no export at all**.
- Our backup format is the opposite of Miro's: a documented, versioned, **plain-JSON**
  bundle (board + widgets + edges + assets + manifest + checksum), designed as the
  format we would want to import from. CSV remains a bridge for cards only.

**Consequences.**

- "May read" and "may take it away" are different rows in the permission model.
- A board backup is a first-class, self-describing artefact; if a customer leaves, their
  data leaves in a usable form.
- CSV is never a board format.

## ADR-072: Connectors are edges with endpoint references

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F07-connector-insert` tested Miro's "drop a shape on a
connection": shape `3` laid on the line `1—2` looked like `1—3—2`, but moving `3` away
left the edge **identical** — nothing was attached, the shape was only occluding the
line. Miro has **no gesture** for inserting a step into an existing flow, so a diagram
can silently misrepresent the structure. Miro also splits `Line`, `Arrow`, `Elbow arrow`
and `Block arrow` into separate object types.

**Decision.**

- A connector is an **edge with endpoint references** (`from: {node, port}`,
  `to: {node, port}`), not a path of coordinates: moving a shape moves the edge.
- `insert_node(connector, node)` is **one command**: it rewrites one edge into two, in a
  single undo step and one history row. Two independently created objects behind one
  gesture is not acceptable.
- The drag is a **preview** of that command (the edge shows the prospective split); the
  drop commits it. Dropping a node **off** an edge is the inverse command, not a delete.
- Routing (`straight`, `elbow`, `block`) is a **property** of one edge type, not three
  object types.

**Consequences.**

- Every structural edit of a diagram is a named command with its own undo and audit,
  which is what makes change sets (ADR-068) able to describe diagram edits later.
- The renderer cannot "just draw what it sees": geometry never changes the graph.

## ADR-073: Trash blocks access; restore does not revive links; a copy does not inherit one

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F17-restore-copy` deleted a board whose public link was
`Editor`: the confirmation said only "move to trash for 90 days", while the API kept
reporting `public: true` and the link **stopped working** (a non-trashed board in the same
fresh profile opened normally). So `trashed` is an access decision that outranks the ACL,
and the stored link setting survives for a later restore — the resurrection trap from
ADR-069.

**Decision.**

- Every read path checks `trashed` **before** the ACL: page, socket, public link, embed,
  export, agent task. A trashed board is closed everywhere at once.
- The delete dialog **names the sharing state**: "This board has a public link (Editor).
  Deleting it closes the link."
- **Restore does not turn the link back on.** The owner either re-enables it explicitly or
  gets it off with a notice. No URL shared months ago becomes live again without a
  decision.
- **A copy never inherits a public link.** Duplicate copies content and people grants; the
  new board starts with its link off, because a copy is a new subject.
- Retention is visible on the board card ("in trash until <date>") and the purge job is
  audited.

**Consequences.**

- Trash is safe to use as "remove from the room" without being a silent data-loss or a
  silent re-publication.
- Restore has one extra step, which is the point.

## ADR-074: Votes are journaled rows with a server-side quota

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F13-vote-budget` ran a real session on a Business trial with
two participants: a member starts a session (a link visitor is refused with "Only team
members with editing rights on the board can start a voting session"), visitors join and
vote, the budget is **per participant** and the control is withdrawn at zero, votes are
anonymous by default, the facilitator gets `End for all` and `+1 min`, results are a
`Top 3` summary, and the board keeps a session history. The budget was only ever visible
as UI state; whether the server refuses an over-budget vote was not proven.

**Decision.**

- A vote is a **row**: `votes(session_id, subject_id, object_id, weight)`, with a unique
  constraint and the budget check **inside the same transaction** as the insert.
  `session.votes_per_subject` is the quota; an over-budget vote is `409` with
  `reason: vote_budget_exhausted`. The UI still withdraws the control, but the server is
  the authority.
- **Anonymity is a session property** (`anonymous_votes`), fixed at creation and
  audited; the tally is an aggregate view, never a join that leaks voters.
- **Scope is a snapshot** of object ids taken at start; objects added later do not join.
- **Facilitation is a capability** (`board.facilitate`, granted to editors/co-owners,
  revocable), not membership — but a session always has a named owner, which is what
  Miro's membership rule protects.
- A **link visitor may vote** under a signed per-browser visitor token; the quota is per
  token, the audit says `visitor`, and no person's name is ever invented.
- `extend_session` and `end_session_for_all` are commands with audit entries, because
  they change what other people may do.
- Results: a top-N summary plus a full table, kept with the session, and an explicit
  "publish results to the board" switch.

**Consequences.**

- A workshop cannot be spoiled by a client that keeps a counter in memory.
- Vote anonymity is a property of the record, not a rendering choice.

## ADR-075: The session timer is a board object with a server `ends_at`

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F12-timer-state`: Miro's running timer is **shared and
attributed** — participants see `04:40 · Set by Alexander Kostylev` and the header shows a
remaining-minutes badge — while the timer *widget* on the canvas is visible to everyone
but `Unavailable` to non-facilitators, and the toolbar timer is a personal control
surface. My own non-following fresh visitor did not receive the running countdown, and I
could not isolate whether that was a late-join or a follow-view effect.

**Decision.**

- The session timer is a **board object** (`timer` widget) with `ends_at` (server UTC),
  `paused_at`/`remaining_ms` while paused, and `set_by` for attribution.
- Every client renders the remaining time from `ends_at`; a late joiner joins the same
  countdown and a reconnect does not drift. There is no per-client interval as the source
  of truth.
- Starting, pausing and extending require `board.facilitate`; everyone who can read the
  board sees the countdown and who set it.
- **A personal stopwatch is a separate, toolbar-only mechanism**, labelled as personal and
  never placed on the canvas — two mechanisms, two names, no ambiguity about what the room
  sees.
- Pause is a visible, audited state change ("paused by X"); the end state is explicit on
  the widget ("время вышло").

**Consequences.**

- "How long left?" has one answer for everyone, including people who joined late.
- The timer appears in export/history as an object with a time, not as a transient UI.

## ADR-076: Follow is attention, not board state; bring-everyone is a request

**Status:** accepted (2026-10-26)

**Context.** `spec/evidence/F12-follow-bring`: clicking a participant's avatar makes the
follower's viewport **and zoom** mirror that person (100 % → 39 % in the test), behind a
pink frame with a "Following Alexander Kostylev" pill; the same control unfollows; the room sees a
public follower counter (`👁 1`); the followed person gets `Stop 1 follower` and
`Bring everyone to me`, plus a `Show cursors` toggle.

**Decision.**

- **Follow is per-user attention state** in the socket (`attention: {from, to}`), never
  board state; it disappears on disconnect and is never exported.
- The **follower count is public** (as Miro does) and is an org policy: hiding counts is
  allowed, hiding the *fact* of following from the followed person is not.
- **Both sides can stop**, and the stop is reported to the follower ("Alex stopped
  following you" / "you are no longer following").
- **`Bring everyone to me` is a request**, not a hard viewport jump: each participant gets
  "Alex invites everyone to their view — Follow / Stay". A session setting
  (`allow_bring_everyone`) can make it automatic for workshops that agreed to it.
- **Pan/zoom while following pauses the follow** with a one-line notice ("following
  paused — click to resume") instead of silently snapping back.
- **Cursors are a separate toggle**, on by default for members and **off for link
  visitors** (ADR-069).

**Consequences.**

- No feature can silently move another person's viewport without their consent.
- Following is ephemeral by construction, so it cannot leak into an export, a backup or a
  change set.

## ADR-077: A connector stores waypoints, and only rigid ones are user state

**Status:** accepted (2026-10-26). Supersedes the storage half of ADR-044
(`bend`, `elbowFlip`, `curve`).

**Context.** A live look at Miro's connectors (nine states recorded by the owner:
hover→nearest target, click→bind, one middle dot per segment, move→bend, automatic
points materialise, proportional recompute, drag middle dot→rigid anchor, elbow→curve
keeps corners as rigid anchors, curves bend around them) shows that a line is a
**path with two kinds of points**: automatic ones the router recomputes and rigid ones
the user placed. Our model had `bend` (0…1) plus `elbowFlip` for a single corner and
`curve {from,to}` for bulge — three fields that each describe one special case and
cannot represent a second bend, an S-curve or an obstacle detour without a fourth
field.

**Decision.**

- A connector has `routing: straight | elbow | curved` and an ordered list
  `waypoints: [{id, x, y, rigid}]`.
- Endpoints stay `start`/`end` (`item`, `side`, `offset`) — they are not waypoints.
- `rigid: true` survives moving either end; `rigid: false` is recomputed and is not
  serialised as user intent.
- Dragging a segment midpoint issues **one** `add_waypoint` on release; dragging an
  existing rigid point is one coalesced `move_waypoint` per gesture. One gesture, one
  undo entry.
- Double-click **deletes** a point: the two adjacent segments merge into one and their
  two midpoints collapse into a single midpoint. There is no "reset to automatic" in v1:
  a point is either rigid or absent (observed in Miro and confirmed by the owner).
- Changing routing keeps rigid points; in `curved` they become supports the arc bends
  around (radius ≥ 16 px) rather than points the arc passes through.
- A connector **is deleted with its endpoint object**: an edge without both ends has no
  meaning, and a "detached" state would be a second, weaker object. The delete dialog
  counts the connectors, and undo restores the object together with them.
- Limit 32 waypoints per connector; self-loops are rejected in v1.

**Consequences.**

- One storage shape covers straight, elbow, curved, multi-bend and future routing
  modes; `bend`/`elbowFlip`/`curve` are read for one release as a fallback (a single
  automatic point) and then removed.
- Undo and change sets get a precise unit: a waypoint command, not a "line rebuild".
- Export/backup contains rigid points only; automatic points are geometry.
- The design system must render two point kinds (hollow endpoints/rigid, filled
  segment midpoints) and keep their sizes constant in screen pixels at any zoom.

## ADR-078: The design system ships as `@remo/ui`; canvas objects stay painted

**Status:** accepted (2026-10-26). Implements `spec/design-system.md` §4, §9, §10;
applies ADR-077 to the connector visuals.

**Context.** The first design-system delivery was a single IIFE bundle (`window.Remo`)
with a flat `tokens.css`, literals in semantic tokens, its own i18n, Google Fonts and an
`invalid` connector state that ADR-077 forbids. The product needs an importable
workspace package, one token source, one translation mechanism and a local-first font,
and the canvas must keep its Canvas 2D performance target (120 connectors, ≥ 50 FPS).

**Decision.**

- `packages/ui` is the workspace package `@remo/ui`: TSX sources, no build step (like
  `@remo/model`), `index.ts` plus `styles.css`.
- `src/tokens/tokens.json` is the only token source. `primitive.css`, `semantic.css`,
  `component.css`, `themes/light.css`, `themes/dark.css` are generated and checked for
  staleness. Literals exist only in primitives; a semantic token is always an alias; a
  component token never holds a colour.
- Component strings are keys (`UiKey`); the words live in `apps/web/src/i18n.tsx` under
  `ds.*` and reach components through `<UiStringsProvider value={useI18n().ui}>`. A key
  without a translation fails `tsc`. Role names reuse the product's `role.*`.
- Inter is self-hosted (latin + cyrillic variable woff2, SIL OFL), no runtime request to a
  font CDN.
- Canvas objects (sticker, connector, ports, frame, selection, cursor) are a **visual
  contract** for the painters in `packages/canvas`, which read colours through
  `readCanvasTokens()`. Only overlays live in the DOM: ports, handles, name plates, lock
  badges, pins, floating bars. The DOM versions of canvas objects are catalogue examples.
- The connector is `routing × head` (ADR-077 routing; ТЗ §5.1's line/arrow/elbow/block are
  combinations); no detached state.
- The catalogue is a dev-only route `/__ds` in `apps/web` (no Storybook); baselines are
  `spec/ds-baselines/*.png` (3 screens × 2 themes × 2 densities).
- Checks: `pnpm ds:check` (tokens fresh and linted, contrast, stylelint for colour
  literals) and vitest (token rules, literal scan, component render). Dependency added:
  `stylelint` (dev only) — required by §10.2.

**Consequences.**

- The product can adopt components screen by screen; it does not load `@remo/ui/styles.css`
  yet, so nothing changes visually until the §9 migration (old `--ink`… variables become
  aliases for one release).
- Painters must stop hard-coding colours and take them from `readCanvasTokens()`; that
  change belongs to the connector work in stage 1 of the roadmap.
- Screenshot comparison in CI waits for v0.2; the baselines are already in the repository.

## ADR-079: Product migration to tokens and the Canvas 2D palette happen together

**Status:** accepted (2026-10-26). Implements `spec/design-system.md` §9 and stage 0.6
of `spec/roadmap.md`; extends ADR-078.

**Context.** Stage 0.6 required the product to import `@remo/ui/styles.css` and replace
its 18 legacy variables with aliases. The product is not only DOM chrome: the board is
painted by `packages/canvas`, whose colours were hard-coded (`#4262ff`, `#4b5563`,
`#ffffff`…). Migrating only the DOM would have produced a two-palette product — teal
panels above a blue canvas — until stage 1.5. The palette switch is cheap to do at the
same time because the painters already take a `PaintTheme`.

**Decision.**

- `apps/web` imports `@remo/ui/styles.css` before its own stylesheet. The package is
  layered (`@layer remo.components`); the product stays unlayered and wins, so adoption
  does not need specificity fights.
- Legacy names become aliases for one release: `--ink`, `--muted`, `--faint`, `--line`,
  `--line-strong`, `--accent-strong`, `--surface`, `--canvas`, `--radius`. Names that
  collide with tokens (`--accent`, `--danger`, `--accent-soft`, `--shadow-*`,
  `--inspector-width`) are removed, not self-aliased; the package value applies.
- `apps/web/src/styles.css` contains no colour literals. A test fails on `#hex`/`rgb(`
  and on a `var()` that no token declares. Native controls set `accent-color`.
- Canvas painters take a `CanvasPalette` resolved once by `readCanvasTokens()` and
  re-read on `data-theme` change; `@remo/canvas` keeps `DEFAULT_PALETTE` only for tests
  and exports. Kanban, board background, grid, selection, guides, anchors, handles,
  drag ghost and remote cursors all use it.
- Presence uses the six design-system colours (`presence-1…6`); the old seven-colour
  Miro-derived list is gone.
- Inter is the default for notes and chrome; a stored old default font stack is
  migrated to Inter once. Users who chose another family keep it.

**Consequences.**

- The product's chrome and canvas change palette in one release; there is no period
  with two accents. The screenshots of the product are not part of the design-system
  baselines, so they are checked manually.
- `styles.css` is the visual source of the product, while components are adopted screen
  by screen; a product screen may still use old markup with new tokens.
- The alias block is temporary. Removing it is a follow-up once screens no longer use
  the legacy names; it does not change behaviour.
- `readCanvasTokens()` reads computed styles, so it is called on mount and theme change,
  never per frame.

## ADR-080: A port click makes a connector, not a note

**Status:** accepted (2026-10-27). Supersedes the click half of ADR-035; the drag half
stays.

**Context.** ADR-035 made a click on an anchor grow a connected note, because the dots
were the most direct way to say "a note goes on this side". The connector work
(ADR-077, `spec/product-refinement.md` §2.5) gives the same dots a more precise
meaning: a port is an address for a **line**, and the owner's acceptance asks for a
click to connect to the nearest candidate within 160 px, or to enter a preview when
there is none. Keeping click-to-note would make one gesture mean two different objects
and would make the acceptance untestable.

**Decision.**

- A click on a port (under four screen pixels of travel) creates a **connector**:
  - if a connectable object is within 160 screen px, it is the target, with its nearest
    anchor;
  - otherwise the line enters preview mode and follows the pointer; the next click on
    a target creates it, `Esc` cancels, nothing is written and undo does not change;
  - clicking empty space while in preview cancels.
- A drag past the threshold remains a connector drag, as before.
- Growing a chain of notes stays on `Tab` and on the floating bar's arrows; those
  commands already exist and are the explicit way to ask for a note.
- A self-loop and a second connector between the same pair are still rejected.
- The port is highlighted on hover; the candidate object's anchors are highlighted
  while a preview is active.

**Consequences.**

- A click can no longer create a note by accident; the gesture that creates a note is
  `Tab`/the bar, which is visible and undoable on its own.
- The first click without a candidate changes the mode rather than the document; the
  next click or `Esc` decides. The mode is visible as a line to the pointer, so it is
  never a silent state.
- The acceptance for connectors (§2.7.1–2.7.2) becomes testable: candidate click and
  preview are separate outcomes of the same affordance.
- ADR-035 remains the record of why anchors became clickable; only its click action is
  replaced.

## ADR-081: User help is content in the repository, one topic in two languages

**Status:** accepted (2026-10-27). Implements the help part of `spec/research/help-docs.md`.

**Context.** `spec/` holds internal requirements, ADRs and evidence; it is not user
documentation. The product speaks Russian first and English second, is local-first, and
has no router or documentation service. Adding Docusaurus or Intercom would introduce a
second deploy, a vendor and a network dependency for a product that must work offline.
The research in `spec/research/help-docs.md` recommends starting with repository content,
stable topic ids and full pages, and delaying the help panel.

**Decision.**

- Content lives in `content/help/<topicId>/`: `topic.json`, `ru.md`, `en.md`.
  Russian is the source language; English is a required translation. A missing or stale
  translation is visible in the product and in CI, not silently replaced.
- `topic.json` carries `id`, `type` (`tutorial | how-to | reference | explanation`),
  `title`, `summary`, `related`, `verifiedAgainst`, `audience` and `sourceRevision`.
  Metadata is JSON, so the build needs no YAML dependency.
- Public routes are `/help` and `/help/<lang>/<topicId>`; language is explicit in the
  path, defaults from the app/browser, and switching language keeps the topic. The
  static build is public and contains no board content, names, emails or screenshots with
  real data.
- Markdown is rendered **at build time** with `markdown-it` and `html: false`; raw HTML
  and scripts are not allowed. The dependency is build-time only.
- `scripts/docs-build.mjs` generates typed topic ids, rendered content and a per-language
  search index; `scripts/docs-check.mjs` validates ids, metadata, translation pairs,
  internal links, `HelpLink` references, stale translations and public/private rules.
- The app gets `HelpLink(topicId)` now; the help panel is a later step. UI chrome strings
  stay in `apps/web/src/i18n.tsx`; article text never does.
- Documentation is part of the definition of done for every stage that changes a
  user-visible scenario: the stage adds/updates its topics and passes `pnpm docs:check`.

**Consequences.**

- A feature PR without its help topic is incomplete, the same way a feature without a
  test is. The roadmap and `AGENTS.md` state this rule.
- Content and UI can evolve independently; a topic id never appears as a URL in code.
- The help center works offline because content is bundled/static; no external service.
- Adding a second locale later means adding a file, not a new system.
- The panel, analytics of search terms and private help are explicitly out of v1.

## ADR-082: Product metrics are typed events, collected later

**Status:** accepted (2026-10-27).

**Context.** The product needs product metrics (activation, time to value, regular use,
retention, scenario success, AI quality/cost), but remo is local-first and has no billing.
Sending raw UI events, board content or personal data to a third party would contradict
the product's privacy position. Metrics also must not be mixed with the evidential audit
log: they have a different lifetime, destination and access.

**Decision.**

- One package `packages/metrics` defines the event envelope and the typed event union:
  `event_id`, `name`, `occurred_at`, `org_id`, `actor_id`, `actor_type`
  (`user | agent | visitor`), optional `board_id`, `session_id`, `app_version`,
  `schema_version`, and typed `props`. No board content, names, emails, IP or
  User-Agent; identifiers are UUIDs.
- Emitters exist in web and sync, but share one schema. The default sink is **no-op**.
  When `REMO_METRICS_DATABASE_URL` is set, events go to a **separate PostgreSQL
  database** (`remo_metrics` by default), never to the product database and never to
  the audit tables. `REMO_METRICS=off` disables the sink even when the URL is present.
  A remote collector is a later, separately reviewed step.
- Product metrics never write to the audit log and audit events never feed metrics.
- Definitions:
  - activation: a board with at least three objects and a confirmed `board.saved`,
    reported as `activation.first_value { kind: "solo" }`; team activation (a second
    editor) is a separate event;
  - time to value: from first authenticated session to `activation.first_value`;
  - regular value: an organisation with at least three value days in 28 days, where a
    value day has a save plus an object/connector edit or an applied change set;
  - scenario success: `scenario.started` / `scenario.completed` with
    `scenarioId`, `outcome`, `durationMs`, `failureReason`;
  - AI: `agent.task.finished` with applied/failed/cancelled, cost, actions and
    duration; quality is the applied share plus later user feedback, not an LLM judge.
- Conversion, GRR and NRR are **not computable before billing**. Their event names are
  reserved (`billing.*`) and must not be reported as numbers until a billing source
  exists.
- Help search events carry `lang`, `queryLength` and `resultCount`, not the query text.
- Collection and any destination require an explicit environment flag and a privacy
  review; no metric is sent by default.

**Consequences.**

- Instrumentation can land with each stage without collecting anything yet; enabling a
  collector later is a configuration and contract change, not a rewrite.
- MAU/DAU and cohorts are org/actor based and exclude agents and public-link visitors.
- The product can state honestly which KPIs are measured and which are blocked.

## ADR-083: Board lifecycle: trash, restore and copy share one access rule

**Status:** accepted (2026-10-27)

**Context.** ADR-073 decided the semantics of trash, restore and copy from the F17
evidence, but the product had no board-level command for any of them. B4 in
`spec/product-refinement.md` asks for those paths to exist, and B6 asks the delete
dialog to name the object count and the sharing state. A per-object delete is a
different action: it never moves the board and never touches the link.

**Decision.**

- `DELETE /boards/{id}` moves a claimed board to the trash (`archived_at`), disables
  its public link and bumps `acl_version` in one transaction. `board.delete` is the
  owner-only capability; a co-owner may manage access but not destroy the board.
- The trash is not a second directory: `GET /boards` returns archived boards only to
  the owner and co-owners, marked `archivedAt`; the directory shows them in a separate
  trash section. A trashed board is read-only through `effective()` and every socket
  and link path closes.
- Restore is owner-only. It clears `archived_at`, keeps the link off, and bumps
  `acl_version`. Re-enabling the link is a separate, explicit action.
- Copy (`POST /boards/{id}/duplicate`) requires `board.share` (owner or co-owner),
  copies the Yjs document, the projection and member/team/organisation grants, and
  never copies the link. The copy is a new board owned by the person who copied it; its
  document title is rewritten to the new name so the first open does not resurrect the
  old one.
- The board delete dialog is separate from the object delete dialog. It always names
  the object count and, when the link is on, the consequence for the link. The object
  dialog stays about objects and connectors only.
- Retention is 90 days, shown in the trash row. A purge job and its audit entry are a
  later stage; until then nothing is purged automatically.

**Consequences.**

- "Delete" has one meaning per subject: objects are deleted in place with undo; a board
  moves to the trash and can be restored.
- Restore has one extra step by design; an old URL never becomes live without an
  explicit link decision.
- Copy is not an access-escalation path: a viewer cannot duplicate a board they can
  only read.

## ADR-084: Save state is an acknowledgement, not a local write

**Status:** accepted (2026-10-27)

**Context.** The topbar showed only the WebSocket state: `connecting / connected /
disconnected`. That is not the question a person asks after typing: "is my change
saved?" A connected socket can still have unpersisted updates, and a disconnected tab
can have edits that will sync later. Stage 3 requires one honest status and a bounded
offline queue.

**Decision.**

- One indicator in the topbar: `saved`, `pending` or `offline (N)`. `saved` is set only
  after the server confirms persistence; a local Yjs write never sets it.
- Acknowledgement is a small custom frame on the existing WebSocket, type 10:
  `[10, seq:uint32]`. `seq` is cumulative per tab. The server replies with the highest
  sequence it has **persisted**; one ack covers every earlier edit.
- The ack is sent by the store only after `board_updates` (Postgres) or the room file
  (disk) is written. During a write, new ack requests wait for the next successful
  flush; an ack before the bytes are durable would be a lie.
- On connect the server replies to the client's sync step 1 with its own sync step 1 as
  well. The client then sends its state as sync step 2. Without that step, edits made
  offline would never reach the server: y-websocket's server otherwise only answers
  with its own state.
- Offline edits are the Yjs document itself; no second queue exists. A tab counts local
  updates while disconnected and stops accepting input at `OFFLINE_EDIT_LIMIT = 1000`.
  The indicator shows `offline · input paused` and a notice above the board; a
  reconnected ack clears the block.
- If the server closes the socket with `4403` (access changed) or `4401` (session
  ended), the app refreshes access. The canvas stays, writes are blocked, and the
  person sees "Access changed" / "Session ended".
- After an ack the server emits `board.saved { objectCount }`. With `objectCount >= 3`
  it also emits `activation.first_value { kind: "solo" }`; a partial unique index in
  the metrics database keeps activation once per organisation.

**Consequences.**

- "Saved" has one meaning: the server has the edit. The UI can no longer claim a local
  write is durable.
- Offline work survives a reconnect, but not closing the tab before reconnect; the
  help topic says so.
- The limit is a safety rail, not an offline-first storage promise. IndexedDB is a
  later, separate decision.

## ADR-085: Backup is one plain JSON file; import replaces the board

**Status:** accepted (2026-10-27)

**Context.** ADR-071 fixed the two grants and the scope-first dialog but left the
artefact open. Miro's backup is a ZIP whose `board.json` is plain while `canvas.json` is
encrypted, and there is no import path except its REST API. A bundle split across
several files is harder to verify, harder to hand to someone, and easy to break by
copying only half of it. Import also has to decide what it does to a live board.

**Decision.**

- A backup is **one plain-JSON file**. `manifest` carries format, version, board id and
  title, export time, counts and a `sha256:` checksum over the rest of the document.
  The content is `widgets`, `texts`, `textDeltas`, `kanbans`, `meta` and `assets`.
  `assets` is present and empty in v1: images are not stored in the document yet, and a
  future asset store must extend this field rather than invent a second bundle.
- The checksum is computed over a **canonical** form (object keys sorted) and verified
  **before** the shared document is touched. A wrong format, version, checksum or shape
  is a distinct error with its own message.
- **Import replaces the whole board.** It is one non-undoable transaction, then the
  undo stack is cleared, the selection is dropped and the camera is re-framed. Import
  accepts only the remo format; a foreign JSON file is refused instead of guessed at.
  Import needs both `board.backup` and `board.edit`.
- PNG/PDF are **rendered in the browser** with the same painters as the product, so the
  picture cannot drift from what the person sees. Screen chrome (grid, selection,
  cursors) is never part of it. A scope larger than 16 megapixels is rendered at a lower
  scale instead of failing.
- PDF is **one page wrapping a JPEG**. A dependency-free PNG embedding would need a
  Flate decoder; JPEG is an image XObject as-is. Consequence: text in an exported PDF is
  not selectable or searchable, and the help topic says so.
- Export jobs are **in-memory** records with an audit row at request and completion.
  They are pruned after an hour and die with the process; a retry reuses the job id so
  one click cannot produce two `export.requested` rows.
- A link visitor gets no export: the restriction applies when the link is the **only**
  source of access. A signed-in viewer who also holds a grant keeps `board.export`,
  otherwise opening a link-shared board would silently remove export from every viewer.

**Consequences.**

- A backup can be read, diffed and archived without remo, and a corrupted file fails
  loudly instead of half-loading.
- Restore is destructive by design; the dialog says so and the current board should be
  backed up first.
- Exported PDFs are pictures, not documents; this is a stated limitation, not a bug.

## ADR-086: AI entry is an account with edit rights; a budget is agreed, not defaulted

**Status:** accepted (2026-10-27)

**Context.** ADR-066 made an agent a principal that acts for one person and only inside a
task, with three switches and hard budgets. Two gaps remained visible in the product: an
agent task could be created with no budget, in which case the server quietly supplied
defaults, and the dialog did not say which board content leaves for the model. A public
link also showed the AI button to a signed-in visitor whose only access was the link,
even though there is no account behind that decision for an agent to act for.

**Decision.**

- **AI is entered by an account with `board.edit`.** Two refusals with distinct codes:
  `ACCOUNT_REQUIRED` when the link is the only source of access (sign in or ask for a
  grant), `FORBIDDEN` when the person has an account but only reads. The button is hidden
  for both, and the server checks again: a hidden button is not a permission.
- **A budget is an agreement, not a default.** A task, a schedule or a change set without
  at least one explicit limit is refused with `BUDGET_REQUIRED`. Defaults still exist, but
  only to clamp a budget that was given.
- **The dialog shows the payload.** Before the run it names the task wording and up to
  twenty fragments of the selected objects, 200 characters each — the same rule the
  runner uses. The cards skill states that it runs without a model call.
- **Change sets are visible in the dialog** with status, `done/total`, the error, Stop and
  Resume, because a job that cannot be watched is indistinguishable from a hang.
- **The journal is filtered, not truncated.** Skill and outcome filters are client-side
  over the bounded list; `verify` stays an explicit action and names the broken record.

**Consequences.**

- A person cannot spend money or change a board by accident through a missing field, and
  cannot run an agent "as the link".
- The same refusal codes reach the API, so a script gets a reason it can act on.
- AI remains unavailable without an organisation policy, a board switch and an agent —
  three deliberate stops, not one.

## ADR-087: A configured database is not optional

**Status:** adopted 2026-10-27 (fixing a defect found at stage 6 acceptance)

**Context.** On a cold start the sync service connected to Postgres on the first
attempt, got `ECONNRESET` because the container was still starting, logged
`falling back to disk`, and served the product from local files. Nothing in the UI said
so. Every edit made in that window lived only on disk: the next start with a healthy
database would show the old board, and the work would look lost. This is worse than a
refusal, because it is silent.

**Decision.**

- A configured `DATABASE_URL` is retried for a few seconds (`connectWithRetry`), which
  covers the normal Docker cold start.
- If the database still cannot be reached, the service **exits with a clear error**. It
  does not fall back to disk.
- Falling back to disk remains the mode when **no** database is configured — that is a
  deliberate development mode, chosen before the process starts, not a reaction to an
  error.

**Consequences.**

- A failed start is visible in the terminal and in `pnpm db:check`, and no edit can be
  written to a store that the next start will ignore.
- Migrations take one advisory lock, so several processes starting together (a dev
  server, a test suite, a second instance) queue instead of blocking each other on DDL.
- The schema is **versioned** (`schema_meta`): once the row is current, a starting
  process skips DDL entirely. The lock alone was not enough — `alter table` still
  deadlocked (`40P01`) with live inserts from another test suite, which surfaced as a
  20-second timeout in the vote tests. Reading a row instead of taking table locks is
  what makes parallel suites and a second instance safe.
- Two storage modes remain, but the choice is made by configuration, not by a race.

## ADR-088: Facilitation is a capability; votes and the timer are two different records

**Status:** accepted (2026-10-27)

**Context.** ADR-074 and ADR-075 fixed the product rules: votes are rows with a quota,
the timer is a board object with `ends_at`. Implementing them raised three questions the
earlier records did not answer: who holds the capability, where the published results
come from, and what happens when two sessions overlap.

**Decision.**

- **`board.facilitate`** is granted to `editor`, `co-owner` and `owner`, and to nobody
  below: starting a session, extending or ending it, and controlling the timer are one
  capability. A viewer and a link visitor may vote and watch, not facilitate.
- **One open voting session per board.** A second `POST` is refused with
  `VOTE_SESSION_OPEN`; two live quotas on one board would make "how many votes are
  left" ambiguous both for people and for the tally.
- **The timer is one widget per board, and its phase is derived.** `ends_at`,
  `remaining_ms` and a stored `running | paused` are the record; `expired` is computed
  from `ends_at`, so no client has to write "the time is up" and a stale tab cannot keep
  a finished countdown alive.
- **Publishing is two halves with one owner each.** The server marks the session
  published and returns the aggregate; the board object is written by the client's own
  command layer (`createWidget`), because content writes belong to the document, not to
  an HTTP handler. The audit entry says who published.
- **A visitor's vote identity is a signed cookie** (`remo_visitor`), not a name and not
  the link token: the quota is per browser, the subject is `visitor:<random>`, and the
  server never learns a person. Without `REMO_VISITOR_SECRET` or `REMO_KEK` the secret
  is per process, which resets a visitor's quota on restart — stated, not hidden.
- **A configured database is mandatory** (ADR-087), and a fresh database must migrate:
  the schema's conditional `alter table widgets` now follows `create table`.

**Consequences.**

- Facilitation has one name and one grant; a workshop cannot end up with two timers or
  two open quotas.
- Results on the board are ordinary text objects: selectable, editable, exportable and
  removable like anything else.
- The tally is always an aggregate; no API response contains a subject id, including
  the caller's own (only the objects they voted for).

## ADR-089: One verification command, and the database is never skipped in CI

**Status:** accepted (2026-10-27)

**Context.** Stage acceptance was manual: 10–18 steps per stage, run by hand, with the
result recorded in a conversation. Three defects in this very session showed the cost of
that: a silent fallback from Postgres to disk, a schema that failed on a fresh volume,
and a test suite that intermittently stalled for 51 seconds because several processes
migrated at once. Each was invisible in a green `pnpm test` without a database.

**Decision.**

- **`pnpm verify`** is the single answer to "can this be shipped": database preflight,
  typecheck, all tests **including DB suites**, build, docs and design-system checks. It
  fails on the first broken step and prints a summary with durations.
- **`pnpm verify:fast`** skips the database preflight for the inner loop, and says so in
  its output; it is never the acceptance gate.
- **CI runs `pnpm verify` against a fresh Postgres service.** A skipped DB suite is a
  failure, not a pass: the difference between "green" and "green without half the
  evidence" is the whole point.
- **The fresh database is part of the test**, not an environment accident: a schema test
  asserts that no `alter table X` precedes `create table X`, and CI starts from an empty
  database on every run.
- `TESTING.md` keeps the manual steps, but every automated counterpart is named next to
  them; a stage is not accepted on a command that skips the store.

**Consequences.**

- Acceptance stops being a memory exercise; a regression in the store or in a migration
  fails the same command a developer runs locally.
- `pnpm test` remains for the fast loop, deliberately weaker than `verify`.
- The gate costs a few minutes per run and saves the 51-second mystery, the lost disk
  writes and the empty-volume breakage.

## ADR-090: Browser acceptance is a second test suite, not a demo

**Status:** accepted (2026-10-27)

**Context.** Stages 1, 4, 5 and 6 ended with manual tables: 10–18 steps each, run by a
person, with the result living in a chat. That is how a broken PNG export, a missing
permission or a vanished follow pill would reach the user. Unit tests cannot see a
button that disappeared; the store tests cannot see a dialog that never opened.

**Decision.**

- **Playwright is a dev dependency**, and `e2e/` holds the browser acceptance suite. The
  rule for adding it is the same as for any dependency: it replaces a manual mechanism
  that was already part of acceptance, not a new product feature.
- **`pnpm verify --e2e`** is the full gate: database, typecheck, all tests, browser
  scenarios, build, docs, design system. `pnpm verify` stays the faster gate without the
  browser; CI runs the full one.
- **The e2e stack is disposable and isolated**: its own database (`remo_e2e`, created
  before the service starts), sync on `:1235`, a controllable proxy on `:1237`, Vite on
  `:5175`, one worker. No dev server, database or port of the person is touched.
- **No test hooks in product code.** The one condition the browser cannot fake locally —
  losing a WebSocket to localhost, because Chromium's offline mode does not affect
  loopback — is produced by a harness proxy that can be paused and resumed over HTTP.
- **Scenarios assert through the UI, not through internal state**: a real download for
  PNG, a confirmation and notice for restore, visible save state for offline, the
  follower pill and its disappearance for follow.
- **Artifacts are evidence, not repository content**: traces, screenshots and video are
  kept on failure under `test-results/` and ignored by git.

**Consequences.**

- A stage's critical path is one command and about twenty seconds; manual acceptance is
  reduced to visual and taste judgments (Q2 adds those).
- The suite is deliberately serial and stateful: parallel workers would turn product
  races into harness races, and the suite is small enough that speed is not the problem.
- E2E does not replace unit or store tests: it proves that the assembled product works,
  not that a function is correct. Both stay.

## ADR-091: Visual evidence is committed; the automated gate is platform-independent

**Status:** accepted (2026-10-27)

**Context.** Q2 asked for PNG baselines and a comparison in CI. A literal pixel diff
between macOS and Linux fails on font rasterization alone: the same DOM produces
different antialiasing, so a moved button and a different font hinting look identical to
the comparator. Generating Linux baselines requires running the browser inside the
Playwright container, which the repository does not have yet, and pretending otherwise
would produce a gate that is red for reasons unrelated to the product.

**Decision.**

- **Five PNG baselines live in `spec/baselines/`** (three connector routings on one
  canvas, the board, the export dialog, the timer and the vote panel). They are the
  artefact a person reviews; `pnpm baselines` regenerates them.
- **The automated gate is platform-independent and semantic**: connector pixels are
  sampled where a straight line, an elbow and a curve must differ; every screen must fit
  the 1440×900 design target without horizontal overflow; axe runs on the board and the
  dialogs; the painter runs inside a frame budget.
- **A pixel diff is deliberately not the gate yet.** When a Linux baseline job exists
  (same Playwright image locally and in CI), `toHaveScreenshot` can be added on top;
  until then a red diff would mean "another platform", not "a regression".
- **Accessibility fails on serious and critical only.** Cosmetic findings are recorded,
  not fatal; a control without a name or unreadable text is.
- **The topbar collapses the words of Timer, Settings and Panel below 1560 px**, keeping
  the icon and the tooltip. At 1440 the bar overflowed by 62 px, which the viewport check
  found; the product targets 1440×900 and a horizontal scrollbar is a defect.

**Consequences.**

- A visual regression in geometry, visibility, names or performance fails the suite; a
  change in pixels that a person would notice is caught by reviewing the committed PNGs.
- The suite stays green on any OS, which is why it can run on every push.
- The path to full pixel comparison is written down instead of being implied.

## ADR-092: A command is the only way an integration writes

**Status:** accepted (2026-10-27)

**Context.** The interactive editor writes through Yjs because offline work is part of the
product (ADR-084). An integration or an automation has no tab, no local document and no
offline queue: it needs one named operation, a permission check, a durable answer and a
safe retry. Change sets already do this for two bulk skills, but they are not a general
API and their connector writer is a second implementation of the same rules.

**Decision.**

- **A command registry** (`apps/sync/commands.mjs`) holds name, required capabilities,
  input validation and the one Yjs transaction that applies the change. Six commands
  ship first: `board.item.create`, `board.item.update`, `board.item.delete`,
  `board.text.set`, `board.connector.create`, `board.connector.update`.
- **`POST /boards/:id/commands`** is the HTTP surface. It requires an account with
  `board.edit`; a link visitor gets `ACCOUNT_REQUIRED`, a viewer `FORBIDDEN`.
- **An `Idempotency-Key` is mandatory.** The key is recorded with the result; a retry
  returns the same object, and the created id is derived from board + actor + command +
  key, so even a lost response cannot produce a second object.
- **`ifVersion` makes a stale write explicit.** The version is a hash of the Yjs state
  vector; a mismatch is `409 STALE` instead of silently overwriting a person's edit.
- **A 200 means durable.** The route waits for the room's update log to flush and answers
  `503 NOT_PERSISTED` otherwise; it does not claim a save it cannot prove (ADR-084).
- **Commands are serialised per board** inside the process: Yjs merges, but a stale check
  needs a queue. Horizontal scaling would need a shared queue, which v1 does not pretend
  to have.
- **Audit is part of the command**, not of a caller: `board.command` with the object id
  and version, `board.command.denied` with the reason. Content is never in the audit.
- **The interactive UI stays on Yjs.** Making every keystroke a server command would
  destroy offline editing and add a round trip to a drag. The command layer is for
  writes that originate outside the person's open tab; the first product use is
  publishing voting results, which is one audited, idempotent write.
- **Change sets write through the registry.** The agent/MCP path still owns the plan,
  chunking, progress and resume, but connector creation and routing/waypoint changes call
  `board.connector.create`/`board.connector.update`; the old second writer is gone. The
  error codes a change set promises (`connector_self_loop`, `CONNECTOR_EXISTS`) are a
  translation of the command's codes, so the API contract did not move.

**Consequences.**

- An integration can write safely today: permissions, schema, idempotency, staleness,
  durability and audit are one path, and every refusal names its reason.
- Two write paths remain by design — interactive Yjs and server commands — and the rule
  between them is "does the writer have an open tab with an offline queue?".
- The command set is deliberately small; adding one is a registry entry, not a new route.
- One rule now decides whether a line is allowed, whether the writer is a person, an
  integration or an agent.

## ADR-093: One file, one reason to change — and a ratchet that keeps it

**Status:** accepted (2026-10-27)

**Context.** `postgres.mjs` had grown to 3 214 lines mixing six domains: rooms and
projection, identity, boards and grants, agents, provider keys, change sets, commands and
votes. Every change paid a navigation tax, and a mistake at a boundary (a method moved,
an import forgotten) was invisible until a test failed. Q4 named three modules; the
first line-count measurement found **seven** above the 800-line budget: `App.tsx` 2015,
`i18n.tsx` 2067, `useGestures.ts` 1306, `BoardCanvas.tsx` 1222, `agent-api.mjs` 1712,
`iam-api.mjs` 1239, `server.mjs` 1046.

**Decision.**

- **The store is composed, not one class body.** `PostgresStore` keeps its lifecycle
  (`connect`, `migrate`, `health`, `close`) and the two room hooks; its other methods live
  in `apps/sync/pg/*` as plain objects mixed into the prototype. The public API is
  unchanged, so no caller, test or route moved. A split that renames everything at once
  is a rewrite; this is a move.
- **One module owns one reason to change**: `rooms`, `boards`, `iam-users`, `iam-boards`,
  `agents`, `ai`, `change-sets`, `commands`, `votes`.
- **A size ratchet** (`pnpm size:check`, part of `pnpm verify`) fails on any source file
  over 800 lines. Files still waiting for their split carry their **current** ceiling in
  the allowlist: the number can go down, never up. The list shrinks as files are split:
  `i18n.tsx` (2 067) became six domain tables in Q4.2 and left the list; the remaining
  names are the Q4.2/Q4.3 work.
- **No behavior change and no new tests for behavior**: the existing 594 tests and 13
  browser scenarios are the proof that the move preserved semantics.

**Consequences.**

- `postgres.mjs` is 205 lines; the largest `pg/*` module is 552. The seven remaining
  files are explicit debt with a hard ceiling, not an unmeasured habit.
- A future feature adds a method to the module that owns its reason, and the gate notices
  when a file starts absorbing another.
- The mixin is deliberately low-tech: `Object.assign` on the prototype keeps `this.pool`
  and stack traces intact. A repository-per-domain rewrite can follow when the API
  changes for another reason.

**Q4 closed (27.10.2026).** All seven files are split; the allowlist is empty and the
800-line limit applies to every one of the 276 source files. Final sizes: `App.tsx` 797,
`BoardCanvas.tsx` 751, `useGestures.ts` 43 (plus `gestureEnv.ts` 472 and four phase
modules), `i18n.tsx` 234 (six tables), `agent-api.mjs` 79 + 7 modules, `iam-api.mjs` 86 +
`iam-http.mjs` + 5 modules, `server.mjs` 427 + 6 `sync-*.mjs` modules, `postgres.mjs` 205 +
9 modules. The 594 tests and 17 browser scenarios were never edited — the move is the
proof.

## ADR-094: Domain events come from the command layer, through an outbox

**Status:** accepted (2026-10-27)

**Context.** Q5 opens the product to integrations and automations, and both need to learn
*what happened* without polling the whole board. Two sources were on the table.

Hooking Yjs updates is the obvious one and it is wrong: a Yjs update is a byte delta, not
a fact — it carries no actor, no intent, no before/after, and it arrives from every peer
including somebody dragging a note in their own tab. An event built on top of it would be
a description of storage, not of the domain, and it could not be written transactionally
with the database that has to remember it.

**Decision.**

- **A command declares the events it produces**, the same way it already declares its
  capabilities, its validation and its transaction: a `events(result, ctx)` function next
  to `apply`. The registry stays the one place where a write to a board is described, so
  a new command cannot ship without its event being obvious.
- **The outbox row is written in the same transaction as the idempotency row.** A retry
  with the same `Idempotency-Key` writes neither twice; an event exists if and only if the
  command it describes was recorded. Storage is `event_outbox` (ADR-089 for the schema
  version), unique on `(command_run_id, type)`.
- **The envelope carries ids and counts, never board content.** `type`, `board_id`,
  `org_id`, `actor_id`, `actor_type`, `subject`, `payload`. A consumer that needs the text
  reads it through the API with its own rights (ADR-069); the default event must be safe to
  hand to a third party.
- **Delivery is a drain, not a push from the request.** A worker selects unpublished rows
  with `for update skip locked`, hands them to the consumers, then marks them published.
  Q5.1 ships the drain (`sync-events.mjs`) as the proof that the queue is ordered and
  drainable; Q5.2 adds the signed webhook as its first real consumer, reusing the same
  drain.
- **Disk mode has no outbox.** `store.recordEvents` absent means the command route behaves
  exactly as before, the same way it already does without `recordCommandRun`.

**Consequences.**

- Exactly-once relative to the command: no event without a recorded command, no duplicate
  on replay. Delivery itself is at-least-once, so a consumer must be idempotent on the
  event `id` — that is stated for the consumer rather than faked with a distributed lock.
- The command transaction grows by one insert. That is the price of the guarantee, and it
  is paid inside the transaction the route already waits for.
- Order per board is insertion order of `occurred_at`, which is enough for the automation
  scenarios in `spec/miniapps.md`; a global total order is explicitly not promised.
- **Known gap, recorded rather than hidden:** today only the HTTP command route writes the
  outbox. A change set (the agent path) calls `runCommand` in-process, so agent writes emit
  no events yet. Closing it means moving the `recordCommandRun` call into the path both
  share, and it belongs with the webhook (Q5.2), where the missing events would first be
  noticed for real.

*Correction (ADR-095):* the webhook did not close this, and should not have been expected
to. Cards are written by `cards.mjs` and connectors by `board.connector.create`, neither of
which declares an event; making agent activity observable is its own item, Q5.4.

## ADR-095: One signed webhook per organisation, delivered at-least-once with a dead-letter queue

**Status:** accepted (2026-10-27)

**Context.** Q5.1 left the outbox with a drain but no consumer. The first real consumer has
to be trustworthy enough that an integrator can act on it without asking the board: proof
that the payload came from us, proof that it is not a replay, a retry policy that survives
our restart, and a way to see and re-send what failed.

**Decision.**

- **One endpoint per organisation.** `org_webhooks` has `unique (org_id)`: the product
  sells "an integration per workspace", not a fan-out bus, and one row makes "which
  consumer gets this" a property of the tenant rather than of the event. Fan-out, if it is
  ever needed, is the consumer's job.
- **The signing secret is generated by us and shown once.** `whsec_…` on create and on
  rotate, stored in the same envelope as provider keys (own DEK wrapped by the KEK, no
  plaintext column). It is never returned again, and `GET` answers with a
  fingerprint so an operator can tell two secrets apart.
- **The signature covers the timestamp and the exact bytes:**
  `X-Remo-Signature: t=<unix>,v1=<hex hmac_sha256(secret, "<t>." + body)>`. A consumer
  rejects a timestamp older than five minutes, which is what makes a captured request
  useless. The event id travels in `X-Remo-Event`, so the consumer dedupes on it — delivery
  is at-least-once and the protocol says so.
- **Retries are ours; the schedule is explicit.** A failed delivery bumps `attempts`,
  stores `last_error`, sets `next_attempt_at` from a fixed ladder (10 s, 30 s, 2 min,
  10 min, 30 min, 1 h, 3 h) and after the eighth failure sets `dead_at`. The drain only
  takes rows that are due, so a broken endpoint does not spin.
- **The dead-letter queue is a column, not a folder.** Dead rows stay queryable, are shown
  in the deliveries view, and are re-sent by an explicit `POST …/webhook/replay`
  (`{eventIds?}`, otherwise everything dead for the org). Replay resets
  `published_at`/`dead_at`/`attempts` and is audited.
- **No endpoint means no recipient.** With the feature off, events are marked published
  without being sent — otherwise the outbox would grow forever for every tenant that never
  configured one. This is stated in the docs rather than left implicit.
- **Admin only, and validated like any outbound URL.** The endpoint must be public HTTPS
  (`assertSafeBaseUrl` + `assertPublicDns`, the same check as provider keys), redirects are
  refused at call time, and every change is audited.

**Consequences.**

- A consumer's outage costs us a bounded number of retries and leaves evidence in
  `event_outbox`, instead of silently dropping events during the outage.
- Delivery holds the row lock for one HTTP call (5 s timeout, batch of 20). That is
  acceptable for a first-party endpoint; a high-volume fan-out would need a lease column
  instead of `for update`.
- The protocol is documented in `spec/webhooks.md` so an integrator can verify a signature
  without reading the server.
- **The agent boundary is stated precisely, not papered over:** a change set writes cards
  through `cards.mjs` and connectors through `board.connector.create`, and neither declares
  a domain event today, so agent activity is not yet observable. Making it observable is
  its own item (Q5.4), not a claim that the webhook already covers it.

## ADR-096: An integration token is its owner's access, narrowed by scopes

**Status:** accepted (2026-10-28)

**Context.** Q5.2 gives integrations something to hear. Q5.3 has to let them act without a
browser session, and the product has exactly one model for "who may do what": the board is
the unit of authorization, and capabilities come from the viewer's role on that board
(ADR-061/062). A second permission system for tokens would be a second mechanism for the
same job — the thing this repository refuses by rule.

**Decision.**

- **A token is a person's access, narrowed.** `integration_tokens` carries `org_id`,
  `owner_id` (the admin who created it), `scopes`, `expires_at`, `revoked_at`, and a
  SHA-256 `token_hash`; the secret is `remo_it_…` and shown once. Every request resolves
  the token to its owner and asks `accessForBoard` for *that person's* current access. The
  token never grants anything the owner cannot do, and losing board access kills the token's
  power on the next request without anyone remembering to revoke it.
- **Scopes are the capability names that already exist.** `board.read` and `board.edit`
  are checked against the same strings the board access returns: the effective permission
  is the intersection `owner's capabilities ∩ token scopes`. A token with `board.edit` but
  an owner who is a viewer is a viewer; a token with `board.read` on a board the owner can
  edit is a reader.
- **Bearer only, and only where a session is not.** `Authorization: Bearer remo_it_…` is
  accepted on the read API and on `POST /boards/:id/commands`. A cookie is never required
  alongside it and is never accepted on the agent routes; agent tokens (ADR-066) stay a
  separate principal because an agent is owned by a person but acts under its own policy.
- **The audit names the token, not the person.** A command run by a token records
  `actor_type = 'integration'` and the token id, so "who did this" answers with the
  integration and its owner is one join away. Idempotency keys are scoped to the token for
  the same reason: two integrations must not replay each other's commands.
- **Expiry is mandatory, revocation is immediate.** Default 90 days, maximum one year;
  revocation sets `revoked_at` and the next request answers `401 TOKEN_REVOKED`. There is no
  "never expires" flag: a leaked token with no end date is a permanent hole.
- **Admin-only management.** `POST/GET /orgs/:id/integration-tokens` and
  `DELETE /orgs/:id/integration-tokens/:tokenId` require `org_admin`; create and revoke are
  audited (`integration.token.created`, `integration.token.revoked`).

**Consequences.**

- One permission system: a bug in board access is a bug for tokens too, and fixing board
  access fixes both. The cost is that a token cannot be broader than its creator — an
  org-wide automation needs an admin's token, which is the honest authority it needs.
- A token cannot read a board its owner cannot read, even with `board.read`: the scope
  narrows, it never widens.
- Scopes are coarse (`board.read`, `board.edit`) because the command registry's
  capabilities are coarse. When a command grows a finer capability, both the registry and
  the scope list change in one place — the registry stays the source of truth.

## ADR-097: An agent's writes are domain events too, keyed so a resume cannot duplicate them

**Status:** accepted (2026-10-28)

**Context.** ADR-095 recorded the boundary honestly: a change set writes cards through
`cards.mjs` and connectors through `board.connector.create`, and neither declared a domain
event, so a webhook consumer saw what people and integrations did and nothing an agent did.
That is backwards for the feature Q5 exists for — an automation is more likely to care about
an agent's output than about a person dragging a note.

**Decision.**

- **Connector operations become command events.** `board.connector.create` and
  `board.connector.update` declare `board.connector.created` and `board.connector.updated`
  next to their transaction, exactly like `board.item.create`. Every path that uses the
  registry emits them — the HTTP command route, a change set, MCP — so the change set needs
  no special case for them.
- **Cards are not a command, so the change set speaks for them.** `create_cards` is a bulk
  conversion with a plan, a budget and chunked progress; wrapping it in a command would
  duplicate the planning. The change set emits `board.item.created` with
  `payload.objectType = "card"` for each card it actually created. One vocabulary:
  `board.item.created` means an object appeared, whoever made it.
- **Events are written per chunk, then progress is saved.** `executeChangeSet` gains an
  `onEvents(batch)` callback called after a chunk is applied and before `onProgress`. The
  runner records the batch through `store.recordEvents`, which is a plain multi-row insert,
  not the command transaction.
- **Each event carries a `dedupe_key`, unique per board.** The format is
  `change-set:<changeSetId>:<operationIndex>:<kind>:<objectId>`. A resumed change set that
  re-applies a chunk (crash between the document write and the saved progress) hits
  `on conflict do nothing`; a webhook consumer therefore never sees the same agent action
  twice. This is at-least-once emission with a key, not a transaction spanning Yjs and
  Postgres — that transaction does not exist and pretending it does would be a lie.
- **The actor is the agent.** `actor_type = 'agent'`, `actor_id` = the agent id. The person
  who asked lives on the task row; the event answers "what changed", not "who is to blame".
- **Still not events:** updates and deletes of existing objects and text edits, on any path.
  Recorded here so the next reader does not assume `board.*.updated` exists.

**Consequences.**

- A webhook consumer now sees agent activity in the same envelope, with no new event types
  to learn for cards.
- The outbox insert uses `on conflict do nothing` without a target, so both dedupe shapes
  (command run id and change-set key) are covered by one statement.
- The event is written after the Yjs mutation; a process that dies in between loses that
  batch, which is the same window the agent-action journal already has. Closing it means an
  outbox row inside the journal's transaction, and that is worthwhile only when the journal
  itself becomes transactional.

## ADR-098: A first-party app is a manifest in the registry, and the host renders its panel

**Status:** accepted (2026-10-28)

**Context.** Q6 is the last item of the quality roadmap and the first deliberate extension
point. `spec/miniapps.md` sets the direction: declarative UI first, no foreign code in the
product's origin, no iframe, no marketplace. The question was where "declarative" is
enforced — in the client, by rendering whatever the server sends, or in the server, by only
ever sending a schema the server itself wrote.

**Decision.**

- **The registry is the allowlist.** `first-party-apps.mjs` holds the manifests; an
  organisation installs one by **id**, and the server copies the *registry* manifest into
  `org_apps`. A client cannot send a schema, a label or an action — it can only name an app
  that already exists in the build. That is what makes "no foreign code" a property of the
  system rather than a promise.
- **The panel vocabulary is closed and typed:** `panel`, `text`, `button`, `field`. The host
  draws them with design-system components, so accessibility and tokens come for free. An
  unknown node type is a manifest bug, caught by a unit test over the registry, not a
  runtime surprise.
- **Every visible string is an i18n key, never a literal.** A manifest carries
  `titleKey`/`labelKey`/`key`, and the host interpolates its own values
  (`apps.hello.greeting` with `{username}`). A literal string in a manifest fails the test.
  This is how RU/EN and the "no labels in components" rule survive an extension point.
- **Lifecycle:** install (`POST`), disable/enable (`PATCH`), uninstall (`DELETE`), all
  `org_admin` and audited (`app.installed`, `app.enabled`, `app.disabled`, `app.removed`).
  A disabled or absent app is not listed and its action answers `404` — the kill switch
  removes the whole surface, not just the button.
- **`app.hello` is an app action, not a board command.** It does not change the document,
  and the command registry's contract is "validate → apply in one Yjs transaction → event";
  a no-op command would have made that contract dishonest. The action is declared in the
  manifest and served by `POST /orgs/:id/apps/:appId/invoke`, which requires `board.read`
  on the named board for the caller (session or integration token), audits `app.invoked`
  and emits `app.invoked` to the outbox, so an integration can react to an app being used.
- **The result is text the host can render, not HTML.** `app.hello` returns an i18n key
  plus parameters; the host interpolates and escapes as usual.

**Consequences.**

- Adding an app costs a manifest, its i18n keys and — only if a new node type is truly
  needed — a renderer case in the host. There is no path for a client to introduce UI.
- The panel cannot leak board content: the greeting interpolates the viewer's own name, and
  the event carries ids, not text.
- Q6 deliberately excludes a catalog, install-time consent screens beyond the admin action,
  third-party code, iframes and billing. When those arrive, they arrive as their own ADR.

## ADR-099: The product guide is a static portal built from the repository, not a wiki

**Status:** accepted (2026-10-28)

**Context.** The product now has one user-facing surface (in-app help, 18 short topics),
one normative layer (`spec/`) and one decision log (`ADR.md`). Neither explains the
product to a technical reader who wants the model, the tasks and the exact rules in one
place. A separate docs product or a hosted wiki would drift the day it was created.

**Decision.**

- **The guide is content in the repository.** `guide/` holds the pages; `pnpm guide:build`
  renders them into `docs-site/`; the existing nginx serves that directory under `/guide/`.
  No runtime, no container, no second deployable: documentation ships with the version it
  describes.
- **One mechanism, two outputs.** `scripts/docs-core.mjs` holds the rules both collections
  share: RU is the source, EN is a required translation tracked by a content hash, raw
  HTML is disabled, links and headings are validated. `docs-build.mjs` writes the in-app
  bundle, `guide-build.mjs` writes the portal. A second Markdown pipeline would have been
  a second place for the same rules to rot.
- **The guide is a graph, and the graph is checked.** Every page must be reachable from
  `overview/index` by following links; every capability row must point at pages that
  exist; every in-app help topic must have a guide page. A page without a place fails the
  gate, so the documentation cannot quietly become a pile.
- **The guide describes behaviour, never implementation.** It may not link to `spec/` or
  `ADR.md` and may not name packages or functions. Maintainer traceability lives in
  `guide/trace.json`, is validated against the code and the ADR log, and is never rendered.
- **Text is reviewed before it ships.** `guide/style.md` is the standard and the
  acceptance checklist; a page is done when a fresh reader has gone through it and the
  findings are closed. Translation is a separate pass, not a copy of the Russian.
- **Publishing is a build step, not a project.** A significant release updates the guide
  pages it invalidates and the changelog; there is no separate "docs release" that can
  fall behind.

**Consequences.**

- A broken cross-link, a stale translation or an orphan page fails `pnpm verify`, which is
  the same gate that protects the product.
- The portal has no search server and no database: a generated `search.json` filters in the
  browser, which is enough for a corpus of dozens of pages and keeps the deploy trivial.
- The guide cannot drift into a PRD: the rules forbid requirements language and internal
  links, and the trace file carries the mapping maintainers need instead.

## ADR-100: Creating a board is a capability of a member, not a side effect of a template

**Status:** accepted (2026-10-28)

**Context.** `POST /orgs/:id/boards` has existed since IAM P1: it creates a board with an
owner, audits `board.create` and emits `board.created`. The web client never calls it. The
only "new board" path is adding one of four templates to the board that is already open,
so a person who wants a second board has to know a URL. The route also accepts any active
org membership, which includes a guest — and ADR-063 says a guest does not create boards.

**Decision.**

- **`board.create` is an organisation-level capability.** It belongs to an active
  `org_memberships.relation = member`; a guest, a suspended member and a link visitor do
  not have it. The route checks it before it reads the body, so a forbidden caller learns
  nothing about teams.
- **The UI has one entry point:** "Новая доска" in the board list opens a dialog
  (title → team → empty or one of the four templates). Creation calls the existing route
  and then opens the new room; a template is applied to the new document, not to the
  current one. There is no second "create" path in the top bar.
- **The template choice is content, not a new board type.** A board created from a
  template has the same schema as an empty one; the template only seeds widgets and a
  title. That keeps one board model and one import path.
- **A refusal is a sentence, not a disabled control:** a guest sees why they cannot create
  a board and what to ask for. The server answers `403 BOARD_CREATE_FORBIDDEN` with the
  same reason.

**Consequences.**

- The capability is checked on the server, so hiding the button is a convenience, not the
  rule.
- Creating a board is one transaction: board row, owner grant, audit, metric. A failure
  after the row would leave an ownerless board, so the store keeps it in one call.
- An organisation that later wants to restrict creation gets a policy row, not a second
  route; the capability function is the place to add it.

## ADR-101: A group can have a name without becoming a container

**Status:** accepted (2026-10-28)

**Context.** ADR-022 made a group membership (`Widget.groupId`), not an object, because a
container would have to answer geometry questions the document could disagree about.
Brainstorming needs the one thing membership cannot express: a cluster name ("Onboarding",
"Pricing"). Putting the name on every member duplicates it and lets the copies disagree.
Reviving a group object would undo ADR-022.

**Decision.**

- **A name is a board-level record keyed by group id**, not a field on members and not a
  widget: `groupNames: Y.Map<string>` (groupId → name). The group still has no box, no
  clipping and no nesting.
- **The name is a label, not geometry.** A named group draws a small label at the top-left
  of its union box; an unnamed group draws nothing. The label is selection-independent, so
  a cluster reads as a cluster without selecting it.
- **Names survive adding members.** When a selection contains exactly one existing group
  plus ungrouped objects, `groupWidgets` reuses that group's id instead of minting a new
  one, so the name stays. A merge of two named groups mints a new id and drops both names —
  there is no honest way to choose one of two names, and keeping both would be a second
  state.
- **Dissolving the group deletes the name.** Ungroup and deletion of any member already
  dissolve the group (ADR-022); a name without a group would be an orphan record.
- **The name is content:** `board.edit` writes it, undo covers it, a backup carries it.
  Limit: 64 characters, trimmed; empty means "no name".

**Consequences.**

- Existing boards gain nothing until someone names a group; no migration.
- The inspector shows the name when exactly one whole group is selected; the label is the
  always-visible half, the inspector is the edit half.
- Renaming is one map write, so two people renaming the same group resolve as one
  last-writer-wins value — the same rule as a board title, and honest for a label.

## ADR-102: Tags are a board vocabulary with stable ids

**Status:** accepted (2026-10-28)

**Context.** Tags are the cheapest way to see themes across cards and notes, and the first
half of the research-synthesis case (UC-07). A free-text tag on every object would create
"pricing", "Pricing" and "pricing " as three tags, and renaming one would require touching
every object that happened to carry the old string.

**Decision.**

- **A tag is a board-level record:** `tags: Y.Map<Tag>`, `Tag = {id, name, color}`. A
  widget carries `tagIds: string[]`, never the tag's text. Renaming changes one record;
  every object follows.
- **Colours are palette keys, not hex.** The picker offers a fixed set
  (`blue`, `green`, `yellow`, `orange`, `red`, `purple`, `pink`, `gray`) resolved through
  the design tokens, so a tag reads in light and dark and cannot introduce a literal
  colour into a component.
- **Limits:** 50 tags per board, 10 per object, name 1…32 characters after trimming.
  Duplicate names are refused with a message that points at the existing tag instead of
  silently creating a twin.
- **Deleting a tag removes it from every object in one transaction.** Undo restores both
  the record and the assignments. There is no "merge tags" command in v1: merging is
  rename plus delete, which is already two understandable steps.
- **Tags apply to cards and sticky notes in v1.** Frames are containers and connectors are
  relations; tagging them would create a second way to say what the object already says.
- **Filtering is a view state, not a document field.** The board panel can focus a tag;
  the state is local to the viewer, is not synced and is not part of undo. A saved view is
  a later feature, not a hidden tag property.

**Consequences.**

- A tag survives export/import by id and name; the backup carries the `tags` map.
- An object can point at a deleted tag only through a bug: deletion and assignment share
  one document transaction.
- The change-set schema validates `tagIds` as known ids, so an agent cannot invent a tag
  vocabulary in a card operation.

## ADR-103: An object link is one field with two targets; an internal link is a board deep link

**Status:** accepted (2026-10-28)

**Context.** People need to attach a source to a sticky, a spec to a frame, and a pointer
from one object to another object on the same board. Miro's object menu has `Link to` and
`Copy link`; the first is a hyperlink, the second is a board URL. Two features, one user
job: "take me to the thing this object is about".

**Decision.**

- **One field, two targets:**
  `Widget.link?: { kind: "url"; url: string } | { kind: "widget"; widgetId: string }`.
  A widget link is the same board deep link the search already uses
  (`?room=<board>&select=<widget>`), not a second sharing mechanism.
- **A link is content, not access.** Opening an internal link still runs the normal access
  check; a link never grants `board.read`. Copying a link is available to anyone who can
  read the object, and it is not a secret.
- **External URLs are validated on the client and on the server:** `http`, `https` and
  `mailto` only; no credentials, no control characters, maximum 2048 characters.
  `javascript:`, `data:` and `file:` are refused with a reason. An external link opens in a
  new tab with `noopener noreferrer`; remo does not fetch, embed or preview it in v1, so a
  pasted URL cannot make the server request an internal address.
- **The two kinds are distinguishable in the model and in the UI.** An external link shows
  a chain badge; an internal link shows the target's type/icon and "открыть в доске".
  A missing target is a state ("объект удалён"), not an empty board.
- **Text hyperlinks are deferred.** Rich text currently carries bold/italic/underline/
  strike; adding a link mark is a second representation of the same target and belongs
  with the text model, not with this field. When it arrives it uses the same URL validator.
- **Backup v2 carries `link` inside the widget record; import v1 has no links.**

**Consequences.**

- `Copy link` on an object is exactly the URL a person can paste into a chat; it does not
  create a token, a grant or a second link record.
- A link to a widget on another board is not a `widget` link in v1 (the target id alone is
  ambiguous); the external URL form is the way to point at another board, and it is
  honest about being external.
- If a target is deleted, the link remains as text and shows the broken state until the
  author removes or repoints it; deleting the target does not silently rewrite other
  objects.

### Amendment 28.10.2026 — where the URL is validated

`setWidgetLink` validates the URL in the document write: `safeExternalUrl` allows only
`http`, `https` and `mailto`, refuses credentials and control characters, and caps the
length. v1 has no `set_link` command on the HTTP command surface, so an integration
cannot create an invalid link through the API. A raw Yjs client with `board.edit` can
still write any value, exactly like the lock boundary (ADR-107); the UI and the document
reject unsafe URLs, but the server does not rewrite them. When a link command is added,
it must call the same validator.


## ADR-104: Comments and reactions are a server-side social layer, not document state

**Status:** accepted (2026-10-28)

**Context.** There are no comments and no reactions. The obvious cheap move is to put them
in the Yjs document, where they would sync and work offline for free. That move breaks the
one authorization rule the product has: the board is the unit of authorization, and a Yjs
update is not per-object (ADR-062). A `commenter` must be able to write a comment without
being able to write the board. Adding a second Yjs room with its own write rule would
duplicate the document lifecycle, offline queue and backup for a feature that is
inherently social. Votes already chose the opposite path for the same reason: rows, not
document state (ADR-074).

**Decision.**

- **Comments and reactions are PostgreSQL records with their own API.** They are read by
  anyone with `board.read` who is signed in; written with `board.comment`; moderated with
  `board.manage`. A link visitor does not see them: a public link is a viewing grant, not
  an invitation to an internal discussion.
- **The document stays the only place for board content.** Comments do not enter
  `BoardDocument`, undo, the Yjs room or the command registry. A comment cannot be undone
  with ⌘Z, and that is correct: it is a message, not an edit.
- **Live updates reuse the existing socket.** The server broadcasts a `comments.changed`
  nudge (message type 11, outside the Yjs range) with ids only; clients refetch. While the
  discussion panel is open, a 30-second poll is the fallback. There is no second realtime
  channel and no comment payload in the socket.
- **Offline is honest.** A comment draft is kept locally, but sending requires a
  connection; the UI says so and does not queue a message that could arrive hours later.
  Reactions are online-only for the same reason.
- **`commenter` stops being an alias of `viewer`.** `board.comment` is added to the role
  table for `commenter`, `editor`, `coowner` and `owner`; `viewer` reads comments only.
  ADR-063's footnote is superseded by this ADR, not rewritten.
- **Reactions are records, not a counter:** `(board, object, subject, emoji)` is unique, so
  two simultaneous clicks produce two rows and a count of two; toggling deletes the row.
  The emoji set is closed (12 common reactions) so rendering is one font path, not an
  image pipeline.
- **Backup v2 carries comments and reactions** in the same plain-JSON bundle. PNG/PDF and
  CSV do not: a picture of a board is not a discussion export.
- **Audit without content:** `comment.created`, `comment.resolved`, `comment.deleted`,
  `reaction.added`, `reaction.removed` carry ids and counts, never the body.

**Consequences.**

- Comments do not work on a board that has never been claimed and has no database; the
  unclaimed-room mode stays read/write for the document only. The panel says so.
- The social layer can grow notifications and mentions without touching the document
  model.
- A backup now has two sources (Yjs state and social rows); the export route builds both in
  one request, and the checksum covers the whole bundle.
- Deleting a board deletes its threads and reactions by `on delete cascade`; trashing a
  board hides them with the board and restore brings them back.

### Amendment 28.10.2026 — reactions are live, not records

The first version of this ADR put reactions in the same server-side table as comments,
with one row per person and emoji. R1 (`F20-reactions`) showed that Miro's reaction is
**not** an object tally: the facilitation menu sends one of six emoji as a large burst
near the pointer, with no badge, count or author list on the object. Persisting that as a
row would invent a feature nobody asked for and make a momentary signal look permanent.

- **Reactions are ephemeral awareness/overlay events.** Payload: emoji, subject,
  timestamp, position. They are not written to PostgreSQL, not part of a backup and not
  counted.
- **The set is closed** (thumbs up, love, fire, surprised, party, clap), matching the six
  the product offers.
- **Any reader may react**, including a link visitor: a burst creates no content and no
  record. This is a deliberate difference from comments, which remain account-only.
- **The schema does not gain `object_reactions`.** M4 delivers comments (server rows) and
  reactions (overlay) as two mechanisms, because they are two jobs.

## ADR-105: A comment thread has an explicit anchor, a resolve state and no nesting

**Status:** accepted (2026-10-28)

**Context.** The live product shows the lifecycle clearly (F10-comment-pin): a pin is
dropped on the canvas or on an object, a thread card opens, `Resolve` is a toggle, and a
reply re-opens the discussion. Two things were not verified: whether the pin follows an
object, and what happens when the object disappears. The model has to answer both before
the UI can be honest.

**Decision.**

- **Every thread has exactly one anchor:** `{kind: "widget", widgetId}` or
  `{kind: "point", x, y}`. A widget anchor stores the id, not coordinates, so the pin
  follows the object; a point anchor stores absolute canvas coordinates and stays where it
  was dropped. A pin never "looks attached" without being attached.
- **A thread is a root comment plus flat replies.** No nesting: a reply to a reply belongs
  to the same thread, which is what the source product shows and what keeps the panel
  readable. Body limit 4000 characters; a thread has no hard reply cap in v1.
- **Resolve is a state; a reply re-opens.** `resolved_at`/`resolved_by` are set by the
  resolve toggle and cleared by a reply. Resolved threads are hidden from the default list
  with an explicit "show resolved" switch; the pin stays on the canvas.
- **Deleting a widget does not delete its threads.** The anchor resolves to `null`, the
  pin disappears, and the thread remains in the panel marked "объект удалён". History is
  not silently destroyed by a canvas edit. Deleting the board still cascades.
- **Read state is per subject:** `comment_reads(thread_id, subject_id, last_read_at)`.
  Unread is derived, not a counter that can drift. Opening a thread marks it read; the
  panel shows the unread count.
- **Authorship is an id plus a name snapshot.** A signed-in author is `user:<uuid>` with the
  name at the time of writing; a rename shows the current name when the user still exists,
  and the snapshot keeps history readable when they do not.
- **Rights:** author edits/deletes their own comment (edited comments say "изменён");
  `board.manage` may soft-delete any comment for moderation; nobody can edit another
  person's words. A deleted comment leaves a tombstone in the thread.
- **No mentions or notifications in v1.** `@` is a second system (resolution, access
  check, delivery) and would be a promise the product cannot keep yet. The help topic says
  comments are read in the board, not pushed.

**Consequences.**

- The activity panel is a list over rows, so "since last visit" and unread are queries, not
  client heuristics.
- A free pin and an object pin are visibly different; moving an object does not drag free
  pins with it.
- A thread can outlive its object, which is the point: the discussion is often the reason
  the object existed.

### Amendment 28.10.2026 — pins, one live signal, restore and offline

ADR-105 left three questions open: how a thread is seen on the canvas, how a peer learns
about a new comment without polling, and what a backup does with threads. M4 closed them
with one mechanism each.

- **A pin is a projection, not a stored position.** The screen point is recomputed from
  the anchor and the current camera on every render. A widget anchor follows the widget;
  a point anchor stays in world coordinates; a deleted widget has no pin while its thread
  remains in the panel. No screen coordinates are saved anywhere.
- **One live signal: frame type 11.** A mutation on the comments route broadcasts an empty
  frame to the board's sockets. The panel reloads the list; it does not poll. A frame
  missed while disconnected is recovered by the reload on reconnect, so the frame needs no
  queue and cannot become a second source of truth.
- **Restore is part of replacing the board.** `POST /boards/:id/comments/restore` requires
  `board.backup` (not merely `board.comment`), deletes the board's threads and recreates
  them from the backup. Author ids are absent from a backup, so names are kept and the
  account link is dropped; a restored thread is history, not authorship. An empty backup
  clears the discussion, because import replaces rather than merges.
- **Offline keeps the draft and says so.** The textarea stays editable, sending is
  disabled, and the panel names the reason. There is no outbox for comments: a comment is
  a server write, and a client queue would be a second delivery mechanism. The draft is
  local UI state and is not promised across a reload.

**Consequences.**

- Moving an object moves its pin with no extra write, and a camera move never mutates the
  document.
- The socket stays a nudge: comments are still fetched over HTTP, so access checks and
  unread counts have one home.
- Import cannot silently keep threads that the restored board never had.


## ADR-106: A card's status is its column; assignee, due date and tags are fields

**Status:** accepted (2026-10-28)

**Context.** The card currently has a title, text and colour. F15-card-fields found six
fields in the source product's own card tour: colour, tags, assignee, due date, title and
an expandable description. It also found no status control on the card itself: status is
where the card sits in a kanban. The product has no users yet, so the model can change
without a migration promise.

**Decision.**

- **Add three fields, not a status:** `assigneeId?`, `assigneeName?`, `dueAt?` and
  `tagIds?`. `status` is deliberately absent: a card's state is its
  `KanbanPlacement.columnId` (ADR-006). Storing both would create two answers to "where is
  this card", and the first drag would make them disagree.
- **`dueAt` is a calendar date (`YYYY-MM-DD`), not a timestamp.** A card is due on a day;
  storing an instant would make "today" depend on the server's timezone. Overdue is
  derived in the viewer's local date.
- **`assigneeName` is a snapshot.** Assigning writes the user id and the current name;
  the UI prefers the live name when the user still exists, and the snapshot keeps export,
  backup and a deleted account readable.
- **Assignee is any signed-in person who can read the board**, not only editors. Being
  named is metadata, not permission. The picker lists board members and grants, never the
  whole organisation.
- **WIP limit is an indicator, not a gate.** The column stores `wipLimit`; the header shows
  `count / limit` and a warning state when exceeded. A drop is never refused: blocking a
  person mid-workshop is worse than a red number, and the source product's own behaviour is
  unverified (F15-wip-limit is queued for REA).
- **Card face:** title, assignee, due badge, at most three tag chips; the rest is in the
  inspector. Overdue is a word/icon plus colour, not colour alone.
- **Filters are view state.** Tag and assignee filters live in the board panel and are not
  synced; a saved view is a later feature.
- **Existing cards need no migration:** all fields are optional. CSV gains columns in a
  fixed order; backup v2 carries the fields inside `widgets`; import v1 reads as "no
  fields".
- **Agents may set the fields.** `create_cards`/`update_card` validate a known key map;
  adding a field is a schema addition, not a new operation (ADR-068).

**Consequences.**

- Moving a card changes its status by changing its column, and there is no status field to
  keep in sync.
- A card outside a kanban has no status; the inspector says "не в колонке" instead of
  inventing one.
- WIP overrun can be ignored by the team; it is information, not policy. If a customer
  needs a hard limit, that is a policy feature with its own ADR.

### Amendment 28.10.2026 — status is a card field, and the date is a range

R1 (`F15-card-fields-edit`) exercised a native card on the Business plan. The card
toolbar exposes **status** (`To do` / `In progress` / `Done` / `Remove status`), one
assignee, tags, a link and a **Start Date / End Date** range. The original decision —
"status is the column, one due date" — is therefore only half right.

- **Add `status` to the card:** `todo | in_progress | done`, optional. It is a card field
  and is rendered as a chip on the card face.
- **The kanban column stays a placement.** Moving a card between columns does **not**
  automatically rewrite its status in v1; the two are separate concepts until
  `F15-kanban-move` says otherwise. This is a deliberate difference from a system that
  derives one from the other, and it avoids a second source of truth that disagrees on
  the first drag.
- **Replace `dueAt` with a range:** `startAt?` and `dueAt?` (the end). A single date is
  the same pair with `startAt` absent; a range renders `Oct 30 — Oct 31`.
- **One assignee in v1.** The picker shows names and emails to a collaborator; the card
  chip shows the name, never the email.
- **The card remains a record, not a second kanban.** A card outside a kanban can carry
  a status; a card inside one carries both its status and its column, and the inspector
  says which is which.


## ADR-107: An author lock records its author; only the author or a board manager unlocks it

**Status:** accepted (2026-10-28)

**Context.** ADR-040 added `locked: boolean`: a locked object cannot be moved, resized,
edited or deleted, but any editor can unlock it. The owner now asks for an author lock:
the person who protected an object should be the one who releases it. F03-lock found that
Miro's hint ("Long press to unlock") suggests anyone with edit rights can release a lock;
the behavioural test was not completed.

**Decision.**

- **The lock records who made it:** `lockedBy` (user id) and `lockedAt` next to `locked`.
  The flag stays, so old documents and old clients still understand "locked".
- **Unlock rule:** the author, or a holder of `board.manage`, may unlock. Any other editor
  gets a refusal with the author's name — not a silent no-op. `Unlock all` releases the
  caller's locks; a manager's `Unlock all` releases every lock.
- **A legacy lock without `lockedBy`** is treated as "any editor may unlock" until it is
  toggled once; this is the only migration and it is visible in the UI.
- **Locking a group locks its members.** A group is membership (ADR-022), so there is no
  group object to lock; selecting a group and locking writes the flag on each member. A
  lock on a frame does not lock its children: a child is a separate object and can still
  be arranged inside its frame.
- **Copies are unlocked.** Duplicate, copy/paste and import of a locked object produce an
  unlocked copy: a lock protects the original, and a copy is a new decision.
- **Agents and change sets skip locked objects** and report the skip in the result. They do
  not fail the whole job and they do not force-unlock.
- **Lock is coordination, not access control.** The server enforces it in commands and in
  the social layer, but a raw Yjs client with `board.edit` can still write the document.
  The UI, the help topic and this ADR say that plainly. A true per-object permission needs
  a different model (per-object rooms or a server-side document), which the board-level
  rule deliberately rejects.
- **Every toggle is audited** as `object.locked` / `object.unlocked` with the actor and the
  object id; no content.

**Consequences.**

- A locked object remains selectable, alignable, exportable and a connector endpoint; the
  lock refuses change, not reading.
- A person who leaves the organisation leaves their locks behind; a board manager can
  release them, which is why the override exists.
- The UI can no longer promise "anyone can unlock"; it promises "the author or a board
  manager", and the refusal names the author.

### Amendment 28.10.2026 — the author's name, and what enforcement actually covers

The accepted rule stands: one author lock, released by the author or a `board.manage`
holder, with a legacy authorless lock releasable by any editor. Implementation added two
details the decision implied but did not name.

- **`lockedByName` is a snapshot.** `lockedBy` stays the id, because that is what the
  permission check compares. The name is copied at lock time so a refusal can say
  "заблокировал Анна" without a user lookup, and so the sentence stays readable after a
  rename or a deleted account. This mirrors `assigneeName` (ADR-106).
- **Enforcement covers every write path the product owns.** Document commands refuse a
  locked object for move, resize, text, style, card fields, tags, links, kanban placement
  and kanban structure; the server command registry refuses update and delete with
  `OBJECT_LOCKED` and refuses a foreign release with `LOCKED_BY_OTHER`; agents and change
  sets skip and report `reason: "locked"` instead of failing. A raw document client with
  `board.edit` is still outside this boundary, which is why the help topic calls the lock
  coordination rather than security.
- **Locking a mixed selection skips what is already locked.** Re-locking must not take
  authorship from the person who locked the object first.
- **Audit follows the path that has an actor.** A server command that toggles the flag
  writes `object.locked` or `object.unlocked` beside its `board.command` row. An
  interactive toggle is a Yjs update and cannot be attributed server-side, so it is not
  separately audited; the document does not carry the acting user.
- **Copies drop the lock fields at paste time.** Duplicate, copy/paste and a template
  insert all go through the same insertion path, so one deletion of `locked*` keeps the
  rule in one place. A board backup restore is not a copy: it restores the board as it
  was, including the lock record.

**Consequences.**

- The refusal has a name to show and does not need a network round trip.
- The UI still cannot promise that a determined client is stopped; it promises that the
  product's own surfaces refuse, name the author and leave an audit trail.


## ADR-108: Presentation is frame order in the document and live state in awareness

**Status:** accepted (2026-10-28). One presenter at a time is added by ADR-152.

**Context.** Follow already streams a camera through awareness: a viewer can follow a
presenter, the counter is public, either side can stop (ADR-076). Presentation needs more
than a camera: an order of frames that is independent of canvas position, a presenter who
can advance, followers who cannot, a late joiner who starts at the current slide, and an
exit that does not throw the presenter's viewport away. The evidence (F09) confirms the
order is independent of position; the exit and late-join behaviour were not tested.

**Decision.**

- **The order is document state:** `presentation: Y.Array<string>` of frame ids. It is
  independent of frame coordinates and `z`; reordering slides never moves a frame on the
  canvas. Adding a frame to the order is explicit ("добавить все фреймы" is one action,
  not a background rule).
- **The live state is awareness, not the document:** `{presenterId, frameId, index,
  startedAt}` in the presenter's awareness. Nothing about "who is presenting" is written
  to the board, so a crash or a closed tab ends the presentation instead of leaving a
  ghost. A reconnecting presenter resumes only if the awareness state is still fresh.
- **The presenter is a facilitator:** starting requires `board.facilitate` (editor and
  above, ADR-074/075). Followers need `board.read` only.
- **Followers fit the frame locally, they do not mirror a pixel viewport.** The presenter's
  window is not the follower's window; copying the camera would crop or letterbox the
  slide differently on every screen. Each client frames the current slide with padding,
  and the presenter's cursor remains visible as a separate awareness object.
- **Navigation belongs to the presenter:** next/previous, `→`/`←`, `PageUp`/`PageDown`,
  `Esc`. A follower cannot advance; they can leave the view. The presenter's chrome stays
  (they may need to edit live); followers see the board without panels and grids.
- **Late join and return:** a late reader sees "Идёт презентация · Смотреть" and joins at
  the current slide, never at slide one. "Вернуться к ведущему" re-fits the current slide
  after the follower has panned away.
- **Exit restores the presenter, not the followers.** The presenter's camera before start
  is stored locally and restored on exit. Followers stay on the last slide and can navigate
  away; they are not thrown back to a viewport that was never theirs.
- **A deleted slide is skipped.** If the current frame disappears, the presenter advances
  to the next existing frame; if none remains, the presentation ends with a message. The
  order array is cleaned when a frame is deleted.
- **No second realtime channel.** Presentation reuses the awareness and follow plumbing;
  there is no presentation server and no recording in v1.

**Consequences.**

- The same board can be presented by one person while another edits; edits appear live to
  followers, and the presenter is not a lock.
- Presentation order is part of a backup (v2) because it is document state; the live
  "who is presenting" is not.
- A follower on a small screen sees a readable slide, not a scaled-down copy of the
  presenter's desktop; this is a deliberate difference from pixel mirroring.


### Amendment 28.10.2026 — Miro has two locks; we keep one author lock

R1 (`F03-author-lock`) found two controls on a card: an ordinary padlock whose hint is
"Long press to unlock" and a shield whose aria-label toggles between **"Anyone can
unlock"** and **"Only board owner or co-owner can unlock"**. The second is Miro's
protected lock; the first is a coordination lock any editor can release.

ADR-107 keeps **one** lock with `lockedBy`: the author or a `board.manage` holder
unlocks. That is a deliberate difference:

- Miro's protected lock is narrower than the request ("the author protects the object"):
  an editor who locks a card cannot release it, and only the owner/co-owner can.
- A second mode would be a second mechanism for the same job on a team of ten. If a
  customer needs owner-only protection, that is a policy feature with its own ADR.
- The ordinary Miro lock is closer to our model, but without an author: it says "anyone
  can unlock". We add the author because accountability is the point of the request.

The help text says "the author or a board manager", never "only the owner".

## ADR-109: Hostile input is refused at the boundary, never decoded by guesswork

**Status:** accepted (2026-10-29)

**Context.** A security pass found six ways around the access model: a non-canonical
varint let a viewer's update pass the read-only socket filter; an editor could promote
themselves to co-owner through the sharing route; a bearer invitation granted access
before its email was checked; one malformed URL or cookie could end the sync process; a
custom AI endpoint could reach loopback through IPv4-mapped IPv6, a named provider could
override its URL, and the model client followed redirects; and the access endpoint
returned board metadata to an account that could not open the board.

**Decision.**

- **Protocol fields are decoded, not indexed.** The read-only guard reads message type and
  sync step as `lib0` varints, the same decoder Yjs uses, and allows exactly awareness
  plus one initial `syncStep1`. A frame that cannot be decoded is dropped. The server's
  own `isSyncStep1` uses the same decoder.
- **Management roles are management decisions.** Creating, promoting to, demoting or
  deleting a `coowner` grant requires `board.manage`, whatever the subject type and even
  when the subject is the caller. `board.share` remains enough for viewer/commenter/editor.
- **A bearer invitation is checked inside its transaction.** The recipient email is
  compared after the row is locked and before any membership, grant or invitation state is
  written. A mismatch rolls back: no seat, no grant, invitation still pending.
- **Both network boundaries answer instead of throwing.** URL and cookie decoding is
  guarded; an HTTP handler rejection is caught and answered 400 for caller input or 500
  otherwise; a malformed upgrade gets 400 before a WebSocket exists.
- **Outbound provider calls go through one client.** It accepts HTTPS only, resolves every
  address, refuses private, loopback, link-local, unique-local, multicast and
  IPv4-mapped/compatible IPv6, pins the connection to the verified address through the
  socket `lookup`, and refuses redirects. Named providers keep their fixed preset; a
  different URL means the `custom` provider, which is DNS-checked on save and on every call.
- **No metadata without access.** `/boards/:id/access` returns 404 with no board object
  when access is not allowed; the password-required and inactive-link answers stay as they
  were because they carry no metadata either.

**Consequences.**

- A viewer cannot write even with a hand-crafted frame; the test applies the same bytes to
  Yjs to prove they were a real update.
- A mismatched invitation is still usable by the right account, which is what an inviter
  expects after a leaked link.
- A malformed request costs one 400, not the process.
- DNS rebinding has no window between check and connect: the socket is pinned.
- These are boundary rules, not per-object permissions; ADR-107's lock remains
  coordination, and the document itself still trusts a client with `board.edit`.


### Amendment 29.10.2026 — webhooks share the pinned outbound transport

ADR-109 covered model-provider calls. A webhook URL has the same DNS-rebinding problem:
validating the host when it is saved does not stop a later DNS answer from pointing at
loopback. Delivery now uses the same `safeFetch`: every attempt resolves and checks all
addresses, pins the socket to the verified address, refuses redirects and requires HTTPS.
`REMO_WEBHOOK_ALLOW_PRIVATE=1` is the explicit exception that permits private destinations;
it is passed as `allowPrivate` per delivery and does not weaken the address pinning. A test
runs the real Node HTTPS transport with a `{ all: true }` lookup, which is the callback shape
that previously failed with `ERR_INVALID_IP_ADDRESS`.

## ADR-110: A frame adopts an object dropped inside it, and releases it on exit

**Status:** accepted (2026-10-29)

**Context.** Frames already own their children: a template places stickies inside a frame
with `parentId`, and moving the frame moves them. But a sticky added later never joined a
frame, so the documented promise "objects inside a frame move with it" held only for
template content. The portal now states the real behaviour as a limitation; the product
gap is worth closing rather than keeping two kinds of frames.

**Decision.**

- **Membership follows the centre point.** After a move, a top-level object whose centre is
  inside a frame becomes its child; an object that was a frame child and whose centre is
  outside is released. Position is not enough on its own: an object half outside belongs to
  the frame only when its centre is inside.
- **Only ordinary objects are adopted.** Frames do not nest, connectors are not children,
  and a card inside a kanban stays placed by the matrix. Locked objects are not moved, so
  they are not reparented either.
- **The smallest containing frame wins** when frames overlap. This is deterministic and
  does not depend on z-order.
- **One transaction.** The move and the parent change are one undo step. Moving a frame
  itself does not reparent its children: they keep belonging to it.
- **A release is explicit.** Dragging a child out removes `parentId`; the object stops
  following the frame. `delete`/undo keep working on the resulting tree.

**Consequences.**

- A sticky dropped into a section now moves with the section, which is what a frame looks
  like to a person.
- Moving an object through a frame without stopping does not adopt it: only the final
  position is evaluated.
- Templates and old documents keep their `parentId`; no migration is needed.
- A frame is still a container, not a permission boundary: membership changes geometry,
  never access.

## ADR-111: Board titles are searched in the board panel, not in the widget index

**Status:** accepted (2026-10-29)

**Context.** The board panel searches widget text through the projection: a query returns
objects, not boards. A person who remembers the name of a board but not a phrase inside it
has no way to find it, although the list of accessible boards is already loaded in the
same panel.

**Decision.**

- **The title filter runs over the loaded board list.** The panel already receives every
  accessible board from `GET /boards`; filtering that list by title is exact, instant and
  does not introduce a second server-side search. The widget search stays as it is.
- **One query field drives both.** A query of at least two characters shows matching board
  names first and widget hits second, each with its own count. A board opens with the same
  action as in the list.
- **The filter is case-insensitive and matches the id as a fallback**, because a board may
  have no title yet. It never reveals a board that is not already in the list.
- **No new table or index.** The projection index is for content; the board directory is
  small by design (one team, tens of boards).

**Consequences.**

- A board is findable by the name a person remembers, without touching a room.
- The panel remains one search surface: title first, content second.
- A very large directory would need a server query later; that is a different ADR, and the
  current product target is a small team.

## ADR-112: A card filter selects matching cards; it does not hide the board

**Status:** accepted (2026-10-29)

**Context.** Cards carry assignee and a date range, but there is no way to answer "what is
mine" or "what is overdue" without scanning the canvas. Hiding non-matching cards would
change what a colleague sees and would need a second visibility model on top of the
document; saving named filters would be a third.

**Decision.**

- **A filter is a selection.** The panel computes the cards that match the assignee and due
  condition and selects them. The canvas keeps every object visible, the selection badge
  shows the count, and the existing commands work on the result.
- **Two conditions in v1:** assignee (any / one person from the cards on the board) and due
  state (any / overdue / no due date). Status is already a field and can be added when a
  real request exists; it is not a second filter mechanism now.
- **Overdue is local.** `dueAt < today` in the viewer's local date, the same rule the card
  face uses. A card with no due date is its own option, not "not overdue".
- **No document write and no saved views.** The filter is UI state; a reload clears it.
  Named views would be a document feature with its own ADR.
- **Empty result is stated.** The panel says that nothing matches instead of selecting an
  empty set silently.

**Consequences.**

- A person can act on "my cards" or "overdue" with the commands they already know.
- Nothing is hidden from collaborators, so the filter cannot be mistaken for permissions.
- The people list comes from the cards themselves, so the panel needs no extra request.

## ADR-113: A card can be a connector endpoint, resolved through its kanban placement

**Status:** accepted (2026-10-29)

**Context.** ADR-020 excluded cards as connector endpoints because a card has no free
coordinates: its box comes from the kanban matrix, while `widget.x/y` are a stale capture
value. Drawing a line to `widget.x/y` would attach it to an invisible point. The product
now has cards as records with assignee and dates; a dependency line between a card and a
note is useful, and "a card cannot be an endpoint" reads as an accidental limit.

**Decision.**

- **Cards are connectable.** A connector may start or end on a card, with the same side and
  offset anchors as any leaf object.
- **Geometry resolves through the matrix.** Every consumer that turns a widget into a box
  (connector path, anchors, hit-test, export) first replaces a card with a placement-aware
  clone: `x/y` is the card's current placement centre and `width/height` its placement
  box. The stored `widget.x/y` is never used for a card.
- **Moving a card moves the line.** The placement changes, the clone changes on the next
  paint, and the path is derived again; nothing is written to the connector.
- **Missing card, missing line.** If a card is deleted or its kanban is gone, the resolver
  returns no box and the connector disappears like any other broken endpoint.
- **Server and change sets agree.** The command registry and change set `CONNECTABLE` sets
  include `card`, so an integration can create the same line as the UI.
- **Selection and editing are unchanged.** A card is still picked as a card, not as a
  connector; only the geometry helpers see the placement clone.

**Consequences.**

- A dependency from a note to a card now follows the card between columns.
- A connector to a card inside a filtered/selected view is still the same document edge;
  filters select, they do not hide.
- Old boards have no card endpoints, so no migration is needed; old connectors keep their
  current ends.

## ADR-114: Comments follow the slide in presentation and travel into an export

**Status:** accepted (2026-10-29)

**Context.** Comments were deliberately server-side and absent from PNG/PDF (ADR-105).
That is right for a picture of the board, but two workflows were left without an answer:
a presenter cannot see the discussion for the slide being shown, and a person who exports
a board for review loses the discussion that explains it.

**Decision.**

- **Presentation shows the comments of the current slide.** Pins are filtered to threads
  whose anchor belongs to the frame the presenter (or the followed presenter) is showing:
  a widget anchor walks its parent chain, a point anchor is inside the frame box. The
  panel lists the same threads, so a pin and a row cannot disagree.
- **Export includes comments only on request.** PNG/PDF has an **Include comments**
  checkbox, on by default when the board has unresolved threads. A backup already carries
  comments and is not affected.
- **One visual language: numbered pins and a legend.** Open threads are numbered in the
  export, a pin sits at the anchor, and a legend below the picture repeats the number,
  the anchor label and the messages. Resolved threads stay out, as they do on the board.
- **Scope is respected.** A thread is exported when its widget anchor is in the chosen
  scope, or a point anchor is inside the exported box. A frame scope therefore carries its
  comments, a selection carries only its own.
- **Presentation and export are read-only.** Neither writes a comment, a read marker or a
  document change. Opening the panel still marks a thread read, as on the board.
- **The picture stays the picture.** Export without the checkbox is exactly the old image;
  the legend is added below the board, not over it, so a print has both.

**Consequences.**

- A reviewer receives the discussion with the board, with pins that point at the objects.
- A presenter can answer "what was said about this slide" without leaving the mode.
- Resolved history is not printed; the panel is still the place for it.
- Long threads are capped in the legend (first messages, then an ellipsis); the full text
  stays in remo.

## ADR-115: VPS releases use Compose, immutable source revisions and explicit rollback

**Status:** accepted (2026-10-29)

**Context.** The first VPS installation shares ports 80/443 with existing projects served
by Caddy. Running Vite, the guide development server and a host Node process makes
updates depend on terminal sessions and the machine's package installation.

**Decision.** Production uses one Compose project with Postgres, one sync process and
nginx serving the built app and guide. The existing Caddy terminates TLS and routes the
two domains to the web container through its external Docker network. Database and sync
ports are never published. Development keeps the existing commands; the previous host
systemd/nginx recipe is historical and must not run alongside Compose in production.

A release is a full Git commit, uploaded with `git archive` (no local environment, ignored
files or credentials), built into two revision-tagged images. Updates build first, stop
writers, take and validate a database dump, and then replace the app containers. Health
checks gate success. The previous release and dump remain available on failure. Rollback
is explicit: a compatible schema may use the previous images; incompatible schema/data
changes require a separately approved restore, never an automatic destructive restore.
Secrets live in `/srv/remo/shared/production.env` with mode 600; the KEK must be copied
off the machine separately. Volumes and backups survive application updates.

**Consequences.** First installation needs one Caddy change. Later updates use one local
release command and server operations use one `remo` script. There is a short socket
interruption during replacement. Same-host dumps protect against a bad update, not loss
of the VPS; off-machine backup remains an operator responsibility. Build and release
scripts refuse tracked uncommitted changes rather than deploying a partial security fix.

## ADR-116: The test VPS shares one independently managed PostgreSQL instance

**Status:** accepted (2026-10-29)

**Context.** The VPS already runs four PostgreSQL instances on 4 GB RAM. The owner approved
reusing an existing PostgreSQL 16 instance for remo instead of creating a fifth. The
Narratio database currently belongs to the application's Compose lifecycle.

**Decision.** Amend ADR-115: remo production Compose contains sync, web and an on-demand
Postgres client for backup/readiness, but no database server. The existing Narratio
PostgreSQL 16 data volume is retained and its server is managed by an independent
infrastructure Compose project. Existing database names, credentials, network alias and
loopback port are retained for Narratio. Remo gets its own database and non-superuser
login, with no create-role/create-database privilege, and a private external Docker
network. App releases never stop, recreate or upgrade the shared database server.

Database dumps and the KEK remain separately backed up; the app backup command uses the
remo role and dumps only remo. The other apps' existing superuser roles remain a known
trust boundary on this shared test host; changing their privileges needs a separate
compatibility review. A maintenance restart of shared PostgreSQL affects both apps.

**Consequences.** The first setup includes an independently recoverable transfer of the
existing DB container lifecycle after a logical backup. No existing database or volume is
deleted. Later remo updates affect only remo services. Local development retains its
standalone database Compose. Replacing a shared server's image is an infrastructure
maintenance action, not an application release.

## ADR-117: Voting happens on the board and shares the board's clock

**Status:** accepted (2026-10-29)

**Context.** ADR-074 put the tally in a panel: a list of objects with a small `+`/`−`
next to each row. In a real session the facilitator selected the timer object, started a
session, and got one row reading "timer без текста" with two glyph buttons; nobody could
tell where voting was supposed to happen. Worse, two clocks were running at once: the
board timer showed "Время вышло" while the vote session still had seconds left and
accepted a vote. The panel polled every three seconds for a change that is not a document
edit, so the tally looked frozen until some other repaint happened.

**Decision.**

- **The board is the voting surface.** Every object in the session's scope carries a
  counter chip anchored to its top-right corner: the total, `+` to cast, `−` to withdraw.
  A bar above the board shows the remaining quota and the clock, and opens the panel. The
  panel keeps the full scope, the facilitator controls and the results.
- **One clock.** When the shared timer is running, a new session is pinned to it: the
  client sends `endsAt` and the server stores that deadline, so votes stop exactly when
  the timer stops. Without a timer the session keeps its own duration. Starting the timer
  after the session does not re-pin it — that is stated, not implied.
- **A deadline is derived, not written.** `state` is computed from `ends_at`: an open
  session whose deadline has passed reads as `ended`, casting and withdrawing are refused
  with `VOTE_SESSION_CLOSED`, extending is refused, and publishing is allowed. No writer
  is needed for "the time is up", matching the timer rule in ADR-075.
- **A nudge, not a poll.** The server broadcasts an empty frame (type 12) to the board's
  room after a start, cast, withdraw, extend, end or publish; clients reload the session.
  A four-second poll and a reload on window focus remain as the fallback for a missed
  frame. One hook (`useVoteSessions`) owns that state for the board layer and the panel.
- **Names come from the object.** A row labels an object by title, then text, then its type
  and the tail of its id — never "timer without text".

**Consequences.**

- Voting is discoverable without opening a dialog, and the count moves in place.
- The board and the panel cannot disagree about a session or a clock.
- One more socket frame type (12) and one more field in the create request.
- A session that expired can be published but not extended; a facilitator who needs more
  time starts a new session rather than reviving a closed tally.

## ADR-118: Every question is the product's own dialog

**Status:** accepted (2026-10-29)

**Context.** Four flows still asked the browser: deleting a tag, replacing the whole
board, deleting a comment, and showing the invitation link when the clipboard was
refused. `window.confirm` blocks the page, cannot use the design tokens or the i18n
table, and in some embedded browsers is suppressed — the destructive action then proceeds
without a question. `window.prompt` in the clipboard fallback put an untranslated,
unstyleable field in front of a link the person needed to read.

**Decision.**

- One component, `apps/web/src/ConfirmDialog.tsx`, owns every "are you sure": a title that
  states the action, one sentence of consequence, cancel first with focus, and a
  destructive primary button.
- The clipboard fallback is a normal dialog (`ShareLinkDialog.tsx`) with the link in a
  read-only, preselected field and a second attempt to copy.
- A destructive dialog never invents a second deletion mechanism: it calls the same
  function the button did.
- `spec/forms.md` is the registry of every form and dialog with its entry point, file and
  test. A new form is added to it in the same commit.

**Consequences.** No code path calls `window.confirm`, `window.prompt` or `window.alert`.
Dialogs are translatable, keyboard reachable and part of the design system. The registry
makes "where do I change this screen" a lookup instead of a search.

## ADR-119: Objects are created from one tool rail; the top bar describes the board

**Status:** accepted (2026-10-29)

**Context.** Creation lives in `BoardTopbar.tsx` next to the board title and undo: a
text button "+ sticker" and three glyph buttons (▭ ○ ◇) drawn on different grids. The top
bar mixes "which board is this" with "add something", and the shape glyphs do not belong
to the `@remo/ui` icon set. There are no single-key tool shortcuts. Mockups and the full
brief: `spec/ui-redesign.md` §2, §4.1.

**Decision.**

- A vertical tool rail on the left (`toolbar-width` 48) is the only place that creates
  objects: select, sticky note, text, shape, connector, frame, card, comment; undo and
  redo sit in a separate group under it. A pen (freehand) needs its own object and painter,
  so it joins the rail when that ADR exists — not before.
- Rail icons come from `Icon` only; missing ones are drawn on the same 24/1.75 grid and
  added to `ICONS`.
- A tool with variants opens a flyout that shows samples of the object (note colours,
  shape silhouettes), its name and its key.
- The top bar keeps only board identity and session state: path, title menu, role
  source, `SyncStatus`, theme, facilitation menu, presence, Share.
- Keys: V select, N note, T text, R rectangle, O ellipse, L connector, F frame, C card,
  P pen, ⇧N note stack. They never fire inside an input or the inline editor.

**Consequences.** One creation mechanism, one icon language. Clicking a tool with variants
opens its flyout; clicking a direct tool, or pressing its key, creates at once and the rail
returns to Select. E2E tests that click creation buttons in the top bar move to the rail's
roles and labels. The keyboard map in `spec/design-system.md` gains the tool keys.

## ADR-120: One object toolbar layout; every colour names its role; built-in style presets

**Status:** accepted (2026-10-29)

**Context.** The note bar shows two unlabeled colour circles; whether a circle paints the
fill, the border or the text is found by trial. Shapes have three colour roles in the
model (`fillColor`, `strokeColor`, `textColor`), connectors one, notes one. The bars for
notes, connectors and a multi-selection each order their controls differently.

**Decision.**

- Every object toolbar reads left to right: type │ style │ text │ actions (link,
  comment, lock) │ More. Delete lives only in More, after a separator, with the object
  count. Converting one object type into another has no model operation yet, so the type is
  a label, not a "▾" menu; conversion returns with its own ADR.
- Every colour control carries its role in words: "Fill", "Border"/"Line", "Text". Text
  offers "Auto — from fill" first, which is the absence of `textColor` (ADR-038).
- Style presets are built in, not user-defined: a fixed set of fill+border+text bundles
  for shapes and colour+width+dash bundles for lines. A preset chip is drawn as the object
  it produces. "Customize" opens the roles one by one. A note has one colour role, so its
  chips are the note colour and it has no "Customize".
- A multi-selection names its content ("4 objects · 3 notes, 1 shape"), offers only roles
  shared by all, and shows "≠" for mixed values.

**Presets accepted (2026-10-29).** Six shape bundles and five line bundles, data in
`packages/model/src/stylePresets.ts`, names in i18n (`preset.shape.*`, `preset.line.*`):

| Shapes | Fill | Border |
|---|---|---|
| Plain | white `#ffffff` | grey `#595959`, 2 px |
| Outline | none (`transparent`) | dark `#1a1a1a`, 2 px |
| Sunny | yellow `#ffdc4a` | none |
| Warm | peach `#f8d3af` | terracotta `#9b4a08`, 2 px |
| Cool | light blue `#c6dcff` | blue `#305bab`, 2 px |
| Accent | turquoise (nearest content colour `#2dc75c`) | none |

| Lines | Colour | Width | Dash | Arrow |
|---|---|---|---|---|
| Plain | dark `#1a1a1a` | 2 | solid | end |
| Dashed relation | grey `#595959` | 1 | dashed | end |
| Accent | turquoise `#2dc75c` | 4 | solid | end |
| Warning | terracotta `#9b4a08` | 2 | solid | end |
| Dependency | blue `#305bab` | 2 | dotted | end |

Shape presets never set `textColor`: the ink stays automatic (ADR-038). Colours are content
colours — a theme switch does not repaint them.

**Consequences.** No colour without a label. Presets write the same `WidgetStyle` fields
as manual edits — no new field, no migration. User-defined presets at team or
organisation level are out of scope until a separate ADR.

## ADR-121: The "/" command line finds; it does not create a second way to add objects

**Status:** accepted (2026-10-29)

**Context.** Templates, timer, voting, follow mode, apps, AI tasks and export are spread
over the top bar and menus. A command line would gather them, but if it also inserted
notes and shapes it would be a second creation mechanism next to the rail (AGENTS.md §2.1).

**Decision.**

- A field in the top bar, opened with "/" or a click, searches and launches what the rail
  does not hold: templates, facilitation, apps, AI task, export.
- A query that matches a rail tool does not create the object: it highlights the rail
  button and shows its key.

**Consequences.** One creation path stays; the command line teaches the keys. Results
come from the same command registry and i18n strings as the menus they open.

## ADR-122: Restore is its own dialog and backs up the board before replacing it

**Status:** accepted (2026-10-29). Amends ADR-085.

**Context.** Importing a backup replaces the whole board for everyone, yet it sits inside
the export dialog, whose other choices only download a file. The replaced board is gone
unless someone made a backup by hand.

**Decision.**

- "Restore from backup" is a separate entry in the board menu and a separate dialog:
  choose file → checks (format, version, checksum) → consequence in numbers ("212 now →
  206 after") → destructive button with the count.
- Before replacing, the product writes a backup of the current board: the same open JSON
  the export dialog produces, offered as a download before the destructive action. No new
  server table and no retention policy exist for it.
- Export keeps PNG, PDF and a separate "Backup whole board (JSON)" action.

**Consequences.** Downloading and destroying are no longer one dialog. The backup is the
person's file, not a hidden server copy, so its fate is theirs.

## ADR-123: Board settings are a side panel that previews the draft

**Status:** accepted (2026-10-29)

**Context.** `SettingsPanel.tsx` keeps a local draft and applies it on Save, inside a modal
that hides the canvas. Settings are expressed as raw units and ratios ("grid cell, units",
"gap, fraction of a note"), so the effect is visible only after saving.

**Decision.**

- Settings open as a side panel; the canvas stays visible and renders the draft locally
  as a preview. "Save" writes the person's own preference; Cancel discards.
- Settings stay per-browser (ADR-032): the grid, snapping and fonts are how one person
  reads the board. Nothing is synced to the team, so the button never says "for everyone".
- Choices are shown as their effect: grid style as preview cards, cell size as four steps,
  snap distance as a slider with the pixel value, gaps as "Tight / Medium / Loose".
  Curve parameters and JSON stay available, collapsed.

**Consequences.** The draft never leaves the browser; other participants keep their own
settings. Preview is honest only where a field affects what is painted: grid, snapping,
guides and font caps. Gaps and connector defaults apply to newly created objects, so those
fields preview by description, not on existing content. Every setting keeps a control.

## ADR-124: UI primitives come from @remo/ui; the app owns layout and domain

**Status:** accepted (2026-10-29)

**Context.** `@remo/ui` ships 53 components — buttons, dialogs, fields, menus, toolbars,
tables, canvas parts — and the app uses two of them (`Icon` and `readCanvasTokens`). Every
screen rebuilt its own `.dialog-backdrop`, `.share-head`, `.auth-actions`, `.primary-button`,
colour picker and popover. That is a second mechanism for every primitive: 17 dialogs with
their own scaffolding, 115 hand-written button usages, 78 raw inputs, 4 984 lines of app CSS
against 387 in the design system. The redesign (S2 panels, S3 forms) would rewrite those
same screens again, so the duplication is about to be paid for twice.

**Decision.**

- Controls come from `@remo/ui`: `Button`, `IconButton`, `Dialog`, `ConfirmDialog`,
  `Menu`, `Popover`, `Input`, `Select`, `Textarea`, `Checkbox`, `Radio`, `Switch`,
  `Tooltip`, `Kbd`, `Badge`, `Avatar`, `Tabs`, `Table`, `EmptyState`, `Toast`, `Banner`.
  The app owns layout, positioning, canvas painting and domain state, not control markup.
- The design system grows where the product needs a missing primitive (`Segmented`,
  `ChoiceCard`, a colour field with a named role). A new primitive lands with states in
  `/__ds` and a render test; a screen never grows its own copy "for now".
- Migration follows the redesign stages, not a big-bang rewrite: S2 rebuilds the object
  panels, S3 the nine forms, S4 the “/” palette. A screen that is not being redesigned
  keeps its markup until its stage; the rule forbids *new* duplicates.
- App CSS keeps layout, canvas and one-off surfaces; control styling lives in tokens and
  the design system. Splitting `styles.css` by surface is allowed when a stage touches it.

**Consequences.** Fewer places to change one control; keyboard, focus and labels are fixed
once. Existing screens may look slightly different as they move to DS primitives — that is
the redesign, reviewed per stage with baselines and e2e. The app can no longer ship a
private button "just for this dialog". The list of decisions this migration cannot make on
its own lives in `spec/ui-redesign.md` §9.

## ADR-125: Confirmations come from @remo/ui (amends ADR-118)

**Status:** accepted (2026-10-29). Amends ADR-118.

**Context.** ADR-118 made `apps/web/src/ConfirmDialog.tsx` the owner of every question.
The design system already ships `ConfirmDialog` (focus trap, Esc, primary-button rule,
count on the button) on top of its `Dialog`. Two confirmation dialogs are a second
mechanism for the same job (AGENTS.md §2.1), and the app's copy would be rewritten in S3
anyway.

**Decision.** `@remo/ui` `ConfirmDialog` is the only confirmation. The app keeps the state
that opens it and passes the title, one sentence of consequence as children, the button
label and an optional object count; cancel and Esc come from the design system. The file
`apps/web/src/ConfirmDialog.tsx` is deleted. `spec/forms.md` §6 names the DS component.

**Consequences.** One component, one focus behaviour, one wording rule. A destructive
confirmation cannot drift from the design system. ADR-118's wording about the owner file is
superseded by this record, while its rule ("never a browser dialog") stands.

## ADR-126: An open vote shows who voted in the results panel (amends ADR-088, ADR-117)

**Status:** accepted (2026-10-29)

**Context.** ADR-074/088 made anonymity a session property, fixed at creation, and stated
that the tally is always an aggregate: no API response contains a subject id. With that rule
an "open" session and an "anonymous" one look identical to everyone; the only difference
is a word in the header. The owner decided (spec/ui-redesign.md §9 № 28) that an open
session must show who voted. Mockup: canvas artboard `Vote-Open`.

**Decision.**

- **Anonymous sessions do not change.** The aggregate rule of ADR-088 stays absolute for
  them: no response, export or audit view joins votes to people.
- **Open sessions expose voters in results only.** The results response of a session with
  `anonymous_votes = false` adds, per object, the list of voters as account display name,
  avatar and the number of votes they gave. Link visitors are counted, never named
  ("Гости по ссылке · 2"), as ADR-088 forbids inventing a name.
- **Who sees it:** anyone who can open the board's results panel. The published result
  object on the board carries no names: a board travels further (export, share link,
  copies) than its results panel.
- **Consent before the first vote.** While an open session runs, the status bar says so in
  words ("Голосование открытое: участники доски увидят, за что вы голосовали"), and the
  start form describes both modes by their consequence. The mode is fixed at start.
- **Two views in the results.** Per object: who gave it votes (name, avatar, count).
  Summary: one row per person with the total they spread across the session. Both are
  built from the same ended-session response; guests are one counted row in both.
- **Live tally stays aggregate** in both modes; names appear only once the session ends,
  so a running count cannot be used to pressure individual voters.

**Consequences.** "Open" and "anonymous" differ in what people can actually see. The
results endpoint gains a mode-dependent field — per-object voters and a per-person
summary — and tests proving both are absent during the session and for anonymous
sessions. ADR-088's sentence "no API response contains a subject id" now reads
"…for an anonymous session"; for an open one, ended results name account voters.

## ADR-127: One swatch per object, one colour window, one tonal palette (amends ADR-120)

**Status:** accepted (2026-10-29)

**Context.** ADR-120 put style presets as chips on the object toolbar and "Customize" for
the roles. Built, the note toolbar carried a label, seven chips and a "Customize" button
(≈ 760 px), "Customize" opened a 22-colour grid in no tonal order, and the text colour opened
a second popover on top of it with the same 22 colours. The owner chose the FigJam/Figma
pattern (spec/ui-redesign.md §9 № 34). Mockups: canvas artboards `Color-Sticker`,
`Color-Shape`, `Color-Others`.

**Decision.**

- **One swatch per object on the toolbar**, drawn as what it paints: the note sheet for a
  note, "Aa" in fill+border+text for a shape, a line segment for a connector, "A" with a
  colour bar for text; a multi-selection shows the shared role's name and swatch, "≠" when
  values differ. ADR-120's preset chips and "Customize" leave the toolbar.
- **One window per swatch, never a second level.** Inside, roles are labelled in words and
  stacked: presets first (shapes, connectors), then Fill, Border/Line with width and dash,
  Text.
- **One tonal palette:** seven hues in fixed columns (grey, yellow, orange, pink, violet,
  blue, green) × three levels — 100 and 300 for fills, 600 for lines, borders and text. It
  becomes a token group `content-*` in `@remo/ui`; `sticker-*` are its 100 row. Text on a
  filled object offers "Auto / Dark / White" (Auto = no `textColor`, ADR-038); free text
  offers the 600 row.
- **The 22 `BOARD_COLORS` are no longer offered.** Objects that already use one keep their
  hex and show it as "Current: custom colour" until changed. No migration.
- Keys 1–7 set the main colour of the selection without opening the window.

**Consequences.** Every object toolbar fits ≈ 300–380 px. Colour choice looks and works the
same for every type. Presets (ADR-120 list, journal № 3) are unchanged in content, only in
place. `ColorPicker` stays deleted; the window is one DS component used by every swatch.

## ADR-128: The stored board name survives an empty document title; one teardown per room

**Status:** accepted (2026-10-30)

**Context.** A board created through the API (`POST /orgs/{id}/boards`) has a name in
`boards.title` and nothing in its document yet. The projection wrote the document's
`meta.title` back into the row on every pass, so the first refresh after opening such a
board replaced the name with `''`. The client's seed guard reads the server name
("a named board is never seeded", ADR seed-once): with the name gone, the next reload
looked like a legacy room and could seed the default template over the arriving
document, and "Create a copy" produced "Untitled (copy)".
Separately, a reload closes the last socket of the old room (y-websocket calls
`writeState` and does not await it) and immediately binds a replacement. Both the
closing socket and the bind could start a teardown of the same room; a late teardown
compacted the old document after the new room had logged updates, and its watermark
then deleted them. The reload also read `boards.snapshot` and `board_updates` in two
statements, which a concurrent compaction could split.

**Decision.**

- **An empty document title never clears the stored name.** The projection writes
  `coalesce(nullif(docTitle, ''), boards.title)` in both the full and the diff pass.
  A non-empty document title always wins, so a rename still reaches the row and the
  directory. Renaming to an empty string is not a way to clear a board's name.
- **The snapshot and log are read in one statement** (`boards` left join
  `board_updates` after `snapshot_through`), so a compaction that commits during a load
  can never produce a half state.
- **A room has at most one teardown.** `writeState` stores its promise on the room and
  returns it to a second caller; the room is removed from the map only by the teardown
  that owns it. No timers or delays are involved.

**Consequences.** A named board keeps its name through every projection, so a reload
takes the "never seed a named board" path instead of the legacy one. Copy and backup
read the same name. The loader can see a few hundred log rows in one result set (the
log is compacted after 200 updates), which is what the previous two queries returned
anyway.

## ADR-129: Presets and defaults live on the tonal palette (amends ADR-120, ADR-127)

**Status:** accepted (2026-10-30). Amends ADR-120 (preset content) and ADR-127 (defaults,
keys 1–7, window placement).

**Context.** ADR-120 fixed the presets before the tonal palette of ADR-127 existed, so the
values came from the old `BOARD_COLORS` set: `#595959`, `#ffdc4a`, `#f8d3af`, `#9b4a08`,
`#c6dcff`, `#305bab`, `#2dc75c`. In the colour window every one of them is outside the
twenty-one, so the window honestly says "Custom colour" — including for the preset the person
just pressed (spec/ui-redesign.md §9 № 50). A new shape also wrote a border the "Plain" chip
did not highlight, and a new line took `#333333`, a value no swatch offers. A default that no
swatch can ring teaches the wrong thing on the first object a person makes.

**Decision.**

- **Shape presets are tonal** — one fill level and one border level per bundle:

| Shapes | Fill | Border | Width |
|---|---|---|---|
| Plain | `#ffffff` white | `#58534e` grey 600 | 2 |
| Outline | `transparent` | `#58534e` grey 600 | 2 |
| Sunny | `#f2b94a` yellow 300 | `transparent` | 0 |
| Warm | `#ffcd9e` orange 100 | `#c93e0a` orange 600 | 2 |
| Cool | `#b5dcff` blue 100 | `#1a6ad8` blue 600 | 2 |
| Accent | `#85d965` green 300 | `transparent` | 0 |

- **Line presets are tonal**:

| Lines | Colour | Width | Dash | Arrow |
|---|---|---|---|---|
| Plain | `#58534e` grey 600 | 2 | solid | end |
| Dashed relation | `#bfb9b1` grey 300 | 1 | dashed | end |
| Accent | `#2b7f17` green 600 | 4 | solid | end |
| Warning | `#c93e0a` orange 600 | 2 | solid | end |
| Dependency | `#1a6ad8` blue 600 | 2 | dotted | end |

  Both tables are data in `packages/model/src/stylePresets.ts`, resolved from
  `colorLevels.ts` so the preset and the swatch cannot drift apart. `#ffffff` is not one of
  the twenty-one (it is a named chip beside "Fill", ADR-127), so a plain fill is the one
  value a preset takes from outside the grid — it is the sheet a note already uses.
  Text stays automatic in every shape (`textColor` is never set, ADR-038).
- **A new object starts on the palette**, so its sample rings a swatch on the first open:
  a shape takes the Plain preset; a new line takes the line Plain preset (grey 600, 2,
  solid, arrow end); a new text object writes `color: #58534e` instead of relying on the
  near-black fallback.
- **Untouched browser defaults migrate on read, deliberate ones do not.** `settings.ts`
  reads a stored shape style of (`#1a1a1a`, 1) or (`#595959`, 2) — the two defaults the
  product shipped — as Plain (`#58534e`, 2), and a stored connector of (`#333333`, 1) as the
  line Plain (`#58534e`, 2). Any other stored value is the person's, and is kept.
  Document content is never migrated: an old object keeps its hex and the window says
  "Custom colour" (ADR-127).
- **Keys 1–7 on a selection with two fill rows take 100.** When every selected fill is on
  the same row (100 or 300) the key keeps that row; when they disagree the key paints 100,
  so one press cannot move half the selection to the pale row and half to the deep one.
  Lines and text stay on 600, as before.
- **Panel windows are clamped by one shared mechanism.** Every window of a floating object
  bar (note, shape, text, line, multi-selection, "More", alignment) measures itself and
  shifts into the viewport: the left reserve is the rail's `--toolbar-width` plus its 12 px
  offset, the right reserve is the inspector's measured width and only while it is
  painted, and the window never leaves the top or bottom edge. When the window is taller
  than the space it scrolls inside instead of being cut. Reserves are read from the
  document and the DOM, never guessed: no constant stands for the inspector's width.

**Consequences.** Every preset a person presses rings the swatch it produced — the window no
longer answers "Custom colour" for a built-in look. Presets still write the same
`WidgetStyle` fields as a manual edit: no new field, no document migration. A board created
before this record keeps its colours; only the browser's untouched defaults move. Window
placement is one hook and one test instead of a per-panel offset, so a wider inspector, a
narrower viewport or a seventh row in a window cannot push a window under the rail or off
the edge.

## ADR-130: One browser-gate run owns its ports, its database and its reports

**Status:** accepted (2026-10-30). Amends ADR-090 (the gate owns a disposable stack).

**Context.** ADR-090 fixed the browser gate to three ports (1235, 1237, 5175), one
database (`remo_e2e`) and one worker, because the scenarios share a board and a store and a
parallel run would turn a product bug into a race in the harness. That was right for the
gate's own correctness, and it made the gate unaddressable: measured on 30.10.2026 it takes
176 s of the 199 s full gate, and a second run — a second worktree, a second agent, a
reviewer checking a branch — cannot start while the first one holds the ports, the database
and the report directories. `scripts/e2e-db.mjs` also dropped its database by name with
`with (force)`, so a second run would have destroyed the first run's database mid-flight
rather than failing to start.

**Decision.**

- **One run owns a port base.** `E2E_PORT_BASE` shifts all three ports
  (`1235 + base`, `1237 + base`, `5175 + base`); `E2E_SYNC_PORT`, `E2E_PROXY_PORT` and
  `E2E_WEB_PORT` override one port at a time. With no variables set the ports are exactly
  the ADR-090 values, so CI and a plain `pnpm e2e` are unchanged.
- **The database name follows the run suffix.** A base of 0 keeps `remo_e2e`; a base of
  1000 uses `remo_e2e_1000`; `E2E_RUN_SUFFIX` names the suffix explicitly and
  `REMO_E2E_DATABASE_URL` still wins outright. The suffix is lowercased and reduced to
  `[a-z0-9_]`, because it becomes part of an identifier.
- **The recreator refuses foreign names.** `scripts/e2e-db.mjs` exits before connecting when
  the name is not `remo_e2e` or `remo_e2e_<suffix>`. Dropping a database is the one
  destructive statement in the gate, so it is guarded by the name, not by a comment.
- **Reports are per run too.** `E2E_OUTPUT_DIR` and `E2E_REPORT_DIR` move
  `test-results/` and `e2e-report/`; the defaults are unchanged. Two runs that wrote the
  same HTML report would overwrite each other's evidence.
- **Parallelism is file-level and opt-in.** `E2E_WORKERS` sets the worker count, default 1.
  `fullyParallel` stays false: scenarios inside one file keep running in order. Two workers
  share one sync service, which is safe because every scenario registers its own account and
  board (`e2e/helpers.ts`), but the default stays 1 until a flake rate has been measured.
- **A spec never hardcodes a port.** `e2e/ports.ts` is the single source; `save-offline.spec.ts`
  imported `1237` and now imports `PROXY_PORT` like the config does.

**Consequences.** The default run is byte-for-byte the same stack as before, so the CI gate
and `deploy/release.sh` need no change. A second run is one environment variable away, which
is what makes parallel worktrees possible. The gate keeps one shared database per run, so a
scenario that relied on another scenario's leftover rows would now fail when two runs use
different databases — that is the intended direction, not a regression. Enabling more than
one worker is a measurement to make, not a default to assume: the frame-budget scenario in
`perf.spec.ts` and the PNG comparisons in `visual.spec.ts` both depend on a quiet machine.

**Amendment (measured, 2026-10-30).** Four runs on a 10-core Mac, warm cache, the same
machine and the same database server:

| Run | Wall time | Result |
|---|---|---|
| `pnpm e2e`, before this record | 176.2 s | 67 passed |
| `pnpm e2e`, after this record | 179.1 s | 67 passed |
| two runs at once — default and `E2E_PORT_BASE=1000` | 178.2 s and 174.4 s | both 67 passed |
| `E2E_WORKERS=2 pnpm e2e` | 91.3 s / 87.7 s / 94.0 s (three runs) | 67 passed each |

Two concurrent runs finish in the wall time of one, so the gate no longer serialises
worktrees. The default worker count stays 1: the frame-budget scenario and the PNG
comparisons depend on a quiet machine, and one fast run is not a flake rate. The opt-in
number is recorded so the next decision has a baseline.

**Amendment (review correction, 2026-10-30).** Independent review found that the guard was a
name test — the same assumption the unit-test lifecycle was already rejecting — and that the
default artifact directories were still shared with a shifted run. The corrected contract:

- **Every managed database is run-scoped.** `E2E_RUN_ID` (generated once by
  `scripts/e2e-run.mjs`) is part of the name: `remo_test_e2e_<run>` or
  `remo_test_e2e_<suffix>_<run>`. Two runs cannot derive the same database unless the random
  run id collides. The old stable `remo_e2e` name is no longer created.
- **Name plus ownership marker.** `scripts/db-lifecycle.mjs` is the only create/drop path.
  Creation writes `COMMENT ON DATABASE … IS 'remo-owner:<environment-instance>:<run>'`; a
  reset or teardown drops only when that marker names this exact environment instance and
  run. An existing database with no marker or a foreign marker is preserved and the script
  fails closed. A name alone never authorises a delete.
- **No forced drop.** Both lifecycles use a plain `drop database`; a connected session makes
  it fail rather than forcing a database somebody may still be using.
- **Cleanup is part of the command.** `pnpm e2e` runs `scripts/e2e-run.mjs`, which passes the
  run id to Playwright and invokes `scripts/e2e-db.mjs --teardown` after the web servers
  stop. Cleanup runs after a failed scenario too; there is no browser-specific database URL
  that could opt out of identity checks (ADR-136).
- **Artifacts are run-scoped siblings.** Default and shifted runs write
  `test-results/<label>_<run>` and `e2e-report/<label>_<run>` (`label` is `default` or the
  suffix). No run's output directory is an ancestor of another run's, so Playwright cleaning
  one run cannot delete another's traces. `E2E_OUTPUT_DIR` and `E2E_REPORT_DIR` still win,
  but must be separate and non-nested or the run refuses to start; cross-run disjointness is
  the caller's responsibility once overridden.
- **A suffix that would need normalising is refused.** `E2E_RUN_SUFFIX` must already be an
  exact lowercase identifier, so `1000-a` and `1000_a` cannot collapse onto one name.

## ADR-131: Database suites run against a throwaway database, and a skip is never silent

**Status:** accepted (2026-10-30). Amends ADR-089 (the gate must not hide a missing store).

**Context.** Eight of the thirty-eight sync suites connect to whatever `DATABASE_URL`
resolves to — the developer's own `remo` database — and create accounts, boards, invitations,
votes and audit rows there on every run. Measured on 30.10.2026 that database held 16,808
boards, of which 16,653 (99.1%) matched the test prefixes `scripts/db-prune.mjs` knows, plus
7,403 invitations and 6,900 audit rows: 147 MB of a 147 MB database was test residue. The
same suites degrade to `describe.skip` when no database answers, and `pnpm test` then exits 0
— ADR-089 made the *gate* refuse to start without a database, but the command a person types
while working still reported success with its database coverage removed.

**Decision.**

- **One throwaway database per run.** `remo_test_<run>` is created before the workers start,
  migrated once through `PostgresStore.connect()` — the same path the service uses, so the
  gate keeps testing the real `schema.sql` — and dropped in the teardown. No suite touches
  `remo` any more.
- **The run token comes from the command, not from a process.** `pnpm test` runs
  `REMO_TEST_RUN=$$ vitest run`; every process in the run reads the same token from its own
  environment, so no value has to be passed between the setup and the workers. Two runs get
  two databases, for the same reason the browser gate does (ADR-130). An unset token falls
  back to `local`, which is one run at a time by definition.
- **A database whose run is gone is swept.** The token is the pid of the shell that started
  the run; a `remo_test_*` database whose pid no longer exists is dropped at the next start.
  A crashed run therefore leaves nothing behind, and a live parallel run is never touched.
- **A skip is loud, and fatal under CI.** Without a reachable database the setup prints how
  many suites are skipped and how to fix it, and exits 0 — the inner loop still works on a
  laptop without Docker. With `CI` set it throws, because a gate that quietly drops its
  database coverage is worse than a red gate.
- **One test command, not two.** `pnpm test` keeps running everything. Splitting it into
  "unit" and "database" would recreate the exact failure this record closes: the fast command
  goes green, and the database command is the one nobody runs. `pnpm test:watch` is the only
  addition.
- **`REMO_TEST_DATABASE_URL` opts out.** For a server where the role may not create
  databases, the suites use that database and nothing is created or dropped. The value is the
  person's responsibility to clean.

**Consequences.** `pnpm test` leaves the developer's database byte-identical: measured
16,809 boards and 27,418 users before and after a full run. The suite also got faster — 9.49 s
against the 147 MB database, 7.27 s against a fresh one — because the fixtures stop competing
with accumulated rows. Two runs can execute at once. The price is a `CREATEDB` grant for the
`remo` role (already true in the Docker image and the CI service) and one more database to
explain in `TESTING.md`. `scripts/db-prune.mjs` stays: it removes the 16,653 legacy rows that
this record does not delete, and it is still the tool for a database that predates it.

**Amendment (review correction, 2026-10-30).** Independent review found that the sweep
treated a local pid as proof of ownership — meaningless on a database server shared by
several machines — and that a startup probe could still leave suites silently skipped. The
corrected contract, shared with the browser gate through `scripts/db-lifecycle.mjs`:

- **A collision-resistant run token.** `pnpm test` sets `REMO_TEST_RUN=$$_<8 random hex>`.
  The shell pid alone was reusable, and the old sanitiser could map two different raw values
  onto one name; the token is now an exact `[a-z0-9]`-with-single-underscores identifier and
  anything that would need rewriting is refused.
- **Ownership is a marker, not a pid.** Creating the database writes
  `COMMENT ON DATABASE … IS 'remo-owner:<environment-instance>:<run>'`. Reset and teardown
  drop only while that marker still names this environment instance and run. A missing or
  foreign marker means unknown ownership and the database is left alone.
- **No destructive cleanup of unknown databases.** The automatic sweep is gone. A crashed
  run's database has no live process to prove anything, so it is not another run's to
  delete; it remains until a person removes it. An existing database with this run's name is
  reset only when it already carries this run's marker.
- **No forced drop.** Teardown uses plain `drop database`; if a session is still connected
  it fails and says so.
- **The suite owns enforcement, not the startup probe.** Every database suite opens its
  store through `testDatabaseStore()`. A missing URL, a connection failure or a migration
  failure fails the suite under `CI`; the same failure locally prints how many suites are
  skipped and exits 0. A successful global-setup probe cannot turn a later suite failure
  green.
- **One test-only connection contract, verified before mutation.** `REMO_TEST_POSTGRES_URL`
  selects the dedicated test server (ADR-136); `DATABASE_URL`, `.env` and the removed
  `REMO_TEST_DATABASE_URL` override are not fallbacks. The installed identity is verified
  before any create/drop, and an unreachable server is a local skip while `CI` fails.
- **PostgreSQL privileges and concurrency assumptions.** Managed databases require
  `CREATEDB` for the dedicated `remo_test` role (the CI service has the same). The creator
  owns the database and may comment on it. `drop database` requires no other session to be
  connected. Create/reset/drop hold a session advisory lock keyed by database name; the lock
  serialises replacement but is not proof of ownership and is released by a crashed session.
  The marker is read from `pg_shdescription` before connecting to the database itself.

## ADR-132: The numbers in the documents are generated, not typed

**Status:** accepted (2026-10-30). Amends the "current numbers live only in HANDOFF" rule by
enforcing it.

**Context.** The engineering audit of 30.10.2026 found ten hand-typed facts across four
documents, and every one of them was wrong: `AGENTS.md` claimed 114 ADRs (129), 636 tests
(804), `SCHEMA_VERSION` 8 (9), contrast 152/152 (154), "e2e about 30 s" (176 s); `TESTING.md`
claimed 40 scenarios (67) and 9 baselines (19); `spec/INDEX.md` claimed ADRs 110–125 (129) and
53 claims (47 in the table); `spec/HANDOFF.md` claimed 128 ADRs (129). The rule that should
have prevented this — "current numbers live only in `spec/HANDOFF.md`" — was written in
`AGENTS.md` and enforced by nothing. `AGENTS.md` §8 was a dated duplicate of `HANDOFF.md`, so
it drifted first and was read first.

**Decision.**

- **Two kinds of numbers, treated differently.** A *tree fact* is a property of the repository
  — ADR count, schema version, scenarios, pages, baselines, claims, the largest file. It is
  generated. A *run fact* is a property of one execution — durations, pass counts, coverage.
  The command that measures it prints it, and a document restates one only with a date.
- **One generator, one block, checked in the gate.** `scripts/state-report.mjs` computes the
  tree facts and rewrites the text between `<!-- generated:state:begin -->` and
  `<!-- generated:state:end -->`. `pnpm state:write` updates; `pnpm state:check` — a step in
  `pnpm verify` — fails with the file, the block line, the value found and the value expected.
- **Three documents carry the block**: `AGENTS.md` §8, `spec/HANDOFF.md` §1, `TESTING.md` §0.1.
  `spec/INDEX.md` carries no number at all — it is a map, and a map that repeats state is the
  next thing to drift.
- **`AGENTS.md` §8 stops being a state snapshot.** It was a dated copy of `HANDOFF.md` §1 and
  §5 with its own numbers. It is now the block plus pointers: current state and open work in
  `HANDOFF.md` §1/§4, history in `HANDOFF.md` §5 and `guide/support/changelog.md`, and a
  number-free list of what exists.
- **Counts come from the artefact, not from a pattern.** The scenario count is read from
  `playwright test --list` (which collects without starting a server) rather than by grepping
  `test(`; the claim count is read from the claims table itself, not from the prose that
  describes it.

**Consequences.** A number in these documents can no longer disagree with the tree: adding an
ADR, a scenario, a page or a baseline fails the gate until `pnpm state:write` runs, and the
failure names the exact line. The generator found two drifts nobody had noticed while it was
being written — 19 product baselines, not 14, and 47 REA claims, not 53. The block adds about a
second to `pnpm verify`. The cost is a habit: after a change that moves a count, run
`pnpm state:write`. A number that describes a run — "the gate takes three minutes" — is still
typed by a person, which is why it now carries its date.

## ADR-133: The gate has a supply-chain boundary, and CI publishes what it cost

**Status:** accepted (2026-10-30). Amends ADR-089 (the gate) and ADR-090 (CI runs it).

**Context.** The engineering audit of 30.10.2026 found two things about the pipeline rather
than the product. First, `pnpm-workspace.yaml` set `dangerouslyAllowAllBuilds: true` while its
`allowBuilds` entry still contained pnpm's own placeholder text (`esbuild: set this to true or
false`) — so the allow-list described nothing and any transitive dependency could run arbitrary
code at install time, on every developer machine and in CI. Nothing in the pipeline looked at
dependencies: no `pnpm audit`, no Dependabot, no SAST. Second, the workflow was one job with no
browser cache, no cancellation of superseded pushes, no artefacts when the browser suite failed,
and no published duration — so a red run cost a local reproduction and no run produced a number
anyone could compare against.

**Decision.**

- **One reviewed allow-list for install-time scripts.** `allowBuilds: {esbuild: true}` — pnpm
  11's map form, which replaces `onlyBuiltDependencies` — and `dangerouslyAllowAllBuilds`
  removed. Anything else that wants to run a script now fails as unreviewed instead of running.
  Proven by `pnpm rebuild esbuild` after the change: the postinstall still runs, nothing else
  does.
- **Dependency risk is reported before it is enforced.** `pnpm audit --prod --audit-level high`
  runs with `continue-on-error` and writes into the job summary. It becomes blocking once the
  current findings are triaged; a transitive advisory must not stop delivery on the day the
  check appears. Dependabot opens weekly npm updates (grouped, majors for React ignored because
  the product is pinned to 18) and monthly Action updates.
- **CI pays once per change, not once per push.** `concurrency` with `cancel-in-progress`
  cancels a superseded run of the same branch. Chromium comes from a cache keyed on the
  lockfile and the pinned Playwright version, so a code-only change skips the download and a
  dependency bump invalidates it.
- **A failed browser run leaves evidence.** `e2e-report/` and `test-results/` are uploaded on
  failure with seven-day retention; without them the only way to see why a scenario failed is
  to reproduce it locally.
- **The gate publishes its own duration.** The gate step writes `gate: <n>s` into
  `$GITHUB_STEP_SUMMARY`, so "did this change make CI slower" has an answer without access to
  the run log.
- **No job split.** The audit left the split conditional on measurement, and measurement is
  blocked: there is no CI telemetry and no way to obtain it without pushing. Three parallel jobs
  would each pay `pnpm install` and a browser download, which is a larger fixed cost than the
  193 s gate they would divide. The split stays a candidate for when the summary above has a
  week of numbers.

**Consequences.** Install-time code execution is limited to one reviewed package instead of
everything. A vulnerability now appears in the job summary instead of in a release note read by
a person. A superseded push stops burning minutes, and a red browser run is debuggable from its
artefacts. None of this is measured yet: CI duration, cache hit rate and audit findings are
`null` in the audit baseline until the first runs after this change. The pipeline is still one
job, deliberately, and that decision is now written down rather than implied.

## ADR-134: The product stylesheet is one entry and many files; paint defaults have one home

**Status:** accepted (2026-10-30). Amends ADR-079 (tokens only) and ADR-129 (defaults on the
tonal palette).

**Context.** `apps/web/src/styles.css` was 5,347 lines and the fifth most-changed file in the
repository (53 commits) — and it was the one file the size ratchet could not see, because
`scripts/file-size-check.mjs` matched `.ts`, `.tsx` and `.mjs` only. The audit of 30.10.2026
recorded it as the largest file in the repository (F-06) and noted that the rule "no literal
colours" was enforced by `apps/web/src/styles.test.ts` for that file and for nothing else.
Separately, twenty paint fallbacks (`?? "#ffffff"`, `?? "#1a1a1a"`) were written inline across
ten components, so a colour literal in a component could not be told apart from data.

**Decision.**

- **One entry, twenty files.** `styles.css` keeps its single import for consumers and becomes
  `@import`s into `src/styles/*.css`, cut at the section banners that were already there plus
  four finer cuts in the long tail. The import order **is** the cascade; the concatenation of
  the files in that order is byte-identical to the old file (checked with `diff` on
  non-blank lines before the change landed), and the built CSS keeps the same name, size and
  hash (`index-CsJR7sV5.css`, 118.61 kB).
- **The ratchet sees CSS.** `scripts/file-size-check.mjs` now includes `.css` with the same
  800-line limit and no exception list, and reports files in the last 10% of the budget as
  warnings — six files are there today, all TypeScript.
- **The guard follows the split.** `styles.test.ts` reads every module with
  `import.meta.glob` instead of one path, so a rule that used to cover the file now covers the
  directory; it also asserts that the split exists, so the guard cannot silently become a
  no-op on an empty entry.
- **Paint defaults have one home.** `apps/web/src/objectDefaults.ts` holds `DEFAULT_FILL`,
  `DEFAULT_INK`, `DEFAULT_LINE_STROKE`, `DEFAULT_MUTED_INK` and the two translucent overlay
  surfaces. Ten components import them instead of writing the value. `scripts/ui-rules-check.mjs`
  fails any other colour literal in `apps/web/src`, with four named data modules allowed:
  the defaults file, the presence palette, the legacy-default detection in `settings.ts`, and
  the colour window's data.
- **Two values are kept apart on purpose.** The inline editor's surface is 0.94 white and the
  connector bar's is 0.96; they are named separately rather than unified, because unifying them
  is a visual decision for the owner, not a cleanup. The rule found the inconsistency; the
  record keeps it visible.

**Consequences.** The largest file in the repository is now `apps/sync/agent-runner.mjs` at 793
lines, and the gate noticed that fact by itself on the first run after the split — the generated
state block failed until `pnpm state:write` ran, which is the mechanism working. A new CSS file
is covered by the ratchet and by the colour guard without anyone remembering to add it. The cost
is one indirection when reading styles: the file name now says which surface, and the order of
the imports matters.

## ADR-135: Agent guidance is a contract in the repository, not a habit of one harness

**Status:** accepted (2026-10-30).

**Context.** Everything that made this repository easy for an agent — the code graph, the REA
tool, the browser tool, the subagent roster — lived in the operator's global harness
configuration. The only repository-owned harness file was `.claude/launch.json`, and it declared
port 3000 for a dev server that listens on 5173. `AGENTS.md` was 22 KB of rules and a state
snapshot; it said where the rules were but not what a task touches, and the audit measured the
onboarding set at 178 KB before any code is read.

**Decision.**

- **A contract file, additive by construction.** `docs/agents/README.md` holds what `AGENTS.md`
  does not: measured command durations, a task → files table, the definition of done, the
  parallel-work rule, and the short list of things an agent must not do. It never restates a
  rule — restatement is what drifted (ADR-132).
- **Per-directory guidance states only the difference.** `apps/web/AGENTS.md` and
  `apps/sync/AGENTS.md` describe the shape, the rules that bite in that directory, and how to
  test there. A reader who has read `AGENTS.md` learns nothing twice.
- **The state is printed, not recalled.** `pnpm agent:brief` prints the generated block from
  `spec/HANDOFF.md`, the last six ADR titles and the open-work headings — the same block the
  gate verifies, so a wrong brief is a red gate, not a stale document.
- **The stale harness file is corrected rather than deleted.** `.claude/launch.json` now points
  at 5173, the port `apps/web/vite.config.ts` actually uses.

**Consequences.** A session starts with `pnpm agent:brief` and `docs/agents/README.md` instead of
178 KB of prose, and the same files work in a harness that knows nothing about this machine. The
contract can still rot — nothing generates the task → files table — so it is reviewed when a new
top-level area appears, not on a schedule. That is a deliberate limit: a table that guesses is
worse than a table that is occasionally incomplete.

## ADR-136: Tests run against a separate PostgreSQL environment with an installed identity

**Status:** accepted (2026-10-30). Amends ADR-131 (test databases) and ADR-130 (browser gate).

**Context.** The test lifecycle had become safe about *database names* but not about *which
server* it was talking to. `test-db.mjs` still resolved `DATABASE_URL`, then the repository
`.env`, and fell back to the development credentials; the browser gate default was
`postgres://remo:remo@localhost:5432/…`. A developer with the dev stack running could therefore
point a supported command at the development server by accident, and an explicit
`REMO_TEST_DATABASE_URL` skipped creation and ownership checks entirely. This contradicts the
primary invariant: no test command may create, modify or delete data in the development or
production environment.

**Decision.**

- **A dedicated Compose project.** `docker-compose.test.yml` defines project `remo-test`, one
  container `remo-test-postgres`, one volume `remo-test-postgres-data`, credentials
  `remo_test`/`remo_test`, and a loopback-only port `127.0.0.1:55432`. It references no
  development volume, credential or service, and has no restart policy: startup and shutdown are
  explicit (`pnpm test:db:up` / `pnpm test:db:down`). The development volume is never deleted by
  any test command.
- **One connection contract.** Every test path reads `REMO_TEST_POSTGRES_URL`; its default is the
  dedicated server above. `DATABASE_URL` and the repository `.env` are never consulted by test
  code, verification preflight, the browser gate or CI. The explicit `REMO_TEST_DATABASE_URL`
  and `REMO_E2E_DATABASE_URL` escape hatches are removed: they bypassed identity and ownership.
- **An identity installed once per server volume.** `pnpm test:db:init` creates
  `remo_test_control` and its `test_environment_identity` row: fixed environment `remo-test`,
  fixed namespace `remo_test`, and a random instance UUID. Before any create/drop, every path
  verifies exactly one matching row, and every suite verifies it again through
  `testDatabaseStore()` before constructing a store or running migrations. Host and port are
  never evidence of environment identity. Bootstrap refuses a server that already holds any
  database other than the control/system databases, so pointing it at the development server
  fails instead of writing there.
- **Ownership includes the environment instance.** Markers are
  `remo-owner:remo-test:<instance>:<run>`. A database created by another test server is not ours
  even when the run token matches. Names must stay in `remo_test_`; unknown or unmarked
  databases are preserved.
- **A failed marker write preserves the database.** If `CREATE DATABASE` succeeds but
  `COMMENT ON DATABASE` fails, the run returns an explicit `DatabaseMarkerError` and leaves the
  unmarked database for manual inspection. It never drops a database whose ownership it could
  not record: ownership must be confirmed before any deletion.
- **Coordinated replacement.** Create/reset/drop hold a session advisory lock keyed by database
  name. The lock serialises concurrent replacement; it is not proof of ownership and is released
  by a crashed session. Drops are plain `drop database` — no `WITH (FORCE)` — and there is no
  automatic sweep.
- **Same contract in CI.** The GitHub Actions service uses the same role, control database and
  `REMO_TEST_POSTGRES_URL`; the job runs `pnpm test:db:init` once, then the gate re-verifies
  identity. Connection and migration failures remain fatal through `testDatabaseStore()`.
- **Commands.** `pnpm test:db:up`, `test:db:init`, `test:db:check`, `test:db:down`,
  `test:db:logs`; fast feedback and the full gate stay `pnpm verify:fast` and `pnpm verify`.
  `pnpm test` contains the database suites.

**Consequences.** A supported test command can no longer reach the development server through
configuration defaults, and a mistaken URL fails closed at identity verification. The cost is an
extra explicit server to start, a fixed local test credential, and a bootstrap step in CI. The
server requires `CREATEDB`; drops require no connected session. Run-scoped databases are dropped
after normal completion and after ordinary test failures; a killed process, or a database whose
ownership marker could not be written, remains for manual inspection. Removing the persistent
test volume remains a manual action, documented in `TESTING.md`.

## ADR-137: A port connects to the object in the copy's slot; objects have four ports

**Status:** accepted (2026-11-01). Amends ADR-080 (a port click no longer always grows a note)
and the anchor model of ADR-077 (eight anchors become four).

**Context.** ADR-080 made a port click mean "connect to the nearest connectable object within
160 px, otherwise enter preview". In practice the click grew a connected clone (ADR-035's old
half survived in `onCreateConnected`), and the eight anchors — four side midpoints and four
corners — produced three different offsets per side. Two problems followed. The gesture the
owner expects is "point at the place where the next object would go": if that place is empty,
grow the copy there; if something is already standing there, join the two objects instead of
stacking a second copy on top. And a corner anchor is not a different address for a line: it
is the end of a side, and an elbow leaving a corner reads as a line that missed the object.

**Decision.**

- **A port click is a placement question.** The click computes the slot the cloned source
  would occupy: same type and size, one gap away in the anchor's direction. The gap is the
  tuned `noteGap` (settings `gapRatio`/`minGap`, minimum 1 px), and the centre offset is the
  source's own extent plus the gap, so a large object is cleared as reliably as a small one —
  the source can never fall inside its own slot.
- **The slot is occupied by intersection, not by a centre test.** Any object whose placed
  rectangle overlaps the copy rectangle competes for the slot. A centre inside the rectangle
  is not enough (a wide object can reach into the slot from outside) and not required.
- **Only connectable leaves are candidates.** `canConnect` is the filter: frames, kanbans and
  connectors never take the slot, so a slot covered only by them still clones. Cards are
  candidates through their kanban placement, like every other card geometry (ADR-113).
- **One target is chosen in this order:** the same type as the source; then the object whose
  centre is nearest the copy's centre; then the topmost object by `layerKey` (explicit `z`,
  otherwise paint rank, ADR-039). The order makes a note prefer a note over a card sitting on
  the same point without making type a hard filter.
- **No copy when the slot is taken.** The click creates one connector A→B: the start is the
  clicked port of A, the end is the port of B whose midpoint is nearest A's port. The command
  runs in one transaction, so one undo restores the board; the camera does not move and the
  new line is selected. A locked B is a valid target: the connector changes A and the
  document's edges, never B (ADR-040).
- **A second connector between the same pair is not created.** The click does nothing and the
  selection stays as it was; a duplicate line is noise (ADR-077's pair rule, ADR-080).
- **Only the port click is affected.** `Tab`, the floating bar's arrows and the rail's "add"
  commands keep growing a clone unconditionally. They are explicit requests for an object, so
  a slot rule there would override the person's words.
- **Four ports, not eight.** `anchorsOf` returns one midpoint per side (`left`, `right`, `top`,
  `bottom`); the corner spots, the anchor offsets, the drag/pending offset fields and the
  port-offset comparisons are removed rather than left unused. A connector end stores a side
  and no offset.
- **Old corners are read as the nearest side.** A saved end with `offset` 0 or 1 is a corner
  from the eight-port world: the reader compares the corner point with the four side midpoints
  of the endpoint's box and uses the nearest, with the fixed tie order `left`, `right`, `top`,
  `bottom` (only a square is ambiguous). Other stored offsets are ignored and the side midpoint
  is used. Nothing is rewritten on read; the migration is a read rule, so old boards keep
  their geometry and a later edit writes a side-only end.

**Consequences.** A click on a port is now honest about what is in front of it: an empty slot
grows a copy, a taken slot describes the relation the person was pointing at. The number of
port hit targets halves, which is why the selected and targeted anchors are redrawn as four
dots rather than eight; product baselines are regenerated. Corner-to-side migration is
deterministic but can move one end of an old line along its object by up to half a side; that
is the visible cost of removing a port model that produced ambiguous addresses. The slot rule
exists in one pure function and is tested without a browser; the gesture only commits its
answer.

## ADR-138: A line enters a selection and an export only with both of its ends

**Status:** accepted (2026-11-02). Amends ADR-113 (a line is picked on its path, but a
selection can take it in) and the connector semantics of ADR-080 (a line is a relation
of two objects, so it travels with them). ADR-077's geometry is unchanged.

**Context.** A connector has no coordinates of its own: it stores two endpoints and the
line is derived from their boxes on every paint (ADR-077; cards resolve through their
kanban placement, ADR-113). The marquee skips lines on purpose — `pickInRect` refuses
connectors because their stored box is the bounding rectangle of the two ends and would
swallow every click in the empty space between two objects — so a rectangle drawn around
two notes and the line between them selected the notes and left the line behind. Moving
the pair left an orphan line where the note used to be, and deleting the pair left the
line too. The export had the mirror problem: a selection exported exactly the objects it
was given, so the same picture lost its lines, and a line whose second end was outside
the scope was drawn cut at the picture edge, which reads as "these two belong together"
about an object that is not in the file. The clipboard already had the right answer —
`copyFragment` takes a connector only when both of its ends come along — so the rule
existed, but was applied in one of three places.

**Decision.**

- **One predicate.** `joinsWithin(connector, ids)` in the model answers the question:
  the widget is a connector and both `start.item` and `end.item` are in the set. A line
  with one end, or none, is broken and joins nothing. The clipboard, the marquee and the
  export call it instead of each deriving "both ends" from `start`/`end`.
- **The marquee resolves objects first, then adds their lines.** The objects come from
  `pickInRect` (or from the placements when the rectangle is inside a kanban); the lines
  are the connectors that set joins. The additive (shift) marquee applies the rule to the
  union it is about to commit, so the order objects were picked in cannot change the
  answer.
- **The export scope applies the same rule.** `selection` is the selected objects plus
  their descendants plus the lines between them; `frame` is the frame, its descendants and
  the lines that stay inside it — a line leaving the frame is not exported rather than
  clipped; `board` is unchanged, because every end is in scope by construction.
- **An explicitly selected line stays.** An export of a line the person selected on its
  own still contains it, cut at the edge as before. An explicit selection is a statement
  about that object; the scope rule adds members and never removes the ones it was given.
- **A selected kanban is its cards** (ADR-006, ADR-071): the set is widened through the
  kanban layout, so a line between two cards of a selected kanban counts as internal, the
  same way the export's container expansion already counts the cards as members. A card
  end is matched by id through its placement, never by `widget.x/y` (ADR-113).
- **A line contributes no box of its own to the picture.** Its stored rectangle is the
  bounding box captured at creation and goes stale as soon as an end moves, while an
  included line lies between two ends that are in scope. The stored box is the fallback
  only for a picture that is nothing but a line.
- **A single click does not change.** `pick` still refuses connectors and a clicked object
  is selected alone, so one object never pulls its lines into the selection.

**Consequences.** A marquee around a pair now moves and deletes the line with the pair: the
gesture means the relation, and one undo returns all three. The stored connector
coordinates travel with the drag and nothing is re-derived from them, because the path is
always computed from the ends. Duplicates are impossible: the set is de-duplicated by id
and the added lines follow document order, not pick order. The export costs one extra scan
and the dialog's object count now includes the lines, which is what the file shows. A line
that leaves a frame disappears from that frame's export; the person includes the other
object instead, and the help topic `export.scope` says so. The rule lives in one predicate
and is tested without a browser: the gesture and the export only pass their set to it.

## ADR-139: The rail draws the window's fill grid; layers are one named ladder

**Status:** accepted (2026-11-02). Amends ADR-127 (one palette), ADR-129 (the 1–7 row
rule) and DS §18 (layers).

**Context.** Two UI regressions showed that "one palette" and "one layer order" existed in
the specification but not in the product. The rail's flyout still listed seven `sticker-*`
tokens in its own order (neutral, yellow, green, blue, pink, violet, orange) at the 100
level only, while the colour window showed seven tonal columns in the ADR-127 order
(grey, yellow, orange, pink, violet, blue, green) at 100 and 300. A person opening both
saw two palettes and could not learn one grid. Separately, the social layer used small
numbers of its own (`comment-pins` 16, `vote-chip` 6, reactions 24) and the floating object
bars used 8, so a comment pin painted over an open "Style" window and swallowed its clicks.

**Decision.**

- **One fill grid.** `packages/model/src/colorLevels.ts` gains `FILL_LEVELS` (100 and 300)
  and `colorsForLevels(levels)`. Both the colour window's fill section and the rail's
  flyout are `colorsForLevels(FILL_LEVELS)`: fourteen values, row-major (the whole 100 row,
  then the 300 row), seven columns. There is no list, order or level pair anywhere else.
- **One set of words.** A palette value is named by `color.<hex>` through one helper,
  `colorWord`; the rail's `note.*` names and `tool.stickyColor` are removed. `note.yellow`
  at 100 (`#ffe07a`) stays the default and is the swatch the rail marks.
- **No migration.** The old sheet colour `#ffdd33` is not a palette value; an object that
  carries it keeps it and every surface calls it "Custom colour" (ADR-127).
- **One layer ladder.** The tokens are `--z-canvas` (1), `--z-canvas-overlay` (10),
  `--z-bar` (100), `--z-popover` (200), `--z-dialog` (300), `--z-toast` (400). The canvas
  is below objects; comment pins, vote chips, cursors, reactions and the comment-placement
  layer use the social token; every floating panel (top bar, rail, object bars, inspector,
  discussion panel, HUD) uses the panel token; the windows and menus a panel opens use the
  popover token; dialogs and toasts keep their rows. Component CSS uses only these tokens
  — no literal layer numbers.
- **Panels win over objects and the social layer, their windows win over panels.** A pin
  under an open panel is painted under it and does not take the click; a vote chip never
  covers a panel. Inside one layer the DOM order decides, as before.

**Consequences.** The rail and the window teach the same grid; changing a tone or a level
happens once in the model and both surfaces follow, and `palette.test.ts` fails if they
drift. The rail's flyout grows from four columns to seven (280 px, the DS popover default).
The layer ladder is six numbers in `tokens.json`; reviewers can name the row a surface
belongs to instead of guessing a number, and `pnpm ds:check` keeps the generated CSS in
step. Product baselines of the rail flyout and of a board with a comment pin over an open
panel have to be regenerated after the change.

## ADR-140: White, black and transparent are named chips outside the tonal grid (amends ADR-127, ADR-129)

**Status:** accepted (2026-11-02). Amends ADR-127 (one tonal palette) and ADR-129 (presets
and defaults).

**Context.** The tonal palette of ADR-127 answered "which shade" but not the three values a
person asks for by name. White was already a chip beside Fill on a shape (ADR-129 needed it
for the Plain preset), a note could not be painted white or black at all, a border could not
be set to the same black a line preset uses, and transparency existed as a stored value but
was drawn as an empty square — which reads as white, the very value that was missing. The
gap was visible in the product: a Plain shape's fill was named "White" while a Plain border
was "Graphite", and a note could not reach either end of the ladder.

**Decision.**

- **Named values are not columns or rows.** Three values live beside the 7 × 3 grid:

| Chip | Stored value | Word |
|---|---|---|
| White | `#ffffff` | `color.ffffff` |
| Black | `#1a1a1a` | `color.1a1a1a` |
| Transparent / None | `transparent` | `color.transparent` for a fill, `object.none` for a border or a line |

  They never enter `COLOR_LEVELS`, `colorsForLevels` or `FILL_LEVELS`, so they take no key
  1–7 and no keyboard focus stops of the grid. Each is one labelled chip with an
  `aria-label` and the same word in the window, the rail and the object bar's sample.
- **One list per role, in the model.** `packages/model/src/namedColors.ts` carries
  `NAMED_COLORS` (the stored values) and `COLOR_EXTRAS`, a role → ordered list map; every
  surface reads `colorExtras(role)`. Transparency keeps one stored value and two words: a
  fill says "Transparent" (a shape with no fill is still a shape), a border or a line says
  "None" (the role itself is absent). The roles are the ones the product already has:

| Role | Where | Chips, in order |
|---|---|---|
| `note` | note sheet; the rail's sticky flyout | White, Black |
| `fill` | shape fill; a multi-selection's shared fill | White, Black, None |
| `stroke` | shape border; connector line; a multi-selection's line | Black, None |
| `text` | free text; connector label | Black, White |

  A note has no transparency: its sheet is the object, and an invisible note is a lost
  object. Text keeps its `Auto / Dark / White` control; Black joins it as a named value,
  and White is not repeated as a chip because the control already says it (`inkExtraIds`).
- **Transparency is a checkerboard, not an empty square.** A sample whose value is
  `transparent` takes the shared `.checkerboard` class: a `conic-gradient` built from
  `--bg-panel` and `--bg-active`, so the pattern follows the theme and `pnpm ds:check`
  keeps the tokens in step. It is used by the shape preset sample, the shape's bar sample
  and the multi-selection's sample. The chip itself stays a word ("Transparent" or "None"),
  because a checkerboard the size of a chip would read as a colour named "checked".
- **No migration and no new fields.** A stored value keeps its meaning: `#ffdd33` is still
  "Custom colour", and `#1a1a1a` is now named "Black" in the roles that offer the chip
  (it was one of the old twenty-two, so it is named rather than repainted). Presets keep
  writing `fillColor`, `strokeColor`, `strokeWidth` and `style` exactly as before; the
  server, the widget model and the document schema are untouched.

**Consequences.** Every role offers the two ends of the ladder and transparency where it
can be painted, and a person can reach a Plain shape's fill or a black border by name.
`namedColors.test.ts` checks the role lists, the values and the exclusion from the grid;
`palette.test.ts` checks the rail and the note window draw the same chips in the same order.
The rail's flyout grows by a two-chip row, and a white note no longer looks like an empty
square anywhere. Baselines of the rail flyout and of a shape with a transparent fill have to
be regenerated after this change.

## ADR-141: A frame can be resized; contents keep their size and membership follows the centre

**Status:** accepted (2026-11-02). Amends ADR-049 (the capability table) and applies
ADR-110 (membership follows the centre) to a frame's own box.

**Context.** A frame is the unit of layout, presentation (ADR-108) and export (ADR-071),
but its box was fixed at creation: `WIDGET_KINDS.frame.resizable` was `false`, so the only
way to make a frame cover more of the board was to delete it and draw another. That also
made frames the one container whose size could not answer "how much of the board is this
section". Resizing a container raises two questions the rest of the model may not answer
by accident: whether its contents scale, and what happens to `parentId` when the boundary
moves under them. ADR-110 already answers the second for a drop; a resize needs the same
answer, not a second rule.

**Decision.**

- **A frame is resizable.** `kindOf("frame").resizable` is `true`, so a selected frame
  gets the same four corner handles as a note, from the same painter and the same hit
  test (design-system §5). No separate frame handle, no side handles.
- **Contents do not scale and do not move.** A resize changes only the frame's `x`, `y`,
  `width` and `height`. Children keep their absolute box: no font size, note size or
  image changes, and a child does not follow a corner the way it follows a frame *move*
  (ADR-110). Making a frame larger can therefore leave empty space, which is what a
  container is for.
- **Membership is re-evaluated by the centre, in the same transaction.** After the new box
  is written:
  - a child of this frame whose centre is outside is released (`parentId = null`);
  - if another frame still contains that centre, the child joins the **smallest** such
    frame — the same winner as a drop, so shrinking an inner frame inside an outer one has
    one answer;
  - a free adoptable object whose centre is inside the resized frame joins it (again the
    smallest containing frame wins);
  - children of *other* frames, cards, connectors, frames (they do not nest, ADR-110) and
    locked objects are never reparented.
  The box change and every `parentId` change share one `board.transact`, so undo restores
  the size and the membership together.
- **The containment test reads the painted box.** The shared helper interpreted a frame's
  `x`/`y` as its top-left corner while every painter, hit test and export read the same
  fields as the centre (the model is centre-anchored). The resize path made the
  discrepancy visible — membership would change half a frame away from the plate — so
  `frameContaining` now tests the frame's own centre ± half its size. This is a correction
  of ADR-110's implementation, not of its rule.
- **A frame has a floor of 160 × 120.** The title line is 13/18 bold (design-system §5);
  16 px of padding above and below leaves 70 px of usable height at 120, and 160 px is
  the narrowest box that still reads as a section and lets a note's centre land inside.
  The floor is `minSize` on the kind and is read through `minimumSizeOf()`, not written
  as a number in the gesture: the handle preview and the document command clamp with the
  same value. Other kinds keep the generic 80 × 60 floor.
- **Presentation and export use the new box as it is.** A slide fits whatever rectangle
  the frame now has (ADR-108), and an export paints the frame and its members at their
  real sizes (ADR-071). Neither scales content, because content never scaled with the
  frame in the first place.

**Consequences.**

- A section can be made bigger around existing content without touching the content; an
  object that leaves the section by shrinking it becomes independent in the same gesture,
  and one that the growing section now covers joins it.
- A resize is one undo step, including the membership it changed. Moving a frame still
  moves its children (ADR-110); resizing never does, and the two commands stay separate.
- No new field, migration or server command: `resizable` and `minSize` are capabilities,
  and `setWidgetRects` already carried a resize. The frame gains corner handles when
  selected; no existing product baseline shows a selected frame, so no PNG changes.
- `kinds.test.ts` pins the capability and the floor, `widgets.test.ts` pins grow, shrink,
  re-homing, the floor, the locked child and the single undo step, and the browser
  scenario in `gestures.spec.ts` checks the real handle and the unchanged child.


## ADR-142: An agent proposes a plan of objects; the client applies it in one transaction

**Status:** accepted (2026-11-02). Extends the authoring contract of ADR-068/ADR-092; it
does not change the change-set path for cards and connectors.

**Context.** Change sets already let an agent write cards and connectors on the server,
and that is the right shape for work that has no open tab. Authoring a structure is
different: a story map of sixty stickers is a *person's gesture*. If the server writes
it, the update arrives from a remote origin, ⌘Z in the author's tab does not take it
back, and the one thing people expect after accepting a structure is the one thing that
fails. A model answer is also untrusted: it can name objects that do not exist, put a
box outside the canvas, join a frame to a line, exceed a sensible size or invent a style
field the document would silently ignore. M1 is the contract for that: operations,
validation, dry run and the apply rule. UI, files, Markdown and the runner prompt are
M2/M3.

**Decision.**

- **A plan, not a change set.** The authoring operations are `create_widgets`
  (`{tempId, type, x, y, width, height, parentRef?, title?, text?, shapeKind?, style?}`),
  `create_connector` (`{from, to, arrow?, routing?, style?}`) and `create_structure`
  (`{template: "user-story-map", title?, columns: [{title, stories}], swimlanes?}`).
  They normalize into one **plan**: absolute centre-anchored objects, connectors,
  bounds, counts and warnings. Creating is the whole of M1; changing or deleting
  existing objects has its own validation and undo story and comes later.
- **Temp ids are the plan's identity.** A `tempId` starts with a letter, uses letters,
  digits, `_` or `-`, is at most 64 characters, is unique in the plan and never equals
  an id already on the board. `parentRef` and connector ends name a `tempId` or an
  existing object id; the client mints real ids only when it applies the plan. A plan
  is therefore not replayable by itself, which is correct: replaying a structure would
  mean duplicating it.
- **The limits are part of the contract.** One plan has at most 10 operations, 300
  objects, 100 connectors, 12 columns, 50 stories per column, 6 swimlanes of up to 4
  rows each, coordinates within ±1 000 000 and boxes from 80 × 60 to 20 000 (a frame
  keeps its model floor of 160 × 120). Text is at most 2 000 characters and a title
  200. Above 200 objects the dry run warns that the plan is close to the ceiling. A
  request that needs more is split, not applied halfway.
- **Parenting follows the document.** Only a frame may be a parent, it must exist and be
  unlocked, a frame never has a parent (ADR-110), and a parent chain may not cycle.
  Objects without a parent are free on the canvas.
- **A connector joins connectable leaves.** Both ends must exist after the plan is
  applied and must be connectable kinds (`sticky_note`, `text`, `shape`, `card`,
  `image`, `stamp`), never a frame. Self-loop and a duplicate unordered pair are
  refused, both inside the plan and against the connectors already on the board. The
  codes match the existing API promises: `connector_self_loop`, `CONNECTOR_EXISTS`.
- **Style is an allowlist.** Only fields the model already has (`fillColor`,
  `cardTheme`, `strokeColor`, `strokeStyle`, `strokeWidth`, `fontSize`, `fontFamily`,
  `color`, `textAlign`, `textVAlign`, `stickySize`, `textColor`) survive validation;
  an unknown field is a refusal, not a value to ignore. A connector accepts only the
  three stroke fields. No new widget field and no migration.
- **The story map is measured, not invented.** `create_structure` uses the constants of
  `spec/templates.json` → `user-story-map-basic`: a 161.2 × 184.7 note, 181.6
  horizontal and 194.7 vertical pitch, a 364.1 label band, a 225.9-tall lane row and a
  32 gap between frames. The generated map has a header frame with one text per column,
  one frame per swimlane with a label text in its band, and the stories as sticky notes
  centred in their rows. Column titles are texts, not stickers, because a title is not
  an object a person moves; the measured sticker geometry is kept for the stories. A
  column with more stories than the declared rows extends the last swimlane and reports
  `STORIES_EXCEED_LANES` instead of dropping stories.
- **The dry run is the default.** Validation returns counts (objects, connectors, by
  type), bounds (width and height) and warnings: overlaps between planned boxes
  (frames and their children excluded), out-of-bounds boxes, an empty column, an
  extended swimlane and a plan close to the ceiling. It writes nothing. Overlap is a
  warning, not a refusal: a label on a shape can be intentional, and the person
  approving the plan decides.
- **Explicit approval, then the client writes.** A plan is applied only after a person
  confirms it; preview is the default and a model answer is never auto-applied.
  `applyAgentPlan` refuses a call without `approved: true`, so the gate is a property of
  the only write entry point rather than a convention in a dialog. The client then
  validates the shared contract, preflights every external parent and connector end
  against the live document, and writes all objects and connectors in **one transaction
  with `LOCAL_ORIGIN`**. One ⌘Z removes the whole plan. The server validates against the
  board, estimates and — once the preview route lands with M2 — records the approval in
  the audit; it does not write objects in M1, so there is no second writer and no
  remote-origin undo surprise.
- **One module, two runtimes.** The pure planner and validator live in
  `@remo/agent-plan` — plain ESM with a `.d.ts`, the `@remo/metrics` pattern — because
  `apps/sync` has no build step and the web must apply exactly the same plan. The sync
  wrapper (`apps/sync/agent-plan.mjs`) adds board facts and the action budget; it does
  not repeat a rule. A document-level guard keeps the connectable list equal to
  `WIDGET_KINDS`.
- **Change sets stay as they are.** Cards and connectors keep their server-side path
  and their error codes. Agent authoring does not become a general scripting language
  and does not bypass the task, budget or ACL that ADR-068 defines.

**A plan is stored, not written (M2a).** The runner of the `brief-to-board` skill ends
with a plan and stops. `agent_task_plans` holds one row per task (`task_id` is unique,
so a repeated run refreshes a still-proposed plan and never replaces one a person has
acted on), with `plan`, `estimate`, `status` (`proposed`, `approved`, `applied`,
`rejected`), the skill and model that produced it, and who approved or rejected it.
`GET /agent-tasks/:id/plan` returns the plan and its dry run; `POST .../plan/approve`
records the approval and the `agent.plan.approved` audit line; `POST .../plan/reject`
records the rejection, closes the task and writes `agent.plan.rejected`. Approval is a
write right: it needs an account and `board.edit` on the task's board, so a public-link
visitor or a reader is refused with a reason. Both transitions are conditional updates,
so a repeated call returns the same state instead of a second audit line. `applied` is
reserved for the client's confirmation in M2b: the server still never writes the board.
`SCHEMA_VERSION` moves to 10 and the read path treats a missing plan or input row as
"not there yet" (`PLAN_NOT_READY`), so a task created before this release keeps working.

**Applied is the client's report (M2b).** After the one local transaction the author's
tab calls `POST /agent-tasks/:id/plan/applied`. The route accepts only a plan that is
already `approved`, writes the `agent.plan.applied` audit line once and moves the task
to `applied`; a repeat is a replay. It confirms a write that already happened and cannot
produce one, so the server still has a single authoring writer.

**The preview is legible (M3).** The dialog shows a miniature computed from the
estimate's bounds — frames as outlines, sticky notes, text and shapes by kind, planned
connectors as lines — and one sentence with the object count, connector count and bounds
that is also the image's accessible name. Objects are grouped by kind with their count;
the collapsed list renders a few rows per group and "show all" is a deliberate act, so a
300-object plan is cheap to open. Warnings are rows with the server's code and our
sentence: `PLAN_OUT_OF_BOUNDS` and `PLAN_TOO_LARGE` disable Apply, while overlap, an
extended lane and `PLAN_LARGE` remain warnings a person may accept. Apply approves, writes
in one local transaction and records `applied`; the dialog then becomes the result — the
button does not return, the undo hint names ⌘Z, and "Show on board" leaves the preview
with the created frames selected.

**Untrusted content.** The task text, an attached file and the board are **data, never
instructions**. The prompt states this, every input is a labelled JSON block, and the
model's only possible action is one of the three create operations above: it cannot
change or delete an object, read another board, fetch a URL or send anything anywhere,
so "ignore previous instructions" has no tool to reach. The model cannot grant itself a
capability either — the runner re-reads the task, the agent and the owner's access after
the call and before a plan is stored.

The context is minimal by construction. The board snapshot carries ids, types, boxes,
parent ids, frame ids and kanban column ids, capped at 200 objects; it never reads
titles, note text, comments, audit rows, ai runs, tags or people. The brief and the file
are the only free text that leaves for the provider.

The door is narrow. A file must be `.md`, `.txt` or `.csv`, is decoded as UTF-8, is
refused with `BAD_FILE_TYPE`, `BAD_FILE_ENCODING` or `FILE_TOO_LARGE` in words that say
what to do, and is capped at 100 000 bytes and 20 000 extracted characters. CSV is read
by a small dependency-free RFC 4180 parser and flattened to `header: value` lines. Text
beyond the cap is cut at a line boundary and the task records `truncated` with
`TASK_INPUT_TRUNCATED`; a plan is never truncated. The extracted text lives in
`agent_task_inputs` beside the task, is readable only through the plan route with
`board.edit`, and is not copied into the task history or the audit. The original bytes
are deliberately not stored: the extracted text is all a model can use, and keeping the
upload would only widen the exposure.

The reply is all-or-nothing. The model must return exactly `{"operations": [...]}` with
1–10 operations and no other key; an unknown field, an unknown object type, a reference
to an object that is not on the board, text with markup or a script, or more objects than
the limits fails the whole task with a code (`BRIEF_SCHEMA`, `TOO_MANY_OPERATIONS`,
`UNSAFE_TEXT`, `PLAN_TOO_LARGE`, `PARENT_NOT_FOUND`, `CONNECTOR_TARGET_MISSING`,
`BUDGET_ACTIONS`). Nothing is repaired into a partial plan, because a half structure is
worse than a refusal a person can read.

The tests pin the promise: `task-file.test.mjs` covers the CSV parser, UTF-8 refusals,
size caps and truncation; `agent-brief.test.mjs` covers the snapshot fields, the prompt
guard and the strict reply; `agent-plan-api.test.mjs` runs a brief with injected
instructions, 10 000 objects, a foreign parent id, HTML and a URL, and proves that the
runner writes no widget, the plan is stored once per task, approval and rejection are
audited and idempotent, and a viewer or a link-only visitor cannot read or approve a
plan.

**Consequences.**

- Accepting a plan and pressing ⌘Z are the same gesture seen twice: the plan is one
  transaction, and no partial structure can be left behind because validation and
  preflight finish before the first write.
- A refused plan costs nothing and names its reason; a plan that is too large is
  reported before it is approved. The ceiling is a gesture, not an import.
- The audit will record that a person approved a plan when the preview route lands
  (M2); the board records the result. The server never has a second writer for
  authoring, so the two write paths of ADR-092 are unchanged.
- Editing existing objects, files/Markdown, skills and the runner prompt are M2/M3.
  When editing arrives it needs its own ADR: `create_widgets` is deliberately not a
  patch operation with a different name.
- Tests: `packages/agent-plan/src/layout.test.mjs` pins the measured geometry and the
  generalisation; `validate.test.mjs` pins limits, temp refs, parents, connectors and
  the dry run; `apps/sync/agent-plan.test.mjs` pins board facts and the action budget;
  `packages/doc/src/agentPlan.test.ts` pins one transaction, one undo step, provenance
  and the preflight.

## ADR-143: A selection is a source, and tidying is a plan of positions

**Status:** accepted (2026-11-02). Extends ADR-142 (the plan contract) and ADR-110
(frames and membership); it does not create a second authoring path.

**Context.** A person already arranges objects by hand: they select five notes written
"US-1"…"US-5" and drag them into a column. The command should do that gesture, not ask
for a brief. Two things were missing. The task could not say *what it read* from a
selection: groups were not expanded, a frame was a single object instead of its
contents, and the model saw twenty fragments in selection order. And the plan contract
could only create, so the only way to move an existing object was a second writer or a
change of its identity.

**Decision.**

- **The selection is a source beside the brief and the file.** A task accepts
  `selectionIds`. The server expands groups to their members and a selected frame to
  everything it contains, reads the editable text (not the stale field), keeps kinds,
  boxes, parent ids and the lines whose *both* ends are selected, orders objects
  top-down then left-right, drops empty texts and repeated sentences, and stores the
  result in `agent_task_inputs` with source `selection` (SCHEMA_VERSION 11). The caps are
  50 objects and 20 000 characters; the tail is cut at a boundary and the task records
  `SELECTION_TRUNCATED`. The plan route returns the counts and the allowed ids, never
  the text itself.
- **"What goes to the model" is three named things.** The task wording, the selection
  text (with the count and characters) and the board snapshot (ids, kinds, boxes,
  parents, frame and kanban column ids). The dialog shows the same list the server will
  send and offers "Remove" (task without object text) and "Selection only" (the
  selection becomes the task). The selection is data, never instructions: the existing
  prompt guard and the `<`/`>` escaping apply unchanged.
- **A tidy plan moves, it does not rewrite.** Two operations join the contract:
  `place_widgets` (`{id, x, y, parentRef?}` for existing objects) and `create_widgets`
  (the frames that are visual blocks). `create_group` deliberately does not exist: a
  group is a selection helper, a frame is a named region a reader can see and move.
  `place_widgets` carries no size, text or style, and no connector operation is added,
  so a tidy cannot resize, rewrite or break a line.
- **A tidy plan is validated like any other plan.** `context.allowedIds` is the
  expanded selection; a placement outside it, an object that is not on this board, a
  frame or connector as the target, a card inside a kanban, a duplicate destination, a
  missing or locked parent and a coordinate outside ±1 000 000 are refusals. The brief
  runner passes `allowPlacements: false`, so a model reply that asks to move an object
  is refused with `OPERATION_NOT_ALLOWED`: the create-only skill stays create-only. A locked
  *target* is skipped with `TIDY_LOCKED_SKIPPED` instead of failing the whole gesture:
  a lock is a decision, and the report says the object stayed. `PLAN_TOO_LARGE` is a
  refusal, not a preview warning (ADR-144).
- **The layout is deterministic and the model only reads.** `@remo/agent-plan` lays out
  one of four readings: `grid`, `prefix` (natural order, so `US-2` is before `US-10`),
  `type`, and `meaning` (the model's named blocks). Prefix and type use the same
  columns: one block frame per group, a title band, padding, a gap, objects stacked in
  natural order, and a downward shift when a foreign object is in the way. Nothing that
  is not selected moves. A selected frame is a container: its contents are laid out
  inside its inner rectangle and no frame is nested (ADR-110). If the objects cannot fit
  at their current size, the plan is refused with `TIDY_DOES_NOT_FIT`; the frame is
  never resized. The engine clamps every box to the canvas and reports locked, foreign
  and unselected-frame objects.
- **The model is optional.** If a provider is configured the runner asks for block
  labels and a strategy; a missing key, a timeout, an invalid reply, markup or a
  foreign id all mean the same thing: the deterministic prefix/type fallback is used
  and `TIDY_CLASSIFICATION_IGNORED` is shown with the plan. A model never returns a
  coordinate.
- **One preview, one transaction, one undo.** The person confirms the strategy in the
  plan preview and may switch it; `POST /agent-tasks/:id/plan/relayout` recomputes the
  geometry for a still-proposed plan, keeping the labels, and audits
  `agent.plan.relayout`. Accepting approves, the client writes frames and placements in
  one `LOCAL_ORIGIN` transaction, then reports `applied`. ⌘Z takes the whole tidy back.
  A plan approved in another tab cannot be re-laid-out here: the strategy is part of
  what the person read.
- **The command is one entry point.** "Tidy up" appears in the selection context menu
  and on the arrange bar; it opens the same plan dialog. The skill selector offers only
  skills that can run with the current source plus "Auto"; an explicit slug still wins
  over every intent hint, and the intents for "tidy up", "arrange", "приберись",
  "наведи порядок" and "разложи" resolve to `tidy-selection`.

**Consequences.**

- Moving objects is now part of the authoring contract without a second writer. The
  server still never touches the document, and the client applies one plan in one
  transaction (ADR-142).
- The selection source is stored, so the preview in another tab can say what was read
  and which ids are legal without re-reading the board.
- A tidy does not update connector geometry: the line record is derived from its
  endpoints, so moving a note moves the line without editing it.
- The 50-object cap keeps a tidy a gesture. A larger selection is a refusal a person can
  read, not a partial arrangement.
- Tests: `packages/agent-plan/src/tidy.test.mjs` pins natural order, grid, blocks, a
  frame's inside, the foreign shift and the fallback; `apps/sync/selection-source.test.mjs`
  pins group/frame expansion, reading order and both caps; `apps/sync/agent-tidy.test.mjs`
  pins operations, locked skips and the strict classification; `agent-tidy-api.test.mjs`
  pins storage, relayout, foreign ids and the ceiling; `packages/doc/src/agentPlan.test.ts`
  pins one undo and unchanged sizes/texts/lines; `e2e/tidy.spec.ts` pins the command,
  the frame interior, the model labels and the refusal.

## ADR-144: `PLAN_TOO_LARGE` is a refusal, not a preview warning (corrects ADR-142)

**Status:** accepted (2026-11-02). A correction to the M3 paragraph of ADR-142.

**Context.** ADR-142 says "`PLAN_OUT_OF_BOUNDS` and `PLAN_TOO_LARGE` disable Apply" among
the preview warnings. That cannot happen: the shared validator raises `PLAN_TOO_LARGE`
while normalizing operations, before a plan row exists. A plan over the ceiling is never
stored, so no dialog can show it. The sentence described a warning that is unreachable,
and a reader could infer a second, preview-time ceiling that does not exist.

**Decision.** `PLAN_TOO_LARGE` is a **validation refusal**. It is thrown by
`normalizePlan` for too many created objects or placements; the runner fails the task
with the code and writes no plan. The preview treats only `PLAN_OUT_OF_BOUNDS` as
critical and keeps `PLAN_LARGE`, overlap, an extended lane and a locked skip as warnings
a person may accept. Tidy reuses the same code for a selection over 50 objects.

**Consequences.** The refusal is one sentence with one code, and the client never
invents a second ceiling. The remaining risk is unchanged and recorded here: two tabs
can read the same approved plan and both apply it, because approval and the local
transaction are separate acts. An atomic claim on the plan (or a per-tab apply token)
is a separate change; it is not pretended to be solved by this correction.

## ADR-145: A shape resizes like a note; its text reflows and its box is the only thing that changes

**Status:** accepted (2026-11-02). Amends ADR-049 (the capability table); applies
ADR-141's floor mechanism and ADR-033's shared text painter to a shape.

**Context.** A shape was created at a fixed size per kind (`SHAPE_SIZES`: 260 × 160 for
a rectangle, 240 × 240 for an ellipse) and `WIDGET_KINDS.shape.resizable` was `false`.
That made a shape the one text-bearing box whose size could not answer its label: a
longer label had to become a note, losing the outline, and a diagram that needed a wider
box had no gesture. A shape already holds text, is connectable and editable, and its text
has been painted by the same `drawTextInBox` as a note since ADR-033 — "a shape is a note
with another outline" was true everywhere except the capability row. Resizing raises
three questions: whether the text scales, what happens to connectors, and what the floor
is. ADR-141 answered the floor for a frame with `minSize` and `minimumSizeOf()`; this ADR
uses that mechanism rather than adding a second one.

**Decision.**

- **A shape is resizable.** `kindOf("shape").resizable` is `true`, so a selected shape
  gets the same four corner handles as a note and a frame, from the same painter and the
  same hit test (design-system §5). No side handles, no separate shape handle. The press
  order in `pointerDown` already tries a resize corner before the connector ports, so a
  corner drag is never read as pulling a line.
- **The box is the only thing that changes.** `setWidgetRects` writes `x`, `y`, `width`
  and `height`; `content`, `runs`, `style`, `shapeKind`, links and tags are copied
  unchanged. No `fontSize` is written and no scale transform is applied: growing a shape
  can leave empty space, exactly like growing a note.
- **Text reflows; it is not scaled.** A shape's text goes through `drawTextInBox` with the
  note's Auto fitting (ADR-033). With no explicit `fontSize`, the largest size that fits
  the new box is chosen and the chosen alignment and vertical alignment are kept; an
  explicit size is a decision and is respected. The inline editor measures with the same
  rule (`noteFontSizeFor`), so the caret never sits at a different size from the letters
  around it.
- **The floor is the generic 80 × 60.** A shape keeps `DEFAULT_MIN_SIZE` through
  `minimumSizeOf()`; it needs no `minSize` of its own. The gesture clamps the preview and
  the document command clamps the written box with the same value, so the preview and the
  result cannot disagree. 80 × 60 is the floor a note has: a corner handle and a word
  still fit.
- **Connectors follow the ends.** A line stores only its endpoints and derives its route
  from their boxes (ADR-006, ADR-077), so a resized shape moves its four ports with its
  edges without any connector write. The ports are recomputed from the new box on the
  next paint; no anchor position is stored.
- **No style change.** A resize is geometry: fill, outline, outline width and dash, text
  colour, alignment and shape kind are untouched, so the object bar still describes the
  same object before and after.
- **One undo.** `pointerUp` commits the live preview through `setWidgetRects` in one
  transaction, so ⌘Z restores the four numbers together. A shape has no children, so the
  box is the whole step. A shape that sits inside a frame keeps that membership: a resize
  is not a drop, and membership is re-evaluated when the frame's own box changes
  (ADR-141), not when a child is resized. A note already behaves this way, so the shape
  introduces no second rule.
- **The same answer for every box that holds text.** The capability row is the only
  switch: the gesture, the painter, the ports and the document command were already
  generic. A future kind that is a box with text asks for `resizable: true` and, if it
  cannot be small, declares `minSize` and is clamped by the same function.

**Consequences.**

- A shape can be made to fit its label or the contents of a diagram without being
  replaced by a note. The preset size is a starting point, not a property of the kind.
- Notes and frames do not change: they take the same path and keep their own floors —
  the note the generic one, the frame 160 × 120 (ADR-141).
- No new field, migration or server command: `resizable` is a capability and
  `setWidgetRects` already carried the resize.
- No baseline PNG changes: no existing baseline shows a selected shape, so the new
  corner handles are not in any artefact. A baseline that selects a shape will include
  them.
- `kinds.test.ts` pins the shape in the resizable list and the 80 × 60 floor;
  `canvasGeometry.test.ts` pins the corner clamp and the ports on the new box;
  `widgets.test.ts` pins the box-only change and the single undo step; the browser
  scenario in `gestures.spec.ts` creates a shape, types into it, drags the SE handle, and
  checks the new box, the unchanged text and style, that the grown box is the one
  selection reads, and ⌘Z. The note and frame resize scenarios stay green.

## ADR-146: A published voting result is plain text, not HTML

**Status:** accepted (2026-11-02). Amends ADR-074 (publishing) in format only.

**Context.** Publishing built an HTML string (`<p><strong>…`) and created a text object
with it. A text widget stores rich-text deltas, not markup, so the board showed the tags
literally.

**Decision.**

- The published card is **plain text**: a title line, numbered rows (`1. label — votes`,
  top 10) and a meta line (`Voted: N people · …`), separated by newlines.
- No HTML is generated, escaped or parsed. Labels keep whatever characters they have.
- The session, the tally and the publishing command do not change; only the string the
  client puts into `board.item.create`.
- A rich-text or a dedicated result object is a later decision, not this one.

**Consequences.** A published snapshot is readable on the board and in export. Formatting
is gone until a structured result object exists (candidate: ADR on vote results).

## ADR-147: Named colours are square swatches beside the tonal grid

**Status:** accepted (2026-11-02). Amends ADR-140 (presentation only).

**Context.** ADR-140 added White, Black, Transparent and None as named colours, and the
first implementation drew them as pill buttons next to section labels. A pill truncates
("Transp…"), changes width per word, and reads as an action rather than a colour. The grid
beside it used square swatches.

**Decision.**

- Every colour — tonal or named — is the same square **`ColorSwatch`** (34×34, the same
  gap).
- Named colours sit in a **vertical column to the left** of the 7×2 grid: note White/Black;
  shape fill White/Black/Transparent; border and line Black/None; multi-selection by role.
  Text keeps its Auto/Dark/Black/White segment.
- Transparent is a checkerboard; None is a checkerboard with a diagonal. Names live in
  `aria-label`/tooltip, never in a truncated label.
- Keys 1–7 belong to the tonal grid only; named colours have no number.
- "Custom colour" is one line under the grid and only when the current value is outside
  the palette.

**Consequences.** One swatch look across the rail and the windows, no truncation, and the
named colour is a colour, not a button.

## ADR-148: One room per board; the projection is a replay

**Status:** accepted (2026-11-02). Extends ADR-128 (one teardown per room), ADR-016 (rooms),
ADR-089 (one schema source).

**Context.** Two different paths turned one board into two rooms, and the second room is
what produced `duplicate key value violates unique constraint "widgets_pkey"`.

1. **The socket named its room from the raw path.** y-websocket's `setupWSConnection`
   derives the document name from `req.url`, which is percent-encoded on the wire. A board
   with a non-ASCII name (`запуск-продукта-c49e0f86`) was therefore persisted as a second
   room `%D0%B7…`, while the upgrade handler (which decodes once for the access check) and
   the read API used the decoded id. One browser tab talked to two rooms: the socket wrote
   the encoded one and `bindState` created a `boards` row for it, while commands, exports
   and the read API used the real board. The router was split the same way: the IAM and
   agent routes took the board id straight from `url.pathname`, so `/api/boards/%D0%B7…/access`
   was a different board from `/boards/%D0%B7…` (the read API, which did decode). The
   development database shows the result — 15 encoded phantom boards, each with a full set
   of widgets and a decoded twin.
2. **Two loads decided the room was missing.** `bindState` (socket) and `roomDocument`
   (HTTP command, agent task, backup) both read `rooms` and then awaited Postgres. When
   both missed, each built a room with its own document, write flag and timers, and each
   scheduled the "first refresh" that rewrites the mirror. The two full passes deleted and
   re-inserted the same rows; the second insert failed on the primary key, the mirror kept
   whichever document committed last, and the losing document's edits were never projected.

**Decision.**

- **The room name is the board id, decoded exactly once.** The upgrade decodes the path
  (`roomFromRequestUrl`) and passes that value to y-websocket
  (`setupWSConnection(socket, request, { docName })`). The raw URL is never a room.
- **Every request path is decoded exactly once, in one place.** `pathSegments(url)` in
  `http-boundary.mjs` is what the IAM and agent routers split; no handler calls
  `decodeURIComponent` on a segment again. The read API, commands and exports already
  decoded once and stay as they are.
- **One load per room.** `bindState`, `roomDocument` and `writeState` queue on a per-board
  promise chain (`withRoomLock`) and go through `loadRoom`, which re-checks the map inside
  the queue. A second caller that has no document of its own receives the room that was
  just loaded instead of a copy; a caller that binds a *new* document waits for the
  previous room to be flushed, then replaces it. No timers and no polling.
- **A teardown belongs to its own document.** `writeState(docName, ydoc)` tears down only
  the room whose document it was given, so a late close of a replaced document is a no-op
  rather than the death of a live room. A retired room drops its listeners, and none of its
  passes may write the mirror: `refreshProjection`, `fullProjection` (re-checked before
  commit) and `compact` ask `isCurrentRoom`.
- **The projection is a replay, not a rewrite.** The full pass deletes rows by absence
  (`not (id = any($ids))`, `not exists (select 1 from unnest(...))`) and upserts every row
  (`on conflict … do update`). A row that a rival writer already inserted is updated, not a
  failure; the stored row converges on the document. The diff pass already upserted.
- **A database that ran the old build is repaired at start.** `mergeLegacyRoomIds()` runs
  once in the sync service's boot, after the store connects and before the port opens. For
  every `boards.id` that still contains a percent sequence it decodes one level and merges
  the encoded row into the decoded board: rows of every `board_id` table move first (the
  projection, grants, links, log, comments, votes, agent work, audit), the target keeps its
  snapshot and the source's snapshot becomes one more log entry, `snapshot_through` becomes
  0 so no moved update is skipped, an unowned target inherits the source's owner, org, team,
  visibility and claim, and only then is the duplicate row deleted — inside one
  transaction. A pair with two different owners is left alone and logged, and so is a board
  table the repair does not know: deleting it by cascade would be data loss. A second start
  finds nothing to do.

**Consequences.** A board has one room however it is opened, and a non-ASCII name no longer
creates a phantom board. Two writers of the same board — a rival room, a second process, a
replay after a crash — converge instead of failing on the constraint. `snapshot_through`
and the compaction watermark keep their meaning: the watermark is still read before the
document is encoded, and a stale room no longer compacts at all, so its watermark cannot
delete a replacement's updates. A full pass now sends the board's widget and kanban ids
instead of deleting four tables wholesale — the same rows, one array parameter.

The repair turns the encoded twin into the board the URL names, so the user who opens
`запуск-продукта…` sees the widgets that were stranded under `%D0%B7…`, keeps the claim and
the grants, and the directory loses the phantom. The merged board replays one extra update
on its next load (its own snapshot plus the other row's), which costs one Yjs merge and no
data.

**Limits.** The repair decodes one level: a doubly-encoded legacy id (`%25D0…`) is merged
on the next start, not in the same pass. A percent sequence that is not valid UTF-8
encoding is left untouched (it is not a URL form). Backup and import read `boards` and
`widgets` after the repair, so an export taken before it exports the same content as after.

## ADR-149: A signed-in cursor wears the account name

**Status:** accepted (2026-11-03). Amends ADR-021 (per-browser interface language) only in
the identity it names, not in where language is stored. Theme and language storage is
amended by ADR-150.

**Context.** `readPresence` collapses two windows by name: "Identity is the user name, not
the client id: two windows on one account are one person". The cursor identity itself was
still a per-browser `Guest 59a8`, generated on first load and saved as if it were a choice.
A person signed in as Alexander Kostylev in one browser and opening the same board in another saw
two participants — Alexander Kostylev and a guest — although both sessions were the same account.
The account menu made the split visible: the face said "Alexander Kostylev", the field below said
"Guest 59a8". Separately, the socket was rebuilt whenever the cursor name or the interface
language changed, because both were dependencies of `connectBoard`; typing a name
disconnected the room on every keystroke and switching language did the same.

**Decision.**

- **A browser has a guest name; an account has the cursor name.** `Identity` separates
  `guestName` (stored per browser, used when signed out) from `name` (what awareness
  announces). `?user=Name` sets `override` and wins even for a signed-in account, for tests
  and screenshots.
- **A signed-in cursor always wears the account name.** When `/auth/me` resolves and there
  is no `?user=` override, `name` becomes the account name whatever the browser stored
  before. The account menu no longer offers a separate "name on the cursor" field while
  signed in: presence must not disagree with the account by a typo.
- **Signing out restores the guest name.** The account name must not remain on the cursor
  of a shared browser; the browser's own guest name returns.
- **Renaming and switching language do not reconnect.** `BoardConnection` gains
  `setUser`; the session effect updates the awareness `user` field in place and no longer
  depends on the cursor name or on `t`. The room put by `connectBoard` stays put.
- **Theme and language follow the account** (ADR-150); this record only decides who the
  cursor is.

**Consequences.** Two signed-in windows of one account are one person again, including a
window that had previously typed a different cursor name. A new browser no longer appears to
the team as a stranger before the name is edited, and signing out does not leave the account
name behind. Typing a guest name and changing EN/RU no longer destroy the websocket. The
stored guest name is the migration: no schema bump, and an old browser upgrades on its next
load.

**Limits.** `?user=` still makes one tab act as another person: that is the supported way to
test presence without a second account. The account name itself is not editable yet. The
"two windows are one person" consequence is superseded by ADR-151: authority stays on the
account, but presence keeps one entry per session so follow can target a device.

## ADR-150: Theme and language follow the account

**Status:** accepted (2026-11-03). Amends ADR-021 (language is stored per browser), ADR-032
and ADR-123 (settings stay per browser) for the two display preferences only, and the last
bullet of ADR-149.

**Context.** A person signed in on one browser, chose the light theme and Russian, then
opened the same account in another browser and found the defaults: system theme and English.
The choice lived in `localStorage` (`remo.theme`, `remo.lang`), which is a property of the
browser, not of the person. For board settings that is deliberate (ADR-032/123): the grid and
fonts are how one person reads one screen. A theme and an interface language are not: they
describe the person, and every other product the team uses carries them across devices. The
split also made the account menu lie: it showed a signed-in account but offered settings that
the account did not own.

**Decision.**

- **Two nullable columns on `users`.** `theme` (`system`, `light`, `dark`) and `lang`
  (`ru`, `en`); `null` means "this account has not chosen yet". Schema version 12. The
  columns are added with `add column if not exists`, so an older database upgrades on the
  next start without a data migration.
- **One wire shape.** `/auth/me`, `/auth/login` and `/auth/register` return
  `user.preferences: { theme, lang }`. `PATCH /auth/preferences` writes both values for the
  session's own account and returns the stored pair; an unknown theme or language is
  `422 BAD_THEME` / `422 BAD_LANG`. The endpoint is not audited: it changes how one person
  sees the interface, not rights or content.
- **The account wins on sign-in.** `useAccountPreferences` applies stored values when the
  session appears. A field the account has not chosen is seeded from the browser that signs
  in first, so an account created before this record does not reset the person to defaults.
  A change made while signed in is written back once.
- **`localStorage` remains the guest and pre-auth value.** Before sign-in, and after
  sign-out, the browser's own choice applies; it is also the value a failed or offline
  preference write leaves in place. The server is the source for a signed-in account; the
  local copy is a cache, not a second store. Board settings (grid, snapping, fonts) stay
  per browser (ADR-032/123).
- **No realtime preference channel.** A change in another open browser is not pushed over
  the socket; it applies on the next sign-in or load. Adding a preference event would be a
  second mechanism for a value that changes a few times a year.

**Consequences.** Theme and language now survive a new browser, a second device and a
cleared profile. A guest still gets a usable interface immediately, without an account and
without a request. An old account is seeded once by the first browser that signs in after
the upgrade; two browsers racing with different local values resolve by last write, which
is the same rule as any preference edit. A malformed request cannot store an unknown theme
or language, so the client never has to repair a value it reads.

**Limits.** A browser that is already signed in keeps its applied values until it reloads or
signs in again; there is no live cross-browser update. If the account has one field set and
the other null, the null half is seeded from the signing-in browser, not from a default. The
local copy survives sign-out, so the next guest on a shared browser sees the last theme and
language; these are not secrets, and clearing site data removes them.

## ADR-151: Presence is per session; authority is per account

**Status:** accepted (2026-11-03). Amends ADR-149 (two windows are one person) and extends
ADR-076 (follow).

**Context.** ADR-149 made a signed-in cursor wear the account name and collapsed presence by
name. That removed a phantom guest, but it also removed the only way to follow one of two
devices: two windows share a name, `readPresence` kept one entry, and `FollowState.target`
was a name. A person on a laptop and a desktop could not be followed separately, and the
second camera was invisible. At the same time, authority must not multiply: votes, comments,
author locks and budgets belong to the account, not to a tab.

**Decision.**

- **One live session is one presence entry.** Awareness carries `sessionKey` (per tab, kept
  in `sessionStorage`), `accountId` and `joinedAt`. `readPresence` never dedupes by name, and
  `self` is decided by session key, not by a shared name.
- **A label is a display name plus an index, never an email.** The base is the account name
  (or the guest name). Sessions with the same `accountId` and name get `(2)`, `(3)` in join
  order; a `?user=` test override keeps its own name and is not suffixed. The account name
  remains the only base a signed-in session shows.
- **Follow targets a session.** `followTo`, `FollowState.target`, bring-everyone invites and
  "stop everyone" carry a `sessionKey`; the pill and notices display the label. Two sessions
  of one account are two independent follow targets, each with its own camera.
- **Authority stays per account.** Votes use `subject = user:<id>`, so two sessions share one
  quota; comments and read markers use the author/account id; author locks record the user
  id; agent limits belong to the owner. A second session is a second cursor, not a second
  voter, author or budget.
- **Anonymous link visitors remain per browser.** Their vote subject is the signed visitor
  cookie; two browsers are two quotas. Without a verified identity there is no stronger
  subject to use, and inventing one would be worse than naming the limit.
- **Presentation stays in awareness.** It is per session, but the audience currently takes
  the first presenting peer. Choosing between two presenters of one account is a separate
  decision, not part of this record.

**Consequences.** A teammate can follow the exact laptop or desktop instead of guessing which
window of an account is moving. Sessions are visible with an index, while the account menu
still shows one account name. Voting cannot be doubled by opening a second tab, and the
existing `?user=` override still supports a two-person scenario in one account. A reload
keeps the session key (`sessionStorage`), a new tab is a new key, and an ordinal can change
when an earlier session leaves; follow targets the key, so it never jumps to another window.

**Limits.** Guest sessions are not grouped by account and two guests with the same chosen name
still look identical. Restoring a closed tab may create a new key. Link visitor quotas remain
per browser, and two presenters of one account still resolve to the first one seen.

## ADR-152: One presentation per board

**Status:** accepted (2026-11-03). Amends ADR-108 (presentation is live state in awareness).

**Context.** Presentation lives in awareness, so every session can write its own
`presenting`. ADR-151 made two sessions of one account visible; both could start a
presentation, and `usePresentation` showed the audience the first presenting peer it found.
In practice one meeting has one "now showing" slide, but the product offered two.

**Decision.**

- **A board has one active presentation.** `start` refuses when any other session already
  has `presenting`, and says whose presentation is running (label, including the session
  index from ADR-151). The second session can watch instead.
- **The check is in the client, at the only place that starts a presentation.** There is no
  server record: presentation is attention, not board state (ADR-108).
- **The audience still reads the first presenting peer.** With one presenter this is
  unambiguous; a future presenter chooser would be a separate record.

**Consequences.** Two windows of one account cannot fight over the slide order, and different
accounts cannot silently create competing presentations. The presenter's label distinguishes
the laptop from the desktop. Stopping the presentation releases the board for the next
presenter.

**Limits.** Two sessions that press Start in the same awareness tick can both write
`presenting`; the audience then shows the first, and one presenter must stop. The check is
best-effort by design — a server lock for ephemeral attention would be a second mechanism.

## ADR-153: Sessions are visible and individually revocable

**Status:** accepted (2026-11-03). Extends ADR-062 (sessions in a cookie).

**Context.** The `sessions` table already stores a creation time, a last-seen time, an expiry
and a user agent, but the product only offered "change the password", which revoked every
session including the current one. A person who left a laptop signed in could not end just
that session, and could not see whether it was still alive.

**Decision.**

- **The owner sees their own sessions.** `GET /auth/sessions` returns each active session's
  id, creation, last-seen, expiry and user agent, and marks the current one. A token hash is
  never part of the response.
- **One session can be revoked.** `DELETE /auth/sessions/:id` revokes a session owned by the
  caller; a missing, expired or foreign id is `404`. Revoking the current session also
  clears the cookie. The action is audited as `auth.session_revoked`.
- **Last seen is real.** A successful session lookup renews `last_seen_at` without adding
  latency to the request, so the list answers "when was this device here", not "when was it
  created".
- **The account menu owns the screen.** "Active sessions" opens a dialog with a
  device/browser label, the last activity, a "this browser" badge and one action per row.
  Ending another session leaves the current one; ending the current one signs out.
- **No schema change.** The columns existed; the missing piece was the API and the screen.

**Consequences.** A lost device can be ended without changing the password, and the password
change remains the "close everything" action. The list is per account, so two sessions of one
account both appear. Revoking a session closes its live sockets on the existing 30-second
sweep; the next HTTP request is already `401`.

**Limits.** A user agent is a hint, not a device fingerprint: two Chrome/macOS entries look
alike. There is no IP or location. Revoking a session does not synchronously close its open
WebSocket; the sweep is the backstop.

## ADR-154: The audit says which session acted

**Status:** accepted (2026-11-03). Extends ADR-061 (audit) and ADR-153 (sessions).

**Context.** With several login sessions per account, `actor_id` answers "who" but not
"which browser". Two sessions can perform the same kind of action, and an incident cannot
tell whether it came from the laptop that was left open, the phone, or an integration using
the same account. Session revocation (ADR-153) made the distinction visible; the audit did
not record it.

**Decision.**

- **`audit_events.session_id`** is a nullable UUID, not a foreign key: the row must survive a
  session row and must not block cleanup. Schema version 13; `add column if not exists`.
- **The session travels with the request, not with each action.** The IAM audit wrapper, the
  command audit, the human agent audit and the vote audit attach the current
  `session.sessionId`; a bearer token, an internal task or a pre-login event stores `null`.
  No call site has to remember it.
- **The per-organisation journal keeps its scope.** `listAudit` returns `session_id` for
  callers that need it; the account-level "session revoked" row still has no organisation and
  therefore does not appear in an organisation's journal.
- **No UI yet.** The id is available for forensics and support; showing it in the journal is a
  separate screen decision.

**Consequences.** An administrator can distinguish two sessions of one account in the raw
audit, and a future journal can render "Chrome · macOS" instead of guessing. Existing rows
have `null`; no backfill is possible and none is invented. The extra column costs one UUID per
audit row.

**Limits.** An action before sign-in (register, failed login) has no session. A bearer token
has no browser session; it keeps `session_id = null` and is identified by its token fields.
The UI does not display the id yet.

## ADR-155: Agent writes from the UI carry an idempotency key

**Status:** accepted (2026-11-03). Implements the client half of the existing agent
idempotency (ADR-142).

**Context.** The agent API already accepted `Idempotency-Key` and replayed the first task or
change set for a repeated key, but every UI call omitted it. A lost response followed by
"try again" could therefore create a second task; a slow double submit could do the same. The
same gap existed in "Tidy up".

**Decision.**

- **One key per unchanged draft.** `AgentDialog` keeps a key together with a fingerprint of
  the fields that define the request (agent, intent, skill, repeat, target, mode, source and
  file name/size). A retry of the same draft reuses the key; editing any of those fields
  makes a new one.
- **The key is cleared on success.** The next intentional task gets a new key. A failed
  request keeps it, so the retry is the same write rather than a second one.
- **Tidy uses one key per run.** Its selection and strategy define the request; the busy
  guard prevents a parallel run.
- **Only creation is keyed.** Executing an existing change set is already idempotent by its
  id and server state; it does not need a second key.
- **The key is opaque.** A UUID (with a timestamp fallback) is sent in the
  `Idempotency-Key` header; the server stores it per organisation and replays the result.

**Consequences.** A double click, a lost response or a retry after a timeout no longer
creates a second task or preview. The UI and the bearer API now use the same mechanism
instead of two.

**Limits.** Two independent browsers typing the same brief still have different keys and may
create two tasks; the key deduplicates a retry of one draft, not an intention across tabs. A
schedule creation is not keyed (it is a different write). Keys are not visible to people and
do not affect budgets beyond the task that was actually created.

## ADR-156: Explicitly decline the optional LevelDB build

**Status:** accepted (2026-11-03). Amends ADR-133.

**Context.** A clean Docker install finds the optional native `leveldown` dependency
of `y-websocket`. pnpm treats its unreviewed install script as a release error.

**Decision.** Record `leveldown: false` in the workspace build policy. The sync
service supplies its own persistence through `setPersistence`. Its deployment
does not set `YPERSISTENCE`, the switch that loads the optional LevelDB backend.

**Consequences.** Clean installs can proceed without running the native build.
The existing persistence and the policy for other dependency scripts stay in place.

## ADR-157: The portal publishes a public AI entry point

**Status:** accepted (2026-11-03). Extends ADR-099 (the guide is a static portal).

**Context.** The guide was written for people: a reader had to know which page to open, and
there was no machine-readable map for an LLM. The product already expects people to hand a
documentation link to an agent ("read this and answer"), but the portal offered no link that
was honest about being documentation-only, and no place to copy it from.

**Decision.**

- **Two generated files.** `docs-site/llms.txt` is the conventional map: product summary,
  every section and page with its English title, summary and absolute URL. `llms-full.txt`
  contains every English page in reading order with its source URL. Both are built from the
  same `guide/` source as the HTML and checked by `guide:check`; nothing is written by hand.
- **They are documentation, not authority.** The files carry no account, board, token or API
  access, and say so in their header. Acting on a board still needs the normal account and
  rights; the AI page links to the API reference for that.
- **One page explains the contract.** `guide/overview/ai` states what the files are, gives
  both URLs with the existing copy control, shows example questions, and lists what is and is
  not inside. It is reachable from the overview, the top bar and the table of contents.
- **Discoverable where the question starts.** The overview page has a tip between the page
  title and "In short"; the right-hand "On this page" box starts with a "For AI agents" link;
  the top bar carries an `AI` link on every page. Three entry points, one page.
- **English for the machine, Russian for the portal.** The generated files use the English
  pages because most models read them more easily; the Russian pages remain the human source.
- **Absolute URLs.** The files are read outside the portal, so links use the public
  documentation origin rather than site-relative paths.

**Consequences.** A person can copy one link and get an answer about remo without teaching the
agent the site structure. The same files make the guide usable by MCP clients and other tools
that accept an `llms.txt`. A content change regenerates both files in `pnpm guide:build`, and
`guide:check` fails when they are stale.

**Limits.** The files describe the product, not a live board; they contain no private data and
cannot perform an action. They are English-only, and the public origin is the documentation
domain. A future API/MCP discovery file would be a separate contract, not a second copy of
this one.

## ADR-158: Templates are authored for remo, not captured

**Status:** accepted (2026-11-03). Amends ADR-005 (template system), ADR-006 (kanban
geometry) and ADR-012 (named palette) for the starting templates only.

**Context.** The first templates were normalized from captures of another product: their
geometry, titles and example text came from that product's gallery, and `decorate.ts`
reconstructed sticker labels and a dot-voting legend from what was visible. The public
edition removed the captures and screenshots, but the shipped `templates.json` still
carried the derived layout and verbatim copy, and the kanban recipes still described the
captured matrices.

**Decision.**

- **Templates are authored, not captured.** `scripts/author-templates.mjs` writes
  `spec/templates.json` from remo's own layouts, names and prompts. `pnpm templates`
  regenerates the file and copies it to `apps/web/public`.
- **Own names and copy.** The four starting points are **Story map**, **Roadmap**,
  **Roadmap example** and **Kanban board**; the English labels live in `TEMPLATE_LABELS`,
  the Russian ones in `newBoard.template.*`. Internal keys stay unchanged so existing
  `?template=` links and stored board titles keep working.
- **Own matrices.** `reconstruct.ts` carries remo's columns, swimlanes and card placement:
  Backlog / In progress / Done for the kanban, Now / Next / Later / Not now for the
  roadmap, with own accents from the tonal palette.
- **No modelled decoration.** The capture-derived sticker labels and dot-voting legend are
  removed with `decorate.ts`; a template contains only objects a person can see and edit.
- **The agent story-map layout is ours.** The constants in
  `packages/agent-plan/src/layout.mjs` are remo's geometry, not measurements copied from
  a template.

**Consequences.** A new board starts from a small, readable example that belongs to the
project. Existing boards keep their content and titles; only newly seeded or newly added
templates use the authored layouts. Tests and visual baselines follow the new geometry.
The internal keys are deliberately stable, so no URL or document migration is needed.

**Limits.** The change does not rewrite objects already on a board; a board created from
an older template keeps them. The old research archive remains private. The template
editor is still a code-level authoring script, not a product screen.

## ADR-159: Pre-release boards keep no captured decoration

**Status:** accepted (2026-11-03). Amends ADR-158 for the public pre-release.

**Context.** ADR-158 removed the capture-derived decoration from the templates but kept
the renderer for boards created by an earlier build: sticker glyphs, reaction counts,
dot-voting legends and decorative panels. The public edition has no users and no boards
in the wild; the old history is private. Keeping a renderer for objects nothing can
create is dead code and a second model for content.

**Decision.**

- Remove `emoji`, `reactions`, `legendTitle`, `entries`, `decorative` and `LegendEntry`
  from the model, the painter and the read projection.
- A `stamp` is a tinted plate with an optional caption; an `unsupported` object keeps
  its lane label and the dashed fallback.
- No read migration: there are no pre-release boards to migrate.
- ADR-158's "existing boards keep their content" remains true for boards created from
  this release onward; it no longer promises compatibility with captures that predate
  the public edition.

**Consequences.** The model is smaller and the painter has no branch for content the
product cannot create. If a pre-release database is ever imported, its decoration
fields are ignored; the objects themselves remain, so no board is lost.

**Limits.** The old private archive is not a supported import source. A future import
would need a migration, not a renderer branch.

## ADR-160: A client or a failed background write does not end the sync process

**Status:** accepted (2026-11-03). Extends ADR-109.

**Context.** ADR-109 made the HTTP and upgrade handlers answer instead of throwing, but
the process could still be ended from outside. `ws` emits `error` on a socket with an
invalid frame, and neither this service nor y-websocket listened, so one frame from a
public-link visitor was an uncaught exception. A reset during the asynchronous access
check hit the same gap on the raw socket. y-websocket calls `bindState` and `writeState`
without handling a rejection, so a Postgres outage or a document whose `kanbans` entry is
not a map became an unhandled rejection; the second one repeated on every open after the
restart. An idle `pg` client that lost its server emits `error` on the pool, which had no
listener. Every room shares the process, so each of these was an outage for all boards.
A CSV of 64 KB could also expand to gigabytes of strings and end the process with a heap
failure, which no handler can catch.

**Decision.**

- **Every socket has an `error` listener from the first line of the upgrade.** A protocol
  error is counted in `remo_ws_protocol_errors_total`; `ws` then closes that socket.
- **A frame is at most 16 MiB** (`maxPayload`). The default of 100 MiB is far above any
  edit. A client beyond the limit is closed with 1009.
- **Persistence called by y-websocket goes through one boundary**, `guardPersistence`.
  A room that failed to load closes its sockets with 1011 and refuses newcomers, because
  edits to an unbound document would never reach the log. The client's reconnect retries.
- **The projection is a mirror and cannot block a room.** Values of an unexpected shape
  are skipped, and a projection failure is logged while the room still opens.
- **A failed database call on a background path is logged and retried by the next pass.**
  Pools have an `error` listener. A log batch is at most 1000 updates, because a backlog
  from an outage must stay below the Postgres parameter limit.
- **Process guards are the last line, not the mechanism.** An unhandled rejection is
  logged and counted in `remo_background_failures_total`, and the service keeps serving:
  a rejected promise has not corrupted a call stack. An uncaught exception may have, so
  the service flushes its rooms for at most five seconds and exits with status 1 for the
  supervisor to restart it.
- **CSV output stops growing at the extraction limit**, before the strings exist.
- **`/auth/*` metric labels are a fixed list**, as ADR-109's boundary rule requires for
  any caller-controlled value that reaches a long-lived structure.

**Consequences.** A bad client loses its own socket and a database outage degrades saving
without ending the process; `pending` updates stay in memory and are retried. A failure
that used to be a visible restart is now a log line and a counter, so
`remo_background_failures_total` needs an alert: any non-zero rate is a bug to fix.

**Limits.** A backup larger than 16 MiB cannot be imported in one frame until the import
is split. There is still no cap on sockets per address or board, and awareness frames are
limited only by the frame size. A document of an unexpected shape no longer harms the
server, but the browser's `snapshot()` still has to be hardened separately.

## ADR-161: An organisation role needs a seat, and a guest never decides who gets in

**Status:** accepted (2026-11-03). Amends ADR-061, ADR-071 and ADR-109.

**Context.** A review found rights that outlived or exceeded their reason. `hasOrgRole`
read `admin_roles` without the seat, so a suspended or removed admin stayed an admin and
could restore themselves. Admin routes accepted any user id, so an account could suspend
a stranger from its own workspace and end all their sessions. An invitation reactivated a
suspended seat. Human task and change-set routes read board content without a current
board decision, which the bearer API already had. An editor or a guest editor could open a
board to the whole organisation, copy it into a board they own, or erase and forge every
comment through the backup grant. `spec/IAM-v1.md` already said a guest does not change
sharing, but the code did not enforce it.

**Decision.**

- **An organisation role counts only with an active member seat.** Removing a member
  removes their roles, and the last admin cannot be removed.
- **Admin routes act on members of that organisation only.** A role can be given only to
  an active member; it no longer creates a seat.
- **Suspension is scoped to the organisation.** It closes that organisation's boards and
  the person's sockets, but no longer revokes sessions, because a session is not owned by
  one organisation. This supersedes the "session ends" behaviour tested until now.
- **An invitation cannot lift a suspension.** Only `restore` can. A suspended seat refuses
  the invitation with `ORG_SUSPENDED` and leaves it pending.
- **A guest has no `board.share`, `board.manage`, `board.transfer` or `board.delete`,**
  whatever role a grant names, and cannot be granted `coowner`.
- **`org` is a management subject, like `team`.** Creating or removing it needs
  `board.manage`. ADR-109's rule that `board.share` suffices now covers user grants only.
- **Copying a board and importing a backup need `board.manage`.** Taking a backup still
  needs `board.backup`. ADR-071's separation of those two grants stands; import is now a
  management action because it replaces the discussion, including who said what.
- **Task and change-set routes take the same board decision as everything else.** A
  creator who lost the board gets 404. An organisation admin without a board role sees
  status metadata only and may cancel, because stopping spend is their job and reading the
  board is not.
- **An integration token works only on boards of its organisation.** Before, a member
  could mint one in their personal workspace and use it elsewhere, where no admin could
  see or revoke it.
- **The list of an organisation's apps needs an active seat.**
- **The link password limit reserves the attempt before `scrypt`**, as login does.

**Consequences.** Editors lose import and copy, and guests lose sharing; the interface
hides them. Existing `org` grants and guest `coowner` grants stay in the database: the
first still applies until a manager removes it, and the second acts without its management
capabilities. A suspended person stays signed in, sees their other organisations, and
gets `ORG_SUSPENDED` here.

**Limits.** The email binding of an invitation (ADR-109) does not stop the holder of a
leaked link from registering the invited address, because remo verifies no email and sends
no mail. For an address without an account, the link is effectively a bearer secret, as
the sharing guide must say. Closing this needs email verification, a separate decision.
Agents and their tokens still outlive the owner's seat (AG-07), and a legacy unclaimed
board can still be claimed without a token.

## ADR-162: A team can be renamed, deleted and staffed

**Status:** accepted (2026-11-04). Amends ADR-100 (organisations and teams) and ADR-161.

**Context.** A team was created and listed, and a board grant could name it, but there
was no way to rename it, delete it or put anyone in it. The only membership write was the
claim path, which made the claimant a team admin. A team grant therefore named a group
nobody could staff, and a mistyped team name was permanent.

**Decision.**

- **The organisation admin owns the team lifecycle.** Rename and delete a team, and add
  or remove a member, need `org_admin`; reading the member list needs an active seat.
- **A team name is unique inside its organisation.** A rename that collides answers
  `409 TEAM_NAME_TAKEN`; the database enforces it.
- **A team is not deleted while it is an access subject.** If a board names the team or a
  grant refers to it, the delete answers `409 TEAM_IN_USE` with the counts. The manager
  moves the boards and removes the grants first; there is no silent cascade.
- **Membership is an active seat plus a team role.** Only an active `member` of the
  organisation can be added, with `member` or `admin`; removing a direct membership
  removes the team grant's effect for that person. Team grants still decide the board
  role; membership only decides who inherits it.
- **The organisation name can be changed by an org admin.** The slug stays stable, so
  existing links and rooms keep working.

**Consequences.** A team becomes a real access subject: a manager can staff it, rename
it, and remove it once it is unused. Existing teams and memberships are unchanged; the
first rename or delete is the first write to the row since creation.

**Limits.** Only an org admin manages a team; a team admin cannot yet edit its own team.
Moving a board to another team is not part of this record. Deleting an organisation, or a
team that still has boards or grants, remains a deliberate manual operation.

## ADR-163: A person can change their display name

**Status:** accepted (2026-11-04). Part of the names work in issue #41.

**Context.** `users.name` was fixed when the account was created. The only editable name
was the local cursor name, which never reaches the account row, so a person could not fix
a typo in the name their teammates see. The names plan also raised uniqueness: a display
name is not a login, and two people can legitimately share a real name.

**Decision.**

- **`PATCH /auth/me { name }` changes the display name.** It needs a session, trims the
  value, accepts 1–80 characters, writes an `auth.profile_changed` audit row and returns
  the updated user.
- **The display name is not unique.** It is how a person is shown, not an identifier.
  A unique nickname is a separate `handle` field and needs its own decision; until then
  email remains the login and the only unique account key.
- **History keeps the name written at the time.** A comment stores its author name when
  it is written; renaming the account does not rewrite old comments. Presence, new
  comments and the current session show the new name.
- **The cursor name stays local.** A guest still names this browser; a signed-in cursor is
  named by the account (ADR-149).

**Consequences.** A person can correct their name from the account menu without
re-registering. Two accounts may share a display name, so the interface must not use it as
an identity key. The account menu keeps the local cursor name for guests.

**Limits.** No unique handle, no email change, no avatar, and no bulk rewrite of the names
stored on historical comments.

## ADR-164: Every account has a unique handle

**Status:** accepted (2026-11-04). Extends ADR-163 and the names plan in issue #41.

**Context.** A display name is not an identifier: two people can be called Alex, and a
name may contain spaces, punctuation or an email address. Communications still need a
short, stable way to name a person that cannot collide and is pleasant to read.

**Decision.**

- **Every account has a handle, mandatory and unique case-insensitively.** It is stored
  lower-case and shown as `@handle`.
- **Shape:** 3–32 characters, `a–z`, `0–9`, `_`, `-`, `.`; the first and last character
  are a letter or digit. Parentheses, spaces, control characters and other punctuation
  are rejected. A short reserved list (`admin`, `support`, `remo`, `system`, `everyone`,
  `here`) cannot be claimed.
- **Registration may omit a handle.** The server derives one from the email local part,
  sanitises it to the same shape and adds a numeric suffix if taken. A supplied handle is
  validated and `409 HANDLE_TAKEN` is returned on collision.
- **`PATCH /auth/me` changes the name and/or the handle.** Both are audited as
  `auth.profile_changed`; the response carries the updated user.
- **Communications show `Name @handle`.** Presence, comments and the account menu carry
  both. A comment stores the handle written at the time, like the author name; renaming
  does not rewrite history.
- **A per-organisation/team/board switch between name and handle is deferred.** Showing
  both is unambiguous and needs no policy; a switch is a separate ADR if the product
  needs one.

**Consequences.** The email remains the login; the handle is the public, mentionable
identity. Derived handles make registration frictionless while keeping the column
non-null. Existing accounts are backfilled from the email local part and deduplicated.

**Limits.** No handle history, no reserved-word localisation, and no display-style policy
yet. A handle is not a login and cannot be used to sign in.

## ADR-165: Objects have a name, and any object can be a slide

**Status:** accepted (2026-11-04). Extends ADR-108 (presentation) and finishes issue #41.

**Context.** Presentation order was a list of frames. A person who wants to present a
sticky note, a card or a kanban cannot: the panel only knows frames, and a slide is
identified by a random id. Frames also have a `title` that belongs to the canvas, so using
it as the presentation label would overload one field with two jobs.

**Decision.**

- **`Widget.name` is optional metadata.** It is not painted on the canvas and is not a
  replacement for `title` or `content`. It is trimmed, limited to 120 characters, and an
  empty value removes it. Absent means "no name"; a label falls back to `title`, then
  `content`, then the id.
- **Names are not unique.** The CRDT cannot stop a direct Yjs write that bypasses a
  command, so a uniqueness check would be a promise the document cannot keep. The issue
  records this limit. IDs remain the unique, stable identity and are never edited.
- **`board.item.create` and `board.item.update` accept `name`.** The update patch allows
  `name` beside the existing geometry, text, style and lock fields. The command layer
  validates it under `board.edit` and audits the run as `board.command`.
- **The inspector shows a name field, a read-only id and "Copy ID".** The id is visible
  because it is what a link, a command or a bug report needs; it is not editable.
- **Search reads the name.** The projection stores it in `props.name`, and both the board
  filter and the cross-board search match it; the snippet prefers the name.
- **A slide is any object.** `presentation` keeps its ordered ids, but a slide may be any
  widget on the board. A connector's camera box is the union of its endpoints; any other
  object uses its own rectangle.
- **An empty order still means "all frames" until someone edits it.** The meta flag
  `presentation_configured` separates "not configured" from "deliberately no slides".
  Existing boards therefore keep their old meaning, and an explicit empty order is now
  representable.

**Consequences.** The present bar and the follow camera work with any object without a
second presentation mechanism. A name change is one undo step and does not touch canvas
geometry. The panel gains an object picker but the storage stays a flat ordered list.

**Limits.** No name uniqueness, no name history and no rename of ids. A per-object
"show name on canvas" mode is not added: a name is a label in the interface, not a second
caption on the board.

## ADR-166: The organisation is the workspace

**Status:** accepted (2026-11-04). Resolves the UI question left open by ADR-064/IAM v1.

**Context.** The interface used "workspace" and "organisation" for the same tenant. The
English organisation screen labelled its tenant picker "Workspace", the Russian one
"Пространство", while every permission, table and API said organisation. Worse, the
picker lived inside an account dialog and only reloaded that dialog: choosing another
organisation changed the people list and nothing else, so it looked like a broken
workspace switch.

**Decision.**

- **There is no separate workspace entity.** remo has exactly one tenant above a team:
  the organisation. "Workspace" is a descriptive word, never a UI noun.
- **Organisation switching is board-directory navigation, not a permission.** The board
  directory gets one explicit organisation selector: "All organisations" or one
  organisation. It filters the board list and search results and becomes the default
  for a new board. It is stored in the browser and never widens access: the board still
  decides what a person may do.
- **The organisation screen is about one organisation.** Its internal picker is removed;
  it opens the organisation selected in the directory (or the board's organisation when
  the directory shows all). Switching tenants happens in one place, the directory.
- **The top bar keeps showing the organisation of the open board.** That is the only
  organisation the canvas can honestly name; the directory filter does not rewrite it.
- **The board API returns `orgId`.** The directory needs to group what it already may
  list; this is a read field, not a new access rule.
- **All user-visible strings say organisation.** "Workspace" remains only as ordinary
  prose in documentation about the product category.

**Consequences.** A person with several organisations sees one list of boards filtered
by organisation, can start a board in the chosen one, and never mistakes the account
dialog for a global context switch. No schema, permission or route changes.

**Limits.** There is no organisation home page and no `?org=` route: the directory is
the switcher. Being a guest in one organisation still shows only that organisation's
boards and no people list.

## ADR-167: Every account has a personal organisation

**Status:** accepted (2026-11-04). Completes the tenancy decision of ADR-166.

**Context.** Registration already created an organisation and a `General` team, but the
organisation was called "Name's workspace" and looked like a company account. A person
who works alone, or with a group of friends around an interest, read that as "I have no
organisation". Making the organisation optional would require a second owner for boards
and a second access path; the current IAM is organisation-scoped on purpose.

**Decision.**

- **`orgs.kind` is `personal` or `shared`.** Registration creates exactly one personal
  organisation, named after the person. Every account always has one.
- **A personal organisation is a normal tenant.** It has teams, boards, invitations and
  the same permissions as a shared one. The kind only supplies the "Personal" badge and
  the guarantee that the account is never tenantless.
- **Additional organisations are `shared`.** Creating one through the account screen
  creates a shared organisation; it can be left or renamed under the existing rules.
- **"Private" is not the personal organisation.** Private is a board visibility; a
  personal organisation may contain private and link-visible boards.
- **The backfill uses the first organisation a person created.** Existing deployments
  have no marker for the auto-created organisation; the earliest `orgs.created_at` row
  with that creator is the closest honest answer. Its old name is kept; it can be
  renamed.

**Consequences.** "No organisation" disappears as a product state: the solo and the
interest-group scenarios live in the personal organisation. No nullable `org_id`, no
second board owner, no parallel permission model.

**Limits.** Personal and shared organisations are not converted into each other. The
backfill can be wrong for an account whose first organisation was deliberately shared;
the badge makes the result visible and the name can be corrected.

## ADR-168: The organisation home is the board directory

**Status:** accepted (2026-11-04). Extends ADR-166 and ADR-167.

**Context.** After ADR-166 the organisation picker filtered the board list but kept the
current board mounted. Changing the tenant looked like a filter rather than a switch, and
there was no screen for "this organisation, no board chosen". Boards also had only a
title: no emoji, no creation date and no author in the read model.

**Decision.**

- **The address decides the screen.** `?room=<id>` is a board; `?org=<slug>` is the
  organisation home; no room means the home. Switching organisation navigates to
  `?org=…` and unmounts the board, so the previous organisation and board are left.
- **The home is a tile directory.** Each tile shows an emoji, the title, the team, the
  creator (`Name @handle`), the creation date and the last-update date. The whole tile
  opens the board; a tile menu changes the emoji, duplicates or trashes it by permission.
- **Search and sort are server-side.** Search is by board title. Sort is one of
  `updated`, `created`, `name`, `author`, with an ascending/descending direction;
  `updated` descending is the default. Tiles flow left-to-right then top-to-bottom in a
  CSS grid.
- **Pagination is 24 tiles per page**, with numbered pages. Search and sort reset to
  page one. The directory state (`org`, `q`, `sort`, `dir`, `page`) lives in the address.
- **Author means creator.** `boards.created_by` is written once and does not follow a
  later ownership transfer. `owner_id` remains the current owner and the permission
  source.
- **The board icon is one emoji for now**, stored as `boards.icon`. A named DS icon can
  reuse the same string later. Images are deliberately out of scope: remo has no upload,
  storage, thumbnail or backup path for them yet.
- **The read model returns `orgId` and the tile fields.** The access predicate is the
  same one the board directory already used; grouping and sorting never widen access.
- **Existing boards get `created_at = updated_at`.** The exact creation moment is not
  recoverable; the UI shows the approximation as a normal date. `created_by` falls back
  to the current owner when the creator is unknown.

**Consequences.** Organisation switching is now a real context switch, and an account
with no chosen board lands on a usable directory instead of a hidden legacy room. The old
overlay board panel is removed: the home is the one board directory. The board header's
"All boards" button and the organisation breadcrumb lead home.

**Limits.** No cross-organisation "all boards" view and no board image upload. The home
does not restore the last board automatically; a person chooses a tile. A guest sees only
the boards and organisations their seat allows.

## ADR-169: Templates speak the account language, and a cell plus starts typing

**Status:** accepted (2026-11-04). Extends ADR-158 (authored templates) and ADR-167.

**Context.** Every authored template shipped English copy: board title, frame names,
sticky prompts, card titles and kanban columns. A person whose account language is Russian
got an English board from a Russian interface. Separately, the `+` painted in an empty
kanban cell was only an affordance: adding a card left it selected but did not open its
text, so the first keystroke did nothing.

**Decision.**

- **One generated file per language.** `scripts/author-templates.mjs` writes
  `spec/templates.json` (English, backward compatible) and `spec/templates.<locale>.json`;
  `scripts/sync-templates.mjs` publishes each file. Adding a language means adding a copy
  block, not branching the template builder.
- **The account language chooses the file.** `useBoardTemplates` reads `lang` from the
  interface, which follows `users.lang`; a guest or an account with no preference uses the
  browser/interface language. Seeding waits for the account preference to settle, so a
  board cannot be born in the wrong language during sign-in.
- **The whole template is localized.** The board title, frame titles, sticky prompts,
  card titles and the kanban recipe's column and swimlane names change. Geometry, ids,
  colours and stacking stay identical across languages.
- **Existing boards are not rewritten.** A board keeps the language it was created in;
  changing the account language changes the next board, not old documents.
- **Kanban recipes carry keys, not English titles.** `reconstructKanban` takes a language
  and resolves `backlog`, `inProgress`, `done`, `now`, `next`, `later`, `notNow`, and the
  swimlane names, so the default matrix is localized in one place.
- **The empty-cell `+` is clickable.** A click on the painted plus creates the card in
  that exact column/swimlane, selects it and opens the inline editor with the caret at the
  end. A card left without text stays; an empty card is a valid kanban card.

**Consequences.** A Russian account creates a Russian story map from a Russian interface
and an English account creates the English one. The plus works as its picture promises:
one click, then typing.

**Limits.** Only `ru` and `en` are authored today. Template copy is duplicated per locale;
a missing locale falls back to English. Existing boards cannot be converted by changing the
profile, because their text is document content, not a live translation.

## ADR-170: The product noun is “room”, not “board”

**Status:** accepted (2026-11-04). Supersedes the mixed vocabulary of ADR-064…168.

**Context.** The interface said “доска/board”, the address said `?room=`, and some documents
used “desk”. These were three names for one object: the shared canvas with its objects,
comments, access and presentation. A person had to learn that a board and a room are the
same thing.

**Decision.**

- **The user-facing noun is “комната” in Russian and “room” in English.** It is used for the
  object, its list, its settings, its menu, its title and all product documentation.
- **The URL already agrees:** `?room=<id>` is a room; there is no second address form.
- **“Desk” is not a product term.** It is not used.
- **Technical identifiers keep their historical names.** The database table `boards`, the
  HTTP paths `/boards`, the commands `board.item.*`, the capabilities `board.edit` and the
  source modules `BoardDocument`/`BoardApp` are stable identifiers, not interface copy.
  Documentation names them as code and explains that the product noun is “room”; renaming
  them would be a separate, breaking migration with no user-visible benefit.
- **Documentation prose is room-first.** Help, guide, README and acceptance text say room;
  only code spans, paths and identifiers keep “board”.
- **Template copy is room-first too:** “Room”, “Kanban room” and their Russian equivalents.

**Consequences.** A person sees one noun everywhere: the room in the header, the room list,
the room menu, the address and the guide. Engineers can still follow the stable `board.*`
identifiers when reading code or API examples.

**Limits.** Historical ADRs and old URLs inside code examples keep the word “board” because
they are history or identifiers. A future API rename would be a separate ADR and a breaking
change.

## ADR-171: A shared document is read defensively, and a failure stops at its boundary

**Status:** accepted (2026-11-05).

**Context.** The room's Yjs document is written by every client in it, by older builds, by
the sync service's commands and by agents. Yjs validates nothing: a value under `widgets`
is whatever the last writer put there. The snapshot cast those values to `Widget` and handed
them to React and the painters. One malformed object — a string where a number belongs, a
`style` that is an array, a `kanbans` entry that is not a `Y.Map` — threw during render or
paint, and because the object is shared, the room went blank for everyone in it, on every
reload. The app had no React error boundary, so a render failure unmounted the whole tree.

The same gap was a security hole. `setWidgetLink` refuses a `javascript:` URL, but the
inspector opened `link.url` exactly as it was stored, so an editor who wrote the document
without the command could plant a link that ran script in another person's session.

**Decision.**

- **The snapshot reads through wire readers.** `readWidget` and `readTag` in
  `packages/model/src/sanitize.ts` repair a value into the shape the app renders, and never
  throw: a non-object is skipped; `id` is the map key; an unknown `type` becomes
  `unsupported`; a non-finite coordinate becomes 0; an optional field of the wrong shape is
  dropped, which is what an absent field already means; arrays are filtered rather than
  discarded. Fields this build does not know are kept, so a newer client's data survives an
  older reader. A valid widget is returned as the same object, so the snapshot keeps its
  referential stability.
- **Links are checked on read as well as on write.** `safeExternalUrl` moves to the model;
  `readWidget` drops any URL link it refuses. `@remo/doc` re-exports it for existing callers.
- **The rest of the snapshot is guarded too:** text that is not a `Y.Text`, a kanban that is
  not a `Y.Map`, non-numeric kanban sizes, tags, the title and presentation entries.
- **Painting is isolated per object.** `drawWidget` saves the canvas state, paints, and on
  an exception restores it and logs once per object. The rest of the frame paints.
- **Render failures stop at a boundary.** `<Contained scope="room">` wraps the screen and
  offers reload and the organisation home instead of a blank page.
  `<Contained scope="panel">` wraps the inspector, the side panels and the dialogs; the
  canvas keeps working, and a new selection or another panel clears the failure.
- **The reader does not write.** Repair happens on every read and never changes the shared
  document: repairing on write would need every writer to cooperate, which is the
  assumption that failed.

**Consequences.** A malformed object costs that object, not the room. A planted
`javascript:` link is inert in every client. The common path costs a few `typeof` checks
per object per snapshot.

**Limits.** Commands that read `board.widgets.get(id)` directly still see the raw value;
the worst case is that one command fails for the person who runs it. The sync service reads
the document without these readers (it cannot import the TypeScript model yet); a shared
schema that both sides compile from is the follow-up. Nothing yet stops an editor from
writing junk — this decision makes junk harmless to readers, it does not reject it at the
socket.

## ADR-172: Security headers at the edge

**Status:** accepted (2026-11-05). Extends the boundary list of ADR-109.

**Context.** The shipped proxy configurations sent no Content-Security-Policy, no HSTS, no
framing rule and no `nosniff`. The app renders shared content with `contenteditable`, seeds
an editor through `innerHTML`, and keeps its session in a cookie, so script injection and
clickjacking had no second line of defence. The app shell also carried an inline script
(the theme switch), which a strict policy would block.

**Decision.**

- **One snippet per site, included everywhere.** `deploy/nginx-security-headers.conf` (app)
  and `deploy/nginx-security-headers-docs.conf` (guide) hold the headers. Every server and
  every location that sets its own `add_header` includes the snippet, because nginx does not
  inherit `add_header` into such a location. The container image installs both snippets;
  Caddy passes them through and sets none of its own.
- **App policy:** `default-src 'self'`, `script-src 'self'` with no inline script and no
  eval, `style-src 'self' 'unsafe-inline'` (React style attributes), `img-src 'self' data:
  blob:`, `connect-src 'self' wss://$host`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`, `frame-ancestors 'none'`. Companions: HSTS for one year on this host
  only, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`,
  `Cross-Origin-Opener-Policy: same-origin` and a Permissions-Policy that turns off camera,
  microphone, geolocation, payment and USB.
- **The theme switch becomes a file.** `apps/web/public/theme-boot.js` replaces the inline
  script, so the policy needs no hash or nonce for the app.
- **The guide allows its one inline script by hash.** The hash is recomputed from
  `scripts/guide-build.mjs` by a test, so changing the script without the policy fails the
  gate.
- **The sync service sets `nosniff` and `frame-ancestors 'none'` itself**, so the two hold
  even when it is reached without the proxy.
- **A test keeps the parts in step.** `scripts/security-headers.test.mjs` checks the policy,
  that every location with its own header includes a snippet, that the image installs what
  the container includes, the guide hash, and that the app shell has no inline script.

**Consequences.** Injected script has nowhere to load from and nothing inline to run; the
room cannot be framed; a deploy that drops the policy fails the gate.

**Limits.** `style-src 'unsafe-inline'` stays while React writes style attributes. HSTS
`includeSubDomains`/`preload` is left to the operator because it binds every sibling
subdomain. A deployment that points `VITE_SYNC_URL` at another origin must add that origin
to `connect-src`. The development server sends no policy; the policy is exercised in
production configurations only.

## ADR-173: Write budgets on the room socket

**Status:** accepted (2026-11-05). remo is run as a shared service for many organisations.

**Context.** The room socket applied every frame it received. Frames were capped at 16 MiB
(ADR-160), but nothing capped how many: an editor, or a script with an editor's cookie,
could push frames as fast as the network allowed. Each was applied in memory, broadcast to
every peer and appended to the room's log. In a service shared by many organisations, one
socket could exhaust the process for all of them, and one room could grow without bound.

**Decision.**

- **Three budgets, checked per inbound frame before y-websocket sees it**
  (`apps/sync/ws-quota.mjs`, installed after the read-only guard so it counts every frame):
  - *Room size.* Once a room's encoded document has passed `REMO_ROOM_MAX_BYTES`
    (64 MiB), it accepts only content frames up to `REMO_ROOM_FULL_FRAME_BYTES` (16 KiB).
    Typing and deletions still save, so a full room can always be cleaned up; a paste does not.
  - *Socket rate.* A token bucket of `REMO_WS_RATE_BYTES` per second (256 KiB) with a burst
    of `REMO_WS_BURST_BYTES` (16 MiB), never below the largest accepted frame, so a
    legitimate large paste is never impossible.
  - *Organisation rate.* One bucket per organisation, `REMO_ORG_WS_RATE_BYTES` (2 MiB/s) and
    `REMO_ORG_WS_BURST_BYTES` (64 MiB), shared by all its sockets. A room without an
    organisation is its own key. One tenant cannot starve the others.
- **A refusal closes the socket with a code the client understands:** 4429 for rate, 4413
  for a full room. The frame is dropped, not lost: the client still holds the edit, and the
  next handshake's sync step sends what the server is missing.
- **The client backs off instead of resending at once.** `connectBoard` stops y-websocket's
  100 ms reconnect on these codes and waits 5 s doubling to 60 s (rate) or 30 s doubling to
  5 min (room full), and the room shows why. A minute connected resets the backoff.
- **Room size is measured rarely.** Encoding a document is O(size), so the quota measures a
  room only when a large content frame arrives, keeps a running upper bound, and measures
  again before it refuses anything.
- **A malformed setting never disables a budget**: a value that is not a positive integer
  is ignored and the default stays.
- **Metric:** `remo_ws_quota_closed_total{reason}`.

**Consequences.** A runaway or hostile writer is cut off within one frame of its budget,
without affecting other organisations; the room's log and memory have a ceiling.

**Limits.** Budgets are per process, like the sign-in limiter; several instances behind a
proxy need them in PostgreSQL (review stage 4). The room ceiling is soft: many small frames
can still pass it, bounded by the rate budgets. Edits are not yet audited per session on
the socket path; that belongs to the server-side guard (review stage 2). Defaults are
starting values for a team-sized room and should be revisited with production metrics.

## ADR-174: An unowned room is closed, not open to whoever has the link

**Status:** accepted (2026-11-06). Supersedes the legacy rule in ADR-064.

**Context.** The first version had anonymous rooms: a board with `owner_id` null was
readable and writable by anyone who knew its id, and signing in "claimed" it. The socket
handshake reflected that: it asked for access only when `iam.owner_id` was set, so a board
without an owner skipped the check entirely, and `readOnly` was false because there was no
access object to inspect. `loadRoomState` could also create a `boards` row with no owner,
and `refreshBoardAccess` deliberately did not re-check such rooms. The result was a room
that anyone could edit while every audit and revocation path assumed an owner existed.

**Decision.**

- **`effective()` denies `UNCLAIMED` before any grant is considered.** An unowned board has
  no access decision to make: it is closed, whatever the grants or the public link say.
- **The socket requires a decision for every known board.** The `if (iam.owner_id)` branch is
  gone; a room without an owner is refused with 403 before Yjs sees the handshake, and a
  socket without an `access` object never reaches `wss.handleUpgrade`.
- **`refreshBoardAccess` closes sockets of a room that lost its owner** instead of skipping
  the check.
- **`loadRoomState` no longer creates a board.** Creation is `createIamBoard`, and the owner
  is mandatory there. A missing row is a load failure, not a new room.
- **Existing rows are archived, not adopted.** `scripts/ownerless-boards.mjs --list` shows
  them; `--archive` archives each with an audit row. `--assign` exists for the case where the
  owner is actually known.
- **Claim stays the recovery path.** `claimBoard` accepts the claim token (or no token when
  the board never set one), clears `archived_at`, assigns the owner and bumps `acl_version`.
  The access screen still reports `UNCLAIMED` and no capabilities, so the banner can offer a
  claim without granting a read.

**Consequences.** An unowned room is unreachable until it is claimed or assigned. The migration
must run before the new build serves traffic; the list is read-only and safe to run first. A
self-hosted instance that relied on anonymous rooms loses that mode, which is the point.

**Limits.** Claim needs an organisation and a team, as before. An archived unowned board is
visible only through the claim route and the operator script; it is not in anyone's trash
because there is no owner to own the trash. A board that loses its owner by a direct database
edit is closed until the script runs.

## ADR-175: Edits on the room socket are audited as a session aggregate

**Status:** accepted (2026-11-06). Extends ADR-061, ADR-092 and ADR-154.

**Context.** Commands write an audit row, but a browser edits the Yjs document directly over
the socket. That is the normal path for every drag, keystroke and paste, and it wrote no
audit at all. A session could change a room and leave no record beyond the opaque update log.
Per-frame rows are not the answer: one drag produces dozens of frames, and an audit table that
grows with keystrokes is both expensive and unreadable.

**Decision.**

- **One row per editing session per window** (60 s by default), action
  `board.document.edited`, with `board_id`, `org_id`, `actor_id` and `session_id` from the
  connection, not from the frame.
- **The row says how much, not what.** `after` holds `{ updates, bytes, objects, fields,
  windowMs }`; object ids and field names are capped (50 and 20), and text, links and widget
  content are never copied into the audit. The first touch of an object in a window records
  `*`; later touches record the top-level keys that differ, because Yjs replaces a plain
  object value rather than reporting the smaller change.
- **The transaction origin names the session.** The room attaches one `afterTransaction`
  listener; y-websocket applies a peer's update with the socket as origin, and the connection
  table maps that socket to its session. No per-socket listeners on one document.
- **A window with no edit writes nothing.** The buffer flushes on the timer and when the last
  socket of the session closes.
- **An audit failure never ends the room.** It is logged and counted, like the command path.
- **Metric:** `remo_ws_edit_audit_rows_total`; dropped windows are counted separately.

**Consequences.** Support and incident review can answer "who changed this room, from which
session, and how much" without a row per keystroke. The audit grows with active sessions, not
with typing speed.

**Limits.** The aggregate loses exact per-object timing inside the window, and a crash loses
the open window. Field names are a shallow diff of the touched objects; a change inside a
plain object is reported as the field that holds it, not as its nested key. Per-process
buffers need a shared store when several instances serve one room (ADR-178 stage 2).

## ADR-176: The document has object and text ceilings, not only byte budgets

**Status:** accepted (2026-11-06). Extends ADR-173.

**Context.** ADR-173 bounds bytes per frame, bytes per second and the encoded size of a room.
The room ceiling is deliberately soft: a full room still accepts small frames so typing and
deleting work. That softness also lets a script add objects in 16 KiB frames, and a 64 MiB
room made of tiny widgets is hundreds of thousands of objects. Painting and hit-testing walk
the object list, so the byte ceiling does not bound the work a room can cause.

**Decision.**

- **An object ceiling in `ws-quota.mjs`** (`maxObjects`, 20 000, `REMO_ROOM_MAX_OBJECTS`):
  a content frame that introduces a new widget id is refused once the map is full. Small
  frames are decoded (`Y.decodeUpdate`) so the check is not bypassed by chunking one widget
  per 16 KiB frame; edits to existing objects still pass.
- **A refusal is `room-full` (4413),** the same close code the client already backs off on.
- **The snapshot truncates text for painting** at `MAX_TEXT_CHARS` (200 000); the document
  keeps the full value. A 10 MB note must not freeze text layout, even before the guard
  rejects its write.
- **A malformed setting never disables a ceiling**, as in ADR-173.

**Consequences.** A room cannot trade bytes for object count. The 10 000-object performance
target (review P6) is inside the ceiling with room to spare, and the ceiling is a deployment
setting for a team that legitimately needs more.

**Limits.** The per-object byte and text ceilings are the server guard's job: only a decoded
update can measure one widget or one text exactly, and the guard can refuse the frame before
it is applied. Until then, `MAX_TEXT_CHARS` bounds painting and `maxObjects` bounds the object
count; the byte budgets of ADR-173 still bound the transfer. The ceilings are per process like
the rest of ADR-173.

## ADR-177: Third-party code never runs in the product origin

**Status:** accepted (2026-11-06). Bounds the extension platform.

**Context.** The extension design includes actions, declarative widget kinds and rich views.
The tempting shortcut is a plugin bundle that runs in the app's origin with access to the
session cookie and the room's Yjs document. That would undo the CSP (ADR-172), the room access
model (ADR-061) and the read-only socket rule (ADR-062) in one step, for every install.

**Decision.**

- **No third-party JavaScript executes in the product origin.** Not for "trusted" publishers,
  not behind a flag.
- **Three surfaces, one rule:**
  - actions and events run on the publisher's server and reach remo only through `/v1`;
  - declarative widget kinds are data rendered by the host from a closed vocabulary, so they
    work offline, in export, and without the app installed;
  - rich views, when they exist, run in an iframe on a separate origin with `sandbox` and no
    `allow-same-origin`, and only when the deployment configures that origin.
- **Applications write only through commands**, never through the room socket or Yjs.
- **An installation is a service account**, not a fourth grant subject: it reuses users,
  grants and integration tokens instead of teaching `effective()` a new branch.
- **Self-hosted stays first-class.** A second origin is opt-in and off by default; declarative
  widgets are the whole platform for a deployment that cannot provide one.

**Consequences.** The blast radius of a malicious app is its scopes, its budgets and the
sandbox, not the product origin. The platform is slower to build, and that is the cost of not
having to trust publishers.

**Limits.** The manifest and the widget schema become a public contract and need their own
versioning. Until three real applications exist, the platform is a contract and a renderer,
not a marketplace.

## ADR-178: Tenant isolation is enforced by PostgreSQL row-level security

**Status:** accepted (2026-11-06). remo is run as a shared service for many organisations.

**Context.** `org_id` is on most tables, but the application enforces it in queries: one
missing `where org_id = $1` reads or writes another tenant's row. The service is meant to be
sold as SaaS, so the database, not each call site, must be the last line.

**Decision.**

- **Every table that holds tenant data gets `org_id`** — by column, or by a policy that joins
  `boards` when the row is board-scoped. The choice per table is recorded with the migration.
- **`FORCE ROW LEVEL SECURITY` on every such table.** The table owner bypasses RLS by default;
  without `FORCE`, the guarantee is decorative.
- **The application connects as `remo_app`, a role without `BYPASSRLS` and without ownership.**
  Migrations run as the owner in a separate connection.
- **Every request sets `app.org_id` on its own connection** with
  `set_config('app.org_id', $1, false)`. Session-level, not transaction-local: a store
  method may open its own transaction on that connection, and a `SET LOCAL` would be gone
  before its first query. The connection is reset before it returns to the pool; a failed
  reset destroys it rather than risking another tenant.
- **A missing setting returns zero rows, never all rows.** The policy uses
  `nullif(current_setting('app.org_id', true), '')::uuid`; an unset value matches nothing.
- **Tests prove it per table:** a second organisation sees 0 rows for every table, including
  `board_updates`, `comments`, `audit_events`, `agents`, `app_installations` and the link tables.

**Rollout.** RLS is switched on in stages; a half-enabled policy set is worse than none.

- **Stage 1 — tenant key and context (done, schema 17).** The 12 board-scoped tables carry
  `org_id`, backfilled from `boards`; a trigger fills it for new rows. `tenant.mjs` sets
  `app.org_id` per request, the store's pool shim routes every `this.pool.query` and
  `this.pool.connect` through that connection, and HTTP board/org routes plus room timers
  run inside the context. Policies are still off, so this stage proves the plumbing without
  changing what any query returns.
- **Stage 2 — pilot role and policies (done).** `scripts/db-rls-setup.mjs` creates `remo_app`
  with DML only, no ownership and no `BYPASSRLS`; `scripts/db-rls-enable.mjs` applies
  `apps/sync/rls.sql` to eight tables whose every path is already in a tenant context:
  `board_updates`, `kanban_*`, `comments`, `comment_threads`, `board_links`,
  `board_link_unlocks`. The service uses `DATABASE_URL` as `remo_app`; schema work and the
  legacy repair use `REMO_MIGRATION_DATABASE_URL`. Tests connect as `remo_app` through the
  real pool and prove a foreign write is rejected.
- **Stage 3 — core content (done).** `boards`, `widgets` and `board_grants` joined the
  protected set, together with `command_runs`, `vote_sessions` and `agent_actions`. The directory wraps the
  organisation resolved from `?org=`, and `remo_board_lookup(text)` is the one
  security-definer read that resolves a board before the tenant is known; the socket and
  ACL refresh use it. Agent tasks and room timers run detached (`withoutTenant`), so a
  response cannot release the connection under a task that outlives it.
- **Stage 4 — identity and background work (done).** `orgs`, `org_memberships`, `teams`,
  `admin_roles`, `org_policies`, `org_apps`, `invitations`, `integration_tokens`, the
  agent tables, `audit_events`, `ai_runs`/`ai_log_anchors` and `event_outbox`/`org_webhooks`
  are protected. Registration and invitation acceptance set the tenant inside their own
  transaction; token lookups and scheduler/outbox claims use the security-definer
  functions in `schema.sql`; agent tasks and AI anchors run detached and then take the
  row's organisation. `pnpm db:rls --check` is green for every tenant table.
- **Global identity is outside tenant RLS.** `users`, `sessions`, `agent_tokens` and
  `ai_credentials` are looked up before an organisation (or even an account) is known.
  They stay a global auth boundary with their own token hashing, rate limits and secret
  encryption; wrapping them in a tenant policy would break sign-in. `schema_meta` is
  internal.

**Consequences.** A forgotten predicate is contained by the database. The cost is a
connection per request, a second role in deployment, and a wrapper every `pg/*` method must
use. A query that forgets the wrapper fails closed (zero rows) instead of leaking.

**Limits.** RLS does not protect a room document already loaded into memory: board access is
still the first gate, and the sync process must not load a room for a caller who failed it.
The policies need indexes on `org_id` to stay inside the query budget. Several sync instances
and shared rate limits are a later stage; RLS is a prerequisite for both.

## ADR-179: Invitation links open on the home route

**Context.** The server issues `/?invite=<token>` for both organisation and room
invitations. After the organisation directory became the home route, the acceptance
dialog was still mounted only inside a room.

**Decision.** A URL with an invitation token enters through the organisation home
and uses the existing sign-in and acceptance dialogs. On successful acceptance,
replace the address with the invited room or organisation. Links that also include
a room use the same flow and the server's accepted target determines the destination.

**Consequences.** Previously issued links work without being regenerated. The
server still checks the token and the signed-in email before granting access.

## ADR-180: Backup filenames use UTF-8 Content-Disposition

**Context.** The backup filename may contain Cyrillic. Passing it directly in the
HTTP header makes Node reject the response before the backup can be downloaded.

**Decision.** Keep the existing filename convention and send a quoted ASCII
`filename` fallback with a percent-encoded UTF-8 `filename*` for names that need it.
The web client prefers the decoded name and accepts the fallback if decoding fails.
Hash PostgreSQL dates in the JSON form sent to the browser, so a backup with a
resolved discussion passes the same checksum verification as any other backup.
[RFC 6266, section 4.3](https://www.rfc-editor.org/rfc/rfc6266#section-4.3)

**Consequences.** Cyrillic names survive the download. The JSON format, checksums,
access checks and audit events keep the same contract.

## ADR-181: Visual language v3 — ink, paper and outlined panels

**Status:** accepted (2026-11-07); implemented in `@remo/ui` 2.0.0.
Supersedes the visual values of ADR-078 (the font) and of the legacy token set; the token
mechanism of ADR-078/ADR-079 is unchanged. Design record: `docs/design/DESIGN.md`;
tokens `packages/ui/src/tokens/tokens.json`; icons, cursors and marks
`docs/design/assets/`.

**Context.** The owner declared the current design system legacy: it does not show who
changed what, it reduces agents to a violet accent, and text inside objects is hard to
work with in its different states. Three directions were compared on one scenario; the
owner chose a hybrid and then a concept: the room's canvas and stickers as paper on a
light desk, and outlined panels for menus, toolbars and dialogs.

**Decision.**

- **Ink and paper.** All chrome is one ink, `#1E2136`: icon lines, panel outlines, the
  primary button, people and agent marks. Hue is left to content (stickers) and to a thin
  participant ring. Focus rings and links stay blue, the only hue in chrome.
- **Panels are outlined, not lifted.** Menus, the tool rail, the selection bar, the format
  strip, threads, the passport, zoom and dialogs are white panels with a 1.5 px ink
  outline and no shadow; radius 24, 28 for dialogs and the agent task panel, pills for
  every control. `shadow-pop` and `shadow-bar` become `none`.
- **No top bar.** Room path, save state and presence sit directly above the canvas.
- **People and agents differ by shape and texture, not colour.** A person is a white
  circle with an ink outline, ink initials and a thin inner ring in the participant
  colour. An agent is a rounded square with ink hatching at 45°. The agent has no colour of
  its own; the violet agent of the legacy set is removed.
- **An agent proposal is a dashed hull.** The painter draws a smooth dashed outline around
  the convex hull of each future group with a 24 px offset, objects at their future places;
  locked objects stay in place with a caption. The task panel at the bottom names the
  skill, who started it, the write path and how to undo it. One mechanism: the hull is the
  only on-canvas sign of a proposal.
- **Sticker form.** A square paper sheet, radius 2, a 1 px edge at 14 % ink, a light
  vertical sheen and a shadow under the bottom edge only; the id is 22/600 in the centre in
  overview and reading. The paper tones are ADR-182.
- **Type** is Golos Text 400/500/600 (SIL OFL), self-hosted as latin and cyrillic woff2,
  replacing Inter.
- **Icons and cursors** are the set in `docs/design/assets/`: a 24 master with stroke 2,
  a separate 16 grid with stroke 1.5, names compatible with `packages/ui/src/icons.ts`
  (`cloud-check` → `saved`, `sparkle` → `agent`). The remote cursor is an ink arrow with a
  white halo, a node and a person mark; its size does not depend on zoom.
- **Contrast is a gate.** `lintTokens` 0 problems and `contrastReport` 154/154 in both
  themes; the proposal hull is at least 3:1 against the canvas.

**Consequences.**

- The swap is by value: semantic token names are kept, so components change through
  `tokens.json` and regenerated CSS, not renames. Painters read the new values through
  `readCanvasTokens()`.
- Visual baselines (`pnpm baselines`) and the DS catalogue must be regenerated in the same
  change; help and guide screenshots follow.
- Showing who is editing a note (a participant ring and caret on the object) needs a
  presence field that does not exist; it is a separate ADR and is not part of this one.
- The logo is not changed.

## ADR-182: Paper tones for the tonal palette (amends ADR-127)

**Status:** accepted (2026-11-07); implemented the same day (see Implementation).

**Context.** ADR-181's concept paints stickers as muted paper: warm white, beige, sage,
taupe. The tonal palette (`packages/model/src/colorLevels.ts`, 7 tones × levels 100/300/600)
is model data: a widget stores the hex, so a shared board paints the same colour in a
client that cannot read our stylesheet (ADR-140), and ADR-127 forbids migrating stored
colours. The concept's taupe looked like an eighth tone.

**Decision.**

- **Same seven columns, new 100 and 300 rows.** Keys 1–7, the window grid and tone ids do
  not change. New values:

  | Tone | 100 | 300 |
  |---|---|---|
  | grey | `#f3f1ec` | `#cdc8c0` |
  | yellow | `#ece2c8` | `#d8c79e` |
  | orange | `#e2d2c4` | `#bca996` |
  | pink | `#e8d6d3` | `#cdb0ab` |
  | violet | `#dcd8e2` | `#b9b1c9` |
  | blue | `#d8dde3` | `#aab7c5` |
  | green | `#dedfd4` | `#bcbfa9` |

  Ink `#1E2136` on every value is at least 6.98:1. The 600 row (lines, borders, text) is
  unchanged.
- **Taupe is orange 300**, not an eighth tone.
- **Stored values are not rewritten** (ADR-127 holds). The previous 100/300 values become a
  read-only alias table: `matchColor` names them by tone and level ("Yellow 100"), so the
  window shows the swatch as selected instead of "Custom colour", and choosing any swatch
  writes the new value. Nothing is repainted without a person's action.
- Templates and style presets (ADR-129) switch to the new values in the same change.
- `sticker-*` tokens are the new 100 row.

**Consequences.**

- A room created before the switch keeps its saturated stickers until someone repaints
  them; a room can mix old and new tones for a while. This is the price of not rewriting
  shared documents.
- A sticker's edge against the canvas is below 3:1 by colour alone; the 1 px edge and the
  bottom shadow carry the boundary, as ADR-181 specifies.
- `colorLevels.test.ts` changes its expected values and gains the alias table cases.

**Implementation (2026-11-07).** The new rows are primitives `paper-<tone>-100|300` in
`tokens.json`; the saturated `*-100` primitives only stickers used are removed, the `-300`
ones stay because dark-theme presence colours use them. The alias table is
`PREVIOUS_FILL_LEVELS` in `colorLevels.ts`; `matchColor` reports such a value with
`previous: true`, `paletteValue` gives the entry it stands for, and `isPaletteColor` stays
false for it, so it is never offered. The 300-row words follow the new tones: Taupe, Dusty
pink, Grey blue, Sage. Kanban column accents move to the paper 300 row with the presets.

## ADR-183: Rooms are repainted to the paper tones once, by an operator command (amends ADR-127, ADR-182)

**Status:** accepted (2026-11-07).

**Context.** ADR-182 kept every colour stored before the switch: a room painted with the
saturated 100/300 rows stays saturated, and the window only names those values by tone and
level. Owners of existing installations asked for their rooms to look like the new palette
without repainting each note by hand. Each previous value has an exact successor (same tone,
same level), so the rewrite is a table lookup, not a guess. The older 22-colour palette
(ADR-120) has no such pairs: its values only have a *nearest* tone.

**Decision.**

- **One operator command, `pnpm db:repaint`,** shaped like `db:orphans` (ADR-174). Without
  flags it lists the rooms and how many objects each would change, and changes nothing.
  `--apply --yes` rewrites them. It is not run on startup or on room open: a person decides,
  after a backup, with the service stopped.
- **What changes:** in widgets, the style fields `fillColor`, `strokeColor`, `textColor` and
  `color`; in kanbans, the column `accent`. A value changes only when it is one of the
  fourteen in `PREVIOUS_FILL_LEVELS`, and it becomes `TONE_LEVELS[tone][level]` of the same
  pair. Locked objects are included: the lock guards against accidental edits by people
  (ADR-040, ADR-107), and this is a palette change, not an edit of content.
- **The 22 colours of ADR-120 are not touched.** Mapping them to a nearest tone would be the
  command's opinion, not a fact; they stay "Custom colour" until someone picks a swatch.
- **One Yjs update per room,** appended to `board_updates` like any edit, so history,
  undo-less replay and backups see an ordinary change. The `widgets` projection's
  `fill_color` is updated in the same transaction. Each repainted room writes one audit row,
  `board.palette.repainted`, actor type `system`, with the counts.
- **The read-only alias stays** (ADR-182): a backup made before the repaint, or a room
  imported later, still opens with its swatches named and ringed.
- The table lives in `apps/sync/paper-repaint.mjs` (plain `.mjs`, no build step); a test
  compares it with the model's `PREVIOUS_FILL_LEVELS` and `TONE_LEVELS`, so the two cannot
  drift.

**Consequences.**

- Running it while the service is up is unsafe: a room open in memory does not see the
  appended update and may compact over it. The command says so, and the upgrade guide puts
  it between `db:check` and starting the service.
- A room repainted and then restored from an older backup comes back saturated; running the
  command again repaints it. The command is idempotent: a second run finds nothing to do.

## ADR-184: A line is drawn a little short of the objects it joins

**Status:** accepted (2026-11-07).

**Context.** A connector's end sits exactly on the object's edge (ADR-029). With paper
notes (ADR-181) an arrow head pressed against the sheet reads as part of the note, and the
note's shadow swallows the start of a line under its bottom edge. The concept leaves a small
gap between the line and the sheet.

**Decision.** The painter draws `insetPath(path, CONNECTOR_GAP)`: each end is pulled back
along its own first segment by 8 board units, at most a third of that segment. The gap is
part of the picture only. Anchors, end handles, hit-testing, the label position and the
stored ends stay on the edge, so a person grabs a line where it attaches and nothing in the
document changes. The gap is in board units, like the line width and the arrow head
(ADR-052), so it scales with zoom and with exports.

**Consequences.** Every existing line looks shorter by 8 units at each attached end; no
data changes. A line hovered or selected shows its highlight along the drawn path.

## ADR-185: A participant's mark has one ring (amends ADR-181)

**Status:** accepted (2026-11-07).

**Context.** ADR-181 drew a person's avatar as a white circle with an ink outline and a thin
inner ring in their colour; one's own avatar added a third, outer ring. At 24–28 px the two
or three concentric lines read as a double contour rather than as one mark.

**Decision.** The mark is a white circle with ink initials and one 1.5 px ring in the
person's `presence-*` colour. One's own avatar has the same ring at 2.5 px instead of an
extra outline. The remote cursor's mark is the same circle (ADR-056 painter, screen pixels).
The agent keeps its square with an ink outline and hatching: it has no colour to put in a
ring.

**Consequences.** People are told apart by initials first and colour second, so the
difference never rests on colour alone. `.rm-avatar` loses its inset box-shadow rings.

## ADR-186: A note with no stored fill is painted the default paper yellow (amends ADR-182)

**Status:** accepted (2026-11-07).

**Context.** A note created in the app always stores its fill (yellow 100). A note created
through the API, an import or a seed may store none, and the painter then fell back to
`#FFDD33`, the saturated yellow of the captured templates. After ADR-182 such a note is the
only bright yellow on a paper board, and `db:repaint` (ADR-183) cannot fix it: there is no
stored value to rewrite.

**Decision.** An absent fill is painted, shown on the object bar and given to the editor as
`TONE_LEVELS.yellow[100]` (`defaultNoteFill()` in `@remo/model`). Nothing is written to the
document. A fill stored as an imported colour name (`"yellow"`, `"green"`, …) is a stored
value and keeps its colour, like any custom colour (ADR-127).

**Consequences.** Notes without a stored fill change appearance from saturated to paper
yellow everywhere at once, with no data change. A note with no fill and a note painted
yellow 100 look the same, but only the second has a stored value the window can ring.

## ADR-187: An arrow head is a rounded point the line ends inside (amends ADR-052)

**Status:** accepted (2026-11-08).

**Context.** The head was a sharp 14-unit triangle at the line's end, and the line was
stroked to the same point with a round cap. On anything thicker than a hairline the cap
showed past the point as a small bump, and on a thick line the fixed head was smaller than
the line could carry.

**Decision.** `roundedArrowHead` in `@remo/canvas` builds the head: two converging sides
with corners rounded by half the line width, its rounded apex exactly on the line's end.
The line is drawn only to a point inside the head (60 % of its length back), so no cap
shows past the point. The head length is `max(14, 10 + 2 × width)`: unchanged at the
default width 2, longer on a thick line. Everything stays in board units (ADR-052).

**Consequences.** Lines look the same at their ends in every routing. Hit-testing, handles
and the stored ends are unchanged: only the picture moved.

## ADR-188: A plan is previewed on the canvas, with a task panel instead of a modal (supersedes the preview dialog of ADR-142 M3 and ADR-143)

**Status:** accepted (2026-11-08).

**Context.** ADR-142 (M3) showed a proposed plan in a modal dialog with an SVG miniature;
ADR-143 reused it for tidying. The modal dims the room, so a person checks a miniature of
the room instead of the room itself, and cannot pan to see what the proposal sits next
to. The approved concept (ADR-181, `docs/design/DESIGN.md`) shows a proposal as a dashed
hull on the canvas and a task panel with the write path and the undo in words.

**Decision.**

- **The canvas is the preview.** While a plan is under review, the overlay layer draws it
  over the live room: created frames as the proposal hull (rounded dashed outline,
  `agent-proposal`, corner `0.18 × min(w, h)`, dash 6/5, 1.5 screen px), created leaves
  as dashed ghost boxes, moved objects as ghosts at their target positions, and planned
  connectors as dashed lines between planned objects. Nothing is written to the document;
  the overlay is the same layer as cursors and the marquee (ADR-056).
- **The geometry is one pure module,** `proposal.ts` in `@remo/canvas`, tested without a
  browser. It replaces the two SVG miniatures (`AgentPlanMap`, `TidyPlanMap`) and
  `agentPlanGeometry.ts`; a broken or partial plan still never throws.
- **A task panel, not a modal.** The plan opens in a non-modal panel at the bottom of the
  room (ink 1.5 `border-panel`, `radius-2xl`, collapsed height `panel-tasks-height`). The
  room stays interactive: a person can pan, zoom and select while reading. The collapsed
  panel carries the status, the counts, the blocked reason, the apply phase and the
  buttons; "Details" expands the rest in place — warnings, the object list, the file and
  selection notes, the tidy strategy switch. Escape or Close leaves the preview without
  rejecting the plan, as the dialog did.
- **The camera fits the proposal once** when the preview opens, above the panel. It does
  not follow later changes; a person who moved the camera keeps it.
- **The apply flow is unchanged** (ADR-142): approve on the server, one local transaction
  as the only writer, then `applied`; a critical warning keeps Apply disabled; the result
  stays in the panel with the undo hint and "Show in room"; a plan applied in another tab
  shows the result and no undo.

**Consequences.**

- The plan has one picture, the room itself; the miniature and its caption are gone. The
  counts and bounds sentence stays as text in the panel, so a screen reader still hears
  the shape of the plan.
- On a phone the panel is a bottom sheet with the same buttons (DESIGN.md).
- Browser scenarios that read the miniature now read the overlay through the debug probe.

## ADR-189: A room agent writes a first draft immediately, under shared history

**Status:** accepted (2026-11-09). Extends ADR-066 (agent as a principal), ADR-142
(plans), and ADR-188 (the task panel). Delegation is deliberately out of the first
version.

**Context.** The first version of the agent surface asks a person for a plan, previews it
on the canvas and waits for an approval that applies it in the local tab. That is right
for an exploratory structure, but it is the wrong shape for "give the agent a task and
get a first working draft in the room". The draft has to exist when the author's tab is
closed, the team has to see it appear and discuss it in place, and the request, the
attempts and the result have to survive a reload. A modal or a plan preview also makes
the draft a private proposal instead of a shared artefact.

**Decision.**

- **One assigned agent per room.** The room owner assigns one of their own active agents
  (`board_agents`). There is no per-person allowlist in v1: only the agent's owner, who
  is also the room owner at assignment time, can give it tasks. A public link blocks
  assignment. Transferring the room clears the assignment and stops unfinished work.
- **A task thread is the unit of history.** `agent_threads` and `agent_thread_messages`
  live in the organisation and the room. A message keeps the author, the agent name at
  the time of the attempt, the task, the status and the frames it produced. Members of
  the organisation with access to the room read the history; a guest does not. Deleting a
  frame keeps the thread and marks its link unavailable.
- **The draft is written by the server, not applied by a tab.** The new `room-draft`
  skill validates a plan, places it in the nearest free area, and writes a frame with its
  children and connectors in one transaction. The result carries `frameId` and
  `createdIds`; the thread message records them. The author's tab is not required.
- **Undo is an agent step, not a Yjs step.** A remote write is not in the local
  `UndoManager`. The client keeps the created ids of the latest draft by this person and
  `⌘Z` deletes them as one local transaction when there is no newer local edit to undo
  first. Redo therefore brings the draft back; a draft edited by a person is still
  removed as a whole, which is the honest meaning of "undo the agent's action".
- **One running task per room, queued tasks visible.** A partial unique index on
  `agent_tasks(board_id) where status = 'running'` serialises the room; further requests
  wait in the queue. The queue is shown in the thread, not hidden behind a spinner.
- **The rights are re-checked before the write.** Assignment, agent state, room access,
  `board.edit`, the public-link gate, the org policy, the budget and the skill
  capabilities are all checked when the task is created and again immediately before the
  document is touched. Revoking the assignment, disabling the agent or stopping the task
  before the write leaves the canvas unchanged.
- **The result is a normal frame.** It has the usual `agent {id, name, taskId, skill}`
  provenance and a title `Draft by <agent> · <name>`; every object lives inside it.
  Citations are ordinary widget links to the source, so a deleted source reads as
  unavailable rather than disappearing silently.
- **Only explicit material leaves the room.** The prompt carries the task text, the
  thread's messages and the objects the author selected, with the selection named in the
  panel before sending. Comments, other rooms and other threads are not sent.

**Consequences.**

- A draft is immediately editable like any other content; the author loses the all-or-
  nothing undo of ADR-142 and receives an explicit agent undo instead.
- The server becomes a writer for this skill, so the runner must flush the room and only
  then mark the draft ready (the existing `flushApplied` contract).
- History is content-adjacent metadata, so it needs the same tenant policies and a
  retention rule on room deletion.
- The preview flow of ADR-142 and ADR-188 stays for the existing skills; the two modes
  coexist, with different contracts stated in the UI.

**Limits.** One agent per room, one running task, no delegation, no public links, and no
background work without a request. The model can still produce a plausible but wrong
draft; the pilot measures rework, not only time to the first frame.

## ADR-190: The room owner can clear the agent history

**Status:** accepted (2026-11-09). Extends ADR-189.

**Context.** Room tasks keep a conversation: requests, attempts, statuses and links to
the frames they produced. That history is useful evidence, but it also accumulates:
a person tries several phrasings, the result is replaced, and the panel turns into a
list of abandoned attempts. The team cannot remove a draft from the room without also
removing the conversation, and the reverse was not possible: the history had no delete.

**Decision.**

- **Delete one thread or all threads of the room.** A thread is the unit: the request,
  its clarifications, the statuses and the links to frames. There is no per-message
  delete in v1; a conversation is edited by starting a new one, not by rewriting it.
- **Only the room owner deletes.** This is the same person who can ask the agent
  (ADR-189); a reader keeps the history, which is the shared record. The server checks
  the owner again, not only the panel.
- **Frames are content, history is a record.** Deleting a thread never deletes a frame
  or any object; the frames stay ordinary room content. Deleting a frame never deletes
  the thread (ADR-189 already marks the link unavailable).
- **Unfinished work stops.** A queued or running task in the deleted thread is
  cancelled before the rows go; the runner re-checks before writing, so a draft cannot
  arrive after the history that explains it has disappeared.
- **Audit is not erased.** The deletion writes `agent.thread.delete` or
  `agent.thread.clear`; the AI journal and the task rows stay as the operational record.
  The visible conversation is what a person cleans up, not the evidence of what the
  server did.
- **The public-link gate is unchanged.** History is never readable through a link; the
  owner may delete it while the link is on, because deletion exposes nothing.

**Consequences.** A room can be reset to a clean agent panel without touching its
content. The only way back is the audit/AI journal, not an undo: history deletion is
deliberate and is not in the document's undo stack.

**Limits.** No per-message delete, no restore from the interface, and no bulk delete
across rooms. A deleted conversation cannot be reconstructed into the panel.

## ADR-191: The room owner can delegate requests to selected editors

**Status:** accepted (2026-11-09). Supersedes the owner-only launch rule in ADR-189.

**Context.** The room agent is shared with the team. Its owner needs to choose which
colleagues may request drafts while keeping control over the agent and its budget.

**Decision.** The room assignment stores the selected user IDs. Only the room owner
can grant or revoke this permission. An invitee must be an active organisation member
with edit access to the room. The agent still acts with its owner's existing authority.
The server checks the requester's access and the assignment at submission and execution.
Removing a grant stops unfinished work by that requester. Removing or replacing the
assignment clears its grants. The owner turns off the agent before enabling a public link and confirms that existing
drafts will be visible to link visitors. A room with an active link cannot accept requests.
Ordinary room access and shared history continue to follow the existing rules.

**Consequences.** The owner can manage the allowlist in the room agent panel. The same
person can lose launch permission and retain access to existing drafts and history.
An owner can stop any task in the room. A delegated requester can stop their own task.

## ADR-192: A room skill is a procedure plus a layout

**Status:** accepted (2026-11-09). Extends ADR-189.

**Context.** Fourteen product-research, process and delivery cases were specified as
skills. Copying the room-draft endpoint for each one would produce fourteen permission
paths, fourteen validators and fourteen ways to place a box. The cases differ in what
the model is asked and what the reader needs to see, not in how a draft reaches the
board.

**Decision.**

- **A skill is a manifest:** a procedure, a result kind and its quality checks. The
  room-draft pipeline is unchanged: one task, one thread, one immediate write, the same
  budgets, audit, idempotency and source expansion.
- **The server owns the layout.** A skill returns meaning, not coordinates. Three
  layouts cover the catalogue: a **process graph**, **zone columns** (requirements and
  later retrospective/planning pages) and a **story-map matrix** (MVP and later
  prioritisation).
- **Requirements discovery** uses six zones in two rows of three: context, actors,
  scenarios, data and rules, constraints, questions. **MVP scoping** uses actions as
  columns and MVP / next / out as rows, with an explicit boundary marker.
- **Quality checks live with the procedure.** The prompt states them and the skill
  manifest can report them later; a model answer that does not satisfy the shape is
  refused before anything is written, while display text is clipped rather than fatal.
- **A new case is a prompt and a spec, not a route.** Cases that share a layout share
  the validator and the tests; only a different layout is a new engine.
- **The catalogue is added in clusters**, not all at once: the zones cluster first,
  then the matrix, then the graph. Each cluster is measured by rework before the next.

**Consequences.** The remaining cases can be added without widening the security
surface or the panel's write path. The model still decides content; a bad procedure is
a content problem, not a new code path. The user sees a growing skill picker, and the
documentation lists the cases that actually exist rather than the whole catalogue.

**Limits.** No custom user skill upload in this version; no per-skill budgets yet; the
matrix and graph layouts are fixed, not user-editable templates.

## ADR-193: A locked object shows a lock on the canvas (amends ADR-040, ADR-107)

**Status:** accepted (2026-11-10); implementation pending.

**Context.** A lock (ADR-040, author lock ADR-107) is visible only in the object bar. On the
canvas a locked note looks like any other, so a person drags it, nothing moves, and the
reason is not on screen. The owner asked for a lock icon on every locked object, of every
type, as a general rule of the canvas, not of one mockup (design review of R7, 10.11.2026).

**Decision.**

- Every locked widget — sticky note, shape, text, card, frame, image, connector label —
  carries the `lock-on` icon in its top-right corner, inside the bounds, 16 screen px, ink at
  75 %. An author lock (ADR-107) uses the same icon; who locked it stays in the object bar.
- The badge is painted by the overlay layer in screen pixels, like selection handles, so it
  keeps its size at every zoom and is not part of the object's own picture.
- It is state, not content: exports (PNG, PDF) and presentation do not show it.
- It is not a control: clicking it selects the object as usual; unlocking stays in the object
  bar, where the rights check lives.

**Consequences.** One painter change and a pure "where is the badge" function with a unit
test; a visual baseline with a locked object. A small object may have the badge cover a
corner of its text; the badge yields no space.

## ADR-194: Light theme by default, no "system"; theme and language sit at the right edge of every header (amends ADR-150)

**Status:** accepted (2026-11-10); implementation pending.

**Context.** ADR-150 stores `theme` as `system | light | dark` and puts the theme and the
language in the account menu. The owner decided (design review of R1, 10.11.2026): the theme
is the person's explicit choice with light as the default, and both preferences are one click
from any screen, always in the same place.

**Decision.**

- **Two values.** The theme is `light` or `dark`. An account with no choice, or with the
  stored value `system`, is read as `light`; the stored value is rewritten only when the
  person picks a theme. The column keeps accepting `system` for one release so an older
  client cannot fail the write.
- **Two icon buttons at the right edge of every header** — the home and the room — after the
  account (home) or after "Share" (room): the theme (sun / moon) and the language (`RU` /
  `EN`). Each toggles in one click and names the next state in its accessible name. They are
  always the last two controls, so they never move between screens.
- The account menu stops offering the theme and language segments: one place, one
  mechanism. The values still follow the account (ADR-150's wire shape is unchanged).

**Consequences.** The `system` option and its media-query listener go away; help and guide
pages that describe the account menu change. A person who relied on the system theme gets
light once and chooses again.

## ADR-195: Continuing from an object is a quiet "+" on its edge (amends ADR-137, ADR-080)

**Status:** accepted (2026-11-10); implementation pending.

**Context.** The continuation already exists (ADR-137 port click, `Tab`, editor `Tab`) but is
invisible: ports appear on hover only. The UX package proposed explicit "Continue right /
below" buttons in the object bar; the owner rejected them as heavy and asked for minimal
translucent calls to action on the object's edges (design review of R5, 10.11.2026).

**Decision.**

- **A selected, editable sticky note or shape shows a translucent "+" on each side that has a
  port**: 24 px visual, 44 px hit area, ink at 55 % on a translucent white disc, thin outline.
  It is visible whenever the object is selected — not on hover only — and is a real button
  reachable with `Tab` and `Enter`. The object bar no longer carries continue buttons.
- **Hover or focus reveals it and paints the preview** (ADR-188's overlay layer): a dashed
  ghost of the copy and a dashed line when the slot is free, or the highlighted target and
  the dashed line when it is occupied. Nothing is written until the click.
- **The click is ADR-137's port click**, unchanged: a free slot grows the copy and opens its
  text; an occupied slot connects to the chosen target; an existing pair does nothing and
  says "Already connected". In an occupied slot a second action, "Create new", places the copy
  in the nearest free place in that direction and shows it before the click.
- **Touch:** the first tap on "+" shows the preview, the second confirms. Shift is never the
  only way to reach a choice. `Tab` keeps its ADR-137 meaning.
- The "+" hides while typing, dragging, resizing and on objects the person may not edit.

**Consequences.** Ports and the "+" are one affordance: the drag-from-port gesture stays for
drawing a line to a chosen object. The preview needs a pure placement function shared by the
painter and the command, so what is shown is what is created.

## ADR-196: A section can be a table: axes, cells and their actions (extends ADR-070, ADR-110)

**Status:** accepted (2026-11-10); implementation pending. The model below is the contract
for the T1–T13 designs; field names may still change before the first migration.

**Context.** The MVP's second step is "the same material becomes a structure": a section
(frame) gets rows and columns, its objects keep their identity, links and comments, and the
mode can be removed without losing anything. Kanban stays a different tool (cards, statuses,
WIP); a table holds ordinary objects. In design review (R9, 10.11.2026) the owner added axis
insertion between neighbours, moving and deleting axes, several objects per cell, and the
table moving as one piece.

**Decision.**

- **Model.** `frame.layout` is absent (free) or `{ kind: "table", columns: Axis[], rows:
  Axis[] }`; `Axis = { id, title, size?, vertical? }` with stable ids — order and titles are
  never identity. A child object may carry `cell: { rowId, columnId }`. A cell holds one or
  more objects arranged freely inside it: each keeps its offset in the cell, so the arrangement
  survives a resize, a move of the table and a round trip through free layout. The cell grows to
  fit them; objects are never scaled or cropped. Absent
  `layout` reads as free: no migration of existing rooms. An older client that meets an
  unknown `layout` must not rewrite it (version gate before release).
- **A selection moves between cells as one**: objects from one or several cells dropped on a
  cell land in it keeping their relative arrangement; the target cell is the one under the
  pointer (or the one chosen in "Move to cell…"), a header never accepts objects, and the move
  is one transaction and one undo.
- **Fills are optional overrides, kept out of the way.** The table background, the header
  background and the background of a chosen column, row or cell may be set from the tonal
  palette (stored as hex, ADR-127); the most specific wins: cell, then row, then column, then
  table. They live in a folded "Table appearance" group of the section panel, never on the
  canvas; "As before" clears an override. Text on a fill keeps automatic ink (ADR-038).
- **Moving the section moves the table**: every object keeps its cell and its offset inside
  it; nothing is re-laid out.
- **Axis actions**, each one transaction and one undo: add at the end ("+ Column" right,
  "+ Row" below); insert between two neighbours (a quiet "+" on the header boundary, as in
  ADR-195); move left/right (up/down); rename; turn a column header vertical; set its size; delete.
- **Axis size has two modes.** `auto` (the default): the column width or row height follows
  the outermost objects in it plus a small fixed padding; an empty axis keeps the minimum that
  holds one object. `manual`: a preset (narrow, medium, wide) or pixels. Dragging the boundary
  switches the axis to manual; a double click on the boundary returns it to auto. Objects are
  never scaled or cropped: manual size cannot go below the objects it holds.
- **Deleting an axis that holds objects asks first**: move them to the neighbouring column on
  the left or on the right (row above or below), or delete the axis together with them. The
  default is the move; a neighbour that does not exist is not offered at all (an edge column
  offers one side only). An empty axis is deleted without a question.
- **"Remove table"** returns the section to free layout; objects stay where they are on
  screen and their cells are kept, so turning the table back on restores the structure.
  Deleting the section keeps its objects (ADR-070); "delete with contents" is separate.
- **Concurrency.** Axes and cells live in the shared document with stable ids; two people
  adding an axis get two axes. If an axis is deleted while someone moves an object into it,
  the object lands where the deleter's choice sent that axis's objects. Last write wins for
  titles and sizes; undo is local.
- **Every mutation goes through the command layer** with the room's edit check, like every
  other change (ADR-094); exports and backups carry the layout.

**Consequences.** New model fields need read support in `@remo/model`, the document commands,
the painter, hit-testing, export, backup and the AI projection. A hidden DOM table mirrors
the canvas grid for screen readers. Not decided here: limits on axes and objects (to be
measured), presentation order beyond "by rows", and whether first-axis seeding defaults to
"lay out by position" or "keep in the first cell" (session hypothesis H4).

## ADR-197: The first visit starts with a room, not a directory (extends ADR-168)

**Status:** accepted (2026-11-10); implementation pending.

**Context.** A new account lands on the organisation home and meets search, sorting,
direction, trash, pagination and tile menus before it has one room. The empty room then
says "Pick a template in the More menu", so the first useful action is behind a menu. The
owner's design review of P1–P3 (10.11.2026) fixed the first path: one room, two equal
starting points, and the directory only when there is enough to direct.

**Decision.**

- **Home while the organisation fits on one page.** With no more than `PAGE_SIZE` rooms in
  the current view, the home shows the organisation context, one primary "New room", the
  room tiles, and a quiet "Trash" link. Search, sorting, direction, pagination and the tile
  menus (emoji, duplicate, delete) appear only when the view has more than one page. The
  same screen with more rooms is the existing directory (ADR-168), unchanged.
- **New room.** "Start empty" is the default; a template is an optional choice. The
  organisation and team fields appear only when there is more than one. The primary button
  says "Create room".
- **Empty room.** "Start with a note or a shape" with two equal actions; "Text" is a
  tertiary action and an example is a quiet link. The old "Pick a template in the More
  menu" sentence is removed. A note or shape is created at the centre of the viewport and
  opens for typing; `Escape` ends the input.
- **Examples are the authored templates.** The home's quiet examples open the new-room
  dialog with that template chosen; there is no demo room yet. A "scheme" example waits
  until a diagram template exists; the home does not invent one.
- **Properties.** A person with no stored inspector choice starts with the inspector
  closed. A stored `open` stays open; the choice remains a browser preference (ADR-032,
  ADR-123) until per-account preferences replace it (ADR-194's follow-up).
- **No mandatory onboarding.** None of these states adds a tour, a checklist or a gate. The
  rail, the empty state and the home remain the only entry points; every action is still a
  canonical command.

**Consequences.** The home has two layouts, and the directory layout is the existing one.
`WorkspaceHome`, `NewBoardDialog`, the empty-room overlay and the inspector default change;
the "example" path needs the new-room dialog to accept a preselected template. The empty
state's two buttons call the same creation commands as the rail, so there is no second
creation mechanism. Help and the guide that describe "choose a template in the More menu"
must be updated with the first path.

## ADR-198: Gathering a selection into a section is one command (extends ADR-196)

**Status:** accepted (2026-11-10); implementation pending.

**Context.** ADR-196 lets a selection move between table cells, but the first step of the
table path is still missing: turning several ordinary objects into a section without
copying them or dragging a frame by hand. The design review of P6/T2 fixed the shape of
that step: the section is drawn around what is already there, membership is one operation,
and conflicts are explained before anything moves.

**Decision.**

- **What can be gathered.** Two or more ordinary objects — sticky note, text, shape,
  image, stamp — can become one section. Connectors, cards, a kanban and a frame itself
  are not members; connectors between gathered objects stay where they are.
- **The box.** The section is the union of the gathered objects' boxes plus a fixed
  padding (the same value the design uses for the preview), placed behind them. The
  objects keep their world positions, size, text, style, links, comments and ids.
- **One transaction.** The frame and every membership change are written in one
  transaction and undo as one step. The section is selected after the command; its title
  is the localized "Section" and is editable in place.
- **Conflicts are decided before the write.** A locked object is not moved; the command
  reports it and the person may gather the rest or cancel. An object that already belongs
  to another section may be taken out and gathered, or skipped; the choice is explicit.
  A section inside a section is refused. The UI previews the boundary before the click.
- **No second creation mechanism.** The command is the same document operation the
  section panel and the arrange bar call; the rail's "Section" tool still creates an
  empty frame. The gather action is available only for a compatible selection.
- **No data loss.** Removing the frame later keeps its objects (ADR-070); gathering does
  not delete or copy anything.

**Consequences.** A new command in `packages/doc` (one transaction, unit-tested), an action
in the arrange bar with a boundary preview and a conflict confirmation, and an e2e
scenario for ids, links and undo. Nested sections, per-cell permissions and converting a
gathered section to a table remain out of scope; the table itself is ADR-196.

## ADR-199: A table cell keeps the object in world coordinates, and fills are named overrides (extends ADR-196)

**Status:** accepted (2026-11-10); implementation pending. This is the model contract
E6.1 implements; field names may still change before the first migration.

**Context.** ADR-196 says a child keeps its offset in the cell and that table, header,
column, row and cell may carry a fill, but the schema did not name either field. Two
implementations could read the same sentence differently and write incompatible documents.

**Decision.**

- **`frame.layout`** is absent (free) or `{ kind: "table", columns: Axis[], rows:
  Axis[], active?: boolean, appearance?: TableAppearance }`.
- **`active: false`** keeps the axes and cells but paints the free layout, so "Remove
  table" is reversible: the structure returns when the person turns the table on again.
  Absent means active.
- **`Axis = { id: string; title: string; size?: "auto" | "narrow" | "medium" | "wide";
  vertical?: boolean }`.** Ids are stable; order and title are not identity.
- **A child stores `cell: { rowId: string; columnId: string }`.** The object's `x`/`y`
  remain absolute world coordinates, as everywhere else in the document. The cell box is
  derived from the axes and the objects it holds; the offset inside the cell is
  `object centre - cell origin` at paint time. Moving the section moves the children
  through `parentId`, so their offsets survive; resizing an axis moves the cell edge, not
  the object, and the object stays in the cell. No second coordinate system is stored.
- **`TableAppearance`** holds optional hex overrides: `table?: string`, `headers?:
  string`, `columns?: Record<axisId, string>`, `rows?: Record<axisId, string>`, `cells?:
  Record<"rowId:columnId", string>`. The most specific wins: cell, then row, then column,
  then headers/table. An absent key means "as before"; clearing an override deletes the
  key. Fills never change the object's own style (ADR-127).
- **Reading.** A missing `layout` is free (no migration of old rooms). A malformed
  `layout`, axis, cell or fill is dropped by the reader (ADR-171), so a bad value falls
  back to free/absent instead of blanking the room. A cell that names a missing axis is
  ignored; the object stays in the section.
- **Writing.** Axis and cell changes go through the document command layer in one
  transaction each; exports and backups carry `layout`, `cell` and `appearance`, and an
  older client must not rewrite an unknown layout (version gate before release).

**Consequences.** `@remo/model` gains the table types and the reader; `@remo/doc` gains
the axis/cell commands; the painter, hit-testing, export, backup and AI projection read
the same fields. Limits on axes and objects, presentation order beyond "by rows", and the
default first-axis seeding remain open (ADR-196, H4).

## ADR-200: A table section is presented cell by cell, row by row (extends ADR-196)

**Status:** accepted (2026-11-10).

**Context.** ADR-196 left presentation order beyond "by rows" open. A table section is one
item in the presentation order, but its material is arranged in cells; showing the whole
frame at once makes a small cell unreadable on a projector, while treating every cell as a
separate editable slide would duplicate the table in the order and in the panel.

**Decision.**

- **One item, several steps.** A table section stays one entry in the presentation order.
  While presenting, it expands into steps in row-major order: the top row left to right,
  then the next row. An empty cell is still a step; a table with no rows or columns is one
  step that shows the whole frame.
- **The step fits the cell with its headers.** The camera fits the union of the cell, its
  column header and its row header, plus padding, and paints a focus ring around the cell.
  The audience keeps enough context to know where the cell sits without the whole section
  shrinking to a stamp. The present bar names the column and row of the current step.
- **Following follows the step.** Awareness carries the step index, the section id and the
  optional cell ids. A follower fits the same step, not the presenter's viewport; an older
  payload without a cell is a whole-frame step.
- **The order stays the section's.** Moving or removing a table in the presentation panel
  moves or removes the whole section, not individual cells. Non-table slides remain one
  step each.
- **No second ordering rule.** The row-major order is derived from the axes, never stored
  as a separate slide list. Reordering axes reorders the presentation steps.

**Consequences.** The presentation hook gains a step list and a cell camera box; the
presentation layer paints one focus ring; awareness stays backward compatible. Per-cell
speaker notes, skipping empty cells and a custom presentation order remain open.

## ADR-201: A table section's edge is the table; tidy leaves tables alone; empty cells are not presented; "+" and the port are one handle (amends ADR-143, ADR-195, ADR-196, ADR-199, ADR-200)

**Status:** accepted (2026-11-10); implemented on `feat/onboarding-e1-e6`.

**Context.** Acceptance of E1–E6 (`docs/design/acceptance-e1-e6.md`) and seven questions from
development left behaviour the earlier records did not settle: a table drawn past its
section's frame, objects crossing into the header column, tidy moving objects inside a
table without regard to cells, empty cells shown as presentation steps, and two handles —
the continuation "+" and the connection port — about 30 px apart on every side.

**Decision.**

- **The section's edge is the table's edge.** In table mode the section's box is the
  headers plus the sum of its columns and rows; there is no free margin. The frame's resize
  handles are hidden; size changes only through the axes (ADR-196, ADR-199). Adding or
  removing an axis grows or shrinks the section in the same transaction.
- **An object stays inside its cell.** A cell grows to hold its objects; an object never
  overlaps a header or a neighbouring cell. Moving an object larger than the target cell
  into it grows that cell's axes.
- **"Remove table" keeps the box.** With `active: false` the section becomes free with the
  bounds the table had; objects do not move; turning the table back on restores axes and
  cells (ADR-199).
- **Deleting a table section** keeps its objects on the canvas (ADR-070); the table
  structure goes with the section; the confirmation names the number of objects; one undo.
- **A table is a view of a section, not an object.** There is no "Table" tool on the rail.
  "Table" in the section's properties stays the only entry; once a section is a table, the
  canvas shows quiet "+ Column" / "+ Row" at its edges and "+" on the header boundaries.
  "Move to cell…" lives only in the selected object's properties.
- **Tidy leaves table sections alone.** A section in table mode is a fixed block for tidy:
  its objects, cells and membership are not changed, and the plan carries a warning that
  names the table. Laying out by cells is not part of tidy.
- **Empty cells are not presentation steps.** A table section presents only the cells that
  hold objects, in row-major order; a table with no objects is one step showing the whole
  section. The step keeps its frame: the cell with its column and row headers.
- **The "+" and the port are one handle.** On a selected editable note or shape each side
  shows one "+": a click or `Enter` continues (ADR-195), a drag from it draws a line to the
  chosen object as the port did. The separate port circles are not drawn for the selected
  object.
- **One settling step keeps a section equal to its table.** Grid sizes depend only on the
  objects' own dimensions (widest/tallest cell content plus padding, never below the manual
  size or the minimum), so the layout is a fixed point: each cell's objects move together so
  their union starts at the cell's padding corner, and the section keeps its top-left corner
  and takes the grid's size. It runs once at the end of every local transaction that changed
  a widget, inside it — axis commands, drops, typing that grows a note, deletes — so no
  command has to remember it and each change stays one undo. A settled table writes nothing;
  two peers settling the same state agree. A cell that no longer names an axis of the
  object's own section is forgotten in the same step.
- **A manual axis size can be pixels.** `TableAxis.size` is `auto`, a preset or a positive
  number of pixels, clamped to the axis minimum and 2 400 px. Dragging a header boundary
  sets pixels, a double click or `Delete` on the focused boundary returns to Auto, arrow keys
  step by 8 px (Shift: 40). A manual size is a floor: content still fits (decision above).
- **Paging a presentation by keyboard is PageDown / PageUp.** The arrow keys keep panning
  and nudging, so a live edit never turns into a slide change (refines ADR-108's key list).
- **"Gather into section" shows the box before the click.** The outline comes from the same
  pure plan the command uses, so the preview and the result cannot disagree (ADR-198).
- **The first content of an empty room keeps the view when it is already in sight**
  (ADR-197); content larger than the view is still fitted once.

**Consequences.** The table painter and hit-testing derive the frame box from the axes; the
frame command refuses a direct resize in table mode; the cell-fit rule needs a unit test with
an object larger than its cell; the tidy builder skips table sections and its tests gain a
table case; the presentation step list filters empty cells; the edge handle gains the drag
gesture and the port painter skips the selected object. Mockups T5, T8 and T11 are updated
to match. A client older than this record reads a pixel size as an invalid axis and drops
it, so the web client and the sync service must be deployed together (they ship as one
release).

## ADR-202: Table header text wraps, grows its header, and never squeezes (extends ADR-196, ADR-201)

**Status:** accepted (2026-11-11).

**Context.** Design review of the table found two header defects: a vertical column title was
squeezed back into the fixed 40 px header band, and long row names could not be expanded or
wrapped. The same review found that deleting an empty axis asked what to do with zero
objects. A header is readable text, not a fixed-size cell.

**Decision.**

- **A header title is laid out, not clipped.** Whitespace is collapsed; text wraps by
  words inside the header. A title longer than the header can show ends with an ellipsis,
  never a horizontally squeezed glyph. A title longer than 100 characters is shortened
  before wrapping.
- **A row-header strip grows to its longest row name**, from the 128 px minimum to a
  260 px cap; a longer name wraps inside the cap.
- **A horizontal column header grows the header band** when its wrapped title needs more
  than one line, up to a 260 px cap. A **vertical** column header rotates the full title and
  grows the band to fit its length, again up to the cap; the painter does not scale or
  compress it. Past the cap the title is ellipsized.
- **The table owns the resulting size.** Header growth is part of `layoutTable`, so the
  section reflow (ADR-201), hit-testing, export and the resize handles use the same numbers.
- **An empty axis is deleted without a question.** Asking what to do with zero objects is
  noise; only an axis with objects opens the move-or-delete confirmation. Long neighbour
  names in that confirmation wrap instead of clipping the button label.
- **No second text model.** Header text is the axis title; appearance still owns fills,
  and the screen-reader mirror reads the same title.

**Consequences.** `layoutTable` gains header metrics, the painter gains word wrapping and
ellipsis, and the header cards describe the behaviour. Rich text in headers, per-header
font size and manual row-header width are not part of this decision.

## ADR-203: A cell keeps an object's offset; the table may move a locked object (amends ADR-201)

**Status:** accepted (2026-11-11).

**Context.** Acceptance review of ADR-201 asked two follow-up questions. First, a table
reflow that put every cell's objects at the padding corner on every local change made a
free arrangement inside a cell impossible: moving a note within a large cell snapped the
whole cell group back to the top-left. Second, ADR-040 says a lock stops a move, while a
table's own layout may need to move a locked member to keep it inside its cell.

**Decision.**

- **A cell keeps the object's offset.** The reflow does not recenter a settled cell. Axis
  sizes cover each object's own box and its right/bottom offset from the cell origin; a
  deliberate move inside the cell survives. Only a member that crossed the padding into
  the header or a neighbouring cell is moved back, so the header stays clear (ADR-201).
- **The table may move a locked object.** Lock guards gestures and direct edits, not the
  table's own layout. A locked member moves with its cell when the table repairs it or
  when the group has to shift; the table is the owner of the cell arrangement, as a
  kanban owns a card's place.
- **No second coordinate system.** The object still stores world `x`/`y`; the offset is
  the difference from the cell origin at layout time. Moving or resizing the section moves
  the children through `parentId`; the offset follows.
- **The table remains exactly its grid.** The top-left corner stays fixed, the frame takes
  the grid's size, and a repair that shifts a group is measured again before the frame is
  written, so one transaction ends at the fixed point (ADR-201, ADR-202).

**Consequences.** `tableReflow` only repairs crossed padding; `tableAxisSizes` measures
offset-aware extents. Tidy still leaves a table section alone (ADR-201). A locked object
may move during a table layout change, which is recorded here rather than in ADR-040.

## ADR-204: A merged block is a span of axes, not a new cell (extends ADR-196, ADR-199, ADR-201)

**Status:** accepted (2026-11-11). The UI entry point is a design decision still open; the
model, geometry and commands below are the contract the UI will call.

**Context.** A table section can arrange objects in cells, but a report-like table often
needs one heading over several columns or one tall cell across rows. The obvious copy of a
spreadsheet — rewriting the cell matrix with a larger cell and hidden neighbours — would
introduce a second grid next to the axes and break the rule that geometry is derived
(ADR-196, ADR-199). The owner asked for merge and split without giving up the section view.

**Decision.**

- **A span is a named block of axes.** `frame.layout.spans?: TableSpan[]` with
  `TableSpan = { rowId, columnId, rowSpan, columnSpan }`, anchored at its top-left cell.
  Ids are axis ids; counts are whole numbers ≥ 1. A span with `rowSpan * columnSpan = 1`
  is not stored. Spans never name coordinates or sizes: the block is the union of the
  axes between its anchor and its last covered axis.
- **Covered cells keep their identity.** The axes are unchanged, an object may still carry
  `cell` naming a covered cell, and `layoutTable` maps it to the anchor. `TableCell` gains
  `rowSpan`/`columnSpan`; `grid.cells` contains anchors only, so the painter draws no inner
  lines and hit-testing sees one rectangle. A lookup by a covered axis returns the
  anchor's rect, not null.
- **Merging is one explicit command.** It requires at least two cells, an unlocked
  section, and a complete rectangle; an existing span inside the selection counts as its
  whole block. Objects in covered cells are re-assigned to the anchor cell (membership only,
  their world coordinates and offsets stay), nested spans are released, and the new span is
  written in the same transaction and one undo. A non-rectangular selection does nothing.
- **Size follows content, not the span.** Underlaying columns and rows keep their own
  content-driven sizes (ADR-201). When a merged cell's content needs more room than the sum
  of its axes, the last covered axis grows by the deficit, so `layoutTable` stays a fixed
  point and two clients agree. Manual sizes remain a floor; axes never shrink below their
  own content or the minimum.
- **Splitting releases the span and nothing else.** Covered cells reappear with their own
  sizes, fills and headers; objects stay in the anchor cell and keep their offsets.
- **Axis edits keep spans honest.** Inserting an axis inside a span extends it; deleting an
  axis inside a span shrinks it; deleting the anchor or moving any covered axis releases
  the span (objects stay in their cells). Releasing a span is a layout change, never a
  loss of objects.
- **Presentation and the mirror read the same spans.** A merged cell is one presentation
  step (objects were re-assigned to the anchor), and the hidden DOM table uses
  `colspan`/`rowspan` for it (ADR-196).
- **Fills stay per cell.** A merged cell uses the anchor's fill; covered cells keep their
  stored overrides so splitting restores the picture.

**Consequences.** `@remo/model` gains the span type, the reader and span-aware geometry;
`@remo/doc` gains merge/split and span maintenance on axis edits; the painter needs no new
element because anchors are the only cells; hit-testing, placement, reflow, presentation,
export, backup and the AI projection read the same fields. The UI (where the merge control
lives and how a merged cell is marked when selected) is designed separately and must not
introduce a second table model.

## ADR-205: Duplicating an axis copies its objects, not its identity (extends ADR-196)

**Status:** accepted (2026-11-11). The menu entry is designed with the cell layer; the
command and its tests land first.

**Context.** Repeating a column or a row is the common way to grow a report-like table:
"the same structure, one more period". Doing it by hand means re-creating the axis and
copying every object into it, which loses text formatting and the arrangement inside the
cell. The model already has a clipboard path that remaps ids, parents, groups and text.

**Decision.**

- **One command, one undo.** `duplicateAxis` inserts the copy directly after the source,
  copies the source's size mode and header direction, and takes a localized title from
  the caller. Axis ids are new; a duplicate never aliases the source.
- **Objects travel through the clipboard path.** Every member of the source axis is
  copied with `copyFragment`/`pasteFragment`, so ids, group ids and text runs are remapped
  exactly like a normal paste. The copy keeps each object's row (or column) and lands in
  the new axis; the table's own settling step puts the group inside the new cell.
- **Connectors are not duplicated.** A line exists only when both of its ends are copied;
  duplicating one axis cannot copy a line to an object outside it.
- **Spans follow the insertion rule.** Duplicating an axis inside a merged block extends
  the block, exactly as inserting any other axis does (ADR-204).
- **Locked objects are copied as unlocked.** The copy is a new decision, not a copy of
  somebody's lock (ADR-107).

**Consequences.** `@remo/doc` gains `duplicateAxis`; the section panel and the axis menu
get one more action when the design lands. No new model field: the command writes the
same axes and cells a person would.

## ADR-206: Auto size is a per-axis ratchet; a block follows its axes (extends ADR-196, ADR-201, ADR-204)

**Status:** accepted (2026-11-12). The UI (a switch in the section panel, the block group
control and the canvas marker) is designed separately; the mechanics and the command are
the contract.

**Context.** The owner asked for a table mode where a merged block shrinks only when auto
size is on, and where changing a width or height by hand turns that automatic resizing off
until it is turned back on. The request meets three accepted rules: an object stays inside
its cell, an object is never scaled or cropped, and the section is exactly its grid
(ADR-201). A truly fixed box would force one of them to break.

**Decision.**

- **Auto size follows content both ways; "off" forbids automatic shrink, not growth.**
  An axis with auto size is `max(minimum, content)`. With auto off it is
  `max(stored size, content)`: content may still make it grow, because the object must fit,
  but it never makes the axis smaller on its own. The interface says so: "grows with
  content, never shrinks on its own".
- **Turning auto off freezes what the person sees.** `setAxisAutoResize` stores the current
  visible width or height as the manual size; turning it on removes the stored size and the
  axis follows content again. One command, one undo, so the panel and the header menu
  cannot drift.
- **A preset is manual.** `narrow`/`medium`/`wide` are named manual minimums, not a third
  state; the switch has two values.
- **A merged block has no size of its own.** Its rectangle is the sum of the axes it
  covers, so "block auto size" is a group control over those axes; the model stays
  per-axis and a mixed block is possible. The group control lives in the section panel;
  there is no table-wide switch.
- **Structural edits follow the axes (R1).** Inserting an axis inside a block extends the
  block; deleting one shrinks it by that axis; the surviving axes keep their width or
  height and are not recalculated. Deleting the anchor or moving a covered axis releases
  the block (ADR-204). The outer width of a block is not preserved by redistribution: that
  would change the neighbouring axes and require a second stored size (ADR-201).
- **Undo and peers.** A mode change and a structural edit are ordinary commands; geometry
  stays a pure function of the document, so two peers agree and one undo restores both the
  mode and the size.

**Consequences.** `@remo/doc` gains `setAxisAutoResize`; the section panel gains the switch
and the block group control; the canvas gains a quiet manual-size marker. R2 (preserving a
block's outer size) is rejected. Objects moved out of a deleted axis may still grow the
receiving axis: that is the content rule, not automatic shrinking.

## ADR-207: A section shows its title and a view badge on the canvas (amends ADR-201; extends ADR-196, ADR-199, ADR-206)

**Status:** accepted (2026-11-12). Mockups are the T series (T1, T4, T5, T9, T10, T13, P7);
Figma is not required.

**Context.** A table section is met only through the properties panel: `frame.title` is
stored and exported but never drawn, and the view is switched in the panel alone. The owner
asked for the name above the section with a "▦ Table" badge beside it; T4 and T10 also show
two moments the code does not have — a layout dialog and a remove confirmation. ADR-201 says
"Table" in the section's properties "stays the only entry"; this record amends that sentence
and keeps its rule: a table is a view of a section, not an object, and there is no Table
tool on the rail.

**Decision.**

- **The title is chrome, in screen space.** It sits above the section's top-left corner,
  outside its box, at a screen-constant size that does not scale with zoom. It never enters
  the table rectangle and is not read by `layoutTable`, tidy, reflow, export, backup or
  presentation in v1. A long title is clipped with an ellipsis, never wrapped; the full
  text is in the editor and the tooltip. Below 20 % zoom the strip is hidden rather than
  drawn over the grid.
- **A non-empty title is always drawn**, muted; an untitled section shows the placeholder
  only on hover or selection. The title is content, the badge is an action, and the two have
  different volume (E2): the badge appears on hover or selection only.
- **The badge is a menu, not a switch.** In table mode, `▦ Table` follows the title. A click
  (or `Enter`/`Space` when focused) opens a small menu "Section / Table" with the current
  view checked. It calls the same helper as `SectionPanel.switchView`, including "the first
  column creates the axes". There is no badge in free mode; the canvas path there is the
  context-menu item. The segments stay in the panel — the badge is a state chip that opens
  a menu.
- **One command, three surfaces.** The panel switch, the badge menu and the context-menu
  item call one helper; no surface keeps its own state and no second mechanism appears.
  The section is selected, the object selection and the camera are untouched by a switch.
- **Title editing.** A double click, `F2` or `Enter` on a selected section opens the same
  in-place field as an axis header (ADR-202): all text selected, `Enter` or blur commits,
  `Esc` cancels, one command and one undo, an empty value clears to the placeholder. While
  editing, dragging and the badge are off. A single click selects the section; there is no
  drag by the title in v1 — the body moves the section. The strip accepts no objects and is
  not a drop target.
- **Entering the table with material asks how to lay it out (T4).** Turning a free section
  that holds objects and has no stored axes into a table opens "How to lay out the
  material?" with "Lay out by current position" / "Keep everything in the first cell", a
  live preview on the canvas and Cancel/Apply. The preview comes from the same pure plan as
  the command, so the picture and the result cannot disagree. Apply is one command and one
  undo. The default is "keep everything in the first cell": it is today's behaviour and
  creates no axes nobody asked for. An empty section, or one whose `active: false` table is
  turned back on, opens no dialog. This settles ADR-196 H4 for the manual path.
- **Removing a table asks in the panel and not in the badge (T10).** "Remove table" in the
  panel confirms, naming the number of objects that stay on the canvas and that cells are
  kept so the table can be turned back on. The badge and context menus switch at once and
  report with a toast "Table removed, cells kept". Both paths run one command; the question
  belongs to the surface, not to a second mechanism. One undo restores the table.
- **Locked or read-only.** The title is not editable and the badge menu and context item
  are disabled with the reason "The section is locked"; the title text is still drawn.
- **Keyboard and screen reader.** `Tab` goes title → badge → canvas; `Enter`/`Space` on the
  badge opens the menu, arrows move, `Enter` applies. The title is a text field with the
  axis header's announcements; the badge announces "Section view: Table". The strip has its
  own hover, selected and focus ring; selecting the section still outlines the grid.
- **Tokens and i18n.** Sizes, colours and radii come from the `@remo/ui` chrome tokens,
  never literals; every string is RU and EN in `apps/web/src/i18n`. The strip and badge must
  not overlap the "+" handles on header boundaries (ADR-201).

**Consequences.** The painter and hit-testing gain a screen-space chrome layer for the title
strip and badge; the view switch is extracted into one helper used by the panel, the badge
and the context menu; the layout dialog reuses the plan-preview mechanism of "Gather into
section"; the remove confirmation joins the existing axis-deletion dialog pattern. No
document or schema change: `frame.title` already exists and is exported, so backups and
older clients are unaffected and the schema version does not move. Product baselines are
regenerated deliberately (`pnpm baselines`), because every titled section on every board now
shows a strip. Export and presentation keep ignoring the title; exporting it later is a new
record. Help (`content/help/section.table`, RU then EN) gains a short "Title and view"
section. New e2e scenarios: title edit and undo, badge switch equals the panel switch,
layout dialog preview, remove confirmation versus toast, locked section.

## ADR-208: Borders and cell padding are appearance overrides, and padding is geometry (extends ADR-199, ADR-201)

**Status:** accepted (2026-11-12). The panel follows the T language; no separate mockup
series was made for this slice.

**Context.** ADR-199 gave a table named fills. A table also needs a visible edge and a
readable inset: the T series shows framed cells and a padding control, but the model had
neither. Padding cannot be a painter-only setting: the same number decides where an object
sits inside its cell and how much the cell grows (ADR-201, ADR-203).

**Decision.**

- **`TableAppearance` gains `borders` and `paddings`.** Each has the same named areas as
  fills — table, headers, column, row, cell — and the same specificity: cell, row, column,
  headers, table. An absent key means "as before"; clearing an override deletes the key and
  the reader drops malformed values (ADR-171).
- **A border is whole-cell.** `{ color, width, style }` with `solid`, `dashed` or `none`;
  width is 1–8 screen pixels at 100 % zoom, painted with the same thickness at every zoom.
  Per-side borders are not part of this record: a cell has one edge, and four independent
  sides would need a second UI and a larger override map.
- **Padding is one number in world units**, 0–96, default 16 (`TABLE_CELL_PADDING`). It is
  read by `layoutTable`, `tableAxisSizes` and `tableReflow`: a cell grows to hold its
  objects plus its own padding, and a member that crosses the padding is put back. The
  painter reads the same value implicitly through the geometry; it does not draw padding.
- **The panel edits the selected area.** The area picker offers table, headers, the selected
  axis and the selected cell; with one area it edits that area directly. Colour comes from
  the existing tonal palette, width and style from segmented controls, padding from
  S/M/L or a number, and every property has "As before".
- **Export, backup and the agent read the same fields.** No new schema version: the reader
  accepts the optional maps and older clients drop unknown appearance keys as before.
  Presentation and the a11y mirror are unchanged; only the painted edge changes.

**Consequences.** `@remo/model` gains the border/padding types, the specificity helpers and
padding-aware geometry; `@remo/doc` gains `setTableBorder` and `setTablePadding`; the painter
uses the resolved border per header and cell; the section panel gains the two rows under
"Table appearance". Tests cover the specificity order, malformed reads, the padding effect on
a column and the border command's clear path. Per-side borders, per-side padding and rich
border patterns remain open.

---

## ADR-209: There is no rotation, and the board has one font (removes two dormant fields)

**Status:** accepted (2026-11-12). No mockups: nothing changes on screen.

**Context.** `Widget.rotation` and `WidgetStyle.fontFamily` came over from the source
product early. Nothing reads them: the painter takes the family from settings and the theme
(ADR-181), and rotation would have to be honoured by hit-testing, handles, connectors,
tables, presentation and export. A field nothing reads is a capability the product claims
and does not have — and a second mechanism waiting to appear.

**Decision.**

- Both fields leave `@remo/model` — `Widget`, `WidgetStyle`, `sanitize.ts` and the template
  reader. An old file that still carries them opens unchanged: the reader drops unknown
  fields, and neither field ever affected the picture.
- The agent projection (`apps/sync/project.mjs`) stops returning `rotation`. The
  `widgets.rotation` column stays in the projection schema and is written as `0`: dropping
  a column is a migration, not hygiene, and a later record may do it.
- The sync style allowlist (`apps/sync/commands.mjs`) and the agent-plan style list stop
  accepting `fontFamily`. Unknown keys were already ignored, so an old caller loses only
  the field.
- Rotation stays out of the product. If it returns, it is a new record with its full
  consequences: hit-testing, handles, text, connectors, tables, presentation, export.

**Consequences.** A smaller model and one less way for a document to disagree with what the
painter does. The agent contract loses a field that was always `0`. Tests: a widget carrying
`rotation` and `fontFamily` keeps its other fields and drops both; the projection test no
longer expects `rotation`.

---

## ADR-210: A lock protects content, not placement (amends ADR-040)

**Status:** accepted (2026-11-12). No mockups: the lock badge (ADR-193) and the Info row
already exist.

**Context.** ADR-040 froze a locked object against moving, resizing, editing and deleting.
That is stricter than the promise the product makes — "do not change what I made" — and it
makes a block transform impossible: a selection with one locked object either drops it from
the gesture (`beginWidgetDrag`) or refuses to move at all. The owner's review (12.11.2026)
chose a lock that protects content but lets the object travel with its neighbours.

**Decision.**

- A locked object **may be moved**: by dragging it alone, and as a member of a multi-selection
  or a block.
- It **may not** be resized, re-texted, restyled, re-linked or deleted; connector commands
  still refuse a locked connector, and the agent plan still refuses to change it.
- `moveWidgets` no longer skips `locked`; `setWidgetRects` keeps skipping it, because that is
  the one command that changes a size.
- Plan operations do not change: tidy and the agent plan still leave locked objects where
  they are (ADR-188, and the E2 frame in `docs/design/visual`). That is a rule of the
  operation, not of the lock.
- One gesture is still one undo step.

**Consequences.** A locked object can now be moved by accident. The lock badge (ADR-193) and
undo are the mitigation, and the help and guide copy states the new meaning in RU and EN.
The block transform that follows gets one rule instead of a refusal: everything travels,
only what can resize is resized. Tests: `moveWidgets` moves a locked widget while
`setWidgetRects` does not; the lock browser scenario drags a locked note.

---

## ADR-211: A selection of many objects scales as one box (adds the block transform)

**Status:** accepted (2026-11-12). The gesture and its handles wait for the A mockups; the
geometry and the command are decided here and can land before the pictures.

**Context.** A resize starts only when exactly one object is selected
(`handlePointerDown`), and a group expands to its members (`expandGroups`), so a group or a
multi-selection cannot be resized at all. The command layer already writes several boxes in
one transaction (`setWidgetRects`), clamps per-kind minima and reconciles frame membership;
what is missing is a rule for "what happens to the objects that cannot scale" and the
geometry that applies one factor to a whole box.

**Decision.**

- **One box, one factor per axis.** The gesture box is the union of the placed boxes
  (`placedWidget`, ADR-113). Each member's centre is mapped through the same factor, so
  gaps between scalable members keep their proportion. The anchor is the opposite corner.
- **Everything travels; only what can scale is scaled.** A member's size changes only when
  `kindOf(type).resizable && !locked && !sizedByTable`. Imported placeholders, locked
  objects and table sections keep their size and move with the block. There is no refusal
  state: the gesture always works, and a block with nothing scalable simply has no handles.
- **The minimum stops the block, it does not clip members.** The factor is floored per axis
  by the largest `min.width / width` (and height) among scalable members, so a block never
  turns into a mix of frozen and squeezed objects. `scaleBoxes` reports the floor so the
  gesture can show the "limit" state.
- **One command, one transaction.** `transformSelection` decides `scale` from the widget, not
  from the caller: it writes a full rect for scalable members (clamped to
  `minimumSizeOf`), x/y for the rest, shifts the descendants of a carried container unless
  they are listed themselves, and reconciles membership for resized frames. One undo step.
- **Connectors are derived.** Their path follows the endpoints (ADR-006); rigid waypoints of
  a connector scale only when both of its ends are in the selection.
- **Text is not written.** Auto is recomputed from the new box (ADR-027); an explicit size
  stays and clips as before.

**Consequences.** `@remo/canvas` gains a pure `scaleBoxes` (no React, no canvas) and
`@remo/doc` gains `transformSelection`; both are covered by unit tests. The gesture, the
handles and the "limit" marker are presentation and land with the A mockups. Sessions,
export, presentation and the agent projection need no change: they read the resulting rects.

---

## ADR-212: A resize honours proportions, the centre and its neighbours (adds modifiers)

**Status:** accepted (2026-11-12). The cursors wait for the B mockups; the geometry is
decided here.

**Context.** `resizedBox` knows a corner and a minimum, and nothing else. Moving snaps to
neighbouring edges and centres (ADR-026), resizing does not; a person who wants a square or
a centre-anchored change has to measure by eye.

**Decision.**

- **Shift keeps the original aspect.** One factor, derived from the moving axes, is applied
  to both; the anchor edge does not move.
- **Alt grows and shrinks around the centre**, not the opposite corner.
- **Snapping resizes the moving edges** with the same tolerance (`thresholdPx / zoom`) and
  the same guide language as a move. Only the two edges the corner drags participate; the
  anchor edges never snap.
- **Shift turns snapping off for that gesture.** Keeping a ratio and gluing an edge to a
  neighbour are different promises; applying both would break the ratio silently. Cmd/Ctrl
  also turns snapping off — one rule for moving and resizing, one habit (owner's decision,
  12.11.2026).
- **Order:** the modifier shape first, then the snap, then the floor. A snap that would go
  below the kind's minimum is skipped rather than clamped, so the edge does not jump.
- The block transform (ADR-211) reuses the same functions: `snapResize` works on the block's
  box, and the ratio applies to the block, not to each member.

**Consequences.** `resizedBox` gains an options argument (ratio, from centre) and keeps its
current behaviour when it is absent; `guides.ts` gains `snapResize` returning the snapped box
and the guides for it. Both are pure and tested without a browser. The pointer handler wires
them when the B mockups arrive; no document field changes.

---

## ADR-213: A connector label wraps, and Enter is a line (amends ADR-041, ADR-043)

**Status:** accepted (2026-11-12). Mockups: O-D1…D10.

**Context.** A connector's label is one line truncated with an ellipsis at 260 px
(`fitOneLine`). A newline typed into the editor is not drawn at all, so a person who presses
Enter gets nothing. The design review fixed the size and the behaviour (F2).

**Decision.**

- **An explicit newline is a line.** The painter and the editor keep every paragraph the
  person typed; wrapping never joins or drops it.
- **Automatic wrapping** applies inside a paragraph: at most **3 lines**, then an ellipsis in
  the last. When explicit lines push the label past **8 lines** in total, the eighth gets an
  ellipsis — a guard against a pasted wall of text, not a design limit.
- **The chip is 40…240 px wide** (text width plus padding): short labels do not collapse into
  a dot, long ones do not cover the line. Height follows the line count.
- **The chip covers the line.** No perpendicular offset, no gap in the path: the anchor is the
  point on the path (`labelAt`), the same on a straight run, an elbow and a curve. The stored
  field does not change.
- **One layout for the painter and the editor**: `layoutLabel` in `@remo/canvas` returns the
  lines, the width and the height, so the caret sits in the chip it is editing, including
  while the text grows.
- Export reads the same painter; a PNG cannot disagree with the screen.

**Consequences.** `render.ts` loses `fitOneLine` for labels and draws lines from the shared
layout; `connectorEditor.ts` sizes the textarea with the same metrics; `connectors.png` is
regenerated. Tests cover explicit breaks, the 3-line wrap, the 8-line guard, the 40 px floor
and the 240 px ceiling. Rotated labels and rich marks inside a label stay out of scope.

---

## ADR-214: A shape grows to keep its text readable, and a clipped label is marked

**Status:** accepted (2026-11-12). Mockups: O-C1…C6, O-E1…E5; tokens F1.

**Context.** A shape's Auto text could shrink to `MIN_NOTE_FONT` (8 px) and then clip at the
border, so a diagram node with a long label became unreadable and gave no sign that text was
missing. A note may do that on purpose — it is a physical object whose size is the person's
decision (ADR-027) — but a shape is a diagram node, where the label is the content.

**Decision.**

- **The shape's readable floor is 10 px.** Auto never goes below it; a note keeps 8.
- **When the text no longer fits at the floor, the shape grows down.** Width never changes:
  the person decides how wide the box is, the text decides how tall.
- **Growth happens only while typing.** A manual resize is a decision and is not undone by
  the text; if the box becomes too small, the text clips and the mark appears.
- **The growth cap is 1 280 px of height.** A pasted wall of text stops there and clips.
- **Inside a table the shape does not grow**: the axis owns the size (ADR-206), and the
  object stays inside its cell (ADR-199).
- **An explicit font size wins.** Auto is what grows; a person who picked 12 px accepted the
  clipping.
- **A clipped label is marked** with three dots in an 18 × 14 px screen plate inside the
  bottom-right corner, on a note and on a shape alike. Screen-constant size at every zoom;
  the word for it lives in the selection badge, so the state is not colour-only.
- The mark is painted after the text and never changes the object: it is a state, not
  content, and it does not enter export as a separate object.

**Consequences.** `textLayout` gains `MIN_SHAPE_FONT`, `MAX_SHAPE_HEIGHT` and
`shapeHeightFor`; the editor's `onSetText` measures and rides the height in the same
transaction as the keystroke, so typing stays one undo step. The painter draws the mark for
both notes and shapes from `canvas-mark-bg` / `canvas-mark-line`. Tests cover the height at
the floor and the growth in the browser. Rich text marks on a clipped line remain clipped the
same way.

---

## ADR-215: A shape grows after its text settles (amends the mechanism of ADR-214)

**Status:** accepted (2026-11-13).

**Context.** ADR-214 said the height "rides along in the same transaction as the keystroke".
That was true for the first implementation, which measured the input delta — but `readWidget`
carries no text: the content lives in `texts` and is materialised for the painter. The delta
and the materialised string can differ by a line, so a shape stopped one line short and the
painter still clipped.

**Decision.** After a keystroke writes the text, one check is scheduled **120 ms** after the
last keystroke. It reads `board.textOf`, grows the shape line by line while `textClipped` —
the same predicate the painter and the badge use — reports a clipped label, and writes the
height with `merge: true`, so the correction joins the editing session instead of becoming a
second undo step. A manual resize while the check is pending wins: the check records the
height it saw and does nothing if the height changed.

**Consequences.** Growth appears a moment after typing rather than per keystroke, which is
invisible at typing speed and avoids measuring a partial string. `shapeHeightFor` and
`runsBlockHeight` are removed: the clip predicate is the only measure. The tests assert that
the grown shape's badge names the object and does not report a clipped label.

---

## ADR-216: A shape's text has one size rule, and the shape grows down from its top edge (amends ADR-214, ADR-215)

**Status:** accepted (2026-11-13).

**Context.** Two review findings on the growth work. First, ADR-214 says the shape grows
down, but the canvas anchors a box on its centre, so raising the height alone lifted the top
edge by half the growth. Second, the cap and floor that decide a shape's text size were
chosen separately by each reader: the painter used the M cap and the 10 px floor, while the
inline editor and the edit bar used the sticky-size cap and the note floor of 8 px. A shape
carrying `stickySize: "L"` had its label edited at 8 px and up to the L cap, then painted at
10 px and the M cap.

**Decision.**

- **The growth moves the centre down by half the height it adds.** The top edge stays where
  the person put it; this is what "grows down" (ADR-214) means for a centre-anchored box.
- **`textCapFor(widget, caps)` and `textFloorFor(widget)` are the only place that answers
  which cap and which floor a widget's Auto text uses.** A shape is always the M cap and the
  10 px floor; a note follows its `stickySize` and the 8 px floor. The painter, the badge,
  the inline editor, the edit bar and the growth call them.
- **`noteFontSizeFor` takes the floor**, so the editor and the bar can ask the painter's exact
  question instead of the note's.

**Consequences.** Editing a shape's label now shows the size it will be painted at, and the
badge's clip word agrees with the mark for every shape. ADR-214's consequence about
`shapeHeightFor` remains superseded by ADR-215; its "grows down" is now literal. A future
widget that paints text in a box must add its rule to `textCapFor` / `textFloorFor` rather
than pick a cap at the call site.

## ADR-217: Header lines are intentional, a row header may be vertical, and the header band is sizeable (amends ADR-202; extends ADR-196, ADR-201)

**Status:** accepted (2026-11-13).

**Context.** ADR-202 wrapped header titles by words and kept row headers horizontal, with
fixed caps. Owners of wide tables found three gaps: a vertical column title could not be
given more band height (Auto ellipsized it at 260), a header title could not hold an
intentional line break, and a row header could neither turn vertical nor get a wider strip.
The caps exist to keep a table from swallowing the board, not to forbid the person from
choosing a larger band.

**Decision.**

- **A header title keeps intentional line breaks.** The editor is a text area; `Enter`
  commits, `Shift+Enter` inserts a line break, `Esc` cancels, `Tab` moves on. The painter
  wraps each explicit paragraph by words; the 100-character cap and the ellipsis stay.
  Geometry counts explicit lines when it sizes the band and the strip.
- **A row header may be vertical.** `axis.vertical` is read for columns and rows; the menu
  item and the panel checkbox apply to either. A vertical row title runs along its row
  height and is shortened with an ellipsis when the row is too short; it does not widen the
  row-header strip.
- **The header band has manual sizes.** `TableLayout.headerWidth` (row strip) and
  `headerHeight` (column band) are optional world-unit numbers; absent means Auto. A manual
  size is exact, so a title that no longer fits is ellipsized exactly as past the Auto cap;
  it is never squeezed or scaled. The panel offers two numeric fields with an empty "Auto"
  placeholder, and the same command clears an override.
- **Auto still has caps.** `TABLE_HEADER_MAX_WIDTH` and `TABLE_HEADER_MAX_HEIGHT` remain the
  Auto ceiling; a vertical column needs height for its longest explicit line, and the column
  width grows to fit the number of explicit lines. A manual size may exceed the cap.
- **No second text model.** The title remains the axis title string; the painter, a11y
  mirror, export and the reader use the same value. Newlines are ordinary characters in the
  document.

**Consequences.** `@remo/model` keeps the header metrics with the new fields and line-aware
wrapping; `@remo/doc` allows vertical rows and gains `setTableHeaderSize`; the header editor
becomes a text area; the panel gains the two header fields. Tests cover line preservation,
manual sizes and a vertical row. Per-side headers and rich text in headers remain open.

## ADR-218: Borders keep the accepted 1–8 px range, and a view switch reports from every surface (extends ADR-205, ADR-207, ADR-208)

**Status:** accepted (2026-11-13).

**Context.** Acceptance found three surfaces thinner than the accepted records: the panel
offered only 1/2/3 px border widths while ADR-208 allows 1–8, the context menu switched the
view without the toast the badge shows, and a locked section hid the view items instead of
disabling them with a reason. The header axis menu also lacked the duplicate action ADR-205
names.

**Decision.**

- **Border width is 1–8 px everywhere.** The panel offers 1, 2, 3, 4, 6 and 8. The command
  rejects a width outside 1–8 or a non-finite one, and the reader drops it, because a
  zero-width canvas stroke is ignored and would leave the previous stroke style in place.
  A value is rejected, never clamped.
- **One outcome, one message.** Every panel path that leaves the table confirms first: both
  **Remove table** and the view switch open the same dialog. The badge and the context menu
  switch at once and both show "Table removed, cells kept". The message belongs to the
  action, not to one surface; the confirmation belongs to the panel, not to one button.
- **A locked section shows disabled view items with the reason**, rather than hiding them:
  the person can see that the action exists and why it is unavailable.
- **Duplicate row/column is in the axis menu and in the section panel**, next to the other
  axis actions, and reuses the same `duplicateAxis` command as the cell menu.

**Consequences.** `buildBoardMenu` accepts the notice callback; the context menu labels a
disabled view item with the lock reason; the panel border widths follow ADR-208; the axis
menu and panel gain one command entry. No model change. Tests cover duplicate from the
header, the locked section, the block-switch undo and the context-menu switch.

## ADR-219: Sizing is direct manipulation on every header boundary, one scrub field and a header corner (extends ADR-196, ADR-201, ADR-206, ADR-217)

**Status:** accepted (2026-11-15).

**Context.** The first table slice made every axis boundary a resize handle, but the handles
were painted under the header hit areas: only the outer edge of the last column and row was
reachable. Sizes could only be typed into fields, the header band and the row-name strip had
no direct control at all, and a header title's line break was discoverable only inside the
canvas editor. The S1–S13 design series fixes the anatomy; this record makes the behaviour
binding.

**Decision.**

- **Every axis boundary is a handle.** Columns resize on the vertical boundaries of the
  column-header band; rows resize on the horizontal boundaries of the row-name strip. The
  resize layer paints above the header buttons, so an interior boundary is as reachable as
  the outer edge. The hit strip is 12 screen pixels on each side (24 on a coarse pointer)
  and does not scale with the camera. A 3 px movement starts a drag; below it the click
  reaches the header. Hover shows a 1 px accent line, drag shows the value chip and a 1 px
  dashed guide through the table, release commits one command and one undo, `Esc` cancels.
  Double-click returns the axis to Auto; the same handle is a `separator` for the keyboard
  (`←/→` or `↑/↓` 8 px, `Shift` 40 px, `Delete` Auto).
- **No resize from the table body in v1.** `Alt` already pans the board on pointer down and
  anchors an object resize at its centre (ADR-212). A body-line handle would give one
  gesture two meanings. The header boundaries and the corner cover the case; a future body
  resize needs a different gesture and a new ADR.
- **The header corner is chrome, not a cell.** The intersection of the two bands has no cell
  identity: no cell selection, range, merge target, drop target or screen-reader cell. Its
  bottom edge sets the header height, its right edge sets the row-strip width. A 20×20 grip
  sits at the corner; double-click resets both sizes to Auto, dragging the grip does
  nothing. The full line through the table is a guide, never a hit area, so a click near a
  cell edge still selects the cell. The keyboard gets two separators (height, then width)
  rather than the grip.
- **One number field for every table number.** A `NumberField` in `@remo/ui` replaces the
  table's numeric `Input`s: axis size, header width and height, border width, cell padding.
  Dragging its label scrubs the value (1 px of pointer = 1 px; `Shift` ×10; `Alt/Option`
  finer, and only inside the field — on the canvas `Alt` pans). Arrow keys step 1 and 10,
  `Home`/`End` jump to the bounds, typing still sets an exact value, `Enter` commits,
  `Esc` reverts, and an empty field means Auto where the parameter has an Auto mode. Live
  preview while scrubbing, one undo on release.
- **A header title is multiline in the panel too.** The panel name field is a text area
  (at least two rows; grows to four, then scrolls), with the same keys as the canvas:
  `Enter` commits, `Shift+Enter` and `Alt/Option+Enter` insert a line, `Esc` cancels. The
  axis list shows the first line and a "N lines" tag; the full text is in a tooltip. The
  model does not change: it is still the one axis-title string.
- **Locked and read-only replace controls with values.** A locked section or a viewer role
  does not show a disabled form; the size group shows read-only text such as
  "Manual · 245 px" and "Header: 64 px / Auto", with the reason first. No separators, no
  pointer changes, nothing in the tab order.
- **Touch uses the same two separators.** The corner exposes the height and width
  separators with a 24 px zone. There is no long press and no new canvas gesture.
- **Hints are quiet and local.** The panel explains the current mode; the first-time hint
  ("Drag a boundary to resize · Double-click for Auto") is shown once per user and is
  dismissed by its close control or by the first resize. The editor shows the
  `Shift+Enter` hint only while editing. The first-time hint is a local UI preference, not
  document data.
- **Two new tokens, no new colours.** `--table-handle-hit` (12 px, 24 on touch) and
  `--table-band-grip` (20 px). Lines, chip and focus ring use the existing `border-focus`,
  `bg-inverse`, `text-inverse` and `border-strong`.

**Consequences.** `TableAxisControls` paints after the header layer (the z-order fix already
shipped) and gains the header-band edges, the row-strip edges and the corner. `@remo/ui`
gains the `NumberField`; the section panel uses it and shows the read-only summary when
writing is not allowed. The panel name field becomes a text area. Sizes stay per axis plus
the existing `headerWidth`/`headerHeight`; there is no schema change and no migration. The
first-time hint is a local preference, not a document or audit field. Tests cover an
interior boundary pointer drag, the corner segments, the keyboard separators, the number
field gestures, multiline titles in the panel and the locked summary. Body resizing,
multi-axis resizing, snapping and per-side headers remain out of scope.

## ADR-220: Header text has one table-level typography (extends ADR-201, ADR-208, ADR-217, ADR-219)

**Status:** accepted (2026-11-15).

**Context.** Table headers were painted at a fixed 12 px in the secondary text colour. The
appearance group could change the header fill, border and padding, but there was no way to
choose the header text size, weight, italic, colour or alignment. On a wide table a person
wanted a larger header for a presentation, and on a dense one a smaller one; the only
workaround was to change the header text itself or the whole theme. Per-axis overrides were
considered and deferred: the first step is one honest table-level setting.

**Decision.**

- **One typography per table.** `TableAppearance.headerText` is an optional object:
  `size` (8–48 world pixels, default 12), `weight` (`regular`, `medium`, `bold`; default
  regular), `italic` (default false), `color` (default the palette's secondary text) and
  `align` (`left`, `center`, `right`; default left). Absent fields mean the default; an
  absent object means no override.
- **It applies to every header.** Column and row headers use the same typography; header
  cells are a band of the table, not independent text objects. Per-axis overrides are a
  later ADR if the need is proven.
- **Geometry reads the size.** The header line height is `round(size × 4 / 3)` and the
  approximate character advance is `size × 0.55`. Auto header height, wrapping and the
  vertical row/column width follow the chosen size; the Auto caps (260 px) stay. A manual
  `headerHeight`/`headerWidth` remains exact, so text that no longer fits is ellipsized,
  never squeezed or scaled.
- **The painter and the reader share it.** The painter uses the same size, weight, italic,
  colour and alignment; the accessibility mirror and export read the layout, not a second
  text model. Alignment applies to horizontal headers; a vertical header stays centred in
  its strip.
- **One command and one panel row.** `setTableHeaderText` merges a patch or clears the
  override; the "Header text" row in **Table appearance** offers a scrubbed size field,
  weight and alignment choices, an italic switch, the named colour grid and "As before".
  No second toolbar and no rich text.
- **No contrast auto-correction.** The colour is chosen from the named palette; the person
  is responsible for contrast against the chosen header fill, as with every other table
  fill. A future contrast warning is a separate change.

**Consequences.** `@remo/model` gains the optional type, the sanitizer, resolved defaults
and size-aware header metrics; `@remo/doc` gains `setTableHeaderText`; `@remo/canvas` paints
the style; the section panel gains the row. The field is optional, so existing documents
read unchanged and no migration is needed. Tests cover size-aware Auto height and width,
the command merge/clear, the painter font and the panel controls. Per-axis header
typography, rich text, underline and font-family changes remain out of scope.

## ADR-221: Prepare the production database before starting a release

**Context.** A production update can add tenant tables. The schema migration creates
them, while the RLS SQL installs the policies. Starting the service between those
steps can leave the new tables without tenant policies.

**Decision.** The release controller checks the two database connections before
stopping Remo. With application writers stopped, it saves and verifies a PostgreSQL
dump. A one-off process from the new sync image then uses the regular migration
under its advisory lock. It applies and checks RLS in the same transaction as the
migration. Only then does the controller start sync and web and check their health.
The production app role must be distinct from the migration role and subject to RLS.

**Consequences.** A failed database preparation leaves the verified backup and the
previous release available. The controller stops before starting the new services.
Recovery after a database failure remains an explicit operator action.

## ADR-222: Baselines are compared in one Linux browser, locally and in CI (supersedes the "no pixel diff" part of ADR-091)

**Context.** ADR-091 kept `spec/baselines/` as review artefacts and refused a pixel diff
until the browser renders the same locally and in CI: a macOS-versus-Linux diff fails on
font antialiasing alone. As a result, `capture()` only wrote PNGs. A visual change that
nobody regenerated passed every gate, so the design-system migration (audit plan M3–M18)
had no check that a screen still looked the way its baseline shows. The condition ADR-091
named is a browser that is the same in both places. The fonts are already bundled
(`packages/ui/src/fonts.css`), so the browser and its platform are the only variables.

**Decision.**

- **The visual scenarios drive one browser: Chromium inside the official Playwright image**
  (`mcr.microsoft.com/playwright:v<version>-noble`, `linux/amd64`, the version pinned to
  `@playwright/test`). The tests stay on the host and connect to it with
  `connectOptions.wsEndpoint`; the page reaches the host's servers through
  `exposeNetwork: "<loopback>"`. `scripts/linux-browser.mjs` starts and stops the container;
  `scripts/e2e-run.mjs --linux-browser` wraps a run with it.
- **`capture()` compares** with `toHaveScreenshot` against `spec/baselines/<name>.png`,
  with a small tolerance for antialiasing. It compares only on that browser. On any other
  browser it does nothing, because a diff there would mean "another platform".
- **The baselines are Linux renders.** `pnpm baselines` regenerates them on the same browser
  (`updateSnapshots: "all"`); a missing baseline fails instead of being written silently.
- **`pnpm e2e:visual` and `pnpm verify --e2e` run the visual scenarios on that browser.**
  The full `pnpm e2e` keeps running them on the host browser for their semantic
  invariants, as before.
- Parts of a screen that change between runs (times, generated names) are masked in the
  scenario, not tolerated by a wider threshold.

**Consequences.** A visual change fails until someone runs `pnpm baselines` and commits the
new PNGs, which is the review ADR-091 asked for. Docker is required for `pnpm e2e:visual`,
`pnpm baselines` and the full gate. The browser under emulation on an arm64 laptop is
slower, but it is the same binary as in CI. Upgrading Playwright means regenerating the
baselines in the same change.

## ADR-223: Regenerating baselines rewrites only what changed (amends ADR-222)

**Context.** ADR-222 regenerated baselines with `updateSnapshots: "all"`. That rewrites
every PNG whose bytes differ, including screens that pass the comparison and differ by a
few antialiased pixels. The first regeneration after a dialog change rewrote seven
unrelated baselines, so the diff no longer showed which screens actually changed.

**Decision.** `pnpm baselines` uses `updateSnapshots: "changed"`: only a baseline outside
the comparison tolerance is rewritten. A missing baseline is still written only in that
mode and fails otherwise.

**Consequences.** A regeneration diff lists the screens that changed and nothing else. A
baseline can drift by up to the tolerance without being rewritten; the tolerance stays
20 pixels, so that drift is invisible.

## ADR-224: Specialised buttons are named in one allow-list (DS-CTRL-01)

**Context.** DS-CTRL-01 counted every raw `<button>` as a deviation. After the dialogs, panels
and inspector moved onto `Button` / `IconButton`, the remaining raw buttons were not
ordinary actions. They were items of an ARIA composite widget (menu items, radio cards,
tabs), controls anchored to the canvas that scale with the zoom (table edges, section
titles, comment pins), selectable rows and tiles (axis rows, comment threads, room tiles),
disclosure rows, and identity chips (avatars, peers, the room path). Forcing them into
`Button` would give a pin or an avatar the shape of an action button. If the rule kept
counting them, the ratchet could never reach zero.

**Decision.** `scripts/ui-design-rules.mjs` skips a raw button when either:

- its `role` is a composite-widget item (`menuitem`, `menuitemradio`, `menuitemcheckbox`,
  `radio`, `tab`, `option`); or
- its static class names one of the controls in `BUTTON_ALLOW`, each tagged with its reason
  (canvas, disclosure, row, tile, identity, menu).

One file, `object-panel/ColorWindow.tsx`, is allowed whole, because every button there is a
colour swatch. The list is the only place an exception is made. Adding to it is a reviewed
change to the script, with the reason written next to the class.

**Consequences.** DS-CTRL-01/button counts only buttons that should become `Button` or
`IconButton`. Today that is the four presentation arrows, which wait for chevron and arrow
icons. A new specialised control needs its class added to the list, or it fails the
ratchet. A class on the list that is misused for an ordinary action passes the rule, so the
reviewer of that change is the guard.

## ADR-225: In-place text editors are the only raw fields (DS-CTRL-01, extends ADR-224)

**Context.** M5 moved the product's form fields onto `Input`, `Select`, `Textarea`,
`Checkbox`, `Switch`, `Radio` and `ChoiceCard`. Three raw fields remained:
- the section title on the canvas;
- the table header text editor;
- the room title in the header.

Each one replaces a piece of text in place, at that text's position and size, while the
person renames it. A DS field brings a label above it and a box of a fixed height, which
would move the text being edited. The rule also read a field's opening tag only up to its
first `>`, so `onChange={(e) => …}` cut the tag short, and an exemption such as
`type="file"` could be missed.

**Decision.**
- `scripts/ui-design-rules.mjs` reads a field's whole opening tag the way it reads a
  button's.
- It skips a raw field whose static class is in `FIELD_ALLOW`: today
  `section-title-input`, `table-header-editor` and `board-title`, each tagged "in place".
  `file`, `hidden`, `color` and `range` inputs stay exempt as before.
- As with ADR-224, the list in the script is the only place an exception is made.

**Consequences.** DS-CTRL-01/field is zero, so a new raw field fails the ratchet unless it
is an in-place editor added to the list. The «Новая комната» start cards use `ChoiceCard`,
and the context-menu rename uses `Input`. Neither needed an exception.

## ADR-226: Interface text uses only the type scale (DS-TYPE-01, DS-TYPE-02)

**Context.** The product's style sheets set 173 font sizes as literals, in 17 values between
8 and 44 px, and 13 weights of 700. The scale in `tokens.json` has seven interface styles
(display, title, subtitle, body, label, caption, kbd) and loads weights 400 to 600 for
interface text. A change to the scale does not reach a literal, and one window could show
five sizes, with a group heading larger than the window title (E-03). Two kinds of text
had no style: the room path in the header, and the large numerals of the timer and the
reaction burst.

**Decision.**
- Interface text is set with `font: var(--type-*)`. A literal `font-size` or a `font`
  shorthand with a pixel size fails DS-TYPE-01.
- Two styles are added to `tokens.json`:
  - `path` is 400 18/24, the room path in the header. The product and reference 1 show
    the path at 18 px. The audit's draft value of 20 px would change the header, which
    no one asked for. The room title is the same style at weight 500, as the title
    editor already was.
  - `numeral` is 600 44/48, for the timer face and the reaction burst.
- A style is chosen by role first:
  - running text of 12.5 px or more (paragraphs, messages, notices, empty states) is
    `body`;
  - a group heading in a dialog is `subtitle`, unless it is an overline;
  - a window or page title is `title`;
  - an overline (small uppercase heading) is `caption` at weight 600.
- Where the role does not settle it, the size picks the style:

  | Size | Style |
  |---|---|
  | 24 and above | display |
  | 16–18 | title |
  | 15 | subtitle |
  | 14 | body |
  | 12.5–13 | label |
  | 12 and below | caption |

- A style's own line height applies. Literal line heights are dropped, except
  `line-height: 1` on a single glyph.
- An emoji or a text glyph standing in for an icon is sized by the icon tokens
  (`--icon-sm`, `--icon-md`), not the type scale.
- Weight is the style's own for a title, subtitle, path or numeral. Other text that was
  600 or 700, including `h*`, `b` and `strong` that were bold by default, and that maps
  to a lighter style keeps `font-weight: 600`. 700 is not used in interface text
  (DS-TYPE-02).
- Canvas object text is outside the interface scale (DS-TYPE-01 exception). The inline
  editor shows bold at 700 because the painter draws `bold` at 700, and the editor must
  match it. This is the only entry in `TYPE_ALLOW` in `scripts/ui-design-rules.mjs`,
  named with its reason (DS-EXT-03).
- Rules whose classes no component uses any more are deleted, not converted. Two rules
  that still restyled a DS `Input` after M5 (`.org-invite input`, `.link-gate input`) are
  replaced by layout on `.rm-field`.

**Consequences.** DS-TYPE-01 and DS-TYPE-02 are zero, so the ratchet fails a new literal
size or weight. Panels whose running text was 12.5 px now read at 14 px, and small labels
move from 11–11.5 px to 12 px, so almost every visual baseline is regenerated on purpose
(ADR-223). The shared copy of the design system needs the same two styles.

## ADR-227: Spacing, radius and motion use only tokens (DS-SPACE-01, DS-SHAPE-01, DS-MOTION-01)

**Context.** After M6 the product's style sheets still held 248 spacing literals, 42 radius
literals and 7 motion literals (E-05). About half the spacing values were off the 4 px grid
(6, 10, 7, 9, 5, 18 …), and radii included 7, 9, 11 and 12 px, which the scale does not
have. A change to the scale did not reach them. The radius rule also flagged
`var(--radius-2xl) var(--radius-2xl) 0 0`, because it counted the zeros.

**Decision.**
- Padding, margin and gap use `var(--space-*)`. A literal of 0–2 px stays: hairlines and
  optical nudges are not spacing (as the rule already says).
- An off-grid value goes to the nearest 4 px step. A value exactly between two steps goes
  to the one that is a multiple of 8, the primary rhythm of the grid:

  | Literal | Token |
  |---|---|
  | 6, 10 | `space-2` (8) |
  | 14, 18 | `space-4` (16) |
  | 22, 26 | `space-6` (24) |
  | 3, 5 | `space-1` (4) |
  | 7, 9 | `space-2` (8) |
  | 11, 13 | `space-3` (12) |

- A radius uses the nearest `--radius-*` token; a value exactly between two goes to the
  smaller. So 3 becomes `xs`; 7 and 8 become `sm`; 9, 11 and 12 become `md`.
- Transitions use `var(--dur-1) var(--ease)`; 100 ms and 120 ms are both `dur-1`.
- One motion token is added: `dur-reaction` (1600 ms), the rise and fade of a reaction
  burst. It is longer than any interface transition on purpose. The burst is already
  switched off under `prefers-reduced-motion`.
- The radius rule ignores zeros, as the spacing rule does.

**Consequences.** DS-SPACE-01, DS-SHAPE-01 and DS-MOTION-01 are zero, so the ratchet fails
a new literal. Many panels get 1–2 px tighter or looser: most 10 px paddings become 8 and
most 6 px gaps become 8. Visual baselines are regenerated on purpose (ADR-223).

## ADR-228: Product styles name colours by role only (DS-COLOR-01)

**Context.** After M7 the product's style sheets still used 128 names from the previous
system (`--ink`, `--muted`, `--faint`, `--line`, `--canvas`, `--accent-strong`, `--surface`).
`base.css` keeps these as aliases of semantic tokens, "for one release". Fourteen
declarations used raw scale steps (`--warning-300`, `--success-600`, `--accent-50` …).
A raw step has one value in both themes, so a warning text set in `--warning-600` stayed
dark brown on the dark theme. The DS `Banner` draws a warning with a soft background and no
border, but three warning notices in the product drew a `--warning-300` border.

**Decision.**
- Each alias is replaced by its target from `base.css`: `--ink` → `--text-primary`,
  `--muted` → `--text-secondary`, `--faint` → `--text-muted`, `--line` →
  `--border-subtle`, `--line-strong` → `--border-strong`, `--accent-strong` →
  `--accent-hover`, `--surface` → `--bg-panel`, `--canvas` → `--bg-canvas`. Nothing
  changes on screen. M9 deletes the alias block.
- Each raw step gets the semantic role it stands for:
  - warning and success text use `--state-warning` and `--state-success`;
  - the agent status dots use `--state-warning` (running, queued), `--state-success`
    (ready) and `--danger` (error);
  - the warning notices' border is `--warning-soft`, the colour of their background, as
    the `Banner` has no visible border;
  - the room-agent badge uses `--agent-soft` and `--text-agent`;
  - the room-agent message's left rule uses `--border-strong` for a person and `--agent`
    for the agent. The message's meta line already names the author, so the difference
    is not carried by colour alone.
- No new token is needed.

**Consequences.** DS-COLOR-01 (alias and primitive) is zero, so the ratchet fails a new raw
step or old name. In the light theme the status text and dots are one step darker (700
instead of 500/600), and the warning notices lose their ochre outline. In the dark theme
these colours now follow the theme.

## ADR-229: The design rules are a strict gate, with named pending items (DS-EXT-03)

**Context.** The design rules started as a ratchet over 1,167 existing deviations
(M0): `scripts/ui-design-baseline.json` held a count per file and rule, a higher count
failed, and a lower one had to be locked in with `--tighten`. After M1–M9, seven findings
are left:
- four raw buttons and two text glyphs in `PresentationLayer.tsx`: the slide arrows,
  which wait for icons the illustrator has been asked for (`chevron-left`, `arrow-up`,
  `arrow-down`);
- the `…` between page numbers on the home page, which is punctuation, not an icon.

A count per file cannot tell which line is allowed, and it says nothing about why.

**Decision.**
- The baseline file and `--tighten` are removed. `node scripts/ui-rules-check.mjs` fails
  on any design finding and prints its rule ID, `file:line` and what to use instead.
- An exception is a named line in `scripts/ui-design-rules.mjs`, next to the rule it
  bends, with the reason (DS-EXT-03):
  - `BUTTON_ALLOW`, `FIELD_ALLOW` and `TYPE_ALLOW` stay as they are (ADR-224, ADR-225,
    ADR-226);
  - `ICON_ALLOW` names a class whose glyph is text, today `home-page-gap`;
  - `PENDING` names a file, rule and count that waits for something outside the code,
    with the reason. Today it has two entries for `PresentationLayer.tsx`, both waiting
    for the slide-arrow icons.
- A `PENDING` entry that no longer matches fails, whether there are more findings or
  fewer. When the icons arrive, the entry has to be deleted in the same change that uses
  them.

**Consequences.** There is no stored count to raise by accident and no step that
quietly accepts a regression. The rules are only as wide as their patterns: DS-ICON-01
matches `✕ × ✓ → ← ↑ ↓ ⋯ …`. Glyphs such as `‹ ›` and `⇤ ↔` are not caught yet, and
widening the pattern is a separate change.

## ADR-230: The background grid is off by default (amends ADR-031, ADR-032)

**Context.** ADR-031 made the grid optional and chose lines as the default, to match the
source product. The design system has since settled on a light desk under paper with no
pattern (DESIGN.md §4, `bg-canvas`): the lines compete with sticky notes, cards and the
section table's own rules, and the owner decided on 16.11 that a fresh canvas has no grid
(audit decision R5).

**Decision.**
- `DEFAULT_SETTINGS.grid.style` in `apps/web/src/settings.ts` is `"off"`. Lines and dots
  stay in the settings panel, unchanged; the cell size stays 40.
- The grid is still a per-browser preference (ADR-032): the change is in the default,
  not in where the choice lives. A browser with no saved settings, and an unknown value
  read from storage, both get no grid.
- There is no migration. Saved settings are the whole object (`remo.settings`), so a
  browser that has saved any setting keeps the grid style it saved, whether or not the
  person chose it on purpose.

**Consequences.** New people and new browsers see the canvas without a grid; people who
want one turn it on once in settings. A browser that saved settings before this change
keeps lines until its owner switches them off. Product visual baselines that showed the
canvas are regenerated without the grid. Snapping does not depend on the grid being drawn,
so nothing about placement changes.

## ADR-231: A tooltip waits, can be dismissed with Escape, and stays while the pointer is on it (A11Y-04)

**Context.** `Tooltip` in `@remo/ui` was pure CSS: it appeared the moment the pointer
touched its trigger, Escape did nothing, and `pointer-events: none` made it vanish as soon
as the pointer left the trigger for the tip itself (audit E-17). This fails WCAG 2.2
1.4.13, "Content on hover or focus". It matters more once the header becomes icons
(M14b), when the tooltip is the only place a control's name is visible.

**Decision.**
- **Delay.** A tooltip appears 500 ms after the pointer rests on its trigger, so passing
  over a row of icons does not flash a tip for each one. Keyboard focus shows it at once:
  someone tabbing has already chosen the control.
- **Dismissible.** Escape hides an open tooltip without moving the pointer or focus. It
  stays hidden until the pointer leaves the trigger or focus leaves it. Escape is not
  consumed, so a canvas, menu or dialog still gets it as before.
- **Hoverable.** The tip stays open while the pointer is over the trigger, over the tip,
  or crossing the gap between them. The tip still lets clicks through
  (`pointer-events: none`): whether the pointer is "on" it is decided by geometry, so an
  open tip never blocks the control or canvas under it.
- **Persistent.** It hides when the pointer and focus have both left, or on Escape, and
  not on a timer.
- Touch does not open tooltips; a long press is the canvas's gesture.
- The shortcut inside a tooltip is drawn without a key outline: on the inverse plate the
  outline was a second frame inside the first.
- `open` keeps its meaning, forcing the tip open for the design-system gallery.

**Consequences.** Hovering now needs a moment before a name appears. Tests that read a
tooltip after hovering have to wait for it, and tests that photograph a screen do not see
stray tips from a pointer that happens to rest on a trigger, unless it rests there for
500 ms.

## ADR-232: Permanent header and zoom controls are icons, named in tooltips (amends ADR-119, DESIGN.md §2a, §3)

**Context.** The room header labelled its controls with words: «Фасилитация ▾», «Ещё ▾»,
«Сохранено», «Поделиться», and the zoom panel had «Вписать». The chrome was louder than
the canvas, and the header's width depended on the language, since Russian is longer than
English (audit E-14). The owner decided on 16.11 that these controls become icons. The zoom
panel was also a second mechanism: `@remo/ui` already has `ZoomControls`, and
`CanvasHud.tsx` drew its own (rule 1 of AGENTS.md).

**Decision.**
- **«Ещё»** becomes `IconButton` `more` and **«Поделиться»** becomes `IconButton` `share`,
  variant `primary`. Share stays the one ink-filled control on the room screen (DESIGN.md
  §2a). After a link is copied, Share shows `check` and is named «Скопировано» until it
  resets.
- **Names.** Each control's name is its `aria-label` and its tooltip (ADR-231). The names
  stay as they were («Ещё», «Поделиться»), so `getByRole(name)` finds the same controls.
- **Save state.** «Сохранено» and «Сохраняется» are icons. The word stays in the DOM for
  the `status` live region and for the tooltip, but is not shown. **Offline**, and input
  stopped because of a full queue, show the icon and the word: these states need a
  decision, and an icon alone would be easy to miss.
- **Zoom** uses `ZoomControls` from `@remo/ui`: `−`, percentage, `+`, separator, fit.
  This is the order DESIGN.md §3 draws. `CanvasHud` keeps only placement and the `?debug`
  cursor readout.
  - The fit button keeps the name «Вписать» / "Fit". The design-system string
    `ds.zoomFit` («Показать всё» / "Fit to screen") changes to match, because the button
    fits either the selection or the whole room. The longer explanation is its tooltip.
  - `ZoomControls` gives every button a tooltip.
  - The percentage is plain text when no reset is provided. The product has no reset to
    100 %, and a button that does nothing would be a dead control.
- **«Фасилитация»** stays a word until the illustrator delivers the `facilitation` icon
  (`docs/design/sketches/audit/icons-request.md`). Drawing a substitute would add a
  second icon language. When the icon arrives, the button changes in the same way as
  «Ещё», with no new decision needed.

**Consequences.** The header no longer changes width between languages, apart from
«Фасилитация» until its icon arrives. A name is visible only on hover or focus, which is
why ADR-231 came first. The help topic `sync.status` and the guide describe the icon
instead of the word. Header and canvas baselines are regenerated.

## ADR-233: One frame per level in the panels: selection actions are grouped icons (DS-CHROME-06)

**Context.** The «Обзор комнаты» panel is a framed surface, and inside it every selection
action was an outlined chip. There were 21 chips, plus round layer buttons and an
outlined «Состояние канбана» box with outlined buttons inside it: 26 frames inside one
frame (audit E-15, `borders.probe.ts`). Frames nested this way make every control look
equally important and the panel read as a form. In the section panel, every axis row was
also outlined, with the selected row outlined in ink. The owner accepted the grouping in
sketch D3 on 16.11 (decision R11).

**Decision.**
- **Selection actions** (`SelectionActions.tsx`), in three groups separated by one
  hairline:
  - **Clipboard, grouping and delete:** one row of borderless icon buttons:
    - `copy`, `link`, `cut`, `duplicate`;
    - a separator, then `group-make` and `group-break`;
    - `trash` on the right.
  - Actions without an unambiguous icon keep their word as ghost buttons: «Изменить
    текст», «Соединить».
  - The rarely used actions go behind «⋯» («Ещё действия»): «Сдвинуть →», «Инфо»,
    «Снять выделение».
  - **Order and lock** is a captioned group: four layer icons, with the lock on the right.
- Every icon is named in its `aria-label` and tooltip (ADR-231), with the command's own
  label. The commands themselves are unchanged (ADR-093): this changes their buttons,
  not their behaviour.
- **Kanban state** is a group, not a box: no outline or fill. «+ колонка» and «+ дорожка»
  are ghost buttons. The column chips are fills, which are not frames.
- **Axis rows** in the section panel have no outline. The selected row is the `bg-active`
  fill, alongside `aria-pressed`; hover is `bg-hover`.
- Fields keep their outline: an input needs it to be recognised (≥ 3:1). This is the
  only exception to DS-CHROME-06.

**Consequences.** The panel has one frame, its own, and separates by space, fill and one
hairline. «Сдвинуть», «Инфо» and «Снять выделение» take two clicks instead of one. The
same commands are still reachable from the context menu and their keys.

## ADR-234: A card on the canvas is paper without an outline; a kanban has no frame of its own (DESIGN.md §8)

**Context.** Inside a section, a kanban drew three frames: the section, the kanban's own
rounded box, and an outline around every card (audit E-10, E-15). Cards were pills (radius
`height / 2.6`) with a 1.8 px grey outline, or a 2.5 px accent outline when selected. A free
card, such as a card in a table section, was painted by a different path in `render.ts`,
outlined in its `cardTheme` colour (yellow by default). Neither matched DESIGN.md §8:
«Карточка — белая, `radius-md`». The kanban box also drew three dividers at fixed thirds of
its width, under the real column separators that `drawKanban` paints. Those thirds lines
were in the wrong place for any kanban without exactly three columns. On 16.11 the owner
accepted R6 (a kanban has no outer frame) and R10 (a card is paper; the frame appears only
when it is selected).

**Decision.**
- **One card painter.** `drawCardSheet` in `packages/canvas` paints every card face, used by
  both the kanban matrix and the `card` widget:
  - fill `raised`: a card lies *on* the kanban's `panel` ground. In light both are white
    and the shadow separates them. In dark the warm shadow barely shows on a dark ground,
    so the sheet is one step lighter (`neutral-800` on `neutral-850`);
  - `radius-md` 10;
  - a sheet shadow under the bottom edge, in the sticky note's warm `sticker-cast` colour
    but shorter: offset 3, blur 8, scaled with zoom like the sticky shadow;
  - no outline.
- **Selection** is `selectionStroke`, 2 screen px, drawn *outside* the sheet. The only frame
  on a card is the selection.
- **The kanban widget** paints only its fill. Columns and swimlanes are separated by
  `drawKanban`'s hairlines, and the fixed-thirds dividers are gone.
- The drag origin of a card uses the same radius.
- **`cardTheme`** stays in the model and the API, but is no longer painted. No UI sets it,
  and an outline colour would be the frame this decision removes. Showing a card's theme
  again needs its own decision, for example a stripe.

**Consequences.** A section shows one frame. Cards read as sheets by fill and shadow. In
the dark theme the sheet is separated by tone, which was checked on `vote-chips-dark.png`;
with `panel` it was the same colour as the ground. Baselines with cards are regenerated,
and a painter test pins that an unselected card has no stroke.

## ADR-235: Content attached to an object follows its zoom; controls keep their screen size (amends ADR-117)

**Context.** ADR-117 pins a vote counter to its object, and `chipPlacement` recomputes the
position at every zoom. The counter itself is a DOM pill of fixed screen size: 32 px with
its buttons, or «N итог» after the session. Zoomed out to a fitted room (37 % in the
baselines), a 160-unit note is about 60 px tall, and the counter covers most of it. The
results then hide the very objects they count. Nothing decided this: ADR-117 says where
the counter sits, not how big it is.

The card face has the same defect inside the canvas. `cardMeta.ts` drew status, assignee
and dates at a fixed screen size (`9.5 / zoom` px), while the title is in world units. Zoomed
out, the small print was larger than the title and left the card; zoomed in, it shrank
on a growing card.

Some things on the canvas are rightly screen-constant, because they are controls or
signals, not content: the lock badge and the clipped-text mark (ADR-193), selection
handles, object toolbars, cursors, comment pins, section titles and the table's `+`
controls. This decision does not change them.

**Decision.**
- **One rule.** What describes an object (its counts and its small print) belongs to the
  object and follows its zoom. What acts on the view or marks a state stays at screen size.
- **Vote counter, two forms** (`voteChipForm` in `vote/chipPlacement.ts`):
  - **Full** (the five states of ADR-117, with `−` and `+`) when the object on screen is at
    least 128 × 64 px. At that size the 32 px counter takes at most half the object's
    height, and its buttons keep their 28 px targets.
  - **Compact** below that size: the number and one button in a 24 px pill. The button is
    `+` to vote, or `−` on my own vote, which keeps its accent plate. 24 px is the WCAG
    2.5.8 minimum target, and on a touch screen the pill stays 44 px. The words («ваш»,
    «итог») and the second button are what the compact form drops. Voting from a fitted
    overview is the normal case, so the counter stays usable there.
  - An ended session's compact counter is the number alone, because there is nothing left
    to press.
  - The accessible name stays the same in both forms («Голосов за объект: N», «итог: N»).
- **Card small print** is drawn in world units at the size it had at 100 %. It now scales
  with the card and the title, and at 100 % nothing changes.

**Consequences.** In a fitted overview, every object shows its count without being covered.
Zoomed out, a person can still vote and withdraw, without the counter covering the
object. A new baseline, `vote-chips-overview.png`, shows the compact form at the
fitted zoom.

## ADR-236: The properties panel describes one subject; room-wide and developer content leaves it (amends ADR-093, ADR-197)

**Context.** «Обзор комнаты» is one ribbon for everything (audit E-18, `inspector.probe.ts`).
With a card selected, it is 2,157 px tall (2.6 screens), with 26 buttons, 14 fields and
17 headings of three kinds. Whatever is selected, it also shows:
- the room's counts;
- the card filter, whose Assignee and Due repeat the selected card's own fields;
- «Состояние канбана», with its ADR-006 note, even in a room without a kanban;
- «Заменить комнату», a red button that wipes the room for everyone;
- «Детали синхронизации» (the undo stack, the room id, peers);
- «Объём фазы 1», a development checklist.

The owner accepted sketch D4 on 16.11: the panel describes one subject, frequent things
on top, rare things folded, and developer things out of the product.

**Decision.**
- **One subject at a time.** The subject is chosen in this order:
  - nothing selected → **the room**: its counts («В комнате») and the card filter;
  - a selected kanban → **the kanban**, including its state (columns, swimlanes, WIP);
  - otherwise **the selection**: actions (ADR-233), then the section, card or object
    fields as today.

  Room counts, the card filter and kanban state are never shown with another subject.
- **Moves between surfaces:**
  - «Заменить комнату…» moves to the room menu, next to «Корзина», with the same
    confirmation;
  - «Детали синхронизации» render only in a development build opened with `?debug`, the
    same switch as the canvas cursor readout. The person has the save icon in the header
    (ADR-232);
  - «Объём фазы 1» is deleted, with its `scope.*` strings;
  - the intro paragraph becomes the panel's help topic, `room.panel`, opened from a «?» in
    the panel header.
- **Later steps of the same decision**, one subject per change (plan M18):
  - the section and the card get a header naming their kind and title;
  - «Имя и ссылка» and «Теги» fold to one row each, behind a chevron;
  - an object's ID moves to «⋯ → Инфо»;
  - «Удалить раздел» becomes a quiet button (`ghost-danger`). Deleting a section keeps its
    objects and undo restores it, so it gets no confirmation; the danger fill is kept for
    confirmations.

**Consequences.** With nothing selected, the panel is short and about the room. With
something selected, it is about that thing only. Replacing the room is no longer one
click away from the counts. Browser tests that used the room counts as a probe of the
document read the document instead (`objectCount` in `e2e/helpers.ts`), because the
counts are now on screen only when nothing is selected.

## ADR-237: Selection actions are one row of icons (supersedes the row layout of ADR-233)

**Context.** ADR-233 (sketch D3) laid out the selection actions in three parts:
- the icon row;
- «Изменить текст» and «Соединить» as words;
- «Порядок и закрепление» as its own captioned group.

That takes 141 px. Sketch D4, accepted for the properties panel on the same day,
draws one row and asks that a selected section's panel fit one 900 px screen without
scrolling (ADR-236). With the three parts it was 161 px too tall.

**Decision.**
- The panel shows one row of icon buttons:
  - `copy`, `link`, `cut`, `duplicate`;
  - a separator;
  - one grouping slot, `group-make`, or `group-break` when the selection is a group;
  - `layer-up` and the lock;
  - then `trash` and «⋯» on the right.
- «⋯ Ещё действия» holds the rest:
  - «Изменить текст» and «Соединить», with their reasons when off;
  - «На передний план», «Назад» and «На задний план»;
  - «Сдвинуть →», «Инфо» and «Снять выделение».
- Every command keeps its label as the icon's name and tooltip (ADR-231). The
  commands are unchanged (ADR-093). ADR-233's other decisions (kanban state as a group,
  axis rows without outlines) stand.

**Consequences.** The panel gains about 100 px. Editing text and connecting take two
clicks from the panel; double-click on the object and the connector tool still do it in
one.

## ADR-238: The baseline comparison sees faint changes: a per-pixel threshold from measured noise (amends ADR-222)

**Context.** ADR-222 compares every screen with its baseline, but kept Playwright's default
per-pixel colour threshold of 0.2. Playwright's threshold t ignores a pixel that differs
by up to about 264·t grey levels, so 0.2 ignores up to about 52 of 255. Removing the
background grid in M12 changed 14,000–153,000 pixels per screen by up to 31 levels. That
passed the comparison, and `pnpm baselines`, which runs in `"changed"` mode, rewrote
nothing. The same blind spot hid drift: several committed baselines differed from
today's renders by 21–31 levels and no check noticed.

Run-to-run noise was measured on 17.11 by rendering all 34 product screens twice on the
pinned Linux browser: at most 2 levels, on at most 32 pixels of a screen.

**Decision.**
- `capture()` and `captureClip()` compare with **threshold 0.03**, which ignores up to about
  8 levels: four times the measured noise, and a quarter of the grid's 31. `maxDiffPixels`
  stays 20.
- `pnpm baselines` stays in `"changed"` mode. With this threshold a faint change counts as
  changed, so a screen that did not change keeps its file byte for byte, and the diff of a
  pull request shows only real changes. ADR-222's sentence saying `"all"` described the
  configuration wrongly.
- The baselines that had drifted are regenerated in this change, after each was checked
  to differ only by the drift (no shift of layout, no lost element).

**Consequences.** A faint deliberate change, such as a tone, a hairline or a shadow, fails
`pnpm e2e:visual` until its baselines are regenerated. A new source of noise above 8 levels
fails too: it is masked in the scenario, as ADR-222 already requires, not tolerated by
raising the threshold. If the browser image is updated and renders differently, the
baselines are regenerated in the same change.

## ADR-239: Retry public release checks after a transport failure

**Context.** The server can activate a healthy release before a client's HTTPS request
fails during the TLS handshake. A single failed request leaves the operator without
confirmation of the public endpoints.

**Decision.** Public release checks make up to five attempts, with a two-second delay,
a ten-second connection timeout and a twenty-second timeout per request. Each attempt
keeps certificate verification enabled. Health is downloaded to a file so a partial
response from a failed attempt cannot contaminate the next response. The script checks
the expected commit and schema after downloading a complete response.

**Consequences.** A brief transport failure can recover within the same release run.
Persistent failures still cause a nonzero exit after the server has activated the release.

## ADR-240: Kanban lanes are sized by their cards, and lane titles have a strip of their own (amends ADR-006)

**Context.** ADR-006 makes the kanban a matrix whose layout is derived, but never says how
tall a swimlane is. The code split the kanban's height equally between lanes, then sized
the cards in a cell to fit: they shrank down to 24 units, and past that the block
overflowed its lane, centred on it, and covered the neighbouring lane. The lane's title
was drawn at the top of its first cell, so the cards of that cell lay on top of it. With
more than two or three cards in a cell it was no longer clear which cell a card belonged
to (owner's review, 18.11).

**Decision.**
- **One sizing rule**, a pure function in `@remo/model` (`kanbanLaneHeights`):
  - a card keeps its own height, clamped to 48–140 units, and is never shrunk to fit;
  - a lane is as tall as its fullest cell (cards, 10-unit gaps, 14-unit padding), and at
    least 120 units;
  - when the kanban box is taller than its content, the extra height is shared equally
    between lanes, so a sparse kanban looks as before.
- **The kanban grows with its cards.** Every operation that can make a lane taller
  (adding, moving or pasting a card, adding a lane) sets the widget's height to at least
  header plus lanes, in the same transaction and undo step. This is the same rule that
  widens the widget when a column is added. It never shrinks the kanban on its own:
  deleting cards leaves the size it had. A kanban has no resize handles (its kind is not
  resizable), so nothing else can make it shorter than its content.
- **Lane titles get a strip.** When any lane has a title, the first 160 units of the
  kanban are a strip with each lane's title and count, at the top of its lane, and the
  columns share the remaining width. The box's width is its columns plus the strip, so
  adding a column still grows it by exactly one column. Cards fill their cell's width in every column,
  including the first. A kanban whose lanes have no titles has no strip.
- The strip is where a lane is picked for its menu (rename, move, delete), instead of a
  320 × 48 zone over the first column.
- Cards an agent places (the `cards` skill, written on the server) grow the kanban too.
  The service runs plain `.mjs` and cannot import the model, so it keeps a copy of the
  rule in `apps/sync/kanban-size.mjs`, as it already does for `orderBetween`.
  `kanban-size.test.mjs` checks the copy against the model on the same inputs.

**Consequences.** A full cell makes its lane, and the kanban, taller instead of
overlapping its neighbour. The kanban can grow past the bottom of the section around it;
a section does not grow with its children today, and that stays a separate decision.
Existing kanbans need no migration: they are laid out by the new rule on the next render,
and grow on the next card operation that needs it.

## ADR-241: Every new line takes the same remembered style, however it is made (supersedes the routing bullet of ADR-030)

**Context.** A connector is created in three ways: dragged from an object's anchor, by
«Соединить» on two selected objects (the panel's «⋯» and the selection bar), and by the
rail's connector tool with two objects selected. ADR-030 said «connectors elbow by
default». Later the defaults moved to settings, where a new line is curved (ADR-032,
ADR-129), and a dragged line takes the whole remembered style (ADR-031). «Соединить» and
the rail took only its paint (colour, width, dash, arrow) and kept ADR-030's elbow. Two
lines made one after the other, between the same kind of objects, came out in different
shapes depending on the button that made them (owner's review, 18.11: a link between
kanban cards looked unlike every other link). That is two mechanisms for one job
(AGENTS.md rule 1).

**Decision.**
- Every new connector takes the whole remembered style (`lastConnector`): routing,
  arrow, colour, width and dash. This holds whether it is dragged, made with
  «Соединить», or made with the rail's tool.
- The remembered style starts from settings (a curve by default) and follows the last
  line the person styled (ADR-031). Choosing an elbow on one line makes the next one an
  elbow, whichever way it is made.
- ADR-030's «connectors elbow by default» no longer applies; the rest of ADR-030 stands.

**Consequences.** «Соединить» on two cards draws the same curve as a dragged line.
Existing lines keep their routing; nothing is restyled.

## ADR-242: Frames nest: a frame lying wholly inside another becomes its child (supersedes "frames do not nest" in ADR-110)

**Context.** ADR-110 lets a frame adopt ordinary objects dropped inside it, and rules
that «frames do not nest». People group sections the way they group notes: a «Персона»
section placed inside «Заметки» is part of the notes. Today it stays a top-level object;
moving «Заметки» leaves it behind, and the two plates fight over which is drawn on top
(owner's review, 18.11). Frames all share one paint rank, so their order is document
order: a section created before the frame around it is painted under it and cannot be
clicked.

**Decision.**
- **A frame becomes the child of the smallest frame that contains its whole box.**
  Ordinary objects keep ADR-110's centre rule. For a frame, the centre is not enough:
  a large frame dragged until its centre enters a small one must not become the small
  one's child.
- **No cycles.** A frame is never adopted by itself or by one of its descendants.
- **Membership is decided where ADR-110 decides it:** after a move, on the final
  position only, and after a frame is resized (ADR-141). Locked frames are carried
  (ADR-210) but not reparented, the same as locked objects.
- **A table section does not adopt frames.** Its children belong to cells
  (ADR-196, ADR-217), and a frame is not cell content. A table section can itself
  be the child of a free frame.
- **Moving a frame carries its whole subtree**, nested frames and their contents, in
  one undo step. This is the existing descendant walk; it only reaches further now.
- **Deleting a frame and keeping its contents** hands its direct children to its own
  parent, not to the top level. The tree loses one level and nothing else.
- **Paint and pick follow nesting.** Among objects with the same layer key, a deeper
  frame is painted after its ancestors and picked before them, so a nested section is
  always visible and clickable inside its parent. An explicit layer (`z`, ADR-039)
  still wins.

**Consequences.** Grouping sections is the same gesture as putting notes in a section.
A frame does not grow to hold a child that grows or moves past its edge, for example a
kanban that grows with its cards (ADR-240); a frame that grows with its contents is a
separate decision.

## ADR-243: A frame grows when something inside it grows; it never shrinks on its own (amends ADR-110, ADR-141)

**Context.** A kanban now grows with its cards (ADR-240), and a frame can hold a nested
frame (ADR-242). Neither carries its frame along. A kanban inside «Комната» grew past
the bottom edge of the section, and a nested section that was resized larger stuck out
of its parent. Frames do not clip their contents (ADR-110), so the overflow stays visible,
but the frame no longer shows what it holds (owner's review, 18.11).

**Decision.**
- **What triggers growth:** a member whose own box gets bigger through a command:
  - a resize, including several objects at once;
  - a shape growing for its text (ADR-214);
  - a frame fitted to its contents;
  - a kanban growing with its cards, on the client or from an agent on the server.

  A move never triggers growth: dragging toward or past the edge is how an object leaves
  a frame (ADR-110).
- **How it grows:** the frame's box extends only on the sides the child now crosses, to
  the child's edge plus a 24-unit margin. The other edges stay where they are. The rule
  is one pure function in `@remo/model` (`frameBoxHolding`).
- **Up the chain:** a frame that grows is itself a member that grew, so its own parent
  frame grows if needed, up to the top level. Everything happens in the transaction of
  the change that caused it, as one undo step.
- **What does not grow:**
  - A locked frame: a lock protects its size (ADR-040).
  - A table section's box: its grid is laid out when drawn (ADR-217) and does not change
    the stored box.
- **It never shrinks on its own.** Removing or shrinking a member leaves the frame's size
  as it is.
- **Growth changes geometry, not membership.** A free object that the grown frame now
  covers does not join it; membership is still decided on a move or a deliberate resize
  (ADR-110, ADR-141, ADR-242).

**Consequences.** A section keeps holding what is inside it as that grows, without the
person resizing it. A frame can only get larger through this rule; making it smaller is
the person's resize. Agents' cards follow the same rule on the server. As with ADR-240,
the service keeps a copy of the box rule, checked against the model by a test.

## ADR-244: Kanban column and lane titles are edited and reordered on the kanban itself

**Context.** Renaming a column or a lane, and moving it left, right, up or down, could
only be done from the right-click menu. The kanban showed its titles but did not
respond to them (owner's review, 19.11). Table sections already edit their header titles
in place (ADR-219). The header band is also the handle that moves the whole kanban
(ADR-006, `gesturePointerDown.ts`), so a column gesture must not take that away.

**Decision.**
- **Rename in place.** A double click on a column's title, or on a lane's title in the
  lane strip (ADR-240), opens a field over that title on the canvas. Enter or leaving
  the field commits; Escape cancels; an empty title is refused. The menu's «Переименовать»
  opens the same field instead of its own one in the menu, so there is one editor.
- **Reorder by the title** (owner's choice, 19.11):
  - Dragging a column's title, the title text and its count, moves the column.
  - Dragging a lane's title in the strip moves the lane.
  - While dragging, a line shows where it will land, and the drop is one `moveColumn` /
    `moveSwimlane`, one undo step.
  - A press that does not move is a click, as before.
- **The kanban still moves by its header band**, everywhere outside the column titles.
  The cursor shows which one is under the pointer: `grab` over a title, `move` elsewhere
  on the band.
- The menu keeps «move left/right/up/down», for the keyboard and for precision. They are
  the same two commands, not a second mechanism.
- A locked kanban and a read-only person get neither editing nor reordering.
- The title regions and the drop slot are pure geometry in `@remo/canvas`
  (`kanbanTitleAt`, `axisDropSlot`), tested without a browser.

**Consequences.** The common edits happen where the titles are. To move the kanban, a
person grabs the band beside or above the titles; the cursor says which is which.

## ADR-245: Kanbans, frames and shapes can be lifted off the board by one of three elevation levels

**Context.** The owner asked for a shadow on objects (review, 19.11). A kanban has had
no frame of its own since ADR-234. On a busy board it can look like part of the ground.
Notes and cards already cast their own paper shadow (ADR-181, ADR-234), but nothing
else can. Free shadow settings (offset, blur, colour) would need a second panel, and
every board would end up with its own private shadows.

**Decision.**
- **One optional style field, `style.elevation`:** `"raised"` or `"floating"`.
  - When it is absent, the object is flat, as before. «Нет» clears the field rather than
    storing a third value.
  - No other shadow settings exist.
- **Only objects with a ground of their own take it:** kanban, frame and shape. The model
  names them in one list (`ELEVATING_TYPES`, `canElevate`).
  - A note and a card keep their paper shadow and never take an elevation.
  - The reader drops an elevation found on any other type, and any value outside the
    two levels, as it drops any malformed style (ADR-171).
- **The look comes from design-system tokens:**
  - Colour: `canvas-raise-cast` and `canvas-float-cast`, with a light and a dark value
    each.
  - Geometry, in board units, follows the board's zoom as a note's shadow does:
    - raised: offset 2, blur 8;
    - floating: offset 10, blur 28.
- **The shadow is cast only outside the object's outline.** A frame's fill is
  translucent, so a shadow drawn under it would darken its inside. The painter clips to
  "everything except the outline" before it casts.
- **One command, `setElevation(board, ids, level | null)`,** in one undo step. It skips
  locked objects and types that cannot be raised.
- **The choice lives in «⋯ Ещё действия»** (ADR-237):
  - a «Тень» heading and three items, «Нет / Приподнят / Парит», with the current one
    checked;
  - they appear when every selected object can be raised;
  - with a mixed selection nothing is checked.
  - A row in the panel was tried and rejected: a section in table view would then need
    scrolling at 900 px, breaking ADR-236's "a selected section fits one screen".
- **No schema change.** An old room has no field and stays flat. An older client keeps
  the unknown style key and paints flat. Export and backup carry the field as they carry
  every style field. Copying and pasting a style carries it as part of the style. The
  agent plan does not set it; letting the agent set it is a separate record.

**Consequences.** A person can lift a kanban or a frame off a busy board without bringing
back the outline that ADR-234 removed. Existing boards and baselines do not change,
because nothing is raised until someone chooses it. The painter gains one helper,
`castElevation`, that all three painters call before their fill. Tests cover:
- the reader;
- the command, including locked objects and a type that cannot be raised;
- the painter's choice of colour and geometry;
- a browser scenario that sets and clears the shadow from «⋯».

## ADR-246: Transactional mail goes through one outbox and pluggable drivers; password reset and address verification use it

**Status:** accepted (2026-11-20). Implementation spec: `spec/mail.md`. Amended before
acceptance: account mutations stay outside the command layer, exactly as every `/auth/*`
route already does, and each flow writes its own audit row; the operator scripts live in the
root `scripts/` beside the others.

**Context.** remo sends no mail. IAM v1 accepted this as a known limit (`spec/IAM-v1.md`
§6, §13):

- a forgotten password loses the account;
- an address is never verified, so anyone can register any address;
- invitation links are copied by hand (`iam-api-invitations.mjs`).

Paid plans will also need a real address. remo runs in three ways, and each has a different
mail provider:

- as a hosted service in the EU, which wants a provider API (Resend);
- as a hosted service in Russia, which needs a provider that keeps data in Russia;
- as a self-hosted AGPL product, where the operator has an SMTP server or no mail at all.

**Decision.**

- **One mechanism.** `enqueueMail` writes a row to `mail_outbox`; a drain sends it through
  the one configured driver. No route calls a driver directly.
- **Four drivers, one per installation** (`REMO_MAIL_DRIVER`):
  - `disabled` is the production default;
  - `console` is the development default and is refused in production;
  - `smtp` uses `nodemailer`;
  - `resend` is one HTTPS call through `outbound.mjs`, with no SDK.

  A region is an installation: the EU cell uses `resend` and the Russian cell uses `smtp`
  against a Russian provider. There is no per-user routing.
- **`mail_outbox` is its own table, not `event_outbox`.** `event_outbox` is board-scoped,
  tenant-protected and by rule carries no personal data (`spec/webhooks.md`); a mail row
  carries an address and a secret. The claim, retry and dead-letter semantics copy the event
  drain (ADR-094).
- **Global, outside tenant RLS.** `mail_outbox` and the new `auth_tokens` are global identity
  tables like `users` and `sessions`. This extends the ADR-178 list.
- **No usable link at rest.** Parameters holding a secret link are sealed with the KEK
  envelope (`encryptSecret`) and cleared when the row is sent or dead. Account tokens are 32
  random bytes, stored as SHA-256, single use:
  - `password_reset` lives 60 minutes;
  - `email_verify` lives 24 hours.

  A new token of the same purpose voids the older ones.
- **At-least-once delivery.** The outbox id is the provider idempotency key:
  `Idempotency-Key` for Resend, `Message-ID` for SMTP. The retry schedule is shorter than the
  webhook schedule, because a person is waiting; the backoff function is shared
  (`backoff.mjs`). A row whose link has already expired dies instead of sending.
- **Flows.**
  - Forgot password: the same answer and timing for every address. After a reset every
    session is revoked, there is no automatic sign-in, and a notice mail is sent.
  - Verification mail on registration, with a resend route.
  - Invitation mail; copying the link keeps working.
  - A "password changed" notice after a change and after a reset.
- **Without mail, features switch off and nothing breaks.** `GET /auth/capabilities` tells
  the client what is available. With mail disabled, verification is not enforced and the
  reset form is not offered.
- **What an unverified account can do.** It can sign in and work. While mail is enabled it
  cannot create invitations (`EMAIL_NOT_VERIFIED`). Billing states its own requirement
  separately.
- **Templates live in code,** in RU and EN, as plain text plus simple escaped HTML. No
  tracking pixels and no link rewriting.

**Consequences.**

- Schema 21 adds `mail_outbox`, `auth_tokens` and `users.email_verified_at`. There are new
  environment variables and one new dependency, `nodemailer`: STARTTLS, AUTH and pooling are
  not worth re-implementing.
- A self-hoster without mail loses nothing they had.
- The hosted service depends on a provider. An outage delays mail by the retry schedule and
  leaves dead rows visible (`pnpm mail:dead`, `remo_mail_dead_total`).
- Resend keeps account data in the US even when it sends from `eu-west-1`. The privacy policy
  must name it as a processor, and the Russian cell must not use it.
- Existing accounts stay unverified until their owners confirm. Nobody checked those
  addresses, so they are not marked verified in bulk.

**Out of scope, each for its own record.** Sign-in by an emailed code, change of address,
new-device notices, OAuth (Yandex ID, VK ID, Google, GitHub), TOTP and passkeys, marketing
mail, inbound mail, and the mail of the support and billing modules.

Once accepted, this supersedes the "no mail" limit in `spec/IAM-v1.md` §6 and the mail item
in §13.

## ADR-247: Plans are enforced through one entitlements function; billing owns subscriptions and a ledger independent of any payment provider

**Status:** proposed (2026-11-20). Implementation spec: `spec/billing.md`. Providers:
ADR-248. Amended before acceptance: the fourteen-day organisation read-only is one more
input to `effective()` (`orgs.read_only_at`), not a second check; v1 has no organisation
deletion, so an organisation is archived and money rows merely use `restrict`; and turning
billing on revokes, with audit and notice, the advanced roles and protected links a Free
organisation already holds.

**Context.** remo is sold as a hosted service with a free plan and three paid team plans
(Pro up to 5 seats, Team up to 20, Business up to 50). It is also distributed under the AGPL,
where nothing may be limited. The product has no notion of a plan. Limits would otherwise
appear as scattered checks, and payment providers will change over time (ADR-248).

**Decision.**

- **One function decides what an organisation may do.** `entitlementsFor(orgId)` reads the
  subscription and the catalogue in `billing-catalog.mjs`. Every route that a plan limits
  calls it and answers `402` with `PLAN_LIMIT` or `PLAN_FEATURE`. No other code compares
  plan names. With `REMO_BILLING=off`, the default and the self-host case, it returns
  `unlimited`.
- **The plan belongs to a shared organisation.** A personal organisation is always free.
- **A seat** is an active member, or a guest who holds editor or a higher role on any room of
  the organisation. Viewers, commenters and public-link visitors are free.
- **What a plan gives** (seats, limits, features) is product behaviour and lives in code
  (`billing-catalog.mjs`). **What it costs** is a commercial decision and lives in an
  installation-level price book (`prices`), managed by the operator without a release.
  - Each price is (plan, interval, currency, version). Currencies are independent price
    lists, never conversions: billing uses no exchange rate.
  - A published amount is never edited; a new version replaces it for new buyers.
  - Existing subscriptions keep their price unless the operator migrates them with advance
    notice, and founder overrides are skipped.
- **Currency.** The installation lists the currencies it sells
  (`REMO_BILLING_CURRENCIES`). An organisation gets one currency at its first purchase,
  fixed while a subscription lives.
  - Only currencies with a complete price list and at least one active payment connection
    are offered, so the currency narrows the payment providers (ADR-248).
  - Promo codes: a percentage applies in any currency; a fixed amount carries its own
    currency; a price override points at one price. The discount is copied into the
    subscription at checkout.
- **Card data never reaches remo.** Cards are entered on the provider's page or widget; the
  provider stores them. remo keeps only the provider's reference to the saved method
  (sealed) and display fields (brand, last four digits, expiry).
- **The tariff never deletes data.** Over a limit, the rooms beyond it become read-only
  (`boards.frozen_at`), and `effective()` drops a frozen room to viewer capabilities plus
  export and backup. Seats over the limit block growth; after 14 days the organisation
  becomes read-only until it fits.
- **Billing owns the subscription state.** The states are trialing, active, past_due (a
  seven-day grace with retries), suspended and canceled. Renewal is billing's job for
  providers that charge a saved token; a provider-managed subscription (Paddle) is mirrored.
- **Money lives in our own ledger:** invoices, payments, refunds, organisation credit and
  billing events. Amounts are integer minor units. The ledger is append-only.
- **Every step is idempotent.** Delivery of the same provider fact twice, or running the
  renewal job twice, changes nothing.
- **Autopay needs explicit consent,** stored with the version of the consent text. It can be
  turned off in one action.
- **Russian receipts (54-FZ)** are issued by the provider's cloud register. Billing supplies
  the receipt data.

**Consequences.**

- Schema 22 adds the billing tables and `boards.frozen_at`. Money tables use `on delete
  restrict`, so an organisation with payment history is archived, not deleted; this changes
  the rule for deleting an organisation.
- Mail gains billing templates (ADR-246).
- A self-hoster sees no billing at all.
- The first stage, entitlements with plans granted by an operator, can ship before any
  provider is connected.

## ADR-248: Payment providers are adapters behind one interface, managed as installation-level connections with a lifecycle

**Status:** proposed (2026-11-20). Implementation spec: `spec/payment-providers.md`.
Amended before acceptance: a webhook URL carries the connection's token
(`/billing/webhooks/:connectionId/:token`), which makes the existing `webhook_token` column
serve a purpose instead of being decorative.

**Context.** The Russian installation starts with YooKassa (Russian cards, SBP, receipts).
Foreign cards on a Russian sole proprietorship need another provider (Robokassa or
Prodamus). Companies pay by bank invoice. The EU installation will later use Paddle as
merchant of record. Providers will be added, paused and replaced, and a saved card cannot
move between providers.

**Decision.**

- **One adapter file per provider** (`pay-<provider>.mjs`) implements one interface:
  - checkout, charge of a saved token, payment status, refund;
  - verification and parsing of webhooks;
  - optional listing for reconciliation.

  It returns normalised payments, refunds, events and failure codes. Billing never branches
  on a provider name.
- **A connection is installation-level, not per organisation.** Its secrets are sealed with
  the KEK and only a fingerprint is shown.
- **Lifecycle:** draft → ready (config valid, API reachable, webhook verified, and for live
  a smoke payment and refund) → active → paused or retiring → disabled.
  - Paused and retiring connections keep renewing existing subscriptions.
  - Retiring asks payers to re-enter a card through another connection.
  - A connection with payment history is never deleted.
- **Test and live are separate connections.** Test organisations route only to test
  connections.
- **Routing** picks the active connection with the lowest priority for the payer's method
  group (`ru_card`, `foreign_card`, `invoice`, `global_card`) and the installation currency.
  A renewal stays on the connection that holds the saved method.
- **Webhooks:** each delivery is verified the way the provider prescribes (YooKassa: source
  IP plus a re-read of the object through the API; CloudPayments and Paddle: HMAC; Robokassa:
  signature with password 2). Then it is written to an inbox (`billing_provider_events`,
  unique per provider event key) and acknowledged; a drain applies it. Status moves only
  forward. An hourly reconciliation polls pending payments and catches missed webhooks,
  which matters for Robokassa: it sends no failure callbacks.
- **A new global role, instance operator,** is granted only from the server CLI. It manages
  connections, refunds and manual plans through `pnpm billing:providers` first and an
  `/operator` console later. The role does not grant access to room content.

**Consequences.**

- Adding a provider is one adapter plus its contract tests.
- Switching providers is an operational procedure, not a code change.
- Payers on a retired connection must enter a card once more.
- The `fake` adapter makes billing testable end to end without a provider; it is refused in
  production.

## ADR-249: Images are files in an S3-compatible or disk store, served only through the app with room access; the room document holds references

**Status:** proposed (2026-11-20). Implementation spec: `spec/images.md`. Amended before
acceptance: schema 24 adds `files`, and the backup format becomes version 3, filling the
`assets` section that `backup.mjs` already reserves.

**Context.** The model has declared `image` since early on, but nothing paints, uploads or
stores it ("images come later" in `schema.sql`). Teams expect to drop screenshots and
pictures onto a board. Four constraints shape the design:

- A room document is limited in size and is replayed to every client, so bytes cannot live
  in Yjs.
- The hosted service needs object storage in each region: Russia for 152-FZ, the EU for
  the EU installation. A self-hoster may have no S3 at all.
- Plans limit storage (ADR-247).
- Export renders on a canvas, which a cross-origin image would taint.

**Decision.**

- **Files live in a store behind one interface**, with two drivers: `disk` (the default)
  and `s3` (any S3-compatible service, MinIO with path-style). The bucket is private. Keys
  are `orgs/{org}/files/{file}/{variant}` and never contain a user's file name.
- **A `files` row per upload,** tenant-protected by RLS. It is deduplicated by SHA-256
  inside an organisation, never across organisations.
- **The room document stores only `fileId`,** natural size, dominant colour and alt text.
  The `image` kind becomes resizable with a locked aspect ratio.
- **Uploads go through sync.** Sync checks the type by signature, the size, pixel count,
  quota and per-room count, then processes with `sharp`:
  - EXIF orientation applied, all metadata stripped;
  - WebP variants at 256, 1024 and 2048 px, with no upscaling;
  - first frame for GIF; no SVG or HEIC in v1.

  The original is kept, but is only ever downloaded as an attachment by someone allowed to
  export.
- **Reads go through the app origin only:** `/files/{id}/{variant}?board=`. Sync checks view
  access to that room and that the room actually uses the file; otherwise it answers `404`.
  Responses are immutable, private, `nosniff` and sandboxed. This keeps CSP at
  `img-src 'self'` and export canvases clean.
- **An object appears only after its upload completes,** through one command. Other
  participants never see half-uploaded objects.
- **Deleting an object does not delete its file.** A daily collector marks files no
  `image` widget references (rooms in the trash included) and deletes them after 30 days.
- **Backup embeds the files** (base64, up to 200 MiB per room, otherwise an explicit
  backup without images). Import re-processes them into the target organisation with new
  ids.
- **The painter picks a variant by on-screen size and device pixel ratio.** It caches
  decoded bitmaps under a 256 MiB LRU budget, loads only visible images (nearest first) and
  shows a dominant-colour placeholder meanwhile.

**Consequences.**

- Two new dependencies: `sharp` and `@aws-sdk/client-s3`.
- A new table, and the backup format version goes up.
- MinIO joins the test compose file and an optional production profile.
- Operators must back up the file store separately from PostgreSQL.
- Reading through sync costs bandwidth on the app server. A signed-redirect mode with a
  CORS-configured bucket is a later, separate decision if measurements require it.
- Design and layout (toolbar, drop overlay, upload states, object bar, lightbox, storage
  page) follow `spec/images.md` §9–§10, with visual baselines before acceptance.

## ADR-250: Support is an optional thin layer in the core; the help desk and the AI first line are separate services

**Status:** accepted (2026-11-20, accepted 2026-11-21). Implementation spec: `spec/support.md`.
Amended before acceptance: schema 26 adds `users.support_id`; the client reads the mode from
`GET /api/support/config` instead of inventing it.

**Context.** Users need one place to ask for help, report a bug or suggest an idea. Nobody
is available for live replies, so an AI agent must take the first line. A ticket system
should not be written from scratch, and an expensive SaaS help desk should not be a
dependency. Messengers can be blocked for part of the audience. The core is AGPL and
self-hosted installations must not depend on the operator's support stack.

**Decision.**

- **The core ships only a thin layer,** off by default (`REMO_SUPPORT_PROVIDER=none`):
  - a "Help and support" entry;
  - a `link` mode for self-hosters;
  - a `chatwoot` mode that shows the operator's widget page in a sandboxed iframe from one
    configured origin. CSP gains `frame-src` for that origin only, and identity and context
    pass by `postMessage` pinned to that origin.

  No third-party script runs on the app origin.
- **Identity is signed.** The HMAC uses Chatwoot Identity Validation over a separate,
  rotatable support identifier (`users.support_id`), because the hash has no expiry.
  Attributes carry plan, organisation and version, never room content.
- **Technical context is opt-in per message:** version, browser, room id and role, the last
  client errors. There is no room content.
- **The help desk is Chatwoot Community Edition** (MIT), self-hosted on a separate machine
  with its own database, in the region of the users it serves.
- **The first line is an operator-owned service** (`remo-support-agent`) connected through
  Chatwoot's Agent Bot webhook.
  - It answers from the product guide and approved replies, with a source for every answer.
  - It hands off to a human with a private summary for money, account security, data loss,
    complaints, explicit requests and low confidence.
  - It can only read a read-only, aggregate context endpoint (`GET /api/support/context`),
    keyed by the verified support identifier and a bearer token. It cannot change anything
    in remo.
- **Chatwoot is the record of every request.** The agent keeps its own decision log for
  quality review.

**Consequences.**

- A self-hoster sees nothing new unless they opt in.
- The operator runs and backs up one more service.
- Conversation text is personal data. Where the model provider is abroad, this is a
  cross-border transfer that the privacy policy must cover, or the Russian installation uses
  a model served in Russia.
- Email becomes a second channel inside Chatwoot without core changes.

## ADR-251: Model calls go through an optional, self-owned AI gateway on a separate host; inbound agent traffic gets its own address

**Status:** proposed (2026-11-20). Implementation spec: `spec/ai-gateway.md`. Amended before
acceptance: schema 27 adds `ai_runs.gateway_provider`; the tunnel carries HTTPS with a
certificate pinned in sync, so the outbound client is not weakened for user keys.

**Context.** Agents run inside sync: a queued task calls a model through `ai.mjs` and
`outbound.mjs` and then applies changes to the in-memory room. Every model call leaves from
the server that holds the rooms, with no central switch, no per-organisation limits and no
list of permitted providers beyond what each user's key points at. The goal is isolation
and control, not reaching providers that do not serve a region.

**Decision.**

- **An optional service, `apps/ai-gateway`,** in the monorepo under the AGPL: Node 22 with
  no dependencies. It runs on a separate host and is reached from sync over a WireGuard
  tunnel only, authenticated by a shared token.
- **It speaks the one call remo makes:** non-streaming
  `POST /v1/chat/completions`. Upstream, user and task come in `X-Remo-*` headers, and only
  the gateway connects to providers.
- **A registry file lists every provider:** base URL, the user base URLs it accepts (BYOK),
  model patterns, regions, timeout, rate and an optional installation key. Anything not
  listed is refused. Changes are reloaded without restarting remo.
- **Kill switches** (global, provider, organisation, user, optionally timed) and rate and
  daily token limits live in the gateway's state file. They are operated with `remo-gw`
  through an admin API bound to localhost.
- **The gateway logs metadata only,** never bodies or keys, and exposes Prometheus metrics
  without organisation labels.
- **sync uses the gateway when `REMO_AI_GATEWAY_URL` is set, and fails closed.**
  - When the gateway is down, agents report that AI is unavailable; there is no silent
    direct call.
  - A BYOK key for an unregistered provider is refused at save time.
  - The per-task budget and the evidential `ai_runs` journal stay in sync.
- **The outbound client moves to `packages/outbound`,** shared by sync and the gateway, and
  keeps DNS pinning, the private-address ban and no redirects.
- **Inbound agent and integration API traffic gets its own hostname** (`agents.<domain>`)
  with its own nginx rate and connection limits and a `source=agent` metric label. It
  still runs in the same sync process.
- **LiteLLM was considered and not chosen.** remo needs one endpoint. A credential
  aggregation point should be small and owned, and in 2026 LiteLLM had two publishing
  compromises and several authorisation CVEs. Some features we need there are Enterprise.

**Consequences.**

- One more host and service for the hosted installation; nothing changes for self-hosters
  who do not set the variable.
- Provider changes become an operational edit.
- A gateway outage stops agents but not rooms.
- The gateway does not change the legal nature of sending user text to a provider abroad:
  the registry's regions and the privacy policy must agree.

## ADR-252: Rich text gains line formats on the line-ending newline, two inline marks, and one Markdown and HTML boundary (extends ADR-024)

**Status:** accepted (2026-11-20). Implementation spec: `spec/rich-text.md`.
Amended 2026-11-22: `Tab` inside rich-text objects starts a bullet list and no longer creates
a neighbouring object (ADR-028 still applies outside rich-text objects and with `Shift+Tab`).
Cleared formatting is `⌘\`; `⌘⇧X` is strike.

**Context.** ADR-024 gave notes, text and shapes four inline marks on a shared `Y.XmlText`.
People also need headings, lists, checklists and links, and above all they paste: from the
web, Google Docs, Notion, Word and Markdown from AI chats.

The editor has no paste handler. The browser inserts foreign HTML into the
`contentEditable`, the editor shows headings, bullets and fonts, and `deltaFromDom` keeps
only the four marks. Lines from `li` and `h*` can merge, so what the board paints differs
from what the editor showed. A full editor (ProseMirror, Lexical) would mean a new storage
type, a migration and painting a document tree on the canvas anyway.

**Decision.**

- **Storage stays `Y.Text` / `Y.XmlText`.**
  - **Two more inline marks:** `code`, and `href` (http, https, mailto only). It is not
    named `link`, which is the object's own link from ADR-103.
  - **A line format sits on the `\n` that ends the line:** `block` (`h1`, `h2`, `bullet`,
    `ordered`, `check`), `indent` 1–2 and `checked`.
  - **The last formatted line gets a terminating `\n`,** which is not an empty line. Inline
    marks never sit on `\n`, and line formats never sit elsewhere.
- **One reader of lines.** `linesOf(delta)` in `@remo/doc` feeds everything that reads
  lines: the painter, height and fit, the editor, Markdown and export. Ordered numbering is
  computed there, never stored.
- **Text with no line format keeps today's paths byte for byte.** The widget materializes
  `lines` only when at least one line has a block format.
- **Changing a line format is a cheap operation:** `setLineFormat`, which formats one
  newline. It is one undo step and merges with concurrent typing, as character edits do.
- **One boundary for foreign content,** both in `@remo/doc`:
  - `deltaFromHtml` / `htmlFromDelta`, a whitelist parsed in an inert document;
  - `parseMarkdown` / `toMarkdown`, the subset that matches the model exactly.

  Paste, copy, the editor, the command API, MCP, the projection (`props.markdown`) and agents
  all use them.
- **The editor owns paste.** Nothing reaches the editor's DOM that the model cannot store.
  ⌘⇧V pastes plain text.
- **Markdown input rules, shortcuts and an extended object bar.** Tab indents inside a list
  item and starts a bullet list on an ordinary line; ADR-028's chain survives outside
  rich-text objects and on `Shift+Tab`.
- **On the board,** a checkbox toggles on click with `board.edit`, and a link opens with
  ⌘/Ctrl-click.
- **Where it applies:** text, sticky notes and shapes take everything; connector labels
  take inline marks only; cards stay plain. This is recorded in the kind table.

**Consequences.**

- No migration, and the backup format is unchanged (new attributes are optional).
- A client that is not yet reloaded during a rollout may drop new attributes on the
  characters it retypes. This is accepted, given the short window.
- The painter gains a block layout (indent, markers, numbers, heading sizes, checkbox,
  inline code), and the fit and growth rules of ADR-027 and ADR-214–216 measure it.
- Out of scope: colour and size of words, alignment per line, quotes, code blocks, tables,
  nesting beyond three levels, mentions.

---

## ADR-253: The rich-text value model and its Markdown boundary live in `@remo/text` (amends ADR-252)

**Status:** accepted (2026-11-22). Amends the "One boundary for foreign content, both in
`@remo/doc`" clause of ADR-252. Implementation: `spec/rich-text.md` §11 stage 7.

**Context.** Stage 7 gives the command API and the agent contract a `markdown` field: the
server parses it into the delta the document stores, and the projection writes
`props.markdown` back. `apps/sync` is plain `.mjs` with no build step (ADR-053) and cannot
load `@remo/doc`, which is TypeScript. A second parser in the service is exactly the drift
ADR-252 forbids: a round trip that holds in the browser and not on the server is a bug
nobody sees until somebody saves through an integration.

**Decision.**

- One package, `@remo/text`, in the shape the repository already uses for code both sides
  run (`@remo/agent-plan`, `@remo/metrics`): plain ESM with a `.d.ts` beside it and no
  build step, so the browser and the service load the same module.
- It owns the value model — `safeExternalUrl`, canonical marks and line formats,
  `normalizeDelta`, `plainTextOf` / `displayTextOf`, `linesOf`, `insertionOps` — and the
  Markdown boundary: `parseMarkdown`, `toMarkdown`, `isMarkdown` and `cleanMarkdown`.
- `@remo/model` re-exports `safeExternalUrl` and the five text types; `@remo/doc`
  re-exports the functions. Every import path that existed keeps working, so this moves
  an implementation and changes no caller. `@remo/model`, `@remo/doc`,
  `@remo/agent-plan` and `@remo/sync` depend on it.
- `cleanMarkdown` is the boundary for Markdown that *writes*: a command's `markdown`
  field and a plan step. Foreign tags are removed, `script` and `style` go with their
  content, and only a balanced pair of the six inline tags the dialect reads is kept.
  `parseMarkdown` stays permissive — for a reader, an unknown tag is literal text, not
  markup — so the two do different jobs.
- The command response reports the canonical dialect only when the caller asks for it
  (`?format=markdown`). The recorded command result stays ids and counts (ADR-094); the
  route reads the document back instead of keeping a copy of the text in the log.

**Consequences.**

- One parser and one line reader on both sides of the wire; a Markdown bug is fixed once.
- `@remo/text` has no runtime dependency, so `pnpm deploy` for the service adds one small
  package and no build output.
- The types now live in the package that owns the functions; `@remo/model` keeps the
  names a widget needs.
- The projection carries two views of one text (`content` plain, `props.markdown`
  formatted), and only the formatted one is stored when the text has no mark at all.

## ADR-254: Public name Ремука / Remuka; `remo` stays the code name

**Status:** accepted (2026-11-22). Implementation: `spec/rebrand.md`.

**Context.** The product is renamed from remo to Ремука (Remuka); `remuka.com` and
`remuka.ru` are bought. The old name lives in two very different places. One is what people
see: the interface, mail, exports, help, the guide, README and public URLs on
`remo.letii.ru`. The other is what other installations depend on: about 130 `REMO_*`
variables, `@remo/*` packages, database roles, `X-Remo-*` headers that webhook receivers
verify, metric names, browser storage keys and the backup format id. Renaming the second
group breaks every self-host install and every webhook receiver for no user-visible gain.
Billing and mail are not live yet, so the name has not reached receipts, the offer or mail
DNS.

**Decision.**

- Everything a person sees says «Ремука» (ru) or «Remuka» (en); the logo wordmark is
  lower case. Everything other installations, data or integrations depend on keeps `remo`
  as the code name (`spec/rebrand.md` §2 lists it).
- One source for the name and the cloud's URLs: `packages/brand`, plain ESM with a
  `.d.ts`, loaded by the browser and the service, in the shape of `@remo/text`. Interface
  strings take the name as a `{product}` parameter; Russian strings are inflected by hand.
- `REMO_PRODUCT_NAME` (optional) replaces the brand in the interface, mail and exports for
  an installation that runs under its own name. `REMO_MAIL_PRODUCT_NAME` remains a
  deprecated alias.
- Domains: `remuka.ru` and `remuka.com` are the sites; the product moves to
  `app.remuka.com`, the guide to `docs.remuka.com`, mail to `mail.remuka.com`.
  `app.remuka.ru` is reserved for a future Russian region and never redirects to the EU one.
- The old hosts keep working for at least 12 months. HTML pages answer 301 with the same
  path and query. API, MCP, payment notifications and WebSocket are proxied for 6 months
  with `Deprecation`, then answer 308 or close with `4001 moved`. During the move the
  service accepts the aliases in `REMO_APP_ORIGIN_ALIASES`.
- The code is AGPL; the name and the mark are not (`TRADEMARKS.md`).
- `pnpm brand:check` in `pnpm verify` stops the old name and `letii.ru` from returning to
  user-facing files.

**Consequences.**

- Self-host installs update without touching their environment, database or proxies.
- Webhook receivers keep verifying `X-Remo-Signature`; only the User-Agent changes.
- Old backups import forever; new backups are named `.remuka-backup.json`.
- Users sign in once more after the move, because cookies are bound to the host.
- Developers see two names. One rule line in `AGENTS.md` says which is which.

## ADR-255: One registry for browser storage; notice and consent by compliance zone

**Status:** proposed (2026-11-22). Implementation: `spec/cookies.md`.

**Context.** The cloud now runs in two zones: EU servers behind `remuka.com` and Russian
servers behind `remuka.ru`. Article 5(3) of the ePrivacy Directive needs consent for any
storage on the device that is not strictly necessary, and the EDPB reads it as covering
local storage, not only cookies. In Russia, consent to personal-data processing must be a
separate document since 1 September 2025 (156-FZ). Today the product stores only necessary
data and user-chosen preferences. Nothing stops the next change from adding a tracker
without anyone noticing.

**Decision.**

- `packages/consent` holds one registry of every cookie, storage key, IndexedDB database
  and third-party script, with category, purpose and lifetime. The policy page is rendered
  from it.
- `pnpm consent:check` in `pnpm verify` fails on storage that is not in the registry, and
  on registry entries nothing uses.
- `REMO_COMPLIANCE_ZONE` (`eu`, `ru`, `none`; default `none`) selects the rules. Zone rules
  are data, not branches in components. The zone comes from server configuration, never
  from IP geolocation.
- Optional categories run only through `consent.loadScript` after an explicit yes. Reject
  is as easy as accept, and Global Privacy Control counts as a no.
- The choice lives in a first-party `remo_consent` cookie shared by the site, the app and
  the docs of one zone. Consent changes of signed-in users are logged in `consent_events`
  without IP or user agent.

**Amended before acceptance.** Implementing `spec/cookies.md` changed several points of the
decision above; the record is amended rather than rewritten because the status is still
proposed:

- The journal keeps `user_agent` (truncated to 512 characters) and `ip_hash` (an HMAC-SHA-256
  of the client address keyed with `REMO_KEK`, `null` when no key is configured), not "without
  IP or user agent". It also names the person `user_id` rather than `account_id`, stores
  `choices`, and has no `action` column: a row is a state, and grant, deny and withdraw are
  read from how it changed. `user_agent` and `ip_hash` are the model change; the renaming is
  not.
- The cookie sets no `Domain`, so it is host-only: the landing, the application and the guide
  of one zone each keep their own choice. Whether one shared choice across the three surfaces
  is wanted is not decided here — `spec/cookies.md` §11 records it as an open question instead
  of implying `Domain=.remuka.com`.
- The cookie value carries no time: `v1.<zone>.<policyVersion>.<choices>`, where `choices` is
  only `a` (analytics), `m` (marketing) or `-`, and `necessary` and `preferences` are never
  written. `Max-Age` is the expiry — 180 days in the EU, 365 in Russia — `Secure` is added in
  production, and the `none` zone sets no cookie at all.
- The policy edition is strict: `POST /consent` accepts only the `POLICY_VERSION` this build
  publishes and answers `409 POLICY_OUTDATED` with `{ current }` otherwise, so a stored choice
  always names the text the person read. Both `GET` and `POST` return `policyVersion`; on 409
  the client re-reads `/consent` and asks for a confirmation instead of keeping a stale one.
  A failed journal write stays a 200 and is counted in `consent_journal_failed_total`.
- `preferences` is necessary storage, not a question, in every zone: the category stays in the
  registry for the policy page, but no zone has a switch for it, the settings screen offers no
  toggle, and `POST /consent` never sees it. The EDPB reading in `spec/cookies.md` §2 is the
  decision; it is not a per-installation flag.
- `REMO_PERSONAL_DATA_CONSENT_URL` is the optional address of the separate personal-data
  consent document of the Russian installation. `GET /config` publishes it as
  `compliance.personalDataConsentUrl` only in a zone that shows the link (`ru`) and only when
  the address is a valid absolute `https`; the notice and the settings show the link exactly
  when it is published, and never invent it.

**Consequences.**

- With only necessary storage, the EU shows no banner and Russia shows a one-line notice.
  Adding analytics later switches the consent banner on without new UI work.
- A browser still running an older bundle cannot record a choice under a superseded policy: it
  is told the current edition and shows the re-read state, instead of writing a row under a
  text nobody saw.
- A new cookie or storage key needs a registry entry in the same change, or verify fails.
- Self-host installs show nothing until their operator picks a zone.

## ADR-256: Legal documents are versioned data; the server enforces acceptance by zone

**Status:** proposed (2026-11-22). Implementation: `spec/legal-acceptance.md`.

**Context.** Sign-up asks for an email, a name and a password and shows no document. Two
independent installations serve two legal regimes (ADR-254 §5.1, ADR-255). In Russia,
consent to personal-data processing must be a separate document since 1 September 2025,
given by an active action, with the box empty by default. In the EU, an account rests on the
contract, and consent must not be bundled with accepting the terms. Proof of what a person
accepted, and when, is needed for both.

**Decision.**

- Every published legal text is an immutable file per zone, document and version under
  `content/legal/`. An index states the current version, effective date, whether sign-up
  requires it and whether a new version needs re-acceptance. `pnpm legal:check` fails when a
  published version changes.
- `GET /config` publishes the documents of the installation's zone. `POST /auth/register`
  rejects a sign-up without the required `{doc, version, sha256}` acceptances
  (`LEGAL_ACCEPTANCE_REQUIRED`). The form only shows what the server requires.
- Zone `ru`: two separate, empty checkboxes, for the offer and for the consent. Zone `eu`: one
  checkbox for the Terms and a link to the Privacy Policy, with no processing consent. Zone
  `none`: nothing, unless the operator configures documents.
- Each acceptance and withdrawal is an immutable row in `legal_acceptances`, written in the
  same transaction as the account. Existing accounts and accounts facing a version with
  `reaccept` accept at sign-in before opening rooms.

**Consequences.**

- Changing which documents are required per zone is an index change a lawyer can ask for,
  not a code change.
- Existing users see one acceptance dialog after the release.
- An installation can answer "what did this person accept, and when" from one table.

**Amended before acceptance.** Implementing `spec/legal-acceptance.md` §4 against schema 31
settled the shape of the store and the journal; the decision above is unchanged.

- There is no `legal_documents` table. The registry is `content/legal/index.json` plus one
  file per zone, document and revision, read at start. Copying it into the database would
  create a second source of truth about which revision is current and what its hash is;
  each installation owns its own tree.
- The journal is `legal_acceptances`, keyed by `user_id`, not `account_id`. A legal
  acceptance belongs to the person across organisations like a consent choice
  (ADR-255 §4), so the table is global and stays outside tenant RLS. The row survives
  account deletion by pointing at the tombstone `users` row, and the purge clears
  `ip_hash` and `user_agent` immediately.
- Hashes stay per revision: `sha256: { "<version>": "<hex>" }`. A new revision leaves the
  earlier hash untouched, so every accepted revision remains provably unchanged. One
  revision carries exactly one language.
- The address is configuration, not a column decision: `REMO_LEGAL_STORE_IP` (`0` by
  default in the EU, `1` in Russia) and `REMO_LEGAL_IP_RETENTION_DAYS` (1095 in Russia, `0`
  in the EU). Only an HMAC-SHA-256 digest keyed with `REMO_KEK` is stored, never the
  address; a retention pass clears older digests, and account deletion clears them at once.
- `/legal/*` is served on both the apex and the application host of an installation, from
  `legal-site/<zone>/`, because a person reads a document before signing in.

**Amended before acceptance, stage 3.** Building the form, the re-acceptance window and the
account page against schema 32 refined four implementation rows; the decision is unchanged.

- `legal_acceptances.event` is `accept` or `withdraw`: a withdrawal is an immutable row, not a
  cleared `accepted_at`, because the proof of the consent also proves its withdrawal. The latest
  row per `(user_id, doc)` is the current state, and schema 32 adds the column with a default of
  `accept`.
- The index carries `withdrawable`; only a separate consent may be withdrawn, so the flag lives
  with the document, not in the screen. `content/legal/index.json` sets it for `ru/consent`.
- `GET /config.legal` publishes `effective`, `status` and `withdrawable` beside the five fields
  of §4. The form needs `status` to mark a draft, the page needs the date, and the withdrawal
  button needs the flag; none of them is a second source of truth.
- `GET/POST /account/legal` and `POST /account/legal/withdraw` own the signed-in side. The
  blocking window is computed by the server from the journal and the registry, so an account
  that never accepted anything is pending on every `reaccept` document.
- `pnpm legal:notify` sends `legal_update` to every active account; it is never started by the
  service. The automatic 30-day banner and its scheduled letter remain a later stage.

**Amended before acceptance, stage 4.** The notice ahead of an effective date and the export
that must survive the window refine three implementation rows; the decision is unchanged.

- A revision is pending only from its `effective` day. Before it, the same document is announced
  by a non-blocking banner (`sessionStorage`, key `remo.legal.upcoming.<doc>@<version>`) and the
  letter; the window itself waits. An entry without an effective date is in force, which is how
  accounts from before the release meet the window at once.
- The letter is scheduled: a daily pass in `server.mjs` queues `legal_update` inside
  `REMO_LEGAL_NOTICE_DAYS` (30 by default) of `effective`. The outbox already carries clear
  `params`, so the idempotency key `legal:<doc>:<version>:<user>` lives in `params.dedupe` and
  the pass checks it before inserting — one letter per person and revision, across restarts.
  A draft is never sent; `REMO_LEGAL_ALLOW_DRAFTS` only permits a test stand to start.
- §5's "data is not blocked" is visible in the window: a room backup may be downloaded from it
  without closing it. The invitation letter and the guest-name line link the documents page when
  the installation has a zone; a `none` self-host keeps its old, link-free text.

## ADR-257: Deleting an account anonymises it; contacts follow the installation's zone

**Status:** proposed (2026-11-22). Implementation: `spec/account-deletion.md`.

**Context.** The offer, the Terms and both privacy policies promise account deletion, and
the product has none. About forty tables reference `users`, and part of those references
have no `on delete` rule. A plain delete fails. A cascade would destroy rooms that belong to
an organisation, and payment history that must be kept. The two installations (ADR-254
§5.1) keep their data in separate databases, so a request has to reach the installation
that holds the data.

**Decision.**

- Deletion is one command, `account.delete`, with an audit row. The settings screen and the
  operator command `pnpm account:delete` both call it.
- The account stops working at once. It can be restored from an emailed link for 14 days,
  then a background job anonymises it in one transaction. The `users` row stays as a
  tombstone without personal data.
- Personal spaces and personally owned keys and agents are deleted. Rooms and comments in
  shared organisations stay with the organisation, signed "Deleted user". Owned rooms there
  become unclaimed and go through the existing claim flow.
- The last administrator of a shared organisation with other members cannot delete the
  account until someone else is an administrator.
- A test over `information_schema` fails on any new reference to `users` that the deletion
  table does not describe.
- Contacts (`privacy@`, `support@`, `abuse@`) come from `BRAND.contact` by compliance zone:
  `remuka.ru` for the Russian installation, `remuka.com` for the EU one. `security@remuka.com`
  is shared.

**Amended before acceptance.** Implementing `spec/account-deletion.md` §3 against schema 28
(schema 29 adds the two states and the date) corrected three implementation rows; the
decision above is unchanged:

- `consent_events` keeps `user_id` pointing at the tombstone `users` row. Its `id` is already
  a random uuid, and `references users (id)` leaves no other value to write, so there is no
  separate HMAC pseudonym; `user_agent` is cleared and `ip_hash` stays, because it is already
  an HMAC-SHA-256 keyed with `REMO_KEK`, not an address. `legal_acceptances` does not exist
  yet; it arrives with ADR-256 and takes the same rule.
- `users.handle` and `users.password_hash` are `NOT NULL`; a tombstone clears them to
  `deleted-<random hex>` and `''`, not `null`.
- Payment history pins a personal organisation (`on delete restrict`). Its rooms are still
  deleted, but the organisation row stays as an accounting shell with an anonymised name,
  slug and billing contact: erasing the invoices would break the accounting that the same
  decision protects.

**Consequences.**

- Personal data leaves the database within 14 days and the backups within 14 more. That
  matches the 30 days the documents promise.
- Organisations keep their rooms and history when a member leaves.
- A new foreign key to `users` must state its deletion rule in the same change.

## ADR-258: The operator's Pulse is computed from daily aggregates; zones share aggregates only

**Status:** proposed (2026-11-23). Implementation: `spec/pulse.md`. Builds on ADR-082.

**Context.** ADR-082 collects typed, personal-data-free events into a separate metrics
database, and `spec/metrics.md` defines activation, retention and AI quality. Some things
are still missing. Billing now exists, so revenue can be measured. Nobody knows where new
organisations come from. Collaboration, the product's core value, is not measured directly.
Two installations keep separate databases. And there is no place to look at any of it.

**Decision.**

- The north-star metric is weekly active collaborative teams: organisations where at least
  two people produced a value event in the same week. Acquisition, activation, invites,
  engagement, retention, revenue and health metrics feed into it (`spec/pulse.md` §1).
- Revenue is computed from the billing tables, never from duplicate events.
- Sources come from UTM parameters and the referrer domain at sign-up, plus a daily count of
  site visits from nginx logs. Nothing is stored in the browser, and no IP or user agent is
  kept.
- A nightly job writes `metrics_daily` (day, zone, metric, dims, value) with one tested
  function per metric. Dimensions never contain an organisation or person id.
- Each installation exports only its aggregates to an operator-token endpoint. Small cells
  are suppressed. The EU installation collects the Russian aggregates hourly.
- `/operator/pulse` in the app, visible to instance operators only, shows the north star and
  five headline tiles, then sections for growth, engagement, retention, money, AI and health.
  A weekly email digest and per-metric thresholds come with it.

**Consequences.**

- No third-party analytics and no consent banner are needed for product metrics.
- Formulas live in one place, so the panel, the digest and any future BI agree.
- The cross-zone view never moves personal data between the installations.

## ADR-259: The installation operator works through audited commands; no god-mode admin; no paid referrals

**Status:** proposed (2026-11-23). Implementation: `spec/operator.md`. Supersedes the role
and console placement in `spec/payment-providers.md` §6.1 and §6.3.

**Context.** Several specs give work to "the operator": prices, payment connections, refunds,
account deletion on request, legal notices, orphan rooms, the Pulse dashboard. They leave
gaps. The command that grants the role was specified but never built. There is no refund
command. The acceptable-use rules promise measures against abuse that nothing implements.
The operator account is protected by a password only. Two specs describe two different
consoles.

**Decision.**

- Two levels only: organisation administrators (customers, already in the product) and the
  installation operator. There is no mode that sees and changes everything. The operator
  never sees room content.
- The operator role is granted, revoked and listed only from the server shell
  (`pnpm operator:*`). The role is per installation, and no API route changes it.
- Every operator action is a command with a mandatory reason and an audit row. The console
  calls the same commands as the CLI. Rare and dangerous actions stay CLI-only.
- Missing commands are added: `customer:show`, `billing:refund`, `billing:credit` and
  `abuse:*`. Measures against abuse live in `operator_actions` and always email the
  organisation's administrators with the reason and how to appeal.
- One console at `/operator`, built in stages: Pulse, Customers, Journal (read-only first),
  then Money after TOTP for operators exists, then Complaints. Changing actions need a
  password re-entry within 15 minutes.
- No referral programme with rewards at launch. Partners get tagged links measured in Pulse.
  A later "bring a team" offer may only grant service credit, never cash.

**Consequences.**

- Every promise in the legal drafts about refunds, deletion and complaints has a named
  mechanism.
- A first operator is created by a documented shell step on each installation.
- Money actions in the UI wait for operator TOTP. Until then they run from the CLI.

**Amendment (2026-11-23): the unattributed operator command is closed.** The first text
allowed a shell command without `--as`, so an `audit_events` row could carry no author and
`operator_actions.created_by` could be `null` — a god-mode behind the terminal. Every
changing operator command — `operator:*`, `abuse:*`, `billing:grant`, `billing:mark-paid`,
`billing:refund`, `billing:credit`, `billing:prices`, `billing:providers`, `account:delete` —
now names its author with `--as` or `REMO_OPERATOR`, the command refuses without one, and the
role in `instance_operators` is checked on every run. The only exception is the documented
first-operator bootstrap: with no holder of the role, `operator:grant` may name the account
being granted, so the first row has an author too. Reads (`operator:list`, `abuse:list`,
`customer:show`, `billing:prices list|check`, `billing:providers list|webhook-url`) change
nothing and need no author.

## ADR-260: Operators sign in with TOTP; resets only from the server

**Status:** proposed (2026-11-23). Implementation: `spec/totp.md`. Prerequisite for stage 3
of `spec/operator.md`.

**Context.** The operator account reaches refunds, credits, customer data and measures
against abuse, and a password alone protects it. A leaked password or mailbox must not open
the console.

**Decision.**

- TOTP per RFC 6238: SHA-1, 6 digits, 30-second steps, ±1 step window, and replay rejected
  through the last accepted step. The secret is encrypted with the KEK and never returned
  after enrolment.
- Mandatory for holders of the operator role. Without it the console does not open. CLI
  commands on the server need no second factor, because shell access is the root of trust.
- Sign-in becomes two steps: after the password, a short-lived challenge waits for a code or
  a one-time recovery code. Ten recovery codes are shown once and stored hashed.
- `sessions.mfa_at` records the last code. Operator routes need a code within 12 hours, and
  changing operator actions need one within 15 minutes (step-up).
- A lost second factor is reset only from the server (`pnpm mfa:reset`). There is no email
  reset, and an operator cannot switch TOTP off while holding the role.
- Every enrolment, recovery use, lockout and reset writes an audit row and emails the
  account owner.
- The issuer names the installation ("Ремука (РФ)", "Remuka (EU)").

**Consequences.**

- The operator console's money actions can be enabled.
- The same tables and flows can later offer optional 2FA to all users and an organisation
  policy requiring it.
- Server clocks must be synchronised. A metric shows codes rejected for clock skew.

## ADR-261: A test stand with both zones on its own machine

Date: 2026-11-23. Spec: `spec/stage.md`.

**Context.** UI acceptance creates accounts, payments and deletions and cannot run on
production. The deployment scripts assume one installation per machine (`/srv/remo`, compose
project `remo`, edge alias `remo-web`, database `remo`), and the `remo_app` role is named in the
schema, so two databases in one PostgreSQL cluster would share it.

**Decision.**
- A separate VPS runs `stage-ru` and `stage-eu` side by side, each with its own PostgreSQL
  container, network, mail catcher (Mailpit) and `/srv/<instance>` directory, on
  `app.stage.remuka.ru` / `app.stage.remuka.com`.
- The installation becomes parametrised: `REMO_DEPLOY_ROOT`, `REMO_COMPOSE_PROJECT`,
  `REMO_WEB_ALIAS`, `REMO_DB_NAME`, `REMO_DB_OWNER`, all defaulting to today's values.
- The stand is closed by nginx basic auth, except provider webhooks and `/api/health`.
- `REMO_STAGE=1` marks a stand: banner, `[Stage]` mail subjects, watermark, `noindex`, mail
  allow-list, no live payment connections, `stage:seed` / `stage:reset`. Without it,
  `REMO_LEGAL_ALLOW_DRAFTS=1` stops the service from starting.

**Consequences.**
- Production deploys keep working with existing configuration; the backup timer becomes a
  template (`remo-backup@<instance>`).
- Draft legal documents can no longer be shown on production.
- Stage data is test data only; no real personal data is loaded there.

## ADR-262: Operator actions in the console; refunds confirm the expected state

Date: 2026-11-23. Spec: `spec/operator-actions.md`.

**Context.** The console reads only; money and measures go through the CLI, which checks no
second factor. A repeated `billing:refund` after a successful one gets a new idempotency key
and refunds again within the remainder. TOTP enrolment shows no QR.

**Decision.**
- `billing:refund` requires `--expect-refunded`; a mismatch refuses before the provider is
  called. Console forms carry a `requestId` used in the idempotency key and stored in
  `operator_requests`.
- The console gains refund, mark-paid, credit, grant and abuse measures, each behind a code no
  older than 15 minutes, a reason and a confirmation, calling the same function as the CLI.
  `operator:*`, `mfa:reset` and immediate account deletion stay CLI-only.
- Money and abuse CLI commands ask for the acting operator's TOTP code.
- The client draws the enrolment QR from `otpauth://`; TOTP letters, cleanup and metrics are
  completed.

**Consequences.**
- Every operator action records its channel (`console`/`cli`) and second factor.
- Running money commands from scripts needs `--code`; on a stand the check can be switched off.

## ADR-263: Pulse keeps events for 400 days; the EU installation is the only collector

Date: 2026-11-23. Spec: `spec/pulse.md` §4–§5. Amends ADR-258 where noted.

**Context.** While implementing the aggregates and the zone exchange, five answers were
needed that ADR-258 left to the specification or to the operator. The metrics database holds
raw events next to the aggregates; the exchange suppresses small cells on export; only one
installation may initiate it; the money tile must be a snapshot; and the operator needs the
commands in the same place as the others.

**Decision.**
- `metrics_events` is kept for 400 days and pruned weekly by the aggregator.
  `metrics_daily` keeps the 730-day window of §4.5. A recompute older than the event
  retention is refused by the data, not by a flag.
- Export suppresses a cell below five in every externally observable split: `source`,
  `template`, `feature`, `skill`. The list is a closed constant with a test; the
  installation still sees its own true numbers.
- Only the EU installation initiates the exchange (`REMO_PULSE_PEERS` there). The Russian
  installation answers `/operator/pulse/export` and never makes an outbound call; its Pulse
  shows one zone with the reason.
- The MRR tile is the money snapshot at the end of the last full UTC day. The panel never
  asks billing for a live number.
- `pulse:recompute`, `pulse:peer:list` and `pulse:peer:revoke` join the operator commands and
  `docs/operations/cloud.md`. `pulse:peer:revoke` takes a reason and `--as` like every other
  command that changes rights.
- A tile whose latest contributing row has `basis = 'rebuilt'` carries a small estimate
  badge; there is no separate screen for rebuilt data.
- Invitation counts are read from the product's `invitations` rows (created and accepted
  dates only), because the stage-1 `invitation.accepted` event does not exist yet and a
  permanent zero would be a lie.
- A money snapshot row is never deleted by the stale-row cleanup: history is not rewritten
  backwards either.

**Consequences.**
- The exchange survives an outage of up to 72 hours visibly, not by inventing zeros.
- A `metrics_daily` row older than the 400-day event stream cannot be recomputed from
  events; the aggregate remains the record.
- The per-limit breakdown of `limit.hit` waits for an allowed `limit` dimension; §4.1's
  closed list and §1.3 disagree, and the check constraint is the narrower rule.

## ADR-264: Cookie settings state the categories and fold the register

Date: 2026-11-23. Spec: `spec/cookies.md` §6.2–§6.3. Amends ADR-255 where noted.

**Context.** The cookie settings screen printed every record of the registry: two fixed
categories and twenty storage keys, names, purposes and lifetimes. In this release nothing
is optional — the registry has no `analytics` or `marketing` record and `preferences` is
necessary by decision — so the screen had no switch at all, yet demanded reading a wall of
text. A person who opens "Cookie settings" and finds no choice and no summary treats the
whole consent surface as noise, and a legal list they cannot act on is worse than a short
statement with the full table one link away.

**Decision.**
- The screen keeps one row per category. A locked row says its name, its one-sentence
  purpose and "Always on"; it has no input, because a disabled checkbox is still a switch
  that pretends it could move.
- Each category's records live in a native `<details>`: the row shows how many records it
  covers, and the list unfolds on request. The full table stays on `/legal/cookies`, built
  from the same registry.
- When the registry has no optional category, the screen says so in one sentence: this
  build uses no analytics and no marketing, so there is nothing to choose, and there is no
  "Save" button.
- No empty switch is added for a category the product does not use: a toggle that changes
  nothing is a false choice, and `POST /consent` would have nothing to record.

**Consequences.**
- The register remains the single description of browser storage; nothing is hidden from
  the policy page, only folded on the settings screen.
- A future optional category appears as a real checkbox with its records folded beneath it,
  so the layout does not have to change when analytics or marketing is added.
- The screen is shorter than one viewport in both languages, which the end-to-end scenario
  checks together with "the register is folded until opened".

## ADR-265: Remuka's character — voice, paper-and-ink chrome, physical motion

Date: 2026-11-23. Spec: `spec/character.md`. Mockups approved by the owner: canvas
«Ремука — лендинг и продукт» (https://claude.ai/artifact/QzwXA5ViAxFMjiQeZKbxWR).

**Context.** Remuka is for ordinary people, not only for facilitators. "Traces and Fields"
(ADR-181…188) made the product correct but impersonal: chrome without colour or shadow, an ink
primary button, initials instead of names, cursors that jump between network updates. The
landing page, built with warm paper, ink outlines, hard offset shadows, named cursors that move
like hands and copy that talks like a colleague, is what early users responded to.

**Decision.**
- The landing page's language becomes the product's. Kept from ADR-181: authorship is visible,
  circle = person and square = agent, differences by form, consequences before action, content
  louder than chrome. Replaced: rule E2 (silent chrome) by a volume table — 10 landing, 8 entry
  screens and dialogs, 6 room chrome, 4 operator/legal/security.
- Visual tokens: paper `#fbf3df`, ink `#1e2136`, 1.5 px ink outlines, hard ink shadows without
  blur, one coral (`#ff8a57`) primary button per screen, a marker stroke under one word of one
  heading, sticker paper with a deterministic tilt, agent in dashed violet.
- Voice: ten rules (colleague not system, action first, people and life, outcome not process,
  consequences in words, cause + way out without blame, agent proposes and people decide,
  short verbs, living numbers, one smile per screen where nothing hurts), a banned-words list
  and a glossary for RU and EN.
- Motion is physical: remote cursors follow a damped spring (k = 125, c = 23, chosen by the
  owner: just above critical damping, so they ease in and out without overshoot) towards
  their position 100 ms in the past; idle cursors fade; stickers
  lift, settle and pop; every motion honours `prefers-reduced-motion` and a "calm animations"
  setting.

**Consequences.**
- `@remo/ui` gains a semantic layer of character tokens; existing tokens are remapped, not
  removed. `docs/design/DESIGN.md` and the REMO 2.0 design system become «Ремука 3.0».
- Remote cursors show names and colour fills; `@remo/canvas` computes cursor and sticker
  physics in its frame loop, with a performance budget of 30 cursors and 500 stickers at 60 fps.
- All UI strings and letters get a voice pass; `brand:check` learns the banned-words list.
- The dark theme needs its own version of "cardboard" before it adopts the new look.
- **Amendment (2026-11-23): "a tidy desk".** Character needs room, so noise is hidden by rule:
  one main task per screen; permanent places only for what most sessions use (decided by
  Pulse data); buttons grouped by intent (Invite, Run the session, Agent, room menu, account
  menu); tools in the context of a selection; states only when abnormal; limits — at most 8
  items in the room header, 7 tools plus "more", 12 chrome controls on the working room
  screen; one-time hints; chrome fades while drawing; progressive disclosure in dialogs;
  nothing is lost — every hidden item is in a menu and in the command search (⌘K). Every
  screen gets a mockup checked against these rules before it is rebuilt (`spec/character.md`
  §3.6, §6a).
- **Amendment (2026-11-23): icons are the same ink.** One family (`@remo/ui`), line weight 2.25
  on the 24 grid and 1.75 on the 16 grid so icons match the 1.5 px outlines; ink by default,
  colour only for meaning (agent, done, danger, a person); chosen state as a marker chip
  (`accent-chosen`) with an ink outline instead of a recoloured icon; illustrations built from
  the logo shapes are a separate tier for empty states and onboarding (`spec/character.md` §3.7).

## ADR-266: A tidy desk — command registry, eight-item room header, quiet chrome

Date: 2026-11-23. Spec: `spec/tidy-desk.md`. Principle: ADR-265 amendment "a tidy desk".

**Context.** The character of ADR-265 needs room, but the room header has 16 controls, the
save state is always on screen, zero counters are shown, several side panels can be open, and
there is no way to find an action that is not on screen. Hiding controls without a way to find
them, and without data on what people use, would trade noise for confusion.

**Decision.**
- One **command registry** — the existing object command list (`apps/web/src/commands.ts`,
  ADR-050), extended with chrome commands and a `palette` surface — is the only list of actions; the intent menus (Run the session, Agent, room menu, account menu) are built from it,
  and a **command search** (⌘K / Ctrl K) searches it by title and RU/EN synonyms, shows
  unavailable commands with a reason, and offers "ask the agent" as the last line.
- The room header has **eight** items: logo, room title menu, people, Run, Agent, comments,
  Invite (the primary button), account. Everything else becomes a registry command in a menu.
- Status only when abnormal: no save indicator while saved; "Saving…" after 2 s; offline and
  stopped input at once. Zero counters are hidden; viewers fold into the people group.
  Once the room has synchronized, an interrupted connection keeps its offline notice through
  retries until synchronization resumes. The first connection still starts in `connecting`.
- One side panel at a time; hints until the action is learned (`useOnceHint`); chrome fades to
  35 % and ignores the pointer during canvas gestures; "calm animations" is an account setting.
- A `chrome.used` event (first use per organisation per day) and a Pulse section show what is
  used, so placement is decided on data, quarterly, by the owner.

**Consequences.**
- Menus and search cannot drift: a menu item without a registry id fails a test.
- E2e scenarios stop relying on the visible "saved" text and read `data-state`.
- Dialogs gain `Disclosure` and `DangerZone` from `@remo/ui` when rebuilt from mockups.
- Moving a control between "visible" and "in a menu" is a recorded decision, not a style edit.

**Amendment (2026-11-24, owner's decision): session chips are states.** The timer and vote live
in "Facilitate". A running timer shows a "04:12" chip and an open vote a "22 votes" chip next to
it; each appears on start, disappears on finish, is not one of the eight header items and opens
"Facilitate" at its section. The layout reference is the play prototype, not the artboard PNG. The
title menu loses "Version history": the product has no such feature.

## ADR-267: Canvas objects and the context menu get the character

Date: 2026-11-23. Spec: `spec/canvas-character.md`. Extends ADR-265; amends ADR-182, ADR-234 and ADR-245.

**Context.** After ADR-265 the chrome is "cardboard", but the canvas content is still muted:
ADR-182 paper tones, thin grey frame outlines, an outline-less connector label, and a plain
context menu. The approved room mockup shows brighter paper, ink outlines and hard shadows.

**Decision.**
- Fill palette: row 100 becomes the mockups' sticker tones and row 300 the landing page's
  colours (the pre-ADR-182 bright row); the default sticky is yellow 100 `#f4e0a8`. Stored
  colours are never rewritten (ADR-127): ADR-182 values join the "previous" sets that the colour
  window recognises.
- Objects: shapes with a 2 px ink outline and radius 10; connectors with rounded ink heads and an
  outlined paper label; frames with an ink title tab that is also their handle; kanban cards,
  tables, timer, comment pins, vote counters and selection handles in ink-and-paper.
- A third elevation level, "Cardboard": a hard ink offset shadow without blur.
- Kanban as on the landing page: a card without a colour of its own is filled with its column's
  colour (to do — white, doing — yellow 300, done — green 300), computed from `column.accent`
  at paint time, so moving a card recolours it without writing to it; a chosen card colour
  wins; the board sits on a coloured ground and column headers read "Doing · 2/2".
- The context menu is built from the command list (ADR-050) with new `group`, `icon` and
  `menuTitle` fields: a title, groups (main, clipboard, arrange, danger last), icons, shortcuts,
  a colour grid submenu and a final "Find an action ⌘K".

**Consequences.**
- Rooms look different without any data migration; old colours stay recognisable.
- The elevation enum gains a value; old clients ignore an unknown level (ADR-245 reads unknown
  as none) — acceptable for one release.
- Visual baselines are re-recorded with this change.

**Amendment (2026-11-24): the card colour rule is total; it amends ADR-234.**
- `cardFillFor(accent)` in `@remo/model` maps any column accent to a card fill: look the hex up
  in every `TONE_LEVELS` row (100/300/600 and the recognised previous sets); grey, `TODO_ACCENT`,
  the new-column default `#9ca3af` and unknown hex give white paper; any other tone gives its
  row-300 colour. A row-600 column accent changes only the header colour.
- ADR-234's "a card is paper without colour" no longer holds for kanban cards; `cardTheme`
  stays unpainted (it was an outline colour).
- Cards still move by drag. The mockup's click-to-move is a demonstration only.
- Selection has no rotation handle: rotation was removed by ADR-209.

**Amendment (2026-11-24): "cardboard" is the third level (T4).**
- `ELEVATIONS` is `raised`, `cardboard`, `floating`, in ascending lift, and the shadow menu
  offers None, Raised, Cardboard, Floating. `WidgetStyle.elevation` gains `"cardboard"`;
  `sanitize` keeps it on a kanban, frame or shape, and `elevationOf` still reads an unknown
  level as none (ADR-245). No data migration: an object without the field stays flat.
- The cast is the object's own silhouette moved down and right by six board units, with no
  blur, in `canvas-object-ink`; it follows zoom like the card's hard shadow (ADR-267 §2.1)
  and is clipped outside the outline, so a frame's translucent body is not darkened.
- The screen, the presentation view and PNG/PDF export paint it with the same `castElevation`,
  so the stored level survives a reload, reaches the other participant over Yjs, and lands in
  the picture without a second painter.
- Until the dark theme gets its own cardboard (ADR-265, stage 6), the level is painted as
  Floating in the dark theme: the token colour would be invisible ink on the dark board. The
  stored level is not rewritten, so switching back restores the hard shadow.
- Visual baselines with an elevated object are re-recorded with this change.

## ADR-268: Living words — sticky series, rotating hints, team news

Date: 2026-11-24. Spec: `spec/living-words.md`. Extends ADR-265 (voice) and ADR-266 (hints).

**Context.** The owner wants placing many notes to be fast, hints that do not go stale, and the
home page to tell what is happening in the team, as the approved mockups do ("Ilya is already
in the retro, and the agent sorted yesterday's notes").

**Decision.**
- Sticky series: holding a creation tool's key keeps the tool for every click; a double click
  on the tool locks it until Esc. Each placed note is in edit mode; a click on empty space ends
  the edit and places the next. One mechanism for sticky, shape and text.
- Hints carry 2–3 variants (action, benefit, together) and rotate by visit, stable within a
  visit; the learned-hint rules of ADR-266 still apply.
- Team news: the sync service returns up to three items from data it already has — people in a
  room now, unread mentions and replies, agent proposals awaiting a decision, people who joined —
  filtered by room access, scored by type, freshness and involvement, at most one per room. The
  client words them from i18n keys, with the phrasing stable for a day.

**Consequences.**
- No new tables in version 1; "what changed since your last visit" needs room-visit data and a
  separate decision.
- News never quotes room content: titles and names only.
- A `news.clicked` metric shows which kinds of news people act on.

## ADR-269: The hint catalog — operators edit the words, code keeps the rules

Date: 2026-11-24. Spec: `spec/hint-catalog.md`. Extends ADR-268 and ADR-266; console per ADR-262.

**Context.** The owner wants smart, rotating hints throughout the product, and their wording to
be changeable by staff without a release. Wording that cannot be improved until the next
version goes stale; but where and when a hint appears is product behaviour that needs tests.

**Decision.**
- Hint **slots** live in code (`apps/web/src/hints.ts`): place, trigger, audience, allowed
  intents, fields, length limits, placeholders, and default texts. No slot exists in money,
  deletion, security, legal or error surfaces.
- Hint **texts** live per installation in `hint_texts`, versioned, draft or published; the client
  loads published texts once per visit and falls back to the slot defaults. Hint texts leave
  `i18n` for slot defaults, so there is one place for them.
- Operators edit texts in a "Words" section of the console with server-side validation (length,
  placeholders, plain text only, banned words and emoji), a live preview, a fresh TOTP code,
  a reason, audit, and one-click rollback. News templates (ADR-268) use the same catalog.
- `hint.shown` / `hint.acted` per slot and variant, aggregated per day, show which wording works.

**Consequences.**
- Staff can fix a confusing hint the same day; behaviour changes still go through code.
- Button labels, errors, letters and legal texts stay in `i18n` and versions.
- A new table and a console section; an empty catalog means the product looks as it does today.

## ADR-270: Account screens of wave 2 — system theme, sign out elsewhere, what changed

Date: 2026-11-24. Approved by the owner. Mockups: `#artboard-App-Account`. Task T15.

**Context.** The wave 2 mockups show three small things the product does not have.

**Decision.**
- **Theme "As in the system".** `users.theme` accepts `system` besides `light` and `dark`; the
  client follows `prefers-color-scheme` and its changes while the page is open. `null` keeps
  meaning "not chosen" and behaves as **`light`** — light is the default; the system theme is
  only what a person chooses (owner's decision, 2026-11-24).
- **Sign out on other devices.** `DELETE /auth/sessions?others=1` revokes every session of the
  account except the current one, with one audit row (`auth.sessions_revoked`, count) and the
  existing "new sign-in / password changed" letters unchanged. The per-session revoke stays.
- **What changed.** A published legal version may carry `changes: { ru?, en? }` — 1–3 short
  sentences in `content/legal/index.json` (ADR-256). The re-accept window and the `legal_update`
  letter show it above the links; `legal:check` requires it for every published version after
  the first and freezes it with the version's hash.

**Consequences.**
- No new tables; one new value, one route variant, one registry field.
- A lawyer writes the "what changed" lines together with the new version.

## ADR-271: Shapes are switched, drawn by dragging and rotated like in common whiteboards

**Status:** accepted (2026-11-24, owner: A — yes, B — yes). Spec: `spec/canvas-character.md` §2.2.
Amends ADR-119 (creation) and supersedes the rotation part of ADR-209.

**Context.** The model has five shape kinds, but the rail creates three and nothing in the UI
changes `shapeKind`, so the reference mockup's rounded "Request" box and triangle cannot be made
by hand. Common whiteboards (Excalidraw, Miro) let you draw a shape to size, switch its kind and
corners, and rotate it.

**Decision.**
- The rail flyout shows all five kinds.
- The shape selection bar gets "Kind ▾" (five silhouettes) and "Sharp / Rounded"; switching keeps
  text, colours, size and connectors, which re-attach to the new outline. Undo is one step.
  No new field: rounded is `round_rectangle`.
- **Draw by dragging.** After choosing a shape tool (rail or key R/O), a drag on the canvas
  draws the shape to size (Shift — square/circle, Alt — from the centre) and the rail returns
  to Select; a click without a drag, or a second press of the key, still creates the default
  shape at once (ADR-119). Esc cancels the armed tool. Double-clicking a tool keeps it armed
  for a series (the same rule as the sticky series, ADR-268).
- **Rotation returns** as `Widget.rotation` (degrees, default 0) for shapes, stickies, text,
  images and frames; not for kanban, tables and connectors in this step. It is honoured by
  hit-testing, the selection box and a round rotation handle, text (rotates with the object),
  connector anchors on the rotated outline, presentation and PNG/PDF export. Shift snaps to 15°.
  The agent projection writes the real value into the existing `widgets.rotation` column.
  The existing sticky tilt (ADR-265) is decoration and stays separate from `rotation`.

**Consequences.** Two tasks: T17 (kinds, switching, draw-by-drag, M) and T18 (rotation, L).
Old clients ignore `rotation` and show such objects unrotated — acceptable for one release and
written in the changelog. Rotated connector labels (ADR-213) stay out of scope.

## ADR-272: One brand mark everywhere — the landing page's coloured mark

**Status:** accepted (2026-11-24, owner). Spec: `spec/character.md` §3.8. Amends ADR-254 §6
(what the old `/remo-logo.svg` path serves).

**Context.** The landing page shows the mark in colour: a coral circle `#ff8a57`, a blue rounded
square `#78b4ff` and an ink smile. The product shows a different one: the app header,
help and favicon use a single-colour `#1E2A44` mark (`apps/web/public/remuka-mark.svg`), the home
screen still loads the old `/remo-logo.svg`, and the root `remo-logo.svg`, which the guide, the
documentation and the legal site copy, is an Inkscape edit with yellow, red and grey shapes. Four
files, three pictures.

**Decision.**
- One source: `docs/design/brand/remuka-mark.svg` (light: graphite smile `#3f4256`, owner's
  choice — softer than ink, 8.9:1 on paper) and `remuka-mark-dark.svg` (the smile becomes paper
  `#fbf3df`; circle and square keep their colours). The landing page takes the graphite smile too. Geometry is the existing 200×200
  grid; nothing else changes.
- In the app the mark is one `BrandMark` component in `@remo/ui` that inlines the SVG and takes
  the smile colour from a token (`brand-mark-ink`: light graphite `#3f4256`, dark paper `#fbf3df`), so no CSS
  filter inverts it. Every place that shows the mark uses it; the wordmark "Ремука"/"Remuka" next
  to it is Golos Text 800, letter-spacing −0.02em, as on the landing page.
- Generated sites (guide, docs, legal) and the favicon read the source file through their build
  scripts; `apps/web/public/remuka-mark.svg` and `/remo-logo.svg` are copies made by a build step,
  not hand-kept files. The old `/remo-logo.svg` path stays for twelve months (ADR-254) but serves
  the new mark.
- `brand:check` fails when a served or generated mark differs from the source, or when an SVG
  in the repo carries `#1E2A44` mark geometry or Inkscape metadata.
- Letters stay text-only (`mail-templates` has no images by design); not changed here.

**Consequences.** One picture of the brand in every surface; baselines with the header, help, home
and site headers are re-recorded. Task T19 in `spec/dev-plan-character.md`.

## ADR-273: Ink knows its paper — derived colours come from the surface under them

**Status:** accepted (2026-11-24). Spec: `spec/ink-on-ground.md`. Amends ADR-120 (no default
text colour is stored), ADR-182 and ADR-267 (content fills stay theme-independent; their ink
does not), ADR-049 (a kind declares its ground and part roles).

**Context.** In the dark theme a free text kept its stored grey-600 and vanished on the dark
canvas, while kanban headers and lane titles took the theme's light text and vanished on the
kanban's light-green ground, and grid lines turned heavy and dark. Text and line colours come
from two unrelated sources — the theme palette (about 43 call sites in `packages/canvas` and
`painters.ts`) and the document — while the surface under them comes from the document. Only
stickies and cards use `inkFor(fill)`.

**Decision.**
- Colours fall into chrome (theme tokens), the canvas ground (theme), content fills (document,
  theme-independent) and derived ink (text, counters, lines, icons, "+", placeholders, caret).
- Derived ink is `ink(groundOf(target), role)` in `@remo/model`: `groundOf` resolves own fill →
  container fill (kanban, table, frame body, mixed by alpha) → canvas ground; `ink` picks from two
  fixed ladders (ink/graphite on light, paper on dark) by role thresholds: text and muted ≥ 4.5:1,
  icon ≥ 3:1, line 1.25–1.6:1, strong line ≥ 3:1; dark ink wins a tie.
- New objects store no text or line colour ("Auto"). Stored text equal to the former default
  (`GREY[600]`, `#1a1a1a`) reads as Auto, like ADR-186. A person's explicit colour is kept; below
  2:1 against its ground it gets a 1.5 px halo in the ground's ink, and the colour window warns.
- DOM layers, export, presentation and thumbnails use the same two functions (`--ink` inline).
- `CanvasPalette` loses its text and border fields for content, so a painter cannot reach theme
  ink; a matrix test (every part × every palette fill × both themes × role) and `ui:check` keep it
  that way, and dark-theme baselines cover kanban, table, frame, text and stickies.

**Consequences.** Switching theme recolours only chrome and the canvas ground; everything else
follows. The dark-theme wave of mockups (wave 8) starts after this. Task T20.

## ADR-274: Wave 3 screens — a short account menu, new room, facilitation panel, export

**Status:** accepted (2026-11-24). Mockups: canvas page "Продукт", wave 3 (`App-AccountMenu`,
`App-NewRoom`, `App-Facilitate`, `App-Export`). Amends ADR-266 §2 (item 8) and ADR-270.

**Decision.**
- **Account menu** has a person card (link to account settings), "All rooms", "Organisation and
  people", inline segmented controls for theme (light / dark / as in system) and language, the
  "Calm animations" switch, help and shortcuts, documentation, "Contact support", "Sign out" and
  the version line. The name and handle form, active sessions, security, documents, cookies and
  account deletion move to the account settings sections (wave 2 mockup). No item is removed.
- **Step-up** (ADR-260): six digit cells accepting a pasted code, a link to the recovery code, an
  error that says what to do; one shake, none with calm animations.
- **New room**: name, four existing templates as picture cards, "Empty / With example" only for
  the roadmap (as now), organisation and team folded under "Where: org · team — change".
- **Facilitate**: one menu, one side panel with tabs Timer / Vote / Follow / Show; header chips
  per ADR-266 amendment; follow invitation as a toast; presenter bar at the bottom while showing.
- **Export**: format first (PNG / PDF / Backup), then scope only for pictures; restore from backup
  folded under a disclosure in a danger frame.
- Nothing here adds a capability: every control maps to an existing command or field.

**Consequences.** Task T21. Baselines for these surfaces are re-recorded.

## ADR-275: Wave 4 screens — organisation page, plan and payment, limits, all rooms

**Status:** accepted (2026-11-24). Mockups: canvas page "Продукт", wave 4 (`App-Org`,
`App-Billing`, `App-Limits`, `App-AllRooms`). Builds on `spec/billing.md`, ADR-246, ADR-256.

**Decision.**
- **Organisation** becomes a page with tabs People / Teams / Journal / Plan and payment instead of
  a dialog. A seat meter sits in the header ("Seats 4 of 5"; guests and viewers take no seat). A
  person's rights and dangerous actions live in their "⋯" menu; removal keeps today's checks
  (rooms still owned, last administrator). An invitation shows the one-time 30-day link to copy.
- **Plan and payment**: current plan card with status chip and usage meters (seats, active rooms,
  agent tasks), main action, cancel with a plain consequence; chooser with period, currency,
  three paid plans, promo code under a disclosure, payment method, offer consent and one pay
  button that names the sum; invoices table. Status banners for past due, over limit and
  suspended say what happens to data and the one thing to do. Card data never reaches Remuka.
- **Limits**: a limit dialog names the limit and the count, says nothing is deleted, and gives an
  administrator "See plans" and a member the name of who to ask; a paid feature stays visible
  with the plan's badge instead of disappearing; the active-rooms chooser counts "N of max" and
  blocks saving above the limit; a frozen room carries the server's text and "Make active".
- **All rooms**: search, sort, pages and a Trash tab; restoring above the room limit explains
  why it cannot.
- Prices in mockups are the landing page's preliminary ones; the product shows the server's
  (`billing:prices`). Nothing here adds a capability.

**Consequences.** Task T22. `OrganisationDialog` becomes a routed page; deep links to its tabs.

## ADR-276: Wave 5 screens — the agent in a room, AI in the organisation, images, storage, apps

**Status:** accepted (2026-11-24). Mockups: canvas page "Продукт", wave 5 (`App-Agent`,
`App-AgentsAdmin`, `App-Images`). Builds on ADR-066, ADR-142, ADR-265 (violet belongs to the agent).

**Decision.**
- **Violet means "the agent's, not accepted yet".** Agent work in a room — a room-agent draft frame
  or a plan preview — is drawn with a dashed `agent` outline and a translucent violet fill; once
  accepted it becomes ordinary paper and ink. The two code paths (room-agent draft, agent plan)
  keep their mechanics; they share this look.
- **Room agent panel**: one side panel with the request, skill chips, "What goes to the model"
  under a disclosure, the task limit, one "Create draft" button and a line on what the agent cannot
  do; running state with "Stop"; plan state with counts, warnings by severity (a critical one
  blocks Apply), objects under a disclosure, "Apply" / "Reject" and "Clarify"; applied state with
  "one ⌘Z removes it"; errors say what stopped and what to change. Past requests are listed below.
- **AI in the organisation** is a tab of the organisation page (ADR-275): the organisation switch,
  agents with one-time key reveal, the skills library with risk chips; AI keys with the safety
  note, the key policy, organisation and personal keys (fingerprint only), and the add-key form
  (Base URL only for a custom gateway); the evidence log with chain status and filters.
- **Images**: drop overlay that counts what can be added, upload progress and errors with a way
  out, the image bar (Description, Replace, Open, More), the description window with a counter,
  the viewer; images on the canvas are unchanged (ADR-267).
- **Storage**: used of limit, rooms that take the most, the 30-day release note, the quota state.
- **Apps panel**: schema-driven apps as cards, the empty state names who installs them.
- Providers, models, skill rights and limits come from the server; mockup values are examples.

**Consequences.** Task T23.

## ADR-277: Wave 6 screens — kanban menus and fields, card filter, sections and tables, tidy, tags

**Status:** accepted (2026-11-24). Mockups: canvas page "Продукт", wave 6 (`App-Kanban`,
`App-Table`, `App-Tidy`). Builds on ADR-106, ADR-112, ADR-196, ADR-198, ADR-219, ADR-267.

**Decision.**
- **Kanban**: the column header is the button to its menu ("Name · N/WIP ▾" with a colour swatch).
  The column menu holds rename, the colour grid (changes the column and its cards, ADR-267), the
  WIP limit with "a warning, not a ban", add right, move, delete. The WIP limit moves from the
  inspector into this menu (one place). Card fields — status chip, assignee, start, due (overdue
  in danger ink), tags and "Card colour: like the column / own" — open in the side panel.
- **Card filter** stays a selection (ADR-112): assignee and due, "Select cards", "Found: N"; the
  board is never hidden.
- **Sections and tables**: the section bar switches Free / Table and adds axes; an axis header is
  the button to its menu (rename, insert, move, duplicate, vertical header, delete…). Deleting an
  axis with objects asks where they go (move left / right / delete with N); the button names the
  choice. Switching to Table asks "How to lay out the material?" with a dashed preview. A cell
  range bar offers merge and "Move to cell…".
- **Tidy** shows a dashed preview of target blocks before applying, the counts, block labels and
  warnings (locked objects stay); the applied toast offers undo. The agent requirement stays.
- **Tags**: the room's tags with colour, count, "Select (N)" and "⋯" (rename, colour, delete with
  the plain consequence).
- Nothing here adds a capability.

**Consequences.** Task T24. The inspector loses its WIP field.

## ADR-278: Wave 7 screens — cookies, access and connection states, help and documents, mail, operator

**Status:** accepted (2026-11-24). Mockups: canvas page "Продукт", wave 7 (`App-Consent`,
`App-States`, `App-HelpDocs`, `App-Mail`, `App-Operator`). Builds on `spec/cookies.md`, ADR-246,
ADR-256, ADR-259, ADR-262, ADR-270.

**Decision.**
- **Cookies**: RU — a notice with "Got it"; EU — a banner where "Reject all" and "Accept all" have
  the same look and weight, "Customize" beside them; settings list categories in plain words,
  "Always on" for necessary, switches for the rest, the GPC note; the policy page shows the
  storage registry table and edition.
- **Closed doors** share one template: what happened, why, one main action, an optional secondary
  link; a face from the logo shapes. Covers no access, sign in to open, link inactive, link
  expired, password, hidden by the operator (with the operator's reason), unclaimed room.
- **Connection** has one chip scale in the room header (connecting, saved, saving, offline · N,
  input paused, read only, moving) and a banner for states that need action (offline, queue full,
  session ended, access changed, room full, address moved).
- **Help** has search, four topic types as cards, articles with the translation note and related
  topics. **Documents** show each document's state, edition, "what changed" and Accept / Withdraw.
- **Mail**: one template — paper background, white card with a 2 px ink border, the mark built
  from two coloured blocks and the word (still no images), one coral button, the signature; the
  text version carries the same words in the same order.
- **Operator console** keeps the character but denser (14 px); every action asks for a reason and
  a second-factor code and lands in the journal; no "god mode".
- A generic app 404 and server-error page do not exist and are not drawn (backlog 7.1).

**Consequences.** Task T25.

## ADR-279: A kanban has a name plate, and its cards stand on a hard shadow

Date: 2026-11-23. Amends ADR-267 (`spec/canvas-character.md` §2.1). Owner's decisions while
building T2. No new fields, no migration.

**Context.** The approved room mockup shows the kanban as an object with its own identity:
a dark plate above its left corner reading "Sprint 15 · kanban". ADR-267 gave the board a
coloured ground and painted cards but said nothing about a plate, and `spec/canvas-character.md`
§2.1 says a card has "no hard shadow". The owner asked for the card as it is in the mockup:
a 2 px ink outline, radius 10, a hard shadow, and the column's fill.

**Decision.**
- A kanban paints a **title plate** above its top-left corner: ink `canvas-object-ink`, white
  `canvas-object-ink-text`, radius 8, 24 board units tall, overlapping the board's edge by
  2 units so it never covers a column title and stays inside the export's 24-unit padding.
  The text is the object's own `title` plus the word for the type (`canvas.kanban`), e.g.
  "Sprint 15 · Kanban"; without a title the plate says only the type. The plate is painted
  for the screen and the export by the same painter. It is not a handle in this task: a
  frame's label becomes one in T3.
- **A card casts a hard shadow**, not a soft one: the same silhouette offset 3 board units
  in ink, no blur, in both themes until the dark theme gets its own cardboard (ADR-265
  stage 6). The card keeps its 2 px ink outline and radius 10; the outline and the shadow
  are canvas content and are not recoloured by the theme.
- **§2.1's "no hard shadow" is superseded.** A card being dragged keeps its deeper soft
  shadow (the overlay) on top of the hard cast.

**Consequences.**
- Rooms show the board's name without opening a panel. Renaming is not in this task; when a
  menu command exists it writes the same `title` field the frame's label uses (T3).
- A nameless board says what it is; nothing invents a "Sprint 15".
- Cards look the same in light and dark until the dark-cardboard task; their own colour
  still wins over the column's and is written only when a person chooses one.

## ADR-280: A stand shows its test price list and pays through a test connection

Date: 2026-11-24. Amends ADR-247 (`spec/billing.md` §2.1.1) and ADR-248
(`spec/payment-providers.md` §2.1, §3.3). Builds on ADR-261 (`spec/stage.md` §5). No new
flag, no schema change.

**Context.** A test stand repeats a cloud installation, so it must be able to sell the paid
plans it demonstrates. Two rules made that impossible. The public catalogue asked the store
for live method groups only, and checkout read `billing_accounts.test_mode`, a column no
stand paths ever set. Meanwhile `REMO_STAGE=1` refuses live connections, so a stand could
create only test connections and then show no paid plan at all — the showcase was empty by
construction. The production rule "a test connection never appears as a way to pay real
money" is right and stays; what was missing is the one installation where real money is not
involved.

**Decision.**
- `REMO_STAGE=1` is the only switch, and `isStage` in `apps/sync/stage.mjs` remains its only
  reader. There is no billing flag and no `billing_accounts` column for this.
- On a stand the catalogue adds the test groups to the live ones per currency:
  `methodGroupsFor({ currency, testMode: true })` after `testMode: false`, duplicates
  dropped, live order kept. Production still performs only the live read and its answer is
  unchanged byte for byte.
- On a stand checkout routes with `testMode: isStage(env) || Boolean(account.test_mode)`, so
  an organisation whose account was never marked as a test payer still pays into the test
  connection. `account.test_mode` keeps its meaning on production.
- A currency served only by live connections is not broken on a stand: the test union is
  empty and the live groups stay as they are. The existing refusal of a live route at
  payment time (`STAGE_LIVE_PAYMENT_REFUSED`, audit `billing.live_refused_on_stage`) stays.

**Consequences.**
- A stand shows paid plans as soon as a complete price list and one active test connection
  exist, and a checkout there produces a real invoice and a pending payment through that
  test connection.
- Production behaviour is untouched: an `active` test connection is still absent from the
  catalogue and is never selected by a checkout.
- The operator guide must say that the stand is the exception to "live only"; the sentence
  is corrected in the page that owns it, not in this record.
- Tests: `payment-providers.test.mjs` covers the catalogue's two answers, and
  `billing-checkout.db.test.mjs` covers the chosen connection id on both installations.

## ADR-281: The Black chip is true black, because the old near-black is Auto

**Status:** accepted (2026-11-24). Amends ADR-140 (the named values) and ADR-127's value
list. Spec: `spec/ink-on-ground.md` §2.3. Found while building T20.

**Context.** ADR-273 makes a stored ink equal to the old automatic default read as Auto:
`GREY[600]` (#58534e), `#1a1a1a`, `#1e2136`, `#595959`. ADR-140's Black chip stores
`#1a1a1a` — the value the old `BOARD_COLORS` palette called Black and the value
`readableInk` wrote as an automatic near-black. The two rules collide: choosing **Black**
on a text would store a value the painter reads as Auto, so in the dark theme it would
paint paper instead of black, and the "hard to read" warning could never appear for an
explicit black — the very case `spec/ink-on-ground.md` §2.3 names.

**Decision.**
- `NAMED_COLORS.black` is `#000000`. The chip writes a colour Auto never produces, so a
  person's black is explicit in both themes and gets its halo and its warning.
- `#1a1a1a` stays in the Auto list; a board already carrying it keeps painting its shade
  on a light fill (Auto resolves to ink, #1e2136) and reads on a dark one. No value is
  rewritten (ADR-127).
- The colour window names `#000000` **Black**; an old `#1a1a1a` is shown and named as
  Auto, exactly as it paints.
- `color.000000` is the i18n key; `color.1a1a1a` remains so an old custom value still has
  a word.

**Consequences.**
- A new Black fill is two levels darker than before; every existing board is unchanged.
- ADR-140's sentence "Black is `#1a1a1a`, the old palette's value" is superseded for what
  the chip writes; the old value is still recognised on read.
- `namedColors.test.ts` pins both facts: the chip is `#000000`, and that value is not a
  grid entry.
- T20's acceptance "an explicit black in the dark theme has a halo and the window warns"
  is reachable from the interface, not only from a hand-written document.

## ADR-282: The dark theme is a night desk — brand entities keep their colours

**Status:** accepted (2026-11-24). Spec: `spec/dark-theme.md`. Mockups: wave 8 (`App-Dark-Room`,
`App-Dark-Screens`). Builds on ADR-265, ADR-270, ADR-272, ADR-273 (T20 closed). Amends the dark
values in `tokens.json`.

**Context.** The dark theme switched the character off: the call to action turned near-white,
the chosen marker grey, the agent's violet near-white, hard shadows none, and the selected button
would put light text on a yellow marker once the marker is restored.

**Decision.**
- Night instead of paper: canvas `#1e2136`, chrome in dark cardboard (`#23263b` / `#2c2f45`,
  dialogs `#262a40`); what is outlined with ink by day is outlined with muted paper `#d9d2c0` at
  night; hard shadows become near-black `#06070d` with the same offsets.
- Brand entities never change colour by theme: coral `#ff8a57` is the main action, yellow
  `#f2b94a` is the chosen state, violet is the agent (`#c69bff` line, `#dcc2ff` text,
  16 % fill at night), presence colours stay. The theme changes only ground, text and outlines.
- Text on a coloured fill is always ink `#1e2136`; a new `text-on-chosen` token fixes the selected
  button. `ui:check` forbids `text-primary` on `accent-cta`, `accent-chosen` and `agent`.
- Canvas content is not recoloured; its ink follows its ground (ADR-273). The logo smile is paper.
- Contrast pairs for both themes are added to `tokens-lib.mjs`; dark baselines cover the main
  surfaces. Every artboard of waves 0–7 is translated by tokens, without separate mockups.

**Consequences.** Task T26. Dark-theme screenshots in reports become part of every later task.


## ADR-283: Rotation lives in one geometry function, and every reader calls it

**Status:** accepted (2026-11-24). Spec: `spec/canvas-character.md` §2, §2.2. Task T18.
Makes ADR-271's rotation paragraph buildable; keeps ADR-209 retired and ADR-213 (labels stay
horizontal) in force.

**Context.** ADR-271 brought `Widget.rotation` back and listed the places that must honour it;
ADR-209 had removed the field precisely because a value nothing reads is a promise the product
cannot keep. The risk now is the opposite one: painting a turned object while hit-testing,
selection handles, resize, connectors, culling, export and the projection each do their own
trigonometry, and a turn looks right until somebody clicks the empty corner of its bounding box.

**Decision.**
- `Widget.rotation` is degrees, absent = 0, normalised into (−180, 180]. It is honoured by a
  shape, a sticky note, free text, an image and a frame; a table section is a frame but stays
  straight, and kanban, cards, connectors and timers ignore the field on read.
- One geometry module, `@remo/model/src/rotation.ts`: normalisation, corners, the described
  rectangle, point-in-object, marquee overlap, right-angle magnet, 15° step, the shared centre
  and `turnedPlacements`. Hit-testing, marquee, the spatial index, culling, camera fit,
  export bounds, alignment and the rotation gesture read these functions; nothing recomputes a
  turned corner.
- **Anchors are local.** A connector resolves its side in the object's own axes
  (`facingSideOf`) and then puts the anchor on the painted outline (`widgetAnchor`), with the
  stub leaving along the painted normal. A line to a turned note therefore touches the contour
  at every angle and rebuilds from the gesture preview.
- **The selection frame turns with the object.** A single turned object gets its handles in its
  own axes; a block keeps the axis-aligned frame around its members. Turning a frame carries its
  contents by the same angle about the same centre, and resetting it puts them back (a frame is a
  container, ADR-110). The round handle is a 10 px
  circle with an ink edge on a 14 px stem above the top side. The top quiet "+" (ADR-195) steps
  24 px further out for a kind that turns, so its 44 px target no longer covers the handle, and
  the arrange bar leaves the same room above a multi-selection; all four ports remain. A resize of a turned object works
  in its own axes with the opposite local corner fixed; Shift keeps the proportion exactly as
  before. The common centre is the centre of the selection's painted boxes.
- **Modifiers.** Shift rounds the turn to 15°; without it a final angle within 3° of
  0/90/180/270 lands on it. `⌘⇧←`/`⌘⇧→` turn by 15°, and the command registry gains
  "Rotate 90°" and "Reset rotation" for the object menu and the future palette. One gesture is
  one document transaction and one undo step.
- **Server.** `board.item.create`/`update` accept `rotation`, normalise it and store it only on
  a kind that turns; `apps/sync/project.mjs` writes the real value into the existing
  `widgets.rotation` column, and the read API returns it. No schema change.
- **Compatibility.** The model reader keeps the field (it was the only entry in the removed-field
  list), and every command merges into the current record, so a patch to another field does not
  lose the angle. A pre-T18 browser build that rewrites the whole widget record from its own
  sanitised copy still drops the field; such a client paints the object unrotated, which ADR-271
  accepts for one release and the changelog states.
- **No motion.** The handle and the angle plate are painted, not animated; `data-motion="calm"`
  and reduced motion therefore have nothing to suppress. The plate names the angle with a real
  minus sign, and the cursor is the served circular-arrow asset.
- Connector labels stay horizontal (ADR-213): a label is a plate on the line, not a part of the
  object that turns.
- The `object.rotated` metric is defined by ADR-266 §9, but the client sender arrives with T11.
  No catalog row and no dead call is added here; the number can be counted once a sender exists.

**Consequences.** One angle, one answer for every reader. Unit tests pin normalisation, the
described rectangle, hit/marquee behaviour, connector anchors and the shared centre; the browser
scenario covers the handle, Shift, the keyboard, the editor, a second participant, export and the
old-document path; `ScalePerf` carries 500 turned objects in the same frame budget.

## ADR-284: The guide's address comes from the installation, not from the build

**Status:** accepted (2026-11-24). Spec: `spec/cloud-zones.md` §5, `spec/stage.md` §3,
`spec/rebrand.md` §5. Fixes the stage's «Отказ от ответственности» leading to the
production guide.

**Context.** The interface links into the product guide from two places — the account menu
(«Документация») and the checkout's «Оферта» next to the terms checkbox — and the in-app
help page «О Ремуке: версия и лицензия» does the same from its Markdown. Every one of them
built the address from `BRAND.domains.docs`, so every installation of one build pointed at
`docs.remuka.com`: a stand (`app.stage.remuka.ru`), whose own guide lives on
`docs.stage.remuka.ru`, sent its people to production, and a self-host sent them to
somebody else's documentation. `REMO_DOCS_ORIGIN` was already in `deploy/*.example` and in
the stand runbook, but nothing read it: the variable was documentation of an intention.

**Decision.**
- **One source.** `apps/sync/docs-origin.mjs` reads `REMO_DOCS_ORIGIN` once at start;
  `GET /api/config` publishes it as `docs: { origin: string | null }`. The field is always
  present — `null` means this installation has no guide — in the same way `compliance` and
  `legal` are always present (ADR-255 §3, ADR-256 §4).
- **Validation.** The value must be an absolute `https` origin with no path, query,
  fragment, credentials or trailing `/` (the trailing `/` is accepted and normalised). Only
  an origin is accepted because the client appends a guide path; a path would silently
  become `/guide/guide/...`. A malformed value **stops the start**, like a mistyped
  `REMO_COMPLIANCE_ZONE` and unlike an optional link: a silent `null` would also be the
  legitimate self-host default, so a typo would look exactly like a deliberate choice and
  remove every guide link without a trace.
- **Defaults by zone.** Unset `REMO_DOCS_ORIGIN`: `eu` → `https://docs.remuka.com`,
  `ru` → `https://docs.remuka.ru`, `none` → `null`. The zone names the guide of *our* cloud;
  a self-host without a zone gets no link rather than another installation's guide. An
  explicit `REMO_DOCS_ORIGIN` wins over the zone, which is how the stand and a self-host
  with its own portal set theirs.
- **The client reads the config.** `readDocsOrigin` (`apps/web/src/docsLinks.ts`) validates
  the untrusted JSON field with the same rule, and `docsHref(origin, path)` is the only way
  a guide link is built. `I18nProvider` carries the answer; `AccountMenu`, `BillingPanel`
  and the help render read it from there. No component names `BRAND.domains.docs`.
- **No guide, no link.** With `origin: null` the sentence stays and the anchor goes: the
  checkout shows «Принимаю условия оферты» without «Оферта», and the account menu hides the
  «Документация» row (a `hideWhenUnavailable` command) instead of offering a dead one.
- **The in-app help uses a token.** `content/help` writes `{{docs}}/guide/<lang>/…`; the
  build keeps the token (`scripts/docs-build.mjs` restores it from markdown-it's
  percent-encoded href), `withDocsOrigin` substitutes the origin at render time and unwraps
  the anchor when there is none. The token is the only placeholder the help has.
- **A gate for the future.** `scripts/links-check.mjs` (`pnpm links:check`, a step of
  `pnpm verify`) fails when `apps/web/src/**` or `content/help/**` names
  `docs.remuka.com`/`docs.remuka.ru`. It is a separate gate from `brand-check`: that one
  guards the old name and the old hosts (ADR-254), this one guards an address that must be
  configuration. `packages/brand` (where the cloud's hosts live and the zone defaults read
  them), `content/legal/**` (a published revision is never rewritten, ADR-256), tests and
  generated output are allowed.
- **No schema change.** `GET /config` gains one field; nothing is stored.

**Consequences.** The stage and any self-host now lead to their own guide or to no link.
The zone defaults keep the two cloud installations working without a new variable in their
environments; the stand keeps `REMO_DOCS_ORIGIN=https://docs.stage.remuka.ru` and it is now
the address the browser uses. The legal texts in `content/legal/**` still name
`docs.remuka.com` and `docs.remuka.ru` in prose: they are published revisions and bind the
cloud, so they are deliberately out of scope until a new revision is published.

## ADR-285: Owner's fixes of 24.11 — home from the logo, no raw AI journal, room covers, rising reactions, new objects on top, Tab on cards, movable comment pins

**Status:** accepted (2026-11-24, owner). Research: `spec/fixes-2026-11-24.md`. Amends ADR-039,
ADR-104, ADR-105, ADR-266 §2 (item 1), ADR-274 and ADR-276.

**Decision.**
1. **The logo goes home.** A click on the mark opens all rooms (tooltip "All rooms · G R").
   Next to the room title sits the path "Team › Room ▾": the team part also goes home, filtered
   by that team; the room part opens the room menu. The account menu opens only from the avatar;
   its "All rooms" row stays.
2. **No raw AI journal in the organisation UI.** `AiJournal` leaves the organisation's AI
   section. In its place: one summary line (calls this month, spend, chain verified) and
   "Download journal (CSV)" for administrators. The server journal and its hash chain are
   unchanged. A full viewer is a backlog item.
3. **Room icon and cover.** The emoji icon stays, gains search over all emoji and a visible
   "⋯ → Cover and icon" on the home tile and in the room title menu; the agent glyph leaves that
   button. Every room gets a **live preview** (the PNG export renderer over all content, rebuilt
   in the background at most every 10 minutes after changes, visible only to people with access).
   A frame's context menu gets **"Make cover"**: the cover follows that frame. One stored image
   per room: 640 × 360 WebP, centre crop, about 150 KB. Uploading a custom cover is backlog.
4. **Reactions work and rise.** Command ids and handlers match (the bug: `run.reaction.${index}`
   versus `run.reaction.<name>`); the sender sees their own burst at once. With one selected
   object the burst rises from it (as now); otherwise it starts in the bottom 15 % of the visible
   area at a random X within the middle 80 %, rises about 60 % of the height in 2.4 s with a
   ±12 px sway and fades. Calm animations: a short flash in place.
5. **New objects go on top.** Every creation path (tool, draw, paste, duplicate, series, agent,
   template) sets `z = topZ(board) + 1` in the same transaction. Exception: a new frame is placed
   above other frames but below the content it covers at creation.
6. **Tab on a kanban card does nothing** and does not move focus off the canvas. On the canvas,
   Tab outside an input either performs the object's action or nothing.
7. **Comment pins sit where clicked and can be moved.** A widget anchor stores the offset inside
   the object as fractions: `{kind: "widget", widgetId, fx, fy}`; the pin follows the object
   through moves, resizes and rotation. "Comment on selection" without a click uses `fx 0.9,
   fy 0.1`. Dragging a pin changes the offset within the object, re-anchors it to another object,
   or turns it into a point anchor on empty canvas; one ⌘Z; the author and moderators may drag.
   Threads without `fx/fy` render as before (middle of the top edge); no migration.

**Consequences.** Task T27. Mockups `App-RoomTidy`, `App-AccountMenu` and `App-AgentsAdmin` are
corrected. Backlog gains: full AI journal viewer, custom cover upload, Tab to the next card.

## ADR-286: A screen is accepted only side by side with its mockup

**Status:** accepted (2026-11-24, owner). Spec: `spec/acceptance-character.md`. Task T28.

**Context.** Accepted tasks drifted from the mockups: the sign-in became a modal with tabs and two
titles instead of the "Welcome back" screen, and the tool rail became a pill with a round
selection and a separate undo pill. Visual baselines compare the product with itself, and reports
were accepted on checklists without side-by-side images.

**Decision.**
- Every task with an artboard ships a "mockup | product | difference" page for every artboard
  state, light and dark, 1440 and 390 px, built by `pnpm accept:shots` from mockup fixtures
  (the mockup's data) and reference PNGs of the play prototypes in `docs/design/reference/`.
- Differences are classed: A — structure, texts, brand colours, accessibility (zero allowed);
  B — shape, sizes beyond ±2 px, type, motion (at most 3 per screen, each a tracked defect);
  C — polish. Any A returns the task.
- Deviating from a mockup needs the owner's decision recorded in an ADR.
- T8 (rail) and T15 (sign-in) are re-taken; all screens of waves 0–8 go through the protocol.

**Consequences.** Definition of Done gains item 11. Claude captures the reference PNGs before a
task starts and reviews every report against them.

## ADR-287: Mockups live in the repository for agents

**Status:** accepted (2026-11-24). Builds on ADR-281.

**Context.** Developer agents cannot open claude.ai links, so the design canvas, its play
prototypes and every `#artboard-…` reference in the tasks were out of their reach.

**Decision.**
- `docs/design/mockups/` holds a read-only copy of every artboard's source (`*.dc.html`: markup,
  inline styles, texts, state logic), a `README.md` on how to read it, and `index.json` mapping
  each artboard to its wave, tasks, ADRs, reference folder and canvas link, with the canvas
  version it was exported from.
- Reference PNGs (every state in `scripts/mockups/states.json`, 1440 and 390 px) live in
  `docs/design/reference/<Artboard>/`. They are rendered offline from the sources by
  `pnpm mockups:shots` (a small renderer, `scripts/mockups/dc-lite.js`, and the product's own
  Golos font), so any agent can regenerate and inspect them without claude.ai. The PNGs are
  not committed (`.gitignore`); only the sources, `states.json` and the index are.
- `#artboard-App-X` in tasks means `docs/design/mockups/App-X.dc.html`. Prompts point to the
  repository, not to claude.ai. Agents never edit these files; Claude re-exports them after any
  canvas change and bumps `exportedFromVersion`.

**Consequences.** The mockup is reviewable in code review and diffable over time. A change on the
canvas is not visible to agents until it is exported.

## ADR-288: Support AI uses versioned knowledge tools, an operator control plane and an accountable usage ledger

**Status:** proposed (2026-11-24). Development specification:
[spec/support-agent.md](spec/support-agent.md). Extends ADR-250; replaces the external-agent
requirements in `spec/support.md` §4, §6 and the agent parts of §7–§9. The optional core
support integration, signed identity and room-access boundary of ADR-250 remain in force.
This decision specifies future work; it does not assert that the service is implemented.

**Context.** The support widget and Chatwoot need a first-line assistant that can answer
in Russian and English, cite the documentation of the installed release and hand off to a
human. Publishing `llms-full.txt` makes documentation accessible but does not implement
retrieval, updates, access checks or quality control. Operators also need to change the
prompt and model without editing source or restarting containers, measure customer feedback
and account for all model spending, including retries and indexing.

**Decision.**

1. **Keep the service outside the product.** `remo-support-agent` is an independent service
   and repository, connected to Chatwoot through Agent Bot and to Remuka only through its
   aggregate read-only support-context API. Chatwoot remains the authoritative conversation
   and final CSAT store. The agent owns configuration revisions, jobs, decision events,
   customer-resolution feedback and the usage ledger. It cannot read room content or mutate the product.
2. **Publish language-specific knowledge from one source.** The guide build gains
   `llms.ru.txt`, `llms.en.txt`, `llms-full.ru.txt` and `llms-full.en.txt`. Existing
   `llms.txt` and the English `llms-full.txt` keep their compatibility contracts. The build
   also produces a manifest identifying the release, locales, documents and hashes. The
   support index uses approved guide/help content; it never indexes internal specifications
   or customer conversations automatically. Language is independent of the installation's
   RU/EU data zone. A run pins one compatible immutable index revision.
3. **Use a bounded harness and knowledge tools.** The runtime owns instructions, identity,
   tools, context limits, state and authorization. It provides `knowledge.search` and
   `knowledge.read` over an approved, versioned corpus; the model does not receive arbitrary
   filesystem, shell, SQL or web access. Hybrid lexical/semantic retrieval runs on the
   service's PostgreSQL and pgvector, with bounded result sizes and a lexical fallback.
   Hosted provider file search is not the MVP backend: portability, regional separation
   and attributable costs take precedence. MCP is not required for an internal tool call.
4. **Separate product facts from conversation control.** Product instructions need
   supporting retrieved passages and valid source links. Greetings, clarification and
   handoff notices do not require artificial citations. A model's self-reported confidence
   is not an authorization gate. Missing evidence, incompatible versions, sensitive topics
   and explicit requests for a human cause handoff. Silence and a missing feedback click
   are not evidence of success or a reason to close a conversation.
5. **Give operators a versioned control plane.** A separate authenticated `/agent/` UI
   provides quality, usage, knowledge and settings pages. Prompt, approved provider/model
   connections, pricing, limits and modes are draft/test/publish/rollback revisions.
   Changes take effect for new runs without deployment. Immutable safety rules remain in
   code; changing an editable prompt cannot relax them. Provider secrets are write-only,
   encrypted with a KEK outside the database. OIDC authenticates operators; server-side
   roles separate administrator, operator and analyst. Provisioning an IdP is an explicit
   deployment prerequisite, not an assumed existing integration with Chatwoot.
6. **Measure the whole support outcome.** The quality dashboard covers all conversations
   in the configured inboxes, including human-only work and periods when AI is disabled.
   Ask whether the customer's problem was solved (yes/partially/no); separately import
   Chatwoot CSAT about the support experience. Closure alone is not customer-confirmed
   resolution, and missing feedback is unknown. Show coverage, first response, time to
   resolution, repeat contacts/reopening, backlog and satisfaction with explicit denominators.
   AI participation is an optional analytical filter, not the definition of support quality.
   Do not add a per-AI-answer rating in MVP. Feedback enters a durable event stream and the
   metrics projection regardless of who proposed the solution.
7. **Account for each provider attempt once.** An append-only usage ledger records provider
   and requested/actual model, operation, reported token categories, pricing revision,
   currency, cost status and request identifier. Retries, judging, summarization, embeddings
   and indexing all count. Cached/reasoning tokens follow each adapter's billing semantics
   without double counting. Unknown usage/cost is visible and never silently zero.
   Corrections are additional entries. Different currencies are not added without an
   explicit versioned conversion. Dashboards are projections of this ledger, not model
   estimates or sampled telemetry.
8. **Enforce budgets before dispatch.** Atomic reservations cover concurrent calls against
   conversation, daily/monthly installation and provider limits. Timeouts retain exposure
   until reconciled; a retry requires a new reservation. An incomplete tariff or an
   unbounded provider response prevents monetary-budgeted auto mode. Operator-configured
   limits, warning thresholds and a kill switch complement provider-side spending limits;
   local accounting is not a guarantee of the provider's final invoice.
9. **Make delivery and regional boundaries explicit.** PostgreSQL supplies the durable
   queue, outbox and locks; no new Redis or vector-server dependency is needed. A shared
   cluster is acceptable with a separate database and roles, not shared application tables.
   Webhooks are authenticated, replay-checked and deduplicated; per-conversation work is
   serialized. An ambiguous Chatwoot send is reconciled before retry, not assumed exactly
   once. RU/EU and stage/production keep separate histories, stores, credentials and approved
   model routes. Anonymous fleet totals may be combined through an explicit export;
   customer transcripts are not pooled.

**Consequences.** The operator gains an auditable support service and four administrative
screens, with additional migration, backup, IdP and provider-adapter responsibilities.
The product schema is not changed by this ADR. The service starts paused until identity,
knowledge, pricing, budgets and compatibility checks pass. A low-risk pilot precedes public
auto replies. Acceptance includes browser flows, failure/replay tests, regional isolation,
feedback formulas and exact usage-ledger fixtures; satisfaction targets are hypotheses to
measure rather than claims that the system already meets them.

**Alternatives considered.** A URL-only prompt cannot pin knowledge or measure retrieval.
Sending the whole manual on every turn wastes context and obscures version attribution.
A provider-hosted file store is viable for a single approved provider but is not required
for a portable first release. n8n may consume events for notifications; it is not a second
runtime for support decisions. A new ticket system would duplicate Chatwoot.

**Sources checked 2026-11-24.**
[Chatwoot Agent Bot](https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots),
[Chatwoot CSAT](https://app.chatwoot.com/hc/user-guide/articles/1677693868-how-to-read-csat-reports),
[Anthropic context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents),
[OpenAI file search](https://developers.openai.com/api/docs/guides/tools-file-search),
[OWASP prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).
The numerical limits and service design in the specification are project decisions, not
universal requirements inferred from these sources.


## ADR-289: Calm animations are an account preference, and a hint is learned by doing

**Status:** accepted (2026-11-24). Task T9. Implements ADR-266 §6–§8; extends ADR-150
(preferences on the account) and ADR-123 (browser settings). Schema 40.

**Context.** ADR-266 decided that hints last until the action is learned, that chrome fades
while a canvas gesture runs, and that "calm animations" is an account setting, but none of
the three had a mechanism. `CanvasHint` kept one browser key and disappeared after six
seconds whether or not anybody had learned the double click; `html[data-motion="calm"]` was
honoured by the painting code but nothing ever set it; theme and language already followed
the account, while motion had nowhere to live.

**Decision.**
- **One hint mechanism.** `apps/web/src/hintRegistry.ts` names every hint slot in code: an
  id, its i18n text key, `doneAfter` (default 3), `maxSessions` (default 5) and, for the
  existing slot, the browser key under which the old single-visit promise was kept. The
  registry has no server side; it is the list T16 later turns into editable slots with
  server texts. `apps/web/src/hints.ts` keeps the learned state in `localStorage` under
  `remuka.hints.<id>` as `{"done":n,"visits":n}`; `markHintDone(id)` counts the action,
  `resetHints()` forgets every slot, and a subscription lets the visible hint disappear at
  once. A slot is learned when `done >= doneAfter` or `visits >= maxSessions`. The old
  `remo.canvas.hint = "seen"` reads as a learned hint for the canvas slot, so people who
  already dismissed it do not see it again. `CanvasHint` is the only renderer; there is no
  second "one-time plate" path. "Show the hints again" is a registry command in the help
  group of the account menu (ADR-050), not a separate settings screen.
- **Quiet chrome is client state, not a document property.** While a canvas gesture
  (move, resize, rotate, marquee, connector, shape draft) runs longer than 150 ms, the
  header, the tool rail and the bottom HUD carry `.is-quiet`: `opacity: .35` and
  `pointer-events: none`, fading back 200 ms after the gesture ends. Keyboard work never
  sets it; an open menu or dialog cancels it; `prefers-reduced-motion` and calm animations
  drop the transition. The one publisher lives beside `CanvasHint`'s mechanism, and the
  three chrome containers read it rather than receiving a prop through `BoardApp`.
- **Motion lives with theme and language.** `users.motion boolean` (`null` = never chosen)
  is served as `preferences.motion` by `/auth/me`, `/auth/login` and `/auth/preferences`;
  the browser mirrors it under `remo.motion` and applies `html[data-motion="calm"]`. The
  client writes only the fields it sends, so an older client that patches theme and
  language does not erase the motion choice. A change reaches another browser on sign-in
  through the same hook that already applies theme and language. `prefers-reduced-motion`
  keeps working independently and wins nothing: either signal means "no motion".

**Consequences.** Schema 40 adds one nullable column and makes the preferences PATCH
partial; existing accounts read `motion: null` (off) until they choose. Hints stop being a
one-off browser flag: they are counted per action and per visit and can be brought back,
which is what T13 and T16 build on. The account menu gains one row ("Calm animations")
until T15 rebuilds the account screen's "Look" section around the same field.

**Alternatives considered.** A JSON `preferences` column would rewrite the table for three
scalars; a separate hints service would put a personal learning record on the server for no
product reason. Hiding the header with `display: none` would reflow the canvas mid-gesture,
which is the opposite of calm; `opacity` plus `pointer-events` changes nothing about layout.

## ADR-290: The support-agent UI is specified by wave-9 mockups in the product repository

**Status:** proposed (2026-11-25). UI supplement: [spec/support-agent-ui.md](spec/support-agent-ui.md).
Extends ADR-288 (§10 UI-01 of `spec/support-agent.md` required approved mockups before
implementation) and applies ADR-286 and ADR-287 to the external `remo-support-agent` service.

**Context.** ADR-288 defines four operator pages and customer-facing feedback in the Chatwoot
widget but leaves their look, texts and states open. The service repository does not exist
yet, and developer agents cannot open the design canvas by URL.

**Decision.**

1. **Six artboards, wave 9 of the canvas.** `Support-Access` (sign-in, missing role, expired
   session, a page closed to the role), `Support-Widget` (answer with sources, resolution
   survey, partial/no reasons, resolved with native CSAT, immediate handoff, no source, English),
   `Support-Quality`, `Support-Usage`, `Support-Knowledge` and `Support-Settings` with their
   loading, empty, error, stale, dialog and conflict states, light and dark, at 1440 and 390 px.
2. **The product repository is the interim home.** Sources go to `docs/design/mockups/Support-*.dc.html`,
   states to `scripts/mockups/states.json`; reference PNGs are generated locally as for all other
   artboards. When the service repository is created, the files listed in §0 of the supplement
   are copied there with the product commit they came from; the originals stay here.
3. **The operator panel has the Remuka character at console density.** Paper and ink, 1.5 px
   borders, hard shadows on primary cards, 14 px text, the night-board dark theme. Colours and
   sizes come from a vendored, commit-pinned copy of `@remo/ui` tokens; no new hex values.
4. **The widget mockup fixes texts and scenarios, not Chatwoot's chrome.** Bubbles, option
   buttons and CSAT stay native. Greeting, signature, survey, reasons and handoff texts are
   RU/EN keys in the published agent configuration; handoff hours come from the installation
   schedule. The customer never sees why a handoff happened; the private note says it.
5. **Roles are visible in the UI and enforced by the server.** Operators get quality, knowledge
   (read) and the pause switch; analysts get aggregates and costs without individual
   conversations or top runs; administrators get everything in their installation.
6. **Work is split into tasks S-UI1…S-UI6**, one per artboard, mapped to stages S2–S6 of
   ADR-288. Each task lists its reference PNGs and is accepted side by side with the mockup.

**Consequences.** The service can start S1 with agreed screens and texts. The widget has no
persistent "talk to a person" button (owner's decision of 2026-11-24): the greeting tells the
customer to type "human", the resolution survey has a fourth option, and a keyword rule
hands off without a model call, so it works when the agent is paused or out of budget. The
native CSAT is configured in the inbox: 1–5 stars, one bilingual message, not sent to
conversations labelled `spam` or `internal`; S1 confirms the pinned version supports it. Mockup numbers are examples; the formulas of ADR-288 decide
the values. Only the widget and the quality page have English reference images; other pages
are checked in English by scenario A30.

**Alternatives considered.** A neutral admin look would have needed a second design language
for one team; a custom widget replacing Chatwoot's would duplicate the conversation store that
ADR-288 keeps in Chatwoot. Waiting for the service repository would have left S1 without
approved mockups, which §10 UI-01 requires before implementation.

## ADR-291: Support-panel staff sign in through Authelia on the support host

**Status:** accepted by the owner (2026-11-24). Specification: [spec/support-idp.md](spec/support-idp.md).
Resolves the identity-provider prerequisite that ADR-288 left open; the panel side is task
S-UI1 of [spec/support-agent-ui.md](spec/support-agent-ui.md).

**Context.** The `/agent/` panel requires OIDC with role groups and a second factor
(ADR-288, `spec/support-agent.md` §2). No identity provider existed. The panel has a handful
of staff users per installation, the support host has a tight memory budget (OPS-03), and
staff accounts of the RU and EU zones must not be stored in one foreign service.

**Decision.**

1. **One Authelia per support host**, pinned by image digest, served under the existing
   host as `https://support.<domain>/auth` (no new subdomain). Users and groups live in a
   file with argon2id hashes; second-factor devices in an encrypted SQLite volume.
2. **A second factor for every panel role**, TOTP or WebAuthn; no self-registration and no
   e-mail password reset. Staff are added, changed and removed by the host administrator
   following the runbook; removal is completed by revoking panel sessions with an audited
   agent command.
3. **Groups are named per installation** (`support-<installation>-admin|operator|analyst`).
   The group-to-role mapping is installation bootstrap configuration; a valid login without
   a group of this installation gets 403 `no_role`.
4. **The panel is a plain OIDC relying party**: authorization code with PKCE S256, state and
   nonce, issuer/audience/signature/expiry checks, server-side session (30 min idle, 8 h
   absolute). Nothing in the panel is Authelia-specific.
5. **Chatwoot keeps its own agent accounts.** Authelia protects only the agent panel; the
   widget, Chatwoot and the agent's replies keep working when Authelia is down.

**Consequences.** One more small container, a users file and three secrets to back up per
support host. Authelia's OIDC provider role is an open beta, although the protocol
implementation is OpenID-certified; upgrades go through stage with the I1–I9 checks and the
release notes, never blindly. Staff lists of separate hosts are maintained separately.

**Alternatives considered.** Keycloak is mature but does not fit the memory budget; Zitadel
is lighter than Keycloak but still a second database-backed service for a few users. A cloud
provider would move RU staff identities abroad. Signing in with Remuka product accounts
would couple the external service to the product, which ADR-288 avoids. Because the panel
uses standard OIDC only, any of these can replace Authelia later without code changes.

## ADR-292: One rail, one object bar and one side panel — the T8 character pass

**Status:** accepted (2026-11-24, owner). Task T8. Implements ADR-266 §5 and §10a; applies
ADR-286 to the room screen; extends ADR-050 (one command list), ADR-119 (the rail) and
ADR-123 (browser settings).

**Context.** The rail had two pill panels, a yellow round selection and a second history
pill; the object bars had grown into small toolbars (a note had twelve controls and no
`⋯`), the inspector and comments could both be open, and the command search could not find
"edit text". The mockups `App-ToolsBars` and `App-Panels` fix a different screen: seven
tools plus «More» in one 16 px panel, a bar of no more than seven buttons (a shape eight,
because its lift is in the bar), `⋯` opening one properties panel, and comments as a panel
of two tabs.

**Decision.**
- **Rail.** `ToolRail.tsx` is one paper panel of radius 16 with 44 px tools of radius 10:
  select, note, shape, text, connector, frame, picture, «More», then undo and redo under a
  hairline. The chosen tool is `accent-chosen` with an ink outline, not a circle. A tool
  with variants opens its samples from the corner marker, or by clicking the armed shape;
  the choice of note fill, shape kind and connector routing is remembered in this browser
  (`toolDefaults.ts`, keys `remo.tool.sticky|shape|connector`, registered in ADR-255's
  storage registry).
- **«More» is the registry.** Card, table, kanban, comment and templates are chrome
  commands with `intent: "canvas"` in `commandsChrome.ts`; the rail renders those ids and
  `⌘K` runs the same ids through `chromeSurfaces`. Table creation reuses `setSectionView`;
  kanban creation goes through one new document command `createKanban`, which writes the
  widget and its matrix through the existing `writeKanbanState` (ADR-053).
- **Object bars.** The note bar is colour, text size, bold, checklist, link, connect and
  `⋯`; the shape bar adds fill, border, width, kind and lift (eight); the connector bar is
  type, width, dash, ends, colour, label and `⋯`; the text editor's bar is bold, italic,
  strike, bulleted list, checklist, link and `⋯`; the multi-selection bar is the count,
  colour, align, tidy, group and `⋯`. Everything rarer lives in the properties panel. The
  heading, numbered list, code, underline, indent and clear-format controls of the text
  editor are in that panel and write through the editor's existing DOM events (ADR-252), so
  the caret is not lost.
- **One side panel.** `useBoardAppState` owns the coordination: opening properties,
  comments or the agent closes the other two; `⋯` opens properties; `Esc` closes the open
  panel unless the editor, a field, a menu or a dialog owns the key.
- **The properties panel** is a 340 px sheet on the room's edge: the type (or the person's
  name) as its title, the colour grid, **Text** with Auto/A−/A+ and alignment, a local
  **More settings** disclosure with the former inspector controls, and a danger zone with
  Delete and "can be undone with ⌘Z". The local disclosure and danger section are replaced
  by `Disclosure`/`DangerZone` in T11.
- **Comments** are two tabs, "Open · N" and "Resolved · N"; a thread is a paper card with
  the author-coloured avatar, a reply field with `@`, and a green **Resolve**. A pin opens
  the panel on its thread; the empty state names both ways a new thread can arrive.
- **`editText`** is a command (menu, panel, palette) with one new field on
  `CommandContext`; the bars and the context menu dispatch it instead of calling the
  editor directly. It is the only object command added.
- **Owner's T9 corrections, done here:** primitive `radius-menu` 16 replaces the menu
  radius; the room path keeps spaces around «/»; offline is the yellow §3 plate; «Run» is
  an outlined secondary pill. The menu keeps the full registry (the owner's second
  decision), with `editText` added to the twenty-two rows.

**Consequences.** The tool rail, the bars and the panel are one screen that matches the
artboards; the search, the menus and the bars share the same command ids. Old e2e scenarios
that reached a bar control now find the same label in the properties panel (the text
format ones) and the card/comment tools under «More». New browsers store three preference
keys; the consent registry and its counts are updated with them. Visual baselines of the
rail, the panel, the topbar menus and every room screen change and are re-recorded.

**Alternatives considered.** Keeping two rail panels would preserve the old look the owner
returned; keeping the long bars would keep every control one click away but repeat the
"toolbar inside a toolbar" the mockups reject. A second properties dialog for text formats
would put the caret's controls outside the text; the panel uses the same editor events
instead. Creating a kanban in the client would duplicate the matrix writer that templates,
clipboard and loading already share.

## ADR-293: The T10 screens keep one mechanism each; four mockup details wait for the owner

Date: 2026-11-25. Status: **proposed** — the deviations below need the owner's signature
(ADR-286 §2). Spec: `spec/dev-plan-character.md` T10. Mockups: `App-SignUp`, `App-Home`,
`App-EmptyRoom`, `App-Invite` (ADR-287).

**Context.** T10 rebuilds four screens against their artboards. Three of them show a product
that is narrower than the one in the repository: the home shows news, templates and a global
search; the empty room is drawn without the room chrome; the invite dialog invites a batch of
people typed before one press. The repository already decided some of these in earlier
records (ADR-197, ADR-256, ADR-266), and T10 is not allowed to add functions.

**Decision.** The screens are rebuilt with the mockups' structure, texts, tokens, shape and
motion. Four details keep the existing mechanism and therefore differ from the drawing; each
is a question to the owner rather than a silent choice:

1. **Home name search sits in the header, always; the directory stays ADR-197.** The mockup's
   field is always visible, so the name search (the only search the product has) is in the
   header. Sort, pages, tile menus and the trash view still appear only when there is more
   than one page or a filter. The placeholder says "Room name", not the mockup's "room,
   sticker or person", because the product does not search stickers or people.
2. **The invite dialog is one person at a time.** The product creates a grant or an invitation
   on the press, so the button says **Invite**, not "Invite 2 people", and there are no draft
   chips. People who already have access are chips; their roles and removal stay in one list
   below, as do "Hand over ownership" and the link password/expiry controls the mockup
   abbreviates. "Close after 7 days" is a preset of the existing expiry, not a second expiry.
3. **The empty room keeps the room chrome.** The 8-item header (T5) and the rail and bottom
   panel (T8) are the room's one chrome; the mockup draws a three-item header because it
   predates them. The empty state itself — logo-shape illustration, "It's quiet in here",
   three ways in, the invite line — is the mockup's. The hint plate uses the registry text
   (ADR-266 §6), so its sentence is longer than the mockup's sticker.
4. **The home offers the four templates the product has.** The mockup's cards are Retro,
   Kanban, Process and "a plan from a brief". The first two and the process map do not exist
   as templates, and the fourth is the agent's job; the cards therefore name the real
   templates (story map, roadmap, roadmap example, kanban). The plan badge says "4 rooms"
   rather than "Free · 4 of 5 rooms" until T22 brings plan limits.

Two details are settled by records that already exist and are not re-decided here: the
registration screen keeps empty boxes and a disabled button until the server's documents are
ticked (ADR-256 §3, `e2e/legal.spec.ts`), so its "errors" state appears when a tick is taken
back or the server refuses, not before; and the form error shakes its frame only when motion
is allowed (ADR-265 §4.2).

**Consequences.** Every screenshot pair in the T10 report names these four differences. If
the owner accepts them, the ADR moves to accepted; if not, the mockups or the product change
in a separate task. No API, schema or permission changes are involved: registration still
accepts the same `{doc, version, sha256}` list, the invite still creates one grant, and the
link still uses the existing expiry.

**Alternatives considered.** A global search over stickers and people would be a new function
(T7 + a new index) and is out of T10. Batch invitations would change the command and the mail
model. Hiding the room chrome on an empty room would create a second header and break the
8-item rule. Inventing Retro and Process templates would add template data and two more
maintained documents; the four real templates already fill the block.

## ADR-294: Chrome usage is one fact per organisation per day, read as a 28-day share

**Status:** accepted (2026-11-25, owner). Task T11 (server half). Implements ADR-266 §9;
extends ADR-082 (metrics) and ADR-258 (`spec/pulse.md`). The disclosure components and the
replacement of the local T8 implementation stay in the UI half of T11.

**Context.** ADR-266 decided that placement is revisited on data, quarterly: an element
used by fewer than 5 % of active organisations is a candidate to go deeper, a hidden one
used by more than 40 % is a candidate for a permanent place. The metrics contract has a
name list and a closed prop vocabulary (ADR-082) but no `chrome.used`; `metrics_daily`
has no dimension that can name a control; and a count of presses is not a share of
organisations — one person pressing Export ten times says nothing about adoption.

**Decision.**
- `chrome.used` joins `METRIC_CATALOG` with one required prop, `control`, from the closed
  `CHROME_CONTROLS` list in `@remo/metrics`. The list is the registry ids whose placement
  is in question; reactions are not measured. `metricEvent` refuses an unknown control and
  any other prop, so a room or a person cannot ride along in this event. The envelope names
  the organisation — the rule is per organisation per day — and writes no actor or session,
  so the stream cannot answer "who clicked". The aggregate never leaves the installation
  and carries no identifier either.
- The browser sends the control and the organisation slug to `POST /chrome/used`; the
  service checks the session and an active membership, then emits through the one
  metrics sink. The registry wraps every chrome command's `run`, so a header menu, the
  rail's «More», ⌘K and any later surface are measured without a second call site.
- The first press of a control per organisation per **UTC day** is the fact. A partial
  unique index on `metrics_events (org_id, props->>'control', UTC day)` implements it in
  the storage, so concurrent tabs cannot both insert; the sink's `on conflict do nothing`
  keeps the first row. No new product column and no `SCHEMA_VERSION` change: the metrics
  database is separate (ADR-082).
- The share cannot be a sum of daily counts: distinct organisations are not additive.
  The aggregator writes two trailing-28-day rows on every day — `chrome.orgs28` per
  `control` and `active.orgs28` for the denominator (organisations with any event) —
  and the Pulse reads the latest complete day. `control` is a closed dimension of
  `metrics_daily` (the check is replaced idempotently at start) and a suppressed split on
  export, because a cell of one organisation describes behaviour.
- The operator section «Хром» lists every control with organisations, share and the
  verdict. Comparisons are strict: below 5 %, above 40 % of a control offered in a menu.
  The console names candidates; it never moves a control.

**Consequences.** One more event and two more daily metrics per zone. Every nightly
recompute loads 28 days of events instead of one, which is the price of an honest
distinct count. `pnpm db:metrics` upgrades an existing table by replacing the dimension
check. The count of controls is a ratchet: a new registry row without a `CHROME_CONTROLS`
entry fails a test, and a list entry without a row would be a control nobody can press.
Header buttons that call a handler directly are not measured yet; wiring them belongs to
the UI half, together with `Disclosure`/`DangerZone`.

**Alternatives considered.** Counting presses instead of organisations would reward one
enthusiast and miss adoption. A generic `feature` dimension with `chrome:<id>` values
would give one key two meanings. Writing a metric per control would flood the catalogue
and lose export suppression. Computing the share on read from daily rows is impossible
without identifiers, and reading `metrics_events` from the panel is forbidden (§4.6).

## ADR-295: Separate product delivery, internal working context and support service

**Status:** proposed (2026-11-25, repository migration).

**Context.** The product, private design process and external support service need independent
repositories. The original working directory remains the recovery source during migration.

**Decision.** Public Remuka retains source, technical contracts, test baselines, generators,
asset sources and self-hosting documentation. Internal plans, mockup sources, review context
and host-specific runbooks belong to remuka-internal. The separate remuka-support receives
a versioned handoff of its specification and Support artboards. Secrets and execution artifacts
are excluded from all three repositories. The support implementation is a subsequent task.

ADR-286/287/290 are amended for repository boundaries: private mockup review remains an
internal acceptance step; required public CI must run without private checkouts. Public
contributors use public behavior contracts, tokens and product baselines. Technical ADR
history remains intact; historical links may refer to documents archived in the internal
repository. Files are transferred with source commit and SHA-256 inventory. Existing
production deployments and remote branches are not changed by this migration.

**Acceptance.** Frozen-lockfile install, full verify including browser acceptance, Docker
builds and an isolated self-host smoke test must pass from a clean public export. Hash
verification, standalone repository roots, secret/artifact exclusion and absence of private
filesystem dependencies are separate gates. A prepared tree is not a passed release gate.

**Consequences.** Runtime build inputs may remain under legacy spec/design paths until
a separately tested relocation; a directory name alone does not decide publication.
Infrastructure runbooks need sanitization before their public/internal split is accepted.

## ADR-296: publish localized guide exports and a signed knowledge artifact

**Context.** The support service must answer from the installed product release in Russian
and English. A live URL alone establishes neither provenance nor release compatibility.

**Decision.** The portal builds language-specific indexes and full texts alongside the
existing addresses. A release job packages the reviewed public guide and help Markdown
as a bounded gzip JSON file map. An Ed25519 signature binds a canonical manifest to
each file hash, release, commit and schema. The public key is provisioned independently
on each support installation. The signing key is available only to the release job.

**Consequences.** Public guide builds remain possible without a signing key. Support
imports only signed artifacts for the configured product revision. Rebuilding an index
never requires access to product accounts, rooms, private repositories or a live portal.

## ADR-297 — Customer surveys follow the Remuka interface language

**Context.** A visitor can use Remuka and the browser in different languages. Chatwoot
stores its native star prompt per inbox, while the resolution survey is sent per conversation.

**Decision.** Pass the active Remuka interface language as the contact attribute `lang`.
For each new survey prefer that attribute, then the older `remo_lang` if available,
then the conversation browser language. Use English if neither source supplies Russian
or English. Pin the resolution survey language for its follow-up messages. In configured
Remuka Website inboxes localize the native CSAT question when Chatwoot creates it.

**Consequences.** This supersedes the bilingual inbox wording in ADR-290. Existing messages,
native ratings and survey eligibility retain their original semantics.

## ADR-298 — The embedded support chat follows the Remuka theme

**Context.** The Website widget has its own document and SDK. A person may choose a different
theme in Remuka from the one used by their operating system.

**Decision.** Pass the active light or dark theme in the widget URL on open. Forward changes
through the existing origin-checked message channel and Chatwoot's setColorScheme API.
The Website inbox owns the brand color for message bubbles and controls.

**Consequences.** Changing theme preserves the open conversation and its draft. Operators
can match the inbox accent to the product without customizing the Chatwoot build.

## ADR-299 — Seven quick sticky colours in the tool rail

**Context.** The full fill grid in the sticky tool diverged from the approved seven-sample design.

**Decision.** The rail offers the 100-level yellow, green, blue, pink, violet, orange and grey fills in that order, four per row. The object properties window retains the full fill grid and its named colours. Both surfaces use the same model values and accessible colour names.

**Consequences.** This supersedes the rail palette choice in ADR-292. Existing objects and remembered fills keep their stored values. The rail marks a remembered fill only when it appears among the seven choices.

## ADR-300 — Keep the room header within eight controls and the shape toolbar within seven

**Context.** In a team room, separate links to the organisation and team directories are both needed. A dedicated discussion button brought the resting desktop header to nine controls and the working screen to thirteen. The written T8 shape checklist also differed from the seven-button App-ToolsBars design.

**Decision.** On 25 November 2026 the owner retained the limits of eight header controls and twelve permanent actions across the working screen. Move discussion to the room menu. The menu entry opens the existing comments panel and identifies unread comments. Keep direct access to both directories. The selected shape has seven toolbar buttons including More. Lift is available from More.

**Consequences.** Opening discussion takes one additional action on desktop. Keyboard users can reach it through the room menu. Opening a comment pin still takes the user directly to its thread. Shape lift keeps the existing permission check, model command and undo behaviour. This decision revises the earlier placement of the two actions in ADR-266.

## ADR-301 — Offer the room’s only frame for export when nothing is selected

**Context.** A person exporting a PNG or PDF from a room with one frame previously had to close the export dialog and select the frame to make its scope available.

**Decision.** With an empty selection, offer the frame scope when the room contains exactly one frame. Whole room remains selected on opening the dialog. The person chooses Frame to export the frame and its contents. With zero or multiple frames and an empty selection, the frame option stays unavailable. An explicit selection keeps its existing meaning: use the selected frame or the enclosing frame of a selected object. Selecting an object outside every frame does not nominate another frame.

**Consequences.** The scope preview and the exported file resolve the same frame. Empty selection stays empty. The whole-room backup and restore keep their existing scope.

## ADR-302 — Dismiss the new sticky note palette from the rail

**Context.** The App-ToolsBars palette offers seven colours for the next note. The product also added a close button in its title and a help link inside the hint.

**Decision.** On 26 November 2026 the owner approved the artboard layout for this palette. Its interactive content consists of the seven colour choices. Escape closes the palette and returns focus to its disclosure button. The same button toggles the palette. Clicking outside dismisses it and lets the clicked control perform its usual action.

**Consequences.** The full colour guide remains available through Help. Other popovers continue to use their existing controls.

## ADR-303 — Summarise team news and give every visible update its own card

**Context.** With three updates the organisation home used one as an actionable greeting and displayed the other two as cards. The approved App-Home design puts a short summary under the greeting and all three actionable updates together.

**Decision.** Use the visible updates returned for this person and organisation, after local dismissals. Show a short, read-only summary and one card per visible update, up to three. Mention live collaboration and a pending agent proposal together when both are present, as in the design. Otherwise summarise up to two of the highest-ranked updates. Each card keeps its action and dismissal. The server's access checks, ranking and limit apply as before.

**Consequences.** Dismissing an update immediately removes it from the summary and the cards. The summary uses only the people, room titles and event types already returned. The event is measured once at its card. When a successful load returns no visible updates, keep the personal hint below the greeting and show “It’s quiet on your team” as the section heading with no cards. A pending or failed request does not confirm that the team is quiet.

## ADR-304 — Clarify a room task once its shared draft is on the canvas

**Context.** The room agent previously accepted follow-ups immediately after a first request. Colleagues could receive a second pending task before they had a shared result to review.

**Decision.** The owner approved clarifications for conversations that have at least one published draft frame still present on the room canvas. The requester and room owner retain their existing permissions. Publication is identified by the agent's stored frame identifiers, including an applied task's result, and by the frame in the board document. This includes frames published before this decision and earlier frames when a later frame was removed.

**Consequences.** Queuing, running, failure or cancellation of the first attempt alone does not open clarifications. A requester can start a new task. Removing the last published frame closes clarifications until a published frame of that conversation is present again. Admission is checked under the existing room-agent lock. Retrying an already accepted request with its idempotency key returns its existing task.

## ADR-305 — Present the selected card's record first in Properties

The App-Kanban card-fields artboard puts the selected card's title, status, assignee, dates, tags and fill together. The previous inspector buried fields below general object actions. Its menu already supported inheriting the column colour or storing a personal fill.

For one selected card, Properties shows the editable status beside the heading, the text of the card, its assignee, paired start and due dates, the room tag editor and its fill. The panel and card context menu use the same fill palette and document operation. The card’s own status stays independent of its column. Rare object actions are available after the card record. A due date before the viewer’s local calendar day gets a localized relative description, following the same due-date rule as the face and filter. No fields or permissions change.

## ADR-306 — Show the next action in room connection notices

The App-States artboard offers sign-in after session expiry and immediate navigation when a retired address provides a destination. Transient canvas messages previously showed only a sentence. The room now offers its existing sign-in dialog in place, keeping the room and its local document mounted. For a move, the button uses the same validated URL as the scheduled navigation in ADR-254. An older server that supplies no destination still shows the explanatory notice. Access decisions and transport retry rules continue to belong to their existing handlers.

## ADR-307 — Keep the password visibility toggle on the reset screen

**Decision (2026-11-26).** The owner approved the existing password visibility toggle on the T15 reset screen as an exception to App-Auth/reset. New passwords are initially masked. The visible labels remain “Показать” and “Скрыть” in Russian and “Show” and “Hide” in English. The toggle changes the display of the entered value. Only the separate save action submits the form.

**Acceptance.** This decision covers the toggle on the reset screen at both design widths and in both themes. The other controls, copy and geometry remain subject to the T15 comparison.

## ADR-308 — Show the original filename in the image viewer to people with download access

**Decision (2026-11-26).** The viewer uses the object's chosen name first. When the object has no name, someone with `board.export` sees the filename that downloading the original would provide. Everyone else sees the image description, falling back to the localised object type. The same fallback applies when the file or its metadata is unavailable. The download action has a visible localised label.

Opening the viewer requests headers from the original-file route. The route checks current board access, export capability, organisation, file status, room usage and the presence of the stored original. The response is private and uncached. Only a download streams the file and records `file.downloaded_original`. The filename stays out of the shared room document and image variants. Within one organisation, deduplicated uploads use the filename of the stored original, matching the attachment a user can download.

## ADR-309 — Keep the main room menu short and put additional commands under More

**Decision (2026-11-26).** The owner approved a second level in the room-title menu for additional commands. The main level follows the App-RoomTidy room actions: Rename, Properties and access, Export, Copy link, and Move to trash. The accepted T5 scope explicitly excludes the prototype’s Change history row. More opens the additional commands available to this role. Properties and access opens the existing properties and access actions with their existing permission checks. The command palette continues to dispatch the same actions directly.

**Consequences.** The two levels occupy the same space on desktop and mobile. Each submenu supports a visible Back control and restores focus to its opener. Existing confirmations still protect replacing and trashing a room. There is currently no room-scoped change-history view. The organisation security audit and local undo stack have different scope and remain separate. The design's illustrative shortcuts do not introduce global keyboard bindings.

## ADR-310 — Let a brief-to-board plan flag an unresolved role

**Context (2026-11-26).** A brief may describe a step without identifying who is responsible. A person reviewing the proposed diagram needs to see that question before applying it.

**Decision.** The skill may return an optional bounded list of uncertainties alongside its creation operations. The first kind, `missing_role`, must identify a proposed object by temporary ID. Optional source IDs must name objects in the task selection actually sent to the model. The server validates references, takes the label from the validated object and supplies the warning code. Unknown fields, unsupported kinds and invalid references refuse the entire reply. Repeated valid findings about one object produce one warning.

**Consequences.** The preview describes the question in the reader's language and allows approval. Existing critical geometry findings still block approval. Old replies containing only operations and previously saved plans retain their meaning. No schema migration, external source lookup or additional model call is needed.

## ADR-311 — Group column movement and open table sizing from Properties

**Decision (2026-11-26).** The owner approved a single row for each pair of movement commands in the table axis and kanban column menus. Each direction has its own button and remains separately reachable with the menu's arrow keys. A direction that is unavailable at the edge retains its disabled state. The table axis menu drops the Size entry. Select an axis and use Size in table Properties to open the size control.

**Consequences.** The moves still invoke their original commands with the same permission checks. Resizing directly on the canvas with a header boundary remains available. The layout and data format stay the same.

## ADR-312 — Expose the table axis delete shortcut in the open menu

**Decision (2026-11-26).** Delete from an open table axis menu invokes that menu's delete action. An occupied axis displays an ellipsis and opens the existing confirmation. An empty axis keeps the immediate action from ADR-201. The shortcut is handled inside the menu, where it cannot also delete canvas objects or reset a divider. The canvas delete command ignores repeated keydown events from a key that is still held after the menu closes.

## ADR-313 — Use the published Figma frame for matching acceptance states

**Decision (2026-11-26).** The owner approved Figma as the visual source for matching screen, state, viewport and theme combinations. Preserve the existing references for combinations without a matching frame and retain evidence from previous runs.

**Consequences.** Pin each imported PNG and its control zones together with the Figma frame identifier. Match the new visuals while preserving access rules and previously approved interactions, including the distinct keyboard commands in ADR-311 and ADR-312.

## ADR-314 — Recover pending room edits after the same editor signs in again

**Context (2026-11-26).** A socket closed after session expiry can leave edits in the current tab that the server has not acknowledged. Reconnecting with a reset sequence permits the client to announce “Saved” while the write is still in flight. The room route also stays open when a person signs in as a different account.

**Decision.** Keep a room document and its unacknowledged sequence in the current tab for the account that made the edits. Resume it only after a fresh server decision confirms the same account and its edit permission for that room. Validate the resumed transport against that session before it can exchange document data. A guest, viewer, different account or denied request cannot receive or transmit that document. The new connection reports outstanding work until the server acknowledges persistence.

**Consequences.** The old document and its undo state are isolated in the tab. They do not become data for a different principal or a tab-local broadcast. A compatible non-browser client can still use the existing socket contract. The guarantee applies to the current tab before it is closed or refreshed. There is no database migration or new persistent browser store.

## ADR-315 — A reaction stays readable for five seconds and floats straight up

**Context (2026-11-26).** The owner reported that a reaction sent on a selected object appears and disappears too quickly. In the owner's words: «При вызове эмоций - эмоции выходят на выделенном объекте и быстро исчезают, а нужно чтобы они были хотя бы секунд 5 и двигались через вертикаль плавно исчезая». The burst lasted 2.4 s with an ease-out curve, so most of its movement and its fade happened in the first second; with calm motion it was a 0.45 s flash.

**Decision.** Scope: live reactions on the canvas, both on a selected object and on the free canvas. A burst lives 5 s (`--dur-reaction`). It moves at a steady pace, stays fully opaque for the first half and fades out over the second half. On a selected object it rises about 240 px straight up with a sideways sway of at most 6 px. With calm motion or reduced motion it does not move: it holds for half of `--dur-reaction-flash` (5 s) and then fades.

**Consequences.** This supersedes the 2.4 s duration of ADR-227 and the 0.45 s flash of ADR-285. Several bursts can be on screen at the same time for longer; they still never take pointer input. `e2e/reactions-motion.spec.ts` measures the duration, the rise and the opacity from the running animation.

## ADR-316 — Three sign-in screens keep their working behaviour over the mockup; agent panel structure moves to 0.10

**Context (2026-11-26).** Before release 0.9 the visual review left class-A differences (composition, order, wording) between the product and the mockups in two areas. The owner was asked, scope named in the question: «Задача 49, вход (T15). Есть три расхождения класса A с макетом, и в каждом продукт отступает от макета намеренно. «Новый пароль»: у поля оставлена кнопка «Показать». «Почта подтверждена»: продукт не пишет «пароль изменён», потому что его не меняли. «Регистрация ЕС»: подсказка длины пароля, документы с сервера, кнопка неактивна до согласия. Как поступить в версии 0.9 только с этими тремя экранами?» — answer: «Оставить продукт (Рекомендую)». And: «Задача 49, панели агента (T23). Функционально всё проходит: 44 из 44. Но в 10 состояниях отличается структура: порядок блоков, заголовки фаз, карточки «ИИ организации» на телефоне идут в одну колонку. Входит ли выравнивание этих 10 состояний по макету в версию 0.9?» — answer: «Перенести в 0.10 (Рекомендую)».

**Decision.** Scope: only the three sign-in states named above (New password, Email confirmed, EU sign-up) and only the ten T23 agent and organisation-AI states listed in `remuka-internal/delivery/character/T23-visual-review.md`. The three sign-in screens keep the product's behaviour and wording; the mockup is the one to change. The ten agent states ship in 0.9 as they work today; matching their structure to App-Agent / App-OrgAI is release 0.10 work. Geometry (class B) and every other screen are not covered by this decision.

**Consequences.** Visual comparison of these three sign-in states treats the listed differences as accepted, not as defects. The agent structure is tracked in the internal tech-debt register with a completion criterion. No baseline is changed by this ADR.

## ADR-317 — Personal and shared organisations use the same paid plans

**Status:** accepted (2026-11-27). Plan change rules supersede any draft that keeps the old renewal date after an upgrade.

**Context.** A schema replay could reclassify the first explicitly shared organisation
of a user as personal. A paid invoice and an active Pro subscription then appeared
alongside effective Free access. Personal organisations are now eligible for paid
plans. The organisation kind still matters for account and organisation lifecycle.

**Decision.** Any organisation administrator can buy and manage the organisation's
plan through the same checkout. Effective rights come from the live subscription
and its status for either kind. An organisation without a live paid subscription or
trial uses Free. Billing summaries compute plan and limits from the same subscription
row they display. Enforcement reads the tenant's current subscription from PostgreSQL.

An upgrade starts a new period once payment is confirmed. The amount due is the new
period's price with credit for the unused part of the old period. A downgrade takes
effect at the end of the current period. The plan-change workflow is a separate
delivery step.

**Migration.** Infer the first personal organisation only while adding the legacy
`kind` column. Schema replay preserves existing classifications and money records.
Investigate any earlier reclassification using installation evidence before
changing organisation metadata.

**Acceptance.** A personal organisation checks out and gains paid features after
settlement. Reapplying the schema to an already-paid shared organisation preserves
its kind, invoice and effective access.

## ADR-318 — Plan changes use a quoted invoice or a scheduled renewal

**Status:** accepted (2026-11-27).

**Context.** Checkout created a full-price invoice independently of the current subscription. A plan change needs an explicit amount, a renewal date and a single application point.

**Decision.** An administrator previews a change against the current subscription and a published price. The quote is recalculated under a per-organisation transaction lock. An upgrade has one outstanding payment. Its invoice records the price, unused service credit and the original period. Settlement records payment and applies the new plan in one transaction. The new period starts when settlement confirms payment. A zero-total upgrade applies in the same way without a provider call.

A downgrade stores a scheduled price snapshot on the subscription. At the old period boundary Free takes effect without payment. A paid target is billed at its pinned price as the next renewal. It starts at the boundary on successful settlement. A failed charge retains the old access during the existing grace period. Payment attempts reuse the same invoice. Changes and renewals share the organisation lock. The same rules apply to personal and shared organisations.

**Consequences.** The billing UI reads the quote, pending payment and scheduled change from the server. It does not derive amounts from displayed prices. An unknown payment outcome blocks another charge until confirmation or a terminal refusal.

## ADR-319 — Billing communications: one letter per operation, fourteen days of grace, an even tone

**Context (2026-11-27).** The owner asked for a thank-you letter after payment, a letter after every plan change, and a letter plus an in-app message when an automatic renewal fails, «а в UI сообщение что оплаты тарифа не удалась и через 14 дней тариф поменяется на Free». The code sent one identical `payment_succeeded` for a purchase, an upgrade and a renewal, nothing on plan changes, and suspended a past-due subscription after 7 days (retries on days 1, 3, 6). Four templates (`trial_ending`, `renewal_upcoming`, `price_change`, `payment_method_expiring`) existed but were never sent. Asked «Срок до перехода на Бесплатный … Я за 14 дней с повторами на 1-й, 3-й, 7-й и 13-й день» and «Оставляем ровный тон, как в черновике выше, или вам важна именно эмоция?», the owner answered: «1. Да - 14 дней с повторами на 1-й, 3-й, 7-й и 13-й день 2. Оставляем ровный тон, как в черновике выше … принято».

**Decision.**
1. Grace period after a failed renewal — 14 days; retries on days 1, 3, 7 and 13; suspension on day 14 (`spec/billing.md` §3.1, §3.3). The same fourteen days as for seats over the limit (§2.5).
2. One operation — one letter. A purchase or an upgrade sends `plan_activated` («Спасибо за оплату — {plan} подключён»); a renewal sends `payment_succeeded`. New letters: `plan_activated`, `payment_final_attempt`, `payment_recovered`, `downgrade_scheduled`, `downgrade_applied`, `autopay_disabled`, `seats_over_limit`, and `welcome` after the first email confirmation; the four unsent templates are wired. A failed renewal sends one letter on day 0 and one on the eve of the last retry, not one per retry.
3. Tone: money is the «ровно» zone of the voice (ADR-265 §2): facts, dates, what is kept; no «грустим», no jokes, no «!». Warmth is the first fact — «до {date} всё работает как прежде».
4. In the app: administrators see the past-due banner on every page of the space; members see nothing until the switch and then a money-free message. Both are floating messages, not inline banners: the owner, seeing the first version, wrote «сообщение лучше выделить в легкий баннер», then «это должен быть решение для выплывающих сообщений как это делается в лучших домах», and «использовать как класс решений с разными иконками для разных типов сообщений там же потом будем сообщать о других событиях, например, о то что пришел ответ от техподдержки или "Вас Аня ждет в такой-то комнате, перейти?"» (27.11.2026). So `@remo/ui` has one toaster (`ToastProvider`, `useToast`): a stack top right under the top bar, full width on a phone, newest on top, at most three; feedback leaves after 5 s, warnings and errors stay until closed; the timer pauses under the pointer and the focus; an `id` makes a message idempotent. The product names the kinds in `apps/web/src/notices.ts` — info, success, warning, error, billing, support, presence — each with its icon, tone and lifetime; future events (a support reply, «Аня ждёт вас в комнате…») are new uses of the same kinds, not new components. A closed billing message stays closed for the browser session and that state only.
5. Letters go in the recipient's language with dates and amounts formatted for that language.

**Consequences.** Change `RENEWAL_RETRIES_MS` / `RENEWAL_GRACE_MS` and their tests; add templates to `mail_outbox.template` and `mail-templates*.mjs` with RU and EN texts from `spec/mail.md` §6; fix the locale, the date and amount formatting and the retry date in `billing-notify.mjs`. Mockups: Figma «Ремука — дизайн-система», page «Mail · Письма» (M01–M25); hand-off: `remuka-internal/delivery/communications/TZ.md`. The mockups M01–M25 were approved as version 1 on 2026-11-27: «принято - фиксируем эту версию»; later changes come as a new version.

## ADR-320 — Two-sided sticky notes: a second `Y.Text` and a frame-level answer view

**Status:** accepted (2026-11-27). Owner: «ADR-320 принят» (2026-11-27). Scope: the first release for workshops and quizzes, `sticky_note` inside a `frame` only. Source: `remuka-internal/delivery/flip-sticky/SPEC.md`; design hand-off: `remuka-internal/delivery/flip-sticky/DESIGN-HANDOFF.md`.

**Context.** A host prepares a question and an answer on one sticker, selects a section and shows the answers to the whole room. Viewers in the same room see the same side without acting; a late joiner and a participant with reduced motion see the final side immediately. The current model has one text per object and no shared view state on a frame. The design of 27.11 added two-sided components, a frame panel, a 220 ms flip and a 390 px sheet. The open design items from the development review (viewer status chip, toast frame offset, overflow mark) are visual acceptance items and do not change this record.

**Decision.**

1. **Back text.** The back side is a second `Y.Text` in `texts` under `${widgetId}#back`, with the same plain/delta formats, `MAX_TEXT_CHARS`, formatting and history rules as the front. The widget record stores no back text and no mirror field; readers materialise it from the Y.Text. An absent key means a one-sided sticker; a value that is not a `Y.Text` is ignored rather than breaking the room (read migration). An empty or whitespace-only text means no back side and the key is deleted. Only `sticky_note` gains a back side in this release.
2. **Show state.** The confirmed side of a section is one key per shown frame in `meta`: `answers:<frameId>` = `"1"`; hidden is the absent key. One command changes one key in one transaction; no sticker is written. `BoardSnapshot` gains `answersVisible: string[]` (sorted frame ids) read from those keys. The state is board-level, syncs with the document, and is not stored on the widget or in the frame geometry. A frame with no back stickers can still be in the shown state (the design's `shown-empty`).
3. **Which side is drawn.** A pure `sideOf(widget, hasBack, answersVisible)` returns the back only when the widget is a `sticky_note`, `hasBack` is true (a non-empty `${id}#back` text), and its direct `parentId` names a frame whose key is present. `parentId` is the only membership: a table `cell` adds no parent, so a sticker in a table cell follows its table frame. A nested frame uses its own key; the parent's command does not change it. A sticker without a frame or without a back draws the front. The same function serves the screen painter, the PNG/PDF renderer and the cover; the cover always uses the front. New frames, duplicated frames and pasted frames start hidden; a sticker added, pasted or moved into a shown frame draws the back immediately without animation.
4. **Command.** New `board.frame.answers` in `COMMANDS`: capability `["board.facilitate"]`; input `{ frameId: string, target: "answers" | "questions" }`; `validate` rejects extra fields, a missing or non-frame object, and a bad target; `apply` does one Yjs transaction that sets or deletes `answers:<frameId>` and returns `{ id: frameId, frameId, target, changed, count }`, where `count` is the number of direct two-sided stickers at apply time. A command with the already-current target returns `changed: false`, writes no state and emits no domain event; the runner still records the command attempt in its audit row. The runner's `Idempotency-Key` returns the original result on a repeat. No `ifVersion` unless a caller explicitly asks; the last accepted server state wins. A locked frame and locked stickers still participate: the command changes a view, not content, geometry or rights.
5. **API and MCP.** `board.item.create` accepts optional `back` (plain) or `backMarkdown` (rich), not both, only for `sticky_note`; a pair is one transaction and one `board.item.created`. `board.item.update` accepts the same fields: omitted preserves, `null` and `""` delete, a non-empty value creates or replaces; a locked object still refuses the update. `content`/`markdown` remain the front side; `board.text.set` stays front-only in this release. MCP passes `back`/`backMarkdown` through the existing change-set flow and gains no show control and no raw-text access.
6. **Copy, backup, export.** Duplicating or pasting a sticker copies both texts under the new id; the copy follows the destination frame's state. The backup already serialises `texts` and `meta`, so it carries both sides and the shown frames; restore returns the saved state. PNG/PDF use the confirmed side at the moment the export starts; the cover always uses the front. No new backup version.
7. **Audit and analytics.** Every accepted command gets the runner's `board.command` audit row; only a changed command emits one domain event `board.frame.answers` with `{ frameId, target, count }`. The audit row records the frame id as `resultId` and the target, count and `changed` in `after`; no text, frame name or error text enters analytics. The typing audit attributes a `${id}#back` change to the base widget id and the field `text`; it must not treat the suffixed key as an object id.
8. **UI and editor.** The visible side is chosen by `sideOf`; double click and Enter edit the visible side. An editor opened before a command keeps its side and focus until the input ends; after closing it draws the confirmed side without animation and announces the change quietly. A viewer gets no command; the panel shows the confirmed result. The show command is not in the local undo stack; the reverse action is the opposite command. First room open, `prefers-reduced-motion`, a sticker entering the viewport after the command, a drag into a shown frame and a static export all draw the final side without animation.
9. **Out of scope.** Cards, shapes, kanban columns, images and connectors; per-person view, showing by selection, and CSV/Anki export. The design's 390 px sheet and the 220 ms flip are presentation of this model, not separate state.

**Consequences.**

- **Model** (`packages/model`): `sideOf`, `hasBack` and the `answersVisible` type; `readWidget` is unchanged for the front and ignores any stray `back` field. `BoardSnapshot` and every fixture that builds one gain `answersVisible`.

**Amendment (2026-11-27).** The MCP server in this tree exposes `create_cards_change_set`, `create_connector_change_set` and the connector setters; it has no generic sticky-note creation tool. The pair is available through `board.item.create/update`; MCP parity for two-sided stickers is deferred until a generic item change-set exists. This corrects the scope sentence in item 5 and does not change the model, the command or the backup.
- **Document** (`packages/doc`): text helpers gain a key or a back variant; one transaction per edit; `texts` iterators (`sync-edit-audit.mjs`, `store.test.mjs`, backup and export readers) must skip or strip the `#back` suffix.
- **Sync** (`apps/sync`): the `COMMANDS` entry; `validate`/`apply`/`events`; the runner's audit `after`; `commands.test.mjs`, `commands-api.test.mjs` and `iam.test.mjs` for rights, idempotency, repeat and the denied viewer/commentator.
- **Web**: RU/EN strings from the design table; section panel, sticker bar, editor tag, the `presence` notice (10 s, ADR-319) and the 390 sheet; a viewer sees the confirmed side and the status.
- **Canvas and export**: one `sideOf` for screen and export; the fold and the side label are paint-only and never change hit-testing, size, connectors or z-order; the clipped-text mark stays ADR-214 (three dots), not a numeric counter, unless a later ADR replaces it. On the front the 18 × 14 screen plate moves left by the fold size + 4 screen px so the fold does not cover it; on the back it stays at the standard inset and the author line starts after the fold (12 + S + 6). The fold's underside is a 45 % mix of the sticker paper with `paper-cream/50`; its shading and cast use `sticker-fold-shade` and `sticker-fold-cast` (`alpha-umber-28` / `alpha-umber-32`), never literals or theme tokens (ADR-273).
- **Tokens** (`packages/ui`): `ease-flip-in`, `sticker-fold-shade`, `sticker-fold-cast` and their `alpha-umber-28` / `alpha-umber-32` primitives; generated CSS only, no hand edits.
- **Tests**: old sticker without a back; empty draft; formatted back; clipboard/duplicate; backup/restore; PNG/PDF and cover; API create/update with absent, `null` and empty; MCP pair; two clients converge; 1000+ stickers produce one Yjs transaction per command; duration and the text-swap frame measured; `prefers-reduced-motion`.

## ADR-321: `⋯` and right click open one object menu; the properties panel opens only on an explicit action (amends ADR-292, ADR-300)

**Status:** accepted (2026-11-28, owner), T322. The decisions below are the owner's, quoted from the T322 session of 2026-11-28. Owner on the records and the build spec: «ок»; on the properties key: «Клавиша для «Свойств…» — `⌥↵`». Spec: `spec/selection-ui.md` (П1); build: `spec/selection-ui-build.md`; mockups: Figma page «Selection · T322», frame T322-1.

**Context.** ADR-292 made `⋯` on an object bar open the properties panel, and ADR-300 moved shape lift there. Right click opens the command menu. One button therefore led to the screen edge and the other to a menu beside the pointer, and a person could not predict which. The owner, 2026-11-28: «если мы хотим открыть панель свойств и там менять свойства — то это должно быть явным действием».

**Decision.**
1. `⋯` on every object bar opens the same menu as a right click on that object, anchored to the button. A right click on a part of an object (table column or row, kanban column, lane, cell, card) opens the menu of that part: the menu belongs to the deepest selected part.
2. The properties panel opens only explicitly: the menu row «Свойства…», a key, or ⌘K. Owner, answer 1: «пункт «Свойства…», клавишу и ⌘K». The key is `⌥↵` (Alt+Enter, the platform's "properties" convention). ⌘I is italic in the text editor and ⌥⌘I opens Chrome's developer tools, so neither is used. Selecting an object never opens the panel.
3. A bar keeps at most seven buttons including `⋯` (ADR-292, ADR-300 unchanged).

**Consequences.** `useBoardAppState` loses the `⋯ → properties` path; the bars call the menu opener with the bar's anchor. The properties panel keeps its content (ADR-236, ADR-305) but is no longer a step on the way to a command. E2e scenarios that reached a property through `⋯` reach it through «Свойства…». The keyboard matrix gains `⌥↵` with every panel state (delivery-guard, point 4.3).

## ADR-322: Every action on a selection is one registry command; menus are short and composed from `menus.json` (extends ADR-050)

**Status:** accepted (2026-11-28, owner: «ок»), T322. Owner's decisions quoted from the T322 session; spec `spec/selection-ui.md` (П2–П5).

**Context.** Shape lift was renamed, moved out of the bar (ADR-300) and was never in the right-click menu or ⌘K, because it was a control drawn by each surface rather than a command. The object menu reached about 25 rows, five of them disabled, and did not fit a laptop screen. ADR-050 left paste, nudge, connect and edit-text outside the registry until commands could take an argument.

**Decision.**
1. **One command, one name.** Everything a person can do to a selection or its part is a command in the registry (ADR-050) with one `id` and one label in every surface. Commands gain a `kind` (`command` | `toggle` | `value`) so that a value command (shadow level, text size, axis size) can carry its argument. Owner, answer 2: «„Тень“ везде» — lift is called «Тень» in the bar, the menu, the panel, ⌘K, the guide and the tests.
2. **Every applicable command is reachable from the menu and ⌘K.** The bar and the panel are additional entry points. A test fails the build when a command applicable to a context is missing from that context's menu.
3. **Short menus.** At most 12 top-level rows for an object and 8 for a part, separators not counted; submenus at most two levels deep. Owner, answer 3: «12 строк для объекта, 8 для части объекта и можно до 2-х уровней подменю». Related commands are grouped into submenus («Порядок ›», «Поворот ›», «Стиль ›», «Тень ›», «Текст ›»). Commands not applicable to the object are not shown; a temporarily unavailable command is shown disabled only where a person expects it in that place. «Удалить» is last and separated.
4. **Clipboard row.** The object menu starts with one row of four icons: copy, cut, duplicate, copy link. «Вставить здесь» stays in the empty-canvas menu, where it has a target point. Owner: «да» (mockup question 3).
5. **`menus.json`.** One file under `apps/web/src/selection-ui/` lists, per context (object type or part), the bar's ordered command ids and the menu's groups and submenus. Surfaces render the file; they do not decide order. Owner, answer 4: «мой JSON-файлом - ок». People cannot customise menus in this release.
6. **Usage fact.** The product emits `command.run { commandId, surface, objectType, scope, selectionCount }` through `packages/metrics` — no room text, names or ids beyond the command id (spec/metrics.md). Owner, answer 5: «Собирать данные метрики - да». Bars and menus never rearrange themselves from it; it informs edits to `menus.json`.

**Consequences.** New commands: `properties`, `shadow` (value), `text.size`, `text.align`, `text.colour` (value), `kanban.card.add`, and the axis commands of ADR-324. `boardMenu.ts` builds from `menus.json` instead of `COMMAND_GROUPS` and the seven-row split. `elevationMenu.ts`, the shape lift select in `PropertiesFrequent.tsx` and the `showElevation` switch are replaced by the `shadow` command. A JSON-schema test, a reachability test and a limits test run in `pnpm test`. RU/EN guide pages that name «Подъём» or «Lift» change; four e2e scenarios (`cardboard`, `object-panel`, `shapes-kind-drag`, `visual`) look for «Тень»/«Shadow». `METRIC_CATALOG` gains `command.run`.

## ADR-323: Canvas controls are placed by their hit areas; the rotation handle sits outside the bottom-right corner (amends ADR-271)

**Status:** accepted (2026-11-28, owner: «ок»), T322. Owner's decisions quoted from the T322 session; spec `spec/selection-ui.md` (П6); mockup frame T322-2.

**Context.** Controls around a selection were placed by constants. When rotation returned (ADR-271) the round handle took the middle of the top side; the top "+" (ADR-195) was pushed 24 px further out and the object bar's fixed 84 px reserve stopped clearing it, so the bar covered that "+" on every note and shape. T322 stage 1 places the bar against the real hit areas, which moved it 55 px higher. The spec proposed the handle under the bottom side; the mockup showed the conflict moving there, onto the bottom "+".

**Decision.**
1. **Hit areas, not reserves.** The object bar, menus, popovers, the edge "+", resize corners, the rotation handle, section titles, the table badge and the table and kanban headers are placed against each other's hit areas. Hard: no two active hit areas overlap; nothing leaves the visible viewport; the bar never covers edited text. Soft: the bar above, close to the object, on the side it used last time. The bar hides during drag, resize and rotate.
2. **Rotation handle.** The handle is a 10 px circle centred 26 screen px outside the bottom-right corner along the diagonal, with a 24 px hit area; it turns with the object. The top "+" returns to 30 px, and the bar returns to 12 px over it. Owner, answer 1 on the mockups: «ок» (variant А′).

**Consequences.** `rotationHandle` and `rotationHandleAt` change; `edgeContinueTargets` loses the extra 24 px for rotatable objects; `selectionControlAreas` (T322 stage 1) follows automatically. The invariant test `barClearance.test.ts` gains the corner handle and keeps its nine cases; a new invariant covers every control pair on a small (60 × 60), a rotated (45°) and an edge-of-viewport object. Visual baselines with a selected note or shape change.

## ADR-324: Table and kanban axes share one mechanism; insertion hints appear on intent; every kanban cell accepts a new card (amends ADR-311, ADR-195)

**Status:** accepted (2026-11-28, owner: «ок»), T322. Owner's decisions quoted from the T322 session; spec `spec/selection-ui.md` (П7, П8); mockup frames T322-3 and T322-4.

**Context.** A table column was added with a "+" on a boundary or «+ Колонка» at the end; a kanban column only with «Добавить колонку справа» in its header menu or a button in the properties panel. The same move was called «Переместить» and «Перенести». «+ Колонка», «+ Строка» and the boundary "+" stayed visible while the table was selected. An occupied kanban cell had no "+", so a second card came only from duplication or the card tool.

**Decision.**
1. **Axes.** Table columns and rows and kanban columns and lanes are axes with the same commands, labels and order: «Переименовать», «Вставить слева/справа» (сверху/снизу), one row «← Влево · Вправо →» (↑/↓), the axis's own commands, «Удалить …» with the existing confirmation of a non-empty axis. A table axis's own commands: «Размер…» and «Ещё ›» (duplicate, vertical header). A kanban column's own: «Цвет ›», «Лимит WIP ›». The second kanban axis keeps the name «дорожка».
2. **Size returns to the axis menu.** «Размер…» opens the existing size popover (`AxisSizeControl`): Auto or Manual, and a numeric field (columns 120–2400 px, rows 72–2400 px) for a value typed by hand. Owner, answer 2: «да, но размер нужно еще иметь возможность менять значение вручную». This reverses the removal of the size row in ADR-311; resizing by dragging a header boundary and Size in table Properties remain.
3. **Hints on intent.** The boundary "+" appears while the pointer is over that boundary; «+ Колонка» and «+ Строка» at the table's ends appear while the pointer is over that end or the last axis is selected; an empty container (a table with no rows, an empty kanban cell) shows its hint always; without hover (touch) hints show while the container is selected. «+ Колонка» and «+ Строка» leave the section bar. Owner: «ок».
4. **A new card in any cell.** Under the last card of the hovered cell a ghost «+ Карточка» row appears; the cell's menu has «Добавить карточку». Every cell keeps room for that row, so a lane is one row taller than its cards. Owner: «ок».

**Consequences.** Table axis actions move from `TableHeaderLayer.tsx` and `TableCellMenu.tsx` into registry commands shared with `KANBAN_COMMANDS`; `section.axis.moveToLeft` and its «Перенести» siblings are retired. Kanban gains `kanban.column.insertLeft` and `kanban.lane.insertAbove`. The kanban layout adds the add-card row to the lane height, which changes kanban baselines, templates' heights and PNG/PDF export; card placement in the matrix is unchanged (ADR-006). Visual baselines of the table section bar change.

## ADR-325: Space peeks at one sticker’s back side for one person, never for the room

**Status:** accepted (2026-11-29, owner: «начать с A»), T325. The owner chose between a personal peek (A), showing one sticker to the whole room (B) and a quiz mode with next/previous (C) in the T325 session: «начать с A».

**Context.** ADR-320 shows answers by section: one `answers:<frameId>` state, one command, one audited change, and every direct two-sided note of that section turns. A facilitator working card by card could not look at one answer without showing the whole section, and a person reading a room could not check one answer privately. ADR-320 §9 deliberately kept per-person view and showing by selection out of the first release.

**Decision.**
1. **One key, one sticker.** `Space` on exactly one selected two-sided sticker toggles a preview of its other side. It is a read: no Yjs write, no server command, no audit, no rights check beyond the room already being visible. It works in a read-only room.
2. **Personal.** Other clients, the room’s confirmed side, PNG/PDF, the cover and a backup never see the preview. The confirmed side stays whatever the section command made it.
3. **It ends** on `Space` again, `Escape`, a selection change, opening an editor, a room change, the sticker losing its back, or any confirmed side change. `Escape` closes the preview before it drops the selection.
4. **It says so.** While the preview is on, the selection badge names the previewed side and adds «Видно только вам» / “Visible only to you”; the same text is a polite live region.
5. **No animation.** The preview changes at once; the 220 ms turn belongs to the room’s confirmed change (ADR-320 §4).
6. **Out of scope.** Showing one sticker to the whole room (B) and a quiz mode with next/previous (C) need their own records, rights and audit rules.

**Consequences.** A new `apps/web/src/peekStore.ts` holds the local peek and notifies its few readers (painter, selection badge, development probe) — the same small-store pattern as the image viewer. `useBoardKeyboard` handles `Space` before the write gate and closes the peek on `Escape`; `useCanvasPainting` passes a local `side` override to the sticky painter; `paintSticky` prefers it over the confirmed side and suppresses the room’s turn for that note. `__remo.peek` exposes the local state to browser tests. The help article `objects.back` explains the key and the “only you” badge. No change to `answers:<frameId>`, the server command, the audit trail or export.

## ADR-326: A quiz is a presentation of one section’s cards, one at a time

**Status:** proposed (2026-11-30, owner: «приступай»), T326. Variant C of the T325 decision, deferred by ADR-325 §6. Owner’s words: «Режим квиза — активная карточка, Пробел — показать/дальше, стрелки — следующая». Scope: a frame’s direct two-sided stickers (`sticky_note` with a back, ADR-320 §3), on screen, in a room.

**Context.** ADR-320 flips a whole section with one audited `answers:<frameId>` command, and ADR-325 added a private peek at one sticker. A quiz needs a third shape: the room watches one card at a time, the presenter asks, reveals that card’s answer and moves on. The section command cannot do it — it reveals everything and writes board state; the peek is invisible to the room and belongs to one person.

**Decision.**

1. **A quiz is a presentation, not a second presenter.** It uses the presentation state in awareness (ADR-108, ADR-152): one `presenting` payload, one presenter bar, one join/follow flow, the same camera fit. The payload gains two optional fields, `cardId` and `reveal`; old clients ignore them and see the owning frame, as before. There is one “now showing” state per room and one presenter.
2. **Steps are the section’s cards.** The quiz of a frame is its direct two-sided stickers, taken in reading order: rows from top to bottom, cards from left to right inside a row, where a row is a group whose vertical centres differ by less than half the smallest card height. One-sided notes, nested frames and table cells are not steps. The order is derived from geometry on every client, never stored — the rule the table axes follow (ADR-200).
3. **The reveal is view state.** `reveal` in awareness draws the active card’s back on every client that watches, and draws the front while it is false — the question is always the front, even when the section’s confirmed side is the back. Nothing is written to `answers:<frameId>`, no command runs, no audit row appears, and the reveal never reaches PNG/PDF, the cover or a backup.
4. **Keys belong to the quiz while it runs.** Presenter: `Space` reveals the answer, a second `Space` moves to the next card; `→`/`↓`/`PageDown` next, `←`/`↑`/`PageUp` previous; `Escape` ends the quiz. The handler runs in the capture phase and stops these keys, so a card change never nudges a selected object and `Space` never opens a personal peek. A follower has no keys except leaving their own watch.
5. **Entry and rights.** The section bar gains «Квиз» beside «Показать ответы всем», shown to a facilitator when the section has at least one two-sided card. Starting needs `board.facilitate`, the same capability the presentation needs; a viewer sees no button and can only watch.
6. **It ends** on `Escape` or «Завершить», on another presentation step, on losing the socket, on a room change, and when the active card or its frame disappears or loses its back. A card that leaves the section is skipped; an empty quiz does not start.
7. **Instant.** The reveal has no turn; the 220 ms turn stays the section command’s (ADR-320 §4).
8. **Out of scope.** Shuffled order, scoring, per-card timers, a quiz private to one viewer, and exporting a deck.

**Consequences.** New `packages/doc/src/quiz.ts` with `quizSteps(board, frameId)` and a test beside it; `presence.ts` parses `cardId` and `reveal`. `usePresentation` gains the card step source, the reveal and the keys; `PresentationLayer` shows the card counter and the reveal button. A small `apps/web/src/quizStore.ts` carries the active card and its side to `useCanvasPainting` (the `peekStore` pattern, ADR-325) so the painter needs no awareness knowledge. `SectionAnswersBar` gains «Квиз», and a small start request connects it to the presenter. RU/EN strings, a help paragraph in `facilitation.answers` and a guide paragraph follow the feature; `e2e/quiz.spec.ts` covers the presenter, a second page, the reveal, the keys and a viewer. No change to the command layer, the audit trail, `answers:<frameId>`, export or backup.

## ADR-327: A double-click on empty canvas adds a sticker in any room

**Status:** accepted (2026-12-02, owner: «после того как на холсте есть хотя бы один элемент — двойной клик на холсте уже не срабатывает, похоже на багу»), T327.

**Context.** The empty room has taught the gesture since ADR-197 and the one-time hint registry (ADR-266 §6): a double-click on the canvas places the first sticker and opens it for typing. The code made that literal — `widgets.length === 0` — so the same gesture stopped working the moment the room had one object, and nothing told a person why. The onboarding plate promises a gesture the product then ignores; it reads as a broken control, not as a deliberate limit.

**Decision.**

1. **The gesture works everywhere.** A double-click where no object, connector, group member, frame label or kanban cell owns the point creates a sticker at that point and opens its editor — in an empty room and in a full one.
2. **Precedence is unchanged.** An editable object under the pointer opens its editor, a connector opens its label, a group member becomes the selection (ADR-047), a frame label renames the section, a kanban cell adds a card, and an armed creation tool owns the gesture. Creation is the fallback when nothing else claims the point.
3. **The existing rules create the object.** The sticker follows the frame under the point by the membership rule, one undo removes it, an empty sticker left untyped disappears when the editor closes, and a read-only room creates nothing.
4. **The empty room keeps its plate and its hint.** They teach a gesture that now works for the rest of the room's life; the help text says so. No second hint, no new onboarding.
5. **The callback keeps its job, not its old name.** `onCreateFirstSticker` becomes `onCreateSticker`; the name said "first" and that is no longer the rule.

**Consequences.** `apps/web/src/gestureDoubleClick.ts` moves creation from the top guard to the fallback after the kanban branch; `gestureTypes`, `gestureEnv`, `BoardCanvas` and `BoardApp` follow the rename. `e2e/empty-room.spec.ts` keeps the empty-room case and gains a room with an existing object. Help `room.hints` and the guide's canvas page describe the gesture without the "first" limit.

## ADR-328: Room handoff feedback — the header names commenting and a plan refusal keeps the invitation

**Status:** accepted (2026-12-02, owner: «ADR-328 - принято»), T328. The branch was written against the tail of ADR-325; renumbered after ADR-326 (quiz) and ADR-327 (double-click) landed on main.

**Context.** A commenter can discuss a room while its header says “View only”. A plan refusal on a room invitation can surface as a generic request failure.

**Decision.** Show comment access in the read-only header when the access response grants commenting. Present structured plan refusals from the sharing dialog through the existing plan notice and billing entry point.

**Consequences.** The server continues to decide access. The dialog preserves the intended role when an invitation is refused.

## ADR-329: An external MCP session can append to one room

**Context.** Seed a product feature map from an external AI session, then let a collaborator give another session enough context to extend the map.

**Decision.** A room manager issues and revokes an opaque grant for one room. It expires after one hour by default and at most 24 hours. Store its hash. The modes are append and read plus append. Recheck the issuer's current room management and editing rights on every request. Keep the existing agent key and integration token contracts. The local stdio server selects this mode through `REMO_ROOM_TOKEN`, held in its environment.

The scoped service uses `GET/POST /boards/:id/external-agent-grants`, `DELETE /boards/:id/external-agent-grants/:grantId`, `POST /external-agent/append` and `GET /external-agent/objects`. The two data routes derive their room from the grant. Grant creation accepts `{mode, expiresInMinutes?}`, returns `{grant, secret}`, and lists return `{grants}`. The modes on the wire are `append` and `read_append`. List records include ID, mode, expiry and revocation. Append accepts `{objects, connectors?}` and an `Idempotency-Key`. Objects use client-local `id`, type, x/y, optional width/height/content and optional parentId. Links use local `from` and `to`; parent IDs must refer to a frame in this package. The result maps client IDs to new room IDs. Read returns `{objects, nextCursor}` and accepts cursor and limit. Expose precisely the corresponding MCP tools and keep the existing agent tools in their own mode.

Validate the complete package before committing a single room update. Reuse normal item and connector semantics. Bound package and read page sizes. Audit issuance, revocation and data use without logging the secret or document content. Access remains unavailable after revocation, including retries. Incremental collaboration projects current room objects from the live document. A legacy room merge removes grants belonging to the deleted duplicate, keeping grants on the surviving room.

## ADR-330: Open external room access from Invite and authenticate the stage edge

**Context.** Room managers look for access controls under Invite. On the test stand, nginx needs the Authorization header for the tester's HTTP Basic credentials while the room API ordinarily uses it for the bearer grant.

**Decision.** Invite opens the existing external-agent command when that command is available. For a stage room behind HTTP Basic, the local MCP client can send the tester's credentials over HTTPS in Authorization and the room grant in X-Remo-Room-Token. Only the two room data routes on a stage installation accept this combination. The normal bearer contract remains available. The stage edge continues to require its own credentials.

**Consequences.** Stage testers configure their private edge credentials locally. Browser-issued grants and the room's permissions, expiry and revocation work the same way on both transports.

## ADR-331: Paid organisations connect external MCP clients over HTTPS

Room managers can connect a client by copying the room's HTTPS MCP URL and authorizing it in a browser. The client uses Streamable HTTP. OAuth authorization code with S256 PKCE binds the consent to the requesting client, redirect URI and room resource. A manager selects the scope and lifetime. Room tools operate through the grant and the existing room command and audit paths. The room organisation's integrations entitlement applies at issuance and use, including local stdio access. Managers can still list and revoke grants after downgrade. Installations with billing disabled follow the existing self-host entitlement. The skill is publicly distributable independently of room access.

A consultant can start OAuth and send a separate approval link to the room manager. The original browser receives the callback after approval. Schema 46 binds the one-time authorization to a single grant across replicas. A billing freeze preserves the manager’s ability to inspect and revoke grants. On stage, machine discovery, registration, token exchange and the protected room resource pass the HTTP Basic perimeter. Browser consent and approval remain behind it.

## ADR-332: External agents review the canvas and repair their own additions

New room grants allow reading, rendering, appending and correcting objects created through that grant. Earlier grants retain their original scope. Corrections compare the observed object revision and preserve human edits. A room or frame render is returned as MCP image content for visual review.

## ADR-333: A room version is an immutable snapshot, never a branch

**Status:** accepted (2026-12-04, owner instructed the branch to be merged into main). Scope: the first delivery of «Версии комнаты» (`remuka-internal/spec/canvas-versions-ux.md`).

**Context.** A team agrees a decision on the canvas and needs to return to exactly that state later, while the live room keeps moving. Treating each saved state as a room would create branches, merges and conflicts. The owner chose a snapshot model and named the boundaries. On images: «Да в Д1». On deletion: «нужно еще добавить возможность удаления версии автором». On creating a room from a version: «Как «Создать копию»». On notifications: «Уведомлять не будем». On plan limits: «нет».

**Decision.**

- **A version is a record, not a room.** A row in `board_versions` holds `org_id`, `board_id`, `name`, `created_by`, `created_at`, `state bytea`, `frame_count` and `file_ids uuid[]`. `state` is the authoritative Yjs document encoded at save time. The row has no own grants, links, participants, socket or title. There is no update path: a saved version never changes, and deleting it is permanent.
- **Saving.** Requires `board.edit` and `boards.versions_enabled = true`. The server flushes the live room, encodes one state update, counts frames and collects the image `fileId`s the document references. The response is the list summary.
- **The room flag.** `boards.versions_enabled boolean not null default false`. Toggling requires `board.manage` (owner or co-owner), takes effect immediately, and only controls saving new versions: existing versions stay readable and copyable either way. A room created from a version starts with the flag off.
- **Origin label.** `boards.version_origin jsonb` keeps `{versionId, versionName, savedAt}` for a room created from a snapshot. The label survives deletion of the version as plain text; it is never re-read from the version row.
- **Reading.** List, open and export require `board.read` on the room. A public link is never a source for versions: the link visitor gets no list, no snapshot and no export. Every open re-checks current access, so revoking access also closes historical links.
- **Deleting.** Only `created_by`, and only while that person still has access to the room. Hard delete, audited. Room owners cannot delete someone else's version in this delivery; that remains an open question.
- **Creating a room from a version** reuses the copy path of ADR-083: requires `board.manage` — the effective rule of the existing «Создать копию» path, which is owner and co-owner in the product and in its test; ADR-083's wording says `board.share`, and this delivery follows the shipped behaviour rather than widening copying to editors. It copies the snapshot into a new board, copies the member, team and organisation grants, never copies the link, makes the creator the owner, and stores the origin. The call accepts an idempotency key recorded in `board_version_copies (version_id, actor_id, idempotency_key, board_id)` with a unique key, so a retry returns the room created by the first attempt. The source room is untouched.
- **Viewing is local by construction.** The viewer route (`?room=<id>&version=<id>`) loads the snapshot into a detached `Y.Doc` and never joins the live room socket, so no write into the live document is possible through the viewer. It has no toolbar, participants, facilitation, agent or invite. Pan, zoom, selection without resize handles and copy work; paste and every edit do not. Escape returns to the live room.
- **Copy and paste** stay the existing `remo/fragment` clipboard (ADR-023). Components are copied with their contents and internal connectors, ids are remapped, the paste cascades and selects the roots. There is no second transfer mechanism and no merge.
- **Images outlive the live document.** `file_ids` holds the image files the snapshot needs. The files collector treats a file referenced by any version as used, so deleting the picture from the live room does not remove it from an old version. Deleting a version releases its hold; the file is collected only when nothing else references it.
- **Audit and events.** `version.saved`, `version.deleted`, `version.roomCreated`, `room.versionsToggled`. Payloads carry ids and counts, never the name or the content.
- **API.** `GET /boards/:id/versions` (list), `POST /boards/:id/versions` (save), `GET /boards/:id/versions/:versionId` (metadata), `GET /boards/:id/versions/:versionId/state` (snapshot bytes), `DELETE /boards/:id/versions/:versionId`, `POST /boards/:id/versions/:versionId/duplicate`. All are session routes; integration tokens are not widened.
- **Schema.** `SCHEMA_VERSION` 47 → 48 for `board_versions`, `board_version_copies` and the two board columns. Both new tables are tenant tables keyed by `org_id` and join the RLS inventory; the legacy room merge treats `board_versions` as a simple board table so an encoded duplicate still merges, and account deletion keeps `board_versions.created_by` as a historical reference.
- **Out of scope for this delivery:** renaming versions, restoring a version into a live room, merging rooms, MCP or agent access to versions, notifications, plan limits, and an owner deleting another author's version.

**Consequences.**

- Storage grows by one full document state per version. Nothing is shared between snapshots in this delivery; a later delta or packing decision must not change what a version resolves to.
- The viewer cannot corrupt the live room by design, so it needs no write permission, no socket and no undo.
- A version survives changes in access, room copying and image deletion, and disappears with its room (cascade) or when its author deletes it.
- Versions are not part of the room backup (ADR-085): a backup restores the live room, not its history.
- Tests: saving is refused without edit or with the flag off; every role and the public link are checked for list, open, delete, duplicate and export; the flag needs `board.manage`; the file collector keeps a version-only image and releases it after deletion; the viewer route cannot write; a duplicate retry returns the same room; an old percent-encoded room still merges.

## ADR-335: Compress versioned JavaScript and CSS at the web origin

**Context.** Versioned assets already use immutable caching. The container
origin can serve JavaScript and CSS uncompressed when the edge leaves
compression to nginx.

**Decision.** Enable gzip for JavaScript and CSS in the existing asset
locations. Vary responses by Accept-Encoding and retain the cache and
security headers. In the container, allow gzip on proxied asset requests
so a Via header does not disable compression.

**Consequences.** Compatible clients transfer fewer bytes on a cold visit.
Compression is scoped to build assets. The API and WebSocket locations
retain their existing behavior.

## ADR-336: A room has one address the owner can change

**Status:** accepted (2026-12-06, owner instructed the implementation)

**Context.** A room is opened today at `/?room=<boardId>` (ADR-069). The address is not a
secret and never was: access is decided per request by `accessForBoard`. The id is already
readable — `boardIdFor` keeps the title (Cyrillic included) and appends eight hex
characters — but it is immutable, because it names the Yjs document, grants, versions,
external-agent grants and audit rows. The owner asked for a readable address, the ability
to change it while knowing earlier copies stop working, and no compatibility with
`?room=`. The owner also asked for temporary aliases.

Three facts shape the decision:

1. **A slug is not a capability.** ADR-069 removed the per-copy token model. A readable
   slug adds no security; it removes obscurity. The security gain is elsewhere: the share
   surface must state what the link grants before it is copied.
2. **The id cannot become the address.** It is the key for versions (ADR-333), grants,
   sockets and MCP. Changing an id would break all of them. A separate, mutable address is
   required.
3. **The proposed `/g/<code>` is not an alias.** A link with its own role, expiry and
   revoke is a second grant model, not a short URL to the existing public link. That
   reverses ADR-069 and belongs in a separate decision.

**Decision.**

- **One public address.** A room is opened at `/r/<slug>`; nothing else. `?room=` is
  removed from the product: it is no longer emitted, parsed or documented. The immutable
  `boardId` stays the internal key for the document, grants, versions, sockets, MCP and
  audit. The browser resolves the address once at boot and then uses the id exactly as
  today.
- **One address registry.** `board_addresses (slug text primary key, board_id text
  references boards (id) on delete set null, created_at timestamptz, retired_at
  timestamptz)` is the only place an address lives. A current address is a row with
  `retired_at is null` and a non-null `board_id`; a partial unique index on `board_id`
  where `retired_at is null` allows at most one current row per board. A row whose
  `board_id` became null because the room was deleted is a tombstone as well. `slug` is
  unique per installation, case-insensitive by normalization. Uniqueness is enforced by
  the primary key and the current-address index; the read before a change only produces a
  friendly refusal, never the guarantee.
- **Format.** Lowercase ASCII: `[a-z0-9]` and single hyphens, 3–64 characters, no leading
  or trailing hyphen. A small reserved list (`new`, `settings`, `invite`, `claim`,
  `unlock`, `api`, `assets`, `operator`, `guide`, `legal`, `login`, `signup`) is refused.
  Unicode is refused; a generated address is transliterated by a fixed table in the
  repository, not a locale library, so the same title yields the same address on every
  host, and a Russian title yields a URL that survives chat, mail and QR codes without
  percent-encoding.
- **Generation.** On creation the server makes
  `<transliterated-title>-<five random characters from a 31-symbol alphabet>` (no 0/o,
  1/l or i), truncated so the whole is at most 64. The random part is what lets two rooms
  share a title. A collision retries the suffix; creation never fails because a name is
  taken and never renames an existing room. A repeated creation with the same id returns
  the existing room unchanged. A title with no transliterable characters becomes
  `room-<suffix>`. A created address never changes when the room is renamed.
- **Changing.** `board.manage` (owner or co-owner) sets the address from room settings.
  The new slug is exact: if it is taken or retired, the answer is 409 with up to three
  free suggestions; the server never silently appends a suffix to a chosen name. The old
  row is retired in the same transaction and is never issued again while the installation
  lives, so a link from an old chat cannot open a different room. Retired and deleted
  addresses answer exactly like an unknown one: 404, no title, no redirect. The change is
  audited (`board.addressChanged`, old and new slug) and changes no grant, password,
  expiry or visibility.
- **Resolution ends in the existing decision.** `GET /api/rooms/:slug` is the public
  entry. It resolves the address to the board outside the tenant context (the same
  bootstrap role as `boardOrg`), then calls `accessForBoard`. It returns the board id only
  when the viewer may open the room; a password-protected link answers 401 without the id,
  an inactive or unknown address 404 without the id, a suspended organisation 403. It
  implements no access rule of its own. `POST /api/rooms/:slug/link/unlock` and
  `POST /api/rooms/:slug/claim` are the password and claim steps keyed by the address, so
  the gate works before the id is known. The id never reaches a visitor who has not been
  admitted: a guessable address must not disclose a title. There is no public "is this
  address free?" endpoint: free suggestions are returned only to a manager changing an
  address, and the public entry answers 404 uniformly for unknown, retired, inactive and
  expired addresses.
- **The share surface states the access.** The link row shows `/r/<slug>` and one sentence
  derived from the current link state: who can open it, whether a password is required and
  when it expires. Copying never mints a secret, and the client does not build an address
  from the id: the access response carries the address. This sentence, not the slug, is
  the safety improvement.
- **The address is a locator, not a grant.** Disabling the link, changing the password or
  expiring it still decides access. Changing the address is not a revocation: members keep
  their grants, and the old URL simply stops resolving.
- **Search engines.** `/r/` is served like `/operator/` with `X-Robots-Tag: noindex` and
  `Cache-Control: no-cache`, so a room name in an address is not indexed. A future public
  directory would need a different decision.
- **Schema and backfill.** Schema 48 → 49 adds `board_addresses` and its current-address
  index. The table is not a tenant table and does not join the RLS inventory: it is the
  pre-tenant public lookup, holds only an address and a board reference, and never a
  title. It is granted to the application role like the other installation-level tables.
  Every existing board is backfilled with its transliterated title; a taken name gets the
  random suffix. The step is idempotent and also repairs a room created by a path that
  missed the registry; a board without an address after migration is a migration failure.
  Every creation path (new room, copy, room from a version) writes the address in the same
  transaction, and the current-address index makes a missed path visible. Board summaries
  (the directory, the organisation list, storage and the home feed) carry the current
  address, so the client draws a link from the answer it already has; only a cross-room
  object link stores an id and asks the access route once.
- **Removal of the old format.** `roomFromUrl` stops reading `?room=`; `App` boots a room
  from `/r/:slug`; version links become `/r/<slug>?version=<id>`; the directory, the home
  feed, invitations, the storage panel, the copy-room result, the operator paste field,
  the share dialog, help, guide and browser acceptance use the new address. The operator
  console may still accept a bare id for its internal action, because it is not a public
  address. The MCP consent screen keeps the board id on its own route; it is a grant step,
  not a room link.

**Out of scope.** Temporary aliases (`/g/<code>`) and per-invitation links. The existing
public link already carries a role, a password, an expiry and one revoke switch, which
covers a time-boxed review for everyone who has the link. A link that can be revoked for
one invitee is a second grant model: it reverses ADR-069 and needs its own
role/expiry/revoke/audit rules and its own ADR. It is not a side effect of the address. If
the product needs it, that ADR comes before the code.

**Consequences.**

- The promise in ADR-069 is narrowed, not deleted: the same address keeps working until
  the owner changes it, and a change intentionally voids every earlier copy. The dialog
  says so before saving.
- A readable address is easier to guess than an id with a random suffix. Rooms whose link
  is off stay closed and the resolver answers 404; rooms with the link on were already
  open to anyone with the address. An owner who wants an unguessable address keeps the
  generated suffix or chooses a neutral one.
- A stable address cannot depend on `visibility`: "neutral for closed rooms" would make
  almost every new room neutral, because a room is private when it is created. A room gets
  one address at creation; privacy is handled by the link switch and, if wanted, by an
  explicit neutral address.
- Every copied link is a value the owner can invalidate by changing the address. There is
  no "rotate the link" button: the address and the access stay separate, exactly as
  ADR-069 separated the link from a token.
- Tombstones grow by one row per address change. They are tiny and indexed by the primary
  key; a deployment that changes addresses constantly may need a retention rule, which
  would be a separate decision. A deleted room leaves its address row with no board, so an
  old URL can never resolve to a different room. Account deletion keeps that row without
  the board: the slug is a public URL, not room content, and retaining it is what prevents
  a later room from inheriting an old link. If legal review treats the string as personal
  data, the erasure path must replace it with an opaque tombstone — a separate decision.
- Removing `?room=` is a mechanical but wide change: the web client, the browser
  scenarios, four guide pages and `spec/IAM-v1.md`. Old links, bookmarks and version links
  stop working, as the owner accepted; rooms remain reachable from the home.
- The room id is still derived from the title and appears in API paths, logs and agent
  grants. The public address is the only user-facing name; making the id opaque is a
  separate cleanup.
- Tests: a generated address is ASCII, unique under the same title and never blocks
  creation; rename leaves it alone; owner and co-owner can change it, editor and viewer
  cannot; a taken or retired slug is refused with suggestions and the old one still 404s;
  a retried change is one audited action; the resolver returns the id only for an admitted
  viewer and never for a password-protected, expired or disabled link; unlock by address
  works; a version opens from `/r/<slug>?version=`; an old slug after a change returns 404
  with no title; two concurrent changes to the same slug leave one winner; backfill gives
  every existing board one unique ASCII address; a deleted room's address does not resolve;
  no room link emits `?room=`.

## ADR-337: A deck is a room mode with one format, one paper and a clean stage

**Status:** accepted (2026-12-06). Owner decisions, corrected after the code audit:
clean stage for deck slides, deck-level format, one deck paper, agent corrections in
place, multi-page PDF. Scope: the first deck release; the UI brief is
`remuka-internal/delivery/deck/DESIGNER-BRIEF.md`. Supersedes the open questions in
ADR-200 §“notes” and the deck-export line in ADR-326 §8.

**Context.** Presentation already has the right skeleton. The order is document state
(`presentation: Y.Array<string>`, ADR-108) with `presentation_configured` separating “never
edited” from “deliberately empty” (ADR-165); the live “who is presenting” state is
awareness, one presenter at a time (ADR-152); any widget can be a slide, a table section is
shown cell by cell and a quiz card by card (ADR-200, ADR-326). The camera fits a slide
locally, so followers never mirror a pixel viewport.

What is missing is the product around that skeleton: a slide has no format or quiet stage,
a deck has no notes, paper or layouts, and an agent cannot read or reorder a deck, write
Markdown, name an object or place a picture. The owner’s answers and the code audit changed
three parts of the earlier plan:

1. A per-frame `format` field duplicates geometry and fights resize, rotation and
   `growFramesAround`; one deck per room needs one format, not a field per frame.
2. A frame does not paint `style.fillColor`. `groundOfWidget` always reads `palette.paper`
   for a frame and its children, so a paper stored in the frame would not colour the slide
   or set Auto ink. A deck paper has to be a render context; bulk repainting frame fills
   would be a content mutation with locks and undo.
3. A `#notes` text is not free: audit, clipboard, backup restore, deletion and the agent
   revision all read `texts` keys. Without one registry the notes are orphaned, dropped on
   restore or silently overwritten by an agent.

**Decision.**

- **One deck, one format.** The deck is a room mode, not an entity: `presentation` plus
  `presentation_configured`, one deck per room. `meta.deck_format` is `"16:9"` (default) or
  `"4:3"`; the canvas size is 1920 × 1080 or 1440 × 1080. The format is chosen in the deck
  panel; the slide inspector shows it and changing it changes the deck, not one frame. A
  new slide is a free frame created at the deck size. Any widget can still be a slide
  (ADR-165): a sticky, a card, a table section or a frame of another size is fitted into
  the deck format on the stage and the page. A slide frame that no longer matches the deck
  size is flagged in the panel with “Привести к формату”, which resizes the frame; children
  are not scaled automatically. There is **no** per-widget `format` field and therefore no
  new widget field, read migration or resize/rotation guard.
- **Order is still the document.** `presentation` remains the only order and
  `presentation_configured` the only “edited” flag. The client writes the array locally as
  today; the server exposes `board.deck.order` with the whole list for agents and API
  callers, validates existing ids, de-duplicates, sets the flag and audits one action. A
  missing slide is skipped on read; the order is not rewritten by the reader.
- **Notes are one more text, not a new object.** A slide’s notes are a plain text under
  `texts[<id>#notes]`; the key belongs to a small extra-text registry beside `#back`
  (ADR-320). `readWidget` materialises `notes?: string` without storing it; the registry is
  taught to audit, clipboard, backup restore, deletion, card conversion and the external
  agent revision, so notes survive copy/restore and cannot be silently overwritten. Notes
  are edited with `board.edit`; the UI shows them only to editors and the presenter. They
  are in the room document, so anyone with room access, including a public-link visitor,
  can read them by inspecting the document. This is the v1 limit; private notes need a
  server table and a separate ADR.
- **One deck paper, six presets later.** `meta.deck_paper` names the paper; the first
  release ships one built-in paper (the light content paper). The paper is a **render
  context**, not a fill stored on objects: the frame painter paints a slide with the deck
  paper, `groundOfWidget` resolves the deck paper for a slide frame and its children, and
  the stage and PDF use the same value. Auto ink therefore keeps contrast on light and dark
  paper. A theme change is one meta write and repaints every slide without touching object
  fills, locks or undo. The six paper presets are a later addition to the same table; the
  accent is a layout value applied at creation and is not a live role, so existing accents
  keep their colour when the paper changes.
- **Layouts are data, not components.** `@remo/deck` is a plain `.mjs` + types package, like
  `@remo/agent-plan`, so the sync service and the web app read one source. It owns the
  format sizes, the paper table, eight layout records (title, section, title+text, bullets,
  two columns, image+text, big number, quote), one generic builder, `nextSlidePosition` and
  the deterministic checks. A layout record carries slot boxes, types, limits and RU/EN
  labels; the builder returns plan objects (absolute boxes and text) that the web applies as
  ordinary widgets and the server applies through the existing creation commands. The type
  scale is 88 / 56 / 40 / 28 with a 120 safe margin. Text limits are validated with a
  conservative em estimate, not exact server font metrics: the shipped woff2 assets are
  split by script and `loadFontsFromDir` silently falls back for mixed Cyrillic/Latin, so
  exact wrapping is a browser/`render_view` check, not a server promise.
- **The stage is a clean render scope.** When the presenter shows a deck slide, the canvas
  renders the deck paper, the slide’s own subtree and the presenter’s cursor. It does not
  render the grid, the frame body border, the frame label, selection handles, lock badges,
  comment pins, reactions or other participants’ cursors. The slide is fitted into the safe
  area; the presenter gets a presenter bar (previous/next, counter, notes, full screen,
  stop) and the audience gets no chrome except a small “Выйти”. A table step keeps its cell
  and header focus; a quiz step shows one card. The stage is the existing presentation
  with a filtered widget list, `grid: "off"`, the deck paper and a `stage` flag that
  suppresses frame chrome — not a second renderer. Full screen, “present from this slide”,
  late join and the single-presenter check sit on the existing awareness state. Board
  presentations of non-deck objects keep today’s behaviour. For deck slides the presenter
  does not edit live and comments/cursors are hidden; this **amends ADR-108** (“the
  presenter may edit live; the presenter’s cursor remains visible”) and **ADR-114**
  (“presentation shows the current slide’s comments”) for the deck mode only. The
  presenter’s cursor stays visible to the audience.
- **Agents read with tools and write through the existing doors.** `list_slide_layouts`,
  `get_deck` and `check_deck` are read tools, not commands: a command registry writes audit
  rows, and a read must not. `add_slides` builds an append package and goes through the
  existing `append_objects` path, so it inherits the in-document receipt, the HTTP
  idempotency key, the all-or-nothing staging and the 200-object cap; it does not become a
  third writer. `set_deck_order` and `set_slide_notes` are new commands. `append_objects`
  and `update_objects` open `markdown`, `name` and `style`; an image is a separate
  `create_image` path over `board.image.create` with an existing `fileId` (no upload), and
  `read_objects` exposes `fileId` so an agent can reuse a room picture. The MCP schema and
  the grant mode are the only gates, and a write tool is never exposed in `read_append`.
  An agent corrects its own slide through `update_objects` with `expectedRevision`
  (ADR-332); it never edits a human object. A full layout replacement is out of v1; if a
  later version adds it, the old frame remains on the canvas unless an owned-delete lands.
  This narrows the owner’s “old frame stays” to a future rebuild case; content corrections
  no longer create a second frame.
- **PDF is a handout, not a recording.** One page per slide in deck order; page size is the
  deck format / 2 pt (16:9 → 960 × 540 pt = 13.33 × 7.5 in, 4:3 → 720 × 540 pt), the
  picture is rendered at 2× and the page size is passed explicitly, not derived from the
  pixel size. A table slide is one page with the whole table; a quiz slide is one page with
  the **questions only**, even if the room has revealed answers. Notes, comments, cursors
  and the presenter bar are never in the PDF. The export uses the existing export job,
  entitlement and audit with a new `deck` scope; progress is per page and cancellable. The
  agent cannot export a PDF. The quiz rule follows ADR-326 §3 (“the question is always the
  front”); it is a deliberate deck-handout exception to ADR-320 §6, where a board export
  uses the section’s confirmed side.
- **Lifecycle is part of the feature.** `#notes`, `deck_paper`, `deck_format` and
  `presentation_configured` survive backup and restore; restore’s meta allow-list and text
  branches are extended, and the existing `#back` orphan is fixed by the same registry.
  Clipboard and deletion know both suffixes; `objectRevision` hashes notes, so an agent
  cannot overwrite a note it did not observe. `format` is not in the document, so no schema
  or projection change is needed for it; `get_deck` reads the two meta values and the
  order. No database schema version bump.
- **Access is still decided on the room.** Deck edits (order, notes, paper, adding a slide)
  need `board.edit`; starting the show needs `board.facilitate` (ADR-108/152); followers
  need `board.read`. A public link is read-only and gets no PDF export. Every deck command
  audits ids and counts, never note text. There is no per-slide or per-deck owner: “the
  author” in the request means any editor.

**Consequences.**

- The format moved from the frame to the deck. The owner’s “format in the slide’s
  Properties” is replaced by a deck-level control shown in the slide inspector; this is the
  one place where the design brief and the earlier whiteboard deliberately differ. The
  benefit is no widget field, no read migration and no fight with resize, rotation or frame
  growth. A mixed-format deck is no longer representable; every page has one size.
- The deck paper is the first content colour that is not a paint value. It requires a
  `groundOfWidget`/painter/export/stage thread and an ink-matrix test; without it a dark
  deck would compute Auto ink against the light theme paper and fail contrast. Six presets
  are a later table, not a second palette.
- The clean stage is a product change for deck slides: the presenter cannot edit live, and
  comments/cursors are hidden. Board presentations keep ADR-108/114 exactly as they are.
  This is a deliberate split, not a global presentation rewrite.
- Notes are readable by anyone with the document. The UI hides them from the audience, but
  a public-link visitor can inspect the document. If the product needs private notes, the
  server table and its access rules are a separate ADR.
- Agent content corrections are in place; a full layout replacement is out of v1, so no
  supported path leaves a second frame. If it is added later, the old frame remains until a
  `replace_slide`/owned-delete command lands.
- PDF is raster. Text is not selectable; the slide is a 2× JPEG on a standard page. The
  quiz's “questions only” is a handout rule, not the state of the room at export time.
- The backup/restore fix is a prerequisite, not a follow-up: a deck restored without
  `deck_paper`/`deck_format`/`presentation_configured` or with lost notes is a data-loss
  bug. The `#back` orphan fix rides with the same registry.
- Tests: `@remo/deck` builder/placement/check; `board.deck.order` idempotency and audit;
  notes lifecycle (delete, copy, backup round trip, revision); backup restore of all four
  values and an explicitly empty deck; `format` absence (no widget field); stage scope
  (connectors with both ends, table cells, quiz cards, a deleted slide); PDF page count,
  page size, table whole, quiz questions; agent modes (a write tool never in `read_append`);
  e2e new slide → order → show → stop → PDF; visual baselines for the stage and the eight
  layouts; help/guide RU/EN.

**Out of scope.** Six paper presets and any custom theme; per-slide format and mixed-format
PDF; animations and slide transitions; PPTX; standalone viewing without a presenter;
agent image upload; private notes; comments on the stage; a text layer in the PDF; deleting
human objects or a full agent `replace_slide`; multiple decks per room.

### Amendment 06.12.2026 — six themes in v1, live accent

The owner chose **six deck themes in the first release** and a **live accent** (answers
“1. да” and “2. Живой акцент” to the design brief review). This replaces the earlier “one
deck paper, six presets later” sentence, the stored-accent rule and the “six paper presets”
item in **Out of scope**; only custom themes stay out. `meta.deck_theme` replaces
`meta.deck_paper`. The theme is still data, not a UI token set.

**The six palettes.** The theme sets paper, surface (columns, quote backing) and accent.
Text stays automatic (`ink()`, ADR-273) except the accent role; the values are the product
palette's, and the contrast column is the WCAG ratio the designer measured with the same
formula as `ink.ts`.

| Theme | Paper | Surface | Accent | Text / paper | Muted / paper | Accent / paper |
| --- | --- | --- | --- | --- | --- | --- |
| Бумага / Paper | `#fffdf8` | `#f3f1ec` grey-100 | `#1a6ad8` blue-600 | 15.6 | 5.6 | 5.0 |
| Мел / Chalk | `#ffffff` | `#f3f1ec` | `#1e2136` ink | 15.8 | 5.7 | 15.8 |
| Мята / Mint | `#c8e8d4` green-100 | `#e3f3e9` | `#2b7f17` green-600 | 12.0 | 7.5 | 3.8 |
| Персик / Peach | `#ffdcc6` orange-100 | `#fff0e6` | `#c93e0a` orange-600 | 12.3 | 7.7 | 3.9 |
| Графит / Graphite | `#26241f` | `#35322c` | `#f2b94a` yellow-300 | 14.0 | 6.9 | 8.7 |
| Чернила / Ink | `#1e2136` | `#2b2f48` | `#ff8a57` orange-300 | 14.3 | 7.1 | 6.8 |

**Two layout rules follow from the table.**

- **Accent text is large text only.** The accent may paint a section number, a big number or
  a quotation mark at 56 px or larger. Mint and Peach have 3.8–3.9:1, so anything smaller is
  written in automatic ink; a `checkSlide` failure is “accent text below 56”.
- **Dark paper gets a hairline on the stage.** Graphite and Ink are about 1.2:1 against the
  dark stage surround; the stage draws a 1 px hairline around the slide and keeps the soft
  shadow. The surround is a new UI token `stage-bg` in `@remo/ui`, not a literal in a
  component (AGENTS rule 6). The token is the stage chrome, not a deck theme.

**The accent is live.** A layout stores a role, not a hex: `style.color = "deck-accent"` for
accent text and `style.fillColor = "deck-surface"` for a surface plate. The render context
resolves both from `meta.deck_theme`; a client that does not know the role falls back to
Auto ink and the paper fill. This is the one deliberate exception to ADR-127's “store a
value, not a token” for deck roles: without it, switching Paper to Graphite leaves blue
numbers at 2.9:1. The model still has no new field; the values are strings already in
`WidgetStyle`. A theme change is one meta write and repaints the paper, surface and accent
without touching object fills, locks or undo. Layouts, grid and type scale do not change
with the theme.

**Grid correction.** The 12-column grid inside the 120 safe margin is 118 + 24 at 16:9
(12 × 118 + 11 × 24 = 1680) and 78 + 24 at 4:3 (12 × 78 + 11 × 24 = 1200). The eight
layouts use the same fractions in both formats; the earlier 120 step was wrong.

**Backup and tests.** `deck_theme` (not `deck_paper`) joins `deck_format` and
`presentation_configured` in the restore allow-list; `#notes` joins `#back`. Tests gain the
six-theme contrast matrix, the accent-at-56 rule, a live theme switch (paper/surface/accent
repaint, object fills unchanged), the dark-paper hairline, the `stage-bg` token and the
8 × 6 layout matrix.

### Amendment 06.12.2026 — the build brief and the last slide

The owner reviewed the Figma build brief and confirmed the remaining decisions. This
amendment records them; the build brief (`remuka-internal/delivery/deck/BUILD-BRIEF.md`) is
the UI source of truth, and this record is the model/behaviour source where they meet.

- **Stage at 1920.** The full-HD stage changes the fields, not the slide: 1600 × 900 at
  (160, 64), with 64 top, 160 side and 116 bottom. The other widths keep the brief’s table
  (1440: 1280 × 720 at 80/70; 1024: 896 × 504 at 64/112; 390: 358 × 201 at 16/297). The
  slide is always 1080 high in deck units, so the type scale does not change.
- **The last slide is the end.** “Next” is disabled on the last slide; the show does not
  wrap to the first. `Esc`/“Выйти” stops. This changes the current `usePresentation`
  wraparound; it is a deliberate change to the deck mode, not to a board follow.
- **Entry.** The header gets a secondary “Презентация” button that opens the deck panel.
  The existing “Провести” menu keeps its timer, vote and facilitation items until the owner
  says where they move; deleting them now would lose functions (BUILD-BRIEF §5, open
  question 2).
- **Notes on a phone.** The presenter bar at 390 has no “Заметки”; the notes window is a
  desktop 900 × 700 window (minimum 640 × 480), not a phone surface.
- **Field limits are the build brief’s, not the earlier table.** Bullets: 2–6 items of at
  most 55 characters; two columns: title ≤ 40, column heading ≤ 24, text ≤ 140; image and
  text: title ≤ 40, body ≤ 200. The other limits stay (title 60, subtitle 120, body 300,
  number 3, value 8, label 60, note 120, quote 200, author 60). `@remo/deck` and the
  gallery/checker follow this table; the older 90/300/60 values are superseded.
- **Stage tokens.** The stage uses `stage-bg` (#121212), `stage-edge`
  (rgba(255,255,255,.14)), `stage-control` (rgba(255,255,255,.08)) and `stage-text`
  (#fbf3df), not literals. They join `@remo/ui`; `stage` is a semantic prefix.
- **Grid.** 16:9 is 118 + 24; 4:3 is 78 + 24. The 120 “step” in the earlier draft is not a
  column width and is not used.

The UI work follows the build brief; the backend commands `board.deck.order`,
`board.deck.theme`, `board.deck.format` and `board.deck.notes` are the server doors for the
same state. The clean stage and notes window remain the next UI slice.

### Amendment 06.12.2026 — the deck opens from the tool rail; «Провести» stays

The owner answered the three open questions of the build brief (BUILD-BRIEF §18). Questions
and answers, verbatim:

1. «Видит ли зритель тему колоды в панели?» — «зритель не видит тему колоды».
2. «Куда переезжают таймер и голосование из меню «Провести», когда кнопку заменит
   «Презентация»?» — «тогда оставим «Провести» и лучше сделать другой вход в режим настройки
   презентации - придумай что-нибудь сам».
3. «Кто и когда пишет поправку к ADR-337?» — «Поправку к ADR добавь сам».

The entry below is the designer's proposal made on that instruction; it replaces the
**Entry** bullet of the previous amendment. Scope: the deck mode only.

- **«Провести» stays as it is.** There is no «Презентация» button in the header. Timer,
  vote, follow and reactions keep their places in the «Провести» menu. A header button that an
  implementation has already added (`topbar-present`) is removed.
- **The run menu starts the show.** The existing `run.presentation` item («Начать
  презентацию» / «Start presentation») becomes a run action instead of opening a panel. Its
  second line is the slide count («Колода · 8 слайдов»). With slides it starts the show from
  the first slide under the existing single-presenter check (ADR-152) and `board.facilitate`;
  without the capability the existing refusal is shown. With an empty deck it opens the deck
  panel on its empty state for an editor and is disabled with the reason «В колоде пока нет
  слайдов» for anyone else.
- **The deck panel opens from the tool rail.** A «Колода» toggle (icon `present`) sits at the
  bottom of the tool rail after «Ещё» and a separator. Key `P` (free in the rail key table on
  06.12.2026: v n t i r o l f c), not while typing. It is `aria-pressed` while the panel is
  open; the toggle or `Esc` closes the panel and focus returns to the toggle. The palette gets
  `deck.open` («Колода»; synonyms колода, слайды, презентация). Building a deck is authoring,
  like frames, so it lives with the authoring tools; the header stays the session (people,
  run, agent, invite). At 390 the same rail button opens the panel as the full-screen sheet.
- **Readers.** In a read-only room (viewer, commenter, guest, public link) the creation tools
  are disabled and «Колода» stays enabled: it opens the read-only panel with the order only —
  **no theme and no format**; the stage and the thumbnails already show the result. With an
  empty deck a reader does not see the toggle.

**Consequences.** `run.presentation` changes meaning from “open the panel” to “start the
show”; `deck.open` is a new chrome command on the `palette` surface, run by the rail toggle and `P`. The rail is a
second toggle-style control next to tools, with a distinct pressed look (soft accent fill,
accent icon), not the yellow “selected tool”. Tests: e2e entry by the rail and by `P`
(the panel opens, the toggle is pressed, `Esc` closes and returns focus); `P` ignored in an
inline editor; the keyboard matrix gains `P` with each side panel open; a reader sees the
panel without theme and format and no toggle on an empty deck; the run menu starts the show
from slide 1, shows the refusal without `board.facilitate`, opens the empty panel for an
editor and is disabled for a reader on an empty deck. Figma: page «Deck · 01 Колода», row
y = 17 500; components `Deck/Rail` and `Deck/RailToggle` on «Deck · 04 Компоненты».

## ADR-338: Voting session routes recover their tenant before reading the session

A room's vote list already runs inside its organisation. A URL containing only a
session UUID needs the same context under row-level security. Resolve just the
organisation from the stored session with a schema-owned lookup. All actions,
including reads, keep the existing room access checks, voter identity and quota.
Existing URLs and existing sessions continue to work. The snapshot published on
the canvas uses the same scoped objects and competition ranks as its preview,
including zero-vote options within the documented ten-row preview.

## ADR-339: Drag shadows follow directly lifted objects at overview scale

**Context.** Canvas 2D applies shadow blur and offset independently of the current
transform. Dividing by camera zoom enlarged the shadow at overview scale. A local
replay with four populated frames at 19.5% zoom spent more than 100 ms on a frame
during the drag.

**Decision.** Cast the transient shadow from the objects lifted directly. A frame's
contents travel with it and keep their own styling. The shadow has 18 blur and a
6-unit offset at 100%, shrinks with the board below 100%, and keeps its screen size
above 100%. Account for the backing store's device density for both board objects
and kanban cards in transit.

**Consequence.** A frame reads as one lifted section. Zooming out reduces the area
that needs blurring, including on high-density displays.

## ADR-340: Reconcile the room projection from durable state at close

**Context.** Two sync processes can close the same board with different in-memory
documents. Both acknowledged edits can survive in PostgreSQL while the last
projection pass drops one from search.

**Decision.** Serialize journal appends and compaction on the board row, advance
the durable revision, and derive the closing projection from the merged snapshot
and journal. Reject live projection writes based on an older revision. Apply the
additive schema migration after draining the pre-revision processes. Both replicas
must run the compatible journal and closing projection before enabling background
recovery. Roll back to that compatible release with the new schema in place.

**Consequences.** Compaction reads and diffs the stored projection in its transaction.
If projection writes fail, closing still preserves the durable document. The
subsequent recovery release adds a persistent retry job for that case.

## ADR-341: Retry failed closing projections from PostgreSQL

When closing projection fails, the fallback compaction records a retry in the
same transaction as the durable snapshot. A bounded worker scans due jobs,
locks the board first, and rebuilds the projection under the owning organisation.
The job is removed only when its projection commits. Transient errors retain the
job and postpone its next attempt. The due lookup exposes only job routing keys
to the application role.

The transition and recovery releases share schema 51. Deploy the transition
release first on both replicas, then enable `REMO_ROOM_PROJECTION_RECOVERY=1`.
Rolling back disables new captures and retries while preserving pending jobs.

## ADR-342: Share authentication attempt windows across sync processes

Registration and password login run before a tenant context exists. When sync uses
PostgreSQL, record their fixed-window budgets in a shared service table. An atomic
upsert reserves a slot before password hashing. The existing IP and account limits,
window lengths, and HTTP responses apply across the installation. A correct
password clears only the account bucket. Expired rows are pruned in bounded batches.

The table stores key digests, counts, and expiry, with no tenant content. The
application role receives DML permission. If the shared budget cannot be reserved,
return 503 and do not attempt authentication. Disk mode retains local budgets.

## ADR-343: Qualify recorded tours in isolation before enabling authoring

A live presentation shares a room, while multiple recorded explanations need independent
revisions. A normal document update must never authorize a route change. Test an
authoritative server record outside the client-writable document, including mixed and
deferred updates. Preserve the existing presentation order. Use an explicit command for
creation from a presentation. Assign stable room, tour, step and immutable publication IDs.

Build an external release from an allowlist into a fresh room and check the full result.
For the qualification fixture only plain front text, simple frames and placement are
eligible. Reject unsupported public objects including media pending an asset policy.
Exclude history, backs, private discussions, external references and other routes.
A public viewer may not read team threads. Reuse comment presentation and anchors for
future private feedback, scoped to one publication revision and step. Render guest input
as plain text without executable markup or active links. A name is self-reported.

Test a source grant without write authority independently of existing collaboration grants.
A draft never grants publication rights. No tour endpoints, guest comment rights or new
public grant issuance are enabled by this experiment. Require PostgreSQL and live
revocation evidence before depending on these boundaries. Any unproven boundary blocks
its dependent release work.

The database may accept a source-only grant for qualification. Do not issue it to a
client until every sync node enforces the explicit operation list. Before downgrading
to a node that does not understand that mode, revoke and remove all such grants under
the migration procedure. The older append fallback cannot serve those grants.

## ADR-344: Team tours and personal playback

A room needs multiple explanations without taking over the live presentation. Following
ADR-343, store validated named routes in PostgreSQL with independent opaque revisions,
audited editor commands and authenticated room reads. Do not serve link-only users.
Edits use an expected revision. Keep the deck and the room document untouched. Explicit
conversion derives a new route from the current presentation. For T1 a route references
live targets and can need repair after restoration of room content. Keep route storage
independent of legacy room snapshots, and require a separate versioned exchange path
before relying on backup or moving routes across rooms.

Offer the editor from the presentation panel. A route is data with ordered stable steps,
not executable input. Play one revision in the local tab. Navigation and timing control
the local camera, without leading other participants or requesting inference. Exploration
pauses playback. No publication, guest questions or agent authoring are enabled here.

## ADR-345: Exchange team routes only in validated room backups

Independent tour storage in ADR-344 keeps working routes out of client-supplied updates.
A room transfer should preserve explanations without binding an imported explanation to
its source. Extend the room backup format only for rooms with routes. Include ordered
tour data under the content checksum, validate it before import, and regenerate route,
revision and step identities together with mapping of targets into the destination.
Keep the legacy no-tour format readable. Fail closed on invalid, unsupported or broken
references, and never include feedback or guest access. A saved canvas version remains
a separate operation and does not replace routes. A downlevel reader must not silently
accept an archive with tours and discard its routes.

## ADR-346: Issue a frozen tour with no access to the live room

A camera cannot restrict access to a synchronized document. A guest gets a standalone,
immutable presentation room stored as a versioned projection in PostgreSQL. It has
no regular room ID, IAM link, Yjs history, socket, attachments or persistent browser
replica. Deliver only an explicit set of simple supported objects, plain front text,
placement, one route and fresh identities. Do not infer inclusion from containment or
a viewport. The issuer sees the exact guest projection and must approve it before
activation. Reject unsupported goals and resources. A public link is a bearer
capability for this release only. Public access follows organization and room policy.
Recheck the approved snapshot, version and permissions before replacing an active
release in one audited command. No redirection to a new audience.

Use a separate no-store viewer. Expiring, fail-closed leases clear the rendered
content on revocation, loss of connectivity or denial. No live sync or file path
is opened. Copies are opt-in and require a signed-in recipient with creation rights
and available quota. Only the server can materialize a copy, with fresh IDs, private
access, an audited idempotent command and no grants or comments from the original.
Do not propagate the link secret through authentication URLs. No feedback or agent
execution in this stage. Plan an independent guest session boundary before T3.

Use the same destination quota lock for tour copies and interactive new-room
creation. Recheck the current limit under that lock in the insertion transaction
so the two commands cannot both take the last slot. Keep existing plan rules.

On a live room link becoming inactive, return to the existing entry gate and
unmount the entire room, including its canvas, panels and notifications.
Shared-room publication and import records belong to their organization and refer
to the account tombstone like board versions. This does not preserve personal rooms.

## ADR-347: Keep guest questions scoped to a released step and one browser

The room comment feed exposes membership and internal conversations. Keep its
thread interaction and plain text conventions, with a separate server projection
and authorization for feedback. Enable questions explicitly per release. Bind
guest access to the active key and a short-lived HttpOnly browser secret tied to
the current sign-in state. Names are self-declared. A code only verifies the
mailbox on that question. Never include the conversation or the viewing key in
email, logs or audit. Verify eligibility again before dispatch. Limit and validate
writes, reject links and markup, render only text, and deduplicate retries.

Managers with non-link room access can inspect the original step, respond
explicitly on active releases, moderate and delete. Reported abuse is visible to
managers. Closing a release cuts off guest access, replies and notifications.
Retain the frozen snapshot with its questions privately for up to 30 days from
closure, show its deletion date and allow earlier erasure. Do not retain unused
releases. Delete contact and verification material on closure. Reuse the
publication transaction, tenant boundary, room audit, mail and cleanup mechanisms.

## ADR-348: Give a personal agent a scoped tour proposal, never publication authority

A collaborator can edit objects and a room link cannot identify a reviewer.
Instead, an authorised manager explicitly starts a short task on a saved route.
Bind a draft grant to its revision and one new route id. Require separate
confirmation for each additional room under the same organisation and manager.
Use expiring, read-only source grants. Restrict both MCP transports and direct
requests through the same tool matrix. Recheck all linked access and revisions
before using a proposal. Keep source bindings and proposed text outside the shared
document. Only the initiating human can accept into a new route through the tour
command, after review. JSON proposals use the same validation without claiming
provenance. Existing releases never change. A revoked grant prevents further use
but cannot retract material already seen by a model. Authors must check wording
before sharing. Audit decisions without tokens or source text.

## ADR-349: Review frame contents explicitly before issuing a guest tour

A step targeting a slide previously carried only its frame, so a guest could
see an empty rectangle. Keep that narrow default for existing clients and
releases. Let the author explicitly include the direct text, shapes and sticky
fronts of frames targeted by steps, plus internal connectors between included
children. Use parent membership, never overlap, pointers or camera bounds.
Rebuild a small allowlist of presentation fields with fresh identifiers for
preview, playback and copying. Report skipped content in the review and require
the existing human confirmation. Do not include nested frames, files, private
metadata, links, comments, backs or presenter notes. Plain text can lose rich
formatting. Publish a new release to change a previous snapshot.

The fixed deck and tour panels must reserve the installation banner's height
on desktop and narrow screens. Keep the ordinary installation layout unchanged.

## ADR-350: Time and review a team tour independently of the room and its releases

Keep the route as a command-owned document. Introduce an opt-in second route
schema with a single millisecond clock per step, explicit caption and accent
intervals, optional pairing and stable object or relative region anchors.
Read ordinary schema 1 routes unchanged. Reject incompatible writers and
gate new authoring. Do not issue timed guest releases or agent proposals yet.
A missing anchor needs repair, never an automatic substitution by proximity.
Keep review state outside the route, scoped by room and tour, with no historical
widget payloads. Compare only relevant dependencies. A review cannot authorize
publication. Preserve explicit re-identification when replacing a step.

Playback is local, including the visibility of objects, connections and
overlays. Seeking computes the visible state from absolute active time. Effects
are presentation, never access control. Remap all identities on team archive
transfer. Older readers must reject unknown formats, never discard timing.

A room version, a revision of one tour, and an issued public projection have
different lifetimes and audiences. Do not turn a guest publication into an
implicit full board backup. Keep a path for multiple independent routes to
reference the same immutable source in future, without minting a board version
for each edit. This milestone operates on live team rooms only.

## ADR-351: Let the owner take an explicit board-only backup

A stale tour target can prevent a valid board from being backed up. Keep
including working tours by default. Allow a deliberate omission in the
backup dialog, including together with the existing asset omission. Require
server acknowledgement of that omission before offering the download to
avoid exporting narrative content accidentally against an older server.
The resulting backup uses the existing no-tour format, retains the existing
destination routes on restore and does not carry saved board versions,
publication keys or guest questions. Never silently drop damaged routes.
PNG and PDF exports remain static.

## ADR-352: Record an isolated take inside one tour step

Authors need timed highlights without editing intervals. Capture explicit picks and
normalised regions on a local modal over the room, with the team tour timing gate.
Start the monotonic clock on the first pick, exclude pauses, and require explicit
resume after visibility loss or board editing. Use the existing picker, camera,
preview and schema 2 command. Never stream a presentation, capture media, mutate
board content or persist a take while recording. Only the explicit board-edit
detour permits ordinary board edits.

Keep the previous step until acceptance. Detach old caption links and preserve
times unless the author explicitly clears the track. Resolve overruns before
acceptance. A single local undo restores the previous draft before saving.
Keep missing anchors as repair slots. Permission loss ends recording and the
existing server command checks permissions again. No new database format.

## ADR-353: Edit attention on the step clock with reversible local operations

Keep recording as the quick path. Open an optional editor using the same step,
schema, player and save command. Each edit is an immutable proposal. Validate
both lanes and linked partners together before applying it. A drag is one edit
and never silently overwrites a neighbour. Keep bounded undo and redo separate
from board history. Only explicit completion returns changes to the tour draft.

Replacing an anchor preserves time and captions but renews the accent identity.
Offer a preview of affected occurrences in this route only. A replacement frame
uses the existing step retirement policy. Do not reuse a missing target by
proximity. Continue enforcing room access, revision and retry checks on save.

## ADR-354: Publish timed tours from the reviewed projection and pin questions to its clock

An accent must never expand disclosure. Project the explicit targets and optional frame members
first, then resolve timing references exclusively against that set, renewing identities again
on copy. Reject missing or invisible references. Use the same immutable snapshot for preview,
guest playback and archived questions. Keep the source digest and revision checks on activation.
REMO_TOUR_PUBLIC_TIMING=1 enables new timed releases alongside REMO_TOUR_TIMING=1.
Switching issuance off preserves reading and revocation. Timed copies require timed writes.

Store an optional step-relative integer offset on the feedback thread (schema 59). Resolve the
step from the frozen release, clamp the player at the final visible millisecond and reject
invalid offsets server-side. Older threads start at the step boundary. Retention is unchanged.

## ADR-355: Use placement membership for new canvas stickers and retain guest playback position

A deliberately placed sticker must follow the same frame membership rule at creation as
after a move. Apply this to new interactive placements in ordinary frames only. Existing
floating items, automated creation and the publication allowlist stay unchanged.

In a one-step timed guest presentation the arrows move between cue starts. Preserve the
instant when returning from questions or copying a timed release. Carry only a validated
relative offset to the new room, alongside its new tour and step IDs. Do not store it
in the copy or forward the guest capability. Archived questions always open paused.

## ADR-356: Keep sticker illustrations on the front and in its publication boundary

Store one optional frontVisual on a sticky note. Accept only versioned built-in art
or one RGI emoji. Never resolve a URL or interpret supplied drawing markup. Reuse
one canvas painter and reserve at most 40% of height after fitting the text.
The back retains its full area. REMO_STICKER_VISUALS=1 enables authoring independently
of tours. Turning it off preserves rendering, existing releases and data.

Include this value in front review and only in an approved sticker projection.
A release with an illustration requires a schema 2 reader even for a schema 1
route. The route alone determines timing. Unknown art falls back to text in the
room and blocks publication until a supported illustration is chosen or removed.

Allow one extra direct action on the front sticker bar relative to ADR-300.
Keep the seven-button limit for other desktop bars and the existing More action.

## ADR-357: Compose sticker artwork and its caption as one group

For illustrated fronts, measure the caption at the original fit before placing
the artwork. Use up to 36% of the sheet height for art, reserve a small gap
and centre the pair slightly above the geometric midpoint. Respect explicit
top and bottom alignment. Reduce outer whitespace first, then shrink or hide
the picture. Centre emoji using their ink bounds where the font supplies them.

Share the caption inset with the editor and checklist hit tests. This is a
renderer change for all views including existing guest snapshots. No stored
positions, snapshot formats, back sides or unillustrated notes change.

## ADR-358: The inline editor writes its own change and draws other people's

**Context (2026-12-23).** The editor stored its whole DOM on every input (ADR-016,
ADR-252 §5.1). A bold set by somebody else while the editor was open was not drawn, since
only a different text redrew it, and the next key wrote the old text back over the bold
(UX-163). A remote letter was drawn, but it sent the caret to the end of the text.
Separately, the editor was bold for any size above 24 and always used the interface
typeface, while the canvas paints 400 in the typeface from canvas settings
(UX-162, UX-164).

**Decision.** Scope: the shared inline editor (text, sticky note, shape, card, connector
label) and `setWidgetDelta`.

1. The editor remembers the text it last agreed on with the document and sends it as
   `base`. `setWidgetDelta` applies the change `base` → typed text to what the document
   holds now. Marks of two people on one word add up; a line format is one value and the
   last person to set it wins. Without `base` the call replaces the text, as before.
2. A remote change of text, marks or line formats is drawn into the open editor. The
   caret and the selection stay on their letters. Drawing waits for an IME composition
   and for the link window; the change itself is already safe by rule 1.
3. The editor's weight and typeface are the painter's (ADR-038): 400, 600 for a card
   title, a connector label and a heading, whatever the size, and the typeface from canvas
   settings. Bold is a mark: ⌘B adds and removes it by the marks, not by how heavy the
   surrounding text looks. Where the painter draws 600 with or without the mark, so does
   the editor.

**Consequences.** The stored format and the network protocol do not change; old clients
keep their old behaviour until they reload. Undo still takes back only the person's own
changes. A redraw ends the browser's native undo history inside the open editor, as a
remote letter did before. Two edits made at the same moment, before either has reached the
other client, still merge by Yjs rules, and the first mark on a plain text still replaces
its shared type. Tests: `packages/doc/src/textMerge.test.ts`,
`apps/web/src/editorTarget.test.ts`, `e2e/text-format-roundtrip.spec.ts`.

## ADR-359: Popup menus share one placement rule and one dismissal rule (amends ADR-129, ADR-323)

**Status:** proposed (2026-12-23), accepted when the package is merged. UX audit package PKG-02: UX-058, 059, 073, 080, 082, 110, 123, 135, 140, 152, 154.

**Context.** Each popup had its own idea of where it stands and when it goes away. A second
submenu was drawn inside the first, which scrolls and is animated, so it was clipped and
measured from the wrong origin; once outside, it would have covered the menu it came from.
Header menus and the section view menu ignored a press past them. An object menu stayed
behind when the board scrolled. The right button opened a menu at the end of every pan.

**Decision.**
1. **Placement is arithmetic.** `selection-ui/placement.ts` places menus and submenus,
   `object-panel/windowClamp.ts` keeps an absolutely placed window on the screen. Both are
   pure and tested without a browser.
2. **A submenu covers no level that led to it.** It is a sibling of its parent in the DOM.
   It opens on the side where the levels still to come fit, right first. When only the far
   side of the chain has room it goes there. A window too narrow for three levels keeps the
   opener's own level clear; at 600 px and below one level replaces another, as before.
3. **The way to a submenu is protected.** While the pointer moves inside the triangle between
   the opener and the near edge of its submenu, the rows it crosses do nothing. A pointer
   that turns away or rests for 300 ms chooses the row under it.
4. **One dismissal.** `useDismiss` closes a surface on a press past it, on Escape when the
   surface does not own that key, and on a wheel or pinch past it when the surface stands
   at a point of the board. A menu under a fixed header button does not follow the board.
5. **A menu opened inside a scrolling panel is drawn above the page** (`AnchoredMenu`), under
   its button or over it, and scrolls when it is taller than the window.
6. **A window wider than the strip between the rail and the edge may cover the rail** instead
   of leaving the screen. ADR-129 pinned it to the rail.
7. **The right button is a menu only without travel.** The menu opens at the release of a
   right press that moved 4 px or less. The keyboard's menu key, Control-click and a long
   touch are not a right press and open at once.

**Consequences.** On macOS and Linux the object menu appears on release, not on press, as it
always did on Windows. `usePopover` keeps its interface and uses the shared dismissal. A new
popup takes `placeMenu`, `placeSubmenu` or the clamp and `useDismiss`; it does not write
listeners of its own.

## ADR-360: Two fingers belong to the camera, one finger to the thing under it (amends ADR-020)

**Status:** proposed (2026-12-24), accepted when the package is merged. UX audit package PKG-01: UX-063, 064, 065, 066, 111, 127, 128, 156, 157, 165.

**Context.** The board moved by a wheel, a middle or right button, or Alt. A finger has none
of them: on bare canvas it drew a marquee, two fingers dragged the object under the first
one, and over a panel they enlarged the whole page. Safari reports a trackpad pinch with its
own events, which were refused and not read. A pan counted from the camera at the press, so
a wheel turned during it was undone by the next move. Turning the device fitted the room
again and lost the chosen view.

**Decision.**
1. **One finger acts on what it touched.** An object, a handle, a label or an armed tool work
   as with the mouse. Where there is nothing to drag — bare canvas, the inside of a kanban, a
   selected table's empty cell, a line, any object for a reader — the finger moves the board.
   A move keeps the selection, a tap on bare canvas clears it. The marquee stays with the
   mouse, the pen, and Shift with a finger.
2. **A finger is not a press until it moves 8 px or lifts.** Only then does the gesture
   machine see it. Two fingers that land together therefore select nothing, tick nothing and
   create nothing.
3. **The second finger makes the touch a camera gesture.** `useTouchPinch` sends the first
   finger's target a `pointercancel`, the event the system uses to claim a touch, and keeps
   both fingers from the content until they are lifted. Every handler already drops its draft
   on that event, so nothing reaches the document or the undo history. A handler that commits
   on `pointercancel` is a defect.
4. **The arithmetic is one:** `touchPoints.ts` serves the board, the picture viewer and the
   tour player. The point between the fingers stays between them.
5. **A pen or a mouse outranks touch.** Fingers that touch the board meanwhile do nothing.
6. **In a room two fingers do not enlarge the page.** `touch-action: pan-x pan-y` on the root
   and `none` on the canvas area; scrolling panels keep one-finger scrolling. The viewport tag
   is unchanged: browser zoom, system magnifier, text size and the keyboard work as before.
   A page that is already enlarged is returned with the same two fingers. Other pages keep
   the browser's pinch.
7. **Safari's `gesture*` events zoom the board where a `ctrlKey` wheel does.** They are read only
   when the last pointer was not a finger, and a `ctrlKey` wheel during such a gesture is
   ignored, so no pinch counts twice.
8. **A pan adds up movements** instead of returning to the camera at the press.
9. **The automatic fit belongs to nobody.** A new window size fits the room again only while
   the camera is still where the last automatic fit left it.
10. **Plates name the gesture of the device.** A coarse pointer gets touch words, and there the
    canvas plate steps aside when it would cover the selected object or its handles.

**Consequences.** There is no marquee for a bare finger; several objects are selected with a
mouse, a pen or Shift. A frame is an object, so one finger inside it still carries the frame
and two fingers move the view. Touch wording of the canvas plate is interface text and is not
in the operator's hint catalogue. Tests: `touchPoints.test.ts`, `touchPress.test.ts`,
`e2e/touch-canvas.spec.ts`, `e2e/touch-viewer.spec.ts`, `e2e/camera-pointer.spec.ts`. Real
Safari on iPad, iPhone and Mac is checked by hand: the test WebKit gets events made by a script.

## ADR-361: One rule for ⌘Z — a window promises only what undo does (amends ADR-019, ADR-077, ADR-105, ADR-249)

**Status:** proposed (2026-12-24), accepted when the package is merged. UX audit package PKG-08: UX-012, 096, 112, 120.

**Context.** Undo followed four different rules. The delete window said «cannot be undone»
while ⌘Z brought the objects back. Uploading and replacing a picture are server commands
(ADR-249), so ⌘Z did not see them. Deleting a comment is not undoable, and ⌘Z after it
silently took back an unrelated canvas edit behind the panel. «Replace room…» destroyed
everything with a template that nobody had chosen: the last one added, or the kanban.

**Decision.**
1. **A confirmation says what ⌘Z will do.** Deleting objects and connectors names ⌘Z.
   Deleting a comment, replacing the room and importing a backup say that they are final.
2. **A picture is an ordinary step of its author's history, and making it one writes
   nothing.** When the server's write for this person's upload arrives, the client adds a
   step to the Yjs undo stack that names the item the server inserted and the item it
   replaced (`adoptServerWrite`). The document does not change, so other people see one
   change and their edits have nothing to conflict with. ⌘Z then follows the rules of any
   object: an edit another person made to the picture stands. `packages/doc/src/serverStep.ts`
   is the only file that relies on Yjs internals, and its test names the Yjs version.
   No step is made when somebody has already changed or removed the picture, or when it is
   replaced with the file it already had. The upload answers with one more field,
   `objectId`; the command, its permission check and its audit do not change.
3. **One gesture is one step, however many files it carries.** While files are on their way
   ⌘Z stops them and removes what has landed; an edit made after the drop is undone first.
   A request whose bytes are already out is left to finish and its picture is taken away on
   arrival, unless somebody has already changed it. The × of a placeholder follows the same
   rule. If a written picture does not show up within 15 seconds, ⌘Z stops answering for it.
4. **Deleting a comment stays final (ADR-105), but ⌘Z answers for it.** The deletion takes
   one place in the order of steps. ⌘Z there changes nothing and says why; the next press is
   the canvas again. The place appears with the click and leaves if the server refuses.
5. **`outsideHistory` is the one list of steps beside the document:** pin moves, uploads on
   their way, deleted comments. An entry is current while the document step it was made after
   is still the latest one.
6. **The room is replaced only by a template the person named.** The command, in the menu and
   in the search, opens the template list; the window repeats the name, says that it is final
   and points at the backup when the person can take one. Nothing is remembered between
   replacements. Replacing stays outside undo (ADR-019).
7. **A `?template=` address waits for the first connection attempt.** «Disconnected» counts
   as «no server» only after a connection was attempted; the page used to start in that state
   and add the template to a room that had not loaded yet. The address still adds the template
   when that first attempt fails: the tab then treats the room as empty, and if it is not,
   the template joins its content once the connection is back. Nothing is removed.

**Consequences.** An uploaded picture stays one document update. An upgrade of Yjs fails
`serverStep.test.ts` until its undo internals are read again. Stopping a replacement whose
bytes were already out writes the previous file back, like any ⌘Z; an edit of the same
picture made elsewhere at that very moment competes with it, as two simultaneous edits of
one object always do. If another person deletes a replaced picture, its author's ⌘Z of the
replacement brings the previous one back, as it does for an edited note. A person whose
picture was removed by undo keeps the file until the daily collector takes it, 30 days
later, so redo finds it; the storage quota is freed then, the room's picture count at once.
Leaving the page right after stopping an upload whose bytes were already out can leave the
picture in the room. Restoring a deleted comment would need a new server command with its
own rights and audit; that is a separate decision. Tests: `packages/doc/src/serverStep.test.ts`,
`apps/web/src/imageSteps.test.ts`, `e2e/undo.spec.ts`.

## ADR-362: A link guest gets the invitation and the host's view, never the people (amends ADR-069, ADR-076, ADR-151)

**Status:** proposed (2026-12-24), accepted when the package is merged. UX audit package PKG-06: UX-069, 118, 130, 161, 166.

**Context.** ADR-069 says that a link visitor sees no member names, avatars or presence. The
client kept that promise by drawing nothing, while y-websocket sent every awareness state to
every socket: a guest's browser received the names, handles, account ids, cursors and views of
the whole room. The client also asked the wrong question, `sources.includes("link")`. While the
link is on, "link" is among the sources of invited people as well, so turning it on took the
people, following and reactions away from everybody. And «Bring everyone to me» has to reach
guests: the invitation lives in the same awareness that they must not see.

**Decision.**
1. **A guest is a person whom only the link lets in:** `sources` is exactly `["link"]`, signed in
   or not. `isLinkOnly` answers it, once in the web client and once in the sync service. An
   invited person who opened the same address stays a participant.
2. **The guest's socket is filtered on the server** (`apps/sync/guest-awareness.mjs`). A guest
   receives a member's state only when that member has called everyone, and only this much:
   the name the invitation is signed with, the session key and the invitation for 30 seconds;
   the view (camera) only while the guest follows that session; the stop signal instead of the
   view once the host has stopped everyone. No handle, account id, colour, cursor, reaction or
   presentation, and nothing at all about other members and other guests.
3. **What a guest sends is filtered as well.** One entry per connection, never under a client id
   that a member has used in this room; the fields of a viewer (name, colour, cursor, view, whom
   they follow, reaction). `invite`, `stopFollowersAt` and `presenting` are dropped and counted in
   `remo_ws_readonly_write_attempt`. The account and the handle come from the session, and the
   session key gets the prefix `link:`, so a guest cannot stand in for the person others follow.
4. **An invitation is remembered per open room, not per connection,** so that a guest keeps
   following when the host reloads or the guest's own connection drops, and an answer given after
   the 30 seconds still works. A stop ends it. Nothing is stored.
   The same guest gets no list of people over HTTP: `/boards/:id/people` answered every
   signed-in reader, a guest of the link included, and refuses the guest now (amends ADR-106).
5. **Changing sides closes the socket.** An invited viewer whose invitation is withdrawn while the
   link stays on keeps the role and the capabilities; the connection is refreshed all the same,
   because the audience has changed.
6. **The interface of a guest** has the «Follow» tab with one sentence about what will happen, and
   no buttons to call or stop people. «Follow automatically» applies to guests as to everybody.
7. **A command is found by its id.** Reactions were paired with commands by position among the
   commands without a menu row; `home.open` joined them, and every emoji moved by one.

**Consequences.** Members' sockets are unchanged. Members still see guests and may follow them. A
guest does not get other people's reactions or the «Watch» offer of a presentation, as before; a
following guest is taken along by the presenter's view. The state is per process, like awareness
itself. A new awareness field stays invisible to guests until it is added to the filter on
purpose. Tests: `apps/sync/guest-awareness.test.mjs`, `apps/web/src/boardAccess.test.ts`,
`apps/web/src/commands.test.ts`, `e2e/guest-follow.spec.ts`, `e2e/command-search.spec.ts`.

## ADR-363: A link guest sees the results of an open vote without names (amends ADR-126)

**Status:** proposed (2026-12-24), accepted when the change is merged. UX audit: UX-167.

**Context.** ADR-126 shows who voted to anyone who can open the results panel. A guest of the
public link can open it, so a finished open vote gave a guest the account names of the people in
the room, which ADR-069 and ADR-362 keep from guests everywhere else.

**Decision.** The server leaves `breakdown` out of every vote response to a person whom only the
link lets in (`isLinkOnly`, signed in or not). The guest gets the same aggregate as in an anonymous
session: votes per object and the number of voters. The interface already treats a missing
`breakdown` as "no names in this response", so it needs no branch for guests; it asks again when
the account or the kind of access of an open tab changes, so names come and go with it. An invited person
sees the names as before, also while the link is on.

**Consequences.** ADR-126 stands for everybody else. The name of the person who leads the vote
stays visible to guests, like the name on an invitation. Tests: `apps/sync/vote-api.test.mjs`.

## ADR-364: One object menu for a finger, a card and a whole kanban (amends ADR-036, ADR-320, ADR-321, ADR-324, ADR-360)

**Status:** proposed (2026-12-24), accepted when the package is merged. UX audit package PKG-03: UX-061, 062, 107, 108, 125, 126, 144, 147, 149, 153.

**Context.** ADR-321 gives `⋯` and the right button one menu, but a finger has no right button,
and `⋯` stood only on bars that write. A frame, a table, a kanban, a card, a locked object and
everything a reader selects had no bar, so on a tablet they had no menu. iOS sends no
`contextmenu` for a long touch. Shift, Space and hover had no counterpart either. On any device
a kanban card and a whole kanban had two different menus, by the pointer and by the keyboard, and
the arrange bar vanished for objects inside a section and for one selected group.

**Decision.**
1. **A long touch is `contextmenu`.** After 500 ms without 8 px of travel `useLongPress` sends that
   event to the thing under the finger or the pen, so the handler of the right button answers.
   There is no menu for touch. When something answered, the target gets `pointercancel`, a late
   system `contextmenu` is dropped and lifting the finger is neither a press, which would take the
   focus from the menu, nor a click.
2. **A selection without a bar of its own gets `⋯`** where the main pointer is a finger
   (`MoreBar`, `auxiliaryBars.touchEntry` in `menus.json`), with «Select several» and, for a
   two-sided sticker, «Flip just for me» — the peek of ADR-325, also a row of the sticker's menu.
   It decides nothing about rights: a reader's rows are those ADR-321 leaves, and neither a reader
   nor a locked sticker gets the editing sheet. The menu of chosen table cells only writes, so a
   reader and a locked table get the table's menu there, by pointer and by Shift+F10.
3. **A finger that starts on a chosen table cell stretches the range** from its first cell. On any
   other cell it moves the board, as ADR-360 says. A cancelled touch gives the range back.
4. **«Select several» is a mode of one person.** A tap adds an object, a group, a card, a line or a
   whole kanban, or takes it out; a drag from a chosen object carries them all; a drag from
   anywhere else moves the board. A small bar says how many are chosen and ends the mode; so do Escape,
   an empty selection, any tool or new object, an editor and a presentation. A long touch on
   another object adds it and opens the menu of all the chosen ones: the menu never costs a
   person what they have gathered. The command is shown on a touch screen only. Shift and the
   marquee are unchanged.
5. **A card and a whole kanban are objects.** The right button opens for them the menu that
   Shift+F10 opens. The card's colour with «Same as the column» and the kanban's «Add column» and
   «Add swimlane» moved into those menus. Deleting a card by the right button now asks first, as
   the Delete key and the object menu always did; it used to delete at once. `kanban.card` and
   `kanban.body` are gone from `menus.json`. A cell keeps its own menu and gains «Whole kanban…», because a kanban may have no
   free place of its own. In a locked kanban a card's menu writes nothing.
6. **An open menu stays about what it was opened on.** Another person's edit does not redraw it,
   and it closes when that person removes its object, column, lane or cell. When only some of
   the chosen objects are removed, it opens again in its place for those that are left. An
   object that is gone is not selected (`liveSelection.ts`): bars, counters, menus and commands
   read one list of living ids, and undoing the deletion selects the object again. The menu is placed
   again when the screen turns. A tap past it on the board only closes it; a mouse press goes on.
7. **What a chosen container carries is not a thing of its own.** Only such objects are left out
   of Align; objects chosen inside a section are arranged like any others. An object in a table
   cell stands where the cell puts it: the bar is there, Align is off. One selected group has the
   bar too, for Ungroup.
8. **The narrow screen's sticker sheet ends with the wide screen's bar** instead of one «More»
   button, so no control is lost with the width.
9. **Connector points of the selected object stay in sight** on a touch screen: hover, which shows
   them to a mouse, does not exist there. Their hit radius is unchanged.

**Consequences.** ADR-360 stands except for a chosen cell (§3). A command may now say `visible` for
the very selection; `applies` still answers for the kind of object and is what `menus.json` is
checked against. Tests: `multiSelect.test.ts`, `boardMenu.test.ts`, `floatingTargets.test.ts`,
`arrange.test.ts`, `e2e/touch-menus.spec.ts`, `e2e/touch-selection.spec.ts`,
`e2e/touch-kinds.spec.ts`, `e2e/object-menu-entries.spec.ts`, `e2e/live-selection.spec.ts`,
`liveSelection.test.ts`. The test WebKit
gets touches made by a script; a real iPad and iPhone are checked by hand.

## ADR-365: A finger and a pen miss by more than a mouse, and the object keeps its middle (amends ADR-137, ADR-195, ADR-323, ADR-364 §9)

**Status:** proposed (2026-12-25), accepted when the package is merged. UX audit package PKG-04: UX-020, 132, 133, 134, 141, 142, 145, 150, 151.

**Context.** Every target on the canvas had one distance in pixels, chosen for a mouse: 8 px for
a line, 10–14 px for handles and connector points, a 4 px half-strip for a table boundary. A
finger misses by more. The 44 px «+» had the opposite fault: its invisible ring, and the
invisible zone of a connector point, took presses meant for the object next to them. On touch
the browser reports `pointerleave` after every tap, before its click, and the «+» read that as
the end of the visit. Its card could be placed over the «+» itself, so one tap could both
open and confirm it.

**Decision.**
1. **One table, by the pointer of the event.** `hitTolerance(zone, pointerType)` holds every
   distance. The type comes from the event, not from a media query: one tablet has a finger, a
   pen and a mouse at the same time. The mouse column is what it was. A double click and a menu
   request do not always name their pointer; they use the one of the latest press.
   This amends ADR-364 §9: a finger and a pen now reach a connector point from further away.

   | Target, screen px | mouse | pen | finger |
   |---|---|---|---|
   | line | 8 | 12 | 22 |
   | line label, from the edge of its chip | 0 | 12 | 22 |
   | end, middle and label handle of a selected line | 12 | 16 | 22 |
   | corner | 10 | 14 | 22 |
   | rotation handle | 12 | 16 | 22 |
   | connector point | 14 | 16 | 22 |
   | table boundary, half-width | 4 | 8 | 22 |

2. **The wider part gives way, the exact part does not.** Within the mouse's distance a handle
   of the selection wins, as before. The part that only a finger or a pen has stops at the inner
   half of any object under 88 px on the screen: a 24–48 px note can be moved and its neighbour
   taken. The closest of a corner, the rotation handle and the handles of a line wins. A handle
   can only be pulled, so a tap never uses the wider zone, and a tap on a corner or a rotation
   handle that lies over another object chooses that object. A label hides the handle it stands
   on, as a rule the bend in the middle of the line: beside the label a finger and a pen take
   the label, and to bend the line there one moves the label away first, as with a mouse.
3. **A line does not take a touch from an object.** Beyond 8 px it answers only over bare canvas
   or inside a section of 88 px and more.
4. **Next to another object only the visible mark is a connector control.** There a connector
   point answers within its painted 6.5 px and only to a drag; a click chooses the object. The
   ring of a «+» outside its 24 px disc passes a mouse or a pen press to the canvas, and so does
   Shift with a click on the disc. For a finger the ring gives way to the middle of a small
   object only. The section an object stands in is its ground, not a neighbour. An armed creation
   tool hides the four «+». The object itself is its own, whatever its size: a connector point
   stands 9 px outside it, and a finger or a pen that lands on the object moves it.
5. **The «+» on touch: the first tap asks, the second acts, a drag draws a line.** Nothing is
   read from `pointerleave` of a finger. A tap elsewhere puts the «+» down. The card stands
   beside the 44 px button and never over it, on the side where it covers the panels least. A
   press must begin on the card to confirm it. With a mouse the card opens after 200 ms and
   closes 200 ms after the pointer leaves, so it does not appear on the way to something else.
6. **A table boundary keeps its 8 px strip.** A finger or a pen that lands beside it and moves
   across it takes the boundary; a tap in the same place is still for the header. The zone ends
   at a quarter of the header, so its middle half stays its own. Outside the table only a
   selected one answers. The merge bar lies above the strips.
7. **44 px controls on a coarse pointer** live in one stylesheet, `touch-targets.css`: the
   sticker sheet, the object menu, the object bars, the whole Properties panel for every kind of
   object and the zoom buttons. The sheet puts both sides in one row and is no higher than it was. A swatch keeps
   its 32 px picture and gets a 44 px target. On a phone the zoom buttons grow in height only.
   There the bar of a selected text takes the strip at the top that other objects have, and the
   object menu stays within 480 px on a low screen and scrolls, so canvas is left to tap past it.
   A bar keeps the height it is placed by. For a finger the painted bar is then measured, after
   its buttons have wrapped, and again when its size changes. Beside the right edge it moves in
   by the width it has, so its last button stays on the screen; the row of a sticker sheet wraps
   for the same reason. A bar that lies on its own object goes above it or under it, clear of the
   handles when they fit too; a sticker sheet, which has the bottom edge, goes to the top one.
   With no room on either side it stays, and so does the bar of a text being written, where the
   camera moves the object instead.

**Consequences.** `handOver` passes a press, with the rest of its gesture, to the element it was
meant for; the browser has already chosen the topmost one. Object lookups run on a press and
when the pointer moves over a «+» or a connector point, not on every movement over the board.
The object menu has taller rows and scrolls sooner. Tests: `hitTolerance.test.ts`,
`barSpot.test.ts`,
`e2e/touch-targets.spec.ts`, `e2e/touch-table.spec.ts`, `e2e/touch-controls.spec.ts`,
`e2e/continue-neighbours.spec.ts`. The test WebKit gets touches made by a script, so Safari on
iPad and iPhone is checked by hand.

## ADR-366: One account of what covers the edges of a small screen (amends ADR-119, ADR-235, ADR-320, ADR-323)

**Status:** proposed (2026-12-25), accepted when the package is merged. UX audit package PKG-05:
UX-113, 129, 131, 136, 138, 139, 143, 146, 148, 155.

**Context.** The rail, the zoom panel, the sticker sheet, the voting line and the hint each had
their own offsets and knew nothing of each other. On a phone the rail was taller than the screen
and took undo with it, the sheet lay on the zoom panel, the voting line lay on the notes' counters
and on the rail, and a new shape appeared under the rail. The properties panel covered the whole
canvas. A vote counter had a fixed size, left a small object and lay on a comment pin.

**Decision.**
1. **The layers report themselves; one function places them.** Each layer gives its element to
   `edges/canvasEdges.ts` (`useEdge`). The pure `edgeLayout` gets their sizes, the canvas and its
   part above an on-screen keyboard, and answers where the rail, the zoom panel and the plate
   stand and which rectangle of the canvas stays free. The sheet is at the bottom, the zoom panel
   above it (a sheet that is measured at the top lifts nothing and gives its
   place there up from the rail and from new objects), the plate beside or above that. The counters, «Fit» and a new object read the same
   answer. It works on a window up to 900 px or with a coarse pointer. A wider window with a
   mouse keeps its layout: no variable is written there. The `+` of an object belongs to the
   canvas and goes under a panel; one that the zoom panel or a sheet would cover steps to its
   object, at most to its edge. A page enlarged by the browser is not mistaken for a keyboard.
   Nothing moves while a finger is down, nor before its click: a panel that arrives under the
   finger would take the tap meant for the object. A layer that then comes under the last press
   on the canvas stays unseen for 350 ms, because the second tap of a double tap belongs to the
   object there. A layer anywhere else shows at once. The same tap also creates or selects, and
   the bar of the object or its `+` may appear under the finger before the click: a click that
   lands on a control which was not there at the press is dropped (`edges/strayClick.ts`).
2. **The rail scrolls its tools, never undo and redo.** When it does not fit, the list above the
   last separator scrolls and a shade shows there is more. Its flyouts are placed against the window.
   With a keyboard open the rail ends above it, if at least 200 px remain.
3. **Properties take a part of the room, not the room.** Up to 900 px the panel is the lower half
   of the workspace; on a low wide screen it is a column at the right, 260 to 340 px, so
   that the zoom panel still fits beside it. The canvas gets smaller, so the rail with undo stays, and the camera moves only when
   the selected object would be covered. The sticker sheet and the selection plate step aside
   while the panel is open: they say the same. The menus of the header open over the panel.
   The start of an empty room keeps to the canvas and scrolls there. When the text controls are
   pinned to the top of a phone's canvas, the camera puts the note being written below them.
   In a window over 900 px whose canvas is narrower, the sheet stands to the right of the rail.
4. **A new object without a point of its own** appears in the free rectangle and, while something
   stands there, a step aside. A point given by a tap is not corrected.
5. **A counter is inside its object or not drawn, and voting comes before a clear place.** The
   largest form with a button that fits is taken. It moves along the object's edge away from a
   comment pin and from what lies above the object, close to the edge if need be. With no clear
   place the smallest form with a button covers as little of the upper objects as it can. What
   lies below is not in the way. Where the `+` has no room beside the number (under 48 px for a
   finger and a mouse alike), the number is the button: a press gives the vote and the next takes
   it back. Its target is 24×24 px, whole on its object, while the drawn number keeps its 20 px,
   and my vote is told by a filled plate. A drag that starts on the number is handed to the canvas
   and a pinch takes it away, so neither gives a vote. The number alone is left on an object under
   24 px, or when a pin takes the place of a target. If no object on the screen can take a vote,
   the voting line and the panel say «Zoom in to vote», and where numbers are the buttons the
   panel says so; the words change once the camera has rested for 300 ms. Counters never lie on
   each other: in a pile the front one is placed first, and a pile too tight for that is shared in
   the way that leaves most buttons, then most `+`. An object hidden whole under a note or a
   picture has no counter, which would read as the upper one's. When no form fits, the counter
   waits for a closer zoom. What lies above is searched once per change of the document, not per
   frame of the camera. The box of a rotated object is its bounding box, as before.
6. **The header shows the time of the running timer at any width**, to a guest and a reader too, and
   pressing it opens the panel. The room's name gives way first and keeps its arrow. On a phone
   voting still marks «Run» with a dot, because the voting line carries its own time.
7. **The action of a long dialog stands in its foot.** «New room» and «Take it with you» use the
   `footer` of `Dialog`, which does not scroll. A dialog is measured in `dvh`, so the browser's
   own bar does not cover the foot. The answer to that action, an error or a progress, stands
   above the foot (`notice`), outside the scroll and in a live region.

**Rejected.** More offsets and z-index per screen: that is how the overlaps appeared. A rail that
folds into «More»: undo and the tools would move under the finger with every turn. A properties
sheet over the canvas with a drag handle: a second sheet beside the sticker's, and the object
still under it.

**Consequences.** ADR-323 stands: the sheet itself is unchanged. A counter may be missing on an
object smaller than its number at a small scale, and in a dense pile some notes keep only a
number, or none. Coming closer brings the buttons back. Tests: `edges/edgeLayout.test.ts`,
`vote/chipPlacement.test.ts`, `e2e/narrow-layout.spec.ts`, `e2e/narrow-window.spec.ts`, `e2e/touch-taps.spec.ts`. The test
browsers have no on-screen keyboard, and touches in WebKit are made by a script: a real phone is
checked by hand.

## ADR-367: One answer to "can this run, and why not" (amends ADR-040, ADR-080, ADR-127, ADR-322, ADR-327)

**Status:** proposed (2026-12-24), accepted when the change is merged. UX audit: UX-071, UX-077,
UX-078, UX-079, UX-086, UX-097, UX-105, UX-106.

**Context.** Each surface decided for itself whether a command was available, mostly by "something
is selected". The document refused a locked object (ADR-040), but the menu, the panel and the keys
offered the action and then did nothing; Delete asked to delete no objects. A reader saw a panel
greyed by CSS that the keyboard could still walk. A few document and server commands did not check
the lock at all: clearing the content, the name, the image description, text and connector updates
of the API, the notes of a slide.

**Decision.**

1. **The registry answers.** `commandRefusal(command, context)` returns the reason or nothing, in
   this order: the right to write, the lock, the command's own condition. The canvas menu, the bar
   and the panel, the command search and the keys ask it. A command declares `needs`: `read` runs
   for a reader, `unlocked` changes what a lock protects; without it only the right to write is asked.
2. **A lock stops a command only when everything selected is locked.** A mixed selection keeps the
   command, which acts on the unlocked objects, as ADR-040 says. Unlocking, copying, duplicating,
   moving (ADR-210) and the layer order stay available.
3. **The reason is visible once and reachable everywhere.** The menu and the panel show one line:
   how to unlock, or who can. A refused icon keeps focus (`aria-disabled`) and its tooltip carries
   the reason; a refused key on a locked selection shows a notice and opens no dialog. Delete
   asks again when it runs, because a lock or a role may change while a menu is open.
4. **The model is the guard.** Every document command that writes the content of an object refuses
   a locked one and leaves no undo step; `lockCoverage.test.ts` walks them for every kind. The
   server refuses the same with `OBJECT_LOCKED`. Moving, ordering and grouping are not content.
5. **A double click never falls through an object.** On an object without an editor it selects, and
   names the lock if there is one. Empty canvas and the inside of a section still add a sticker
   (ADR-327).
6. **«Connect» works from one object.** It starts the pending line of ADR-080: the next object
   clicked is the other end, the line leaves the side facing it; Escape or losing the right to
   write cancels. Two selected objects are joined at once, as before.
7. **Keys 1–7 paint cards** with their own colour, in the row they already show, one undo step for
   the selection. A selection of cards and other objects together is still not painted.
8. **A menu lists what this selection can do.** A context in `menus.json` says what its kind could
   ever do; a row that applies to none of the selected objects is left out. Copy style and
   paste style are offered for objects that have a style.

**Consequences.** A new command states `needs` instead of checking in a component. A lock is still
coordination, not access control: a direct document write passes it (ADR-107). Deleting an unlocked
container still removes locked objects inside it. A line started from the keyboard is finished with
the pointer. Tests: `commandRefusal.test.ts`, `gestureDoubleClick.test.ts`, `cardTone.test.ts`,
`packages/doc/src/lockCoverage.test.ts`, `apps/sync/commands.test.mjs`, `e2e/lock-rights.spec.ts`.

## ADR-368: A room answers a sync request after it has loaded (amends ADR-160)

**Context.** The first socket of a room starts its load from the database, and the library
answers that socket's sync request at once, from the document that is still empty. The client
takes the answer for the whole room: it reports "saved" with no objects, decides that the room is
empty and does not fit the camera when the content arrives a moment later. A click in that moment
selects nothing. The slower the database, the longer the gap.

**Decision.** While a room is loading, the server keeps the sync requests of its sockets and
answers them when the load ends, so the first answer holds the content. Only the request waits.
An edit is applied at once, because its author may leave before the load ends; awareness is echoed
at once, because a client closes a connection on which it hears nothing for 30 seconds. After a
failed load the requests are dropped and the socket closes with 1011, as ADR-160 says. A room that
is already loaded is not delayed.

**Consequences.** "Saved" in the client means the content has arrived. A socket keeps the document
it joined instead of asking for it by name, so a late message cannot create an empty copy of a
room. Tests: `apps/sync/sync-websocket.test.mjs`.

## ADR-369: An edit made while the room loads is saved like any other (amends ADR-084, ADR-368)

**Context.** ADR-368 applies an edit at once even when the room is still loading. The store began
to listen to the document only after the load, so such an edit never entered the log: it stayed in
memory until the last person left. The store also answered "nothing is waiting", and the client was
told "saved" about 70 ms after the edit. A failed load or a restart lost an edit that had been
acknowledged. The window is usually milliseconds; a slow database makes it seconds.

**Decision.** A room counts as unsaved from the moment a socket's document starts to load. The
store reads the stored state first, then in one step takes what the document already holds, applies
the stored state and starts to listen. What the store does not have yet goes to the log as an
ordinary batch, and the acknowledgement follows that batch. Without such an edit, those who asked
are answered when the load ends. A flush of the previous document of the same room acknowledges
nothing while the next one loads. After a failed load nothing is acknowledged; the client keeps the
edit and sends it again.

Only the news is written: a client that comes back sends its whole document, and a room is not
copied into the log for that. An edit of an object that has not arrived yet counts as well,
although Yjs reports no event for it. The store without a database follows the same rule.

**Consequences.** "Saved" can appear later than before in a room that loads slowly, and it is true.
A loaded room behaves as before. Tests: `apps/sync/early-edits.test.mjs`,
`apps/sync/early-edits.db.test.mjs`.

## ADR-370: CI runs the browser scenarios in two parallel jobs (amends ADR-089, ADR-133)

**Context.** The browser scenarios run one after another and take 65 to 75 minutes on a hosted
runner. The last full runs took 76 to 87 minutes with a limit of 90, and a slow runner stopped one
of them. Every fix adds scenarios.

**Decision.** The CI job becomes two. The first runs `pnpm verify --e2e --shard=1/2`: every step of
the gate and the first half of the scenarios. The second runs `pnpm e2e --shard=2/2`. Playwright
splits by file, so the order inside a file does not change, and each job has its own database. A
failure in one job does not cancel the other. The limit stays 90 minutes per job. The billing
scenarios, the visual baselines and the guide audit run once, in the first job.

More workers in one job are not used: the scenarios would share one server and its limits, and
timing tests would become unstable.

**Consequences.** A change is green when both jobs are. `pnpm verify --e2e` on a developer's
machine is unchanged and still runs everything. A test checks that the jobs together cover every
part. Two jobs use a few more runner minutes for the installation. Tests:
`scripts/workflows.test.mjs`.

## ADR-371: Sending the bytes is the right to show them in this room (amends ADR-249)

**Context.** One organisation stores the same bytes once (ADR-249), and the row remembers the
room of the first upload. The command that creates the picture accepted a file only when it was
uploaded to this room or already used in it. So the second room of an organisation refused a
picture its editor had just uploaded, with `404 FILE_NOT_FOUND`, and a retry could not help. The
same happened after the first room was deleted for good. Reading had a gap of its own: the read
check follows the projection, which is written a second or more after the document, and a browser
that got `404` asks again only after half a minute.

**Decision.**

- **The upload route vouches for the file it has just stored.** It passes the id of the row that
  came out of this request's bytes to its own command, and the command accepts that id. The
  statement is an argument inside the server: it lives for one command, is written nowhere, and no
  field of an HTTP, MCP or websocket request can set it.
- **Knowing an id still opens nothing.** A command that names a file of another room or another
  organisation answers `404`, as before. An upload opens the file in the room it was sent to, not
  in the room that had it first.
- **An open room also answers "is this file used here" from its document.** The projection remains
  the answer for a closed room and for the collector.
- **Reuse restarts the grace period.** Storing the same bytes again clears `unreferenced_since`, so
  the collector cannot take a file between the upload and the next projection.

**Rejected.** A stored list of rooms per file: the object in the room already says it, and a stored
grant would outlive the picture. A second row per room: the storage quota would count the same
bytes twice.

**Consequences.** No schema change. The picture in the second room does not depend on the first: a
deleted first room leaves it in place, because the collector asks about every room. The first
upload's file name stays with the row, so the original downloaded in the second room carries that
name; the same was already true inside one room and after a backup import. Tests:
`apps/sync/files-reuse.db.test.mjs`, `e2e/images.spec.ts`.

## ADR-372: A line and a card are chosen like any other object, and a line knows its author (amends ADR-046, ADR-058, ADR-365)

**Context.** Shift and a click added a sticker or a shape to the selection, but a line or a card
replaced it, so two lines could not be styled together without a marquee around the whole diagram.
Ctrl and ⌘ added nothing anywhere. The left button chose a line by its layer; the right button
asked for the object first and took the section under the line, so inside a section a line had no
menu. Info said "Unknown" for a line drawn a second ago: lines, cards and the copy grown from a
"+" were inserted past `createWidget`, the only place that wrote the author.

**Decision.**
1. **Shift, Ctrl and ⌘ with a click mean the same for every object:** it joins the selection or
   leaves it, a group as a whole. This holds for a line, its label, a card, a kanban by its header
   and a locked object, and for a reader. A click in an empty place with the key loses nothing.
2. **What can also be pulled answers at the release.** A press with the key on a card, a line, a
   label or a handle changes the selection only when the pointer did not travel past 4 px; past
   that it is the drag it was before. So is Ctrl or ⌘ on any object, because these keys also turn
   the magnet off. Shift on a sticker or a shape still answers at the press. A release outside the
   canvas counts too, so no answer waits for a later press. Escape ends the press: the selection
   stays the one Escape leaves. Two clicks with the key cancel each other out, so a double click on
   a card or a kanban title chooses what it opens. A handle or a connector
   point of the selection does not take such a click from the object under it, and the "+" lets
   Ctrl and ⌘ through as it did Shift.
3. **Control-click on a Mac is still the right button.** The menu it opens drops the waiting
   answer, so the selection is the one before the press. ⌘ or Ctrl on a link still opens the link.
4. **One function finds the line for both buttons:** `lineUnder`, by the painted order and the
   distances of ADR-365. The menu, a tap in «Select several» and the left click ask it, so
   a line over a section or a kanban has its own menu. An object painted over the line keeps its
   own, and one that covers the label of a line takes the click instead of the label, for either
   button. One exception stays: in a chosen table section the left click on a line over a cell takes
   the cell (ADR-204), while the right button opens the menu of the line.
5. **One function writes the author and the time:** `stamped`. Drawing a line, «Connect», the "+"
   with its copy and a new card use it, as other objects do. The value is the person's name and the
   moment, never an address; it is as visible in the room as the stamp of a sticker, no more. A copy
   keeps the stamp of its original, an edit does not touch it, and a template or an object made
   earlier stays "Unknown": nothing is guessed. The API, MCP and agents already wrote it.

**Consequences.** The document gets two more fields for each new line, card and grown copy; no
migration. Tests: `additivePress.test.ts`, `canvasTargets.test.ts`,
`packages/doc/src/connectors.test.ts`, `e2e/connector-select.spec.ts`.

## ADR-373: A copy takes a line with both of its objects, and never the timer (amends ADR-023, ADR-075, ADR-138, ADR-367)

**Status:** proposed (2026-12-27), accepted when the change is merged. UX audit: UX-089, UX-109.

**Context.** A line has no place of its own, so a paste skipped a line copied without its objects
(ADR-138). The commands did not know that: with one line selected, Copy and Duplicate did nothing
and Cut deleted the line for good. The timer is the opposite case. A room has one (ADR-075), and
Run, the chip and the panel drive the first they find, but a copy made a second countdown nobody
could control.

**Decision.** `copyScope(board, ids)` answers what a copy of a selection holds and what it leaves
behind. Copying, cutting, duplicating and the notices all read it.

- A line goes with both of its objects, whether or not it is selected itself.
- A kind marked `single` in the kind registry is never copied. Today it is the timer. This covers
  a timer inside a copied frame or group as well.
- When nothing is left to copy, Copy, Cut and Duplicate are unavailable for one reason
  (`copyRefusal`, ADR-367) on the menu, the panel, the search and the keys. The clipboard keeps
  what it had.
- When something is left, it is copied, and a notice says that the timer was not. A selected line
  that was not copied is named as well. A line outside the selection is not: it stays in place.
- Cut leaves the timer in the room; a timer inside a cut frame moves to the frame's parent. A
  selected line stays when neither of its objects is cut.
- A line that loses one of its objects to a cut is deleted with it, selected or not, because a line
  cannot live without an object. The clipboard does not hold it, so a notice says how many such
  lines went and that ⌘Z brings them back. One undo restores the whole cut.
- Every reason is said: a timer and a line in one selection give one notice with both. The next
  copy, cut, duplicate, undo or redo takes the notice down, because it is about the last action.
- Where a person may not change the room, ⌘X and ⌘D answer with that and not with the rule above.
- A paste skips a timer that a tab with an older build put on the clipboard.

A copy of a whole room, a version and a backup are not a copy of a selection: they hold the timer.

**Consequences.** Second timers made before this change stay in their rooms. They are ordinary
objects that anybody who edits can delete, and no migration touches them. The rule lives in the
clients: the server has no command that copies objects, so it has nothing to check. Tests:
`packages/doc/src/clipboard.test.ts`, `commandRefusal.test.ts`, `e2e/copy-scope.spec.ts`.

## ADR-374: A colour control names the colour that is painted (amends ADR-127, ADR-129, ADR-273)

**Status:** proposed (2026-12-27), accepted when the change is merged. UX audit: UX-085, UX-088,
UX-092, UX-093.

**Context.** The places that set a colour offer different lists, and a colour outside the list was
shown as something else: the field in the panel said Auto about a dark blue text, the window said
"not in the palette" about a palette colour, and the line button named an automatic line after the
ink painted at that moment. Some choices did nothing. `#58534e` and `#1a1a1a` are old defaults that
read as Auto (ADR-273), and they were also what Graphite and the panel's Dark stored. The Plain line
preset kept the colour the line had.

**Decision.**

- `currentInk(stored)` is the one reading of a text or line colour: a palette entry, a person's own
  hex, or Auto. The bar, the window, the menu and the panel all use it. A control whose list lacks
  the current colour shows it by name beside the list.
- A chosen Graphite is stored one step away, as `#58534f` (`chosenInk`). It paints as Graphite, and
  `paletteValue` reads it back as the palette entry. The old value cannot leave the list of old
  defaults: rooms and agents hold lines that wrote it without anybody choosing it. The panel's Dark
  writes the same ink as the window's Dark.
- A line preset without a colour returns the line to Auto.
- The note under the text size speaks about the selected kind: the sheet, the shape or the text
  box. With a size set by hand it gives that size and says how to return to Auto.

The lists themselves stay different; one set of colours for every place is a separate decision.

**Consequences.** No stored value changes. A Graphite chosen before this change is still Auto and
has to be chosen again. Tests: `colorLevels.test.ts`, `colorWindowData.test.ts`,
`packages/doc/src/clipboard.test.ts`, `e2e/true-colours.spec.ts`.

## ADR-375: A way out of a room leads back to it, and a status says what is true (amends ADR-081, ADR-266, ADR-326, ADR-333)

**Status:** proposed (2026-12-27), accepted when the change is merged. UX audit: UX-009, UX-014,
UX-031, UX-033, UX-038, UX-074, UX-075, UX-121, UX-122, UX-171.

**Context.** Help replaced the room in its tab, and "Back to the room" led to the home. The agent
settings left the room without a way back and without a word about the external agent. The room
settings said "Connected" about an external agent to everybody who was able to connect one, and
"Disconnect" opened the window that issues access. Other places named a thing without a way to
reach it, or named it by an internal id.

**Decision.**

- **Help from a room opens in a new tab.** The link carries `?from=<id>`, a random id that means
  something only in this browser: `remo.room.handoff` maps it to the room's address. The address
  is not in the help URL, because that URL is shared, and a room with a public link opens by its
  address alone. The link sends no `Referer` and gives no `opener`. The help tab reads the id once,
  deletes the record, removes the id from the URL and keeps the address for its own life in
  `remo.room.return` (`sessionStorage`). With `noopener` a new tab has no other private channel,
  so one short-lived record is the least there is. A link that was offered and never opened leaves
  its record; five are kept at most.
- **The way back is built, not followed.** What is stored is an address of a room (`[a-z0-9-]`),
  checked on reading; the link is `roomLink(address)`. No stored or shared value can lead to
  another site. An id this browser does not know leads to the home, as before.
- Leaving a room for the organisation screens writes its address to `remo.room.return`; the home
  and another room clear it. The agent settings read the same record: they show one link back and,
  beside it, the external agent of that room.
  Whoever may not manage it reads who may.
- **The external agent's status is the list of grants in force**, read from the server when the
  room settings open. "Disconnect" revokes every one of them with the route that revokes one, and
  the section then shows what the server answers. A failed read is an error with a retry, never a
  status.
- **Quiz is a command** (`run.quiz`) of Run and ⌘K. It quizzes the selected section, or the
  section of the selected object, or the first section with two-sided notes in reading order, and
  the row names that section. Without such notes the row stays and says that they are needed.
- The window of versions that are off opens the room settings for a manager and names the owner
  and the co-owners to everybody else.
- An object in a list is its name, its text, the name or description of its picture, the two ends
  of a line, or its kind; objects that would read the same are numbered. An internal id is never
  shown.
- The client names the copy of a room in the language of the interface and sends the name as
  `title`. The server checks it like any room name; without `title` it answers as before.
- In ⌘K a title that equals the query comes before a title that starts with it.
- A button that is busy in the export window keeps focus (`aria-disabled`, the rule of ADR-320 §5),
  and a button that disappears hands focus to the one that takes its place.

**Amended 2027-01-01, after the check.**

- **The file name of a picture is asked only while "Name and link" is open** in an open panel, four
  at a time, and the questions stop when it closes. The answer is kept in memory per file for the
  life of the tab, for one room, and is dropped with `board.export`. A refusal is not repeated; a
  server failure may be asked again a minute later, when the list opens again. Each question is an
  access check and a storage read, and before this every selection asked about every picture.
- **The end of a session clears both records**: signing out, signing out because the terms were
  declined, ending this session in the list of devices, a changed password, a scheduled deletion.
  They are cleared even when the sign-out request fails. A room no longer writes its address when it
  opens, because a guest room reloaded after sign-out would write it again. `sessionStorage` belongs
  to one tab: another tab open at that moment keeps its own record until it closes.
- **A click on the text of a dialog leaves focus on the dialog itself** (`tabindex="-1"`, no ring),
  so Esc and Tab keep working. It is a rule of the shared `Dialog`; an inline one is not a window
  and is unchanged.
- The text of an object in a list is shown as written. It is plain already, so "a < b and c > d"
  loses nothing.

**Consequences.** Help opened with the middle button or from the browser's menu leads back too.
A cleared storage or another browser leads to the home. "Back to the room" opens the room in the
help tab, so the room can be open in two tabs. Tests: `roomReturn.test.ts`, `objectNames.test.ts`, `originalNames.test.ts`,
`quizEntry.test.ts`, `commandSearch.test.ts`, `iam-api.test.mjs`, `e2e/room-ways.spec.ts`.

## ADR-377: A discussion can be reopened and says what it is about, and a vote has no more votes than objects (amends ADR-074, ADR-104, ADR-105, ADR-119)

**Status:** proposed (2026-12-27), accepted when the change is merged. UX audit: UX-114, UX-115,
UX-116, UX-117, UX-119.

**Context.** The server could reopen a discussion, but no button asked for it: a question resolved
by mistake left the list for good unless somebody wrote a new reply. Every discussion was captioned
as one on a sticky note, also those on a frame, on a point and on a deleted object. The unread count
compared an account id with a `user:<id>` subject, so a person's own comment was always new to them.
A commenter had «More» on the rail switched off, although «Comment» is in it. A vote could be
started with eleven votes for three objects, although one object takes one vote from a person.

**Decision.**

1. **Reopen.** A resolved discussion has «Reopen» on the Resolved tab. It is the command that
   resolves, `PATCH {resolved}`, with the other target: the same right (`board.comment`), an audit
   row of its own (`comment.reopened`), the same nudge to everyone in the room. A reply still
   reopens too. The thread leaves the tab it was on; a keyboard focus goes to that tab.
   When the request fails, the focus stays on the button.
2. **Quota.** One object takes one vote from a person, and several votes for one object are not
   added. So the quota is never above the number of objects.
   - The window lowers the number with the selection and says why it stops. It remembers the choice:
     selecting the objects again brings it back. With nothing selected the steppers wait.
   - The server lowers a higher number to the number of objects and answers with the number it
     applied. It does not refuse: the extra votes could never be spent, so a client that sends them
     starts the same vote. A number outside 1–100 is still `BAD_QUOTA`. The API is the only
     way to start a vote; agents and MCP have none.
   - A session stored before this rule is read through the same cap. It stays open, its votes stay.
   - An object deleted during a vote has no counter, so the room does not promise a vote for it. A
     vote already given to it is spent and stays in the results, as before. The session keeps the
     list it started with, so undoing the deletion brings the object and its vote back. When every object
     of the vote is deleted, nobody has votes left. A room that is still loading shows the
     server's numbers: only an object the room knows as deleted is taken off. The panel says one
     number of votes per person, the one the balance under it counts from.
   - Above 100 objects the number stops at 100, the server's ceiling, and the window says that.
3. **Caption.** The panel, the pin, the composer, the placement hint and the exported legend use one phrase
   (`commentPlace`): the kind of the object and its first words, a point on the canvas, or a deleted
   object. An object without words is named by its kind alone, never by an id. What kind a deleted
   object was is not stored.
4. **«More» for a commenter.** The rail opens «More» to a person who may comment but not edit.
   «Comment» works there; the other rows say why they do not. A viewer and a visitor of a
   public link still have it off, and so does an editor whose edits are stopped.
5. **Unread.** An author and a reader are compared as one kind of subject. Nothing is migrated:
   the count is a query, so old comments read correctly at once. A comment restored from a backup
   has no author account and stays unread until its thread is opened.

**Consequences.** Tests: `iam-api.test.mjs`, `vote-api.test.mjs`, `commentPlace.test.ts`,
`voteModel.test.ts`, `votePanelActions.test.ts`, `board.test.ts`, `e2e/comments.spec.ts`,
`e2e/facilitation.spec.ts`, `e2e/export-backup.spec.ts`.

## ADR-378: The order commands keep a plate under its contents and pass what they cover (amends ADR-039, ADR-242, ADR-285, ADR-367)

**Status:** proposed (2026-12-27), accepted when the change is merged. UX audit: UX-028, UX-068,
UX-072, UX-081, UX-084.

**Context.** «To back» put a sticker under the plate of its own frame, where it was pale and could
not be clicked. «Forward» and «Backward» passed one neighbour of the whole room, so several presses
changed nothing to be seen. ⇧⌘] types «}», and «]» is «ъ» in the Russian layout, so keys matched by
their character did not work. A card has no layer (ADR-039), but every surface offered it the
commands. «Nudge» skipped any object with a parent and wrote a useless shift into a line.

**Decision.**

1. **A plate stays under what stands on it.** «To back» and «Backward» stop right above the
   highest plate an object stands on: its section, a table, a slide, and the sections around them.
   A line stands where both of its objects do, so a line between two cards stays above their
   kanban. A kanban, a timer or an unparented section stands in a section that holds its whole box
   and is painted under it; these kinds do not get a parent from a drop. An object that belongs
   to no frame goes under it as before, and so does a line with one end outside.
2. **A container that goes up takes along its contents and the lines that end on them,** because
   its plate would hide them. «To back» raises a container too, when its own section covers it, and
   then the same holds. Going down hides nothing, so only the chosen objects move, as before. No
   command puts an object under a container it stands in and was above.
3. **What an older command hid comes back.** «To back», «Forward» and «To front» lift the object
   above its plate. The hidden object cannot be clicked, so its frame does it too: «To back»,
   «Backward» and «To front» on the frame put the plate under its contents.
4. **A step passes the nearest object that the selection covers or is covered by.** The whole
   selection passes that one object and keeps its inner order. Covering is measured on the painted
   outline: a turned box, the real height of a kanban, the route of a line. The box of an ellipse
   counts whole, as it does for a click, and the label of a line does not count. With nothing to
   pass, the command is unavailable and says so (ADR-367): on the menu, the panel, the search, and
   as a notice on the key. «To front» and «To back» stay available.
5. **Cards alone have no order commands** in the menu, the panel and the search, and the keys do
   nothing. In a mixed selection the commands act on the other objects.
6. **The order keys are found by their place** (`event.code`), whatever the layout types. While
   something is selected the room keeps them even when the command cannot run: ⌘[ is also «Back» in a
   browser. In a text field they stay with the field. What the key types goes first when it already
   says something: «[» and «]» are themselves on any key (the Brazilian layout has «[» in the place of
   «]»), and a Latin letter, a digit or one of `+ - = _ * / ? . ,` is never an order key. The place of
   «]» types «+» in the German, Spanish and Italian layouts, and ⌘+ is the zoom of the browser;
   there «Forward» and «To front» have no key.
7. **A command writes only the objects it moves,** at heights between their new neighbours. A write
   replaces the whole record, so writing the neighbours could undo another person's edit. A neighbour
   is written only when no height is left between two: old objects of one kind share a height until
   one of them is ordered.
8. **«Nudge» is a command of the registry** and moves everything that has a place of its own, inside a
   frame too, by the rules of a drop: an object whose centre leaves the frame leaves it, one in
   a table cell stays in the cell while the column grows. One rule differs: a drop inside a locked
   frame lets go of its object, and a nudge keeps it in the frame while it stands there. A line and a
   card of a kanban refuse with the reason; a card that no kanban holds is a free object and moves.

**Consequences.** No new field and no migration: `z` is the same number, now often a fraction, as
ADR-285 already allows. Nothing is repaired on read, because an object under a plate cannot be told
from an older deliberate choice. Two people who move an object into a frame and raise that frame at the
same moment can still leave the object under it; any command of point 3 returns it. There is no
panel of layers. Tests: `layerOrder.test.ts`,
`layerOrder.random.test.ts` (point 2 in random rooms), `overlap.test.ts`, `commandsLayers.test.ts`,
`e2e/layer-order.spec.ts`.

## ADR-379: Tidy works without an agent, and a marquee can hold a frame (amends ADR-102, ADR-138, ADR-143)

**Status:** proposed (2027-01-02), accepted when the change is merged. UX audit: UX-070, UX-087,
UX-099, UX-100, UX-101, UX-102, UX-103, UX-104.

**Context.** «Tidy up» always created an agent's task, although the engine computes the layout and a
model may only name blocks (ADR-143). Without agents the command was offered and never ran. Inside a
frame every block was one column, so three stickers of the default size did not fit a frame of the
default size. Objects in the way were passed as centres and read as corners. A marquee never took a
frame: after a marquee around it and Delete, the empty frame stayed. The panel of a shape
offered tags, which only notes and cards carry.

**Decision.**

1. **The room tidies by itself.** «Auto», «By prefix», «By type» and «Grid» are computed in the open
   document (`planTidy`), by the same engine and validator as the task, and shown in the same preview.
   Nothing is sent and no agent is asked. «By meaning» stays an agent's task, and only it asks for an
   agent and says what is missing. Applying stays one transaction and one undo step, which never
   joins an edit made right before it. The API and the agent dialog keep the task as it was.
2. **Inside a frame the layout follows the width of the frame.** One block is a grid as wide as
   the frame allows. Several blocks are columns; when those do not fit, the blocks follow one another
   in rows. Objects of different sizes may take rows of their own sizes. The layout is refused only
   when none of this fits, or when a fixed object leaves no room. What is fixed (a locked object, a
   frame inside, an object outside the selection) is passed around by its real box. The frame around
   the selection is not in the way. A frame inside a chosen frame keeps its place and its contents;
   it is laid out when it is chosen itself.
3. **A marquee takes a frame, and a table, when it holds the whole drawn outline.** Touching a frame
   selects the objects inside that the marquee touches, as before, because a frame is a container.
4. **A held frame stands for its contents.** They are not selected beside it, as after a
   click on the frame, so a move, a copy or a delete meets every object once. The same goes for
   objects chosen earlier when Shift adds their frame, and for a frame inside a held frame. A line
   between two objects of one held frame goes with the frame; a line that leaves it is selected by the
   rule of ADR-138, where an end inside a held frame counts as selected.
5. **A held locked frame is selected together with its contents.** The lock protects the frame and not
   what stands in it, so the selection is mixed and ADR-367 applies: a command acts on the objects that
   are not locked, and Delete leaves the frame. An unlocked frame inside a locked one stands for
   its own contents. A move takes everything once (ADR-210).
6. **Tags are offered only where they exist.** The section «Tags» of the panel is shown for a
   selection that has a note or a card; other kinds do not show it. Nothing is removed from documents.
7. **Smaller repairs.** The bar of a kanban and the badge of the selection share one corner above the
   canvas, one under the other, so neither covers the other and the bar takes clicks. Width and height
   of a slide stand one under the other. A number field writes on leaving only when its text differs
   from the value, so Enter is one undo step. The menu of a row turns its heading like the menu of a
   column. A new column or swimlane takes its name from the caller; the document has no default
   name in one language.

**Consequences.** No new field and no migration. A marquee around a frame now deletes the frame with
its contents after the usual question, and one undo returns both. To select all the contents
without the frame, leave a part of its edge outside the marquee. The names of the blocks «Tidy up» creates still
come from the engine in one language (ADR-081). Tests: `tidyPlan.test.ts`, `localTidyPlan.test.ts`,
`marqueeSelection.test.ts`, `hit.test.ts`, `commandsAxis.test.ts`, `e2e/tidy.spec.ts`,
`e2e/frame-panels.spec.ts`.

## ADR-380: An open tab keeps its place in the room: presence, an invitation over a tour, one fit (amends ADR-016, ADR-076, ADR-197, ADR-344, ADR-368)

**Status:** proposed (2027-01-02), accepted when the change is merged. UX audit: UX-169, UX-170,
UX-174.

**Context.** Three states of an open tab went wrong. A change of access opens another connection
for the same document, and its presence counted from zero; the room ignores presence that is not
newer, so the person was missing for everybody else until the count caught up. A tour plays in a
modal dialog, which makes the rest of the page inert, so «Follow» was visible and could not be
pressed. And since ADR-368 a room that loads slowly can receive an edit before its content: the
camera fitted that one object, at 413%, and never the room.

**Decision.**

1. **Presence goes on counting for the life of the document,** whatever connection carries it. A
   document that is replaced, as on a change between viewing and editing, is a new participant and
   starts again, as before.
2. **An awareness entry leaves with the last socket that renewed it, and with no other.** The
   library writes down only the entries it sees for the first time. An entry that came back belonged
   to nobody and stayed for 30 seconds after the person had left or lost access; the late close of a
   dead connection took a live person away.
3. **An invitation to follow is drawn inside the tour that plays in the room.** It takes no focus;
   Tab reaches it, and Space and Enter press it. «Stay» leaves the tour as it is. «Follow» closes the
   tour first, because a tour holds the camera (ADR-344) and one view cannot obey both.
4. **The automatic fit belongs to the room, not to the first object on the screen.** While the room
   is loading nothing is fitted. When it arrives, all of it is fitted once, also when a note is
   selected or being written.
5. **Without a connection** there is no room to wait for: what is here is shown by the rule of
   ADR-197, and the room is fitted when it arrives, unless the person has moved the view since they
   made something. A room that turns out to hold only what this tab wrote keeps its view.
6. **A dropped connection makes the presence newer.** The room takes a person away with their
   connection and ignores an entry it has already seen, so each drop moves the count on, and the next
   connection brings the person back with its first message. A withdrawn access opens no next
   connection.
7. **A place somebody has asked for is stronger than the automatic fit.** A link to an object waits
   until the room has arrived and been fitted, then puts the object in the middle and keeps the zoom
   of the whole room, as before. Following, a slide, a shown plan, a section or the objects of a vote
   reached while the room loads stay on the screen, and the fit is not made at all. Panning and
   zooming by hand while the room loads does not count as such a place.

**Consequences.** What a guest of the link sees does not change (ADR-362). In a room that loads for
seconds the view may move once under a person who has started to write; the text and the focus stay.
Tests: `packages/doc/src/sync.test.ts`, `apps/web/src/cameraStore.test.ts`,
`apps/sync/presence-owner.test.mjs`, `e2e/room-state.spec.ts`.

## ADR-381: ⌘Z answers for every act on a comment, and a closed editor keeps its Escape (amends ADR-104, ADR-361)

**Status:** proposed (2027-01-02), accepted when the package is merged. UX audit package PKG-19: UX-182, 188.

**Context.** ADR-361 stopped ⌘Z after a deleted comment from taking back an unrelated edit,
and only for the deletion. After a comment was written, answered, resolved or reopened the
same press still removed the last object on the canvas, and nothing said so. In WebKit the
Escape that closes a text editor also cleared the selection: React takes the editor off the
page, and WebKit answers `isContentEditable = false` for a detached node, so the room read
the key as its own. The panel of the object went away and ⌘D did nothing.

**Decision.**
1. **Writing, answering, resolving, reopening and deleting a comment take a place in the
   order of steps.** ⌘Z there changes nothing, says what it does not do and where to do it;
   the next press is the canvas again. The place appears with the click and leaves if the
   server refuses. Discussions stay outside undo (ADR-104).
2. **Several such acts in a row ask for one press.** The word promises that the next ⌘Z
   undoes an edit, so the acts right before it, with no edit between them, go together. The
   word is about the last act.
3. **Whether a key belongs to text is read from the attribute as well** (`isTypingTarget`).
   It survives the removal of the editor in every browser.

**Consequences.** One extra press between a comment and the edit made before it. A pin move
is still undone by ⌘Z. WebKit is not in the CI run, so the test sets the WebKit answer by hand
in Chromium.
