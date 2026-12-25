import { describe, it, expect } from "vitest";
import { fireTest } from "../src/fire-test.js";

const hook = (decision: Record<string, unknown>) =>
  `echo '${JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } })}'`;

describe("fireTest reads a PermissionRequest reply", () => {
  it("behavior deny is a deny, with its message as the reason", async () => {
    const r = await fireTest({ command: hook({ behavior: "deny", message: "no" }), event: "PermissionRequest" });
    expect(r).toMatchObject({ ok: true, decision: "deny", reason: "no" });
  });

  it("behavior allow is an allow", async () => {
    const r = await fireTest({ command: hook({ behavior: "allow" }), event: "PermissionRequest" });
    expect(r).toMatchObject({ ok: true, decision: "allow", reason: "" });
  });

  it("a hook that exits without reading a large input still counts as run", async () => {
    const r = await fireTest({ command: hook({ behavior: "allow" }), event: "PermissionRequest", toolInput: { command: "x".repeat(4_000_000) } });
    expect(r).toMatchObject({ ok: true, decision: "allow" });
  });

  it("the same reply decides nothing on PreToolUse", async () => {
    const r = await fireTest({ command: hook({ behavior: "deny", message: "no" }), event: "PreToolUse" });
    expect(r.decision).toBe("pass");
  });
});
