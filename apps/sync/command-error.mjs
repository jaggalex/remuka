/** A fixed validation message that the room stdio client may safely show verbatim. */
export const CONNECTOR_PACKAGE_ERROR = "Both connector endpoints must be local IDs of new objects in this package. To connect to an existing object, ask a room editor to draw the connector on the canvas.";

/**
 * A refused command: a stable code, a message and an HTTP status (ADR-092).
 *
 * Kept apart from the registry so feature modules (two-sided notes, ADR-320) can throw
 * the same error without importing the whole command table.
 */
export class CommandError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
