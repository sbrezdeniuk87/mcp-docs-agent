import { describe, expect, it } from "vitest";
import { parseServerConfig } from "../server-config.js";

const KEY = "k".repeat(32);

describe("parseServerConfig", () => {
  it("defaults to stdio", () => {
    expect(parseServerConfig({})).toEqual({ transport: "stdio", migrateOnStart: false });
  });

  it("http: localhost:3000 by default, key required", () => {
    expect(parseServerConfig({ MCP_TRANSPORT: "http", MCP_API_KEY: KEY })).toEqual({
      transport: "http",
      host: "127.0.0.1",
      port: 3000,
      apiKey: KEY,
      migrateOnStart: false,
    });
  });

  it("--http flag selects http", () => {
    expect(parseServerConfig({ MCP_API_KEY: KEY }, ["--http"]).transport).toBe("http");
    expect(() => parseServerConfig({}, ["--http"])).toThrow(/MCP_API_KEY/);
  });

  it("http: reads HOST, PORT and DB_MIGRATE", () => {
    expect(
      parseServerConfig({
        MCP_TRANSPORT: "http",
        MCP_API_KEY: KEY,
        HOST: "0.0.0.0",
        PORT: "8080",
        DB_MIGRATE: "1",
      }),
    ).toMatchObject({ host: "0.0.0.0", port: 8080, migrateOnStart: true });
  });

  it.each([
    [{ MCP_TRANSPORT: "http" }, /MCP_API_KEY/],
    [{ MCP_TRANSPORT: "http", MCP_API_KEY: "short" }, /at least 32/],
    [{ MCP_TRANSPORT: "http", MCP_API_KEY: KEY, PORT: "abc" }, /PORT/],
    [{ MCP_TRANSPORT: "http", MCP_API_KEY: KEY, PORT: "70000" }, /PORT/],
    [{ MCP_TRANSPORT: "sse" }, /stdio or http/],
  ])("refuses %o", (env, error) => {
    expect(() => parseServerConfig(env)).toThrow(error);
  });
});
