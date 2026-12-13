import { Textarea } from "@remo/ui";
import type { ComponentProps, ReactNode } from "react";
import { formatMoment } from "./format";
import { useI18n } from "./i18n";

// Presentational only. Guest messages never touch the room's roster or comment store.
export function PlainComment({
  author,
  avatar,
  background,
  createdAt,
  annotation,
  text,
  children,
}: {
  author: string;
  avatar: string;
  background?: string;
  createdAt: string;
  annotation?: string;
  text: string;
  children?: ReactNode;
}) {
  const { lang } = useI18n();
  return (
    <div className="comment-message">
      <span className="comment-avatar" style={{ background }} aria-hidden="true">
        {avatar.trim().charAt(0).toLocaleUpperCase()}
      </span>
      <div className="comment-body">
        <span className="comment-meta">
          <b>{author}</b>
          <span>{formatMoment(createdAt, lang)}</span>
          {annotation && <span>{annotation}</span>}
        </span>
        <p>{text}</p>
        {children}
      </div>
    </div>
  );
}

export function PlainReply({
  onSend,
  ...props
}: Omit<ComponentProps<typeof Textarea>, "onKeyDown" | "maxLength"> & { onSend: () => void }) {
  return (
    <Textarea
      {...props}
      maxLength={4000}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onSend();
      }}
    />
  );
}
