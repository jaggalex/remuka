/**
 * Deck slide builder, deterministic checks and placement (ADR-337).
 *
 * Plain ESM with a hand-written declaration file, like `@remo/agent-plan`: the sync
 * service and the web app read one source without a build step. Nothing here touches
 * Yjs, React or a database — the builder is a pure function and the checks are data in,
 * diagnostics out.
 *
 * Coordinates are centre-anchored like every widget on the board (ADR-001). The builder
 * works from fractions of the content area, so 16:9 and 4:3 share one layout table and
 * the type scale never changes with the format.
 *
 * Accent and surface travel as *roles*, not hex: `style.color = "deck-accent"` and
 * `style.fillColor = "deck-surface"` are resolved from `meta.deck_theme` by the render
 * context (ADR-337 amendment 06.12.2026). A client that does not know the role falls back
 * to Auto ink and the paper fill.
 */
import {
  ACCENT_MIN,
  boxesFor,
  DECK_FORMAT_IDS,
  DECK_FORMATS,
  DECK_GRID,
  DECK_LAYOUT_BY_ID,
  DECK_LAYOUTS,
  DECK_MARGIN,
  DECK_THEME_BY_ID,
  DECK_THEMES,
  DeckError,
  isBlank,
  isRecord,
  MAX_ALT,
  MAX_FILE_ID,
  resolveFormat,
  resolveLayout,
  resolveTheme,
  TYPE_SCALE,
  widgetStyle,
} from "./deck-data.mjs";

export {
  boxesFor,
  DECK_FORMAT_IDS,
  DECK_FORMATS,
  DECK_GRID,
  DECK_LAYOUT_BY_ID,
  DECK_LAYOUTS,
  DECK_MARGIN,
  DECK_THEME_BY_ID,
  DECK_THEMES,
  DeckError,
  TYPE_SCALE,
};

/** Slot names a layout understands, and the definitions behind them. */
function slotMap(record) {
  return new Map(record.slots.map((slot) => [slot.name, slot]));
}

function validateSlots(record, slots) {
  if (!isRecord(slots)) throw new DeckError("BAD_SLOTS", "slots must be an object");
  const known = slotMap(record);
  for (const name of Object.keys(slots)) {
    if (!known.has(name)) {
      throw new DeckError("UNKNOWN_SLOT", `${record.id} has no slot ${name}`);
    }
  }
  for (const slot of record.slots) {
    const value = slots[slot.name];
    if (isBlank(value)) continue;
    if (slot.type === "text" || slot.type === "markdown") {
      if (typeof value !== "string") {
        throw new DeckError("BAD_SLOT", `${slot.name} must be a string`);
      }
      if ([...value].length > slot.max) {
        throw new DeckError("SLOT_TOO_LONG", `${slot.name} is longer than ${slot.max}`);
      }
      if (slot.maxLines && value.split(/\r?\n/).length > slot.maxLines) {
        throw new DeckError("SLOT_TOO_MANY_LINES", `${slot.name} has more than ${slot.maxLines} lines`);
      }
      continue;
    }
    if (slot.type === "number") {
      if (typeof value !== "string" && typeof value !== "number") {
        throw new DeckError("BAD_SLOT", `${slot.name} must be a string or a number`);
      }
      if ([...String(value)].length > slot.max) {
        throw new DeckError("SLOT_TOO_LONG", `${slot.name} is longer than ${slot.max}`);
      }
      continue;
    }
    if (slot.type === "bullets") {
      if (!Array.isArray(value)) throw new DeckError("BAD_SLOT", `${slot.name} must be an array`);
      if (value.length > slot.max) {
        throw new DeckError("BULLETS_TOO_MANY", `${slot.name} has more than ${slot.max} items`);
      }
      if (value.length < slot.min) {
        throw new DeckError("BULLETS_TOO_FEW", `${slot.name} needs at least ${slot.min} items`);
      }
      for (const [index, item] of value.entries()) {
        if (typeof item !== "string") {
          throw new DeckError("BAD_SLOT", `${slot.name}[${index}] must be a string`);
        }
        if ([...item].length > slot.itemMax) {
          throw new DeckError(
            "SLOT_TOO_LONG",
            `${slot.name}[${index}] is longer than ${slot.itemMax}`,
          );
        }
      }
      continue;
    }
    if (slot.type === "image") {
      if (!isRecord(value)) throw new DeckError("BAD_SLOT", `${slot.name} must be an object`);
      if (typeof value.fileId !== "string" || value.fileId.length === 0) {
        throw new DeckError("BAD_SLOT", `${slot.name}.fileId is required`);
      }
      if ([...value.fileId].length > MAX_FILE_ID) {
        throw new DeckError("SLOT_TOO_LONG", `${slot.name}.fileId is longer than ${MAX_FILE_ID}`);
      }
      if (typeof value.alt !== "string" || value.alt.trim() === "") {
        throw new DeckError("BAD_SLOT", `${slot.name}.alt is required`);
      }
      const altMax = slot.max ?? MAX_ALT;
      if ([...value.alt].length > altMax) {
        throw new DeckError("SLOT_TOO_LONG", `${slot.name}.alt is longer than ${altMax}`);
      }
    }
  }
}

function normalizeOrigin(origin, format) {
  if (origin === undefined || origin === null) {
    return { x: format.width / 2, y: format.height / 2 };
  }
  if (!isRecord(origin)) throw new DeckError("BAD_ORIGIN", "origin must be {x, y}");
  const x = Number(origin.x);
  const y = Number(origin.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new DeckError("BAD_ORIGIN", "origin must contain finite x and y");
  }
  return { x, y };
}

/**
 * Build one slide as plan data.
 *
 * `origin` is the frame's centre in canvas coordinates, matching `nextSlidePosition`.
 * The result separates `frame` from `children` so the caller can stage both: `add_slides`
 * creates the frame through `board.item.create` and each child as an ordinary widget.
 *
 * Decoration (surface plates, the quote mark) comes first in `children`, so a caller that
 * preserves array order paints it underneath the text.
 */
export function buildSlide({ layout, slots = {}, format = "16:9", themeId = "paper", origin } = {}) {
  const record = resolveLayout(layout);
  const formatSpec = resolveFormat(format);
  const theme = resolveTheme(themeId);
  if (!isRecord(slots)) throw new DeckError("BAD_SLOTS", "slots must be an object");
  validateSlots(record, slots);
  const values = slots;

  const frameOrigin = normalizeOrigin(origin, formatSpec);
  const boxes = boxesFor(record, format);
  // A two-column title of up to 40 characters can wrap to two 96 px lines at 4:3 (and
  // at 16:9 near the limit). Reserve the second line and move the whole card row down;
  // the old single-line box let the second line cover the cards.
  const titleValue = values.title;
  if (record.id === "two_columns" && typeof titleValue === "string") {
    const capacity = format === "4:3" ? 24 : 30;
    if (titleValue.trim().length > capacity) {
      boxes.title = { ...boxes.title, y: boxes.title.y + 48, height: boxes.title.height + 96 };
      for (const name of ["left-plate", "right-plate", "leftHeading", "left", "rightHeading", "right"]) {
        boxes[name] = { ...boxes[name], y: boxes[name].y + 96 };
      }
    }
  }
  // The boxes are relative to a frame at the canvas origin; shift them to the frame's
  // centre so a caller that passes `nextSlidePosition` gets an absolute plan.
  const offsetX = frameOrigin.x - formatSpec.width / 2;
  const offsetY = frameOrigin.y - formatSpec.height / 2;
  const place = (geometry) => ({
    ...geometry,
    x: geometry.x + offsetX,
    y: geometry.y + offsetY,
  });
  const children = [];

  for (const decoration of record.decor) {
    const geometry = boxes[decoration.name];
    children.push({
      slot: decoration.name,
      type: decoration.type,
      ...place(geometry),
      ...(decoration.content !== undefined ? { content: decoration.content } : {}),
      ...(decoration.type === "shape" ? { shapeKind: "rectangle" } : {}),
      style: widgetStyle(decoration.style),
    });
  }

  for (const slot of record.slots) {
    const value = values[slot.name];
    if (isBlank(value)) continue;
    const geometry = boxes[slot.name];
    if (slot.type === "image") {
      children.push({
        slot: slot.name,
        type: "image",
        ...place(geometry),
        fileId: value.fileId,
        alt: value.alt,
        style: widgetStyle(slot.style),
      });
      continue;
    }
    if (slot.type === "bullets") {
      children.push({
        slot: slot.name,
        type: "text",
        ...place(geometry),
        markdown: value.map((item) => `- ${item}`).join("\n"),
        style: widgetStyle(slot.style),
      });
      continue;
    }
    if (slot.type === "markdown") {
      children.push({
        slot: slot.name,
        type: "text",
        ...place(geometry),
        markdown: value,
        style: widgetStyle(slot.style),
      });
      continue;
    }
    children.push({
      slot: slot.name,
      type: "text",
      ...place(geometry),
      content: String(value),
      style: widgetStyle(slot.style),
    });
  }

  return {
    layout: record.id,
    name: record.name,
    format: formatSpec.id,
    themeId: theme.id,
    frame: {
      x: frameOrigin.x,
      y: frameOrigin.y,
      width: formatSpec.width,
      height: formatSpec.height,
    },
    children,
  };
}

/**
 * Deterministic checks before a browser measures fonts (ADR-337).
 *
 * The result is a list of `{ code, slot, message }`; an empty list means the slide passes
 * everything this package can prove. No text measurement happens here — wrapping and
 * overflow are a `render_view` check, not a server promise.
 */
export function checkSlide({ layout, slots = {} } = {}) {
  const record = resolveLayout(layout);
  const values = isRecord(slots) ? slots : {};
  const known = slotMap(record);
  const issues = [];

  for (const name of Object.keys(values)) {
    if (!known.has(name) && !isBlank(values[name])) {
      issues.push({
        code: "UNKNOWN_SLOT",
        slot: name,
        message: `${record.id} has no slot ${name}`,
      });
    }
  }

  const hasContent = record.slots.some((slot) => !isBlank(values[slot.name]));
  if (!hasContent) {
    return issues.length ? issues : [{ code: "SLIDE_EMPTY", slot: null, message: "the slide has no content" }];
  }

  for (const decoration of record.decor) {
    if (
      decoration.type === "text" &&
      decoration.style.color === "deck-accent" &&
      decoration.style.fontSize < ACCENT_MIN
    ) {
      issues.push({
        code: "ACCENT_TOO_SMALL",
        slot: decoration.name,
        message: `${decoration.name} is accent text at ${decoration.style.fontSize}px; the minimum is ${ACCENT_MIN}px`,
      });
    }
  }

  for (const slot of record.slots) {
    const value = values[slot.name];
    if (isBlank(value)) {
      if (slot.required) {
        issues.push({
          code: "SLOT_REQUIRED",
          slot: slot.name,
          message: `${slot.name} is required`,
        });
      }
      continue;
    }

    if (slot.style.color === "deck-accent" && slot.style.fontSize < ACCENT_MIN) {
      issues.push({
        code: "ACCENT_TOO_SMALL",
        slot: slot.name,
        message: `${slot.name} is accent text at ${slot.style.fontSize}px; the minimum is ${ACCENT_MIN}px`,
      });
    }

    if (slot.type === "text" || slot.type === "markdown") {
      if (typeof value !== "string") {
        issues.push({ code: "SLOT_INVALID", slot: slot.name, message: `${slot.name} must be a string` });
        continue;
      }
      if ([...value].length > slot.max) {
        issues.push({
          code: "SLOT_TOO_LONG",
          slot: slot.name,
          message: `${slot.name} is longer than ${slot.max} characters`,
        });
      }
      if (slot.maxLines && value.split(/\r?\n/).length > slot.maxLines) {
        issues.push({
          code: "SLOT_TOO_MANY_LINES",
          slot: slot.name,
          message: `${slot.name} has more than ${slot.maxLines} lines`,
        });
      }
      continue;
    }

    if (slot.type === "number") {
      if (typeof value !== "string" && typeof value !== "number") {
        issues.push({
          code: "SLOT_INVALID",
          slot: slot.name,
          message: `${slot.name} must be a string or a number`,
        });
        continue;
      }
      if ([...String(value)].length > slot.max) {
        issues.push({
          code: "SLOT_TOO_LONG",
          slot: slot.name,
          message: `${slot.name} is longer than ${slot.max} characters`,
        });
      }
      continue;
    }

    if (slot.type === "bullets") {
      if (!Array.isArray(value)) {
        issues.push({ code: "SLOT_INVALID", slot: slot.name, message: `${slot.name} must be an array` });
        continue;
      }
      if (value.length > slot.max) {
        issues.push({
          code: "BULLETS_TOO_MANY",
          slot: slot.name,
          message: `${slot.name} has ${value.length} items; the maximum is ${slot.max}`,
        });
      }
      if (value.length < slot.min) {
        issues.push({
          code: "BULLETS_TOO_FEW",
          slot: slot.name,
          message: `${slot.name} has ${value.length} items; the minimum is ${slot.min}`,
        });
      }
      for (const [index, item] of value.entries()) {
        if (typeof item !== "string") {
          issues.push({
            code: "SLOT_INVALID",
            slot: slot.name,
            message: `${slot.name}[${index}] must be a string`,
          });
        } else if ([...item].length > slot.itemMax) {
          issues.push({
            code: "SLOT_TOO_LONG",
            slot: slot.name,
            message: `${slot.name}[${index}] is longer than ${slot.itemMax} characters`,
          });
        }
      }
      continue;
    }

    if (slot.type === "image") {
      if (!isRecord(value) || typeof value.fileId !== "string" || value.fileId.length === 0) {
        issues.push({
          code: "SLOT_INVALID",
          slot: slot.name,
          message: `${slot.name}.fileId is required`,
        });
        continue;
      }
      if (typeof value.alt !== "string" || value.alt.trim() === "") {
        issues.push({
          code: "SLOT_INVALID",
          slot: slot.name,
          message: `${slot.name}.alt is required`,
        });
      } else if ([...value.alt].length > (slot.max ?? MAX_ALT)) {
        issues.push({
          code: "SLOT_TOO_LONG",
          slot: slot.name,
          message: `${slot.name}.alt is longer than ${slot.max ?? MAX_ALT} characters`,
        });
      } else if ([...value.fileId].length > MAX_FILE_ID) {
        issues.push({
          code: "SLOT_TOO_LONG",
          slot: slot.name,
          message: `${slot.name}.fileId is longer than ${MAX_FILE_ID} characters`,
        });
      }
    }
  }

  return issues;
}

function overlaps(a, b) {
  return (
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 &&
    Math.abs(a.y - b.y) < (a.height + b.height) / 2
  );
}

/**
 * The next free slide position, right of the rightmost existing slide (ADR-337).
 *
 * Frames and the result are centre-anchored. The rightmost frame is the one with the
 * largest centre x; because a wider neighbour can still reach past it, the candidate
 * steps right by one slide plus the gap until its box is free. There is no row wrapping:
 * a deck grows to the right, not into a second row.
 */
export function nextSlidePosition({ frames = [], width, height, gap = 160 } = {}) {
  const slideWidth = Number(width);
  const slideHeight = Number(height);
  const spacing = Number(gap);
  if (!Number.isFinite(slideWidth) || slideWidth <= 0) {
    throw new DeckError("BAD_INPUT", "width must be a positive number");
  }
  if (!Number.isFinite(slideHeight) || slideHeight <= 0) {
    throw new DeckError("BAD_INPUT", "height must be a positive number");
  }
  if (!Number.isFinite(spacing) || spacing < 0) {
    throw new DeckError("BAD_INPUT", "gap must be zero or a positive number");
  }
  if (!Array.isArray(frames)) throw new DeckError("BAD_INPUT", "frames must be an array");

  const boxes = frames.map((frame, index) => {
    if (!isRecord(frame)) throw new DeckError("BAD_INPUT", `frames[${index}] must be an object`);
    const x = Number(frame.x);
    const y = Number(frame.y);
    const frameWidth = Number(frame.width);
    const frameHeight = Number(frame.height);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(frameWidth) ||
      frameWidth <= 0 ||
      !Number.isFinite(frameHeight) ||
      frameHeight <= 0
    ) {
      throw new DeckError("BAD_INPUT", `frames[${index}] must have finite x/y and a positive size`);
    }
    return { x, y, width: frameWidth, height: frameHeight };
  });

  if (!boxes.length) return { x: slideWidth / 2, y: slideHeight / 2 };

  let rightmost = boxes[0];
  for (const candidate of boxes) {
    if (candidate.x > rightmost.x) rightmost = candidate;
  }

  const centerY = rightmost.y;
  let centerX = rightmost.x + rightmost.width / 2 + spacing + slideWidth / 2;
  const step = slideWidth + spacing;
  while (boxes.some((candidate) => overlaps({ x: centerX, y: centerY, width: slideWidth, height: slideHeight }, candidate))) {
    centerX += step;
  }
  return { x: centerX, y: centerY };
}
