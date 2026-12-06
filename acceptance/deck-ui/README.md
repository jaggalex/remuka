# Deck UI acceptance harness

Deterministic evidence for the deck UI (ADR-337, `BUILD-BRIEF.md` §16/§19,
`UI-ACCEPTANCE.md`). It builds the acceptance room through the real UI and public
commands, then photographs the app at fixed viewports and DPRs. It does **not** compare
anything and it never calls Figma: the Figma half is exported after the owner reconnects
the plugin.

The harness is independent of the ordinary gate. The scenario declares a file-level
`test.skip` unless `DECK_ACCEPTANCE=1`, and `capture.mjs` is the only supported entry
point.

## Commands

```bash
# The test database must be installed (the same one pnpm e2e uses).
pnpm test:db:up && pnpm test:db:check

# App screenshots + manifest, six runs per state (three widths × DPR 1 and 2).
node acceptance/deck-ui/capture.mjs

# The paid-plan PDF branch (free plan ⇒ the "no plan" notice instead of "ready").
node acceptance/deck-ui/capture.mjs --billing

# A separate port band, when another run owns the default ports.
E2E_PORT_BASE=3570 node acceptance/deck-ui/capture.mjs

# Mapping only: no browser, database or Figma call.
node acceptance/deck-ui/mapping.mjs
```

`capture.mjs` starts the ordinary Playwright stack (sync + proxy + Vite), verifies
`http://localhost:<webPort>/` and the proxy `/health`, then runs
`DECK_ACCEPTANCE=1 pnpm e2e e2e/deck-acceptance.spec.ts`. The run-scoped database is
dropped by `pnpm e2e`; only `acceptance/deck-ui/app/` and `manifest.json` survive. After
the run it verifies the expected 130 (or 124 with `--billing`) entries, the PNG count,
duplicate/missing state–viewport mappings, and that every `appSize` matches its PNG at
the captured DPR.

When the harness is run directly:

```bash
DECK_ACCEPTANCE=1 pnpm e2e e2e/deck-acceptance.spec.ts
```

## What the fixture builds

A fresh owner account (“Запуск онбординга · обзор”, template `empty`) with exactly eight
slides in deck order: `title`, `section`, `title_text`, `bullets`, `two_columns`,
`image_text`, `big_number`, `quote`. Content is fixed prose (no lorem ipsum); notes sit on
slides 1 and 4. The same content is created in three variant rooms because a room has one
theme and one format:

| Room | Locale | Deck theme | Format |
| --- | --- | --- | --- |
| `Запуск онбординга · обзор` | RU | Paper | 16:9 |
| `Запуск онбординга · графит` | RU | Graphite | 16:9 |
| `Запуск онбординга · 4:3` | RU | Paper | 4:3 |
| `Onboarding launch · overview` | EN | Paper | 16:9 |

Slide creation goes through the rail toggle, `+ Slide` and the layout gallery. Text, notes,
theme and format go through the public commands (`board.item.update`,
`board.deck.notes`, `board.deck.theme`, `board.deck.format`). Two more rooms hold the empty
deck and a 640 × 480 off-format frame. A separate viewer account is invited and granted
`viewer` on the base room for the audience shot.

## Output

`app/<state>@<width>@<dpr>.png`, with `width` in 1440 / 1024 / 390 and `dpr` 1 / 2.
`manifest.json` is an array of
`{ state, viewport, dpr, locale, theme, format, figmaNodeId, capture, appSize }`.
`figmaNodeId` is read from [`figma-nodes.json`](./figma-nodes.json) per state **and**
viewport; `null` means “no unambiguous frame”, never “reuse the 1440 node”. `capture` is
`page` (full viewport) or `panel` (`.deck-panel` element), and `appSize` is the logical CSS
size of the captured surface, e.g. `390x844` or `380x848`.

Produced by default:

- `panel-empty`, `panel-list`, `panel-theme`, `panel-check`
- `sorter-selected`, `sorter-drag`, `sorter-off-format`
- `gallery`, `inspector`
- `stage-presenter`, `stage-audience`, `stage-last`
- `pdf-ready` (self-host default) **or** `pdf-no-plan` (`--billing`)
- `pdf-no-slides`
- `panel-list-graphite`, `stage-presenter-graphite`
- `panel-list-4x3`, `stage-presenter-4x3`
- `panel-list-en`, `stage-presenter-en`

A complete default run writes **130 PNGs** (22 states × 3 widths × 2 DPRs, minus the
notes window at 390); the billing run writes **124**. `notes` is captured for 1440 and
1024 only; the brief excludes the notes window on a phone. `pdf-progress` was reachable
with this eight-slide deck and is captured. Known gaps: `pdf-error` is not reachable
without breaking the document; `pdf-no-plan` needs the paid-plan run (`--billing`); the
table and quiz stages are not built by this fixture yet. The manifest lists only produced
files.

## State rules

These rules fix the evidence defects in `REPORT.md` §10:

- **`panel-theme` is Graphite.** The state is captured in the `графит` variant room, with
  the theme disclosure expanded and the Graphite swatch selected. The base room is not
  recoloured, and a full navigation back to it closes the disclosure; `panel-check`,
  `gallery` and `sorter-drag` therefore cannot inherit the open theme.
- **`panel-check` starts neutral.** The theme is closed and the list is scrolled to the
  top before the check block opens. The check is closed through its own toggle before the
  gallery, and `resetPanelView` asserts no disclosure, no check block, no card menu and
  scrollTop = 0 before the check, gallery and drag states.
- **`sorter-drag` is a real drag state.** Card 2 gets a deterministic HTML5 `dragstart`,
  card 3 gets `dragover` at its top edge, and the shot is taken after `is-dragging` and
  `is-drop-before` are present. The native drag image is not part of a page screenshot;
  the product's dragging style and 3 px drop indicator are. `dragend` clears both before
  the panel closes.
- **390 panel is the sheet, not the room header.** The 390 panel states are element
  screenshots of `.deck-panel`; the 52 px room header is not in the raster. If the product
  still lays the panel under that header, the run records the real `appSize` (e.g.
  `390x792`) and prints a warning — it never fakes 844.
- **Stage shots use slide 3.** Presenter, audience, 4:3 and EN walk to `3 / 8` before the
  shot (`goToStageSlide` reads the counter, so a multi-step table/quiz cannot shift it).
  The presenter bar is woken from its 3 s idle state. `stage-last` still walks to `8 / 8`.
  The notes window is taken on slide 4 because that is the fixture slide with notes; it is
  a separate surface, not one of the Figma stage frames.

## Figma mapping

File **«Ремука — дизайн-система»**, `PGaAEU9bqbPN4QOtOVawlC`, pages **Deck · 01–06**.

[`figma-nodes.json`](./figma-nodes.json) is the source of truth for
`manifest.figmaNodeId`. Each state has an explicit key for 1440, 1024 and 390; missing
keys and duplicate non-null ids fail `node acceptance/deck-ui/mapping.mjs` and the
post-run check in `capture.mjs`. No id is guessed:

- **1440 panel** states use the `Deck/Panel` child nodes that `figma-map.json` compared:
  `165:41429` (empty), `165:44068` (list), `165:46867` (selected), `165:49665` (drag),
  `165:52464` (theme), `165:55301` (check) — not the `165:38892`/`165:41489`/… section frames from §19.
- **390 panel** states use the full-height 390 frames: `166:80904`, `166:80684`,
  `166:80965`, `166:81223`, `166:81480`. There is no 390 selected-slide frame.
- **Stage** states use the §12.2/§19 nodes per viewport: presenter 1440/1024/390
  `167:2796/167:2948/167:3065`; audience `167:2772/167:2939/167:3056`; 4:3
  `167:2888/167:2982`; last `168:731` (1440 only); EN `174:156368` (1440) and
  `174:156373` (390).
- **Gallery** is `166:31445` at 1440 and `166:82132` at 390 (`figma-map.json` crops the
  Dialog child `166:31470` at 1440). Inspector is `166:32150` at 1440.
- **`null`**: every 1024 panel (no 1024 panel frames in §19); PDF and inspector at
  1024/390; `sorter-selected` at 1024/390; `sorter-drag` at 1024; 4:3 and EN panel
  variants; `sorter-off-format`; `notes`; dark/graphite variants (the `173:*` frames are
  the dark UI, not Graphite deck theme on the light UI).

`figma-map.json` and `REPORT.md` are the previous read-only comparison and keep their
§1–§11 verdicts; the report only gained a follow-up appendix. `manifest.json`/`app/` are
regenerated by the next capture, so do not treat the old PNGs as evidence for the new
state rules.

## Compare protocol

Follow `remuka-internal/delivery/deck/UI-ACCEPTANCE.md` exactly:

1. Compare only when the frame and the app shot have the same width and height. Align the
   frame's outer rectangle, not its content.
2. Use `mcp__figma__compare` with the frame `nodeId` and the app PNG as `reference`; use a
   side-by-side for dynamic states (hover, focus, progress) against a static Figma frame.
3. Read three layers: geometry (box position/size), typography (size, leading, weight,
   wrapping, clipping) and tokens (colour, border, radius, shadow). Text wrapping is not a
   deviation when the line count and rhythm are unchanged.
4. Tolerances: colours/tokens exact; geometry ≤ 1 px for borders and ≤ 2 px for text
   blocks. Anything larger is a finding.
5. Classify every finding as an implementation bug, an intentional deviation (needs the
   owner's decision) or a mockup error. An intentional deviation without an owner's record
   is not accepted.

The harness does not make the acceptance decision. `figma-map.json` and `REPORT.md` hold
the last comparison; the state/mapping changes in this pass have not been re-captured yet,
so the next complete run is the first evidence for them. The plugin remains read-only and
is never called by this harness.
