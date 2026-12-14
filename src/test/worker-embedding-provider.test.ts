import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type {
  EmbeddingRequest,
  EmbeddingResponse,
  EmbeddingWorkerData,
} from "../embedding-worker-protocol.js";
import { WorkerEmbeddingProvider, type EmbeddingWorker } from "../worker-embedding-provider.js";

/** In-process stand-in for the worker thread: the test decides when and how it answers. */
class FakeWorker extends EventEmitter implements EmbeddingWorker {
  readonly requests: EmbeddingRequest[] = [];
  refs = 0;
  terminated = false;

  constructor(readonly data: EmbeddingWorkerData) {
    super();
  }

  postMessage(message: EmbeddingRequest): void {
    this.requests.push(message);
  }
  ref(): void {
    this.refs = 1;
  }
  unref(): void {
    this.refs = 0;
  }
  async terminate(): Promise<number> {
    this.terminated = true;
    return 0;
  }

  reply(response: EmbeddingResponse): void {
    this.emit("message", response);
  }
  /** Answers request `i` with one vector [length] per text. */
  answer(i: number): void {
    const { id, texts } = this.requests[i];
    this.reply({ id, vectors: texts.map((t) => [t.length]) });
  }
}

function setup() {
  const workers: FakeWorker[] = [];
  const provider = new WorkerEmbeddingProvider({
    modelId: "model-x",
    dimensions: 1,
    createWorker: (data) => {
      const worker = new FakeWorker(data);
      workers.push(worker);
      return worker;
    },
  });
  return { provider, workers };
}

describe("WorkerEmbeddingProvider", () => {
  it("starts the worker lazily, with the model config", async () => {
    const { provider, workers } = setup();
    expect(workers).toHaveLength(0);

    const pending = provider.embed("abc");
    expect(workers).toHaveLength(1);
    expect(workers[0].data).toEqual({ modelId: "model-x", dimensions: 1 });

    workers[0].answer(0);
    expect(await pending).toEqual([3]);
  });

  it("matches responses to calls by id, in any order", async () => {
    const { provider, workers } = setup();
    const a = provider.embedBatch(["a"]);
    const b = provider.embedBatch(["bb", "ccc"]);

    workers[0].answer(1);
    workers[0].answer(0);

    expect(await a).toEqual([[1]]);
    expect(await b).toEqual([[2], [3]]);
    expect(workers).toHaveLength(1);
  });

  it("rejects only the call the worker reports an error for", async () => {
    const { provider, workers } = setup();
    const bad = provider.embed("x");
    const good = provider.embed("yy");

    workers[0].reply({ id: workers[0].requests[0].id, error: "model failed" });
    workers[0].answer(1);

    await expect(bad).rejects.toThrow("model failed");
    expect(await good).toEqual([2]);
  });

  it("keeps the process alive only while calls are in flight", async () => {
    const { provider, workers } = setup();
    const pending = provider.embed("x");
    expect(workers[0].refs).toBe(1);

    workers[0].answer(0);
    await pending;
    expect(workers[0].refs).toBe(0);
  });

  it("on a crash rejects every in-flight call, then starts a new worker", async () => {
    const { provider, workers } = setup();
    const a = provider.embed("a");
    const b = provider.embed("b");

    workers[0].emit("error", new Error("out of memory"));
    workers[0].emit("exit", 1);

    await expect(a).rejects.toThrow("out of memory");
    await expect(b).rejects.toThrow("out of memory");

    const next = provider.embed("cc");
    expect(workers).toHaveLength(2);
    workers[1].answer(0);
    expect(await next).toEqual([2]);
  });

  it("treats an unexpected exit as a crash", async () => {
    const { provider, workers } = setup();
    const pending = provider.embed("a");

    workers[0].emit("exit", 1);

    await expect(pending).rejects.toThrow(/exited with code 1/);
  });

  it("returns [] for no texts without starting the worker", async () => {
    const { provider, workers } = setup();
    expect(await provider.embedBatch([])).toEqual([]);
    expect(workers).toHaveLength(0);
  });

  it("close() terminates the worker and rejects in-flight and later calls", async () => {
    const { provider, workers } = setup();
    const pending = provider.embed("a");

    await provider.close();
    await provider.close();

    expect(workers[0].terminated).toBe(true);
    await expect(pending).rejects.toThrow(/closed/);
    await expect(provider.embed("b")).rejects.toThrow(/closed/);
    expect(workers).toHaveLength(1);
  });
});
