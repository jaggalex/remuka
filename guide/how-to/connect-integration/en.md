## When you need it

Connect an external AI session to one room or set up an integration that can work with rooms and receive change events.

## Connect an external agent to one room

1. In the room header, click **Invite**, then **External agent**. You can also use **Find an action**. The room’s organisation needs a plan with integrations. Approval requires a room manager with edit access.
2. Click **Copy MCP URL**. In the desktop app that runs Codex, open **Settings → MCP servers → Add server**. Name the server, choose **Streamable HTTP**, paste the URL and save. If asked, select **Restart**, then **Authenticate**. [Connect Codex to an MCP server](https://learn.chatgpt.com/docs/extend/mcp)
3. If you manage the room, sign in to Remuka, confirm the room and client, set the duration and approve collaboration. The default duration is one hour and the maximum is one day. If another person manages the room, copy the approval link and send it to them from the request page. They sign in on their own device and approve the request. You can leave the client’s original browser page open while signed out. After approval, that page returns to the MCP client.
4. Ask the agent to build a map from the brief and inspect it with `render_view`. It can request a particular frame for a closer look. To connect two new objects, include both endpoints in one `append_objects` call. To connect a new risk to an existing feature, draw the line on the canvas as a room editor.
5. The agent reads saved IDs and revisions with `read_objects`, corrects its own objects in place with `update_objects` and renders again. Concurrent edits cause a revision conflict. Objects created by colleagues or other grants remain available for inspection.
6. When the session is finished, revoke the grant in the External agent dialog.

Earlier grants retain their original scope until revoked or expired. Approve a new connection to render the room and correct objects added through that grant.

### Use the local fallback with Node.js

In **External agent**, expand **Local setup with Node.js** and create access. Copy the configuration and keep it private. The machine running the MCP client needs Node.js and a Remuka checkout containing the MCP script. Replace the path in `args` with the absolute path to the script. Keep the address of your server with `/api` at the end. A new grant exposes four tools — `read_objects`, `append_objects`, `render_view`, `update_objects`.

```json
{
  "mcpServers": {
    "remuka": {
      "command": "node",
      "args": ["/absolute/path/to/remuka/scripts/mcp-server.mjs"],
      "env": {
        "REMO_API_URL": "https://boards.example.com/api",
        "REMO_ROOM_TOKEN": "<secret from the room menu>"
      }
    }
  }
}
```

### Use the local fallback on a test stand

Issue the grant in a room on the stand. On the computer running Codex, use the MCP script from the same revision as the stand. Keep the HTTPS URL ending in `/api` and the room token from the issued configuration. If the stand requires HTTP Basic, add `REMO_STAGE_HTTP_AUTH` to the same `env` block with the tester’s edge credentials in `username:password` format. Your Remuka account has its own sign-in. Keep both secrets in the client's private configuration.

### Configure the local fallback in Codex

Use TOML in your private `~/.codex/config.toml`. Copy the address and secret from the room configuration.

```toml
[mcp_servers.remuka]
command = "node"
args = ["/absolute/path/to/remuka/scripts/mcp-server.mjs"]

[mcp_servers.remuka.env]
REMO_API_URL = "https://boards.example.com/api"
REMO_ROOM_TOKEN = "<room grant>"
```

Run `codex mcp list` to check the entry and open a new session. If the client cannot find Node.js, use its absolute path in `command`. [Configure MCP in Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

In an interactive session, approve tool calls when prompted. For an unattended test in a dedicated room you can preapprove the four tools.

```toml
[mcp_servers.remuka.tools.read_objects]
approval_mode = "approve"

[mcp_servers.remuka.tools.append_objects]
approval_mode = "approve"

[mcp_servers.remuka.tools.render_view]
approval_mode = "approve"

[mcp_servers.remuka.tools.update_objects]
approval_mode = "approve"
```

### Give the agent the skill

The remote MCP server sends the skill’s guidance when the client connects. For clients without support for server instructions, or to invoke the skill explicitly in a session, download it from the External agent dialog or save the [skill file](/guide/assets/remuka-mcp.SKILL.md) as `SKILL.md` in a folder named `remuka-mcp`. Add the folder through your client’s skills menu or attach the file to the session. Supply the product materials separately. With the local fallback, keep the secret in the MCP configuration.

In a Codex working repository, save the file as `.agents/skills/remuka-mcp/SKILL.md` and invoke it with `$remuka-mcp`. [Build skills in Codex](https://learn.chatgpt.com/docs/build-skills)

### Example prompts

**Seed an empty board**

> Use the remuka-mcp skill and the attached brief. On the connected board, create a frame for each product stream and place its features on sticky notes. Mark confirmed teams and leave unknown owners open. Give Guest invitation its own canvas with the problem, hypothesis, main open question and a proposed next assignment. After writing, list the frames you created.

**Continue existing work**

> Read the Access stream on the connected board. A colleague added a note about an expired guest link. Check whether it already has a canvas. If one is missing, add a separate frame next to the note with the original observation, one question for the team and a completion criterion for the next step. Preserve your colleagues' work on the canvas.

**Review and repair a feature map**

> Inspect the room overview and zoom in on crowded frames. Correct overlaps in your own cards in place. Preserve colleagues’ work, render again and name the cards you changed.

Give the agent the source material, a specific area or topic on the board, and an outcome you can verify on the canvas.

## Before setting up an integration token and webhook

- You are an organisation administrator: only an administrator can issue a token and configure a webhook.
- Your account has edit permission in the room the integration will work with.
- The endpoint is reachable over HTTPS, even on the internal network. `REMO_WEBHOOK_ALLOW_PRIVATE=1` allows an internal address but does not waive HTTPS.

## Steps: a token

1. Issue a token:

```bash
curl -X POST https://boards.example.com/api/orgs/$ORG/integration-tokens \
  -H "Content-Type: application/json" --cookie "$SESSION" \
  -d '{"label":"ci","scopes":["board.read","board.edit"],"expiresInDays":90}'
```

2. Copy `secret` from the response: it is shown once.
3. Result: `201` and a `token` object with `scopes`, `expiresAt`, `id`.

## Steps: the first command

1. Create a sticky note:

```bash
curl -X POST https://boards.example.com/api/boards/$BOARD/commands \
  -H "Authorization: Bearer remo_it_…" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: first-note-1" \
  -d '{"command":"board.item.create","input":{"type":"sticky_note","x":0,"y":0}}'
```

2. Repeat the request with the same `Idempotency-Key`. Result: no second object is created, and the response contains `replayed: true`.
3. Result of the first request: `200`, with the object `id` in `result`.

## Steps: a webhook

1. Configure the endpoint:

```bash
curl -X PUT https://boards.example.com/api/orgs/$ORG/webhook \
  -H "Content-Type: application/json" --cookie "$SESSION" \
  -d '{"url":"https://example.com/hooks/remo"}'
```

2. Copy `secret` (`whsec_…`): it is shown once.
3. Result: `201`, with `webhook.enabled: true` in the response.

## Checking the signature

Verify the signature over the **raw body** of the request, before parsing JSON:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, rawBody, header, now = Date.now()) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (!parts.v1 || !/^[0-9a-f]+$/i.test(parts.v1) || parts.v1.length % 2) return false;
  const timestamp = Number(parts.t);
  const given = Buffer.from(parts.v1, "hex");
  const expected = Buffer.from(
    createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"),
    "hex",
  );
  if (!Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > 300) return false;
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

## Check

- The event reaches the endpoint within a few seconds after the command.
- The signature matches the body you received.
- A repeated command with the same key does not create a second object.

## Common mistakes

| Symptom | Cause |
|---|---|
| `401 INTEGRATION_TOKEN_EXPIRED` | the token has expired — issue a new one |
| `403 SCOPE_REQUIRED` | the token has no required scope |
| `404 RESOURCE_NOT_AVAILABLE` | the token owner cannot see the room |
| The event did not arrive | the endpoint is not configured or does not answer `2xx` |

## Where to go next

[Event reference](/guide/reference/events) — envelope, types and retries.
