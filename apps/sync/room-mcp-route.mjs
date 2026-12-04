import { fail } from "./iam-http.mjs";
import { remoteRoomPrincipal, remoteRoomTool } from "./external-agent-api.mjs";
import { handleRoomMcpHttp } from "./room-mcp-http.mjs";
import { boardForResource, roomMcpOrigin } from "./room-mcp-oauth-state.mjs";
import { handleRoomMcpOAuth } from "./room-mcp-oauth.mjs";

/** The resource URL selects one room. Authentication independently binds the grant to it. */
export async function handleRoomMcpRoute({ request, response, url, store, fileStore }) {
  if (await handleRoomMcpOAuth({ request, response, url, store })) return true;
  const match = /^\/room-mcp\/([^/]+)$/.exec(url.pathname);
  if (!match) return false;
  const origin = roomMcpOrigin();
  if (!origin || !store.findExternalAgentGrant) {
    fail(response, 503, "ROOM_MCP_UNAVAILABLE", "room MCP requires a configured public origin and database");
    return true;
  }
  const boardId = boardForResource(`${origin}/api${url.pathname}`, origin);
  if (!boardId) {
    fail(response, 400, "BAD_INPUT", "invalid room URL");
    return true;
  }
  await handleRoomMcpHttp({
    request, response, publicOrigin: origin,
    resourceMetadataUrl: `${origin}/api/room-mcp-oauth/resource/${encodeURIComponent(boardId)}`,
    authenticate: () => remoteRoomPrincipal(store, request, boardId),
    callTool: (principal, name, args) => remoteRoomTool(store, principal, name, args, fileStore),
  });
  return true;
}
