import { notesTextKey } from "@remo/model";
import { describe, expect, it } from "vitest";
import { Y } from "./y.mjs";
import { objectRevision } from "./external-agent-update.mjs";

describe("external agent object revision (ADR-332, ADR-337)", () => {
  it("changes when a slide's notes change", () => {
    const doc = new Y.Doc();
    doc.getMap("widgets").set("w1", {
      id: "w1",
      type: "frame",
      parentId: null,
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    const before = objectRevision(doc, "w1");

    const notes = new Y.Text();
    notes.insert(0, "Speaker notes");
    doc.getMap("texts").set(notesTextKey("w1"), notes);
    const observed = objectRevision(doc, "w1");
    // An agent that did not see the notes must not be able to correct the slide.
    expect(observed).not.toBe(before);

    notes.insert(0, "Updated ");
    expect(objectRevision(doc, "w1")).not.toBe(observed);

    doc.destroy();
  });
});
