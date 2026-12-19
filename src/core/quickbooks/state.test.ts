import { describe, expect, it } from "vitest";
import { createState, statesMatch } from "./state";

describe("createState", () => {
  it("returns a random, URL-safe value of at least 32 bytes", () => {
    const state = createState();

    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(state, "base64url").length).toBeGreaterThanOrEqual(32);
  });

  it("never repeats", () => {
    const states = new Set(Array.from({ length: 200 }, () => createState()));

    expect(states.size).toBe(200);
  });
});

describe("statesMatch", () => {
  it("accepts the same value", () => {
    const state = createState();

    expect(statesMatch(state, state)).toBe(true);
  });

  it("refuses a different value of the same length", () => {
    expect(statesMatch("a".repeat(43), "b".repeat(43))).toBe(false);
  });

  it("refuses a value of another length without throwing", () => {
    // crypto.timingSafeEqual throws on different lengths, so the length is checked first.
    expect(statesMatch("a".repeat(43), "a".repeat(42))).toBe(false);
    expect(statesMatch("a".repeat(43), "a".repeat(44))).toBe(false);
  });

  it.each([
    ["no cookie", undefined, "x".repeat(43)],
    ["no state in the URL", "x".repeat(43), undefined],
    ["null in the URL", "x".repeat(43), null],
    ["both missing", undefined, undefined],
    ["both empty", "", ""],
    ["an empty cookie", "", "x"],
  ])("refuses when there is %s", (_name, expected, received) => {
    expect(statesMatch(expected, received)).toBe(false);
  });
});
