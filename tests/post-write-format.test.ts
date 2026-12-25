import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fireTest } from "../src/fire-test.js";
import { generateHooksBlock } from "../src/generator.js";

describe("the post-write-format recipe", () => {
  it("hands prettier the file named in the event", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hooksmith-format-"));
    // A stand-in npx that records the file it was asked to format: npx prettier --write <file>
    writeFileSync(join(dir, "npx"), `#!/bin/sh\nprintf '%s' "$3" > "${dir}/formatted"\n`, { mode: 0o755 });
    const block = generateHooksBlock({ projectType: "nextjs", recipes: ["post-write-format"] });
    const command = block.PostToolUse![0]!.hooks[0]!.command;
    const file = join(dir, "my page.tsx");

    await fireTest({ command: `export PATH="${dir}:$PATH"; ${command}`, event: "PostToolUse", toolName: "Write", toolInput: { file_path: file }, cwd: dir });
    expect(readFileSync(join(dir, "formatted"), "utf8")).toBe(file);
  });
});
