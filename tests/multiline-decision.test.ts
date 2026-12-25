import { describe, it, expect } from "vitest";
import { decodeDecision } from "../src/fire-test.js";

describe("decodeDecision with JSON over several lines", () => {
  it("reads a pretty-printed deny", () => {
    const out = JSON.stringify(
      { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no network" } },
      null,
      2,
    );
    expect(decodeDecision(0, `${out}\n`, "")).toEqual({ decision: "deny", reason: "no network" });
  });
});
