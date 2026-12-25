import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { fireTest } from "../src/fire-test.js";

const GUARD = resolve(__dirname, "../hooks/settings-guard.mjs");

async function fireOn(folder: string) {
  const dir = join(mkdtempSync(join(tmpdir(), "hooksmith-guard-")), folder);
  mkdirSync(dir);
  const file = join(dir, "settings.json");
  writeFileSync(file, '{\n  // two spaces\n  "editor.tabSize": 2\n}\n');
  return fireTest({ command: `node "${GUARD}"`, event: "PostToolUse", toolName: "Edit", toolInput: { file_path: file } });
}

describe("hooks/settings-guard.mjs and editor settings", () => {
  it("stays silent for an editor's settings file with comments", async () => {
    expect(await fireOn(".vscode")).toMatchObject({ decision: "pass", exitCode: 0, stderr: "" });
    expect(await fireOn(".zed")).toMatchObject({ decision: "pass", exitCode: 0, stderr: "" });
  });

  it("still flags the same text in .claude/settings.json", async () => {
    expect((await fireOn(".claude")).decision).toBe("block");
  });
});
