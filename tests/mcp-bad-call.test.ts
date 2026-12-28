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

  it("answers odd lines as JSON-RPC 2.0 asks, and keeps serving", () => {
    const separators = "a\u{2028}b\u{2029}c"; // JSON allows both inside a text, and JSON.stringify leaves them as they are
    const line = (message: object): string => JSON.stringify({ jsonrpc: "2.0", ...message });
    const call = (id: unknown, params?: object): string => line({ id, method: "tools/call", params });
    // Each line with its answer: the id, and the error code (none for a success). A notification has no answer.
    const sent: [string, [unknown, number?]?][] = [
      ...["null", "12", "[]", "{}", line({ id: 1 }), line({ id: null, method: "tools/list" })].map((l): [string, [null, number]] => [l, [null, -32600]]),
      ['{"jsonrpc":"2.0","id":1,"method":', [null, -32700]],
      [call(0), [0, -32601]],
      [line({ method: "notifications/cancelled", params: { requestId: 0 } })],
      [line({ id: separators, method: "tools/list" }), [separators]],
      [line({ id: 2, method: "toString" }), [2, -32601]],
      [call(3, { name: "toString" }), [3, -32601]],
      [call(4, { name: "hook_test", arguments: { command: "printf '%300000s' x" } }), [4]], // a long answer, asked for in the last line
    ];
    const r = spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "src/mcp-server.ts")], {
      input: sent.map(([l]) => l).join("\n"),
      encoding: "utf8",
    });
    const replies = r.stdout.trim().split("\n").map((l) => JSON.parse(l) as { id: unknown; result?: unknown; error?: { code: number } });
    expect(replies.map((m) => (m.result ? [m.id] : [m.id, m.error?.code]))).toEqual(sent.flatMap(([, answer]) => (answer ? [answer] : [])));
  }, 30_000);
});
