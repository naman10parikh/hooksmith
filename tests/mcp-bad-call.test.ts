import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");

describe("hooksmith-mcp", () => {
  it("answers a bad call with an error and keeps serving", () => {
    const calls = [
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hook_generate", arguments: { projectRoot: ROOT, recipes: ["no-such-recipe"] } } },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    ];
    const r = spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "src/mcp-server.ts")], {
      input: calls.map((c) => `${JSON.stringify(c)}\n`).join(""),
      encoding: "utf8",
    });
    const replies = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: number; error?: { code: number }; result?: { tools: unknown[] } });
    expect(replies.find((m) => m.id === 1)?.error?.code).toBe(-32603);
    expect(replies.find((m) => m.id === 2)?.result?.tools.length).toBeGreaterThan(0);
  }, 30_000);
});
