import { useState } from "react";
import type { BoardDocument } from "@remo/doc";
import type { Widget } from "@remo/model";
import { IconButton, Tooltip, type IconName, type MenuItem } from "@remo/ui";
import { commandById, commandRefusal, runCommand,
  runCommandAction, type CommandContext } from "./commands";
import { useI18n, type TranslationKey } from "./i18n";
import { AnchoredMenu } from "./AnchoredMenu";

/** The clipboard part of the row: a command id and its icon, in reading order. */
const CLIPBOARD: ReadonlyArray<readonly [string, IconName]> = [
  ["copy", "copy"],
  ["copyLink", "link"],
  ["cut", "cut"],
  ["duplicate", "duplicate"],
];
/** Layer commands that live in «⋯»; "forward" keeps its slot in the row. */
const MORE_LAYERS = ["front", "backward", "back"] as const;

/**
 * Selection actions: one row of icons without outlines (ADR-237, sketch D4).
 *
 * Clipboard · one grouping slot · bring forward and lock · delete and «⋯». Everything
 * else, including the actions no icon names well, is in «⋯». Every button runs a command
 * App already owns (ADR-093); this file only arranges them.
 */
export function SelectionActions({
  commandContext,
  widgets,
  selectedIds,
  setSelectedIds,
  board,
  setWidgetPositions,
  selectionLocked,
  writeBlocked,
}: {
  commandContext: CommandContext;
  widgets: Widget[];
  selectedIds: string[];
  setSelectedIds: (ids: string[]) => void;
  board: BoardDocument;
  setWidgetPositions: (board: BoardDocument, positions: { id: string; x: number; y: number }[]) => void;
  selectionLocked: boolean;
  writeBlocked: boolean;
}) {
  const { t } = useI18n();
  /** The «⋯» button while its menu is open. */
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);

  const commandButton = ([id, icon]: readonly [string, IconName], extra?: { selected?: boolean }) => {
    const command = commandById(id);
    if (!command) return null;
    const label = t(command.label(commandContext) as TranslationKey);
    // A refused icon keeps focus, so its reason reaches the keyboard too (ADR-367).
    const refusal = commandRefusal(command, commandContext);
    return (
      <Tooltip key={id} label={refusal ? `${label}. ${t(refusal)}` : label}>
        <IconButton
          icon={icon}
          size="compact"
          label={label}
          aria-disabled={refusal ? true : undefined}
          className={refusal ? "is-disabled" : undefined}
          selected={extra?.selected}
          onClick={() => {
            if (!refusal) runCommand(command, commandContext, "panel");
          }}
        />
      </Tooltip>
    );
  };

  const run = (id: string) => {
    const command = commandById(id);
    const refusal = command && commandRefusal(command, commandContext);
    return command
      ? {
          label: t(command.label(commandContext) as TranslationKey),
          disabled: Boolean(refusal),
          hint: refusal ? t(refusal) : undefined,
          onSelect: () => runCommand(command, commandContext, "panel"),
        }
      : null;
  };
  const info = run("info");
  const editText = run("editText");
  const connect = run("connect");
  const shadow = commandById("shadow");
  const selectedWidget = selectedIds.length === 1 ? widgets.find((widget) => widget.id === selectedIds[0]) : null;
  // The single shape already has this control at the top of properties.
  const shadowValues = selectedWidget?.type === "shape" ? null : shadow?.grid?.(commandContext);
  const more: MenuItem[] = [
    ...(editText ? [{ ...editText, icon: "pencil" as const }] : []),
    ...(connect
      ? [{ ...connect, hint: connect.hint ?? t(selectedIds.length === 2 ? "inspector.connectTitle" : "connect.fromOne") }]
      : []),
    { separator: true },
    ...MORE_LAYERS.map(run).filter((item): item is NonNullable<typeof item> => item !== null),
    ...(shadow && shadowValues
      ? [
          { separator: true as const },
          { heading: t(shadowValues.title) },
          ...shadowValues.choices.map((choice) => ({
            label: t(choice.label),
            checked: shadowValues.current === choice.value,
            disabled: commandRefusal(shadow, commandContext) !== null,
            onSelect: () => runCommandAction("shadow", commandContext, "panel", () => shadowValues.pick(choice.value)),
          })),
        ]
      : []),
    { separator: true },
    {
      label: t("inspector.nudge"),
      disabled: writeBlocked,
      onSelect: () => {
        const positions = widgets
          .filter((w) => selectedIds.includes(w.id) && !w.parentId)
          .map((w) => ({ id: w.id, x: w.x + 40, y: w.y }));
        setWidgetPositions(board, positions);
      },
    },
    ...(info ? [{ ...info, hint: info.hint ?? t("inspector.infoTitle"), icon: "info" as const }] : []),
    { label: t("inspector.clear"), onSelect: () => setSelectedIds([]) },
  ];
  const ungroup = commandById("ungroup");
  const grouping: readonly [string, IconName] =
    ungroup && !commandRefusal(ungroup, commandContext) ? ["ungroup", "group-break"] : ["group", "group-make"];
  const lock = commandById("lock");

  return (
    <div className="selection-actions">
      <div className="selection-row" role="group" aria-label={t("inspector.actions")}>
        {CLIPBOARD.map((entry) => commandButton(entry))}
        <span className="selection-sep" aria-hidden="true" />
        {commandButton(grouping)}
        {commandButton(["forward", "layer-up"])}
        {lock && commandButton([lock.id, selectionLocked ? "lock" : "unlock"], { selected: selectionLocked })}
        <span className="selection-push">{commandButton(["delete", "trash"])}</span>
        <span className="selection-more">
          <Tooltip label={t("inspector.moreActions")}>
            <IconButton
              icon="more"
              size="compact"
              label={t("inspector.moreActions")}
              aria-haspopup="menu"
              aria-expanded={moreAnchor !== null}
              onClick={(event) => setMoreAnchor(moreAnchor ? null : event.currentTarget)}
            />
          </Tooltip>
          {moreAnchor && (
            <AnchoredMenu
              anchor={moreAnchor}
              align="end"
              label={t("inspector.moreActions")}
              width={220}
              onClose={() => setMoreAnchor(null)}
              items={more.map((item) =>
                "onSelect" in item && item.onSelect
                  ? {
                      ...item,
                      onSelect: () => {
                        item.onSelect?.();
                        setMoreAnchor(null);
                      },
                    }
                  : item,
              )}
            />
          )}
        </span>
      </div>
    </div>
  );
}
