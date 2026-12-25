import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");
const TSX = join(ROOT, "node_modules/.bin/tsx");

function hookTest(toolInput: unknown): string {
  const command = 'if grep -q "rm -rf"; then echo "no rm -rf" >&2; exit 2; fi';
  const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hook_test", arguments: { command, toolInput } } };
  return spawnSync(TSX, [join(ROOT, "src/mcp-server.ts")], { cwd: ROOT, input: `${JSON.stringify(call)}\n`, encoding: "utf8" }).stdout;
}

describe("hook_test toolInput", () => {
  it("refuses a toolInput that is not an object instead of firing the default one", () => {
    const reply = JSON.parse(hookTest('{"command":"rm -rf /"}')) as { result?: unknown; error?: { message: string } };
    expect(reply.result).toBeUndefined();
    expect(reply.error?.message).toMatch(/toolInput must be a JSON object; nothing was run/);
  }, 30_000);

  it("still sends a real object to the hook", () => {
    const reply = JSON.parse(hookTest({ command: "rm -rf /" })) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(reply.result.content[0]?.text ?? "{}")).toMatchObject({ decision: "block", exitCode: 2 });
  }, 30_000);
});
