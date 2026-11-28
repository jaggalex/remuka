import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { setAxisAutoResize, setAxisSize, type BoardDocument } from "@remo/doc";
import {
  clampAxisSize,
  layoutTable,
  type TableAxis,
  type TableAxisSize,
  type Widget,
} from "@remo/model";
import { Button, NumberField, Popover, Segmented } from "@remo/ui";
import { useI18n } from "./i18n";
import { PanelWindow } from "./object-panel/PanelWindow";
import { placeMenu } from "./selection-ui/placement";

/**
 * The size of one table axis (ADR-196, ADR-201, ADR-206).
 *
 * Two modes, as the T13 mockup shows: Auto follows the content both ways; Manual keeps
 * the visible size as a floor, so content may still grow it but it never shrinks on its
 * own. Presets are manual sizes. Dragging the boundary is the same command, so the panel
 * and the header boundary use the same size.
 */
export type AxisKind = "column" | "row";

export function axisSizeValue(
  board: BoardDocument,
  frame: Widget,
  kind: AxisKind,
  axisId: string,
): number {
  const grid = layoutTable(frame, board.readWidgets());
  if (!grid) return 0;
  if (kind === "column") {
    const column = grid.columns.find((entry) => entry.axis.id === axisId);
    return Math.round(column?.width ?? 0);
  }
  const row = grid.rows.find((entry) => entry.axis.id === axisId);
  return Math.round(row?.height ?? 0);
}

export function axisIsManual(axis: TableAxis): boolean {
  return axis.size !== undefined && axis.size !== "auto";
}

interface AxisSizeProps {
  board: BoardDocument;
  frame: Widget;
  kind: AxisKind;
  axis: TableAxis;
  disabled: boolean;
  onClose: () => void;
}

function AxisSizePopover({ board, frame, kind, axis, disabled, onClose }: AxisSizeProps) {
  const { t } = useI18n();
  const manual = axisIsManual(axis);
  const preset = typeof axis.size === "string" && axis.size !== "auto" ? axis.size : "";
  const name = axis.title || t("section.axis.untitled");
  const size = axisSizeValue(board, frame, kind, axis.id);

  const setMode = (mode: string) => {
    if (disabled) return;
    setAxisAutoResize(board, frame.id, axis.id, mode === "auto");
  };

  return (
    <Popover
      title={t(kind === "column" ? "section.size.columnTitle" : "section.size.rowTitle", {
        name,
      })}
      width={320}
      onClose={onClose}
    >
      <div className="axis-size-pop">
        <Segmented
          label={t("section.size.mode")}
          value={manual ? "manual" : "auto"}
          onChange={setMode}
          options={[
            { value: "auto", label: t("section.size.auto"), disabled },
            { value: "manual", label: t("section.size.manual"), disabled },
          ]}
        />
        <p className="muted axis-size-hint">
          {manual ? t("section.size.manualHint") : t("section.size.autoHint")}
        </p>
        <Segmented
          label={t("section.size.presets")}
          value={preset}
          onChange={(value) => {
            if (disabled) return;
            setAxisSize(board, frame.id, axis.id, value as TableAxisSize);
          }}
          options={[
            {
              value: "narrow",
              label: t(kind === "column" ? "section.size.narrow" : "section.size.low"),
              disabled,
            },
            { value: "medium", label: t("section.size.medium"), disabled },
            {
              value: "wide",
              label: t(kind === "column" ? "section.size.wide" : "section.size.tall"),
              disabled,
            },
          ]}
        />
        <NumberField
          label={t(kind === "column" ? "section.size.width" : "section.size.height")}
          value={size}
          min={kind === "column" ? 120 : 72}
          max={2400}
          suffix={t("section.size.unit")}
          allowEmpty
          disabled={disabled}
          size="compact"
          increaseLabel={t("section.size.increase")}
          decreaseLabel={t("section.size.decrease")}
          onCommit={(value) => {
            if (value == null) setAxisAutoResize(board, frame.id, axis.id, true);
            else setAxisSize(board, frame.id, axis.id, clampAxisSize(kind, value));
          }}
        />
        <p className="muted axis-size-keys">{t("section.size.keyboardHint")}</p>
      </div>
    </Popover>
  );
}

export function AnchoredAxisSize({ anchor, ...props }: AxisSizeProps & { anchor: HTMLElement }) {
  const host = useRef<HTMLDivElement>(null);
  const onClose = props.onClose;

  useLayoutEffect(() => {
    const node = host.current;
    const popover = node?.querySelector<HTMLElement>(".rm-popover");
    if (!node || !popover) return;
    const position = () => {
      const { left, top } = placeMenu(
        anchor.getBoundingClientRect(),
        popover.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        "vertical",
        8,
      );
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
    };
    position();
    popover.tabIndex = -1;
    popover.focus();
    window.addEventListener("resize", position);
    return () => {
      window.removeEventListener("resize", position);
      if (document.activeElement === document.body || node.contains(document.activeElement)) anchor.focus();
    };
  }, [anchor]);

  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!host.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [anchor, onClose]);

  return createPortal(
    <div ref={host} className="axis-size-portal">
      <PanelWindow><AxisSizePopover {...props} /></PanelWindow>
    </div>,
    document.body,
  );
}

/** The panel control: one button with the current mode, the popover under it (T13, P7). */
export function AxisSizeButton({
  board,
  frame,
  kind,
  axis,
  disabled,
}: {
  board: BoardDocument;
  frame: Widget;
  kind: AxisKind;
  axis: TableAxis;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const size = axisSizeValue(board, frame, kind, axis.id);
  const label = axisIsManual(axis)
    ? `${t("section.size.manual")} · ${t("section.size.px", { n: size })}`
    : t("section.size.content");

  useEffect(() => setAnchor(null), [axis.id]);

  return (
    <span className="axis-size-anchor">
      <Button
        size="compact"
        variant="secondary"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-label={label}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        {label}
      </Button>
      {anchor && (
        <AnchoredAxisSize
          anchor={anchor}
          board={board}
          frame={frame}
          kind={kind}
          axis={axis}
          disabled={disabled}
          onClose={() => setAnchor(null)}
        />
      )}
    </span>
  );
}
