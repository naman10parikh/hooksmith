import { describe, it, expect } from "vitest";
import { resolve } from "path";
import { LOG_PATH } from "../src/run-log.js";

describe("run-log", () => {
  it("code run from src/ logs inside this checkout, not in the folder above it", () => {
    expect(LOG_PATH).toBe(resolve(__dirname, "../logs/run-log.jsonl"));
  });
});
