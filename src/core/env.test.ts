import { describe, expect, it } from "vitest";
import { DEFAULT_OPENROUTER_MODEL, EnvError, parseEnv } from "./env";

// Placeholder values only. None of them is a real credential.
const DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/db";

describe("parseEnv", () => {
  it("accepts a DATABASE_URL and leaves the OpenRouter key unset", () => {
    const env = parseEnv({ DATABASE_URL });

    expect(env.DATABASE_URL).toBe(DATABASE_URL);
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it("names DATABASE_URL in the error when it is missing", () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it("refuses a valid URL that is not a Postgres URL", () => {
    expect(() =>
      parseEnv({ DATABASE_URL: "http://127.0.0.1:5432/db" }),
    ).toThrow(/DATABASE_URL/);
  });

  it("accepts the postgresql:// form of the URL", () => {
    const url = "postgresql://user:pass@127.0.0.1:5432/db";

    expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("treats an empty DATABASE_URL as missing", () => {
    expect(() => parseEnv({ DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
  });

  it("never shows the value of an invalid variable in the error", () => {
    const badValue = "this-value-must-not-leak";

    let message = "";
    try {
      parseEnv({ DATABASE_URL: badValue });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(/DATABASE_URL/);
    expect(message).not.toContain(badValue);
  });

  it("falls back to the default model when OPENROUTER_MODEL is absent", () => {
    expect(parseEnv({ DATABASE_URL }).OPENROUTER_MODEL).toBe(
      "anthropic/claude-sonnet-5.5",
    );
    expect(DEFAULT_OPENROUTER_MODEL).toBe("anthropic/claude-sonnet-5.5");
  });

  it("falls back to the default model when OPENROUTER_MODEL is empty", () => {
    expect(
      parseEnv({ DATABASE_URL, OPENROUTER_MODEL: "" }).OPENROUTER_MODEL,
    ).toBe(DEFAULT_OPENROUTER_MODEL);
  });

  it("keeps the model the owner chose", () => {
    const env = parseEnv({
      DATABASE_URL,
      OPENROUTER_MODEL: "example/other-model",
    });

    expect(env.OPENROUTER_MODEL).toBe("example/other-model");
  });

  it("treats an empty OPENROUTER_API_KEY as not set", () => {
    expect(
      parseEnv({ DATABASE_URL, OPENROUTER_API_KEY: "" }).OPENROUTER_API_KEY,
    ).toBeUndefined();
  });

  it("passes a non-empty OPENROUTER_API_KEY through", () => {
    const env = parseEnv({
      DATABASE_URL,
      OPENROUTER_API_KEY: "placeholder-not-a-key",
    });

    expect(env.OPENROUTER_API_KEY).toBe("placeholder-not-a-key");
  });
});
