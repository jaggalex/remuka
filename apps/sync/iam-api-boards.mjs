/**
 * Board routes: access, claim, sharing, the link, the password, trash, restore, copy.
 */
import { hashPassword, hashToken, isLinkOnly, newToken, normalizeEmail, verifyPassword } from "./iam.mjs";
import { clearFailures, reserveAttempt } from "./attempts.mjs";
import {
  featureLimit,
  planFeatureResponse,
  planLimitResponse,
  roomLimit,
  seatLimit,
} from "./billing-guard.mjs";
import { hashQueue } from "./hash-queue.mjs";
import { validateAddress } from "./room-address.mjs";
import { ROOM_TITLE_MAX, nameProblem } from "./iam-api-versions.mjs";
import { emitMetric } from "./metrics-events.mjs";
import {
  accessForBoard,
  boardIdFor,
  fail,
  json,
  linkUnlockCookie,
  linkUnlockToken,
  publicLinkView,
  readBody,
} from "./iam-http.mjs";

/** One emoji for a board tile; empty clears it. Images are a later ADR. */
function normalizeIcon(value) {
  const icon = String(value ?? "").trim();
  if (Array.from(icon).length > 16) return { code: "ICON_TOO_LONG" };
  if (/[\u0000-\u001f\u007f]/.test(icon)) return { code: "BAD_ICON" };
  return { icon };
}


/**
 * The password step of a public link. One implementation for the board id route and the
 * public address route: a second copy is how one of them ends up accepting an expired
 * link (ADR-336).
 */
export async function unlockBoardLink({ request, response, store, boardId, ip }) {
  const body = await readBody(request);
  if (body === null) return fail(response, 400, "BAD_REQUEST", "invalid JSON"), true;
  const link = await store.getBoardLink(boardId);
  if (!link?.enabled || !link.has_password) {
    return fail(response, 409, "LINK_NOT_PROTECTED", "this link has no password"), true;
  }
  if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) {
    return fail(response, 410, "LINK_EXPIRED", "this link has expired"), true;
  }
  // Behind the shipped proxies the socket peer is the proxy; `ip` is the client
  // address when the operator trusts forwarded headers (REMO_TRUST_PROXY).
  const key = `link:${ip ?? "unknown"}:${boardId}`;
  // Reserved before scrypt: parallel guesses must not all read the same count.
  if (!reserveAttempt(key)) {
    return fail(response, 429, "RATE_LIMITED", "too many attempts; try again later"), true;
  }
  let ok;
  try {
    ok = await hashQueue.withSlot(() =>
      verifyPassword(String(body.password ?? ""), link.password_hash),
    );
  } catch (error) {
    if (error?.code === "HASH_BUSY") {
      return fail(response, 503, "SERVER_BUSY", "the server is busy; try again"), true;
    }
    throw error;
  }
  if (!ok) return fail(response, 403, "WRONG_PASSWORD", "wrong password"), true;
  clearFailures(key);
  const token = newToken(24);
  await store.createLinkUnlock({
    tokenHash: hashToken(token),
    boardId,
    passwordVersion: link.password_version,
    expiresAt: new Date(Date.now() + 12 * 60 * 60_000),
  });
  json(
    response,
    200,
    { ok: true },
    { "Set-Cookie": linkUnlockCookie(token, process.env.NODE_ENV === "production") },
  );
  return true;
}

/**
 * Claiming an unowned room. Shared by the board id route and the public address route, so
 * a legacy room can be claimed from the link even after the id left the browser address
 * (ADR-174, ADR-336).
 */
export async function claimUnclaimedBoard({
  request,
  response,
  store,
  board,
  boardId,
  audit,
  onAclChanged,
  requireUser,
}) {
  const me = requireUser();
  if (!me) return true;
  if (board.owner_id) {
    return fail(response, 409, "ALREADY_CLAIMED", "this board has an owner"), true;
  }
  const body = await readBody(request);
  const orgs = await store.listOrgsForUser(me.id);
  const orgId = orgs[0]?.id;
  if (!orgId) return fail(response, 409, "ORG_REQUIRED", "create an organisation first"), true;
  const teams = await store.listTeams(orgId);
  const teamId = teams[0]?.id ?? null;
  if (!teamId) return fail(response, 409, "TEAM_REQUIRED", "create a team first"), true;

  const claimed = await store.claimBoard({
    boardId,
    userId: me.id,
    orgId,
    teamId,
    tokenHash: body?.token ? hashToken(body.token) : null,
  });
  if (!claimed) {
    return fail(response, 403, "CLAIM_REJECTED", "claim token is wrong"), true;
  }
  await store.addTeamMember({ teamId, userId: me.id, role: "admin" });
  await audit({
    actorId: me.id,
    orgId,
    boardId,
    action: "board.claim",
    subject: claimed.title,
    after: { ownerId: me.id },
  });
  await onAclChanged?.(boardId);
  json(response, 200, { board: claimed });
  return true;
}

export async function handleBoardRoutes(ctx) {
  const { request, response, url, store, method, parts, user, audit, ip, requireUser, onAclChanged } = ctx;

  if (parts[0] === "boards" && parts[1]) {
    const boardId = parts[1];
    const me = user;
    const board = await store.getIamBoard(boardId);
    if (!board) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;

    // A board without an owner is closed (ADR-174). Claiming is the only way back:
    // the claim token, or the absence of one on a board that never set it, is the
    // credential. It also clears the archive flag the migration set.
    const unclaimed = !board.owner_id;

    if (parts[2] === "claim" && method === "POST") {
      return claimUnclaimedBoard({
        request,
        response,
        store,
        board,
        boardId,
        audit,
        onAclChanged,
        requireUser,
      });
    }

    // An unclaimed room is closed (ADR-174). The access route may still describe it,
    // with no capabilities, so the banner can offer a claim; everything else is refused.
    if (unclaimed) {
      if (parts[2] === "access" && method === "GET") {
        json(response, 200, {
          access: {
            allowed: false,
            role: null,
            capabilities: [],
            sources: [],
            reason: "UNCLAIMED",
          },
          board: { id: board.id, title: board.title, claimed: false },
        });
        return true;
      }
      return fail(response, 403, "UNCLAIMED", "this room has no owner"), true;
    }

    const resolved = await accessForBoard({
      store,
      boardId,
      userId: me?.id ?? null,
      unlockToken: linkUnlockToken(request),
    });
    const access = resolved?.access ?? {
      allowed: false,
      role: null,
      capabilities: [],
      sources: [],
      reason: "NOT_FOUND",
    };

    if (parts[2] === "access" && method === "GET") {
      // A suspended organisation says so: the person needs the reason, not a generic
      // "not found", while the room's title and contents stay hidden (ADR-259 §4).
      if (resolved?.access?.reason === "ORG_SUSPENDED") {
        return fail(
          response,
          403,
          "ORG_SUSPENDED",
          "this organisation is suspended; the administrator can export its rooms",
        ), true;
      }
      // A password-protected link says only that a password is required: no title, no
      // owner, nothing to help an uninvited visitor (ADR-069, B3).
      if (resolved?.passwordRequired) {
        return fail(response, 401, "PASSWORD_REQUIRED", "this link needs a password"), true;
      }
      if (resolved?.linkInactive) {
        return fail(response, 404, "LINK_INACTIVE", "this link is not active"), true;
      }
      // A public link is a valid viewer without a session, so the 401 is only for the
      // case where there is neither.
      if (!access.allowed) {
        const me2 = requireUser();
        if (!me2) return true;
        // A signed-in stranger learns nothing about a board they cannot open: no title,
        // no organisation, no visibility.
        return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      }
      const member = me && board.team_id && !access.sources.every(source => source === "link")
        ? await store.getOrgMembership(board.org_id, me.id) : null;
      const team = member?.state === "active" && member.relation === "member"
        ? await store.getTeam(board.org_id, board.team_id) : null;
      // This describes the menu; the export route enforces the entitlement again.
      // An unavailable billing read must not prevent opening an authorised room.
      const pdfExportAvailable = access.capabilities.includes("board.export")
        ? await featureLimit(store, board.org_id, "export.pdf").then(limit => !limit).catch(() => undefined)
        : undefined;
      json(response, 200, {
        access: { ...access, pdfExportAvailable, principalId: me?.id ?? null },
        board: {
          ...(team ? { team: { id: team.id, name: team.name } } : {}),
          id: board.id,
          title: board.title,
          slug: board.slug ?? null,
          icon: board.icon ?? "",
          coverUpdatedAt: board.cover_source_at ?? null,
          claimed: true,
          orgId: board.org_id,
          visibility: board.visibility,
          // The room settings and the origin label for a room created from a version
          // (ADR-333). The label is plain text and survives deletion of the version.
          versionsEnabled: Boolean(board.versions_enabled),
          versionOrigin: board.version_origin ?? null,
        },
      });
      return true;
    }

    if (parts[2] === "cover" && parts.length === 3 && method === "GET") {
      response.setHeader("Cache-Control", "private, no-store");
      if (!access.allowed || !access.capabilities.includes("board.read")) {
        return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      }
      const bytes = await store.roomCover(boardId);
      if (!bytes) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      response.writeHead(200, { "Content-Type": "image/webp", "Content-Length": bytes.length });
      response.end(bytes);
      return true;
    }

    if (parts[2] === "icon" && method === "PATCH") {
      if (!access.allowed || !access.capabilities.includes("board.edit")) {
        return fail(response, 403, "FORBIDDEN", "you cannot change this board"), true;
      }
      const body = await readBody(request);
      const normalized = normalizeIcon(body?.icon);
      if (normalized.code) {
        return fail(
          response,
          422,
          normalized.code,
          normalized.code === "ICON_TOO_LONG"
            ? "an icon is one short emoji"
            : "the icon contains control characters",
        ), true;
      }
      const updated = await store.setBoardIcon(boardId, normalized.icon);
      if (!updated) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      await audit({
        actorId: me?.id ?? null,
        orgId: board.org_id,
        boardId,
        action: "board.icon",
        subject: normalized.icon,
      });
      json(response, 200, { board: updated });
      return true;
    }

    // People a card can be assigned to. A signed-in reader may see names, not emails;
    // a link visitor has no identity to assign and gets the normal 401 (ADR-106). An account
    // that only the link lets in is the same guest and learns no names (ADR-362).
    if (parts[2] === "people" && method === "GET") {
      const me2 = requireUser();
      if (!me2) return true;
      if (!access.allowed || isLinkOnly(access)) {
        return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      }
      json(response, 200, { people: await store.listBoardPeople(boardId) });
      return true;
    }

    if (parts[2] === "grants") {
      const me2 = requireUser();
      if (!me2) return true;
      const allowed = access.capabilities.includes("board.share");
      if (!allowed) {
        return fail(response, 403, "FORBIDDEN", "you cannot change sharing on this board"), true;
      }

      if (method === "GET") {
        json(response, 200, { grants: await store.listGrants(boardId), aclVersion: access.aclVersion });
        return true;
      }

      if (method === "POST") {
        const body = await readBody(request);
        const role = String(body?.role ?? "viewer");
        const subjectType = String(body?.subjectType ?? "user");
        if (!["viewer", "commenter", "editor", "coowner"].includes(role)) {
          return fail(response, 422, "BAD_ROLE", "unknown role"), true;
        }
        if (!["user", "team", "org"].includes(subjectType)) {
          return fail(response, 422, "BAD_SUBJECT", "unknown subject type"), true;
        }
        // ADR-061, ADR-161: a role for a whole team or organisation is a management decision.
        if (subjectType !== "user" && !access.capabilities.includes("board.manage")) {
          return fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can change a team or organisation role"), true;
        }
        let subjectId = body?.subjectId ? String(body.subjectId) : null;
        if (!subjectId && subjectType === "user" && body?.email) {
          const target = await store.findUserByEmail(normalizeEmail(body.email));
          if (!target) {
            return fail(response, 404, "USER_NOT_FOUND", "no account with that email"), true;
          }
          subjectId = target.id;
        }
        if (!subjectId) {
          return fail(response, 422, "SUBJECT_REQUIRED", "subjectId or email is required"), true;
        }
        const existing = (await store.listGrants(boardId)).find(
          (grant) => grant.subject_type === subjectType && grant.subject_id === subjectId,
        );
        // Co-owner is a management role: creating one, promoting to it, or demoting a
        // co-owner is not a sharing action, whoever the subject is (ADR-061).
        const touchesCoowner = role === "coowner" || existing?.role === "coowner";
        if (touchesCoowner && !access.capabilities.includes("board.manage")) {
          return fail(
            response,
            403,
            "FORBIDDEN",
            "only the owner or a co-owner can grant or change a co-owner",
          ), true;
        }
        if (role === "coowner" && subjectType === "user") {
          const seat = await store.getOrgMembership(board.org_id, subjectId);
          if (seat?.relation === "guest") {
            return fail(response, 422, "BAD_ROLE", "guests cannot be co-owners"), true;
          }
        }
        // The commenter and co-owner roles are part of the paid plan (§2.2); the rights
        // check above comes first, so a stranger learns nothing about the plan.
        if (role === "commenter" || role === "coowner") {
          const featureProblem = await featureLimit(store, board.org_id, "roles.advanced");
          if (featureProblem) return planFeatureResponse(response, featureProblem), true;
        }
        // An editor grant is a seat for a guest (§2.3), so promoting one is the same
        // limit as inviting them; a grant that is already editor+ is already counted.
        if (role === "editor" && subjectType === "user") {
          const seat = await store.getOrgMembership(board.org_id, subjectId);
          const wasSeat =
            (existing?.role === "editor" || existing?.role === "coowner") &&
            (!existing?.expires_at || new Date(existing.expires_at).getTime() > Date.now());
          if (seat?.relation === "guest" && !wasSeat) {
            const seatProblem = await seatLimit(store, board.org_id);
            if (seatProblem) return planLimitResponse(response, seatProblem), true;
          }
        }
        const result = await store.putGrant({
          boardId,
          subjectType,
          subjectId,
          role,
          grantedBy: me2.id,
        });
        await audit({
          actorId: me2.id,
          orgId: board.org_id,
          boardId,
          action: "grant.put",
          subject: `${subjectType}:${subjectId}`,
          after: { role },
        });
        if (existing && existing.role !== role) {
          emitMetric({
            name: "role.changed",
            orgId: board.org_id,
            actorId: me2.id,
            boardId,
            props: { from: existing.role, to: role, subjectType },
          });
        } else if (!existing) {
          emitMetric({
            name: "share.invited",
            orgId: board.org_id,
            actorId: me2.id,
            boardId,
            props: { role, subjectType },
          });
        }
        await onAclChanged?.(boardId);
        json(response, 200, result);
        return true;
      }

      if (method === "DELETE" && parts[3] && parts[4]) {
        const subjectType = parts[3];
        if (!["user", "team", "org"].includes(subjectType)) {
          return fail(response, 422, "BAD_SUBJECT", "unknown subject type"), true;
        }
        if (subjectType !== "user" && !access.capabilities.includes("board.manage")) {
          return fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can change a team or organisation role"), true;
        }
        const subjectId = parts[4];
        const existing = (await store.listGrants(boardId)).find(
          (grant) => grant.subject_type === subjectType && grant.subject_id === subjectId,
        );
        // Removing a co-owner demotes a manager, so it needs the same grant as adding one.
        if (existing?.role === "coowner" && !access.capabilities.includes("board.manage")) {
          return fail(
            response,
            403,
            "FORBIDDEN",
            "only the owner or a co-owner can change a co-owner",
          ), true;
        }
        const result = await store.deleteGrant({
          boardId,
          subjectType,
          subjectId,
        });
        await audit({
          actorId: me2.id,
          orgId: board.org_id,
          boardId,
          action: "grant.delete",
          subject: `${subjectType}:${subjectId}`,
        });
        await onAclChanged?.(boardId);
        // The caller needs to know access may survive through another source (AC-28).
        const after = await store.accessFacts(boardId, null);
        json(response, 200, { ...result, boardAclVersion: after?.board.aclVersion ?? null });
        return true;
      }
    }

    if (parts[2] === "address" && method === "PUT") {
      const me2 = requireUser();
      if (!me2) return true;
      if (!access.capabilities.includes("board.manage")) {
        return fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can change the address"), true;
      }
      const body = await readBody(request);
      if (body === null) return fail(response, 400, "BAD_REQUEST", "invalid JSON"), true;
      const checked = validateAddress(body.slug);
      if (!checked.ok) {
        return fail(response, 422, checked.code, "this address is not valid"), true;
      }
      const result = await store.changeBoardAddress({ boardId, slug: checked.slug });
      if (result.missing) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      if (result.conflict) {
        const suggestions = await store.freeAddressSuggestions(checked.slug);
        json(response, 409, {
          error: "ADDRESS_TAKEN",
          message: "this address is taken",
          suggestions,
        });
        return true;
      }
      if (!result.unchanged) {
        // The address is public metadata; the audit carries both names and no content.
        await audit({
          actorId: me2.id,
          orgId: board.org_id,
          boardId,
          action: "board.addressChanged",
          subject: board.title,
          before: { slug: result.previous },
          after: { slug: result.slug },
        });
      }
      json(response, 200, { address: { slug: result.slug, url: `/r/${result.slug}` } });
      return true;
    }

    if (parts[2] === "link") {
      // Unlocking is the one link action that must work without a session: the person
      // with the URL has no account, and the password is the whole credential.
      if (parts[3] === "unlock" && method === "POST") {
        return unlockBoardLink({ request, response, store, boardId, ip });
      }

      const me2 = requireUser();
      if (!me2) return true;
      if (!access.capabilities.includes("board.manage")) {
        return fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can share a link"), true;
      }
      if (method === "GET") {
        const link = await store.getBoardLink(boardId);
        const actions = (await store.openOperatorActionsForBoard?.(boardId, board.org_id)) ?? [];
        json(response, 200, {
          link: publicLinkView(link, {
            operatorDisabled: actions.some((action) => action.kind === "link_disable"),
          }),
          visibility: board.visibility,
          // The same address until the owner changes it (ADR-069, ADR-336).
          url: board.slug ? `/r/${board.slug}` : null,
        });
        return true;
      }
      if (method === "PUT") {
        const body = await readBody(request);
        if (body === null) return fail(response, 400, "BAD_REQUEST", "invalid JSON"), true;

        if ("password" in body) {
          const value = body.password;
          if (value !== null && (typeof value !== "string" || value.length < 8)) {
            return fail(response, 422, "WEAK_PASSWORD", "the link password needs at least 8 characters"), true;
          }
        }
        let expiresAt;
        if ("expiresAt" in body) {
          expiresAt = body.expiresAt === null ? null : new Date(String(body.expiresAt));
          if (expiresAt && Number.isNaN(expiresAt.getTime())) {
            return fail(response, 422, "BAD_EXPIRY", "enter a valid date and time"), true;
          }
          if (expiresAt && expiresAt.getTime() <= Date.now()) {
            return fail(response, 422, "EXPIRY_IN_PAST", "the expiry must be in the future"), true;
          }
        }

        // Protection is a paid feature (§2.2), but only new protection is: a link that
        // already carries a password or an expiry keeps it after a downgrade (§2.5),
        // and removing one is always allowed.
        const currentLink = await store.getBoardLink(boardId);
        const addsPassword = typeof body.password === "string" && !currentLink?.has_password;
        const addsExpiry = expiresAt && !currentLink?.expires_at;
        if (addsPassword || addsExpiry) {
          const featureProblem = await featureLimit(store, board.org_id, "link.protect");
          if (featureProblem) return planFeatureResponse(response, featureProblem), true;
        }

        let passwordHash;
        if ("password" in body) {
          passwordHash = body.password === null ? null : await hashPassword(body.password);
        }
        if (body.enabled === false) {
          await store.disableBoardLink(boardId);
          await audit({ actorId: me2.id, orgId: board.org_id, boardId, action: "link.disable" });
          emitMetric({
            name: "link.enabled",
            orgId: board.org_id,
            actorId: me2.id,
            boardId,
            props: { state: "off" },
          });
        } else if (body.enabled === true) {
          const enabled = await store.enableBoardLink({
            boardId, role: "viewer", createdBy: me2.id, confirmDraftSharing: body.confirmDraftSharing === true,
            passwordHash, expiresAt,
          });
          if (enabled.blockedBy === "assignment") {
            return fail(response, 409, "ROOM_AGENT_ASSIGNED", "unassign the room agent before turning on the public link"), true;
          }
          if (enabled.blockedBy === "drafts") {
            return fail(response, 409, "CONFIRM_DRAFT_SHARING", "confirm that room drafts can be read through the public link"), true;
          }
          await audit({ actorId: me2.id, orgId: board.org_id, boardId, action: "link.enable" });
          emitMetric({
            name: "link.enabled",
            orgId: board.org_id,
            actorId: me2.id,
            boardId,
            props: { state: "on" },
          });
        }

        const current = await store.getBoardLink(boardId);
        if (!current && ("password" in body || "expiresAt" in body)) {
          return fail(response, 409, "LINK_NOT_CONFIGURED", "turn the link on before adding security"), true;
        }

        if (passwordHash !== undefined) {
          const value = body.password;
          if (body.enabled !== true) await store.setBoardLinkPassword(boardId, passwordHash);
          await audit({
            actorId: me2.id,
            orgId: board.org_id,
            boardId,
            action: value === null ? "link.password_remove" : "link.password_set",
          });
          emitMetric({
            name: "link.security",
            orgId: board.org_id,
            actorId: me2.id,
            boardId,
            props: { password: value !== null },
          });
        }

        if (expiresAt !== undefined) {
          if (body.enabled !== true) await store.setBoardLinkExpiry(boardId, expiresAt);
          await audit({
            actorId: me2.id,
            orgId: board.org_id,
            boardId,
            action: expiresAt ? "link.expiry_set" : "link.expiry_remove",
          });
          emitMetric({
            name: "link.security",
            orgId: board.org_id,
            actorId: me2.id,
            boardId,
            props: { expires: Boolean(expiresAt) },
          });
        }

        await onAclChanged?.(boardId);
        const actions = (await store.openOperatorActionsForBoard?.(boardId, board.org_id)) ?? [];
        json(response, 200, {
          link: publicLinkView(await store.getBoardLink(boardId), {
            operatorDisabled: actions.some((action) => action.kind === "link_disable"),
          }),
          url: board.slug ? `/r/${board.slug}` : null,
        });
        return true;
      }
    }
    if (parts.length === 2 && method === "DELETE") {
      const me2 = requireUser();
      if (!me2) return true;
      if (board.archived_at) {
        return fail(response, 409, "ALREADY_ARCHIVED", "this board is already in the trash"), true;
      }
      if (!access.capabilities.includes("board.delete")) {
        return fail(response, 403, "FORBIDDEN", "only the owner can delete this board"), true;
      }
      const archived = await store.archiveBoard(boardId);
      if (!archived) return fail(response, 409, "NOT_DELETED", "the board changed meanwhile"), true;
      await audit({ actorId: me2.id, orgId: board.org_id, boardId, action: "board.trash" });
      emitMetric({ name: "board.trashed", orgId: board.org_id, actorId: me2.id, boardId });
      await onAclChanged?.(boardId);
      json(response, 200, { board: { id: boardId, archivedAt: new Date().toISOString() } });
      return true;
    }

    if (parts[2] === "restore" && method === "POST") {
      const me2 = requireUser();
      if (!me2) return true;
      if (board.owner_id !== me2.id) {
        return fail(response, 403, "FORBIDDEN", "only the owner can restore this board"), true;
      }
      // A restored room is active again, so it counts against the same ceiling (§2.4).
      const roomProblem = await roomLimit(store, board.org_id);
      if (roomProblem) return planLimitResponse(response, roomProblem), true;
      const restored = await store.restoreBoard(boardId);
      if (!restored) return fail(response, 409, "NOT_ARCHIVED", "this board is not in the trash"), true;
      await audit({ actorId: me2.id, orgId: board.org_id, boardId, action: "board.restore" });
      emitMetric({ name: "board.restored", orgId: board.org_id, actorId: me2.id, boardId });
      await onAclChanged?.(boardId);
      json(response, 200, { board: { id: boardId, archivedAt: null } });
      return true;
    }

    if (parts[2] === "duplicate" && method === "POST") {
      const me2 = requireUser();
      if (!me2) return true;
      if (!access.allowed || !access.capabilities.includes("board.manage")) {
        return fail(response, 403, "FORBIDDEN", "only the owner or a co-owner can copy this board"), true;
      }
      // A copy is a new active room in the same organisation (§2.4).
      const roomProblem = await roomLimit(store, board.org_id);
      if (roomProblem) return planLimitResponse(response, roomProblem), true;
      // The name is in the person's language, so the client sends it (ADR-375). Without one
      // — an integration, an older tab — the copy is named as it always was.
      const body = await readBody(request);
      if (body === null) return fail(response, 400, "BAD_REQUEST", "invalid JSON"), true;
      const named = body?.title !== undefined;
      const problem = named ? nameProblem(body.title, ROOM_TITLE_MAX) : null;
      if (problem) return fail(response, 422, "BAD_INPUT", problem), true;
      const title = named ? String(body.title).trim() : `${board.title || "Untitled"} (copy)`;
      const newId = boardIdFor(title);
      const copy = await store.duplicateBoard({
        sourceId: boardId,
        newId,
        title,
        ownerId: me2.id,
        copyGrants: true,
      });
      if (!copy) return fail(response, 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      await audit({
        actorId: me2.id,
        orgId: board.org_id,
        boardId: newId,
        action: "board.duplicate",
        after: { sourceId: boardId },
      });
      emitMetric({
        name: "board.duplicated",
        orgId: board.org_id,
        actorId: me2.id,
        boardId: newId,
        props: { sourceId: boardId },
      });
      json(response, 200, { board: copy });
      return true;
    }

    if (method === "GET" && parts.length === 2) {
      if (!access.allowed) {
        return fail(response, access.reason === "AUTH_REQUIRED" ? 401 : 404, "RESOURCE_NOT_AVAILABLE", "not found"), true;
      }
      json(response, 200, {
        board: { id: board.id, title: board.title, visibility: board.visibility },
        access,
      });
      return true;
    }
  }

  return false;
}
