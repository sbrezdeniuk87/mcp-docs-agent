export interface ShutdownStep {
  name: string;
  run: () => Promise<unknown> | unknown;
}

export interface ShutdownLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface ShutdownOptions {
  /** Run in order; a failing step is logged and the rest still run. */
  steps: readonly ShutdownStep[];
  log: ShutdownLogger;
  /** Hard limit: if the steps hang (a stuck query, a busy worker), exit(1) anyway. */
  timeoutMs?: number;
  exit?: (code: number) => void;
}

export interface Shutdown {
  /**
   * Starts the shutdown; later calls return the same promise (signals often come twice).
   * Exits with `exitCode`, or 1 if a step failed.
   */
  (reason: string, exitCode?: number): Promise<void>;
  readonly started: boolean;
}

/**
 * Guarded, ordered shutdown: stop taking requests, then release resources (worker,
 * DB pool), then exit. Exit code 1 if a step failed or the timeout hit.
 */
export function createShutdown({
  steps,
  log,
  timeoutMs = 5000,
  exit = (code) => process.exit(code),
}: ShutdownOptions): Shutdown {
  let running: Promise<void> | undefined;

  const shutdown = (reason: string, exitCode = 0): Promise<void> => {
    running ??= (async () => {
      const started = performance.now();
      log.info({ reason }, "shutting down");

      const timer = setTimeout(() => {
        log.error({ timeoutMs }, "shutdown timed out, exiting");
        exit(1);
      }, timeoutMs);
      // The timer must not be what keeps the process alive.
      timer.unref?.();

      let failed = false;
      for (const step of steps) {
        try {
          await step.run();
        } catch (err) {
          failed = true;
          log.error({ err, step: step.name }, "shutdown step failed");
        }
      }

      clearTimeout(timer);
      log.info({ durationMs: Math.round(performance.now() - started) }, "shutdown complete");
      exit(failed ? 1 : exitCode);
    })();
    return running;
  };

  return Object.defineProperty(shutdown, "started", {
    get: () => running !== undefined,
  }) as Shutdown;
}
