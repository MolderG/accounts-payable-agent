import { z } from "zod";

export const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-sonnet-5.5";

// An empty string in .env (for example `OPENROUTER_MODEL=`) means "not set".
export const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const envSchema = z.object({
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z.url({ protocol: /^postgres(ql)?$/ }),
  ),
  // Optional in this slice. MOL-14 makes it required where the AI is called.
  OPENROUTER_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  OPENROUTER_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().default(DEFAULT_OPENROUTER_MODEL),
  ),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(readonly variables: string[]) {
    super(
      `Invalid environment: ${variables.join(", ")} missing or invalid. ` +
        "Copy .env.example to .env and set it.",
    );
    this.name = "EnvError";
  }
}

/**
 * Validates environment variables. The error names the variables that failed and
 * never includes their values, so it is safe to log.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;

  const names = new Set(
    result.error.issues.map((issue) => String(issue.path[0])),
  );
  throw new EnvError([...names]);
}

let cached: Env | undefined;

/** Reads and validates `process.env` once. Call it where a value is needed, not at import time. */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
