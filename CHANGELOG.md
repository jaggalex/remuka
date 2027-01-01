# Changelog

Ремука (Remuka) is at **0.9.0**. The user-facing history, with dates and the decisions
behind each step, is maintained in the product guide:

- [Changelog (EN)](guide/support/changelog/en.md)
- [История изменений (RU)](guide/support/changelog/ru.md)

## [Unreleased]

**A way out of a room leads back, and a status says what is true (PKG-14, ADR-375).** Help from a
room opens in a new tab and «Вернуться к комнате» leads to the same room; the help address never
holds the room's address. The agent settings have one link back to the room and, beside it, the
access of an external agent. «Подключён» in the room settings means access in force, and
«Отключить» revokes it. «Квиз» is in «Провести» and ⌘K. The window of versions that are off leads to
the room settings or names who can turn versions on. Lists name objects instead of showing ids, the
properties show the room's name from the header, and a copy is named in the interface language.
In ⌘K a full title match is first. After «Скачать бэкап» from the keyboard Esc closes the window.
Esc also closes a window after a click on its text. Names of picture files are asked only while the
list of names is open, and signing out forgets the room this browser would lead back to.

**A copy takes a line with both of its objects, and never the timer (PKG-10, ADR-373).** With one
line selected, «Копировать», «Вырезать» and «Дублировать» are unavailable and say why; ⌘X no longer
loses the line and the clipboard keeps what it had. A room has one timer, so it is never copied:
the rest of the selection is, with a notice, and a cut leaves the timer in the room.

**Colour controls show the colour that is painted (PKG-10, ADR-374).** The panel, the menu, the bar
and the window agree on the colour of a text and a line, and an automatic one is called «Авто».
A chosen «Графит» takes effect instead of reading as Auto, the line preset «Обычная» returns the
line to Auto, and the note under the text size speaks about the selected kind of object.

**A link guest sees vote results without names (ADR-363).** After an open vote a guest of the
public link gets the votes per object and the number of voters; participants still see who voted.
After «Stop everyone» a person who had not followed yet can follow at the first attempt.

**A link guest follows the host and sees nobody else (PKG-06, ADR-362).** «Bring everyone to me»
reaches guests of the public link: they can follow the host's view, but cannot call or stop
anyone. The server no longer sends a guest the names, accounts, cursors and views of the people in
the room, which it did while the interface hid them. An invited person stays a participant while
the link is on: the people, following and reactions are there again. «All rooms» in ⌘K opens the
home instead of sending 👍, and every reaction sends its own emoji.

**⌘Z does what the windows say (PKG-08, ADR-361).** Uploading and replacing a picture are
ordinary undo steps; several files added at once are one, and ⌘Z during an upload stops it.
The delete window no longer calls an undoable deletion final. Deleting a comment says that it is
final, and ⌘Z right after it answers with a notice instead of taking back a canvas edit.
«Replace room…» opens the template list and names the chosen template in the confirmation.
A `?template=` address waits for the first connection attempt, so it no longer adds its
template to a room that is still loading. Another person's edit of a picture is kept, however
soon after the upload it is made.

**Shift+F10 opens the selection's menu; every menu comes from `menus.json` (T322 C3–C4).**
With objects selected, Shift+F10 or the Menu key opens their menu under the bar's `⋯` (in the
middle of the canvas when there is no bar); a selected table cell, a field and the text editor keep
the key. The axis menus of a table and a kanban, a kanban card, cell and body now take their rows
and order from `menus.json` too. A section's «Сделать обложкой», «Показать как таблицу» and
«Показать как раздел» are registry commands in «Раздел ›» and in the search; a free section offers
only the table view and a table only the section view, instead of one greyed-out row each.

**`⋯` on an object bar opens the object's menu (T322, ADR-321).** On a note, shape, line,
picture or several objects `⋯` opens the same menu as a right click, under the button; Escape
returns focus to `⋯`. The properties panel is its «Свойства…» row (or `⌥↵`). A picture's
«Исходный размер» and «Скачать оригинал» are rows of that menu now and can be found with ⌘K;
the download still needs export rights. While a note's text is open for typing, `⋯` on the
text bar still opens the panel with the rarer formats.

**Object menus are short and come from `menus.json` (T322, ADR-322).** The menu of a note,
shape, text, line, picture, frame, table, kanban, card or several objects is built from one file
the owner edits: the clipboard is one row of icons (copy, cut, duplicate, copy link), related
commands sit in submenus — «Порядок ›», «Поворот ›», «Стиль ›», «Текст ›», «Группа ›» — that
open on hover, → or Enter and close with ← or Escape, and «Удалить» is alone at the end. A note's
menu is 11 rows instead of about 25. A frame's cover and table-view rows are in «Раздел ›». The
empty canvas menu has «Вставить», «Снять все замки» and the search. «Инфо» stays only on a
frame, whose card opens the agent's task; elsewhere «Свойства…» shows the id. A build check
fails when a command that applies to an object is missing from its menu.

**A new card in any kanban cell (T322, ADR-324 §4).** A right click in an empty place of a
kanban cell opens that cell's menu: «Добавить карточку» puts a card in that cell, selected and in
its editor, whether the cell is empty or not; the cell menu also keeps «Добавить колонку» and
«Добавить дорожку». Before, the whole-kanban menu opened there and the only way into an occupied
cell was duplicating a card. The kanban menu's rows now have registry ids, are greyed out for a
reader, and a new column or lane gets a title in the interface language.

**Table and kanban axes share one menu (T322, ADR-324).** A table column or row and a kanban
column or swimlane open the same rows in the same order: rename, insert before, insert after,
move back · forward on one row, the axis's own commands, delete. A kanban column can now be added
to the left and a swimlane above. Table axis rows gain the icons the kanban rows had. The words
stay as they were; making them the same is a later step (T322 F).

**«Тень» is in the object menu and the search (T322, ADR-322).** A shape, frame or kanban
has «Тень ›» / "Shadow ›" in its menu: a list of the four levels with the current one checked;
a mixed selection checks none, and a choice sets one level for all in one undo step. The command
search offers each level as its own row («Тень: Картон»). Value commands are a new kind in the
registry; the shadow is the first of them. The properties panel still calls the shape's control
«Подъём» until the bar and the panel move to the registry (T322 D).

**Properties is a command (T322, ADR-321).** The object menu and the command search have
«Свойства…» / "Properties…", and `⌥↵` opens the properties panel for the selection. A key
without ⌥ of its own no longer fires with ⌥ held, so `⌥⌘]` is not "Bring forward" any more.
`⌥↵` on a selected picture opens properties, not the viewer.

**A long object menu shows that it scrolls (T322).** The canvas menu of a note or shape holds
about 25 rows and scrolled on a laptop screen with nothing to say so, which read as a menu cut
off at the edge. A soft shade now marks an edge with more rows past it, and on a phone the menu
is limited to the height the browser actually shows (`dvh`). Shortening the menu is a separate
step.

**A selected section's name no longer reads doubled, and the "Table" badge no longer covers it
(T322).** The invisible rename button over the painted name showed its own text when the section
was selected, and it was narrower than the painted plate, so the view badge next to it started on
the name. The button now stays transparent and takes the plate's width.

**The object bar no longer covers the "+" (T322).** Since rotation returned (0.9.0) the top "+"
of a sticky note or shape sat 24 px further out, and the bar, placed by a fixed 84 px reserve,
lay over it; a bar moved below an object near the top edge covered the bottom "+" the same way.
The bar is now placed against the hit areas actually drawn around the selection — the four "+",
the rotation handle and the resize corners — and keeps the old position where nothing is drawn
(a locked object, free text). Above a note or shape it now sits 55 px higher.

## [0.9.0] - 2026-11-27

UI redesign: paper and ink, one rail and side panel, command search, the run panel.

**Objects turn (ADR-271, ADR-283).** A shape, sticky note, free text, image and frame can be
turned with the round handle above the selection: `Shift` rounds to 15°, without it the angle
snaps to a right angle within 3°, `⌘⇧←`/`⌘⇧→` turn by 15°, and the object menu has "Rotate 90°"
and "Reset rotation". Several objects turn about one common centre. Hit-testing, the marquee,
the selection frame, resizing in the object's own axes, connector anchors, alignment, the text
editor, presentation, PNG/PDF export and backup all follow the angle; kanban, tables, cards and
connectors stay straight, and connector labels stay horizontal.

A client built before this change shows such an object unrotated; if it rewrites the whole
object record, the angle is lost for everyone. An up-to-date client keeps the field when it
patches another property, and the server's command API merges instead of replacing. Acceptable
for one release (ADR-271).

**Ink knows its paper (ADR-273, ADR-281).** The colour of anything lying on a surface — text,
counters, grid lines, icons, "+", placeholders, the caret — is now derived from that surface
instead of the theme. A room therefore reads in both themes: switching to dark recolours the
chrome and the canvas ground, and the content follows.

- New text, labels and lines store no colour: they are **Auto**, and the painter picks ink on
  light paper and paper on dark ink. An old document is not rewritten; a stored colour equal
  to the former default (grey 600 or the near-black `#1a1a1a`) reads as Auto. A person who
  chose exactly that grey now gets Auto — the accepted price for text that never vanishes.
- A person's own colour is kept. Below 2:1 against its surface the object gets a 1.5 px halo
  in the surface's ink, and the colour window says "hard to read on this background" and
  offers Auto.
- **Black** is true `#000000` (ADR-281): the old chip stored `#1a1a1a`, which is now Auto.
- The canvas palette no longer carries text or border colours for content, so a painter
  cannot take a theme colour for an object; a matrix test and `pnpm ui:check` hold the rule.

**The product is now Ремука / Remuka (formerly remo), ADR-254.** The name changes wherever
a person sees it: interface, mail, exports, the in-app help and this guide. The code name
`remo` does not change: package names, the `REMO_*` variables, database roles, HTTP headers,
metrics, browser storage keys and the backup format stay as they are, so an existing
installation updates without editing its environment or database.

Self-hosters get two new settings:

- `REMO_PRODUCT_NAME` shows the installation's own name instead of the brand. The older
  `REMO_MAIL_PRODUCT_NAME` is still read as a synonym and logs a deprecation warning once.
- `REMO_APP_ORIGIN_ALIASES` and `REMO_APP_ORIGIN_MOVED` let an installation change its public
  address without breaking bookmarks, integration tokens, MCP clients or open tabs: old
  origins keep answering with `Deprecation: true`, pages redirect with the same path and
  query, and a socket on a retired origin closes with `4001 moved` so the browser reloads.

A backup still named `.remo-backup.json` imports; a new backup is written as
`.remuka-backup.json`. Both formats are recognised by `manifest.format`, which is unchanged.

## [0.2.0] - 2026-11-07

Hardening and tenant isolation: closed rooms without an owner, socket quotas and edit audit, RLS for every tenant table, camera and spatial performance, Biome and dependency audit.

## [0.2.1] - 2026-11-08

Dependency security update for the build and test toolchain; no product behaviour changes.

## [0.3.0] - 2026-11-09

Room agent: assign an agent to a room, drafts written in the room, a shared thread, delegation to selected editors, undo and history deletion. Fifteen skills: process, sprint, requirements, MVP, retrospective, decision, meeting actions, prioritisation, competitors, architecture decision, ideas, dependencies, user flow, architecture and problem map.

## [0.4.0] - 2026-11-17

Design system migration, one-subject properties panel, paper cards, zoom-aware small print, tooltips, background grid off by default, table header typography, and a release database preflight. Schema version stays 20.

## [0.4.1] - 2026-11-19

Line style is remembered per new line; frames nest and grow with their contents; cards can be reordered inside a cell and a column stripe recoloured; kanban titles can be renamed and reordered on the kanban; kanbans, frames and shapes lift off the board in three levels. Includes automatic e2e report retention and the release-check transport retry. Schema stays 20.

## [0.8.0] - 2026-11-22

The first release since 0.4.1 ships four modules together; the guide keeps their separate
records, and this entry is the single release they belong to.

**Mail.** Account mail through one outbox: password reset, address verification and invitations, with `disabled` as the safe default and `console`, `smtp` and `resend` drivers. Single-use links (60 minutes for a reset, 24 hours for verification) and no usable link stored at rest. Schema 21.

**Images.** Upload by the rail button, drag or paste; proportional resize, replacement, alt text and a lightbox; 256, 1024 and 2048 px variants, dominant-colour placeholders and a bitmap cache; reads only through the app with room access; an organisation storage quota with per-room usage; image assets in the room backup. Schema 24 and 25.

**Billing and payments.** Free, Pro, Team and Business plans with seats, rooms and agent-task limits; one entitlements function; frozen rooms above the limit; the plan and payment tab; an invoice for a legal entity; YooKassa; renewal through a saved card with retries on days 1, 3 and 6; a gated fake provider for the client path. Schema 22 and 23.

**Rich text v2.** Two heading levels, bulleted and numbered lists, checklists, inline code and links, line formats undone as one step, Markdown input rules, the format bar and a clipboard round-trip through one HTML and Markdown boundary; a `markdown` field for commands, agent plans and the projection. No schema change.

Release notes for a version are written from that page; the ADR records the reasons.
