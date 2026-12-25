import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { DEFAULT_RECIPES, RECIPE_EVENT, generateHooksBlock, type RecipeId } from "../src/generator.js";

interface CatalogRecipe {
  id: string;
  event: string;
  matcher: string | null;
  scripts?: string[];
  command?: string;
  invokedVia?: string;
  timeout?: number;
  projectTypes: string[];
}

const { recipes } = JSON.parse(readFileSync(resolve(__dirname, "../catalog/recipes.json"), "utf8")) as { recipes: CatalogRecipe[] };

describe("catalog/recipes.json describes what src/generator.ts emits", () => {
  it("lists the same recipes", () => {
    expect(recipes.map((r) => r.id).sort()).toEqual(Object.keys(RECIPE_EVENT).sort());
  });

  for (const r of recipes) {
    it(`${r.id}: same event, matcher, commands and timeout`, () => {
      const commands = r.command ? [r.command] : (r.scripts ?? []).map((s) => `${r.invokedVia ? `${r.invokedVia} ` : ""}/hooks/${s}`);
      const hooks = commands.map((command) => ({ type: "command", command, ...(r.timeout === undefined ? {} : { timeout: r.timeout }) }));
      const block = generateHooksBlock({ projectType: "generic", recipes: [r.id as RecipeId], hooksDir: "/hooks" });
      expect(block).toEqual({ [r.event]: [{ ...(r.matcher === null ? {} : { matcher: r.matcher }), hooks }] });
    });
  }

  // projectTypes says which types a recipe suits, so it may name more types than the defaults use, never fewer.
  for (const [type, ids] of Object.entries(DEFAULT_RECIPES)) {
    it(`every ${type} default recipe is listed as suiting ${type}`, () => {
      const suited = recipes.filter((r) => r.projectTypes.includes(type)).map((r) => r.id);
      expect(ids.filter((id) => !suited.includes(id))).toEqual([]);
    });
  }
});
