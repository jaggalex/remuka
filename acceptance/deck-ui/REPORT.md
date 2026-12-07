# Deck UI · Figma ↔ app surface comparison — final evidence pass

**Status: evidence for the final acceptance, not the acceptance decision.**
Read-only Figma work; no product/Figma writes, no product edits, no commit. File
**«Ремука — дизайн-система»**, `PGaAEU9bqbPN4QOtOVawlC`, connection
`3018697f-1def-404c-8e19-6a5e47db41a7`, compared on 2026-12-06 at DPR 1 against the fresh
130-PNG run and `figma-nodes.json`.

> **Prior passes.** The first register (0 PASS / 26 FAIL / 2 UNVERIFIED) recorded the pre-fix
> harness defects; the second (16 PASS / 10 FAIL / 2 UNVERIFIED) the remaining check/theme/
> empty/PDF/inspector/bar issues; the third (26 PASS / 0 FAIL / 2 UNVERIFIED) left the 4:3
> layout and the missing notes pair; the fourth (27 PASS / 2 FAIL / 0 UNVERIFIED) recorded the
> 4:3 title/card collision and the notes footer; the fifth (28 PASS / 1 FAIL / 0 UNVERIFIED)
> verified the 4:3 fix and left only the notes footer. This pass verifies the notes footer fix.

**Summary: 29 pairs (28 main + notes), 29 PASS, 0 FAIL, 0 UNVERIFIED.** The notes window footer
is now at **y=635, 65 px** (button row 660–692, footer 635–700), matching the Figma footer
634–699 within 1 px. The app capture still has no 32 px mock window title bar (framing/mockup):
its content is 700 px vs the Figma content 668, and the body is 525 vs 492 (+33 = the missing
bar); the head/title/slide/timer/note text are fixture. The 4:3 stage PASSes at both viewports.
No UNVERIFIED pairs remain.

## 1. Method

- `mcp__figma__compare`, `bounds: "node"`, app PNG/crop as `reference`; DPR 1 only, no
  stretch or automatic registration.
- 1440 panel states: page capture; panel at **x=1060, y=52, 380×848**; crop
  `(1060, 52, 380, 840)`. Figma panel children 380×840 at y=60.
- 390 panel states: element capture `.deck-panel`, **390×844**, no room header.
- Gallery 1440: Dialog 166:31470 (720×636) vs app crop `(360, 132, 720, 636)`.
- PDF: Dialog nodes 166:51939 (560×415), 166:52074 (560×298.4), 166:52378 (560×497) vs app
  crops 560×415/298/497; app dialogs 560×414/300/496.
- Inspector: 166:32438 (340×840) vs app crop `(1100, 52, 340, 840)`; app 340×848.
- 4:3 stage: full frames; 1440 captures **slide 5 (two_columns, short "Было и стало" title,
  cards at y=250)** and 1024 captures **slide 1 (title)**; both match the Figma 4:3 frame
  layouts.
- Notes: app capture **900×700** vs Figma **169:2678** (`03 Заметки / Обычное / 900`,
  900×700). The 1024 notes capture is the same 900×700 window surface; it is a duplicate of the
  1440 pair, not a separate frame.
- Metrics are diagnostic only; fixture text/content differences inflate them. A low value is
  not a PASS.

## 2. Comparison register

### 2.1 Panel, 1440×900, surface 380×840 (app crop `x=1060 y=52`)

| # | State | Figma node | App file | mean ΔE76 | changed | Size (rendered) | Verdict |
|---|-------|------------|----------|-----------|---------|-----------------|---------|
| 1 | panel-empty | 165:41429 | `app/panel-empty@1440@1.png` | 1.88 | 7.03% | 380×840 (543×1201) | **PASS** |
| 2 | panel-list | 165:44068 | `app/panel-list@1440@1.png` | 4.98 | 16.56% | 380×840 (543×1201) | **PASS** |
| 3 | sorter-selected | 165:46867 | `app/sorter-selected@1440@1.png` | 13.26 | 28.47% | 380×840 (543×1201) | **PASS** |
| 4 | sorter-drag | 165:49665 | `app/sorter-drag@1440@1.png` | 6.93 | 22.78% | 380×840 (543×1201) | **PASS** |
| 5 | panel-theme | 165:52464 | `app/panel-theme@1440@1.png` | 8.02 | 20.94% | 380×840 (543×1201) | **PASS** |
| 6 | panel-check | 165:55301 | `app/panel-check@1440@1.png` | 6.13 | 26.38% | 380×840 (543×1201) | **PASS** |

### 2.2 Panel, 390×844 (element capture; full sheet)

| # | State | Figma node | App file | mean ΔE76 | changed | Size (rendered) | Verdict |
|---|-------|------------|----------|-----------|---------|-----------------|---------|
| 7 | panel-empty | 166:80904 | `app/panel-empty@390@1.png` | 2.70 | 8.87% | 390×844 (555×1202) | **PASS** |
| 8 | panel-list | 166:80684 | `app/panel-list@390@1.png` | 3.78 | 19.89% | 390×844 (555×1202) | **PASS** |
| 9 | panel-theme | 166:80965 | `app/panel-theme@390@1.png` | 6.20 | 18.46% | 390×844 (555×1202) | **PASS** |
| 10 | panel-check | 166:81223 | `app/panel-check@390@1.png` | 4.62 | 23.70% | 390×844 (555×1202) | **PASS** |
| 11 | sorter-drag | 166:81480 | `app/sorter-drag@390@1.png` | 5.48 | 19.82% | 390×844 (555×1202) | **PASS** |
| 12 | gallery | 166:82132 | `app/gallery@390@1.png` | 5.89 | 53.70% | 390×844 (555×1202) | **PASS** |

### 2.3 Gallery, PDF, inspector, 1440×900

| # | State | Figma node | App file / crop | mean ΔE76 | changed | Size (rendered) | Verdict |
|---|-------|------------|-----------------|-----------|---------|-----------------|---------|
| 13 | gallery | 166:31470 `Dialog` | `app/gallery@1440@1.png`, crop 360,132,720,636 | 3.44 | 38.44% | 720×636 (1200×1060) | **PASS** |
| 14 | pdf-ready | 166:51939 `Dialog` | `app/pdf-ready@1440@1.png`, crop 440,243,560,415 | 5.38 | 20.74% | 560×415 (1200×890) | **PASS** |
| 15 | pdf-progress | 166:52074 `Dialog` | `app/pdf-progress@1440@1.png`, crop 440,300,560,298 | 5.05 | 20.19% | 560×298 (1200×641) | **PASS** |
| 16 | pdf-no-slides | 166:52378 `Dialog` | `app/pdf-no-slides@1440@1.png`, crop 440,202,560,497 | 4.45 | 19.49% | 560×497 (1200×1065) | **PASS** |
| 17 | inspector | 166:32438 | `app/inspector@1440@1.png`, crop 1100,52,340,840 | 1.58 | 5.59% | 340×840 (486×1201) | **PASS** |

Measured surfaces: gallery **720×636 at (360,132)**; PDF ready **560×414 at (440,243)**;
progress **560×300 at (440,300)**; no-slides **560×496 at (440,202)**; inspector **340×848 at
(1100,52)**.

### 2.4 Stage, full frames

| # | State | Viewport | Figma node | App file | mean ΔE76 | changed | Verdict |
|---|-------|----------|------------|----------|-----------|---------|---------|
| 18 | stage-presenter | 1440×900 | 167:2796 | `app/stage-presenter@1440@1.png` | 4.15 | 8.78% | **PASS** |
| 19 | stage-presenter | 1024×768 | 167:2948 | `app/stage-presenter@1024@1.png` | 3.42 | 9.48% | **PASS** |
| 20 | stage-presenter | 390×844 | 167:3065 | `app/stage-presenter@390@1.png` | 1.70 | 6.87% | **PASS** |
| 21 | stage-audience | 1440×900 | 167:2772 | `app/stage-audience@1440@1.png` | 3.93 | 7.38% | **PASS** |
| 22 | stage-audience | 1024×768 | 167:2939 | `app/stage-audience@1024@1.png` | 3.11 | 7.50% | **PASS** |
| 23 | stage-audience | 390×844 | 167:3056 | `app/stage-audience@390@1.png` | 1.28 | 4.43% | **PASS** |
| 24 | stage-presenter-4x3 | 1440×900 | 167:2888 | `app/stage-presenter-4x3@1440@1.png` | 1.83 | 5.43% | **PASS** |
| 25 | stage-presenter-4x3 | 1024×768 | 167:2982 | `app/stage-presenter-4x3@1024@1.png` | 1.36 | 4.91% | **PASS** |
| 26 | stage-last | 1440×900 | 168:731 | `app/stage-last@1440@1.png` | 2.56 | 6.62% | **PASS** |
| 27 | stage-presenter-en | 1440×900 | 174:156368 | `app/stage-presenter-en@1440@1.png` | 3.36 | 7.47% | **PASS** |
| 28 | stage-presenter-en | 390×844 | 174:156373 | `app/stage-presenter-en@390@1.png` | 1.45 | 6.21% | **PASS** |

### 2.5 Notes, 900×700

| # | State | Figma node | App file | mean ΔE76 | changed | Size (rendered) | Verdict |
|---|-------|------------|----------|-----------|---------|-----------------|---------|
| 29 | notes | 169:2678 `03 Заметки / Обычное / 900` | `app/notes@1440@1.png` | 3.82 | 15.02% | 900×700 (1200×934) | **PASS** |

The 1024 notes capture is the same 900×700 surface (duplicate, not a separate pair).

## 3. Notes window: footer fixed

The app notes capture is 900×700; the Figma frame 169:2678 is 900×700. The app capture is the
browser page content; the Figma frame includes a 32 px decorative window title bar
(`window-bar`, 0–32). That global 32 px chrome is a **framing/mockup** difference (the app page
screenshot cannot include the OS window bar), and the slide (4/8 vs 3/8), timer (00:00:00 vs
00:12:34) and notes text are fixture.

The footer fix holds:

| Element | App | Figma (content below the 32 px bar) |
|---------|-----|--------------------------------------|
| head | 0–110 | 1–110 |
| body | 110–635 (525) | 110–602 (492) |
| foot | 635–700 (65) | 602–667 (65) |

The app footer border is at **y=635**, buttons 660–692, footer 65 px; the Figma footer is
634–699, 65 px. The footers match within 1 px. The app body is 525 vs 492 (+33 = the 32 px
missing mock bar plus rounding), so the app's content fits the same design once the mock bar is
accounted for. The notes pair is PASS (3.82 ΔE / 15.02%; content fixture).

## 4. Verified fixes

- **4:3 stage** (new in this pass): 1440 captures slide 5 with the short "Было и стало" title;
  cards start at y=250, matching Figma 167:2888 (app 1.83 ΔE / 5.43%; title 1 line; no
  overlap). 1024 captures slide 1 title and matches 167:2982 (1.36 ΔE). Card labels "До/После"
  vs Figma "Было/Стало" are fixture.
- **Check**: card 3 warning dot + red "Текст не помещается"; header text top 154; first row
  69/70; card 6 mark outside the visible viewport in both captures.
- **Theme grid**: swatch tops 127/197, rows ±1, labels +1..3; empty panel block within ~4 px,
  outlined "Добавить выделенное"; all-frames row absent (fixture).
- **PDF**: ready 560×414 vs 415; no-slides 496 vs 497; progress 560×300 vs 298.4 with real
  page-preview ribbon; state/content match. Internal body rows a few px lower (existing
  ExportDialog spacing).
- **Inspector**: "Фрейм" head/deck body; "В колоде" left + "1 из 8" right; help icon removed;
  340×848 vs 840 (52 px header); 1.58 ΔE.
- **Notes** (this pass): footer border y=635, 65 px (buttons 660–692), matching Figma
  169:2678's 634–699/65 within 1 px; body 525 vs 492 (+33 = the 32 px mock bar, framing).
  Slide/timer/note text are fixture. PASS.
- **390 presenter bar** 187 vs 188; 1440/1024 347 vs 345; EN 313 vs 311.
- All panel, gallery, 16:9 stage, audience static, last slide and EN PASSes hold.

## 5. High-risk checklist

| Item | Result | Evidence |
|------|--------|----------|
| Panel width / 390 sheet | **PASS** | 380 px; 390×844 full sheet |
| Panel header / format / controls / theme | **PASS** | header, 100 px segment, icons, theme row/grid |
| Sorter rhythm / thumbnails / footer | **PASS** | 88/90, 128×72, side-by-side footer |
| Empty / check / selected / drag | **PASS** | block, marks/header/row, selection, drag styling |
| Gallery grid / height / blank card | **PASS** | 720×636, 128×72, 156×72 blank card |
| PDF ready / progress / no-slides | **PASS** | sizes within 1 px; progress ribbon real |
| Inspector body / "Фрейм" head | **PASS** | count row, no help icon |
| Stage safe area | **PASS** | all five slide rects |
| Presenter bar label/size | **PASS** | 347/313/187 vs 345/311/188 |
| Last-slide disabled | **PASS** | 8/8, forward disabled, hint |
| Audience static hidden | **PASS** | no exit chrome |
| 4:3 1440 (two_columns) | **PASS** | short title, cards y=250, 1.83 ΔE |
| 4:3 1024 (title) | **PASS** | slide 1 layout, 1.36 ΔE |
| Notes window | **PASS** | footer border 635, 65 px; button row 660–692; body +33 = mock bar |
| Read-only absence of theme/format | **NOT VERIFIED** | no read-only app capture |
| Audience hover | **NOT VERIFIED** | no app hover capture |
| DPR 2 | — | cannot compare 1:1 without scaling |

## 6. Remaining implementation bugs

**None of acceptance severity in the 29 compared pairs.**

Residual non-blocking observations: the app notes window has no 32 px mock window bar (the
capture is page content; framing/mockup), so its content is 32 px taller and the body carries
that extra 33 px; PDF internal body rows a few px; Figma dialogs sit ~20 px above the viewport
centre; gallery preview artwork/hover/focus; panel/selected hover; drag scenario; 8 px panel
framing from the 52 px header; 390 bar 187 vs 188; card 6 mark outside the captured viewport.

## 7. States not compared

| State | Figma frame(s) | Why |
|-------|----------------|-----|
| panel read-only | 165:61018, 166:81701 | no app capture |
| panel error / live presentation | 165:58363, 165:63717, 166:81822, 166:82055 | no app capture |
| panel 1024 | — | no 1024 panel frames in §19 |
| panel-list-graphite / -en / -4x3, sorter-off-format | — | `figma-nodes` null |
| notes empty / long / completed / popup-blocked / fallback | 169:2714, 169:2751, 169:2788, 169:2838, 169:2916 | only the normal 900×700 notes window is captured |
| pdf-error / pdf-no-plan | 166:52211, 166:52500 | not reachable in the default run |
| inspector notes/off-format/table/locked/read-only | 166:34969… | no app capture |
| gallery keyboard/no-right/dark/EN | 166:31687… | no app capture |
| stage table/quiz/connection loss/deleted slide/late join/second presenter/ending/dark | §19 Deck · 02 | not built by the fixture |
| audience hover | 167:2781 | no app hover capture |
| DPR 2 | — | 2× rasters cannot be compared 1:1 without scaling |

## 8. Conclusion

This is not an acceptance decision. All 29 compared pairs pass: panels, gallery, PDF,
inspector, notes, 16:9 stage, audience static, last slide, EN, and both 4:3 states. The notes
footer is fixed (border y=635, 65 px; buttons 660–692); the only notes difference is the
missing 32 px mock window bar (framing/mockup) and fixture content. **29 pairs: 29 PASS, 0
FAIL, 0 UNVERIFIED.** Read-only panel, audience hover and the other states in §7 remain outside
this evidence set.
