import type { BarPlacement } from "./object-panel/barSpot";
import { Button, IconButton, Menu, Popover } from "@remo/ui";
import type { AlignEdge, DistributeAxis } from "@remo/doc";
import { useI18n } from "./i18n";
import { useMenuFocus } from "./useMenuFocus";
import { usePopover } from "./usePopover";
import { BarControl, ObjectBar } from "./object-panel/ObjectBar";
import { ColorGridSection, ColorWindow } from "./object-panel/ColorWindow";
import { SHAPE_KIND_LABEL, ShapeKindGrid, shapeSelection } from "./object-panel/ShapeKindPicker";
import { colorName, isTransparent } from "./object-panel/colorWindowData";
import { PanelWindow } from "./object-panel/PanelWindow";

export interface ArrangeBarTarget {
  /** Where the bar itself goes, already clamped to the canvas. */
  placement: BarPlacement;
  /** How many things will move; a group counts once. */
  units: number;
  /** How many objects are selected — the number "Delete" names. */
  objects: number;
  /** At least two movable units: only then do align and distribute apply. */
  canArrange: boolean;
  /** The selection in types, for "4 objects · 3 notes, 1 shape". */
  types: Array<{ type: string; count: number }>;
  /** The one colour role every selected object has, or null when they share none. */
  colour: { role: "fill" | "line"; value: string; mixed: boolean } | null;
  /** The kinds of the selected shapes; empty unless every selected object is a shape. */
  shapeKinds: import("@remo/model").ShapeKind[];
  /** Two or more ordinary objects can become one section (ADR-198). */
  canGather: boolean;
}

export interface ArrangeBarActions {
  align: (edge: AlignEdge) => void;
  distribute: (axis: DistributeAxis) => void;
  group: () => void;
  ungroup: () => void;
  /** Delete from the properties panel — the same path as the Delete key. */
  remove: () => void;
  /** Two or more roots can become one group (the command registry's predicate). */
  canGroup: boolean;
  /** Something in the selection already belongs to a group. */
  canUngroup: boolean;
  /** Open the tidy preview for the selection (ADR-143). */
  tidy: () => void;
  /** Narrow the selection to one type; `null` restores the selection before narrowing. */
  selectType: (type: string | null) => void;
  /** Write the shared role to every selected object: one transaction, one undo step. */
  setColour: (color: string) => void;
  /** Switch every selected shape to one kind; one transaction, one undo step. */
  setShapeKind: (kind: import("@remo/model").ShapeKind) => void;
  /** «⋯»: the one properties panel (T8). */
  /** `⋯`: the selection's menu beside the button (ADR-321). */
  openMenu: (anchor: HTMLElement) => void;
}

const ALIGN = [
  { edge: "left", key: "arrange.left" },
  { edge: "centerX", key: "arrange.centerX" },
  { edge: "right", key: "arrange.right" },
  { edge: "top", key: "arrange.top" },
  { edge: "middle", key: "arrange.middle" },
  { edge: "bottom", key: "arrange.bottom" },
] as const satisfies ReadonlyArray<{ edge: AlignEdge; key: string }>;

const DISTRIBUTE = [
  { axis: "horizontal", key: "arrange.distributeH" },
  { axis: "vertical", key: "arrange.distributeV" },
] as const satisfies ReadonlyArray<{ axis: DistributeAxis; key: string }>;

/**
 * The multi-selection bar (ADR-120, ADR-266 §10a).
 *
 * Six elements: what is selected, align (with distribution in its window), tidy, group,
 * the shared colour, «⋯». The type menu stays on the summary: it narrows the selection,
 * which is a property of what is selected rather than another action. Everything rarer
 * — the type of every shape, gathering into a section, ungrouping, delete — is in the
 * properties panel, so the bar stays a bar.
 */
export function ArrangeBar({
  target,
  actions,
}: {
  target: ArrangeBarTarget | null;
  actions: ArrangeBarActions;
}) {
  const { t, count, typeCount } = useI18n();
  const { open, setOpen, ref } = usePopover<"types" | "align" | "colour" | "kind">(
    target ? `${target.objects}:${target.units}` : undefined,
  );
  const typesRef = useMenuFocus(open, "types");

  if (!target) return null;

  const summary = `${count("objects", target.objects)} · ${target.types
    .map((entry) => typeCount(entry.type, entry.count))
    .join(", ")}`;
  const colourRole = target.colour
    ? target.colour.role === "line"
      ? t("line.colour")
      : t("object.fill")
    : "";
  const colourRoleKind = target.colour?.role === "fill" ? "fill" : "stroke";
  const colourValue = target.colour
    ? target.colour.mixed
      ? t("color.mixed")
      : t(
          colorName(target.colour.value, {
            role: colourRoleKind,
            auto: colourRoleKind === "stroke" && !target.colour.value,
          }).key,
        )
    : "";

  const shape = target.shapeKinds.length ? shapeSelection(target.shapeKinds) : null;
  const shapeName = shape?.kind ? t(SHAPE_KIND_LABEL[shape.kind]) : t("shape.kindMixed");

  return (
    <ObjectBar bar="multi"
      ref={ref}
      placement={target.placement}
      label={t("canvas.selected", { count: target.objects })}
      className={shape ? "arrange-bar arrange-shapes" : "arrange-bar"}
    >
      <BarControl id="selection.types">
        <span className="sb-anchor" ref={typesRef}>
          <Button
            variant="ghost"
            size="compact"
            aria-label={`${t("arrange.types")}: ${summary}`}
            aria-haspopup="menu"
            aria-expanded={open === "types"}
            onClick={() => setOpen(open === "types" ? null : "types")}
          >
            {count("objects", target.objects)}
          </Button>
          {open === "types" && (
            <PanelWindow>
              <Menu
                label={t("arrange.types")}
                width={240}
                onClose={() => setOpen(null)}
                items={[
                  ...target.types.map((entry) => ({
                    label: typeCount(entry.type, entry.count),
                    onSelect: () => {
                      actions.selectType(entry.type);
                      setOpen(null);
                    },
                  })),
                  { separator: true as const },
                  {
                    label: t("arrange.all"),
                    onSelect: () => {
                      actions.selectType(null);
                      setOpen(null);
                    },
                  },
                ]}
              />
            </PanelWindow>
          )}
        </span>
        <span className="sb-divider" aria-hidden="true" />
      </BarControl>

      <BarControl id="shape.kind">
        {shape && (
          <span className="sb-anchor">
            <Button
              variant="ghost"
              size="compact"
              iconEnd="chevron-down"
              aria-label={`${t("shape.kind")}: ${shapeName}`}
              aria-expanded={open === "kind"}
              selected={open === "kind"}
              onClick={() => setOpen(open === "kind" ? null : "kind")}
            >
              {t("shape.kind")}
            </Button>
            {open === "kind" && (
              <PanelWindow>
                <Popover title={t("shape.kindTitle")} width={240} onClose={() => setOpen(null)}>
                  <ShapeKindGrid
                    value={shape.kind}
                    ariaLabel={t("shape.kindTitle")}
                    onPick={(kind) => {
                      actions.setShapeKind(kind);
                      setOpen(null);
                    }}
                  />
                </Popover>
              </PanelWindow>
            )}
          </span>
        )}
      </BarControl>

      <BarControl id="selection.align">
        <span className="sb-anchor">
          <IconButton
            variant="ghost"
            size="compact"
            icon="align-objects"
            label={t("arrange.title")}
            aria-haspopup="dialog"
            aria-expanded={open === "align"}
            disabled={!target.canArrange}
            onClick={() => setOpen(open === "align" ? null : "align")}
          />
          {open === "align" && (
            <PanelWindow>
              <Popover title={t("arrange.title")} width={240} onClose={() => setOpen(null)}>
                <div className="arrange-grid" role="group" aria-label={t("arrange.alignment")}>
                  {ALIGN.map(({ edge, key }) => (
                    <Button
                      key={edge}
                      variant="ghost"
                      size="compact"
                      className="arrange-button"
                      aria-label={t(key)}
                      title={t(key)}
                      onClick={() => actions.align(edge)}
                    >
                      <AlignGlyph edge={edge} />
                    </Button>
                  ))}
                </div>
                <div className="arrange-grid" role="group" aria-label={t("arrange.distribution")}>
                  {DISTRIBUTE.map(({ axis, key }) => (
                    <Button
                      key={axis}
                      variant="ghost"
                      size="compact"
                      className="arrange-button"
                      aria-label={t(key)}
                      title={t(key)}
                      disabled={target.units < 3}
                      onClick={() => actions.distribute(axis)}
                    >
                      <DistributeGlyph axis={axis} />
                    </Button>
                  ))}
                </div>
              </Popover>
            </PanelWindow>
          )}
        </span>
      </BarControl>

      <BarControl id="tidy">
        <IconButton variant="ghost" size="compact" icon="tidy" label={t("tidy.action")} onClick={actions.tidy} />
      </BarControl>

      <BarControl id="selection.group">
        {(actions.canGroup || actions.canUngroup) && (
          <IconButton variant="ghost" size="compact" icon={actions.canUngroup ? "group-break" : "group-make"}
            label={actions.canUngroup ? t("menu.ungroup") : t("menu.group")}
            onClick={actions.canUngroup ? actions.ungroup : actions.group} />
        )}
      </BarControl>

      <BarControl id="colour">
        {target.colour && (
          <span className="sb-anchor">
            <Button
              variant="ghost"
              size="compact"
              className="sb-colour sb-multi-colour"
              aria-label={`${colourRole}: ${colourValue}`}
              aria-haspopup="dialog"
              aria-expanded={open === "colour"}
              selected={open === "colour"}
              onClick={() => setOpen(open === "colour" ? null : "colour")}
            >
              <span
                className={
                  target.colour.mixed
                    ? "sb-multi-swatch is-mixed"
                    : isTransparent(target.colour.value)
                      ? "sb-multi-swatch checkerboard"
                      : target.colour.value
                        ? "sb-multi-swatch"
                        : "sb-multi-swatch is-auto"
                }
                style={
                  target.colour.mixed || isTransparent(target.colour.value) || !target.colour.value
                    ? undefined
                    : { background: target.colour.value }
                }
                aria-hidden="true"
              >
                {target.colour.mixed ? "≠" : null}
              </span>
            </Button>
            {open === "colour" && (
              <ColorWindow title={colourRole} onClose={() => setOpen(null)}>
                <ColorGridSection
                  ariaLabel={colourRole}
                  levels={target.colour.role === "fill" ? [100, 300] : [600]}
                  value={target.colour.value}
                  mixed={target.colour.mixed}
                  role={colourRoleKind}
                  onPick={actions.setColour}
                  showKeys
                />
              </ColorWindow>
            )}
          </span>
        )}
      </BarControl>

      <BarControl id="more">
        <IconButton
          icon="more"
          size="compact"
          label={t("inspector.moreActions")}
          aria-haspopup="menu"
          data-object-menu=""
          onClick={(event) => actions.openMenu(event.currentTarget)}
        />
      </BarControl>
    </ObjectBar>
  );
}

function AlignGlyph({ edge }: { edge: AlignEdge }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {edge === "left" && (
        <>
          <line x1="3" y1="2" x2="3" y2="14" />
          <rect x="5" y="3.5" width="8" height="3" />
          <rect x="5" y="9.5" width="5" height="3" />
        </>
      )}
      {edge === "centerX" && (
        <>
          <line x1="8" y1="2" x2="8" y2="14" />
          <rect x="3" y="3.5" width="10" height="3" />
          <rect x="5" y="9.5" width="6" height="3" />
        </>
      )}
      {edge === "right" && (
        <>
          <line x1="13" y1="2" x2="13" y2="14" />
          <rect x="3" y="3.5" width="8" height="3" />
          <rect x="6" y="9.5" width="5" height="3" />
        </>
      )}
      {edge === "top" && (
        <>
          <line x1="2" y1="3" x2="14" y2="3" />
          <rect x="3.5" y="5" width="3" height="8" />
          <rect x="9.5" y="5" width="3" height="5" />
        </>
      )}
      {edge === "middle" && (
        <>
          <line x1="2" y1="8" x2="14" y2="8" />
          <rect x="3.5" y="3" width="3" height="10" />
          <rect x="9.5" y="5" width="3" height="6" />
        </>
      )}
      {edge === "bottom" && (
        <>
          <line x1="2" y1="13" x2="14" y2="13" />
          <rect x="3.5" y="3" width="3" height="8" />
          <rect x="9.5" y="6" width="3" height="5" />
        </>
      )}
    </svg>
  );
}

function DistributeGlyph({ axis }: { axis: DistributeAxis }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {axis === "horizontal" ? (
        <>
          <rect x="2" y="5" width="2" height="6" />
          <rect x="7" y="3" width="2" height="10" />
          <rect x="12" y="5" width="2" height="6" />
        </>
      ) : (
        <>
          <rect x="5" y="2" width="6" height="2" />
          <rect x="3" y="7" width="10" height="2" />
          <rect x="5" y="12" width="6" height="2" />
        </>
      )}
    </svg>
  );
}
