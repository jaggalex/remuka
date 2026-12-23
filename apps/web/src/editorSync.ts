import { htmlFromDelta, linesOf, mapTextOffsets, rebaseDelta, sameDelta } from "@remo/doc";
import type { TextDeltaOp } from "@remo/model";
import { deltaFromDom, deltaText } from "./richText";
import {
  lineElements,
  lineFormatOf,
  lineText,
  syncLineAttributes,
} from "./textLineDom";

/**
 * Keeping an open editor and the shared document in step (ADR-358).
 *
 * The editor's DOM and the document both change while a person types: the DOM by their
 * keys, the document by everybody. `EditorSync` remembers the text the two last agreed
 * on. A commit sends that text along, so the document takes only what this person
 * changed; a remote change is drawn into the DOM with the caret kept on its letter.
 *
 * Nothing here is React: the component calls it from its effects and handlers.
 */

type Delta = TextDeltaOp[];

export class EditorSync {
  /** What the DOM read back when it last agreed with the document. */
  private dom: Delta;
  /** The document's text at that moment; a new value means somebody changed it. */
  private doc: Delta;
  /** An IME owns the text node under the caret: the DOM must not be touched. */
  private composing = false;

  constructor(
    private readonly root: HTMLElement,
    /** The document's text now, not the one of the last render. */
    private readonly read: () => Delta,
  ) {
    this.doc = read();
    writeText(root, this.doc);
    this.dom = deltaFromDom(root);
  }

  /** The document holds a change this editor has not drawn yet. */
  get behind(): boolean {
    return !sameDelta(this.read(), this.doc);
  }

  /** Send the DOM's text; `write` stores it as a change made from `base`. */
  commit(write: (text: Delta, base: Delta) => void): void {
    const text = deltaFromDom(this.root);
    const before = this.read();
    const missed = !sameDelta(before, this.doc);
    write(text, this.dom);
    const after = this.read();
    if (sameDelta(after, text)) {
      this.dom = text;
      this.doc = after;
      return;
    }
    // Nothing was stored — the object got locked — so the change is still to be sent.
    if (sameDelta(after, before)) return;
    this.dom = text;
    if (missed) this.pull();
    else this.doc = after;
  }

  /** A line format went to the document by its own command, not by a commit. */
  settle(): void {
    const text = deltaFromDom(this.root);
    const stored = this.read();
    if (!sameDelta(text, stored)) return;
    this.dom = text;
    this.doc = stored;
  }

  /**
   * Draw what the document has and the DOM has not. Returns whether the DOM was rewritten.
   *
   * Two moments wait: an IME composition, and the link window, which works on a saved
   * range of these very nodes. What the person types meanwhile is safe either way,
   * because a commit is a change from `dom`, not the whole text.
   */
  pull(): boolean {
    const stored = this.read();
    const text = deltaFromDom(this.root);
    if (sameDelta(text, stored)) {
      // Our own keystroke came back, or only list numbers moved.
      syncLineAttributes(this.root, stored);
      this.dom = text;
      this.doc = stored;
      return false;
    }
    if (sameDelta(stored, this.doc)) return false;
    if (this.composing || document.activeElement?.closest(".link-window")) return false;

    const merged = rebaseDelta(this.dom, text, stored);
    const pending = !sameDelta(this.dom, text);
    rewrite(this.root, text, merged);
    this.dom = pending ? stored : deltaFromDom(this.root);
    this.doc = stored;
    return true;
  }

  compositionStart(): void {
    this.composing = true;
  }

  compositionEnd(): void {
    this.composing = false;
  }
}

function writeText(root: HTMLElement, delta: Delta): void {
  root.innerHTML = htmlFromDelta(delta);
  // Roles and `aria-checked` for the lines that have a format; the reader ignores
  // them, so the DOM still holds nothing the model cannot store (ADR-252 §9).
  syncLineAttributes(root, delta);
}

/** Replace the editor's text and put the selection back on the same letters. */
function rewrite(root: HTMLElement, from: Delta, to: Delta): void {
  const selection = window.getSelection();
  const { anchorNode, focusNode } = selection ?? {};
  const offsets =
    selection && anchorNode && focusNode && root.contains(anchorNode) && root.contains(focusNode)
      ? [
          textOffset(root, anchorNode, selection.anchorOffset),
          textOffset(root, focusNode, selection.focusOffset),
        ]
      : null;
  // A plain empty line after a formatted one exists only in the editor until something
  // is typed on it (ADR-252 §2.2). The caret is usually there, so the line stays.
  const elements = lineElements(root);
  const last = elements[elements.length - 1];
  const openLine =
    Boolean(last) &&
    lineText(last!) === "" &&
    !lineFormatOf(last!) &&
    elements.length === linesOf(from).length + 1;

  writeText(root, to);
  if (openLine && linesOf(to).at(-1)?.block) {
    const line = document.createElement("div");
    line.appendChild(document.createElement("br"));
    root.appendChild(line);
  }
  if (!selection || !offsets) return;
  const [anchor, focus] = mapTextOffsets(from, to, offsets).map((offset) => pointAt(root, offset));
  selection.setBaseAndExtent(anchor!.node, anchor!.offset, focus!.node, focus!.offset);
}

/** A character no text can hold: private use, and dropped with its clone. */
const CARET = "\uE000";

/**
 * The UTF-16 offset of a DOM point in the text `deltaFromDom` reads.
 *
 * The same reader counts, over a copy of everything before the point: line boundaries,
 * `br`s and zero-width characters then mean here exactly what they mean in the delta.
 */
function textOffset(root: HTMLElement, node: Node, offset: number): number {
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(node, offset);
  const holder = document.createElement("div");
  holder.appendChild(before.cloneContents());
  let end: Node = holder;
  while (end.lastChild && end.lastChild.nodeName !== "BR") end = end.lastChild;
  const caret = document.createTextNode(CARET);
  if (end.nodeType === Node.TEXT_NODE) (end as Text).after(caret);
  else end.appendChild(caret);
  return deltaText(deltaFromDom(holder)).lastIndexOf(CARET);
}

/** The DOM point of a text offset in a freshly written editor: one `div` per line. */
function pointAt(root: HTMLElement, offset: number): { node: Node; offset: number } {
  const lines = lineElements(root);
  let rest = offset;
  for (const [index, line] of lines.entries()) {
    const length = lineText(line).length;
    if (rest > length && index < lines.length - 1) {
      rest -= length + 1;
      continue;
    }
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      if (rest <= text.length) return { node: text, offset: rest };
      rest -= text.length;
    }
    return { node: line, offset: length ? line.childNodes.length : 0 };
  }
  return { node: root, offset: root.childNodes.length };
}

