// Structured JSON logs for the MCP server.
// Never stdout: with the stdio transport stdout carries the MCP protocol, so a stray
// log line would corrupt it. Logs go to stderr (fd 2) or to LOG_FILE.
//
//   LOG_LEVEL   trace | debug | info (default) | warn | error | fatal | silent
//   LOG_FILE    append JSON lines to this file instead of stderr (directory is created)
//   LOG_PRETTY  1 = human-readable colored output on stderr (dev only: pino-pretty is a devDependency)
import "dotenv/config";
import { pino, type DestinationStream, type Logger } from "pino";
import { requestContext } from "./request-context.js";

async function createDestination(): Promise<DestinationStream> {
  if (process.env.LOG_FILE) {
    return pino.destination({ dest: process.env.LOG_FILE, mkdir: true });
  }
  if (process.env.LOG_PRETTY === "1") {
    const { default: pretty } = await import("pino-pretty");
    return pretty({ destination: 2, colorize: true, translateTime: "SYS:HH:MM:ss.l" });
  }
  return pino.destination(2);
}

export const logger: Logger = pino(
  {
    level: process.env.LOG_LEVEL ?? "info",
    base: { service: "docs-server", pid: process.pid },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Adds traceId / toolCallId / tool to every line logged during a tool call.
    mixin: () => requestContext.getStore() ?? {},
  },
  await createDestination(),
);
