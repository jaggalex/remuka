// ADR-347. Every writer owns a publication row lock. This orders the first
// question, concurrent retries, moderation, release replacement and revocation.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { CommandError } from "../command-error.mjs";
import { canonicalJson } from "../ai-log.mjs";
import { kekFromEnv } from "../secrets.mjs";
import { Y } from "../y.mjs";

const unavailable = () => new CommandError("RESOURCE_NOT_AVAILABLE", "not found", 404);
const conflict = () => new CommandError("IDEMPOTENCY_CONFLICT", "request id already used", 409);
const limited = () => new CommandError("RATE_LIMITED", "try again later", 429);
const guestActions = new Set(["list", "ask", "reply", "report", "contact", "verify"]);
const teamActions = new Set(["list", "frame", "reply", "hide", "delete", "purge"]);
const pageSize = 20;
const deadline = "coalesce(p.delete_at,p.expires_at + interval '720 hours')";
const closed = "(p.state='closed' or p.expires_at<=clock_timestamp())";

async function list({ sql, orgId, boardId, guestHash, publicationId, input }) {
  // Filter in SQL. Even a valid browser in the same release cannot select
  // another guest's thread by identifier or learn its presence via counts.
  const { rows } = await sql.query(
    `select f.thread_id as "threadId", f.step_id as "stepId", f.offset_ms as "offsetMs", f.name, f.verified, f.status,
            f.reported, f.messages, f.guest_expires_at as "guestExpiresAt", f.publication_id as "publicationId",
            p.snapshot->'tour'->>'title' as "tourTitle",
            p.snapshot->'tour'->'byId'->(f.step_id::text)->>'title' as "stepTitle",
            (select ordinality::int from jsonb_array_elements_text(p.snapshot->'tour'->'order')
              with ordinality where value=f.step_id::text) as "stepNumber",
            ${closed} as closed, case when ${closed} then ${deadline} end as "deleteAt"
       from tour_feedback f join tour_publications p using(org_id,publication_id)
      where p.org_id=$1 and p.board_id=$2 and p.allow_feedback and ${deadline}>clock_timestamp()
        and ($3::uuid is null or f.thread_id=$3)
        and ($4::uuid is null or (p.publication_id=$4 and f.guest_hash=$5 and f.status<>'hidden'
             and f.guest_expires_at>clock_timestamp() and p.state='active' and p.expires_at>clock_timestamp()))
      order by f.updated_at desc,f.thread_id limit $6 offset $7`,
    [
      orgId,
      boardId,
      input.threadId ?? null,
      publicationId ?? null,
      guestHash ?? null,
      pageSize + 1,
      input.offset ?? 0,
    ],
  );
  return { threads: rows.slice(0, pageSize), more: rows.length > pageSize };
}

async function frame({ sql, orgId, boardId, store, input }) {
  const {
    rows: [row],
  } = await sql.query(
    `select p.snapshot, p.source_hash, coalesce(t.revision=p.revision and t.body is not null,false) as same
       from tour_feedback f join tour_publications p using(org_id,publication_id)
       left join board_tours t using(org_id,board_id,tour_id)
      where p.org_id=$1 and p.board_id=$2 and f.thread_id=$3 and ${deadline}>clock_timestamp()`,
    [orgId, boardId, input.threadId],
  );
  if (!row) throw unavailable();
  // Never rebuild an old frame from the current room. The hash is used only
  // for a conservative "room changed" indicator, not to expose live objects.
  const changed =
    !row.same ||
    createHash("sha256")
      .update(Y.encodeStateAsUpdate(await store.roomDocument(boardId)))
      .digest("hex") !== row.source_hash;
  return { snapshot: row.snapshot, changed };
}

async function lockRelease({ sql, orgId, boardId, input }) {
  const purge = input.action === "purge";
  const selector = purge
    ? "p.publication_id=$3"
    : "exists (select 1 from tour_feedback f where f.org_id=p.org_id and f.publication_id=p.publication_id and f.thread_id=$3)";
  const {
    rows: [row],
  } = await sql.query(
    `select p.publication_id, ${closed} as closed
       from tour_publications p where p.org_id=$1 and p.board_id=$2
        and p.allow_feedback and ${deadline}>clock_timestamp() and ${selector} for update`,
    [orgId, boardId, purge ? input.publicationId : input.threadId],
  );
  if (!row) throw unavailable();
  return row;
}

// Guest identities cannot be supplied in JSON. The browser key and the
// verification code never enter audit or replay data as raw or guessable values.
function fingerprint(input) {
  const { key: _key, ...payload } = input;
  if (input.action === "verify" || input.action === "contact") {
    const kek = kekFromEnv();
    if (!kek) throw new CommandError("MAIL_DISABLED", "mail unavailable", 503);
    return createHmac("sha256", kek.key).update("tour-receipt:").update(canonicalJson(payload)).digest("hex");
  }
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

async function rateLimit(sql, [orgId, publicationId, principal], action) {
  const {
    rows: [counts],
  } = await sql.query(
    `select count(*) as total, count(*) filter(where principal=$3) as own,
            count(*) filter(where action='ask') as questions,
            count(*) filter(where principal=$3 and action='ask') as asked,
            count(*) filter(where action='contact') as contacts
       from tour_feedback_receipts where org_id=$1 and publication_id=$2
         and principal like 'guest:%' and created_at>clock_timestamp()-interval '1 minute'`,
    [orgId, publicationId, principal],
  );
  if (
    counts.total >= 120 ||
    counts.own >= 20 ||
    (action === "ask" && (counts.asked >= 5 || counts.questions >= 30)) ||
    (action === "contact" && counts.contacts >= 10)
  )
    throw limited();
}

async function apply(
  { store, sql, orgId, input, guestHash, guestExpiresAt, publication, contact },
  threadId,
  existing,
) {
  const { action } = input;
  const publicationId = publication.publication_id;
  const message = {
    author: guestHash ? "guest" : "team",
    text: input.text,
    createdAt: new Date().toISOString(),
  };
  const params = { store, sql, orgId, threadId, publicationId, input };
  if (action === "ask") {
    const { tour } = publication.snapshot;
    if (!tour.order.includes(input.stepId)) throw unavailable();
    const step = tour.byId[input.stepId];
    const duration = tour.schema === 2 ? step.durationMs : step.seconds * 1000;
    if (input.offsetMs !== undefined && !(Number.isInteger(input.offsetMs) && input.offsetMs >= 0 && input.offsetMs < duration))
      throw unavailable();
    await sql.query(
      `insert into tour_feedback (org_id,publication_id,thread_id,guest_hash,step_id,name,messages,offset_ms,guest_expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$10,least($8::timestamptz,$9::timestamptz,clock_timestamp()+interval '24 hours'))`,
      [
        orgId,
        publicationId,
        threadId,
        guestHash,
        input.stepId,
        input.name ?? "",
        JSON.stringify([message]),
        guestExpiresAt ?? null,
        publication.expires_at,
        input.offsetMs ?? null,
      ],
    );
    return { threadId };
  }
  if (action === "contact" || action === "verify") {
    if (!contact) throw new CommandError("MAIL_DISABLED", "mail unavailable", 503);
    return (await contact(params)) ?? { ok: true };
  }
  if (action === "reply") {
    if (existing.status === "hidden" || existing.count >= 100)
      throw new CommandError("THREAD_CLOSED", "thread closed", 409);
    await sql.query(
      `update tour_feedback set messages=messages || $2::jsonb, status=$3, updated_at=clock_timestamp()
        where thread_id=$1`,
      [threadId, JSON.stringify([message]), guestHash ? "open" : "answered"],
    );
    if (!guestHash && existing.verified && contact) await contact(params);
  } else if (action === "report") {
    await sql.query(
      "update tour_feedback set reported=true,updated_at=clock_timestamp() where thread_id=$1",
      [threadId],
    );
  } else if (action === "hide") {
    await sql.query(
      "update tour_feedback set status='hidden', updated_at=clock_timestamp() where thread_id=$1",
      [threadId],
    );
    await sql.query("delete from tour_contacts where thread_id=$1", [threadId]);
  } else if (action === "delete") {
    await sql.query("delete from tour_feedback where thread_id=$1", [threadId]);
    // Keep anonymous rate counters and prevent a delayed ask retry reviving a
    // deleted thread. No digest of its text, signature or contact survives.
    await sql.query(
      "update tour_feedback_receipts set payload_hash='' where org_id=$1 and publication_id=$2 and thread_id=$3",
      [orgId, publicationId, threadId],
    );
    if (publication.closed) await sql.query("select remo_close_release($1)", [publicationId]);
  }
  return { ok: true };
}

export async function feedbackCommand(ctx) {
  const { store, sql, input, guestHash, orgId, boardId, actorId, sessionId } = ctx;
  const { action, requestId } = input;
  if (!(guestHash ? guestActions : teamActions).has(action)) throw unavailable();
  if (action === "list") return list(ctx);
  if (action === "frame") return frame(ctx);
  const publication = ctx.publication ?? (await lockRelease(ctx));
  const publicationId = publication.publication_id;
  if (!guestHash && action === "reply" && (!ctx.canReply || publication.closed)) throw unavailable();
  if (action === "purge") {
    if (!publication.closed) throw new CommandError("ACTIVE_RELEASE", "revoke first", 409);
    await sql.query("delete from tour_publications where org_id=$1 and publication_id=$2", [
      orgId,
      publicationId,
    ]);
    await store.recordAudit({
      orgId,
      boardId,
      actorId,
      sessionId,
      requestId,
      action: "board.feedback.purge",
      subject: publicationId,
    });
    return { ok: true };
  }
  const threadId = action === "ask" ? randomUUID() : input.threadId;
  let existing;
  if (action !== "ask") {
    const {
      rows: [thread],
    } = await sql.query(
      `select status, verified, jsonb_array_length(messages) as count, guest_expires_at>clock_timestamp() as reachable
         from tour_feedback where org_id=$1 and publication_id=$2 and thread_id=$3
           and ($4::text is null or (guest_hash=$4 and status<>'hidden')) for update`,
      [orgId, publicationId, threadId, guestHash ?? null],
    );
    if (!thread || (guestHash && !thread.reachable)) throw unavailable();
    if (action === "reply" && !thread.reachable)
      throw new CommandError("THREAD_CLOSED", "session expired", 409);
    existing = thread;
  }
  const principal = guestHash ? "guest:" + guestHash : "team:" + actorId;
  const ids = [orgId, publicationId, principal, requestId];
  const hash = fingerprint(input);
  const {
    rows: [prior],
  } = await sql.query(
    `select r.*, f.status, f.guest_expires_at>clock_timestamp() as reachable from tour_feedback_receipts r
     left join tour_feedback f using(org_id,publication_id,thread_id)
     where org_id=$1 and publication_id=$2 and principal=$3 and request_id=$4`,
    ids,
  );
  if (prior) {
    if (!prior.status || (guestHash && (!prior.reachable || prior.status === "hidden"))) throw unavailable();
    if (prior.action !== action || prior.payload_hash !== hash) throw conflict();
    if (prior.invalid_code) return new CommandError("INVALID_CODE", "invalid code", 422);
    return action === "ask" ? { threadId: prior.thread_id } : { ok: true };
  }
  if (guestHash) await rateLimit(sql, ids, action);
  const result = await apply({ ...ctx, publication }, threadId, existing);
  const invalid = result instanceof CommandError;
  if (invalid && result.code !== "INVALID_CODE") throw result;
  if (action !== "delete" && !publication.closed) {
    await sql.query(
      `insert into tour_feedback_receipts (org_id,publication_id,principal,request_id,action,payload_hash,thread_id,invalid_code)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [...ids, action, hash, threadId, invalid],
    );
  }
  await store.recordAudit({
    orgId,
    boardId,
    actorId: guestHash ? null : actorId,
    sessionId: guestHash ? null : sessionId,
    actorType: guestHash ? "guest" : "user",
    requestId,
    action: "board.feedback." + action,
    subject: threadId,
    after: { publicationId, ok: !invalid },
  });
  if (action === "reply" || guestHash) {
    const { rowCount } = await sql.query(
      `select 1 from tour_publications p join tour_feedback f using(org_id,publication_id)
       where p.publication_id=$1 and p.state='active' and p.expires_at>clock_timestamp()
         and f.thread_id=$2 and f.guest_expires_at>clock_timestamp()`,
      [publicationId, threadId],
    );
    if (!rowCount) throw unavailable();
  }
  return result;
}
