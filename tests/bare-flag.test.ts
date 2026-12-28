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

  it.each(["--expect=", "--input=null"])("%s, a value that says nothing, runs nothing", (option) => {
    const r = cli("test", "true", option);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/nothing was run/);
    expect(r.stdout).toBe("");
  }, 20_000);
});
