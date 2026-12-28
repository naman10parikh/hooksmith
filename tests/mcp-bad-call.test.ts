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

  it("gives each of 1,000 generated lines the one answer it asks for", () => {
    let seed = 20261228;
    const pick = <T>(from: readonly T[]): T => from[Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * from.length)]!;
    const junk: unknown[] = [null, true, 0, -1, 1e21, "", "a\u{2028}b", "x".repeat(3000), [], [[]], {}, { toString: 1 }];
    const sent = Array.from({ length: 1000 }, (_, i): [string, unknown[]] => {
      const id = pick([i, `${i}`, -i - 0.5, `${i} \u{2029} é 🙂`]);
      const [message, answer] = pick<[unknown, unknown[]]>([
        [pick(junk), [null, -32600]], [{ id, method: pick([null, 5, [], {}]) }, [null, -32600]], [{ id: pick([null, true, [], {}]), method: "tools/list" }, [null, -32600]],
        [{ method: pick(["notifications/cancelled", "tools/call", ""]), params: pick(junk) }, []], [{ id, method: "tools/list", params: pick(junk) }, [id, 0]],
        [{ id, method: pick(["toString", "__proto__", "tools/lists"]), params: pick(junk) }, [id, -32601]], [{ id, method: "tools/call", params: { name: pick(["constructor", "", "hook_tests"]) } }, [id, -32601]],
        [{ id, method: "tools/call", params: { name: pick(["hook_lint", "hook_generate"]), arguments: { [pick(["path", "toString", "x"])]: pick(junk) } } }, [id, -32603]],
      ]);
      const text = JSON.stringify(message);
      return pick([0, 1, 2, 3, 4, 5, 6, 7]) === 0 ? [text.slice(0, -1) + "?", [null, -32700]] : [text, answer];
    });
    const input = sent.map(([l]) => l).join("\n");
    const r = spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "src/mcp-server.ts")], { input, encoding: "utf8", maxBuffer: 2 ** 28 });
    const replies = r.stdout.trim().split("\n").map((l) => JSON.parse(l) as { id: unknown; error?: { code: number } });
    expect(replies.map((m) => [m.id, m.error?.code ?? 0])).toEqual(sent.map(([, answer]) => answer).filter((answer) => answer.length > 0));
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
