import type { LineFormat, TextDeltaOp, TextMarks } from "@remo/model";
import { canonicalAttributes, canonicalLineFormat, canonicalMarks, marksKey, normalizeDelta } from "@remo/text";

/**
 * Merging one editor's change into a text somebody else has changed (ADR-358).
 *
 * The inline editor knows three versions of a text: the one it last agreed on with the
 * document (`base`), the one a person has just typed (`local`) and the one the document
 * holds now (`current`). Writing `local` as it stands would put back everything that
 * changed in `current` since `base`; these functions write only what `local` changed.
 *
 * Pure functions over deltas: no Yjs and no DOM, so the rules are tested without either.
 */

/** One code point with its canonical attributes: marks, or a line format on `\n`. */
export interface MarkedChar {
  ch: string;
  key: string;
  attributes: TextMarks & LineFormat;
}

export function charsOf(delta: readonly TextDeltaOp[]): MarkedChar[] {
  const chars: MarkedChar[] = [];
  for (const op of delta) {
    // Canonicalising once per operation, not once per character: a long link must not
    // be URL-parsed for every code point.
    const marks = canonicalMarks(op.attributes);
    const line = canonicalLineFormat(op.attributes);
    const marksId = marksKey(marks);
    const lineId = marksKey(line);
    for (const ch of op.insert) {
      chars.push(
        ch === "\n" ? { ch, key: lineId, attributes: line } : { ch, key: marksId, attributes: marks },
      );
    }
  }
  return chars;
}

export function sameChar(a: MarkedChar, b: MarkedChar): boolean {
  return a.ch === b.ch && a.key === b.key;
}

/** Same characters with the same marks and line formats, however the runs are cut. */
export function sameDelta(a: readonly TextDeltaOp[], b: readonly TextDeltaOp[]): boolean {
  const left = normalizeDelta(a);
  const right = normalizeDelta(b);
  return (
    left.length === right.length &&
    left.every(
      (op, index) =>
        op.insert === right[index]!.insert &&
        marksKey(op.attributes) === marksKey(right[index]!.attributes),
    )
  );
}

/**
 * Above this many inserted and deleted characters the changed middle counts as replaced.
 *
 * The limit is on the size of the change, not on the distance between its parts: two
 * short edits at the ends of a long text are still two short edits.
 */
const MAX_EDITS = 2_000;

/** For every character of `a`, the index of the same character in `b`, or -1. */
function align(a: readonly MarkedChar[], b: readonly MarkedChar[]): Int32Array {
  const map = new Int32Array(a.length).fill(-1);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  // Marks first: they tell which of two equal letters is the new one. Then by letter,
  // because a character whose marks changed is still the same character.
  for (const same of [sameChar, (x: MarkedChar, y: MarkedChar) => x.ch === y.ch]) {
    while (start < endA && start < endB && same(a[start]!, b[start]!)) {
      map[start] = start;
      start += 1;
    }
    while (endA > start && endB > start && same(a[endA - 1]!, b[endB - 1]!)) {
      endA -= 1;
      endB -= 1;
      map[endA] = endB;
    }
  }

  const rows = endA - start;
  const columns = endB - start;
  if (!rows || !columns) return map;

  // Shortest edit script of the middle (Myers, 1986): somebody else may have changed
  // several places since the last agreement, and one span over all of them would be a
  // guess. `reach[k]` is the furthest row on diagonal `k = row - column`.
  const limit = Math.min(rows + columns, MAX_EDITS);
  const reach = new Int32Array(2 * limit + 3);
  const middle = limit + 1;
  const trace: Int32Array[] = [];
  const fromColumn = (at: Int32Array, center: number, k: number, edits: number): boolean =>
    k === -edits || (k !== edits && at[center + k - 1]! < at[center + k + 1]!);
  for (let edits = 0; edits <= limit; edits += 1) {
    // The diagonals of the previous step, -edits..edits, to walk back over.
    trace.push(reach.slice(middle - edits - 1, middle + edits + 2));
    for (let k = -edits; k <= edits; k += 2) {
      let row = fromColumn(reach, middle, k, edits) ? reach[middle + k + 1]! : reach[middle + k - 1]! + 1;
      while (row < rows && row - k < columns && a[start + row]!.ch === b[start + row - k]!.ch) row += 1;
      reach[middle + k] = row;
      if (row < rows || row - k < columns) continue;

      let i = rows;
      let j = columns;
      for (let step = edits; step >= 0; step -= 1) {
        const at = trace[step]!;
        const inserted = fromColumn(at, step + 1, i - j, step);
        const previous = i - j + (inserted ? 1 : -1);
        const row0 = step ? at[step + 1 + previous]! : 0;
        const column0 = step ? row0 - previous : 0;
        const head = step && !inserted ? row0 + 1 : row0;
        while (i > head) {
          i -= 1;
          j -= 1;
          map[start + i] = start + j;
        }
        i = row0;
        j = column0;
      }
      return map;
    }
  }
  return map;
}

/** `current` with the attributes `local` changed since `base`; the others stay. */
function mergedAttributes(
  base: MarkedChar,
  local: MarkedChar,
  current: MarkedChar,
): TextMarks & LineFormat {
  if (base.key === local.key) return current.attributes;
  // A line format is one value — a level without its list means nothing — so the last
  // person to set it wins. Marks are independent: bold and italic from two people add up.
  if (current.ch === "\n") return local.attributes;
  const before = base.attributes as Record<string, unknown>;
  const after = local.attributes as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...current.attributes };
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[name] === after[name]) continue;
    if (after[name] === undefined) delete merged[name];
    else merged[name] = after[name];
  }
  return canonicalAttributes({ insert: current.ch, attributes: merged as TextMarks });
}

/** Apply the change `base` → `local` to `current` and return the result. */
export function rebaseDelta(
  base: readonly TextDeltaOp[],
  local: readonly TextDeltaOp[],
  current: readonly TextDeltaOp[],
): TextDeltaOp[] {
  // The ordinary keystroke: nobody else has changed the text.
  if (sameDelta(base, current)) return normalizeDelta(local);

  const baseChars = charsOf(base);
  const localChars = charsOf(local);
  const currentChars = charsOf(current);
  const toLocal = align(baseChars, localChars);
  const toCurrent = align(baseChars, currentChars);

  const removed = new Set<number>();
  const changed = new Map<number, TextMarks & LineFormat>();
  /** Typed characters, by the index in `current` they follow; -1 is the start. */
  const inserted = new Map<number, MarkedChar[]>();

  let next = 0;
  let after = -1;
  const takeInserted = (until: number): void => {
    if (next >= until) return;
    const list = inserted.get(after) ?? [];
    list.push(...localChars.slice(next, until));
    inserted.set(after, list);
    next = until;
  };
  baseChars.forEach((char, index) => {
    const inLocal = toLocal[index]!;
    const inCurrent = toCurrent[index]!;
    if (inLocal < 0) {
      if (inCurrent >= 0) removed.add(inCurrent);
      return;
    }
    takeInserted(inLocal);
    next = inLocal + 1;
    if (inCurrent < 0) return;
    after = inCurrent;
    changed.set(inCurrent, mergedAttributes(char, localChars[inLocal]!, currentChars[inCurrent]!));
  });
  takeInserted(localChars.length);

  const out: TextDeltaOp[] = [];
  const push = (ch: string, attributes: TextMarks & LineFormat): void => {
    out.push(Object.keys(attributes).length ? { insert: ch, attributes } : { insert: ch });
  };
  const pushInserted = (at: number): void => {
    for (const char of inserted.get(at) ?? []) push(char.ch, char.attributes);
  };
  pushInserted(-1);
  currentChars.forEach((char, index) => {
    if (!removed.has(index)) push(char.ch, changed.get(index) ?? char.attributes);
    pushInserted(index);
  });
  return normalizeDelta(out);
}

/**
 * Where UTF-16 `offsets` of `from` are in `to`.
 *
 * An offset follows the character before it, so a caret stays after the letter it was
 * typed after; when that letter is gone it falls back to the nearest surviving one.
 */
export function mapTextOffsets(
  from: readonly TextDeltaOp[],
  to: readonly TextDeltaOp[],
  offsets: readonly number[],
): number[] {
  const source = charsOf(from);
  const target = charsOf(to);
  const map = align(source, target);
  const ends: number[] = [];
  let end = 0;
  for (const char of target) ends.push((end += char.ch.length));

  return offsets.map((offset) => {
    let mapped = 0;
    let position = 0;
    for (let index = 0; index < source.length; index += 1) {
      position += source[index]!.ch.length;
      if (position > offset) break;
      if (map[index]! >= 0) mapped = ends[map[index]!]!;
    }
    return mapped;
  });
}
