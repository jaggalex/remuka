import { describe, expect, it } from "vitest";
import { publishedVoteText } from "./voteModel";

describe("published vote card (ADR-146)", () => {
  it("is plain lines, not markup", () => {
    const text = publishedVoteText({
      title: "Voting results",
      rows: [
        { place: 1, label: "US-01: Risks", votes: 3 },
        { place: 1, label: "US-02: Debt", votes: 3 },
        { place: 3, label: "Scope", votes: 0 },
      ],
      meta: "Voted: 5 people",
    });
    expect(text).not.toMatch(/<[a-z/]/i);
    expect(text.split("\n")).toEqual([
      "Voting results",
      "1. US-01: Risks — 3",
      "1. US-02: Debt — 3",
      "3. Scope — 0",
      "Voted: 5 people",
    ]);
  });
});
