import type { BarPlacement } from "./object-panel/barSpot";
import { Button, Icon, IconButton, Popover, Segmented } from "@remo/ui";
import { LINE_PRESETS, type ConnectorRouting, type LinePreset } from "@remo/model";
import { usePopover } from "./usePopover";
import { useI18n } from "./i18n";
import { BarControl, ObjectBar } from "./object-panel/ObjectBar";
import { ColorGridSection, ColorRule, ColorWindow, InkWarning } from "./object-panel/ColorWindow";
import { autoInk, colorName, currentInk } from "./object-panel/colorWindowData";
import { PanelWindow } from "./object-panel/PanelWindow";

export interface ConnectorBarTarget {
  id: string;
  /** Screen-space box of the line, so the bar can sit just above it. */
  placement: BarPlacement;
  routing: ConnectorRouting;
  strokeStyle: "normal" | "dashed" | "dotted";
  strokeWidth: number;
  /** The colour the line is painted with right now (Auto included). */
  strokeColor: string;
  /** The stored colour, or undefined for Auto; the grid rings this, not the painted ink. */
  strokeColorStored?: string;
  /** The surface the line lies on, for the readability warning (ADR-273). */
  ground: string;
  arrow: "none" | "end" | "both" | "start";
  /** Whether the line already carries text; the button reads as pressed if so. */
  hasLabel: boolean;
  /** Explicit label size, or null for the default. */
  fontSize: number | null;
  /** Explicit label colour; absent means the default ink. */
  textColor?: string;
  /** The colour the label is drawn in right now. */
  ink: string;
}

export interface ConnectorBarActions {
  setRouting: (routing: ConnectorRouting) => void;
  setWidth: (width: number) => void;
  setDash: (style: "normal" | "dashed" | "dotted") => void;
  /** `null` restores Auto: the line takes the ink of the canvas ground. */
  setColor: (color: string | null) => void;
  setArrow: (arrow: "none" | "end" | "both" | "start") => void;
  swapEnds: () => void;
  /** Label size; `null` is the default. */
  setFont: (size: number | null) => void;
  setInk: (color: string | null) => void;
  /**
   * One chip, one line, one undo step: colour, width, dash and the arrow head are
   * written in one transaction (ADR-120).
   */
  applyPreset: (preset: LinePreset) => void;
  remove: () => void;
  /** «⋯»: the one properties panel (T8). */
  /** `⋯`: the line's menu beside the button (ADR-321). */
  openMenu: (anchor: HTMLElement) => void;
}

type Open = "type" | "colour" | "width" | "dash" | "ends" | null;

const ROUTINGS = [
  { value: "straight", label: "line.straight" },
  { value: "elbow", label: "line.elbowed" },
  { value: "curved", label: "line.curved" },
] as const;

const DASHES = [
  { value: "normal", label: "line.solid" },
  { value: "dashed", label: "line.dashed" },
  { value: "dotted", label: "line.dotted" },
] as const;

const WIDTHS = [
  { value: 1, label: "line.thin" },
  { value: 2, label: "line.normal" },
  { value: 4, label: "line.thick" },
] as const;

/**
 * The connector bar (ADR-120, ADR-266 §10a).
 *
 * Seven elements, in the table's order: type, width, dash, ends, colour, label, «⋯».
 * The sample is the line's own colour; a line has no fill, so its one colour window
 * keeps the presets and the ink. Label size, swap ends and the label's own colour moved
 * to the properties panel, where a rarer setting belongs.
 */
export function ConnectorBar({
  target,
  actions,
  onEditLabel,
}: {
  target: ConnectorBarTarget | null;
  actions: ConnectorBarActions;
  /** Opens the label editor; editing is the canvas's business, not a doc command. */
  onEditLabel: () => void;
}) {
  const { t } = useI18n();
  const { open, setOpen, ref } = usePopover<Open>(target?.id);

  if (!target) return null;

  const routing = ROUTINGS.find((entry) => entry.value === target.routing) ?? ROUTINGS[0];
  const startOn = target.arrow === "start" || target.arrow === "both";
  const endOn = target.arrow === "end" || target.arrow === "both";
  const setArrow = (start: boolean, end: boolean) =>
    actions.setArrow(start && end ? "both" : start ? "start" : end ? "end" : "none");
  const preset = LINE_PRESETS.find((entry) => linePresetSelected(entry, target));
  const colourLabel = `${t("line.colour")}: ${t(
    colorName(currentInk(target.strokeColorStored), { role: "stroke", auto: true }).key,
  )}`;
  const endsLabel =
    target.arrow === "both" ? "↔" : target.arrow === "start" ? "←" : target.arrow === "end" ? "→" : "—";

  return (
    <ObjectBar bar="connector"
      ref={ref}
      placement={target.placement}
      label={t("line.properties")}
      className="connector-bar"
    >
      <BarControl id="line.routing">
        <span className="sb-anchor">
          <Button
            variant="ghost"
            size="compact"
            aria-label={`${t("line.type")}: ${t(routing.label)}`}
            title={t("line.type")}
            aria-expanded={open === "type"}
            onClick={() => setOpen(open === "type" ? null : "type")}
          >
            <Icon name={`connector-${routing.value}`} size={20} />
          </Button>
          {open === "type" && (
            <PanelWindow>
              <Popover title={t("line.type")} width={320} onClose={() => setOpen(null)}>
                <Segmented
                  label={t("line.type")}
                  value={target.routing}
                  options={ROUTINGS.map((entry) => ({
                    value: entry.value,
                    label: t(entry.label),
                  }))}
                  onChange={(value) => actions.setRouting(value as ConnectorRouting)}
                />
              </Popover>
            </PanelWindow>
          )}
        </span>
      </BarControl>

      <BarControl id="line.width">
        <span className="sb-anchor">
          <Button
            variant="ghost"
            size="compact"
            className="sb-width"
            aria-label={`${t("line.widthLabel")}: ${target.strokeWidth}`}
            aria-expanded={open === "width"}
            onClick={() => setOpen(open === "width" ? null : "width")}
          >
            {target.strokeWidth} px
          </Button>
          {open === "width" && (
            <PanelWindow>
              <Popover title={t("line.widthLabel")} width={172} onClose={() => setOpen(null)}>
                <div className="sb-size-row" role="group" aria-label={t("line.widthLabel")}>
                  {WIDTHS.map((entry) => (
                    <Button
                      key={entry.value}
                      variant="ghost"
                      size="compact"
                      aria-label={`${t(entry.label)} ${entry.value}`}
                      selected={target.strokeWidth === entry.value}
                      onClick={() => {
                        actions.setWidth(entry.value);
                        setOpen(null);
                      }}
                    >
                      {entry.value} px
                    </Button>
                  ))}
                </div>
              </Popover>
            </PanelWindow>
          )}
        </span>
      </BarControl>

      <BarControl id="line.dash">
        <span className="sb-anchor">
          <Button
            variant="ghost"
            size="compact"
            aria-label={`${t("line.dash")}: ${t(DASHES.find((entry) => entry.value === target.strokeStyle)?.label ?? DASHES[0].label)}`}
            aria-expanded={open === "dash"}
            onClick={() => setOpen(open === "dash" ? null : "dash")}
          >
            <Icon name="text-strike" size={20} />
          </Button>
          {open === "dash" && (
            <PanelWindow>
              <Popover title={t("line.dash")} width={220} onClose={() => setOpen(null)}>
                <div className="sb-size-row" role="group" aria-label={t("line.dash")}>
                  {DASHES.map((entry) => (
                    <Button
                      key={entry.value}
                      variant="ghost"
                      size="compact"
                      aria-label={t(entry.label)}
                      selected={target.strokeStyle === entry.value}
                      onClick={() => {
                        actions.setDash(entry.value);
                        setOpen(null);
                      }}
                    >
                      <span className={`sb-dash ${entry.value}`} aria-hidden="true" />
                    </Button>
                  ))}
                </div>
              </Popover>
            </PanelWindow>
          )}
        </span>
      </BarControl>

      <BarControl id="line.ends">
        <span className="sb-anchor">
          <Button
            variant="ghost"
            size="compact"
            aria-label={t("line.ends")}
            aria-expanded={open === "ends"}
            onClick={() => setOpen(open === "ends" ? null : "ends")}
          >
            {endsLabel}
          </Button>
          {open === "ends" && (
            <PanelWindow>
              <Popover title={t("line.ends")} width={220} onClose={() => setOpen(null)}>
                <div className="sb-size-row" role="group" aria-label={t("line.ends")}>
                  <Button
                    variant="ghost"
                    size="compact"
                    aria-label={t("line.start")}
                    selected={startOn}
                    onClick={() => setArrow(!startOn, endOn)}
                  >
                    <StartEndGlyph at="start" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="compact"
                    aria-label={t("line.swap")}
                    onClick={actions.swapEnds}
                  >
                    <SwapGlyph />
                  </Button>
                  <Button
                    variant="ghost"
                    size="compact"
                    aria-label={t("line.end")}
                    selected={endOn}
                    onClick={() => setArrow(startOn, !endOn)}
                  >
                    <StartEndGlyph at="end" />
                  </Button>
                </div>
              </Popover>
            </PanelWindow>
          )}
        </span>
      </BarControl>

      <BarControl id="colour">
        <span className="sb-anchor">
          <Button
            variant="ghost"
            size="compact"
            className="sb-colour sb-line-colour"
            aria-label={colourLabel}
            title={colourLabel}
            aria-haspopup="dialog"
            aria-expanded={open === "colour"}
            selected={open === "colour"}
            onClick={() => setOpen(open === "colour" ? null : "colour")}
          >
            <span className="sb-paint-sample" aria-hidden="true" style={{ background: target.strokeColor }} />
          </Button>
          {open === "colour" && (
            <ColorWindow title={t("line.colour")} onClose={() => setOpen(null)}>
              <section className="cw-section">
                <div className="cw-head">
                  <span className="cw-label">{t("color.presets")}</span>
                  <span className="cw-value">
                    {preset
                      ? t(`preset.line.${preset.id}` as "preset.line.plain")
                      : t("color.customStyle")}
                  </span>
                </div>
                <div className="cw-presets" role="group" aria-label={t("color.presets")}>
                  {LINE_PRESETS.map((entry) => {
                    const name = t(`preset.line.${entry.id}` as "preset.line.plain");
                    return (
                      <Button
                        key={entry.id}
                        variant="ghost"
                        size="compact"
                        className={entry.id === preset?.id ? "cw-preset is-selected" : "cw-preset"}
                        aria-label={name}
                        selected={entry.id === preset?.id}
                        title={name}
                        onClick={() => actions.applyPreset(entry)}
                      >
                        <LineChip preset={entry} />
                      </Button>
                    );
                  })}
                </div>
              </section>
              <ColorRule />
              <ColorGridSection
                label={t("line.colour")}
                ariaLabel={t("line.colour")}
                levels={[600]}
                value={autoInk(target.strokeColorStored) ?? null}
                role="stroke"
                auto
                onAuto={() => actions.setColor(null)}
                onPick={actions.setColor}
                showKeys
              />
              <InkWarning
                value={target.strokeColorStored}
                ground={target.ground}
                onAuto={() => actions.setColor(null)}
              />
              {target.hasLabel && (
                <>
                  <ColorRule />
                  <ColorGridSection
                    label={t("line.labelInk")}
                    ariaLabel={t("line.labelInk")}
                    levels={[600]}
                    value={currentInk(target.textColor)}
                    role="text"
                    auto
                    onAuto={() => actions.setInk(null)}
                    onPick={actions.setInk}
                  />
                </>
              )}
            </ColorWindow>
          )}
        </span>
      </BarControl>

      <BarControl id="editText">
        <span className="sb-divider" aria-hidden="true" />
        <IconButton
          icon="text"
          size="compact"
          label={t("line.label")}
          title={t("line.label")}
          selected={target.hasLabel}
          onClick={onEditLabel}
        />
      </BarControl>

      <BarControl id="more">
        <IconButton
          icon="more"
          size="compact"
          label={t("line.more")}
          aria-haspopup="menu"
          data-object-menu=""
          onClick={(event) => actions.openMenu(event.currentTarget)}
        />
      </BarControl>
    </ObjectBar>
  );
}

/**
 * A preset chip is the line it produces: its colour, its width, its dash and the arrow
 * head at the end (ADR-120). A line recoloured by hand matches nothing, which is honest.
 */
function linePresetSelected(preset: LinePreset, target: ConnectorBarTarget): boolean {
  // Auto is the plain line's colour now, so the stored value (not the painted one) is
  // compared, and an old grey-600 line still rings Plain (ADR-273 §2.3).
  return (
    (autoInk(target.strokeColorStored) ?? "").toLowerCase() ===
      (preset.color ?? "").toLowerCase() &&
    target.strokeWidth === preset.width &&
    target.strokeStyle === preset.dash &&
    target.arrow === preset.arrow
  );
}

const DASH_ARRAY: Record<LinePreset["dash"], string | undefined> = {
  normal: undefined,
  dashed: "4 3",
  dotted: "1 3",
};

function LineChip({ preset }: { preset: LinePreset }) {
  return (
    <svg className="sb-line-chip" width="30" height="10" viewBox="0 0 30 10" aria-hidden="true">
      <line
        x1="1"
        y1="5"
        x2="22"
        y2="5"
        stroke={preset.color ?? "currentColor"}
        strokeWidth={preset.width}
        strokeDasharray={DASH_ARRAY[preset.dash]}
        strokeLinecap={preset.dash === "dotted" ? "round" : "butt"}
      />
      {preset.arrow === "end" || preset.arrow === "both" ? (
        <path d="M22 1.5 29 5 22 8.5z" fill={preset.color ?? "currentColor"} />
      ) : null}
      {preset.arrow === "start" || preset.arrow === "both" ? (
        <path d="M8 1.5 1 5 8 8.5z" fill={preset.color ?? "currentColor"} />
      ) : null}
    </svg>
  );
}

/** Which end carries the head: a diagram, not a word, so the pair reads at a glance. */
function StartEndGlyph({ at }: { at: "start" | "end" }) {
  return (
    <svg className="sb-end-glyph" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {at === "start" ? (
        <path d="M14 8H4M7 5 4 8l3 3" />
      ) : (
        <path d="M2 8h10M9 5l3 3-3 3" />
      )}
    </svg>
  );
}

function SwapGlyph() {
  return (
    <svg className="sb-end-glyph" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 5h11M10 2l3 3-3 3M14 11H3M6 8l-3 3 3 3" />
    </svg>
  );
}
