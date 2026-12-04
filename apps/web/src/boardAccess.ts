export interface Access {
  allowed: boolean;
  /** Identity used by the server for this room decision. Null identifies a guest. */
  principalId?: string | null;
  pdfExportAvailable?: boolean;
  /** Existing grants remain revocable when the organisation plan freezes edits. */
  canRevokeExternalAgentGrants?: boolean;
  role: string | null;
  capabilities: string[];
  sources: string[];
  reason: string;
  aclVersion?: number;
  /** The operator's public reason, when a measure restricts this room (ADR-259). */
  notice?: { kind: string; reason: string };
}
