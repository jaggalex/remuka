export const externalAgentMethods = {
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

  async createExternalAgentGrant({ orgId, boardId, issuerId, hash, mode, minutes }) {
    const { rows } = await this.pool.query(
      `insert into external_agent_grants (org_id, board_id, issuer_id, token_hash, mode, expires_at)
       values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))
       returning id, mode, expires_at, revoked_at`,
      [orgId, boardId, issuerId, hash, mode, minutes],
    );
    return rows[0];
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
