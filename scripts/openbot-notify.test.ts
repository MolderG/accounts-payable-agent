import { execFile, execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

// Tests for scripts/openbot-notify.sh. The script is run for real (bash, python3, curl) against
// a fake OpenBot on 127.0.0.1. The URL, the secret and every value here are made up: no test
// reaches the real OpenBot, and none can, because the real URL is not known to this repository.

const SCRIPT = fileURLToPath(new URL("./openbot-notify.sh", import.meta.url));
// Random on every run, so the values can never be mistaken for anything else on this computer.
// The process-list test below looks for them in every running process.
const SECRET = `fake-secret-${randomBytes(8).toString("hex")}`;
const URL_TOKEN = `fake-token-${randomBytes(8).toString("hex")}`;

type Received = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
};

type FakeOpenBot = {
  url: string;
  received: Received[];
  close: () => Promise<void>;
};

/** A fake OpenBot. The n-th request gets the n-th status (the last one repeats). */
async function startFakeOpenBot(
  statuses: number[],
  { delayMs = 0 }: { delayMs?: number } = {},
): Promise<FakeOpenBot> {
  const received: Received[] = [];
  // Filled in once the server listens. A 3xx answer sends curl to this same server, so a
  // redirect that is followed shows up as a second request.
  let origin = "";
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks),
      });
      const status =
        statuses[Math.min(received.length - 1, statuses.length - 1)];
      setTimeout(() => {
        const headers: Record<string, string> = {
          "content-type": "application/json",
        };
        if (status >= 300 && status < 400)
          headers.location = `${origin}/redirected`;
        response.writeHead(status, headers);
        response.end(
          JSON.stringify({ note: "body that must never be printed" }),
        );
      }, delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  return {
    url: `http://127.0.0.1:${port}/hooks/${URL_TOKEN}`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

type Result = { code: number | null; stdout: string; stderr: string };

/** Runs the script with exactly these variables and nothing else from the real environment. */
function runScript(
  env: Record<string, string | undefined>,
  { path, cwd }: { path?: string; cwd?: string } = {},
): Promise<Result> {
  // NODE_ENV is only here because the project types require it in a process environment.
  const clean: NodeJS.ProcessEnv = {
    PATH: path ? `${path}:${process.env.PATH ?? ""}` : (process.env.PATH ?? ""),
    NODE_ENV: "test",
  };
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) clean[key] = value;
  }
  return new Promise((resolve, reject) => {
    const child = spawn("bash", [SCRIPT], { env: clean, cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * Puts a wrapper in front of each external command the script runs. The wrapper writes the
 * command line it received (what `ps` would show) to a log, then runs the real command. The
 * tests read the log to prove that no command ever gets the secret or the URL as an argument.
 */
function recordCommands(names: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "notify-bin-"));
  const log = join(dir, "commands.log");
  for (const name of names) {
    const real = execFileSync("sh", ["-c", `command -v ${name}`])
      .toString()
      .trim();
    writeFileSync(
      join(dir, name),
      [
        "#!/bin/sh",
        `printf '%s' '${name}' >> '${log}'`,
        `for argument in "$@"; do printf ' %s' "$argument" >> '${log}'; done`,
        `printf '\\n' >> '${log}'`,
        `exec '${real}' "$@"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
  }
  return {
    dir,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8").split("\n").filter(Boolean)
        : [],
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const REVIEW_EVENT = {
  EVENT_NAME: "pull_request_review",
  PR_NUMBER: "42",
  EVENT_ACTION: "submitted",
  REVIEW_STATE: "changes_requested",
  DELIVERY_ID: "gh-1234567890-1",
  GITHUB_REPOSITORY: "MolderG/accounts-payable-agent",
  // The real script waits 2 seconds between attempts. The tests do not wait.
  OPENBOT_NOTIFY_RETRY_DELAY: "0",
};

const MERGED_EVENT = {
  EVENT_NAME: "pull_request",
  PR_NUMBER: "7",
  EVENT_ACTION: "closed",
  REVIEW_STATE: "",
  DELIVERY_ID: "gh-9876543210-1",
  GITHUB_REPOSITORY: "MolderG/accounts-payable-agent",
  OPENBOT_NOTIFY_RETRY_DELAY: "0",
};

describe("scripts/openbot-notify.sh", () => {
  let bot: FakeOpenBot;
  const closers: Array<() => Promise<void>> = [];

  async function fakeBot(statuses: number[], options?: { delayMs?: number }) {
    bot = await startFakeOpenBot(statuses, options);
    closers.push(bot.close);
    return bot;
  }

  const withSecrets = (event: Record<string, string>, url = bot.url) => ({
    ...event,
    OPENBOT_WEBHOOK_URL: url,
    OPENBOT_WEBHOOK_SECRET: SECRET,
  });

  /** Nothing the script prints may hold the secret or any part of the URL. */
  function expectNoLeak(result: Result) {
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain(URL_TOKEN);
    expect(output).not.toContain("127.0.0.1");
    expect(output).not.toContain("body that must never be printed");
  }

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  describe("the request", () => {
    it("posts the review event the way the OpenBot contract says", async () => {
      await fakeBot([202]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expect(result.code).toBe(0);
      expect(bot.received).toHaveLength(1);
      const [request] = bot.received;
      expect(request.method).toBe("POST");
      expect(request.url).toBe(`/hooks/${URL_TOKEN}`);
      expect(request.headers["content-type"]).toBe("application/json");
      expect(request.headers["x-openbot-delivery-id"]).toBe("gh-1234567890-1");

      const timestamp = String(request.headers["x-openbot-timestamp"]);
      expect(timestamp).toMatch(/^[0-9]{10}$/);
      // The host accepts a timestamp within 300 seconds of its own clock.
      expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(60);

      expect(request.body.length).toBeLessThan(512 * 1024);
      const payload = JSON.parse(request.body.toString("utf8"));
      expect(Object.keys(payload)).toEqual(["type", "occurredAt", "data"]);
      expect(payload.type).toBe("github.pull_request_review");
      expect(payload.occurredAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      expect(
        Math.abs(Date.parse(payload.occurredAt) - Date.now()),
      ).toBeLessThan(60_000);
      expect(Object.keys(payload.data)).toEqual([
        "pull_request",
        "repository",
        "action",
        "review_state",
      ]);
      expect(payload.data).toEqual({
        pull_request: 42,
        repository: "MolderG/accounts-payable-agent",
        action: "submitted",
        review_state: "changes_requested",
      });
    });

    it("posts the merged event without a review_state key", async () => {
      // The contract says "review state, if there is one". A merged pull request has none, so
      // the key is left out: a receiver that wants a string or nothing never sees a null.
      await fakeBot([202]);

      const result = await runScript(withSecrets(MERGED_EVENT));

      expect(result.code).toBe(0);
      const raw = bot.received[0].body.toString("utf8");
      const payload = JSON.parse(raw);
      expect(payload.type).toBe("github.pull_request_merged");
      expect(Object.keys(payload.data)).toEqual([
        "pull_request",
        "repository",
        "action",
      ]);
      expect("review_state" in payload.data).toBe(false);
      expect(raw).not.toContain("review_state");
      expect(raw).not.toContain("null");
      expect(payload.data).toEqual({
        pull_request: 7,
        repository: "MolderG/accounts-payable-agent",
        action: "closed",
      });
    });

    it("uses the project repository when GITHUB_REPOSITORY is not set", async () => {
      await fakeBot([202]);
      const withoutRepository: Record<string, string> = { ...REVIEW_EVENT };
      delete withoutRepository.GITHUB_REPOSITORY;

      const result = await runScript(withSecrets(withoutRepository));

      expect(result.code).toBe(0);
      expect(
        JSON.parse(bot.received[0].body.toString("utf8")).data.repository,
      ).toBe("MolderG/accounts-payable-agent");
    });

    it("accepts a comment review too", async () => {
      await fakeBot([202]);

      const result = await runScript(
        withSecrets({ ...REVIEW_EVENT, REVIEW_STATE: "commented" }),
      );

      expect(result.code).toBe(0);
      expect(
        JSON.parse(bot.received[0].body.toString("utf8")).data.review_state,
      ).toBe("commented");
    });

    it("signs '<timestamp>.<delivery id>.<exact body bytes>' with HMAC-SHA256", async () => {
      await fakeBot([202]);

      await runScript(withSecrets(REVIEW_EVENT));

      const [request] = bot.received;
      const timestamp = String(request.headers["x-openbot-timestamp"]);
      const expected =
        "sha256=" +
        createHmac("sha256", SECRET)
          .update(`${timestamp}.gh-1234567890-1.`)
          .update(request.body)
          .digest("hex");
      expect(request.headers["x-openbot-signature"]).toBe(expected);
      // Lower-case hex, as the contract says.
      expect(expected).toMatch(/^sha256=[0-9a-f]{64}$/);
    });

    it("does not leave the secret or the URL in the output on success", async () => {
      await fakeBot([202]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expectNoLeak(result);
      expect(result.stdout).toContain("202");
    });
  });

  describe("the answers of OpenBot", () => {
    it("treats 200 (a duplicate) as success", async () => {
      await fakeBot([200]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expect(result.code).toBe(0);
      expect(bot.received).toHaveLength(1);
      expect(result.stdout).toContain("duplicate");
      expectNoLeak(result);
    });

    it("tries again after a 503 and sends the same delivery ID, timestamp and signature", async () => {
      await fakeBot([503, 202]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expect(result.code).toBe(0);
      expect(bot.received).toHaveLength(2);
      const [first, second] = bot.received;
      for (const name of [
        "x-openbot-delivery-id",
        "x-openbot-timestamp",
        "x-openbot-signature",
      ]) {
        expect(second.headers[name]).toBe(first.headers[name]);
      }
      expect(second.body.equals(first.body)).toBe(true);
      expectNoLeak(result);
    });

    it("tries again after a 504 too", async () => {
      await fakeBot([504, 202]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expect(result.code).toBe(0);
      expect(bot.received).toHaveLength(2);
    });

    it("gives up after 3 attempts in total and says so", async () => {
      await fakeBot([503]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expect(result.code).not.toBe(0);
      expect(bot.received).toHaveLength(3);
      expect(result.stdout).toContain("503");
      expect(result.stdout).toContain("3 attempts");
      expectNoLeak(result);
    });

    it("also tries again when the network fails, with the same delivery ID", async () => {
      // Nothing listens on this port: curl cannot connect. The URL is not printed.
      const result = await runScript(
        withSecrets(REVIEW_EVENT, `http://127.0.0.1:1/hooks/${URL_TOKEN}`),
      );

      expect(result.code).not.toBe(0);
      expect(result.stdout).toContain("network");
      expect(result.stdout).toContain("3 attempts");
      expectNoLeak(result);
    });

    it.each([
      [400, "400", "body"],
      [401, "401", "signature"],
      [404, "404", "deleted"],
      [413, "413", "too large"],
      [500, "500", "unexpected"],
    ])(
      "fails on HTTP %i without trying again, says the cause and does not print the URL",
      async (status, code, cause) => {
        await fakeBot([status]);

        const result = await runScript(withSecrets(REVIEW_EVENT));

        expect(result.code).not.toBe(0);
        expect(bot.received).toHaveLength(1);
        expect(result.stdout).toContain(code);
        expect(result.stdout).toContain(cause);
        expect(result.stdout).toContain("::error::");
        expectNoLeak(result);
      },
    );

    it.each([301, 302, 303, 307, 308])(
      "does not follow a %i redirect: one request, then a failure",
      async (status) => {
        // The answer points to this same fake server. A script that followed it (curl --location)
        // would send the request again, with the Authorization-style headers, to the new address.
        await fakeBot([status, 202]);

        const result = await runScript(withSecrets(REVIEW_EVENT));

        expect(result.code).not.toBe(0);
        expect(bot.received).toHaveLength(1);
        expect(bot.received[0].url).toBe(`/hooks/${URL_TOKEN}`);
        expect(result.stdout).toContain(String(status));
        expect(result.stdout).toContain("unexpected");
        expectNoLeak(result);
      },
    );

    it("names the clock as a likely cause of a 401", async () => {
      await fakeBot([401]);

      const result = await runScript(withSecrets(REVIEW_EVENT));

      expect(result.stdout).toContain("OPENBOT_WEBHOOK_SECRET");
      expect(result.stdout).toContain("clock");
    });
  });

  describe("without the secrets", () => {
    const cases: Array<[string, (url: string) => Record<string, string>]> = [
      ["both missing", () => ({})],
      [
        "an empty URL",
        () => ({ OPENBOT_WEBHOOK_URL: "", OPENBOT_WEBHOOK_SECRET: SECRET }),
      ],
      [
        "an empty secret",
        (url) => ({ OPENBOT_WEBHOOK_URL: url, OPENBOT_WEBHOOK_SECRET: "" }),
      ],
      ["only the secret set", () => ({ OPENBOT_WEBHOOK_SECRET: SECRET })],
      ["only the URL set", (url) => ({ OPENBOT_WEBHOOK_URL: url })],
    ];

    it.each(cases)(
      "warns and exits 0 with %s, and sends nothing",
      async (_name, secrets) => {
        await fakeBot([202]);

        const result = await runScript({
          ...REVIEW_EVENT,
          ...secrets(bot.url),
        });

        expect(result.code).toBe(0);
        expect(result.stdout).toContain("::warning::");
        expect(result.stdout).toContain("not configured");
        expect(bot.received).toHaveLength(0);
        expectNoLeak(result);
      },
    );
  });

  describe("input that is not valid", () => {
    // Every case must fail before any request, and must not repeat the bad value (it could be
    // an attempt to write workflow commands into the log).
    const cases: Array<[string, Record<string, string>, string]> = [
      ["a PR number with a letter", { PR_NUMBER: "12a" }, "PR_NUMBER"],
      ["an empty PR number", { PR_NUMBER: "" }, "PR_NUMBER"],
      ["a PR number of zero", { PR_NUMBER: "0" }, "PR_NUMBER"],
      ["a PR number with a leading zero", { PR_NUMBER: "007" }, "PR_NUMBER"],
      [
        "a PR number that is a shell command",
        { PR_NUMBER: "1; touch PWNED" },
        "PR_NUMBER",
      ],
      ["a PR number with a new line", { PR_NUMBER: "42\nPWNED" }, "PR_NUMBER"],
      [
        "an event that is not on the list",
        { EVENT_NAME: "pull_request_target" },
        "EVENT_NAME",
      ],
      ["an empty event", { EVENT_NAME: "" }, "EVENT_NAME"],
      [
        "an action that is not on the list",
        { EVENT_ACTION: "opened" },
        "EVENT_ACTION",
      ],
      [
        "a review that was approved",
        { REVIEW_STATE: "approved" },
        "REVIEW_STATE",
      ],
      ["a review with no state", { REVIEW_STATE: "" }, "REVIEW_STATE"],
      [
        "a review state that is a command",
        { REVIEW_STATE: "commented$(touch PWNED)" },
        "REVIEW_STATE",
      ],
      ["a delivery ID with a space", { DELIVERY_ID: "gh 1-1" }, "DELIVERY_ID"],
      [
        "a delivery ID that starts with a dash",
        { DELIVERY_ID: "-gh-1-1" },
        "DELIVERY_ID",
      ],
      [
        "a delivery ID that is too long",
        { DELIVERY_ID: `g${"x".repeat(256)}` },
        "DELIVERY_ID",
      ],
      ["a delivery ID with a quote", { DELIVERY_ID: 'gh-1"-1' }, "DELIVERY_ID"],
      ["an empty delivery ID", { DELIVERY_ID: "" }, "DELIVERY_ID"],
      [
        "a repository with a space",
        { GITHUB_REPOSITORY: "Molder G/app" },
        "GITHUB_REPOSITORY",
      ],
      [
        "a repository that is a path",
        { GITHUB_REPOSITORY: "../../etc/passwd" },
        "GITHUB_REPOSITORY",
      ],
    ];

    it.each(cases)(
      "fails on %s, before any request",
      async (_name, change, variable) => {
        await fakeBot([202]);

        const result = await runScript(
          withSecrets({ ...REVIEW_EVENT, ...change }),
        );

        expect(result.code).not.toBe(0);
        expect(bot.received).toHaveLength(0);
        expect(result.stdout).toContain("::error::");
        expect(result.stdout).toContain(variable);
        // The bad value is never printed back.
        expect(result.stdout).not.toContain("PWNED");
        expectNoLeak(result);
      },
    );

    it("does not run a command hidden in an input", async () => {
      await fakeBot([202]);
      const marker = join(mkdtempSync(join(tmpdir(), "notify-test-")), "pwned");

      try {
        await runScript(
          withSecrets({
            ...REVIEW_EVENT,
            PR_NUMBER: `1; touch ${marker}`,
            DELIVERY_ID: `gh-1; touch ${marker}`,
          }),
        );

        expect(existsSync(marker)).toBe(false);
      } finally {
        rmSync(join(marker, ".."), { recursive: true, force: true });
      }
    });

    it("fails when the review state does not belong to the event", async () => {
      await fakeBot([202]);

      const result = await runScript(
        withSecrets({ ...MERGED_EVENT, REVIEW_STATE: "commented" }),
      );

      expect(result.code).not.toBe(0);
      expect(bot.received).toHaveLength(0);
    });

    it("fails when the action does not belong to the event", async () => {
      await fakeBot([202]);

      const result = await runScript(
        withSecrets({ ...REVIEW_EVENT, EVENT_ACTION: "closed" }),
      );

      expect(result.code).not.toBe(0);
      expect(bot.received).toHaveLength(0);
    });

    it.each([
      ["a URL that is not http or https", "ftp://example.test/hook"],
      [
        "plain http to a host that is not this computer",
        "http://example.test/hook",
      ],
      ["a URL with a quote", 'https://example.test/hook"x'],
      ["a URL with a backslash", "https://example.test/ho\\ok"],
      ["a URL with a space", "https://example.test/ hook"],
      ["a URL with a tab", "https://example.test/ho\tok"],
      ["a URL with a control character", "https://example.test/ho\u0001ok"],
      ["a URL with the delete character", "https://example.test/ho\u007fok"],
      [
        "a URL with a new line",
        "https://example.test/hook\nurl = file:///etc/passwd",
      ],
      [
        "an address of this computer with a user name that hides another host",
        "http://127.0.0.1:80@a.invalid/x",
      ],
      [
        "localhost with a user name that hides another host",
        "http://localhost:80@a.invalid/x",
      ],
      ["plain http to this computer with no port", "http://127.0.0.1/x"],
    ])("fails on %s without printing it", async (_name, url) => {
      await fakeBot([202]);

      const result = await runScript(withSecrets(REVIEW_EVENT, url));

      expect(result.code).not.toBe(0);
      expect(bot.received).toHaveLength(0);
      expect(result.stdout).toContain("OPENBOT_WEBHOOK_URL");
      const output = `${result.stdout}${result.stderr}`;
      expect(output).not.toContain("example.test");
      expect(output).not.toContain("a.invalid");
      expectNoLeak(result);
    });
  });

  describe("a URL with characters that curl treats as patterns", () => {
    // Without --globoff, curl turns {a,b} and [1-2] into several requests.
    it.each([
      ["braces", "{a,b}"],
      ["a range", "[1-2]"],
    ])("sends one request when the URL has %s", async (_name, pattern) => {
      await fakeBot([202]);

      const result = await runScript(
        withSecrets(REVIEW_EVENT, `${bot.url}/${pattern}`),
      );

      expect(result.code).toBe(0);
      expect(bot.received).toHaveLength(1);
      expect(decodeURIComponent(bot.received[0].url)).toBe(
        `/hooks/${URL_TOKEN}/${pattern}`,
      );
      expectNoLeak(result);
    });
  });

  describe("the secret and the command line", () => {
    it("keeps the secret and the URL out of the arguments of every process while curl is running", async () => {
      // The fake OpenBot waits, so curl is still running when the process list is read.
      await fakeBot([202], { delayMs: 2500 });
      const running = runScript(withSecrets(REVIEW_EVENT));

      // Wait for the request to arrive: from then on curl is waiting for the answer.
      const deadline = Date.now() + 10_000;
      while (bot.received.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(bot.received).toHaveLength(1);
      const { stdout: processes } = await promisify(execFile)("ps", [
        "-axww",
        "-o",
        "command=",
      ]);
      const result = await running;

      expect(result.code).toBe(0);
      // Sanity check: the list does show the running curl, so the checks below mean something.
      expect(processes).toMatch(/curl .*--data-binary/);
      // Any line that holds the secret or the URL is a leak. The lines are in the failure message.
      const leaking = processes
        .split("\n")
        .filter(
          (line) =>
            line.includes(SECRET) ||
            line.includes(URL_TOKEN) ||
            line.includes(bot.url),
        );
      expect(leaking).toEqual([]);
      // The default limit of a test is 5 seconds: this one waits for a slow answer on purpose.
    }, 20_000);

    it("never gives the secret or the URL to any command as an argument", async () => {
      // The test above only sees curl, which waits for the answer. python3, date, tr and the
      // others finish too fast for `ps`, so every external command is wrapped and its command
      // line is written to a log instead. A 503 first, so `sleep` runs too.
      const recorder = recordCommands([
        "python3",
        "curl",
        "date",
        "tr",
        "mktemp",
        "rm",
        "sleep",
      ]);
      try {
        await fakeBot([503, 202]);

        const result = await runScript(withSecrets(REVIEW_EVENT), {
          path: recorder.dir,
        });

        expect(result.code).toBe(0);
        const calls = recorder.calls();
        // Sanity check: the log shows the commands, so the checks below mean something.
        expect(calls.some((call) => /^python3 -I - \d+ gh-/.test(call))).toBe(
          true,
        );
        expect(calls.filter((call) => call.startsWith("curl "))).toHaveLength(
          2,
        );
        expect(calls.some((call) => call.startsWith("sleep "))).toBe(true);
        const leaking = calls.filter(
          (call) =>
            call.includes(SECRET) ||
            call.includes(URL_TOKEN) ||
            call.includes(bot.url) ||
            call.includes("127.0.0.1"),
        );
        expect(leaking).toEqual([]);
      } finally {
        recorder.cleanup();
      }
    });

    it("runs curl without following redirects and without expanding {} or []", async () => {
      const recorder = recordCommands(["curl"]);
      try {
        await fakeBot([202]);

        await runScript(withSecrets(REVIEW_EVENT), { path: recorder.dir });

        const [curl] = recorder.calls();
        expect(curl).toContain("--globoff");
        expect(curl).not.toContain("--location");
        expect(curl).not.toMatch(/ -L( |$)/);
      } finally {
        recorder.cleanup();
      }
    });
  });

  describe("python3", () => {
    it("does not import a module that sits in the working directory", async () => {
      // `python3 -` puts the working directory first on its module path, so a hmac.py or
      // hashlib.py there would run in place of the real module, with the secret in its
      // environment. `python3 -I` (isolated mode) does not.
      const dir = mkdtempSync(join(tmpdir(), "notify-cwd-"));
      const marker = join(dir, "hijacked");
      for (const name of ["hmac.py", "hashlib.py"]) {
        writeFileSync(
          join(dir, name),
          `open(${JSON.stringify(marker)}, "w").write("ran")\n`,
        );
      }
      try {
        await fakeBot([202]);

        const result = await runScript(withSecrets(REVIEW_EVENT), { cwd: dir });

        expect(existsSync(marker)).toBe(false);
        expect(result.code).toBe(0);
        // The signature is still the real one.
        const [request] = bot.received;
        const timestamp = String(request.headers["x-openbot-timestamp"]);
        expect(request.headers["x-openbot-signature"]).toBe(
          "sha256=" +
            createHmac("sha256", SECRET)
              .update(`${timestamp}.gh-1234567890-1.`)
              .update(request.body)
              .digest("hex"),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("the workflow checkout", () => {
    const WORKFLOW = fileURLToPath(
      new URL("../.github/workflows/openbot-notify.yml", import.meta.url),
    );

    it("asks for the script only, in a mode that does not bring the other files", () => {
      const text = readFileSync(WORKFLOW, "utf8");

      expect(text).toMatch(
        /^\s+sparse-checkout: scripts\/openbot-notify\.sh$/m,
      );
      // Cone mode (the default) also checks out every file in the root of the repository.
      expect(text).toMatch(/^\s+sparse-checkout-cone-mode: false$/m);
    });

    it("brings only scripts/openbot-notify.sh when git applies that pattern", () => {
      // The same git commands actions/checkout runs for `sparse-checkout-cone-mode: false`:
      // core.sparseCheckout on, the pattern appended to info/sparse-checkout, then a checkout.
      const text = readFileSync(WORKFLOW, "utf8");
      const pattern = /^\s+sparse-checkout: (.+)$/m.exec(text)?.[1].trim();
      expect(pattern).toBeTruthy();

      const dir = mkdtempSync(join(tmpdir(), "notify-checkout-"));
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: dir, stdio: "pipe" },
        ).toString();
      try {
        git("init", "-q");
        mkdirSync(join(dir, "scripts"));
        for (const file of [
          "hmac.py",
          "hashlib.py",
          "package.json",
          "README.md",
          "scripts/openbot-notify.sh",
          "scripts/other.sh",
        ]) {
          writeFileSync(join(dir, file), "x\n");
        }
        git("add", "-A");
        git("commit", "-q", "-m", "files");
        git("config", "core.sparseCheckout", "true");
        writeFileSync(
          join(dir, ".git", "info", "sparse-checkout"),
          `${pattern}\n`,
        );
        git("read-tree", "-mu", "HEAD");

        const found: string[] = [];
        const walk = (folder: string) => {
          for (const entry of readdirSync(folder, { withFileTypes: true })) {
            if (entry.name === ".git") continue;
            const full = join(folder, entry.name);
            if (entry.isDirectory()) walk(full);
            else found.push(relative(dir, full));
          }
        };
        walk(dir);

        expect(found).toEqual(["scripts/openbot-notify.sh"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
