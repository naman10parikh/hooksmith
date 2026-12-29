import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { resolve } from "path";

const ROOT = resolve(__dirname, "..");
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: ROOT, encoding: "utf8" });

describe("hooksmith test refuses an option without its equals sign", () => {
  it("--expect block runs nothing and exits 2", () => {
    const r = cli("test", "true", "--expect", "block");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--expect=<value>/);
    expect(r.stdout).toBe("");
  }, 20_000);

  it("--settings <file> does not run the settings file as a command", () => {
    const r = cli("test", "--settings", ".claude/settings.json");
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
  }, 20_000);

  it.each([["--sanbox=e2b"], ["--expected=block"], ["--strict"], ["--timeout=soon"], ["--settings=.claude/settings.json", "--expect=block"], ["-sandbox=e2b"], ["—sandbox=e2b"], ["sandbox=e2b"], ["--sandbox=local", "--sandbox=e2b"], ["--settings=.claude/settings.json", "-sandbox=e2b"]])("%s, an option it would not read, runs nothing", (...options) => {
    const r = cli("test", ...(options.length > 1 ? [] : ["true"]), ...options);
    expect([r.status, r.stdout]).toEqual([2, ""]);
    expect(r.stderr).toMatch(/nothing was run/);
  }, 20_000);

  it("--event with a name Claude Code does not have fails, whatever is expected", () => {
    const r = cli("test", "exit 2", "--event=PreToolUze", "--expect=block");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/has no event "PreToolUze"/);
  }, 20_000);

  it.each(["--expect=", "--input=null"])("%s, a value that says nothing, runs nothing", (option) => {
    const r = cli("test", "true", option);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/nothing was run/);
    expect(r.stdout).toBe("");
  }, 20_000);
});
