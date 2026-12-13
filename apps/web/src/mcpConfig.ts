// Each stdio server carries exactly one room grant. The first connection owns the task.
export function clientConfig(secret: string, sources: string[] = []) {
  const mcpServers = Object.fromEntries(
    [secret, ...sources].map((token, index) => [
      index === 0 ? "remuka" : "remuka_source_" + index,
      {
        command: "node",
        args: ["/path/to/remuka/scripts/mcp-server.mjs"],
        env: {
          REMO_API_URL: new URL("/api", window.location.origin).href,
          REMO_ROOM_TOKEN: token,
        },
      },
    ]),
  );
  return JSON.stringify({ mcpServers }, null, 2);
}
