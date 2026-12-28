/**
 * hooksmith linter — reads an existing settings.json and reports violations.
 *
 * Violations:
 *   - Unknown event names (typos like "preToolUse" instead of "PreToolUse")
 *   - Unknown handler types, and handlers missing their required field (command, url, prompt, server+tool)
 *   - PreToolUse Bash hooks missing `timeout` (they run before EVERY tool call)
 *   - Timeouts written in milliseconds (Claude Code reads seconds, so 3000 means 50 minutes)
 *   - Hook script paths that don't exist on disk
 *   - Hook scripts that aren't executable (POSIX only — skipped on Windows)
 *   - Empty hooks arrays
 *   - Malformed HookMatcher shape (missing `hooks` key), or a hooks block that is not an object
 */

import { existsSync, accessSync, constants } from "fs";
import { homedir } from "os";
import { basename, dirname, join, resolve } from "path";

// ── Types ──────────────────────────────────────────────────────────────────

export type LintSeverity = "error" | "warning" | "info";

export interface LintViolation {
  severity: LintSeverity;
  code: string;
  message: string;
  path: string; // JSON path like "hooks.PreToolUse[0].hooks[1].command"
}

export interface LintResult {
  violations: LintViolation[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

// ── Known event names ──────────────────────────────────────────────────────

// Every event Claude Code fires, as of 24 December 2026: code.claude.com/docs/en/hooks (35 events). The settings
// schema at json.schemastore.org/claude-code-settings.json can trail that page (it had 31 in October 2026).
export const VALID_EVENTS = new Set([
  "Setup",
  "SessionStart",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
  "TaskCreated",
  "TaskCompleted",
  "TeammateIdle",
  "Notification",
  "MessageDisplay",
  "InstructionsLoaded",
  "ConfigChange",
  "CwdChanged",
  "DirectoryAdded",
  "FileChanged",
  "WorktreeCreate",
  "WorktreeRemove",
  "PreCompact",
  "PostCompact",
  "PreModelSwitch",
  "PostModelSwitch",
  "Elicitation",
  "ElicitationResult",
  "SessionEnd",
  "PreSkillShellCommand",
  "Interrupt",
]);

// Handler types and the field each one requires (from the same schema).
const REQUIRED_FIELDS = new Map<unknown, string[]>([
  ["command", ["command"]],
  ["http", ["url"]],
  ["mcp_tool", ["server", "tool"]],
  ["prompt", ["prompt"]],
  ["agent", ["prompt"]],
]);

/** Claude Code's default hook timeout, in seconds. A larger value was almost always meant as milliseconds. */
const DEFAULT_TIMEOUT_SECONDS = 600;

/** One word of a shell command: quotes and "\ " hold it together; a space or an operator such as ";" ends it. */
export const SHELL_WORD = /(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'\\;&|<>()])+/g;

/** The word without its quotes and escapes, as the shell passes it on. */
export const unquote = (word: string): string =>
  word.replace(/\\(.)|"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_, escaped?: string, double?: string, single?: string) =>
    escaped ?? double?.replace(/\\(["\\$`])/g, "$1") ?? single ?? "");

// ── Linter ─────────────────────────────────────────────────────────────────

/** The project a settings file belongs to. None for the user-wide ~/.claude/ or a file outside a .claude/ folder. */
export function projectRootOf(settingsPath: string): string | undefined {
  const dir = dirname(resolve(settingsPath));
  const root = dirname(dir);
  return basename(dir) === ".claude" && root !== homedir() ? root : undefined;
}

/** With `projectRoot`, scripts named as "$CLAUDE_PROJECT_DIR/..." are checked on disk too. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lintHooksBlock(hooksBlock: Record<string, any>, projectRoot?: string): LintResult {
  const violations: LintViolation[] = [];

  function add(
    severity: LintSeverity,
    code: string,
    message: string,
    path: string,
  ): void {
    violations.push({ severity, code, message, path });
  }

  const isBlock = typeof hooksBlock === "object" && hooksBlock !== null && !Array.isArray(hooksBlock);
  if (!isBlock) {
    add("error", "INVALID_MATCHERS", "Expected an object at hooks: event names, each with an array of HookMatchers", "hooks");
  }

  for (const [event, matchers] of Object.entries(isBlock ? hooksBlock : {})) {
    const eventPath = `hooks.${event}`;

    // Unknown event name
    if (!VALID_EVENTS.has(event)) {
      add(
        "error",
        "UNKNOWN_EVENT",
        `Unknown hook event "${event}". Valid events: ${[...VALID_EVENTS].join(", ")}`,
        eventPath,
      );
      continue;
    }

    if (!Array.isArray(matchers)) {
      add(
        "error",
        "INVALID_MATCHERS",
        `Expected array of HookMatchers at ${eventPath}`,
        eventPath,
      );
      continue;
    }

    for (let mi = 0; mi < matchers.length; mi++) {
      const matcher = matchers[mi];
      const matcherPath = `${eventPath}[${mi}]`;

      if (typeof matcher !== "object" || matcher === null) {
        add("error", "INVALID_MATCHER_SHAPE", "HookMatcher must be an object", matcherPath);
        continue;
      }

      if (!Array.isArray(matcher.hooks)) {
        add(
          "error",
          "MISSING_HOOKS_ARRAY",
          "HookMatcher missing `hooks` array",
          matcherPath,
        );
        continue;
      }

      if (matcher.hooks.length === 0) {
        add(
          "warning",
          "EMPTY_HOOKS_ARRAY",
          "Empty hooks array — this matcher does nothing",
          `${matcherPath}.hooks`,
        );
      }

      for (let hi = 0; hi < matcher.hooks.length; hi++) {
        const hook = matcher.hooks[hi];
        const hookPath = `${matcherPath}.hooks[${hi}]`;

        const required = REQUIRED_FIELDS.get(hook?.type); // the entry can be null
        if (!required) {
          add(
            "error",
            "INVALID_HOOK_TYPE",
            `Hook type ${JSON.stringify(hook?.type)} is not supported. Valid types: ${[...REQUIRED_FIELDS.keys()].join(", ")}.`,
            `${hookPath}.type`,
          );
          continue;
        }

        if (typeof hook.timeout === "number" && hook.timeout > DEFAULT_TIMEOUT_SECONDS) {
          add(
            "warning",
            "TIMEOUT_IN_MILLISECONDS",
            `Timeout ${hook.timeout} is read as seconds (${Math.round(hook.timeout / 60)} minutes). If you meant milliseconds, use ${Math.max(1, Math.round(hook.timeout / 1000))}.`,
            `${hookPath}.timeout`,
          );
        }

        if (hook.type !== "command") {
          for (const field of required) {
            if (typeof hook[field] !== "string" || hook[field].trim() === "") {
              add("error", "MISSING_FIELD", `A "${hook.type}" hook needs a "${field}" string`, `${hookPath}.${field}`);
            }
          }
          continue; // the script checks below apply to command hooks only
        }

        if (typeof hook.command !== "string" || hook.command.trim() === "") {
          add("error", "MISSING_COMMAND", "Hook is missing a command string", `${hookPath}.command`);
          continue;
        }

        // Check for timeout on PreToolUse Bash hooks
        if (
          event === "PreToolUse" &&
          (matcher.matcher === "Bash" || !matcher.matcher) &&
          hook.timeout === undefined
        ) {
          add(
            "warning",
            "MISSING_TIMEOUT",
            `PreToolUse Bash hook should specify a timeout in seconds (e.g., 5) to avoid blocking all tool calls`,
            `${hookPath}.timeout`,
          );
        }

        // Extract the script path from the command (first token, handling "node /path" etc.)
        const scriptPath = extractScriptPath(hook.command, projectRoot);
        if (scriptPath) {
          if (!existsSync(scriptPath)) {
            add(
              "error",
              "SCRIPT_NOT_FOUND",
              `Hook script does not exist: ${scriptPath}`,
              `${hookPath}.command`,
            );
          } else if (process.platform !== "win32") {
            // Check executability (skip for a script that node, bash or another program reads)
            if (!RUNNER.test(hook.command.trim())) {
              try {
                accessSync(scriptPath, constants.X_OK);
              } catch {
                add(
                  "error",
                  "SCRIPT_NOT_EXECUTABLE",
                  `Hook script is not executable: ${scriptPath} (run: chmod +x ${scriptPath})`,
                  `${hookPath}.command`,
                );
              }
            }
          }
        }
      }
    }
  }

  return {
    violations,
    errorCount: violations.filter((v) => v.severity === "error").length,
    warningCount: violations.filter((v) => v.severity === "warning").length,
    infoCount: violations.filter((v) => v.severity === "info").length,
  };
}

/** A program that reads the script named after it, so the script itself need not be executable. */
const RUNNER = /^(?:(?:\/usr\/bin\/env|\/bin|\/usr\/bin)[ /]+)?(?:node|bun|bash|sh|zsh|python3?|ruby|perl)\s+/;

/**
 * Extracts the file-system path from a hook command string.
 * Handles:
 *   "/path/to/script.sh"           → "/path/to/script.sh"
 *   "node /path/to/script.js"      → "/path/to/script.js"
 *   '"$CLAUDE_PROJECT_DIR"/x.sh'   → "<project>/x.sh", when the project is known
 *   "bash ~/.claude/hooks/x.sh"    → "<home>/.claude/hooks/x.sh"
 *   "npx prettier --write ..."     → null (npx invocations are not checked)
 *   "bash -c '...'"                → null
 */
export function extractScriptPath(command: string, projectRoot?: string): string | null {
  const script = command.trim().replace(RUNNER, "");
  const word = script.match(SHELL_WORD)?.[0] ?? "";
  if (!script.startsWith(word)) return null;
  // The one variable at the start that is known here; the shell would expand or unquote anything else first, so that is not checked.
  const start = word.match(/^("?)(?:\$(CLAUDE_PROJECT_DIR|HOME)|\$\{(CLAUDE_PROJECT_DIR|HOME)\}|~)(?="?\/)/);
  const rest = word.slice(start?.[0].length ?? 0);
  if (/[$`*?]/.test(rest) || start?.[0] === '"~') return null;
  if (!start) return unquote(word).startsWith("/") ? unquote(word) : null;
  const folder = (start[2] ?? start[3]) === "CLAUDE_PROJECT_DIR" ? projectRoot : homedir();
  return folder ? join(folder, unquote(`${start[1]}${rest}`)) : null;
}

// ── Formatter ─────────────────────────────────────────────────────────────

export function formatLintResult(result: LintResult): string {
  if (result.violations.length === 0) {
    return "✓ hooks block: 0 violations";
  }

  const lines: string[] = [];
  for (const v of result.violations) {
    const icon = v.severity === "error" ? "✗" : v.severity === "warning" ? "⚠" : "ℹ";
    lines.push(`${icon} [${v.code}] ${v.path}\n  ${v.message}`);
  }
  lines.push(
    `\n${result.errorCount} error(s), ${result.warningCount} warning(s), ${result.infoCount} info(s)`,
  );
  return lines.join("\n");
}
