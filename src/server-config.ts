/**
 * How the server is exposed, from the environment:
 *   MCP_TRANSPORT  stdio (default: spawned by a local client) | http (Streamable HTTP);
 *                  the --http command-line flag is the same as MCP_TRANSPORT=http
 *   HOST, PORT     http only; default 127.0.0.1:3000 (the Docker image sets HOST=0.0.0.0)
 *   MCP_API_KEY    http only, required: clients send `Authorization: Bearer <key>`
 *   DB_MIGRATE     1 = apply the schema scripts at startup (managed Postgres, e.g. RDS,
 *                  doesn't run docker-entrypoint-initdb.d)
 */
export type ServerConfig = { migrateOnStart: boolean } & (
  { transport: "stdio" } | { transport: "http"; host: string; port: number; apiKey: string }
);

/** Shorter keys are refused: a guessable key on a public endpoint is no auth at all. */
export const MIN_API_KEY_LENGTH = 32;

export function parseServerConfig(
  env: NodeJS.ProcessEnv,
  argv: readonly string[] = [],
): ServerConfig {
  const migrateOnStart = env.DB_MIGRATE === "1";
  const transport = argv.includes("--http") ? "http" : (env.MCP_TRANSPORT ?? "stdio");

  if (transport === "stdio") return { transport, migrateOnStart };
  if (transport !== "http") {
    throw new Error(`MCP_TRANSPORT must be stdio or http, got "${transport}"`);
  }

  // Fail closed: an HTTP server without a key would expose write tools to anyone who
  // can reach the port.
  const apiKey = env.MCP_API_KEY ?? "";
  if (apiKey.length < MIN_API_KEY_LENGTH) {
    throw new Error(
      `MCP_TRANSPORT=http needs MCP_API_KEY of at least ${MIN_API_KEY_LENGTH} characters ` +
        "(e.g. `openssl rand -hex 32`)",
    );
  }

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer 1-65535, got "${env.PORT}"`);
  }

  return { transport, host: env.HOST ?? "127.0.0.1", port, apiKey, migrateOnStart };
}
