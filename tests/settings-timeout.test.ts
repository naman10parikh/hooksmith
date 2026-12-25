import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");

describe("hooksmith test --settings", () => {
  it("stops a hook at its own timeout, as Claude Code does", () => {
    const file = join(mkdtempSync(join(tmpdir(), "hooksmith-timeout-")), "settings.json");
    const slowGuard = { type: "command", command: "sleep 2; exit 2", timeout: 1 };
    writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [slowGuard] }] } }));
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "test", `--settings=${file}`], { cwd: ROOT, encoding: "utf8" });
    expect(r.stdout).toMatch(/error:/);
    expect(r.stdout).not.toMatch(/decision=block/);
    expect(r.status).toBe(1);
  }, 20_000);
});
