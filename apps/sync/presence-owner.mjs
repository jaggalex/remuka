/**
 * Which socket an awareness entry leaves with (ADR-380).
 *
 * y-websocket removes the entries of a socket that closes, but it writes down only the ones
 * it sees for the first time. A tab that reconnects keeps its client id, and its entry is then
 * an update of a known one: nobody owned it, and a person who had left or lost access stayed
 * in the list for another 30 seconds. An entry belongs to the last socket that renewed it, and
 * to that one alone: the late close of a dead connection must not take a live person away.
 */
const watched = new WeakSet();

/** Call after y-websocket has the socket; once per document is enough. */
export function trackPresenceOwners(doc) {
  if (watched.has(doc)) return;
  watched.add(doc);
  doc.awareness.on("update", ({ added, updated }, origin) => {
    const own = doc.conns.get(origin);
    if (!own) return;
    for (const id of [...added, ...updated]) {
      // y-websocket has already given a new entry to this socket, but not taken it from others.
      if (own.has(id) && !added.includes(id)) continue;
      for (const ids of doc.conns.values()) ids.delete(id);
      own.add(id);
    }
  });
}
