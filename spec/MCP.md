# MCP façade

**Status:** implemented as a local stdio server (`scripts/mcp-server.mjs`). Remote HTTP
with OAuth is not implemented.
**Related:** `spec/AI-agents-architecture.md` §7, ADR-068, ADR-254.

The server introduces itself as `serverInfo.name = "remuka"` and `title = "Remuka"`.
Environment variables keep the `REMO_*` prefix. Choose one credential per process.

## Room grant

A room manager can issue a temporary grant for an external session. Give the local
MCP client `REMO_API_URL` and `REMO_ROOM_TOKEN`. The server derives the room
from the grant for every call. The default lifetime is one hour and the maximum
is 24 hours. Revocation and the issuer's current rights apply to every request.

| Tool | Arguments and result |
|---|---|
| `append_objects` | `{idempotencyKey, objects, connectors?}` → mapping of local object IDs to new room IDs. Up to 200 objects and 200 connectors in one atomic package. |
| `read_objects` | `{cursor?, limit?}` → `{objects, nextCursor}`. Default page size 100, maximum 200. Requires the read-and-add mode. |

Each object has a local `id`, a `type` (`frame`, `sticky_note`, `text`, or
`shape`), and coordinates `x` and `y`. Optional fields are `width`, `height`,
`title`, `content`, and `parentId`. Each connector names local `from` and `to`
objects. Use a frame from the same package as a parent. Use the same idempotency
key for retries of that package. Supply a new key for each new package.

The room API resolves the grant for `POST /external-agent/append` and
`GET /external-agent/objects`. The read permission covers room objects and their
text. Both modes allow creating objects and links within the new package.

## Agent key

An external agent can prepare and follow **deterministic bulk work**. It cannot read
room text, run SQL, call arbitrary URLs or act outside a change set.

| Tool | What it does |
|---|---|
| `list_boards` | Rooms the agent's owner can open in the agent's organisation, with `agentsEnabled` |
| `list_skills` | Published skills |
| `create_cards_change_set` | Queue a job: selection → cards; `preview` returns an estimate and a draft |
| `create_connector_change_set` | Queue a job: join two objects with a connector (`straight`/`elbow`/`curved`) |
| `set_connector_change_set` | Change a connector's routing or replace its rigid waypoints |
| `execute_change_set` | Execute a draft |
| `get_change_set` | Status, progress, result, error |
| `cancel_change_set` | Cancel a queued or running job |
| `resume_change_set` | Resume a failed/cancelled job from the processed sources |

Selection ids come from the caller (for example, a person tells the agent which objects
to use). There is deliberately no "read the whole room" tool: content access still
requires a task the server authorises.

## Configuration

Create an agent in the organisation panel, issue a key, and point the MCP client at the
script:

```json
{
  "mcpServers": {
    "remo": {
      "command": "node",
      "args": ["/srv/remo/scripts/mcp-server.mjs"],
      "env": {
        "REMO_API_URL": "https://boards.example.com/api",
        "REMO_AGENT_TOKEN": "remo_agent_…"
      }
    }
  }
}
```

- `REMO_API_URL` is the base the browser uses (`/api` through nginx), without a
  trailing slash.
- `REMO_AGENT_TOKEN` is the secret shown once when the key is created. It is not a
  session cookie and cannot read rooms.
- The agent must be active, its owner must have an active seat, the organisation must
  allow agents and the room must allow them.

Local invocation for a smoke test:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
| REMO_API_URL=http://localhost:1234 REMO_AGENT_TOKEN=… node scripts/mcp-server.mjs
```

## Security model

- Bearer token identifies one agent and its owner; every call runs `agentEffective()`
  against the owner's current access, the room switch and the organisation policy.
- The token can only see its own change sets.
- A change set is an explicit package with an estimate and a budget; execution is
  chunked and re-checks permissions before writing.
- No token passthrough to the model provider: the server holds provider keys and never
  returns them.
- The MCP process is a façade; it has no database credentials.

## Limitations of agent key mode

- stdio only; no remote MCP/OAuth/SSE. A remote server needs audience-bound tokens,
  per-tool scopes and rate limits (OWASP MCP guidance).
- Change sets support card creation and connector operations.
- No approval UI; preview + execute is the approval step for now.
- No room content reads. An external agent that needs to choose objects needs their ids
  from the human or another authorised source.
