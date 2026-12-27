## Result

With one action a facilitator shows the answers of every two-sided sticker in a section, and hides them the same way. People see the same side without the camera moving, and someone who joins later arrives on the confirmed side.

## Who can

- Showing and hiding answers is for a room editor and above: the `board.facilitate` capability.
- When the room shows answers, commenters and viewers see the “Answers are visible” label.
- Before the group reveal, a viewer, commenter or editor can select a two-sided sticker on the canvas and press **Space** to peek at the answer. An editor can also choose **Edit back side**.
- During a presentation the bar is hidden: the presentation shows the confirmed state.

## Steps

1. Select one section.
2. Choose **Show answers to everyone** on the section bar. On screens 900 px wide or narrower the same command opens as a bottom sheet.
3. Wait for confirmation. While the server answers, the button says “Showing answers…”; once confirmed, the “Answers are visible” label appears.
4. **Hide answers from everyone** brings the questions back. Stickers turn both ways in 220 ms.

## Quiz: one card at a time

The facilitator walks the section’s two-sided stickers one by one: the room sees the question, then the answer, then the next card.

1. Select one section and choose **Quiz** on the section bar. **Run → Quiz** and “Quiz” in the command search `⌘K` do the same; with nothing selected the quiz takes the first section with two-sided stickers, and the menu row names it.
2. `Space` reveals the answer. A second `Space` moves to the next card.
3. `→` and `↓` go to the next card, `←` and `↑` to the previous one. `Esc` ends the quiz.

- The order is the way a person reads: top to bottom, left to right inside a row. Stickers without a back are not part of the quiz.
- While the quiz runs, the arrows and `Space` belong to it: the selection does not move and a personal peek does not open.
- The room sees the same card and the same answer: a participant chooses **Watch**. The section’s confirmed side does not change, and after the quiz the section looks as it did before.
- The quiz never reaches the document, export, the cover or a backup.

## What people see

- Every visible two-sided sticker in the section turns at the same time. The camera, selection, connectors and layer order do not move.
- A sticker carried into a shown section appears with its answer at once. If the last back side is removed, the section stays in the “Answers are visible” state and the show button is gone.
- If the section is off screen, a notice says “Answers are visible in ‘…’” with a **Go there** button for ten seconds. The author with an open editor gets no notice: the editor label says the back is visible to the room.
- An editor opened before the command stays on its side until typing ends. Typing is not interrupted and does not lose focus.
- With reduced motion the side changes at once, without the turn.

## Keyboard and screen reader

- The button is reachable from the keyboard: `Tab`, then `Enter` or `Space`. Focus stays on it after the command.
- The “Answers are visible” label is announced once per command; there is no announcement per sticker.

## Errors

- **No connection to the server.** The button is disabled and the bar says “No connection to the server”. Once the connection is back, the command can be repeated.
- **The server refused the command.** The bar says “Answers were not shown: the server did not accept the command” and offers **Retry**. An unconfirmed side is never presented as the room’s result.
- `Ctrl+Z` does not undo showing answers: the reverse action is **Hide answers from everyone**.

## Check

- Answers change for everyone, including a second tab and a guest by link.
- The camera and selection do not move, and reopening the room shows the confirmed side.
- A section without back sides says “No two-sided sticky notes in this section” on a wide screen; on a narrow screen no sheet appears.
- Only the section’s direct two-sided stickers change: a neighbouring section, a nested section and a sticker without a back stay as they were.
- The button works from the keyboard, focus stays on it, and the screen reader reports the result once.
- With reduced motion the side is visible at once.

## Limits

- Showing works by section, not by selection and not by a single sticker. The room sees one sticker’s answer only in a quiz, one card at a time; a personal look is `Space` on the selected sticker.
- There is no personal view of the whole section: the facilitator chooses the side for the whole room. To look at one answer yourself, press Space on the selected sticker.
- Showing answers is not part of undo: use the opposite command.
- Training, merging and splitting stickers, and CSV or Anki export of pairs are for later releases.
