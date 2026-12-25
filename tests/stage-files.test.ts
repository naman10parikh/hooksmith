import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { stageFiles } from "../src/fire-test.js";

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "hooksmith-stage-"));
  writeFileSync(join(dir, "guard.sh"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  return dir;
}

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

  it("another folder is still listed, so the run fails with a read error instead of a quiet pass", () => {
    const cwd = project();
    mkdirSync(join(cwd, "hooks"));
    const { files } = stageFiles("cd hooks && ./missing.sh", cwd);
    expect(files).toEqual([[join(cwd, "hooks"), "/home/user/project/hooks"]]);
  });
});
