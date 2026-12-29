/**
 * hooksmith fire-test — run one hook the way Claude Code would: feed it a synthetic event as JSON on stdin,
 * then read its exit code and output and decode the decision (block, deny, ask, allow, defer or pass).
 *
 * Runs locally by default. With `sandbox: "e2b"` it runs inside a fresh E2B Firecracker microVM instead, so
 * an untrusted hook script never touches your machine: the script files the command names are uploaded, the
 * command runs in the VM, and the VM is killed afterwards. E2B needs E2B_API_KEY and the optional `e2b` package.
 */

import { spawnSync } from "child_process";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "path";
import { SHELL_WORD, unquote, VALID_EVENTS } from "./linter.js";
import { appendRunLog } from "./run-log.js";

export type Decision = "block" | "deny" | "ask" | "allow" | "defer" | "pass";

export interface FireTestInput {
  /** The hook's command, exactly as it appears in settings.json. */
  command: string;
  /** Hook event to simulate. Default: PreToolUse. */
  event?: string;
  /** Tool name for tool events. Default: Bash. */
  toolName?: string;
  /** Tool arguments for tool events. Default: { command: "echo hooksmith-fire-test" }. */
  toolInput?: Record<string, unknown>;
  /** Project directory the hook runs in (also exported as CLAUDE_PROJECT_DIR). Default: the working directory. */
  cwd?: string;
  /** Seconds before the hook is killed. Default: 30. */
  timeoutSec?: number;
  sandbox?: "local" | "e2b";
}

export interface FireTestResult {
  /** The hook ran to completion (it did not time out or fail to start). */
  ok: boolean;
  exitCode: number | null;
  decision: Decision;
  reason: string;
  stdout: string;
  stderr: string;
  durationMs: number;
  sandbox: "local" | "e2b";
  /** Milliseconds until the microVM answered (E2B only). */
  coldStartMs?: number;
  error?: string;
}

const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "PermissionDenied"]);

/** The JSON a command hook receives on stdin for this event (the common fields Claude Code sends). */
export function buildPayload(input: FireTestInput, cwd: string): Record<string, unknown> {
  const event = input.event ?? "PreToolUse";
  const payload: Record<string, unknown> = {
    session_id: "hooksmith-fire-test",
    transcript_path: "",
    cwd,
    hook_event_name: event,
  };
  if (TOOL_EVENTS.has(event)) {
    payload.tool_name = input.toolName ?? "Bash";
    payload.tool_input = input.toolInput ?? { command: "echo hooksmith-fire-test" };
    payload.tool_use_id = "toolu_hooksmith_fire_test";
    if (event === "PostToolUse") payload.tool_response = { stdout: "", stderr: "", exit_code: 0 };
  }
  if (event === "UserPromptSubmit") payload.prompt = "hooksmith fire-test";
  return payload;
}

/** Events that only tell a hook what happened. By Claude Code's own description of each, an exit code 2 there shows stderr and stops nothing. */
const CANNOT_STOP = new Set([
  "Setup", "SessionStart", "PermissionDenied", "StopFailure", "SubagentStart", "Notification", "MessageDisplay", "InstructionsLoaded",
  "CwdChanged", "DirectoryAdded", "FileChanged", "PostCompact", "PostModelSwitch", "SessionEnd", "Interrupt",
]);
/** Events where `continue: false` ends the turn, so what the event is about goes no further. Elsewhere it blocks nothing: a PreToolUse call still runs. */
const ENDS_THE_TURN = new Set(["UserPromptSubmit", "UserPromptExpansion", "PostToolUse", "PostToolUseFailure", "PostToolBatch"]);
/** Events where a reply may hold a permissionDecision. */
const ASKS_PERMISSION = new Set(["PreToolUse", "PreModelSwitch", "PreSkillShellCommand"]);

/** Decode a hook's decision from its exit code and output, following the Claude Code hooks reference. */
export function decodeDecision(exitCode: number | null, stdout: string, stderr: string, event = "PreToolUse"): { decision: Decision; reason: string } {
  const noStop = `a hook cannot stop ${event}`;
  // A PermissionRequest hook denies through its reply only: exit code 2 is no decision there.
  if (exitCode === 2 && event !== "PermissionRequest") {
    const said = stderr.trim() || "exit code 2";
    if (CANNOT_STOP.has(event)) return { decision: "pass", reason: `${noStop}: ${said}` };
    return { decision: "block", reason: event.startsWith("PostToolUse") ? `${said} (told to Claude; the tool has already run)` : said };
  }
  if (exitCode === null) return { decision: "pass", reason: "" };
  if (exitCode !== 0 && event.startsWith("Worktree")) return { decision: "block", reason: stderr.trim() || `${event} fails on exit code ${exitCode}` };
  // The reply counts only when it is all the hook prints: after a log line, Claude Code reads the whole output as plain text.
  const text = stdout.trim();
  // With a reply that counts, Claude Code ignores any other exit code: a guard that prints "deny" and exits 1 still denies.
  const failed = exitCode === 0 ? "" : `non-blocking error (exit ${exitCode})`;
  if (failed && !text.startsWith("{")) return { decision: "pass", reason: failed };
  let out: Record<string, unknown>;
  try {
    out = JSON.parse(text.startsWith("{") ? text : "{}") as Record<string, unknown>;
  } catch {
    return { decision: "pass", reason: "the output is not one JSON object, so Claude Code reads no decision from it" };
  }
  if (!text.startsWith("{") && /^\s*\{[^]*"(?:permissionDecision|decision|continue)"/m.test(text)) {
    return { decision: "pass", reason: "other text stands before the JSON, so Claude Code reads no decision from it" };
  }
  const specific = (out.hookSpecificOutput ?? {}) as Record<string, unknown>;
  const named = specific.hookEventName === event || (event === "PreSkillShellCommand" && specific.hookEventName === "PreToolUse");
  // Without the name of the event in it the whole reply is invalid, and a "decision" beside it is not read either.
  if (out.hookSpecificOutput !== undefined && !named) {
    return { decision: "pass", reason: `Claude Code ignores this reply: its hookSpecificOutput needs "hookEventName": "${event}"` };
  }
  if (out.continue === false && ENDS_THE_TURN.has(event)) return { decision: "block", reason: String(out.stopReason ?? "continue: false") };
  const pd = specific.permissionDecision;
  if (named && ASKS_PERMISSION.has(event) && (pd === "allow" || pd === "deny" || pd === "ask" || pd === "defer")) {
    return { decision: pd, reason: String(specific.permissionDecisionReason ?? "") };
  }
  if (named && event === "PermissionRequest") {
    const request = specific.decision as { behavior?: unknown; message?: unknown } | null | undefined;
    const behavior = request?.behavior;
    if (behavior === "allow" || behavior === "deny") return { decision: behavior, reason: String(request?.message ?? "") };
  }
  if (out.decision === "block") return { decision: CANNOT_STOP.has(event) ? "pass" : "block", reason: CANNOT_STOP.has(event) ? noStop : String(out.reason ?? "") };
  if (out.decision === "approve" && event === "PreToolUse") return { decision: "allow", reason: String(out.reason ?? "") }; // the old name for allow
  if (out.continue === false) return { decision: "pass", reason: `"continue": false ends Claude's turn, but it does not block ${event}` };
  return { decision: "pass", reason: failed };
}

function runLocal(input: FireTestInput, cwd: string, payload: Record<string, unknown>): FireTestResult {
  const started = Date.now();
  const r = spawnSync("sh", ["-c", input.command], {
    cwd,
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: Math.ceil((input.timeoutSec ?? 30) * 1000), // spawnSync refuses a fraction of a millisecond
    killSignal: "SIGKILL", // a hook can trap the default SIGTERM and run on past its limit
    env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  // A hook may exit without reading its input. The pipe then breaks, which is no failure of the hook.
  const unread = (r.error as NodeJS.ErrnoException | undefined)?.code === "EPIPE" && r.status !== null;
  const error = unread ? undefined : r.error;
  const timedOut = error !== undefined || r.signal !== null;
  return {
    ok: !timedOut,
    exitCode: r.status,
    ...decodeDecision(r.status, stdout, stderr, input.event),
    stdout,
    stderr,
    durationMs: Date.now() - started,
    sandbox: "local",
    ...(timedOut ? { error: error?.message ?? `killed by ${r.signal}` } : {}),
  };
}

/**
 * Files the command names, as [path on this machine, path in the VM]; the command is rewritten to match.
 * `inHome` holds the files named through `~` or `$HOME`, which are not uploaded: the home folder is private.
 */
export function stageFiles(command: string, cwd: string): { files: [string, string][]; vmCommand: string; inHome: string[] } {
  const files: [string, string][] = [];
  const inHome: string[] = [];
  let vmCommand = command.replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, "/home/user/project");
  const outside: string[] = []; // folders outside the project; each gets its own in the VM, so same-named scripts stay apart
  const words = new Set(command.match(SHELL_WORD));
  for (const raw of words) {
    const word = unquote(raw);
    const token = word.replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, cwd);
    if (!token || token.startsWith("-")) continue;
    const fromHome = token.match(/^(?:~|\$HOME|\$\{HOME\})\/(.+)/)?.[1];
    if (fromHome && existsSync(join(homedir(), fromHome))) inHome.push(word);
    const local = isAbsolute(token) ? token : resolve(cwd, token);
    if (!existsSync(local)) {
      if (/[\s"']/.test(word)) word.match(SHELL_WORD)?.forEach((w) => words.add(w)); // sh -c '...' holds a command of its own
      continue;
    }
    if (/^\/((usr\/)?s?bin|dev)\//.test(local)) continue; // the VM has its own /bin/sh, /usr/bin/env, /dev/null and so on
    const rel = relative(cwd, local);
    const inProject = !rel.startsWith("..") && !isAbsolute(rel);
    if (!inProject && !outside.includes(dirname(local))) outside.push(dirname(local));
    const vmPath = inProject ? `/home/user/project/${rel}` : `/home/user/hook/${outside.indexOf(dirname(local))}/${basename(local)}`;
    // The project folder itself is made in the VM; any other folder still fails with a read error.
    if (rel && !files.some(([l]) => l === local)) files.push([local, vmPath]);
    const quote = raw === token ? "" : raw.startsWith('"') ? '"' : "'";
    if (isAbsolute(token)) vmCommand = vmCommand.split(raw).join(quote + vmPath + quote);
  }
  return { files, vmCommand, inHome };
}

interface E2BSandbox {
  sandboxId: string;
  files: { write(path: string, data: string): Promise<unknown> };
  commands: { run(cmd: string, opts: { timeoutMs: number }): Promise<{ exitCode: number; stdout: string; stderr: string }> };
  kill(): Promise<unknown>;
}

async function runE2B(input: FireTestInput, cwd: string, payload: Record<string, unknown>): Promise<FireTestResult> {
  const started = Date.now();
  const fail = (error: string): FireTestResult => ({
    ok: false, exitCode: null, decision: "pass", reason: "", stdout: "", stderr: "", durationMs: Date.now() - started, sandbox: "e2b", error,
  });
  const { files, vmCommand, inHome } = stageFiles(input.command, cwd);
  // In the VM the script would be missing, and a missing guard reads as a pass.
  if (inHome.length > 0) return fail(`${inHome.join(", ")} is in your home folder, which is not uploaded; nothing was run. To upload that file, write its full path`);
  if (!process.env.E2B_API_KEY) return fail("E2B_API_KEY is not set");
  let Sandbox: { create(opts: { timeoutMs: number }): Promise<E2BSandbox> };
  try {
    const pkg = "e2b"; // a variable, so the build never requires the optional package
    ({ Sandbox } = (await import(pkg)) as { Sandbox: typeof Sandbox });
  } catch {
    return fail("the optional `e2b` package is not installed (npm install e2b)");
  }
  let sbx: E2BSandbox | null = null;
  try {
    const t0 = Date.now();
    sbx = await Sandbox.create({ timeoutMs: 120_000 });
    const coldStartMs = Date.now() - t0;
    for (const [local, vmPath] of files) await sbx.files.write(vmPath, readFileSync(local, "utf8"));
    await sbx.files.write("/home/user/payload.json", JSON.stringify({ ...payload, cwd: "/home/user/project" }));
    const quoted = vmCommand.replace(/'/g, `'\\''`);
    const chmod = files.length ? `chmod +x ${files.map(([, vmPath]) => `'${vmPath}'`).join(" ")} && ` : "";
    const script = `mkdir -p /home/user/project && cd /home/user/project && ${chmod}CLAUDE_PROJECT_DIR=/home/user/project sh -c '${quoted}' < /home/user/payload.json`;
    let exitCode: number;
    let stdout: string;
    let stderr: string;
    try {
      ({ exitCode, stdout, stderr } = await sbx.commands.run(script, { timeoutMs: (input.timeoutSec ?? 30) * 1000 }));
    } catch (e) {
      // The SDK throws on a non-zero exit; the error carries the same fields.
      const ce = e as { exitCode?: number; stdout?: string; stderr?: string; message?: string };
      if (typeof ce.exitCode !== "number") throw e;
      ({ exitCode, stdout = "", stderr = "" } = ce as { exitCode: number; stdout?: string; stderr?: string });
    }
    return {
      ok: true,
      exitCode,
      ...decodeDecision(exitCode, stdout, stderr, input.event),
      stdout,
      stderr,
      durationMs: Date.now() - started,
      sandbox: "e2b",
      coldStartMs,
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  } finally {
    await sbx?.kill().catch(() => undefined); // Intentionally silent: the VM also expires on its own timeout.
  }
}

/** Fire one hook with a synthetic event and report what it decided. Never throws. */
export async function fireTest(input: FireTestInput): Promise<FireTestResult> {
  const cwd = resolve(input.cwd ?? process.cwd());
  const payload = buildPayload(input, cwd);
  const event = String(payload.hook_event_name);
  if (!VALID_EVENTS.has(event)) {
    const error = `Claude Code has no event "${event}", so this hook would never run; nothing was run`;
    return { ok: false, exitCode: null, decision: "pass", reason: "", stdout: "", stderr: "", durationMs: 0, sandbox: input.sandbox ?? "local", error };
  }
  const result = input.sandbox === "e2b" ? await runE2B(input, cwd, payload) : runLocal(input, cwd, payload);
  appendRunLog("fire-test", {
    event: payload.hook_event_name,
    sandbox: result.sandbox,
    decision: result.decision,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    ...(result.coldStartMs !== undefined ? { coldStartMs: result.coldStartMs } : {}),
  });
  return result;
}
