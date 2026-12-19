import { describe, expect, it } from "vitest";
import { describeError } from "./error-kind";

describe("describeError", () => {
  it("gives the name and the code of a network error", () => {
    const error = Object.assign(
      new Error(
        "connect ECONNREFUSED postgres://ap:secret-pass@127.0.0.1:5432/db",
      ),
      { code: "ECONNREFUSED" },
    );

    expect(describeError(error)).toBe("Error, ECONNREFUSED");
  });

  it("finds the code on the cause, where Drizzle puts the Postgres error", () => {
    const cause = Object.assign(new Error("password authentication failed"), {
      code: "28P01",
    });
    const wrapper = new Error("Failed query: insert into t values ($1)", {
      cause,
    });
    wrapper.name = "DrizzleQueryError";

    expect(describeError(wrapper)).toBe("DrizzleQueryError, 28P01");
  });

  it("gives only the name when there is no code", () => {
    expect(describeError(new TypeError("fetch failed"))).toBe("TypeError");
  });

  it("never includes the message, the query or the URL", () => {
    const secret = "postgres://ap:secret-pass@127.0.0.1:5432/db";
    const error = Object.assign(new Error(`cannot connect to ${secret}`), {
      code: "ECONNREFUSED",
      detail: secret,
    });

    const text = describeError(error);

    expect(text).not.toContain("secret-pass");
    expect(text).not.toContain("cannot connect");
  });

  it.each([
    ["a code with spaces or text", "connection refused by the host"],
    ["a code in lower case", "econnrefused"],
    ["a very long code", "E".repeat(80)],
    ["a code that is not a string", 12345],
  ])("drops %s", (_name, code) => {
    const error = Object.assign(new Error("x"), { code });

    expect(describeError(error)).toBe("Error");
  });

  it("copes with a value that is not an error", () => {
    expect(describeError("a string")).toBe("unknown error");
    expect(describeError(undefined)).toBe("unknown error");
    expect(describeError({ code: "ECONNREFUSED" })).toBe("unknown error");
  });
});
