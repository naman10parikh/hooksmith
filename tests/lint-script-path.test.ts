import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { extractScriptPath, lintHooksBlock } from "../src/linter.js";

const codes = (command: string): string[] =>
  lintHooksBlock({ Stop: [{ hooks: [{ type: "command", command }] }] }).violations.map((v) => v.code);

describe("the script path is read as the shell reads it", () => {
  it("finds a script with an escaped space, or with an operator right after it", () => {
    const dir = mkdtempSync(join(tmpdir(), "hooksmith path "));
    writeFileSync(join(dir, "log.sh"), "#!/bin/sh\n", { mode: 0o755 });
    const escaped = join(dir, "log.sh").replace(/ /g, "\\ ");
    expect(codes(escaped)).toEqual([]);
    expect(codes(`${escaped}; exit 0`)).toEqual([]);
    expect(codes(`node ${escaped}||true`)).toEqual([]);
  });

  it("does not guess at a path with a variable in it", () => {
    expect(extractScriptPath("/home/$USER/hooks/log.sh")).toBeNull();
  });

  it("still reports a script that is missing", () => {
    expect(codes("/absolutely/nonexistent/hook.sh; exit 0")).toEqual(["SCRIPT_NOT_FOUND"]);
  });
});
