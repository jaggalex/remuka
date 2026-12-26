/** The selection command contract (ADR-322 §6). These ids describe UI actions only. */
export const SELECTION_METRIC_NAMES = Object.freeze(["command.selection", "command.run", "command.undo"]);
const COMMAND_IDS = new Set([
  "editText", "colour", "shadow", "copy", "paste", "cut", "duplicate", "copyLink", "copyStyle",
  "pasteStyle", "clearContent", "rotate90", "resetRotation", "rotateLeft15", "rotateRight15",
  "info", "front", "forward", "backward", "back", "lock", "unlockAll", "tidy", "group", "ungroup",
  "frame.cover", "frame.toTable", "frame.toFree", "image.naturalSize", "image.downloadOriginal",
  "properties", "delete", "text.size", "text.align", "text.colour", "text.bold", "text.italic",
  "text.strike", "text.bullet", "text.checklist", "text.link", "connect", "sticky.back", "sticky.visual", "sticky.front",
  "shape.border", "shape.borderWidth", "shape.kind", "line.routing", "line.width", "line.dash",
  "line.ends", "image.description", "image.replace", "image.open", "section.back",
  "axis.rename", "axis.insertBefore", "axis.insertAfter", "axis.moveBack", "axis.moveForward",
  "selection.align", "selection.distribute", "selection.types", "text.block",
  "axis.size", "axis.duplicate", "axis.vertical", "axis.delete", "kanban.column.color",
  "kanban.column.wip", "kanban.card.add", "kanban.column.add", "kanban.lane.add",
  "kanban.card.copy", "kanban.card.duplicate", "kanban.card.color", "kanban.card.delete",
  "table.cell.merge", "table.cell.split", "table.cell.insertAbove", "table.cell.insertBelow",
  "table.cell.insertLeft", "table.cell.insertRight", "table.cell.duplicateRow",
  "table.cell.duplicateColumn", "sticky.peek", "select.many", "kanban.menu",
]);
const OBJECT_TYPES = new Set([
  "canvas", "mixed", "sticky_note", "shape", "text", "connector", "image", "frame", "table",
  "kanban", "card", "other",
]);
const SCOPES = new Set([
  "canvas", "object", "selection", "table.column", "table.row", "table.cell", "kanban.body",
  "kanban.column", "kanban.lane", "kanban.cell", "kanban.card",
]);
const SURFACES = new Set(["bar", "menu", "palette", "key", "panel"]);
const TARGET_KEYS = ["objectType", "scope", "selectionCount"];
const COMMAND_KEYS = [...TARGET_KEYS, "commandId", "surface"];

const intInRange = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

export function validSelectionMetric(name, props) {
  if (!props || typeof props !== "object" || !SELECTION_METRIC_NAMES.includes(name)) return false;
  if (
    !OBJECT_TYPES.has(props.objectType) || !SCOPES.has(props.scope) ||
    !intInRange(props.selectionCount, 100000)
  ) return false;

  const keys = Object.keys(props);
  if (name === "command.selection") return keys.length === 3 && keys.every(key => TARGET_KEYS.includes(key));
  if (!COMMAND_IDS.has(props.commandId) || !SURFACES.has(props.surface)) return false;
  if (name === "command.undo") {
    return intInRange(props.undoMs, 5000) && keys.every(key => COMMAND_KEYS.includes(key) || key === "undoMs");
  }
  return (props.selectionMs === undefined || intInRange(props.selectionMs, 86400000)) &&
    keys.every(key => COMMAND_KEYS.includes(key) || key === "selectionMs");
}
