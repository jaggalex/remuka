import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Widget } from "@remo/model";
import { forgetNames, NameLoader, namesToAsk, rememberedNames } from "./originalNames";

const picture = (fileId: string, patch: Partial<Widget> = {}) => ({ id: fileId, type: "image", fileId, ...patch }) as Widget;
const pictures = (n: number) => Array.from({ length: n }, (_, i) => picture(`f${i}`));
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const named = () => new Response(null, { headers: { "Content-Disposition": "attachment; filename=\"image\"; filename*=UTF-8''a.png" } });

let asked: string[] = [];
let answer: (signal: AbortSignal) => Promise<Response>;
beforeEach(() => {
  forgetNames("");
  asked = [];
  answer = async () => named();
  vi.stubGlobal("fetch", (url: string, init: { signal: AbortSignal }) => {
    asked.push(url);
    return answer(init.signal);
  });
});

describe("the file names of a list (ADR-375, D1)", () => {
  it("asks once per picture for the life of the tab, and only for pictures without words", async () => {
    const list = [...pictures(3), picture("named", { name: "Схема" }), picture("f0")];
    const first = new NameLoader("room", () => {});
    first.add(namesToAsk(list, "room"));
    await settle();
    expect(asked).toHaveLength(3);
    first.stop();
    expect(namesToAsk(list, "room")).toEqual([]);
    expect(namesToAsk([...list, picture("new")], "room")).toEqual(["new"]);
    expect(rememberedNames("room", true).get("f1")).toBe("a.png");
  });

  it("keeps four requests in flight at most and stops with the list", async () => {
    let open = 0;
    let most = 0;
    answer = (signal) => new Promise((resolve, reject) => {
      most = Math.max(most, ++open);
      const timer = setTimeout(() => { open -= 1; resolve(named()); }, 1);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); });
    });
    const loader = new NameLoader("room", () => {});
    loader.add(namesToAsk(pictures(20), "room"));
    await vi.waitFor(() => expect(rememberedNames("room", true).size).toBeGreaterThan(4), { interval: 1 });
    loader.stop();
    const sent = asked.length;
    await settle();
    expect(asked).toHaveLength(sent);
    expect(sent).toBeLessThan(20);
    expect(most).toBe(4);
    // What was cut off is asked when the list opens again; what was answered is not.
    expect(namesToAsk(pictures(20), "room")).toHaveLength(20 - rememberedNames("room", true).size);
  });

  it("does not repeat a refusal, and waits before repeating a failure", async () => {
    for (const [status, later] of [[404, 0], [403, 0], [503, 2]] as const) {
      forgetNames("");
      answer = async () => new Response(null, { status });
      const loader = new NameLoader("room", () => {});
      loader.add(namesToAsk(pictures(2), "room"));
      await settle();
      loader.add(["f0", "f1"]);
      await settle();
      expect(namesToAsk(pictures(2), "room"), String(status)).toEqual([]);
      expect(namesToAsk(pictures(2), "room", Date.now() + 61_000), String(status)).toHaveLength(later);
    }
    expect(asked).toHaveLength(6);
  });

  it("shows nothing without the right or in another room, and drops a late answer", async () => {
    const loader = new NameLoader("room", () => {});
    loader.add(["f0"]);
    await settle();
    expect(rememberedNames("room", true).size).toBe(1);
    expect(rememberedNames("room", false).size).toBe(0);
    expect(rememberedNames("other", true).size).toBe(0);
    expect(namesToAsk([picture("f0")], "other")).toEqual(["f0"]);

    loader.add(["f1"]);
    forgetNames("");
    await settle();
    expect(rememberedNames("room", true).size).toBe(0);
    expect(rememberedNames("", true).size).toBe(0);
  });
});
