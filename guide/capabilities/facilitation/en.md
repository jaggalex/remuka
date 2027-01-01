## What it gives

Tools for a meeting: a timer that everyone sees, voting on objects, and «Позвать всех к себе» (Bring everyone to me).

## When to use

- Timebox a discussion.
- Make a quick decision on a set of options.
- Gather people in one area of the room.

## How it works

The **timer** lives in the room, not in your tab: everyone sees it, and it keeps running even if you closed the panel. Start, pause, resume, +1 minute and reset are available.

**Voting** opens a session on the selected objects. Each person has a quota of votes (3 by default, 100 maximum, but no more than there are objects: one object takes one vote from a person); sessions of one account share one quota, a second browser adds no votes. By default votes are anonymous: only the aggregate is visible. After the session ends the results can be published to the room as plain text: a title, places and votes (up to 10), and the number of participants.

During voting, select **Voting is on** above the canvas. The panel shows how many votes you have left. Select **Show session objects in the room** to bring all the choices into view, even if they are far apart.

In an open session the results name who voted for what after it ends; in an anonymous session only sums are visible, and nobody — including the facilitator — sees the names. Guests by link are shown as a number.

**A section’s answers.** Select a section and choose **Show answers to everyone**: every two-sided sticker in the section turns in 220 ms for everyone, and the camera does not move. While the server confirms, the bar says “Showing answers…”; then “Answers are visible”. **Hide answers from everyone** brings the questions back. On a narrow screen the command lives in a bottom sheet; with reduced motion the side changes at once. A room editor and above can show answers; viewers and commenters see the result. If the section is off screen, a notice with a **Go there** button appears. In detail — [/help/en/facilitation.answers](/help/en/facilitation.answers).

**Quiz.** Select a section and choose **Quiz** on the section bar, in the **Run** menu or in the `⌘K` search: the room walks its two-sided stickers one at a time. **Space** reveals the answer, a second **Space** moves to the next card; `→` and `↓` go next, `←` and `↑` go back, `Esc` ends. The order is the way a person reads: top to bottom, left to right inside a row; stickers without a back are skipped. Participants choose **Watch** and see the same card and the same answer. The section’s confirmed side does not change: after the quiz the section looks as it did before, and the quiz never reaches the document, export, the cover or a backup. A room editor and above can start it.

Before the group reveal, a viewer, commenter or editor can select a two-sided sticker on the canvas and press **Space** to peek at the answer. An editor can also choose **Edit back side**.

**Bring everyone to me** is an invitation. When automatic following (**Follow automatically**) is on, participants' view moves at once; otherwise each person gets a "Follow / Stay" question and decides. The invitation lives in **Run ▾ → Shared viewing → Bring everyone to me**.

## Example

Input: a room with four options. Action: open voting on these objects, quota 2, anonymous. Result: each person votes twice, you see the sum, then you publish the result.

## What you can configure

The timer duration, the vote quota, anonymity, the set of objects for voting.

## Limitations

- One voting session is open in a room at a time.
- Facilitation can be run by a role with the `board.facilitate` capability: editor and above.
- Votes are not revealed if the session is anonymous. In an open session names are visible only after it ends.
- A published result is ordinary text with no formatting: a title, lines like "1. … — N" and the number of participants. The snapshot has no rich styling.
- Follow and an invitation grant no rights: they only move the camera.

## Practical instructions

[Grant access and invite participants](/guide/how-to/share) — roles and the link.

## Related capabilities

[Run a meeting](/guide/how-to/run-meeting), [collaboration](/guide/capabilities/collaboration), [access](/guide/capabilities/access), [roles](/guide/reference/roles).
