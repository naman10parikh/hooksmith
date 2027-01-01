@AGENTS.md

# Hooksmith — Claude Code operating rules

> One repo = one agent-native harness. Hooksmith owns the "lifecycle hooks" component.
> See `identity/SOUL.md` for identity and `catalog/recipes.json` for the recipe catalog.

## The 3-artifact protocol

1. **The task description** — the approach before any code change
2. **The work queue** (the maintainer keeps it outside the public repository): CLAIM → WORK → CLOSE with evidence. If you were not given it, skip this step and do not create one.
3. **The implementation log** (kept with the maintainer) — append `{did / why / evidence / next}` on every meaningful action. If you were not given it, put the same four points in the pull request.

## The Four Things (Karpathy — before/during ANY code change)

1. **Think before coding** — state assumptions; surface tradeoffs; present options
2. **Simplicity first** — minimum code; nothing speculative; no single-use abstractions
3. **Surgical changes** — touch only what the task requires; delete nothing the task does not need removed
4. **Goal-driven** — a `verify:` per step; loop until verified, not until it compiles

## Commit convention

`feat(generator):` · `feat(linter):` · `feat(fire-test):` · `feat(verify):` · `feat(catalog):` · `docs:` · `fix:`

Push a branch and open a pull request, not to `main`: a person reviews every change before it is merged.

## Build + test

```bash
pnpm build       # tsc → dist/
pnpm test        # vitest run (tests/ and evals/)
pnpm eval        # the golden tasks alone
pnpm verify      # build + test together (not `hooksmith verify`, which starts a real Claude session)

# CLI (dev, no build needed):
npx tsx src/cli.ts generate .
npx tsx src/cli.ts lint .claude/settings.json
npx tsx src/cli.ts test --settings=.claude/settings.json
npx tsx src/cli.ts verify          # starts a real Claude session; run it rarely
```

## In this repository

- **Hooks:** `.claude/settings.json` runs `hooks/settings-guard.mjs` after every Write or Edit, so an edit that breaks
  a hooks file is reported back at once. The run-log hooks need `dist/` (run `pnpm build`).
  Two guards in `.claude/hooks/` run before tool calls and log what they refuse to `~/.claude/hooks-logs/`.
  The settings guard also uses the linter in `dist/` when it exists, so rebuild after you change `src/linter.ts`.
- **MCP:** the root `.mcp.json` starts the published server through `npx` (safe for anyone who installs the plugin).
  To use this checkout's own build instead, run `claude --mcp-config .mcp.dev.json --strict-mcp-config`.
- **Run log:** built code and code run from `src/` (`npx tsx`, `pnpm test`) both write to `logs/run-log.jsonl` here.
- **E2B:** `hooksmith test --sandbox=e2b` reads `E2B_API_KEY` from the environment. Never print it. `pnpm test` skips the live E2B test unless `HOOKSMITH_LIVE_E2B=1` is also set, since each run boots a paid sandbox. The evals start a real Claude session only when `HOOKSMITH_LIVE_VERIFY=1` is set.

## Scope boundaries

- I emit and validate the **`hooks` key only** — not the full settings.json
- I do NOT write the hook scripts themselves (that's the harness owner's job)
- I do NOT run the target project's tests
- I DO verify the hook event pipeline fires (the infrastructure, not the scripts), and fire-test single hooks

## Reuse (don't rebuild)

- For a worked example, read this repository's `.claude/settings.json` and `hooks/settings-guard.mjs`
- A recipe lives in two places, and the `hook_generate` tool in `src/mcp-server.ts` lists its ID (no test checks that list). `src/generator.ts` (`RecipeId`, `buildRecipes`, `RECIPE_EVENT`, `DEFAULT_RECIPES`) decides what `generate` emits. `catalog/recipes.json` only describes it and feeds `recall`. Change both together; `tests/recipes.test.ts` compares them.
