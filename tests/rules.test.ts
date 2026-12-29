import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { dirname, join, relative, resolve } from "path";
import { decodeDecision, fireTest, stageFiles } from "../src/fire-test.js";
import { lintHooksBlock, projectRootOf, VALID_EVENTS } from "../src/linter.js";

// Rules that hold for every input, tried on generated ones. The seed is fixed, so a failure repeats; it prints its input.
const N = 1000;
let seed = 20261227;
const rnd = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const pick = <T>(from: readonly T[]): T => from[Math.floor(rnd() * from.length)]!;
const some = <T>(most: number, make: () => T): T[] => Array.from({ length: Math.floor(rnd() * (most + 1)) }, make);
const shown = (input: unknown): string => `input: ${JSON.stringify(input)?.slice(0, 600)}`;
const TEXT = ["", " ", "log line", "deny", "null", "}", "привет", "مرحبا", "漢字", "🙂", '"', "\r", "x".repeat(2000)];
const JUNK: unknown[] = [null, true, 0, -1, 0.5, 1e300, "", "x", "🙂", "constructor", "__proto__", [], [null], {}, { toString: 1 }];

describe("a hook decides only as the Claude Code hooks reference says", () => {
  // Events after which nothing can be stopped, and those where a permissionDecision counts, by Claude Code's own description of each
  const TOLD = "Setup SessionStart PermissionDenied StopFailure SubagentStart Notification MessageDisplay InstructionsLoaded CwdChanged DirectoryAdded FileChanged PostCompact PostModelSwitch SessionEnd Interrupt".split(" ");
  const ASKED = ["PreToolUse", "PreModelSwitch", "PreSkillShellCommand"];
  // Where `continue: false` ends the turn, so what the event is about goes no further
  const ENDS = ["UserPromptSubmit", "UserPromptExpansion", "PostToolUse", "PostToolUseFailure", "PostToolBatch"];
  it("a hook is said to stop something only when its exit code, its whole output, its event and the event it names all let it", () => {
    for (let i = 0; i < N * 2; i++) {
      const event = pick([...VALID_EVENTS, ...ASKED, ...ASKED, ...ASKED]);
      const exit = pick([0, 0, 0, 0, 0, 1, 2, 3, 126, 127, 137, 255, -1, null]);
      const [names, d] = [pick([event, event, event, undefined, "Stop", "pretooluse", null]), pick(["allow", "deny", "ask", "defer"])];
      const [reply, says] = pick<[unknown, string]>([
        [{ hookSpecificOutput: { hookEventName: names, permissionDecision: d } }, names === event && ASKED.includes(event) ? d : "pass"],
        [{ hookSpecificOutput: { hookEventName: names, permissionDecision: "Deny" } }, "pass"],
        [{ decision: "block", reason: null }, TOLD.includes(event) ? "pass" : "block"], [{ continue: false }, ENDS.includes(event) ? "block" : "pass"], [{}, "pass"],
        [{ hookSpecificOutput: null }, "pass"], [{ decision: "approve", continue: "false" }, event === "PreToolUse" ? "allow" : "pass"],
      ]);
      const [before, after] = pick([["", ""], ["", ""], [" \n", "\r\n"], [pick(TEXT), ""], ["", pick(TEXT)], [`${pick(TEXT)}\n`, `\n${pick(TEXT)}`], ["{}\n", ""]]);
      const stdout = before + JSON.stringify(reply, null, pick([0, 2])) + after;
      const whole = `${before}${after}`.trim() === "";
      const { decision } = decodeDecision(exit, stdout, pick(TEXT), event);
      const byExit = exit === 2 && event !== "PermissionRequest" ? !TOLD.includes(event) : exit !== 0 && exit !== null && event.startsWith("Worktree");
      const reads = exit !== null && (exit !== 2 || event === "PermissionRequest") && whole; // any other exit code leaves the reply to decide
      expect(decision, shown({ event, exit, stdout })).toBe(byExit ? "block" : reads ? says : "pass");
    }
  });

  it("a guard that prints deny and then exits 1 still denies", () => {
    const deny = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"}}';
    expect(decodeDecision(1, deny, "").decision).toBe("deny");
  });

  it("a hook that traps the polite stop still ends at its limit", async () => {
    const r = await fireTest({ command: "trap '' TERM; sleep 3; exit 2", timeoutSec: 0.5 }); // long enough to set the trap
    expect(r).toMatchObject({ ok: false, exitCode: null, decision: "pass" });
  });
});

describe("the linter answers for any JSON, and calls only a well-formed block clean", () => {
  const NEEDS = new Map<unknown, string[]>([["command", ["command"]], ["http", ["url"]], ["mcp_tool", ["server", "tool"]], ["prompt", ["prompt"]], ["agent", ["prompt"]]]);
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const every = (v: unknown, ok: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(ok);
  const goodHook = (h: unknown): boolean => isObject(h) && (NEEDS.get(h.type)?.every((f) => typeof h[f] === "string" && h[f] !== "") ?? false);
  const good = (b: unknown): boolean =>
    isObject(b) && Object.entries(b).every(([event, ms]) => VALID_EVENTS.has(event) && every(ms, (m) => isObject(m) && every(m.hooks, goodHook)));

  it("0 errors exactly when every event, type and required field is right", () => {
    const or = (odds: number, make: () => unknown): unknown => (rnd() < odds ? pick(JUNK) : make());
    const fields = () => Object.fromEntries(["command", "url", "server", "tool", "prompt"].map((f) => [f, or(0.05, () => "true")]));
    const hook = () => ({ ...fields(), type: or(0.1, () => pick([...NEEDS.keys()])), timeout: pick(JUNK) });
    const matcher = () => ({ matcher: pick(["Bash", "", "Write|Edit", ...JUNK]), hooks: or(0.05, () => some(3, () => or(0.1, hook))) });
    const event = () => [rnd() < 0.05 ? pick(["preToolUse", "__proto__", ...TEXT]) : pick([...VALID_EVENTS]), or(0.05, () => some(2, () => or(0.05, matcher)))];
    for (let i = 0; i < N; i++) {
      const block = JSON.parse(JSON.stringify(or(0.1, () => Object.fromEntries(some(2, event))))) as Record<string, unknown>;
      let says: string;
      try { says = lintHooksBlock(block).errorCount === 0 ? "clean" : "errors"; } catch (e) { says = `threw ${String(e)}`; }
      expect(says, shown(block)).toBe(good(block) ? "clean" : "errors");
    }
  });

  it.each([[{ Stop: [{ hooks: [null] }] }], [{ Stop: [{ hooks: [{ type: "constructor" }] }] }], [[]], [true]])("reports %j", (block) => {
    expect(lintHooksBlock(block as Record<string, unknown>).errorCount).toBe(1);
  });
});

describe("a script that is missing is never called clean", () => {
  const root = join(mkdtempSync(join(tmpdir(), "hooksmith-lint-")), "my project");
  const NAMES = ["guard.sh", "my hooks/guard.sh", "привет 🙂.mjs", "it's.py"];
  for (const f of NAMES) (mkdirSync(dirname(join(root, f)), { recursive: true }), writeFileSync(join(root, f), "", { mode: 0o755 }));
  const escaped = (path: string): string => path.replace(/[ ']/g, "\\$&");

  it("however the command spells its path", () => {
    expect(projectRootOf(join(root, ".claude/settings.json"))).toBe(root);
    for (let i = 0; i < N; i++) {
      const there = rnd() < 0.5;
      const rel = there ? pick(NAMES) : `${pick(["", "gone/", "my gone/"])}${pick(["x.sh", "é.mjs", "it's gone.py"])}`;
      const project = pick(["$CLAUDE_PROJECT_DIR", "${CLAUDE_PROJECT_DIR}"]);
      const home = pick(["$HOME", "${HOME}"]);
      const inHome = relative(homedir(), join(root, rel));
      const path = pick([`"${project}/${rel}"`, `"${project}"/${escaped(rel)}`, `${project}/${escaped(rel)}`, `"${project}"/"${rel}"`, `"${join(root, rel)}"`, escaped(join(root, rel)), `"${home}/${inHome}"`, `"${home}"/${escaped(inHome)}`, `~/${escaped(inHome)}`]);
      const command = pick(["", "", "node ", "bash ", "sh ", "python3 ", "/usr/bin/env node ", "/bin/sh "]) + path + pick(["", " --flag", "; exit 0", " 2>/dev/null || true", "&&true"]);
      const { violations } = lintHooksBlock({ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command, timeout: 5 }] }] }, root);
      expect(violations.map((v) => v.code), shown(command)).toEqual(there ? [] : ["SCRIPT_NOT_FOUND"]);
    }
  });
});

describe("the sandbox gets the files the command names, and only those", () => {
  const cwd = join(mkdtempSync(join(tmpdir(), "hooksmith-rules-")), "my project");
  const FILES = ["guard.sh", "hooks/guard.sh", "my hooks/guard.sh", "привет 🙂.sh", "../x/guard.sh", "../My Support/guard.sh"].map((f) => join(cwd, f));
  for (const f of FILES) (mkdirSync(dirname(f), { recursive: true }), writeFileSync(f, ""));
  const escaped = (path: string): string => path.replace(/ /g, "\\ ");
  const spell = (file: string): string => {
    const [rel, dir] = [relative(cwd, file), pick(["$CLAUDE_PROJECT_DIR", "${CLAUDE_PROJECT_DIR}"])];
    const inProject = [`"${dir}/${rel}"`, `"${dir}"/${escaped(rel)}`, `${dir}/'${rel}'`, `./${escaped(rel)}`, `"${rel}"`];
    return pick([`"${file}"`, `'${file}'`, escaped(file), ...(rel.startsWith("..") ? [] : inProject)]);
  };

  it("the VM's shell finds each named file where it was uploaded", () => {
    const cases = Array.from({ length: N }, () => {
      const named = [pick(FILES), ...some(2, () => pick(FILES))];
      const command = named.map((f) => `W ${spell(f)}`).join(pick(["; ", ";", " && ", "&&", "\n"])) + pick(["", ";", " 2>/dev/null || true"]);
      return { named, command, ...stageFiles(command, cwd) };
    });
    // A real shell reads the rewritten commands. W prints its argument, and an empty line ends each command.
    const input = `W() { printf '%s\\n' "$1"; }\n${cases.map((c) => `${c.vmCommand}\necho\n`).join("")}`;
    const read = spawnSync("sh", { input, encoding: "utf8" }).stdout.split("\n\n");
    cases.forEach(({ named, command, files }, i) => {
      const place = new Map(files);
      expect([...place.keys()].sort(), shown(command)).toEqual([...new Set(named)].sort());
      expect(new Set(place.values()).size, shown(command)).toBe(place.size);
      expect(read[i]?.split("\n").map((word) => resolve("/home/user/project", word)), shown(command)).toEqual(named.map((f) => place.get(f)));
    });
  });

  it.each(['"$CLAUDE_PROJECT_DIR"/guard.sh; exit 0', "sh -c 'node \"$CLAUDE_PROJECT_DIR\"/guard.sh'"])("uploads guard.sh for %s", (command) => {
    expect(stageFiles(command, cwd).files).toEqual([[FILES[0], "/home/user/project/guard.sh"]]);
  });
});
