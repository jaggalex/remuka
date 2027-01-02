/**
 * A selection of a room → the operations of a tidy plan (ADR-143, ADR-379).
 *
 * One function for both callers: the room lays a selection out by itself, and the agent's
 * task does the same after a model has named the blocks. It reads the document and returns
 * positions; it writes nothing and calls nobody.
 */
import { PlanError } from "./limits.mjs";
import { expandSelection } from "./model-context.mjs";
import { TIDY_STRATEGIES, boxOf, buildTidyLayout } from "./tidy.mjs";

const FRAME_PAD = 24;
const FRAME_HEADER = 44;

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 10) / 10 : fallback;
}

/** The inner rectangle of a frame: below its title band, inside its padding. */
export function frameArea(frame) {
  return {
    x: frame.x - frame.width / 2 + FRAME_PAD,
    y: frame.y - frame.height / 2 + FRAME_HEADER,
    width: Math.max(0, frame.width - FRAME_PAD * 2),
    height: Math.max(0, frame.height - FRAME_HEADER - FRAME_PAD),
  };
}

/** The strategy a task asked for, or `auto` when it did not say. */
export function tidyStrategy(value) {
  return TIDY_STRATEGIES.includes(value) ? value : "auto";
}

/**
 * The movable set of a tidy, split by where it lives.
 *
 * - each selected frame is a group laid out **inside** itself (ADR-143): what stands in it
 *   directly. A frame inside it keeps its place and is a group of its own;
 * - selected free objects form one group that may get block frames;
 * - a selected child of an unselected frame is laid out inside that frame;
 * - connectors are never placed.
 */
export function tidyGroups(ydoc, selectionIds) {
  const widgets = ydoc.getMap("widgets");
  const expanded = expandSelection(ydoc, selectionIds);
  const frameIds = expanded.objects
    .filter((object) => object.type === "frame")
    .map((object) => object.id);
  const frameSet = new Set(frameIds);
  const groups = [];
  const moved = new Set();

  /** The containers around an object, the nearest first. */
  const containersOf = (id) => {
    const chain = [];
    let parent = widgets.get(id)?.parentId ?? null;
    while (parent && !chain.includes(String(parent))) {
      chain.push(String(parent));
      parent = widgets.get(parent)?.parentId ?? null;
    }
    return chain;
  };
  const insideSelectedFrame = (id) => containersOf(id).some((parent) => frameSet.has(parent));

  const addFrameGroup = (frameId) => {
    const frameWidget = widgets.get(frameId);
    if (!frameWidget) return;
    const items = expanded.objects.filter(
      (object) => object.type !== "frame" && object.parentId === frameId && !moved.has(object.id),
    );
    const frame = {
      id: frameId,
      x: finite(frameWidget.x),
      y: finite(frameWidget.y),
      width: finite(frameWidget.width),
      height: finite(frameWidget.height),
    };
    groups.push({
      kind: "frame",
      frameId,
      frame,
      area: frameArea(frame),
      // The frames around this one are its surroundings, not things in its way.
      around: containersOf(frameId),
      inner: expanded.objects.filter(
        (object) => object.type === "frame" && object.parentId === frameId,
      ),
      items: items.map((item) => ({ ...item, containerId: frameId })),
    });
    for (const item of items) moved.add(item.id);
  };

  for (const frameId of frameIds) addFrameGroup(frameId);

  // Selected children of an **unselected** frame are still ours to move: they stay
  // inside their parent. Tidy them inside that frame instead of skipping everything,
  // which used to end in TIDY_EMPTY when a marquee started inside a big frame.
  const implicitFrames = new Set();
  for (const object of expanded.objects) {
    if (object.type === "frame" || moved.has(object.id)) continue;
    const parent = object.parentId;
    if (!parent || frameSet.has(parent)) continue;
    const frame = widgets.get(parent);
    if (frame?.type === "frame") implicitFrames.add(parent);
  }
  for (const frameId of implicitFrames) addFrameGroup(frameId);

  const free = expanded.objects.filter((object) => {
    if (object.type === "frame") return false;
    if (moved.has(object.id)) return false;
    // Anything still parented is inside a container tidy does not lay out: leave it alone.
    return !object.parentId;
  });

  const skipped = expanded.objects.filter(
    (object) =>
      object.type !== "frame" &&
      !moved.has(object.id) &&
      object.parentId &&
      !frameSet.has(object.parentId),
  );

  if (free.length) {
    for (const item of free) moved.add(item.id);
    const bounds = free.reduce(
      (acc, item) => ({
        minX: Math.min(acc.minX, item.x - item.width / 2),
        minY: Math.min(acc.minY, item.y - item.height / 2),
      }),
      { minX: Infinity, minY: Infinity },
    );
    groups.push({
      kind: "free",
      frameId: null,
      frame: null,
      area: null,
      around: [],
      inner: [],
      origin: { x: bounds.minX, y: bounds.minY },
      items: free,
    });
  }

  // Everything that is not ours to move is an obstacle, including a selected frame
  // when the free group is laid out beside it.
  const movable = new Set(groups.flatMap((group) => group.items.map((item) => item.id)));
  const foreign = [];
  widgets.forEach((widget, id) => {
    const key = String(id);
    if (widget.type === "connector" || movable.has(key)) return;
    if (insideSelectedFrame(key)) return;
    // The parent of an implicit group is its area, not an obstacle inside itself.
    if (implicitFrames.has(key)) return;
    foreign.push({
      id: key,
      x: finite(widget.x),
      y: finite(widget.y),
      width: finite(widget.width),
      height: finite(widget.height),
    });
  });

  return {
    groups,
    moved: [...moved],
    free: free.map((item) => item.id),
    skipped: skipped.map((item) => item.id),
    foreign,
    frames: frameIds,
    expanded,
  };
}

function warning(code, message, extra = {}) {
  return { code, message, ...extra };
}

/**
 * What a group must not cover, as the corner boxes the layout works with: the document
 * stores centres.
 *
 * A frame's contents are laid out inside it, so the frame's own box is not an obstacle;
 * a locked object is, and it stays exactly where it is (ADR-143).
 */
function obstaclesFor(facts, group, lockedItems) {
  const strangers = facts.foreign.map((box) => ({ ...boxOf(box), id: box.id }));
  const pinned = [...lockedItems, ...group.inner].map((item) => ({ ...boxOf(item), id: item.id }));
  if (group.kind === "free") return [...strangers, ...pinned];
  const area = group.area;
  return [
    ...strangers.filter(
      (box) =>
        box.id !== group.frameId &&
        !group.around.includes(box.id) &&
        box.x + box.width > area.x &&
        box.x < area.x + area.width &&
        box.y + box.height > area.y &&
        box.y < area.y + area.height,
    ),
    ...pinned,
  ];
}

/**
 * Selection → plan operations. Pure given the document, the strategy and the model's
 * labels; the runner validates the result against the same board before storing it.
 */
export function buildTidyOperations(ydoc, {
  selectionIds,
  strategy = "auto",
  labels = null,
} = {}) {
  const facts = tidyGroups(ydoc, selectionIds);
  if (!facts.groups.length) {
    throw new PlanError(
      "TIDY_EMPTY",
      "there is nothing to tidy: select objects that are free on the canvas or inside a selected frame",
    );
  }

  const operations = [];
  const frames = [];
  const placements = [];
  const warnings = [];
  let usedStrategy = tidyStrategy(strategy);
  const lockedSkipped = [];

  const widgetsMap = ydoc.getMap("widgets");
  const tablesSkipped = [];
  for (const group of facts.groups) {
    // A table section is a fixed block: its objects live in cells, so tidy leaves the
    // section, its members and their cells exactly as they are (ADR-201).
    const section = group.kind === "frame" ? widgetsMap.get(group.frameId) : null;
    if (section?.layout?.kind === "table" && section.layout.active !== false) {
      tablesSkipped.push({ id: group.frameId, title: String(section.title ?? "") });
      continue;
    }
    const locked = group.items.filter((item) => item.locked);
    for (const item of locked) lockedSkipped.push(item.id);
    const items = group.items.filter((item) => !item.locked);
    if (!items.length) {
      warnings.push(
        warning(
          "TIDY_GROUP_EMPTY",
          group.kind === "frame"
            ? "every object in this frame is locked; the frame stays as it is"
            : "every selected object is locked; nothing moves",
          group.frameId ? { tempId: group.frameId } : {},
        ),
      );
      continue;
    }

    let layout;
    try {
      layout = buildTidyLayout({
        items: items.map((item) => ({
          ...item,
          containerId: group.kind === "frame" ? group.frameId : null,
        })),
        strategy: tidyStrategy(strategy),
        labels,
        area: group.area,
        origin: group.origin ?? { x: group.area?.x ?? 0, y: group.area?.y ?? 0 },
        foreign: obstaclesFor(facts, group, locked),
        createBlocks: group.kind === "free",
      });
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw new PlanError("TIDY_LAYOUT_FAILED", error?.message ?? String(error));
    }
    usedStrategy = layout.strategy;
    frames.push(...layout.frames);
    placements.push(...layout.placements);
    warnings.push(...layout.warnings);
  }

  if (lockedSkipped.length) {
    warnings.push(
      warning(
        "TIDY_LOCKED_SKIPPED",
        `${lockedSkipped.length} locked ${lockedSkipped.length === 1 ? "object was" : "objects were"} left in place`,
        { tempIds: lockedSkipped },
      ),
    );
  }
  if (facts.skipped.length) {
    warnings.push(
      warning(
        "TIDY_NOT_SELECTED_FRAME",
        `${facts.skipped.length} object(s) belong to a frame you did not select and were left alone`,
        { tempIds: facts.skipped },
      ),
    );
  }
  for (const table of tablesSkipped) {
    warnings.push(
      warning(
        "TIDY_TABLE_SKIPPED",
        `table "${table.title}" was not changed: its layout is its cells`,
        { tempId: table.id, title: table.title },
      ),
    );
  }
  if (!frames.length && !placements.length && tablesSkipped.length) {
    throw new PlanError(
      "TIDY_TABLE_ONLY",
      "a table section keeps its cells; tidy does not rearrange it",
    );
  }
  if (!frames.length && !placements.length) {
    throw new PlanError(
      "TIDY_EMPTY",
      "there is nothing to tidy: every selected object is locked or belongs to a frame that was not selected",
    );
  }

  if (frames.length) operations.push({ op: "create_widgets", objects: frames });
  if (placements.length) operations.push({ op: "place_widgets", items: placements });

  return {
    operations,
    strategy: usedStrategy,
    requestedStrategy: tidyStrategy(strategy),
    frames,
    placements,
    warnings,
    locked: lockedSkipped,
    selectionIds: facts.moved,
    counts: {
      objects: placements.length,
      frames: frames.length,
      locked: lockedSkipped.length,
    },
  };
}
