import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { fireTest } from "../src/fire-test.js";

const GUARD = resolve(__dirname, "../hooks/settings-guard.mjs");
const BUILT = existsSync(resolve(__dirname, "../dist/src/linter.js"));

describe("hooks/settings-guard.mjs checks the project's own scripts", () => {
  // The full linter runs only when hooksmith is built.
  it.skipIf(!BUILT)("reports a $CLAUDE_PROJECT_DIR script only while it does not exist", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "hooksmith-guard-")), ".claude");
    mkdirSync(dir);
    const file = join(dir, "settings.json");
    const command = 'node "$CLAUDE_PROJECT_DIR/.claude/guard.mjs"';
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command, timeout: 5 }] }] } }));
    const fire = () => fireTest({ command: `node "${GUARD}"`, event: "PostToolUse", toolName: "Write", toolInput: { file_path: file } });

    const missing = await fire();
    expect(missing.decision).toBe("block");
    expect(missing.reason).toMatch(/SCRIPT_NOT_FOUND/);

    writeFileSync(join(dir, "guard.mjs"), "");
    expect(await fire()).toMatchObject({ decision: "pass", exitCode: 0 });
  });
});
