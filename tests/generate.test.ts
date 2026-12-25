import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join, resolve } from "path";
import { fireTest } from "../src/fire-test.js";
import { generateHooksBlock } from "../src/generator.js";
import { lintHooksBlock, projectRootOf } from "../src/linter.js";

const ROOT = resolve(__dirname, "..");
const project = (): string => mkdtempSync(join(tmpdir(), "hooksmith generate ")); // a folder name with spaces

function runSource(file: string, args: string[], input = ""): string {
  const r = spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "src", file), ...args], { encoding: "utf8", input });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

function expectPortable(text: string, dir: string): void {
  expect(text).not.toContain(dir);
  const block = (JSON.parse(text) as { hooks: ReturnType<typeof generateHooksBlock> }).hooks;
  const commands = Object.values(block).flatMap((ms) => (ms ?? []).flatMap((m) => m.hooks.map((h) => h.command)));
  expect(commands).toContain('"$CLAUDE_PROJECT_DIR/.claude/hooks/audit-log.sh"');
  expect(commands).toContain('node "$CLAUDE_PROJECT_DIR/.claude/hooks/block-dangerous-commands.js"');
}

describe("generated hook commands work on any machine", () => {
  it("hooksmith generate prints no absolute path", () => {
    const dir = project();
    expectPortable(runSource("cli.ts", ["generate", dir]), dir);
  }, 30_000);

  it("hook_generate prints no absolute path", () => {
    const dir = project();
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hook_generate", arguments: { projectRoot: dir } } };
    const reply = JSON.parse(runSource("mcp-server.ts", [], `${JSON.stringify(call)}\n`)) as {
      result: { content: { text: string }[] };
    };
    expectPortable(reply.result.content[0]?.text ?? "", dir);
  }, 30_000);

  it("lint still reports a missing script, and the command runs once the script exists", async () => {
    const dir = project();
    mkdirSync(join(dir, ".claude/hooks"), { recursive: true });
    const block = generateHooksBlock({ projectType: "generic", recipes: ["audit-log"] });
    const root = projectRootOf(join(dir, ".claude/settings.json"));
    expect(lintHooksBlock(block, root).violations.map((v) => v.code)).toEqual(["SCRIPT_NOT_FOUND"]);

    writeFileSync(join(dir, ".claude/hooks/audit-log.sh"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    expect(lintHooksBlock(block, root).violations).toEqual([]);
    const command = block.PostToolUse?.[0]?.hooks[0]?.command ?? "";
    expect((await fireTest({ command, event: "PostToolUse", cwd: dir })).decision).toBe("block");
  });

  it("the user-wide settings file belongs to no project", () => {
    expect(projectRootOf(join(homedir(), ".claude/settings.json"))).toBeUndefined();
  });
});
