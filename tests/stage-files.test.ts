import { afterEach, describe, it, expect, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join, relative } from "path";
import { fireTest, stageFiles } from "../src/fire-test.js";

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "hooksmith-stage-"));
  writeFileSync(join(dir, "guard.sh"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  return dir;
}

afterEach(() => vi.unstubAllEnvs());

describe("files staged for the E2B microVM", () => {
  it("a system program stays the VM's own", () => {
    const cwd = project();
    const { files, vmCommand } = stageFiles("/bin/sh guard.sh > /dev/null", cwd);
    expect(files).toEqual([[join(cwd, "guard.sh"), "/home/user/project/guard.sh"]]);
    expect(vmCommand).toBe("/bin/sh guard.sh > /dev/null");
  });

  it("the project folder is not uploaded as a file", () => {
    const cwd = project();
    const { files, vmCommand } = stageFiles('cd "$CLAUDE_PROJECT_DIR" && ./guard.sh', cwd);
    expect(files).toEqual([[join(cwd, "guard.sh"), "/home/user/project/guard.sh"]]);
    expect(vmCommand).toBe('cd "/home/user/project" && ./guard.sh');
  });

  it("a script named through the home folder is not uploaded, and the run says so instead of a quiet pass", async () => {
    vi.stubEnv("E2B_API_KEY", ""); // this test must never start a microVM
    const cwd = project();
    const guard = relative(homedir(), join(cwd, "guard.sh"));
    for (const command of [`~/${guard}`, `bash "$HOME/${guard}"`, `sh -c '"${"${HOME}"}"/${guard}'`]) {
      expect(stageFiles(command, cwd).files).toEqual([]);
      expect(await fireTest({ command, cwd, sandbox: "e2b" })).toMatchObject({ ok: false, error: expect.stringContaining("home folder") });
    }
    expect(stageFiles("sh -c '\"$CLAUDE_PROJECT_DIR\"/guard.sh'", cwd).files).toHaveLength(1);
    expect(stageFiles("~/no/such/file-here", cwd).inHome).toEqual([]);
  });

  it("another folder is still listed, so the run fails with a read error instead of a quiet pass", () => {
    const cwd = project();
    mkdirSync(join(cwd, "hooks"));
    const { files } = stageFiles("cd hooks && ./missing.sh", cwd);
    expect(files).toEqual([[join(cwd, "hooks"), "/home/user/project/hooks"]]);
  });
});
