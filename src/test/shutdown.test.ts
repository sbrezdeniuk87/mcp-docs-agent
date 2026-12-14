import { afterEach, describe, expect, it, vi } from "vitest";
import { createShutdown, type ShutdownStep } from "../shutdown.js";

function setup(steps: ShutdownStep[], timeoutMs?: number) {
  const exit = vi.fn<(code: number) => void>();
  const log = {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
  const shutdown = createShutdown({ steps, log, exit, timeoutMs });
  return { shutdown, exit, log };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createShutdown", () => {
  it("runs the steps in order, then exits with 0", async () => {
    const order: string[] = [];
    const { shutdown, exit } = setup([
      { name: "server", run: () => void order.push("server") },
      { name: "pool", run: async () => void order.push("pool") },
    ]);

    expect(shutdown.started).toBe(false);
    await shutdown("SIGINT");

    expect(shutdown.started).toBe(true);
    expect(order).toEqual(["server", "pool"]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("runs only once, however often it is called", async () => {
    const run = vi.fn<() => void>();
    const { shutdown, exit } = setup([{ name: "pool", run }]);

    await Promise.all([shutdown("SIGINT"), shutdown("SIGTERM"), shutdown("stdin closed")]);

    expect(run).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledOnce();
  });

  it("keeps going after a failing step and exits with 1", async () => {
    const later = vi.fn<() => void>();
    const { shutdown, exit, log } = setup([
      { name: "worker", run: () => Promise.reject(new Error("boom")) },
      { name: "pool", run: later },
    ]);

    await shutdown("SIGTERM");

    expect(later).toHaveBeenCalledOnce();
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ step: "worker" }),
      "shutdown step failed",
    );
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("exits with the given code, e.g. after a failed startup", async () => {
    const { shutdown, exit } = setup([]);

    await shutdown("startup failed", 1);

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("exits with 1 if a step hangs past the timeout", async () => {
    vi.useFakeTimers();
    const { shutdown, exit } = setup([{ name: "stuck", run: () => new Promise(() => {}) }], 100);

    void shutdown("SIGINT");
    await vi.advanceTimersByTimeAsync(100);

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
