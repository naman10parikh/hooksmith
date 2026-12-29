import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildPayload, decodeDecision, fireTest } from "../src/fire-test.js";
import { recall } from "../src/recall.js";

function hookDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hooksmith-fire-"));
  writeFileSync(join(dir, "exit2.sh"), '#!/bin/sh\nif grep -q "rm -rf"; then echo "no rm -rf" >&2; exit 2; fi\n', { mode: 0o755 });
  writeFileSync(
    join(dir, "deny.cjs"),
    'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s);' +
      'if(i.tool_input.command.includes("curl")) console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:"no network"}}));});\n',
  );
  return dir;
}

describe("decodeDecision follows the Claude Code hooks reference", () => {
  it("exit 2 blocks, with stderr as the reason", () => {
    expect(decodeDecision(2, "", "nope\n")).toEqual({ decision: "block", reason: "nope" });
  });
  it("permissionDecision in hookSpecificOutput wins", () => {
    const out = JSON.stringify({ decision: "block", hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "check" } });
    expect(decodeDecision(0, `${out}\n`, "")).toEqual({ decision: "ask", reason: "check" });
  });
  it("a deny that Claude Code does not read is a pass, and the reason says why", () => {
    const deny = (name?: string): string => JSON.stringify({ hookSpecificOutput: { hookEventName: name, permissionDecision: "deny" } });
    expect(decodeDecision(0, `log line\n${deny("PreToolUse")}\n`, "")).toEqual({ decision: "pass", reason: expect.stringContaining("other text stands before") });
    expect(decodeDecision(0, `${deny("PreToolUse")}\nlog line\n`, "")).toEqual({ decision: "pass", reason: expect.stringContaining("not one JSON object") });
    for (const name of [undefined, "PostToolUse"]) expect(decodeDecision(0, deny(name), "")).toEqual({ decision: "pass", reason: expect.stringContaining('"hookEventName": "PreToolUse"') });
  });
  it("exit 2 stops nothing where Claude Code only tells the hook what happened", () => {
    expect(decodeDecision(2, "", "no", "SessionStart")).toEqual({ decision: "pass", reason: "a hook cannot stop SessionStart: no" });
    expect(decodeDecision(2, "", "no", "PostToolUse")).toEqual({ decision: "block", reason: "no (told to Claude; the tool has already run)" });
  });
  it("the old reply approve lets the tool run without a question", () => {
    expect(decodeDecision(0, '{"decision":"approve"}', "").decision).toBe("allow");
  });
  it("decision: block blocks, but not beside a hookSpecificOutput without its event name", () => {
    expect(decodeDecision(0, JSON.stringify({ decision: "block", reason: "r" }), "").decision).toBe("block");
    expect(decodeDecision(0, JSON.stringify({ decision: "block", hookSpecificOutput: { permissionDecision: "deny" } }), "").decision).toBe("pass");
  });
  it("continue: false stops a prompt, but not a tool call or a Stop", () => {
    const stop = JSON.stringify({ continue: false, stopReason: "s" });
    expect(decodeDecision(0, stop, "", "UserPromptSubmit")).toEqual({ decision: "block", reason: "s" });
    for (const event of ["PreToolUse", "Stop", "Notification"]) expect(decodeDecision(0, stop, "", event).decision).toBe("pass");
  });
  it("other exit codes are non-blocking, unless the reply decides", () => {
    expect(decodeDecision(1, "", "boom")).toEqual({ decision: "pass", reason: "non-blocking error (exit 1)" });
    const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" } });
    expect(decodeDecision(1, deny, "")).toEqual({ decision: "deny", reason: "no" });
    expect(decodeDecision(1, "", "keep it", "WorktreeRemove")).toEqual({ decision: "block", reason: "keep it" });
  });
  it("exit 2 is no decision at PermissionRequest", () => {
    expect(decodeDecision(2, "", "no", "PermissionRequest").decision).toBe("pass");
  });
});

describe("buildPayload", () => {
  it("tool events carry tool_name and tool_input; others do not", () => {
    const pre = buildPayload({ command: "x", toolInput: { command: "ls" } }, "/p");
    expect(pre).toMatchObject({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/p" });
    expect(buildPayload({ command: "x", event: "Stop" }, "/p").tool_name).toBeUndefined();
    expect(buildPayload({ command: "x", event: "UserPromptSubmit" }, "/p").prompt).toBe("hooksmith fire-test");
  });
});

describe("fireTest runs a hook the way Claude Code would (local)", () => {
  it("an exit-2 guard blocks rm -rf and passes ls", async () => {
    const cwd = hookDir();
    expect((await fireTest({ command: "./exit2.sh", cwd, toolInput: { command: "rm -rf /" } })).decision).toBe("block");
    expect((await fireTest({ command: "./exit2.sh", cwd, toolInput: { command: "ls" } })).decision).toBe("pass");
  });
  it("a JSON guard denies with its reason", async () => {
    const r = await fireTest({ command: "node deny.cjs", cwd: hookDir(), toolInput: { command: "curl x" } });
    expect(r).toMatchObject({ ok: true, decision: "deny", reason: "no network", sandbox: "local" });
  });
  it("a hook that hangs is killed at its timeout and reported", async () => {
    const r = await fireTest({ command: "sleep 5", cwd: hookDir(), timeoutSec: 1 });
    expect(r.ok).toBe(false);
  });
  it("E2B without a key refuses cleanly", async () => {
    const saved = process.env.E2B_API_KEY;
    delete process.env.E2B_API_KEY;
    try {
      const r = await fireTest({ command: "true", sandbox: "e2b" });
      expect(r.error).toMatch(/E2B_API_KEY/);
    } finally {
      if (saved !== undefined) process.env.E2B_API_KEY = saved;
    }
  });
  // A live run costs one sandbox, so it runs only when asked for: HOOKSMITH_LIVE_E2B=1 and a key.
  it.skipIf(!(process.env.HOOKSMITH_LIVE_E2B === "1" && process.env.E2B_API_KEY))("inside a live E2B microVM the same guard blocks", async () => {
    const r = await fireTest({ command: "./exit2.sh", cwd: hookDir(), toolInput: { command: "rm -rf /" }, sandbox: "e2b" });
    expect(r).toMatchObject({ ok: true, decision: "block", sandbox: "e2b" });
    expect(r.coldStartMs).toBeGreaterThan(0);
  }, 120_000);
});

describe("recall searches hooksmith's own memory", () => {
  it("finds the recipe catalog entry for a blocking guard", () => {
    const hits = recall("block dangerous bash");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.file === "catalog/recipes.json")).toBe(true);
  });
});
