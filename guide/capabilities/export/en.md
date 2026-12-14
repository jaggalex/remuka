## What it gives

Two different results: an **artifact** for a person (PNG or PDF) and a **backup** for recovery (JSON with all objects and connectors).

## When to use

- Show the result to those who have no access.
- Attach the diagram to a document or a task.
- Save the state before a major restructuring.
- Move the room to another instance.

## How it works

Artifact export selects a scope: selection, frame or the whole room. When a section is shown as a table, the picture contains its grid, headers and fills, and the backup carries the layout and cells. A backup always covers the whole room and carries objects, connectors, text, group names, tags, presentation order and the discussion. Backup import **replaces** all room objects. Comments are replaced only if you can manage the room and the file contains a comment list. An empty list then clears all threads.

A PNG/PDF can include the discussion: enable **Include comments**, and a list of open threads appears below the room with numbered pins on the objects.

## Example

Input: a room with a frame "Sprint". Action: **Export** → **Frame** → **PDF**. Result: the file contains only the content of the frame, not the whole room.

## What you can configure

Choose a scope for PNG and PDF. Room backups include saved tours by default. Clear the checkbox to take the room data without tours. Backups exclude version history, guest links and questions. Restoring a file with tours replaces all existing tours. Otherwise they remain, but some targets may be missing. Issued guest links remain active until revoked or expired.

## Limitations

- An artifact requires the `board.export` permission; a backup requires `board.backup`. Neither is available through a public link.
- Import is irreversible: the room is replaced, old objects are not restored automatically.
- A backup is an open JSON file: it contains the room text, so store it as a working document.

## Practical instructions

- [Export and backup: step by step](/guide/how-to/export-backup) — take the result out and restore a room.

## Related capabilities

Access, saving, canvas.
