#!/usr/bin/env node
/**
 * hooksmith MCP server — exposes hook-generate and hook-lint as MCP tools
 * via the stdio JSON-RPC protocol used by Claude Code's MCP integration.
 *
 * Tools:
 *   hook_generate  — generate a hooks block for a project root
 *   hook_lint      — lint an existing settings.json hooks block
 *   hook_test      — fire one hook with a synthetic event and decode its decision (local or E2B)
 *
 * Protocol: MCP 2024-11-05 (JSON-RPC 2.0 over stdio)
 * Zero runtime dependencies — uses only Node built-ins + hooksmith's own modules.
 */

import { generateHooksBlock, detectProjectType } from "./generator.js";
import { lintHooksBlock, formatLintResult, projectRootOf } from "./linter.js";
import { appendRunLog } from "./run-log.js";
import { fireTest, type FireTestInput } from "./fire-test.js";
import { readFileSync } from "fs";
import { resolve } from "path";

// ── MCP wire types (minimal subset we actually use) ───────────────────────

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null; // null when the line has no id to answer to
  result?: unknown;
  error?: { code: number; message: string };
}

// ── Server metadata ────────────────────────────────────────────────────────

const SERVER_INFO = {
  name: "hooksmith",
  version: "0.1.0",
};

const TOOLS = [
  {
    name: "hook_generate",
    description:
      "Generate a Claude Code settings.json hooks block for a project. " +
      "Auto-detects project type (nextjs|node|python|generic). " +
      "Returns the JSON hooks block ready to merge into settings.json.",
    inputSchema: {
      type: "object",
      properties: {
        projectRoot: {
          type: "string",
          description: "Absolute path to the project root directory",
        },
        projectType: {
          type: "string",
          enum: ["nextjs", "node", "python", "generic"],
          description: "Override auto-detected project type (optional)",
        },
        recipes: {
          type: "array",
          items: { type: "string" },
          description:
            "Recipe IDs to include. Omit for all defaults. " +
            "Options: session-start, compact-restore, pre-tool-block, " +
            "post-write-format, post-push-verify, audit-log, pre-compact-flush, " +
            "task-gate, rate-limit-recover, session-end-log",
        },
      },
      required: ["projectRoot"],
    },
  },
  {
    name: "hook_lint",
    description:
      "Lint an existing Claude Code settings.json hooks block. " +
      "Reports violations: unknown events, missing scripts, missing timeouts, etc. " +
      "Returns a structured result with errorCount, warningCount, and violation list.",
    inputSchema: {
      type: "object",
      properties: {
        settingsPath: {
          type: "string",
          description:
            "Absolute path to the settings.json file to lint. " +
            "Defaults to .claude/settings.json in current directory.",
        },
      },
      required: ["settingsPath"],
    },
  },
  {
    name: "hook_test",
    description:
      "Fire one hook the way Claude Code would: send it a synthetic event as JSON on stdin and decode its " +
      "decision (block, deny, ask, allow, defer or pass) from its exit code and output. " +
      "Set sandbox to \"e2b\" to run it inside a fresh E2B microVM instead of this machine.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The hook command, as written in settings.json" },
        event: { type: "string", description: "Hook event to simulate (default PreToolUse)" },
        toolName: { type: "string", description: "Tool name for tool events (default Bash)" },
        toolInput: { type: "object", description: "Tool arguments, e.g. { \"command\": \"rm -rf /\" }" },
        cwd: { type: "string", description: "Project directory the hook runs in" },
        sandbox: { type: "string", enum: ["local", "e2b"], description: "Where to run it (default local)" },
      },
      required: ["command"],
    },
  },
];

/** Refuse an argument we would not read: a mistyped "sandbox" would run an untrusted hook here, and a mistyped "settingsPath" would lint another file. */
function checkArguments(toolName: string, params: Record<string, unknown>): void {
  const known = new Map<string, { type: string }>(Object.entries(TOOLS.find((t) => t.name === toolName)?.inputSchema.properties ?? {}));
  for (const [key, value] of Object.entries(params)) {
    if (!known.has(key)) throw new Error(`unknown argument "${key}": ${toolName} takes ${[...known.keys()].join(", ")}; nothing was run`);
    if (known.get(key)?.type === "string" && value != null && typeof value !== "string") throw new Error(`${key} must be a string; nothing was run`);
  }
}

async function handleHookTest(params: Record<string, unknown>): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const command = params["command"];
  if (typeof command !== "string" || command.trim() === "") throw new Error("command must be a non-empty string; nothing was run");
  checkArguments("hook_test", params);
  const input: FireTestInput = { command };
  if (typeof params["event"] === "string") input.event = params["event"];
  if (typeof params["toolName"] === "string") input.toolName = params["toolName"];
  const toolInput = params["toolInput"];
  if (toolInput != null) {
    // Refuse what we cannot read: firing the default input instead would report on a case nobody asked for.
    if (typeof toolInput !== "object" || Array.isArray(toolInput)) throw new Error("toolInput must be a JSON object; nothing was run");
    input.toolInput = toolInput as Record<string, unknown>;
  }
  if (typeof params["cwd"] === "string") input.cwd = params["cwd"];
  if (params["sandbox"] === "e2b") input.sandbox = "e2b";
  else if (params["sandbox"] != null && params["sandbox"] !== "local") throw new Error('sandbox must be "local" or "e2b"; nothing was run');
  const r = await fireTest(input);
  return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
}

// ── Tool handlers ──────────────────────────────────────────────────────────

function handleHookGenerate(
  params: Record<string, unknown>,
): { content: Array<{ type: "text"; text: string }> } {
  checkArguments("hook_generate", params);
  const projectRoot = resolve(String(params["projectRoot"] ?? "."));
  const detectedType = detectProjectType(projectRoot);
  const projectType =
    (params["projectType"] as string | undefined) ?? detectedType;

  const rawRecipes = params["recipes"];
  const recipes =
    Array.isArray(rawRecipes) && rawRecipes.length > 0
      ? (rawRecipes as string[])
      : (["all"] as ["all"]);

  const block = generateHooksBlock({
    projectType: projectType as "nextjs" | "node" | "python" | "generic",
    recipes: recipes as Parameters<typeof generateHooksBlock>[0]["recipes"],
  });

  appendRunLog("mcp-generate", { projectRoot, projectType, detectedType });

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ hooks: block }, null, 2),
      },
    ],
  };
}

function handleHookLint(
  params: Record<string, unknown>,
): { content: Array<{ type: "text"; text: string }> } {
  checkArguments("hook_lint", params);
  const settingsPath = resolve(String(params["settingsPath"] ?? ".claude/settings.json"));

  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: "text", text: `Error reading ${settingsPath}: ${msg}` }],
    };
  }

  const hooksBlock = settings?.["hooks"] as Record<string, unknown> | undefined;
  if (!hooksBlock) {
    return {
      content: [{ type: "text", text: `No "hooks" key found in ${settingsPath}` }],
    };
  }

  const result = lintHooksBlock(hooksBlock as Record<string, unknown>, projectRootOf(settingsPath));
  appendRunLog("mcp-lint", {
    settingsPath,
    errorCount: result.errorCount,
    warningCount: result.warningCount,
  });

  return {
    content: [
      {
        type: "text",
        text: formatLintResult(result),
      },
    ],
  };
}

// ── JSON-RPC dispatcher ────────────────────────────────────────────────────

function respond(id: string | number, result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result } as JsonRpcResponse);
}

function respondError(id: string | number | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } } as JsonRpcResponse);
}

function dispatch(req: JsonRpcRequest): string {
  const { id, method, params = {} } = req;

  switch (method) {
    case "initialize":
      return respond(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });

    case "tools/list":
      return respond(id, { tools: TOOLS });

    case "tools/call": {
      const toolName = params["name"] as string | undefined;
      const toolArgs = (params["arguments"] ?? {}) as Record<string, unknown>;

      if (toolName === "hook_generate") {
        return respond(id, handleHookGenerate(toolArgs));
      }
      if (toolName === "hook_lint") {
        return respond(id, handleHookLint(toolArgs));
      }
      return respondError(id, -32601, `Unknown tool: ${toolName}`);
    }

    default:
      return respondError(id, -32601, `Method not found: ${method}`);
  }
}

// ── stdio transport ────────────────────────────────────────────────────────

let pending = 0;
let closed = false;
/** Leaves once every answer is out: process.exit alone cuts a long one short. */
const exitWhenSent = (): boolean => process.stdout.write("", () => process.exit(0));

function onLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    process.stdout.write(
      respondError(null, -32700, "Parse error") + "\n",
    );
    return;
  }
  // JSON, but no request: null, 12, [], or an object without a method name or a usable id.
  if (typeof req?.method !== "string" || !["string", "number", "undefined"].includes(typeof req.id)) {
    process.stdout.write(respondError(null, -32600, "Invalid Request") + "\n");
    return;
  }
  if (req.id === undefined) return; // a notification, such as notifications/cancelled, gets no answer

  if (req.method === "tools/call" && req.params?.["name"] === "hook_test") {
    const toolArgs = (req.params["arguments"] ?? {}) as Record<string, unknown>;
    pending++;
    void handleHookTest(toolArgs)
      .then((result) => process.stdout.write(respond(req.id, result) + "\n"))
      .catch((err: unknown) => process.stdout.write(respondError(req.id, -32603, err instanceof Error ? err.message : String(err)) + "\n"))
      .finally(() => {
        pending--;
        if (closed && pending === 0) exitWhenSent();
      });
    return;
  }

  let out: string;
  try {
    out = dispatch(req);
  } catch (err) {
    // One bad call must not take the server down with it.
    out = respondError(req.id, -32603, err instanceof Error ? err.message : String(err));
  }
  process.stdout.write(out + "\n");
}

// Split at the newline only: node:readline also ends a line at U+2028 and U+2029, which JSON allows inside a text.
let rest = ""; // the start of a line whose end has not come yet
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  const lines = (rest + chunk).split("\n");
  rest = lines.pop() ?? "";
  lines.forEach(onLine);
});
process.stdin.on("end", () => {
  onLine(rest);
  closed = true;
  if (pending === 0) exitWhenSent(); // otherwise exit once the last async tool call answers
});
