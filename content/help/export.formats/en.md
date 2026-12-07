## Result

You get a file with the chosen scope: a PNG or PDF picture, a page-per-slide deck PDF, or a room backup.

## Formats

- **PNG** — lossless, no transparency is needed, the background comes from the theme. Good for chat, slides and documents.
- **PDF** — the same picture on one page. Proportions are kept; text in the PDF is not editable or searchable.
- **Deck PDF** — one page per slide in deck order, 16:9 or 4:3. A table is drawn whole, a quiz only its questions; notes and comments are left out. The page is half the slide format: 960 × 540 pt for 16:9 and 720 × 540 pt for 4:3.
- **Room backup** — a separate format for moving data, not a picture. See the Backup and restore topic. A backup keeps the table layout and each object's cell.
- **A section table** in PNG/PDF is drawn with its grid, headers and fills: it is part of the section, not screen chrome.

## Who may export

- **PNG and PDF** — the `board.export` grant. Viewers, commenters, editors and owners have it.
- **Backup** — the `board.backup` grant. Editors, co-owners and owners have it.
- **Backup import** — the `board.manage` grant. Co-owners and owners have it.
- **A public-link visitor** gets neither a picture nor a backup: a link is a view grant, not a data-egress grant.

## Steps

1. Click the room name and choose **Export**. The menu entry lists the formats available to you.
2. Choose a format. For PNG and PDF, select an area to export: selection, frame, the whole room or the deck. The deck PDF also opens from the PDF button in the deck panel. A room backup includes the whole room.
3. Click Export and wait for "The file is ready".

## If it did not work

- **No Export entry in the room menu.** You have neither `board.export` nor `board.backup`; ask the owner for access.
- **A format is unavailable.** Your role does not have the matching grant.
- **The export failed.** The room was not changed. Retry: the request is kept, and a retry does not create a second request.
