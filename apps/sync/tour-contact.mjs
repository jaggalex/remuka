// ADR-347. Authorization, receipt replay and audit belong to the feedback
// transaction. Contact data never enter a message, a room or an account.
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { CommandError } from "./command-error.mjs";
import { withoutTenant } from "./tenant.mjs";
import { isEmail, normalizeEmail } from "./iam.mjs";
import { enqueueMail, mailAddress } from "./mail.mjs";
import { decryptSecret, encryptSecret, kekFromEnv } from "./secrets.mjs";

const INVALID = () => new CommandError("INVALID_CODE", "invalid or expired code");
const binding = (orgId, threadId) => ({
  scope: "org",
  scopeId: orgId,
  provider: "tour-contact",
  id: threadId,
});

export function feedbackMailEnabled(store, mailConfig) {
  return Boolean(
    store?.enqueueMail &&
      mailConfig?.driver &&
      mailConfig.driver !== "disabled" &&
      (mailConfig.driver !== "console" || mailConfig.consoleFile) &&
      kekFromEnv(),
  );
}

// The same envelope codec as credentials and outbox. Only encode its binary
// columns for the contact's JSONB field. AAD comes from the authorized row.
const fields = ["ciphertext", "nonce", "dekWrapped", "dekNonce"];
function seal(email, orgId, threadId, kek) {
  const row = encryptSecret(email, { ...binding(orgId, threadId), kek });
  return { kekId: row.kekId, ...Object.fromEntries(fields.map((k) => [k, row[k].toString("base64")])) };
}

function address(secret, orgId, threadId, kek) {
  return decryptSecret(
    {
      ...binding(orgId, threadId),
      ...Object.fromEntries(fields.map((k) => [k, Buffer.from(secret[k], "base64")])),
    },
    { kek },
  );
}

// Low-entropy codes must resist offline enumeration from a database backup.
function digest(kek, key, email, code) {
  return createHmac("sha256", kek.key)
    .update(JSON.stringify(["tour-code", ...key, email, code]))
    .digest();
}

async function queue({ store, mailConfig, orgId, publicationId, threadId }, locale, challenge = null) {
  // The worker opens the contact envelope only if the original thread, release
  // and this outbox entry still exist. No address is duplicated in the queue.
  await enqueueMail(
    store,
    {
      template: challenge ? "tour_code" : "tour_reply",
      toEmail: "",
      locale,
      params: { orgId, publicationId, threadId },
      linkParams: challenge ? { code: challenge.code } : null,
      validUntil: challenge?.deadline ?? null,
    },
    { config: mailConfig },
  );
}

export async function feedbackContact(context) {
  const { store, sql, orgId, publicationId, threadId, input, mailConfig } = context;
  const notify = input.action === "reply";
  if (!feedbackMailEnabled(store, mailConfig)) {
    if (notify) return { ok: true };
    throw new CommandError("MAIL_DISABLED", "mail disabled", 503);
  }
  const key = [orgId, publicationId, threadId];
  const {
    rows: [current],
  } = await sql.query(
    `select locale,secret,code_hash,verified_at,attempts,deadline > clock_timestamp() as fresh,
            issued_at > clock_timestamp() - interval '1 minute' as recent
       from tour_contacts c where org_id=$1 and publication_id=$2 and thread_id=$3
        and exists (select from tour_feedback f where f.thread_id=c.thread_id
                    and f.guest_expires_at>clock_timestamp() and f.status<>'hidden')
       for update`,
    key,
  );
  if (notify) {
    if (current?.verified_at) await queue(context, current.locale);
    return { ok: true };
  }

  const kek = kekFromEnv();
  if (input.action === "contact") {
    if (current?.verified_at) throw new CommandError("CONTACT_VERIFIED", "already verified", 409);
    if (current?.recent) throw new CommandError("RATE_LIMITED", "wait before requesting a code", 429);
    const email = typeof input.email === "string" ? normalizeEmail(input.email) : "";
    if (
      email.length > 254 ||
      !isEmail(email) ||
      mailAddress(email) !== email ||
      /[\p{C}"()\\:\[\]]/u.test(email) ||
      !["ru", "en"].includes(input.locale)
    ) {
      throw new CommandError("BAD_INPUT", "invalid contact");
    }
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    // Deletion cancels queued or claimed mail before replacing the address.
    if (current)
      await sql.query(
        "delete from tour_contacts where org_id=$1 and publication_id=$2 and thread_id=$3",
        key,
      );
    const {
      rows: [issued],
    } = await sql.query(
      `insert into tour_contacts (org_id,publication_id,thread_id,locale,secret,code_hash,deadline)
       values ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '10 minutes') returning deadline`,
      [
        ...key,
        input.locale,
        seal(email, orgId, threadId, kek),
        digest(kek, key, email, code).toString("hex"),
      ],
    );
    await queue(context, input.locale, { code, deadline: issued.deadline });
    return { ok: true };
  }

  if (input.action !== "verify") throw new CommandError("BAD_INPUT", "unknown contact action");
  // Invalid attempts are a committed result. Throwing here would roll back
  // the counter, effectively giving an unlimited number of guesses.
  if (!current?.fresh || !current.code_hash || current.verified_at || current.attempts >= 5) return INVALID();
  const email = address(current.secret, orgId, threadId, kek);
  if (!timingSafeEqual(Buffer.from(current.code_hash, "hex"), digest(kek, key, email, input.code))) {
    await sql.query(
      `update tour_contacts set attempts=attempts+1, code_hash=case when attempts>=4 then null else code_hash end
       where org_id=$1 and publication_id=$2 and thread_id=$3`,
      key,
    );
    return INVALID();
  }
  const { rowCount } = await sql.query(
    `update tour_contacts set verified_at=clock_timestamp(),code_hash=null
      where org_id=$1 and publication_id=$2 and thread_id=$3 and deadline>clock_timestamp()
        and exists (select from mail_outbox where template='tour_code'
          and params->>'threadId'=$3::uuid::text and sent_at is not null)`,
    key,
  );
  if (!rowCount) return INVALID();
  await sql.query(
    "update tour_feedback set verified=true where org_id=$1 and publication_id=$2 and thread_id=$3",
    key,
  );
  return { ok: true };
}

// Called after the outbox lease is claimed, including on every retry. Do
// not rely on the stale claimed row. A cancellation may have deleted it.
export async function deliverTourLetter(store, row, kek, send) {
  const { orgId, publicationId, threadId } = row.params;
  let delivery;
  await store.withTenant(orgId, async () => {
    const sql = store.pool;
    await sql.query("begin");
    try {
      const {
        rows: [contact],
      } = await sql.query(
        `select c.secret,p.board_id
           from tour_contacts c
           join tour_feedback f using(org_id,publication_id,thread_id)
           join tour_publications p using(org_id,publication_id)
           join orgs o on o.id=p.org_id and o.suspended_at is null and o.read_only_at is null
           join org_policies a on a.org_id=p.org_id and a.can_share and a.tour_publications_enabled
           join boards b on b.org_id=p.org_id and b.id=p.board_id and b.archived_at is null
                          and b.frozen_at is null and b.owner_id is not null
           join mail_outbox m on m.id=$4 and m.template=$5 and m.params->>'threadId'=c.thread_id::text
            and m.sent_at is null and m.suppressed_at is null and m.dead_at is null
          where c.org_id=$1 and c.publication_id=$2 and c.thread_id=$3 and f.status<>'hidden'
            and f.guest_expires_at>clock_timestamp()
            and p.state='active' and p.allow_feedback and p.expires_at>clock_timestamp()
            and (($5='tour_code' and c.code_hash is not null and c.deadline>clock_timestamp())
              or ($5='tour_reply' and c.verified_at is not null and f.verified))
          for share of p,f,c`,
        [orgId, publicationId, threadId, row.id, row.template],
      );
      const measures = contact && (await store.openOperatorActionsForBoard(contact.board_id, orgId));
      if (contact && !measures.some((m) => ["board_hide", "link_disable"].includes(m.kind))) {
        let to;
        try {
          to = address(contact.secret, orgId, threadId, kek);
        } catch {
          // One unreadable envelope must not strand the rest of the batch.
          await store.markMailDead(row.id, { attempts: row.attempts + 1, error: "TOUR_CONTACT_UNREADABLE" });
        }
        if (to) {
          // Start dispatch under the shared release lock. Its completion
          // runs outside this connection: a slow SMTP provider must not
          // prevent a subsequent revoke from taking effect.
          delivery = withoutTenant(() => send(to)).then(
            () => null,
            (error) => error,
          );
        }
      } else {
        await store.markMailSuppressed(row.id, { reason: "TOUR_CLOSED" });
      }
      await sql.query("commit");
    } catch (error) {
      await sql.query("rollback");
      throw error;
    }
  });
  const failure = await delivery;
  if (failure) throw failure;
}
