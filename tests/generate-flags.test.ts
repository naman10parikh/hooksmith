import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");

function generate(args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "hooksmith-flags-"));
  writeFileSync(join(cwd, "next.config.js"), "");
  return spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "src/cli.ts"), "generate", ...args], { encoding: "utf8", cwd });
}

describe("hooksmith generate reads its flags", () => {
  it("the usage line in src/generator.ts gives only the recipes it names", () => {
    const r = generate(["--project-type", "nextjs", "--recipes", "session-start,pre-tool-block"]);
    expect(r.status, r.stderr).toBe(0);
    const { hooks } = JSON.parse(r.stdout) as { hooks: Record<string, unknown> };
    expect(Object.keys(hooks)).toEqual(["SessionStart", "PreToolUse"]);
    expect(r.stderr).toContain("Detected project type: nextjs");
  }, 30_000);

  it("refuses a flag without a value", () => {
    const r = generate([".", "--recipes"]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
  }, 30_000);
});
