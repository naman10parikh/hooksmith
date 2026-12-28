import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");
const TSX = join(ROOT, "node_modules/.bin/tsx");

describe("an argument the server would not read", () => {
  it("is refused, and nothing runs", () => {
    const calls: [string, object][] = [["hook_test", { command: "true", sandbx: "e2b" }], ["hook_test", { command: "true", event: 5 }], ["hook_lint", { settings_path: "/nowhere/settings.json" }], ["hook_generate", { root: "/nowhere" }], ["hook_test", { command: "true", toolName: null }]];
    const input = calls.map(([name, args], i) => `${JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name, arguments: args } })}\n`).join("");
    const r = spawnSync(TSX, [join(ROOT, "src/mcp-server.ts")], { cwd: ROOT, input, encoding: "utf8" });
    const replies = r.stdout.trim().split("\n").map((l) => JSON.parse(l) as { id: number; error?: { message: string } }).sort((a, b) => a.id - b.id);
    expect(replies.map((m) => /nothing was run/.test(m.error?.message ?? ""))).toEqual([true, true, true, true, false]);
  }, 30_000);
});

describe("hook_test without a command", () => {
  it("answers with an error, not decision=pass", () => {
    const calls = [{ hook: "./guard.sh" }, { command: "  " }].map((args, i) =>
      JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name: "hook_test", arguments: args } }),
    );
    const r = spawnSync(TSX, [join(ROOT, "src/mcp-server.ts")], { cwd: ROOT, input: `${calls.join("\n")}\n`, encoding: "utf8" });
    const replies = r.stdout.trim().split("\n").map((l) => JSON.parse(l) as { result?: unknown; error?: { message: string } });
    expect(replies).toHaveLength(2);
    for (const reply of replies) {
      expect(reply.result).toBeUndefined();
      expect(reply.error?.message).toMatch(/command must be a non-empty string; nothing was run/);
    }
  }, 30_000);
});
