## What it gives

A free field where the team thinks: sticky notes for ideas, shapes for diagrams, text for labels, frames for grouping. All of it is visible to every participant in real time.

## When to use

- Collect ideas before a structure appears.
- Draw a diagram of a process or an architecture.
- Run a meeting where people add sticky notes in parallel.

## How it works

An object has a type, a position, and a size. The type defines whether it can be connected and whether it contains text. Layers are set by type: text is always on top, frames and kanban are below. In detail — [/guide/concepts/board](/guide/concepts/board).

**Tools.** The rail holds seven tools — select, sticky note, shape, text, connector, frame, picture — and **More**: card, table, kanban, comment, templates. Undo and redo sit in the same panel under the hairline. Clicking the active tool, or its marker, opens its variants: note colour, shape kind, connector type. The choice is remembered in this browser for the next object. A double-click on empty canvas adds a sticker and opens it for typing. A selection bar holds no more than seven buttons and **⋯**; **⋯** opens the one properties panel on the right, and opening comments closes it. More — [/help/en/room.panel](/help/en/room.panel).

**Zoom and movement.** The wheel and two fingers on a trackpad move the room; a trackpad pinch, or the wheel with `⌘`/`Ctrl`, zooms around the pointer. With a mouse, drag with the middle or the right button, or with `Alt` and the left one. On a tablet or a phone, one finger on empty canvas moves the room and two fingers zoom anywhere, even over an object, which stays where it is. One finger on an object moves the object, and a long touch opens its menu, the same one as `⋯`. The selection marquee is drawn with a mouse or a pen. It takes everything it touches, and a frame only when it holds all of it; the contents then go with the frame. With a finger, choose **Select several** in the object’s menu or on its bar, tap the objects one by one, then tap **Done**.

**Size.** A sticky note, text, shape and frame resize with the corner handles. In a sticky note and a shape the text fits the new box instead of being stretched, while an explicitly set text size is kept; in a frame the contents keep their size and position, and membership is re-evaluated by the object's centre. The size and the membership change in one undo step.

**Shapes.** Five kinds: a rectangle, a rounded rectangle, an ellipse, a diamond, a triangle. The **Shape** tool or the `R`/`O` key arms a shape: drag across the board to draw it at the size you want, `Shift` makes a square or a circle, `Alt` grows it from the press point. Change the kind of a finished shape on its bar (**Kind ▾**); **Sharp** and **Rounded** switch the rectangle. Text, colour, size and connectors stay, and one undo restores the previous kind. A connector meets the drawn outline, not the corner of its box.

**Back side.** A sticky note can have a second side — an answer. The **Back side** button on its bar opens it in the same editor: the question stays on the front, the answer sits on the back with a folded corner. An empty back is not saved; a copy and a backup keep both sides, and a card conversion drops the back. Answers are shown by the section, not by the sticker — [/guide/capabilities/facilitation](/guide/capabilities/facilitation). To look at one answer yourself, select the sticker and press **Space**: the selection badge says “Visible only to you” and the rest stay on the confirmed side.

**Rotation.** A shape, sticky note, free text, image and frame turn with the handle above the top side; text, fill and connectors turn with the object. `Shift` rounds the angle to 15°, without it the angle softly snaps to 0/90/180/270 within 3°; `⌘⇧←` and `⌘⇧→` turn by 15°, and the object menu has **Rotate 90°** and **Reset rotation**. Several objects turn about their common centre. When a turned shape is resized, the opposite corner stays put and connectors stay on the outline. Kanban, tables, connectors and cards do not turn; connector labels stay horizontal. In detail — [/help/en/objects.rotate](/help/en/objects.rotate).

**Colour.** An object has several roles — sheet or fill, border, text, line and connector label — and all take values from one palette: seven tones at three levels plus named White, Black and Transparent. A fill with no colour is called **Transparent**, while a border or a line is **None**. Change a colour with the sample on the object bar, the palette in the rail or keys 1–7; details are in [/guide/concepts/colors](/guide/concepts/colors).

## Example

Input: three sticky notes and one frame. Action: drag the sticky notes inside the frame, then move the frame. Result: the sticky notes move with the frame, and their relative position is preserved.

## What you can configure

- the grid: off by default; lines or dots can be turned on in settings;
- the snap threshold to the edges and centers of neighbours;
- camera scale and position;
- room template on creation;
- an object's colour and size.

## Limitations

- Group operations act on the selection; the selection is a set of identifiers, not a property of an object.
- Objects have no permissions of their own: everything is decided in the room.
- Comments exist, but live in a separate server thread anchored to an object, not in the room document.

## Practical instructions

- [/guide/start/first-scenario](/guide/start/first-scenario) — assemble a planning room.
- [/guide/how-to/build-board](/guide/how-to/build-board) — build a room step by step.
- [/guide/how-to/format-text](/guide/how-to/format-text) — format text: headings, lists, a checklist.
- [/guide/how-to/add-image](/guide/how-to/add-image) — add a picture, replace it and download the original.
- [/guide/concepts/colors](/guide/concepts/colors) — the palette and keys 1–7.
- [/guide/how-to/export-backup](/guide/how-to/export-backup) — take the result out.

## Related capabilities

[Connectors](/guide/capabilities/connectors), [frames and kanban](/guide/capabilities/frames-kanban), [export](/guide/capabilities/export).
