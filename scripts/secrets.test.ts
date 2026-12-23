import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Tests for scripts/secrets.sh. Each test runs a copy of the script in a throwaway git
// repository, with a PATH that holds only the tools the test allows. So the result does not
// depend on whether this computer has Docker or gitleaks. The tests that need the real gitleaks
// are skipped when the pinned version is not installed (the CI "check" job does not have it).

const PROJECT = fileURLToPath(new URL("..", import.meta.url));
const VERSION = "8.30.1";
const IMAGE = `ghcr.io/gitleaks/gitleaks:v${VERSION}@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f`;

function commandPath(name: string): string | undefined {
  const found = spawnSync("sh", ["-c", `command -v ${name}`]);
  return found.status === 0 ? found.stdout.toString().trim() : undefined;
}

const installed = commandPath("gitleaks");
const REAL_GITLEAKS =
  installed &&
  spawnSync(installed, ["version"]).stdout.toString().trim() === VERSION
    ? installed
    : undefined;

/** A made-up GitHub token, random on every run and never written to this repository. */
function fakeSecret(): string {
  const text = randomBytes(96)
    .toString("base64")
    .replace(/[^A-Za-z0-9]/g, "");
  return `ghp_${text.slice(0, 36)}`;
}

describe("scripts/secrets.sh", () => {
  let base: string;
  let repo: string;
  let bin: string;
  let log: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "secrets-test-")));
    // A space, regex characters and "&" (special in some text replacements).
    repo = join(base, "a b+c (x) [y] & $z");
    bin = join(base, "bin");
    log = join(base, "calls.log");
    mkdirSync(bin);
    for (const tool of ["bash", "dirname", "env", "git", "sed"]) {
      symlinkSync(commandPath(tool)!, join(bin, tool));
    }
    mkdirSync(join(repo, "scripts"), { recursive: true });
    for (const file of ["scripts/secrets.sh", ".gitleaks.toml", ".gitignore"]) {
      copyFileSync(join(PROJECT, file), join(repo, file));
    }
    git("init", "--quiet");
    commit("first");
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  function git(...args: string[]) {
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo },
    );
  }

  function commit(message: string) {
    git("add", "--all", "--force");
    git("commit", "--quiet", "--no-verify", "--message", message);
  }

  function write(file: string, text: string) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  }

  function addCommand(name: string, body: string) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }

  /** A docker that only records its arguments, one per line. */
  function addFakeDocker(exitCode = 0) {
    addCommand(
      "docker",
      `printf '%s\\n' docker "$@" >> '${log}'\nexit ${exitCode}`,
    );
  }

  /** A gitleaks that answers `version` and records any scan. */
  function addFakeGitleaks(version: string, scan = "") {
    addCommand(
      "gitleaks",
      `if [ "$1" = version ]; then echo '${version}'; exit 0; fi\n` +
        `printf '%s\\n' gitleaks "$@" >> '${log}'\n${scan}`,
    );
  }

  function run(env: Record<string, string> = {}) {
    const result = spawnSync("bash", [join(repo, "scripts/secrets.sh")], {
      cwd: base,
      env: { PATH: bin, NODE_ENV: "test", ...env },
    });
    return {
      code: result.status,
      output: result.stdout.toString() + result.stderr.toString(),
    };
  }

  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

  /** The exact docker command line for one scan. */
  const dockerCall = (scan: string) =>
    [
      "docker",
      "run",
      "--rm",
      "--volume",
      `${repo}:/repo`,
      "--workdir",
      "/repo",
      "--env",
      "GIT_CONFIG_COUNT=1",
      "--env",
      "GIT_CONFIG_KEY_0=safe.directory",
      "--env",
      "GIT_CONFIG_VALUE_0=/repo",
      IMAGE,
      scan,
      "--config",
      "/repo/.gitleaks.toml",
      "--redact",
      "--no-banner",
      "/repo",
      "",
    ].join("\n");
  const bothDockerScans = () => dockerCall("git") + dockerCall("dir");

  describe("choosing how to run", () => {
    it.each(["true", "", "false"])(
      "uses only the pinned image when CI is defined (CI=%j)",
      (value) => {
        addFakeDocker();
        addFakeGitleaks(VERSION);
        const result = run({ CI: value });
        expect(result.code).toBe(0);
        expect(result.output).toContain("Docker image");
        expect(calls()).toBe(bothDockerScans());
      },
    );

    it("fails in CI without Docker, even with gitleaks installed", () => {
      addFakeGitleaks(VERSION);
      const result = run({ CI: "true" });
      expect(result.code).not.toBe(0);
      expect(result.output).toContain("Docker");
      expect(calls()).toBe("");
    });

    it("uses the installed gitleaks when it is the pinned version", () => {
      addFakeDocker();
      addFakeGitleaks(VERSION);
      const result = run();
      expect(result.code).toBe(0);
      expect(result.output).toContain(`installed gitleaks ${VERSION}`);
      expect(calls()).toBe(
        ["git", "dir"]
          .map((scan) =>
            [
              "gitleaks",
              scan,
              "--redact",
              "--no-banner",
              "--no-color",
              repo,
              "",
            ].join("\n"),
          )
          .join(""),
      );
    });

    it.each(["8.30.0", "8.30.10", "v8.30.1-dev", ""])(
      "never uses another version (%j): Docker runs instead",
      (version) => {
        addFakeDocker();
        addFakeGitleaks(version);
        const result = run();
        expect(result.code).toBe(0);
        expect(result.output).toContain("Docker image");
        expect(calls()).toBe(bothDockerScans());
      },
    );

    it("fails with another version and no Docker", () => {
      addFakeGitleaks("8.30.0");
      const result = run();
      expect(result.code).not.toBe(0);
      expect(result.output).toContain("8.30.0");
      expect(result.output).toContain(VERSION);
      expect(calls()).toBe("");
    });

    it("fails with neither gitleaks nor Docker", () => {
      const result = run();
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(VERSION);
    });

    it("fails when the Docker scan fails", () => {
      addFakeDocker(1);
      expect(run().code).not.toBe(0);
    });
  });

  describe("with the installed gitleaks", () => {
    it.each([
      ["no anchored rule", () => "[extend]\nuseDefault = true\n"],
      [
        "an anchor it cannot replace",
        (config: string) => `${config}\npaths = ["^/repo/other/"]\n`,
      ],
    ])("fails when .gitleaks.toml has %s", (_name, change) => {
      addFakeGitleaks(VERSION);
      write(
        ".gitleaks.toml",
        change(readFileSync(join(repo, ".gitleaks.toml"), "utf8")),
      );
      const result = run();
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(".gitleaks.toml");
      expect(calls()).toBe("");
    });

    it("fails when gitleaks logs an error but exits with 0", () => {
      addFakeGitleaks(VERSION, 'echo "1:00PM ERR stderr is not empty" >&2');
      expect(run().code).not.toBe(0);
    });
  });

  // Each gitleaks start takes about half a second, more on a busy computer.
  const slow = { timeout: 30_000 };
  describe.skipIf(!REAL_GITLEAKS)("with the real gitleaks", slow, () => {
    beforeEach(() => symlinkSync(REAL_GITLEAKS!, join(bin, "gitleaks")));

    /** Runs the script, checks that it found one leak and that the value was not printed. */
    function expectLeak(secret: string, env: Record<string, string> = {}) {
      const result = run(env);
      expect(result.code).not.toBe(0);
      // With the number: "leaks found" alone also matches "no leaks found".
      expect(result.output).toContain("leaks found: 1");
      expect(result.output).not.toContain(secret);
      return result;
    }

    it("runs both scans and passes on a clean repository", () => {
      const result = run();
      expect(result.output).toContain("1 commits scanned");
      expect(result.output).toContain("working tree");
      expect(result.output.match(/no leaks found/g)).toHaveLength(2);
      expect(result.code).toBe(0);
    });

    it("finds a secret in a new file that is not committed", () => {
      const secret = fakeSecret();
      write("src/new.ts", `const token = "${secret}";\n`);
      expect(expectLeak(secret).output).toContain("working tree");
    });

    it("finds a secret that is only in the git history", () => {
      const secret = fakeSecret();
      write("src/old.ts", `const token = "${secret}";\n`);
      commit("add");
      rmSync(join(repo, "src/old.ts"));
      commit("remove");
      expect(expectLeak(secret).output).not.toContain("working tree");
    });

    it("ignores the local-only paths at the root, but not once they are committed", () => {
      const files = [".env", ".next/a", "coverage/a", ".pnpm-store/a"];
      for (const file of files) write(file, `token = "${fakeSecret()}"\n`);
      // Not checked once committed: the default gitleaks rules skip every node_modules folder.
      write("node_modules/x/a", `token = "${fakeSecret()}"\n`);
      expect(run().code).toBe(0);
      commit("add");
      const result = run();
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(`leaks found: ${files.length}`);
      expect(result.output).not.toContain("working tree");
    });

    it("does not ignore the same names outside the root, or other .env files", () => {
      const files = [
        "src/coverage/a",
        "src/.next/a",
        "src/.pnpm-store/a",
        "src/.env",
        ".env.local",
      ];
      for (const file of files) write(file, `token = "${fakeSecret()}"\n`);
      const result = run();
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(`leaks found: ${files.length}`);
    });

    // One variable per test: together, one of them could hide that the other gets through.
    it.each([
      [
        "GITLEAKS_CONFIG",
        () => {
          const file = join(base, "no-rules.toml");
          writeFileSync(file, 'title = "no rules"\n');
          return file;
        },
      ],
      [
        "GIT_DIR",
        () => {
          const cleanCopy = join(base, "clean.git");
          git("clone", "--quiet", "--bare", repo, cleanCopy);
          return cleanCopy;
        },
      ],
    ])("ignores the caller's own %s", (name, prepare) => {
      const value = prepare();
      const secret = fakeSecret();
      write("src/old.ts", `const token = "${secret}";\n`);
      commit("add");
      rmSync(join(repo, "src/old.ts"));
      commit("remove");
      expectLeak(secret, { [name]: value });
    });

    // The permissions do not stop root, so there is nothing to test when running as root.
    describe.skipIf(process.getuid?.() === 0)("with unreadable files", () => {
      it.each([
        ["a file", () => "src/a", 0o000],
        ["a folder", () => "src", 0o000],
        // The rules ignore what is inside, but gitleaks still tries to open the folder.
        ["an ignored folder", () => "coverage", 0o000],
        // This folder lists its files but does not open them, which gitleaks logs in another way.
        // Its name looks like the end of a log line about an ignored path.
        [
          "a folder named like a log line",
          () => `x path=${repo}/coverage/h`,
          0o444,
        ],
      ])("fails with %s", (_name, getPath, mode) => {
        const path = getPath();
        write(path === "src/a" ? path : `${path}/a`, "text\n");
        chmodSync(join(repo, path), mode);
        try {
          const result = run();
          expect(result.code).not.toBe(0);
          expect(result.output).toContain("fix the permission");
        } finally {
          // Without this the cleanup cannot delete the folder.
          chmodSync(join(repo, path), 0o755);
        }
      });
    });

    it("fails when git cannot read the history", () => {
      rmSync(join(repo, ".git"), { recursive: true });
      expect(run().code).not.toBe(0);
    });
  });
});
