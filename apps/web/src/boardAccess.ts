export interface Access {
  allowed: boolean;
  /** Identity used by the server for this room decision. Null identifies a guest. */
  principalId?: string | null;
  pdfExportAvailable?: boolean;
  /** Existing grants remain revocable when the organisation plan freezes edits. */
  canRevokeTourPublications?: boolean;
  canRevokeExternalAgentGrants?: boolean;
  role: string | null;
  capabilities: string[];
  sources: string[];
  reason: string;
  aclVersion?: number;
  /** The operator's public reason, when a measure restricts this room (ADR-259). */
  notice?: { kind: string; reason: string };
}

/**
 * The public link is the only thing that lets this person in: a guest of the room, not a
 * participant (ADR-069, ADR-362). While the link is on, "link" is among the sources of an
 * invited person as well, so `sources.includes("link")` answers a different question.
 */
export function isLinkOnly(access: Pick<Access, "sources"> | null | undefined): boolean {
  return access?.sources?.length === 1 && access.sources[0] === "link";
}
