import type { MouseEvent, ReactNode } from "react";
import { Icon } from "@remo/ui";
import { useI18n } from "../i18n";
import { helpTarget } from "../roomReturn";
import type { HelpTopicId } from "./topics.generated";

/**
 * A stable link from a product screen to one help topic (ADR-081).
 *
 * The URL contains the language so a shared link opens the same language; the topic id
 * is checked by tsc against the generated list. Without children it is an icon button
 * with a name, not a "?" glyph that looks like a link (ADR-119, Ш4/Ш6). From a room it
 * opens beside the room, and that tab leads back to it (ADR-375).
 */
export function HelpLink({
  topicId,
  className,
  label,
  children,
}: {
  topicId: HelpTopicId;
  className?: string;
  label?: string;
  children?: ReactNode;
}) {
  const { t, lang } = useI18n();
  const name = label ?? t("help.open");
  const { handOff, ...link } = helpTarget(`/help/${lang}/${topicId}`);
  // Runs before the browser follows the link, so every opened tab gets its own record.
  const open = handOff && ((event: MouseEvent<HTMLAnchorElement>) => { event.currentTarget.href = handOff(); });
  return (
    <a
      className={className ?? "help-link"}
      {...link}
      onClick={open}
      onAuxClick={open}
      onContextMenu={open}
      aria-label={name}
      title={name}
    >
      {children ?? <Icon name="help" size={16} />}
    </a>
  );
}
