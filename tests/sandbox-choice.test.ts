import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { existsSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");
const TSX = join(ROOT, "node_modules/.bin/tsx");

describe("an unreadable sandbox choice", () => {
  it("runs nothing on this machine (CLI and MCP)", () => {
    const dir = mkdtempSync(join(tmpdir(), "hooksmith-sandbox-"));
    const marker = join(dir, "ran-on-host");
    const command = `touch "${marker}"`;

    for (const choice of [["--sandbox=E2B"], ["--sandbox", "e2b"]]) {
      const r = spawnSync(TSX, [join(ROOT, "src/cli.ts"), "test", command, ...choice], { cwd: dir, encoding: "utf8" });
      expect(existsSync(marker)).toBe(false);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/nothing was run/);
    }

    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hook_test", arguments: { command, sandbox: "E2B" } } };
    const r = spawnSync(TSX, [join(ROOT, "src/mcp-server.ts")], { cwd: dir, input: `${JSON.stringify(call)}\n`, encoding: "utf8" });
    expect(existsSync(marker)).toBe(false);
    expect(r.stdout).toMatch(/nothing was run/);
  }, 30_000);
});
