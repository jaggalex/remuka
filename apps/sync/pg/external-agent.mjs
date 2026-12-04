export const externalAgentMethods = {
  // Ownership comes from the durable server command log. Board content can be
  // imported or edited by clients and cannot attest who created an object.
  async externalAgentOwnedObjects(boardId, grantId, ids) {
    const { rows } = await this.pool.query(
      `select item.value as id from command_runs r,
              lateral jsonb_each_text(r.result->'ids') item
        where r.board_id = $1 and r.actor_type = 'external_agent' and r.actor_id = $2
          and r.command = 'board.external.append' and item.value = any($3::text[])`,
      [boardId, grantId, ids],
    );
    return new Set(rows.map(({ id }) => id));
  },

  async externalAgentOrg(hash) {
    const { rows } = await this.pool.query("select remo_external_agent_org($1) as org_id", [hash]);
    return rows[0]?.org_id ?? null;
  },

  async findExternalAgentGrant(hash) {
    const { rows } = await this.pool.query(
      `select g.id, g.org_id, g.board_id, g.issuer_id, g.mode, g.expires_at
         from external_agent_grants g
         join users u on u.id = g.issuer_id
        where g.token_hash = $1 and g.revoked_at is null and g.expires_at > now()
          and u.state = 'active'`,
      [hash],
    );
    return rows[0] ?? null;
  },

  async createExternalAgentGrant({ orgId, boardId, issuerId, hash, mode, minutes, oauthRequestHash = null, denied = false }) {
    const { rows } = await this.pool.query(
      `insert into external_agent_grants (org_id, board_id, issuer_id, token_hash, mode, expires_at, oauth_request_hash, revoked_at)
       values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6), $7, case when $8 then now() else null end)
       on conflict (oauth_request_hash) where oauth_request_hash is not null do nothing
       returning id, mode, expires_at, revoked_at`,
      [orgId, boardId, issuerId, hash, mode, minutes, oauthRequestHash, denied],
    );
    if (!rows.length) {
      const error = new Error("this OAuth handoff already has a decision");
      error.code = "ROOM_OAUTH_DECIDED";
      throw error;
    }
    return rows[0];
  },

  async oauthRoomDecision(boardId, requestHash) {
    const { rows } = await this.pool.query(
      `select (revoked_at is null and expires_at > now()) as approved
         from external_agent_grants where board_id = $1 and oauth_request_hash = $2`,
      [boardId, requestHash],
    );
    return rows[0] ?? null;
  },

  async exchangeRoomMcpCode(boardId, pendingHash, tokenHash) {
    const { rows } = await this.pool.query(
      `update external_agent_grants
          set token_hash = $3
        where board_id = $1 and token_hash = $2 and oauth_request_hash is not null
          and created_at > now() - interval '5 minutes'
          and revoked_at is null and expires_at > now()
        returning mode, expires_at`,
      [boardId, pendingHash, tokenHash],
    );
    return rows[0] ?? null;
  },

  async listExternalAgentGrants(boardId) {
    const { rows } = await this.pool.query(
      `select id, mode, expires_at, revoked_at
         from external_agent_grants
        where board_id = $1 and revoked_at is null and expires_at > now()
        order by created_at desc, id desc`,
      [boardId],
    );
    return rows;
  },

  async revokeExternalAgentGrant(boardId, id) {
    const { rowCount } = await this.pool.query(
      `update external_agent_grants set revoked_at = now()
        where board_id = $1 and id::text = $2 and revoked_at is null`,
      [boardId, id],
    );
    return rowCount > 0;
  },

};
