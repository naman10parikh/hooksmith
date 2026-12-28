import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, relative, resolve } from "path";
import { decodeDecision, fireTest, stageFiles } from "../src/fire-test.js";
import { lintHooksBlock, VALID_EVENTS } from "../src/linter.js";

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
  const REPLIES: [unknown, string][] = [
    ...["allow", "deny", "ask", "defer"].map((d): [unknown, string] => [{ hookSpecificOutput: { permissionDecision: d } }, d]),
    [{ decision: "block", reason: null }, "block"], [{ continue: false }, "block"], [{}, "pass"],
    [{ hookSpecificOutput: null }, "pass"], [{ decision: "approve", continue: "false" }, "pass"],
  ];
  it("exit 2 blocks, any other failure passes whatever was printed, and exit 0 is read from the reply", () => {
    for (let i = 0; i < N; i++) {
      const exit = pick([0, 0, 0, 1, 2, 3, 126, 127, 137, 255, -1, null]);
      const [reply, says] = pick(REPLIES);
      const stdout = pick([`${some(3, () => pick(TEXT)).join("\n")}\n${JSON.stringify(reply)}\r\n`, JSON.stringify(reply, null, 2)]);
      const { decision } = decodeDecision(exit, stdout, pick(TEXT), pick([undefined, "PreToolUse", "PermissionRequest", "Stop", "🙂"]));
      expect(decision, shown({ exit, stdout })).toBe(exit === 0 ? says : exit === 2 ? "block" : "pass");
    }
  });

  it("a guard that prints deny and then exits 1 stops nothing", () => {
    const deny = '{"hookSpecificOutput":{"permissionDecision":"deny"}}';
    expect(decodeDecision(1, deny, "")).toEqual({ decision: "pass", reason: "non-blocking error (exit 1)" });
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
