/**
 * Realtime sync service (ADR-016).
 *
 * One Yjs room per board, transported over plain WebSocket, presence relayed by the
 * same library. Durable state lives in Postgres when `DATABASE_URL` is configured
 * (append-only update log + snapshot + a queryable projection, see ./postgres.mjs);
 * otherwise rooms are mirrored to disk so local development needs no database.
 *
 * This file is the composition root: it wires the store, the connection registry, the
 * save acknowledgements, exports, the socket layer and the agent loop together, and
 * serves the read API. The pieces themselves live in `sync-*.mjs`.
 */
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Metrics, describeConsentMetrics, describeMfaMetrics, serveMetrics, watchEventLoop } from "./metrics.mjs";
import { PostgresStore, connectWithRetry, resolveDatabaseUrl } from "./postgres.mjs";
import { startRoomProjectionRecovery } from "./pg/room-projection-recovery.mjs";
import { emitMetric } from "./metrics-events.mjs";
import { accessForBoard, handleIam, linkUnlockToken, sessionFromRequest } from "./iam-api.mjs";
import { readBoard } from "./sync-read-api.mjs";
import { discoverableBoardIds, discoverableBoards } from "./discovery.mjs";
import { handleAgents } from "./agent-api.mjs";
import { handleVotes } from "./vote-api.mjs";
import { handleCommands } from "./commands-api.mjs";
import { handleRoomMcpRoute } from "./room-mcp-route.mjs";
import { handleExternalAgentRoutes } from "./external-agent-api.mjs";
import { AiClient, bindAiMetrics } from "./ai.mjs";
import { fakeModelEnabled, fakePlanClient } from "./ai-fake.mjs";
import { createDiskStore } from "./sync-disk-store.mjs";
import { createConnections } from "./sync-connections.mjs";
import { createSaveAcks } from "./sync-save-ack.mjs";
import { createExportRoutes } from "./sync-export.mjs";
import { createFilesApi } from "./files-api.mjs";
import { createRoomCovers } from "./room-covers.mjs";
import { createFilesGc } from "./files-gc.mjs";
import { createFileStore } from "./files-store.mjs";
import { attachWebSocket } from "./sync-websocket.mjs";
import { FATAL_FLUSH_MS, guardPersistence, installProcessGuards } from "./failure-boundary.mjs";
import { encodeCommentsChanged } from "./comment-signal.mjs";
import { encodeVotesChanged } from "./vote-signal.mjs";
import { appendSetCookie, cookies, failRequest } from "./http-boundary.mjs";
import { requestSource, routeLabel } from "./http-route.mjs";
import { CSRF_COOKIE, csrfCookie, csrfProblem } from "./csrf.mjs";
import { corsHeadersFor, deprecationHeaders } from "./origins.mjs";
import { newToken } from "./iam.mjs";
import { createAgentLoops } from "./sync-agents.mjs";
import { createEventDrain, createWebhookConsumer } from "./sync-events.mjs";
import { assertMailConfig, mailCapabilities, mailDriver, resolveMailConfig } from "./mail.mjs";
import { createMailDrain } from "./mail-drain.mjs";
import { createAccountPurge } from "./account-purge.mjs";
import { resolveSupportConfig } from "./support.mjs";
import { createBillingLoops } from "./billing-renewals.mjs";
import { createBillingCharge } from "./billing-charge.mjs";
import { createBillingInbox } from "./billing-inbox.mjs";
import { createBillingLetters } from "./billing-letters.mjs";
import { createBillingNotify } from "./billing-notify.mjs";
import { assertFakeProviderGate } from "./pay-fake.mjs";
import { handleBilling } from "./billing-api.mjs";
import { buildInfo } from "./build-info.mjs";
import { productName, productNameOverride, warnDeprecatedProductName } from "./product-name.mjs";
import { resolveMove, warnMove } from "./move.mjs";
import { resolveCompliance, warnCompliance } from "./compliance.mjs";
import { resolveDocsOrigin } from "./docs-origin.mjs";
import { createLegalRuntime } from "./legal.mjs";
import { handlePublicRoutes } from "./public-api.mjs";
import { isStage } from "./stage.mjs";
import { handleConsentRoutes } from "./consent-api.mjs";
import { handleOperatorConsole } from "./operator-console-api.mjs";
import { handlePublicHints } from "./hints/api.mjs";
import { handleHomeNews } from "./home-news.mjs";
import { handleSelectionUseRoute } from "./pulse/selection-use.mjs";
import { handleChromeUseRoute } from "./pulse/chrome-use.mjs";
import { createPulseRuntime } from "./pulse-runtime.mjs";

import { websocketUtils } from "./y.mjs";
const { docs, getYDoc, setPersistence } = websocketUtils;

// A local `.env` is a convenience for development; production passes the same values
// through the process environment. Loading it here means `pnpm sync` sees REMO_KEK and
// the other REMO_* settings without a wrapper script.
try {
  // `pnpm --filter @remo/sync start` runs with cwd apps/sync; the one `.env` lives at
  // the repository root. Load that file explicitly, then fall back to the ambient env.
  process.loadEnvFile?.(
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env"),
  );
} catch {
  /* no .env: the process environment is the source of truth */
}

// The fake payment provider is a development seam: a production process that carries
// the flag stops here instead of starting with a switchable free-money button.
assertFakeProviderGate();
const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.REMO_DATA_DIR ?? join(HERE, ".data");
const PORT = Number(process.env.PORT ?? 1234);
const STARTED_AT = Date.now();
const BUILD = buildInfo();
/** The name this installation answers to; the browser and mail read the same helper. */
const PRODUCT_NAME = productName();
/** `null` means “show the brand for the reader's language”, which only the client knows. */
const PRODUCT_NAME_OVERRIDE = productNameOverride();
/** Where and when the cloud moves; `null` when the operator set neither or one is invalid. */
const MOVE = resolveMove();
/**
 * Which cookie rules this installation follows (ADR-255 §3). Resolved once, so a mistyped
 * `REMO_COMPLIANCE_ZONE` stops the start instead of quietly serving the wrong rules.
 */
const COMPLIANCE = resolveCompliance();
/**
 * The guide this installation links to (ADR-284). Resolved once, so a malformed
 * `REMO_DOCS_ORIGIN` stops the start instead of quietly removing every guide link.
 */
const DOCS_ORIGIN = resolveDocsOrigin();

await mkdir(DATA_DIR, { recursive: true });

/* --------------------------------------------------------------- metrics --- */

const metrics = new Metrics();
metrics.describe("remo_build_info", "Build identity: version, build, commit and schema", "gauge");
metrics.set("remo_build_info", 1, {
  version: BUILD.version,
  build: BUILD.build,
  commit: BUILD.commit,
  schema: String(BUILD.schema),
});
metrics.describe("remo_http_requests_total", "HTTP requests served, by route and source");
metrics.describe(
  "remo_ai_gateway_unavailable_total",
  "Model calls the AI gateway could not serve, by code (ADR-251 §8)",
);
metrics.describe("remo_ws_connections_total", "WebSocket connections accepted");
metrics.describe("remo_ws_disconnections_total", "WebSocket connections closed");
metrics.describe("remo_ws_rejected_total", "WebSocket upgrades refused by access control");
metrics.describe(
  "remo_ws_moved_total",
  "Sockets on an old address closed with 4001 so the client moves (ADR-254)",
);
metrics.describe(
  "remo_ws_readonly_write_attempt",
  "Frames a read-only connection tried to write",
);
metrics.describe("remo_ws_protocol_errors_total", "WebSocket frames the protocol refused");
metrics.describe(
  "remo_ws_quota_closed_total",
  "Sockets closed for a write budget, by reason (rate, room-full); ADR-173",
);
metrics.describe("remo_ws_edit_audit_rows_total", "Socket edit windows written to audit; ADR-175");
metrics.describe("remo_ws_edit_audit_dropped_total", "Socket edit windows whose audit write failed");
metrics.describe(
  "remo_background_failures_total",
  "Failures no caller handled; any non-zero rate is a bug (ADR-160)",
);
metrics.describe("remo_ws_connections_active", "WebSocket connections open right now", "gauge");
metrics.describe("remo_rooms_active", "Yjs rooms held in memory", "gauge");
metrics.describe("remo_boards_total", "Boards known to the store", "gauge");
metrics.describe("remo_store_writes_total", "Room writes handed to the store");
metrics.describe("remo_store_write_errors_total", "Room writes that failed");
metrics.describe("remo_store_compactions_total", "Update logs compacted into a snapshot");
metrics.describe("remo_store_projection_writes_total", "Queryable projection refreshes");
metrics.describe("remo_mail_sent_total", "Transactional mail sent, by template");
metrics.describe("remo_mail_failed_total", "Transactional mail attempts that failed, by template and code");
metrics.describe("remo_mail_dead_total", "Transactional mail buried, by template and code");
metrics.describe(
  "remo_mail_suppressed_total",
  "Transactional mail a test stand refused by its recipient allow-list",
);
metrics.describe("remo_mail_queue_depth", "Mail rows waiting to be sent", "gauge");
metrics.describe("remo_billing_events_applied_total", "Payment webhook events that changed the ledger");
metrics.describe("remo_billing_events_failed_total", "Payment webhook events scheduled for a retry, by code");
metrics.describe("remo_billing_events_dead_total", "Payment webhook events buried after their attempts, by code");
// Proof of a consent choice that could not be written: the choice is kept (ADR-255 §4).
describeConsentMetrics(metrics);
describeMfaMetrics(metrics);
metrics.describe("remo_files_uploads_total", "Image uploads, by result");
metrics.describe(
  "remo_files_upload_bytes_total",
  "Original bytes accepted by image uploads",
);
metrics.describe("remo_files_gc_deleted_total", "Files removed by the image collector");
metrics.describe(
  "remo_files_stored_bytes",
  "Bytes held by ready image files across the installation",
  "gauge",
);

// Gateway unavailability is a property of the process: agents build a client per task and
// per stored key, so every one of them reports to this registry (ADR-251 §8).
bindAiMetrics(metrics);

// Lag only means something while the process is doing work, so it is sampled on a
// timer that does not itself count as work.
watchEventLoop();

/* --------------------------------------------------------------- storage -- */

const diskStore = createDiskStore({
  dataDir: DATA_DIR,
  metrics,
  roomCount: () => docs.size,
});

const databaseUrl = await resolveDatabaseUrl();
let store = diskStore;
// Browser acceptance substitutes a deterministic provider; the guard lives in
// `ai-fake.mjs`, so production can never take this branch.
const ai = fakeModelEnabled() ? fakePlanClient() : new AiClient();
// Gateway mode is fail-closed (ADR-251 §3.3): when the URL is set every model call goes
// there or agents report AI unavailable. A missing token is a configuration error, not a
// reason to call a provider directly, so it is loud at start-up.
if (ai.gatewayMode) {
  if (!ai.gatewayToken) {
    console.warn("[sync] ai: REMO_AI_GATEWAY_URL is set without REMO_AI_GATEWAY_TOKEN");
  } else {
    console.log("[sync] ai: gateway");
  }
}

if (databaseUrl) {
  // The app role is subject to RLS; migrations and the legacy repair need the owner
  // (ADR-178 stage 2). Without a second URL the old single-role behaviour stays.
  const postgres = new PostgresStore({
    connectionString: databaseUrl,
    migrationConnectionString: process.env.REMO_MIGRATION_DATABASE_URL ?? databaseUrl,
    metrics,
  });
  try {
    await connectWithRetry({ connect: () => postgres.connect() });
    store = postgres;
    console.log("[sync] storage: postgres");
    // A build that named the room from the raw request path left a percent-encoded twin
    // of every non-ASCII board. Repair them once, before the port opens, so a user never
    // sees the empty shell while the widgets sit under the encoded id (ADR-148). The
    // repair is idempotent, moves rows before deleting and logs what it left alone.
    try {
      // The repair moves rows in RLS-protected tables and no single tenant covers it;
      // the owner connection is the only role allowed to see all of them (ADR-178).
      const { merged, skipped } = await postgres.withOwnerClient((client) =>
        postgres.mergeLegacyRoomIds({ client }),
      );
      if (merged.length || skipped.length) {
        console.log(
          `[sync] duplicate rooms: ${merged.length} merged, ${skipped.length} left alone`,
        );
      }
    } catch (error) {
      // A failed repair must not stop the service: the duplicates stay as they were.
      console.error("[sync] duplicate room merge failed:", error.message);
    }
  } catch (error) {
    // A configured database that cannot be reached is a failure, not a downgrade.
    // Serving from disk would accept writes that the database never sees, and the
    // next start would silently drop them (ADR-087).
    console.error(
      `[sync] postgres unavailable (${error.message || error.code}); refusing to start on disk while DATABASE_URL is set`,
    );
    process.exit(1);
  }
} else {
  console.log("[sync] storage: disk (set DATABASE_URL or .env for postgres)");
}

/* ----------------------------------------------------------- connections -- */

const connections = createConnections({ store, accessForBoard, log: console });

// Save acknowledgements are sent only after the store has the bytes. Both stores
// expose this hook; the socket layer decides which client is waiting.
const saveAcks = createSaveAcks({
  store,
  getYDoc,
  authBySocket: connections.authBySocket,
  emitMetric,
});
store.onPersisted = saveAcks.flushSaveAcks;

// Uploaded images live outside the database (§2): one store for the configured driver,
// and one route module that owns the ceiling, the quota and the access checks.
const fileStore = await createFileStore();

// The image API comes first: a backup import stores its pictures through the same
// pipeline, so the export routes receive that function instead of a second copy.
const files = createFilesApi({
  store,
  files: fileStore,
  metrics,
  getDocument: async (boardId) =>
    typeof store.roomDocument === "function" ? store.roomDocument(boardId) : docs.get(boardId),
  sessionFromRequest,
  accessForBoard,
  linkUnlockToken,
  log: console,
});

const exports = createExportRoutes({
  store,
  docs,
  // A backup embeds the originals (§5.3), so the export route reads the same store.
  files: fileStore,
  // The live room document, for the one write the import performs.
  getDocument: async (boardId) =>
    typeof store.roomDocument === "function" ? store.roomDocument(boardId) : docs.get(boardId),
  ingestImage: files.ingestImage,
  sessionFromRequest,
  accessForBoard,
  linkUnlockToken,
  emitMetric,
});

// A file no image widget points at waits a month before the collector removes it
// (ADR-249, §5.4). A disk store has no `files` rows, so it is started only on Postgres.
const roomCovers = createRoomCovers({ store, fileStore });
const filesGc = createFilesGc({ store, fileStore, log: console, metrics });

const agents = createAgentLoops({ store, ai, log: console });

// Domain events produced by commands wait in the outbox until this drain takes them
// (ADR-094). Its consumer is the organisation's signed webhook (ADR-095); without an
// endpoint configured the event is simply marked published.
const events = createEventDrain({
  store,
  log: console,
  handle: createWebhookConsumer({
    store,
    log: console,
    allowPrivate: process.env.REMO_WEBHOOK_ALLOW_PRIVATE === "1",
  }),
});

// Transactional mail waits in its own outbox and is sent by one configured driver
// (ADR-246). A disk store has no outbox, so mail is honestly disabled there.
const mailConfig = assertMailConfig(resolveMailConfig(), { hasOutbox: Boolean(databaseUrl) });
const mail = createMailDrain({
  store,
  driver: mailDriver(mailConfig),
  config: mailConfig,
  log: console,
  metrics,
});

// The tombstone purge (ADR-257) and the legal registry with its retention pass (ADR-256).
const accountPurge = createAccountPurge({ store, fileStore, connections, log: console, metrics });
const legal = createLegalRuntime({ store, zone: COMPLIANCE.zone, mailConfig });
// Support is off by default; a broken `chatwoot` configuration refuses to start instead
// of serving a panel that cannot sign anyone in (ADR-250, `spec/support.md` §2.1).
const supportConfig = resolveSupportConfig();

/* -------------------------------------------------------------- billing -- */

// Renewal runs in this process for providers that charge a saved method (ADR-247 §3.3).
// With billing off there is nothing to renew, and a missing connection or saved method is
// a failed attempt, not a crash: the subscription moves to `past_due` and a letter says so.
const billingNotify = createBillingNotify({ store, mailConfig, log: console });
const billing = createBillingLoops({
  store,
  charge: createBillingCharge(store),
  notify: billingNotify,
});

// Letters that follow a plan decision or the calendar (ADR-319): a downgrade, auto-renewal
// off, a trial, a yearly renewal, a card. Each has a derived id, so a repeated tick is free.
const billingLetters = createBillingLetters({ store, notify: billingNotify, log: console });

// The inbound journal (`spec/payment-providers.md` §5): webhooks only record, this loop
// applies money every two seconds and reconciles pending payments once an hour on the
// same timer. It is the only caller of `settleInvoice` besides the operator's command.
const billingInbox = createBillingInbox({
  store,
  notify: billingNotify,
  log: console,
  metrics,
});

// Product metrics live in their own database (ADR-082), and the Pulse aggregates and the
// zone exchange run from it (ADR-258). An absent database starts neither and is normal.
const pulse = await createPulseRuntime({
  store,
  metrics,
  version: BUILD.version,
  zone: COMPLIANCE.zone,
  log: console,
});
const metricsStore = pulse.metricsStore;

setPersistence(guardPersistence(store, { metrics }));
const stopProjectionRecovery = startRoomProjectionRecovery(store);
/** The disk fallback has no query layer; say so instead of returning an empty list. */
function notSupported(response, store) {
  response.writeHead(501, { "Content-Type": "application/json" });
  response.end(
    JSON.stringify({
      error: "the read API needs the postgres store",
      store: store.kind,
      hint: "set DATABASE_URL (or .env) and restart",
    }),
  );
}

/**
 * The organisation a request belongs to, resolved before any tenant query (ADR-178).
 *
 * Board routes need one bootstrap read of `boards` to learn the org; that read happens
 * outside the tenant context and is the only query allowed to do so. When policies are
 * switched on it moves behind a `security definer` lookup, not into the app role.
 */
async function tenantOrgForRequest(store, url) {
  const vote = /^\/vote-sessions\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\/|$)/i.exec(url.pathname);
  if (vote && store.voteSessionOrg) return store.voteSessionOrg(vote[1]);
  const board = /^\/boards\/([^/]+)/.exec(url.pathname);
  if (board) {
    if (!store.getIamBoard) return null;
    let id;
    try {
      id = decodeURIComponent(board[1]);
    } catch {
      return null;
    }
    // A security-definer lookup: `boards` is protected once stage 3 is on, and this is
    // the one read that must happen before the tenant is known.
    if (store.boardOrg) {
      const orgId = await store.boardOrg(id).catch(() => null);
      if (orgId) return orgId;
    }
    const iam = await store.getIamBoard(id).catch(() => null);
    return iam?.org_id ?? null;
  }
  if (
    (url.pathname === "/boards" || url.pathname === "/search") &&
    url.searchParams.get("org") &&
    store.getOrgBySlug
  ) {
    const org = await store.getOrgBySlug(url.searchParams.get("org")).catch(() => null);
    return org?.id ?? null;
  }
  // The public room address is resolved before a tenant exists, like the board id above
  // (ADR-336). The lookup is a security-definer function and returns only the two keys.
  const room = /^\/rooms\/([^/]+)/.exec(url.pathname);
  if (room) {
    if (!store.boardAddressLookup) return null;
    let slug;
    try {
      slug = decodeURIComponent(room[1]);
    } catch {
      return null;
    }
    const address = await store.boardAddressLookup(slug).catch(() => null);
    return address?.org_id ?? null;
  }
  const org = /^\/orgs\/([^/]+)/.exec(url.pathname);
  if (org) {
    try {
      return decodeURIComponent(org[1]);
    } catch {
      return null;
    }
  }
  return null;
}

async function handleRequest(request, response) {
  const url = new URL(request.url, "http://localhost");
  const orgId = await tenantOrgForRequest(store, url);
  if (orgId && store.withTenant) {
    return store.withTenant(orgId, () => routeRequest(request, response, url));
  }
  return routeRequest(request, response, url);
}
async function routeRequest(request, response, url) {
  // A fixed label per route family: a label per path would let an anonymous client
  // grow the in-memory registry without bound (the protected /metrics endpoint does
  // not stop the accumulation).
  metrics.inc("remo_http_requests_total", {
    path: routeLabel(url.pathname),
    // Agents and integrations are separated from people in the same counter, so their load
    // is visible without a second metric (ADR-251 §8).
    source: requestSource(request.headers),
  });

  const corsHeaders = corsHeadersFor(request);
  // A request on an old address is answered exactly as before, with the headers that
  // tell the caller to move (ADR-254 §6). Nothing else about it changes.
  const deprecation = deprecationHeaders(request);
  if (request.method === "OPTIONS") {
    response.writeHead(204, { ...corsHeaders, ...deprecation });
    response.end();
    return;
  }
  for (const [name, value] of Object.entries(corsHeaders)) response.setHeader(name, value);
  for (const [name, value] of Object.entries(deprecation)) response.setHeader(name, value);
  // The service answers with data, never with a page: nothing it returns may be sniffed
  // into HTML or framed. The proxies add the full policy for the app (ADR-172); these
  // two hold even when the service is reached directly.
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");

  // Every browser gets a CSRF cookie before it mutates anything; `/auth/me` hands the
  // same value to the app so it can echo it back in `X-CSRF-Token` (ADR-062).
  if (!cookies(request)[CSRF_COOKIE]) {
    appendSetCookie(
      response,
      csrfCookie(newToken(), process.env.NODE_ENV === "production"),
    );
  }
  const csrf = csrfProblem(request);
  if (csrf) {
    response.writeHead(403, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        error: csrf,
        message: "this request did not come from the app",
      }),
    );
    return;
  }

  if (await handleConsentRoutes({ request, response, url, store, zone: COMPLIANCE.zone, metrics, log: console })) return;
  if (await handlePublicHints({ request, response, url, store })) return;
  if (await handleHomeNews({ request, response, url, store, connections })) return;
  if (await handleSelectionUseRoute({ request, response, url, store })) return;
  if (await handleChromeUseRoute({ request, response, url, store })) return;
  /**
   * The operator console (ADR-259 §5, stage 2). Its own prefix, answered before IAM:
   * `/operator` is not a customer route, and a non-operator gets the same 404 an unknown
   * path does. The module checks the role on every request.
   */
  if (
    await handleOperatorConsole({
      request,
      response,
      url,
      store,
      metricsStore,
      metrics,
      log: console,
    })
  ) {
    return;
  }

  /**
   * Uploaded images (ADR-249). The route family is `/files/...` as well as
   * `/boards/:id/files...`; upload and copy already run inside the board's tenant, while
   * the read route resolves the file's organisation itself because `/files` never passes
   * `tenantOrgForRequest`.
   */
  if (await files.handleFilesRoutes({ request, response, url })) return;

  /**
   * Billing comes before IAM: `/billing/catalog` is global, and `/orgs/:id/billing`
   * shares the `/orgs` prefix with IAM, which would otherwise treat it as an unknown
   * organisation route. For an org path `tenantOrgForRequest` has already set the
   * tenant, so the module reads tenant tables under the same policy as everything else.
   */
  if (await handleBilling({ request, response, url, store })) return;

  if (await handleRoomMcpRoute({ request, response, url, store, fileStore })) return;
  if (await handleExternalAgentRoutes({ request, response, url, store, fileStore })) return;

  // Accounts, organisations and sharing (spec/IAM-v1.md). The module reads its own
  // body and answers its own errors; `true` means this request was one of its routes.
  if (
    await handleIam({
      request,
      response,
      url,
      store,
      mail: mailCapabilities(mailConfig),
      mailConfig,
      support: supportConfig,
      legal: legal.registry,
      metrics,
      onAclChanged: connections.refreshBoardAccess,
      onUserSuspended: connections.closeUserConnections,
      onCommentsChanged: (boardId) =>
        connections.notifyBoard(boardId, encodeCommentsChanged()),
    })
  ) {
    return;
  }

  if (await exports.handleExportRoutes({ request, response, url })) return;

  if (
    await handleCommands({
      request,
      response,
      url,
      store,
      // The Postgres store resolves the current room under the load lock; `docs.get`
      // can hand a command a document that is still loading or already retired. The
      // disk store has no room lock, so it keeps its in-memory map.
      getDocument: async (boardId) =>
        typeof store.roomDocument === "function"
          ? store.roomDocument(boardId)
          : docs.get(boardId),
      resolveAccess: (boardId, caller) => exports.boardAccessForRequest(request, boardId, caller),
      log: console,
    })
  ) {
    return;
  }

  if (
    await handleVotes({
      request,
      response,
      url,
      store,
      resolveAccess: (boardId) => exports.boardAccessForRequest(request, boardId),
      onVotesChanged: (boardId) => connections.notifyBoard(boardId, encodeVotesChanged()),
      log: console,
    })
  ) {
    return;
  }

  if (
    await handleAgents({
      request,
      response,
      url,
      store,
      log: console,
      onTaskQueued: agents.tick,
    })
  ) {
    return;
  }

  const publicRoutes = { request, response, url, store, build: BUILD, productName: PRODUCT_NAME, productNameOverride: PRODUCT_NAME_OVERRIDE, move: MOVE, compliance: COMPLIANCE, legal: legal.config, docsOrigin: DOCS_ORIGIN, stage: isStage() };
  if (await handlePublicRoutes(publicRoutes)) return;

  if (url.pathname === "/metrics") {
    await serveMetrics({
      request,
      response,
      metrics,
      store,
      startedAt: STARTED_AT,
      connections: wss.clients.size,
      roomsFallback: docs.size,
      mailConfig,
    });
    return;
  }

  if (url.pathname === "/boards") {
    const orgSlug = url.searchParams.get("org");
    if (orgSlug) {
      if (!store.listBoardDirectory) return notSupported(response, store);
      const session = await sessionFromRequest(request, store);
      if (!session) {
        response.writeHead(401, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "AUTH_REQUIRED" }));
        return;
      }
      const page = await store.listBoardDirectory(session.user.id, {
        orgSlug,
        teamId: url.searchParams.get("team"),
        q: url.searchParams.get("q"),
        sort: url.searchParams.get("sort") ?? "updated",
        dir: url.searchParams.get("dir") ?? "desc",
        page: Number(url.searchParams.get("page") ?? 1),
        limit: Number(url.searchParams.get("limit") ?? 24),
        trash: url.searchParams.get("trash") === "1",
      });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ store: store.kind, ...page }));
      return;
    }
    if (!store.listReadableBoards) return notSupported(response, store);
    const session = await sessionFromRequest(request, store);
    const boards = await discoverableBoards(store, {
      userId: session?.user.id ?? null,
    });
    if (!session && boards.length === 0) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "AUTH_REQUIRED" }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ store: store.kind, boards }));
    return;
  }

  /**
   * Read path over the projection: board list, one board, its widgets, and text
   * search. These are plain SQL queries against the projected tables — the same
   * data the editor writes, without touching a room.
   */
  if (url.pathname === "/search") {
    if (!store.search) return notSupported(response, store);
    const session = await sessionFromRequest(request, store);
    const boardIds = await discoverableBoardIds(store, {
      userId: session?.user.id ?? null,
    });
    if (!session && boardIds.length === 0) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "AUTH_REQUIRED" }));
      return;
    }
    const hits = await store.search(url.searchParams.get("q") ?? "", {
      type: url.searchParams.get("type") ?? undefined,
      limit: Number(url.searchParams.get("limit") ?? 50),
      boardIds,
    });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ query: url.searchParams.get("q") ?? "", hits }));
    return;
  }

  const boardMatch = url.pathname.match(/^\/boards\/(.+)$/);
  if (boardMatch) {
    if (!store.getBoard) return notSupported(response, store);
    const boardId = decodeURIComponent(boardMatch[1]).replace(/\/widgets$/, "");
    await readBoard({ store, request, response, url, boardId });
    return;
  }
  response.writeHead(200, { "Content-Type": "text/plain" });
  response.end(`${PRODUCT_NAME} sync service\n`);
}

const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error) => failRequest(response, error));
});

const { wss } = attachWebSocket({
  server,
  store,
  metrics,
  sessionFromRequest,
  accessForBoard,
  linkUnlockToken,
  connections,
  saveAcks,
});

server.listen(PORT, () => {
  console.log(
    `[sync] listening on ws://localhost:${PORT} (store: ${store.kind}, ${PRODUCT_NAME} ${BUILD.version} build ${BUILD.build} schema ${BUILD.schema})`,
  );
  // Timers that only make sense once the port is open; files and billing start under
  // their own conditions below.
  for (const loop of [agents, events, mail, accountPurge, legal.retention, legal.notices]) loop.start();
  if (databaseUrl) { filesGc.start(); roomCovers.start(); }
  if (process.env.REMO_BILLING === "on") {
    billing.start();
    billingLetters.start();
    billingInbox.start();
  }
  // The Pulse writes in the background; the catch-up inside `start` does not block here.
  pulse.loop.start();
  pulse.peerCollector.start();
  if (mailConfig.driver !== "disabled") console.log(`[mail] driver ${mailConfig.driver}`);
  warnDeprecatedProductName();
  warnMove();
  warnCompliance();
  if (supportConfig.provider !== "none") {
    console.log(`[support] provider ${supportConfig.provider}`);
  }
});

let shuttingDown = false;
const shutdown = async (signal, exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[sync] ${signal} received, flushing rooms`);
  for (const loop of [agents, events, mail, accountPurge, legal.retention, legal.notices]) loop.stop();
  filesGc.stop(); roomCovers.stop();
  billing.stop();
  billingLetters.stop();
  billingInbox.stop();
  pulse.loop.stop();
  pulse.peerCollector.stop();
  connections.stopSweep();
  try {
    await stopProjectionRecovery?.();
    await store.close();
  } catch (error) {
    console.error("[sync] flush on shutdown failed:", error.message);
  }
  server.close(() => process.exit(exitCode));
  setTimeout(() => process.exit(exitCode), 3000).unref();
};

installProcessGuards({
  metrics,
  onFatal() {
    // The flush below may be what is broken, so its deadline starts before it does.
    setTimeout(() => process.exit(1), FATAL_FLUSH_MS).unref();
    void shutdown("uncaughtException", 1);
  },
});

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
