import { Worker } from "node:worker_threads";
import { DEFAULT_EMBEDDING_MODEL, type Embedding, type EmbeddingProvider } from "./embeddings.js";
import type {
  EmbeddingRequest,
  EmbeddingResponse,
  EmbeddingWorkerData,
} from "./embedding-worker-protocol.js";

/** The part of node:worker_threads Worker this provider uses (tests pass a fake). */
export interface EmbeddingWorker {
  postMessage(message: EmbeddingRequest): void;
  on(event: "message", listener: (response: EmbeddingResponse) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  ref(): void;
  unref(): void;
  terminate(): Promise<number>;
}

export type CreateEmbeddingWorker = (data: EmbeddingWorkerData) => EmbeddingWorker;

interface Pending {
  resolve: (vectors: Embedding[]) => void;
  reject: (err: Error) => void;
}

/**
 * EmbeddingProvider that runs the model in a worker thread, so tokenization and
 * inference don't block the event loop: while documents are being indexed, the server
 * still answers other requests. Same results as LocalEmbeddingProvider (it runs inside
 * the worker).
 *
 * - The worker starts lazily on the first call (like the model load it replaces).
 * - If it crashes, every in-flight call is rejected and the next call starts a new one.
 * - It is ref'ed only while calls are in flight: an idle worker doesn't keep the process
 *   alive, a busy one does (so `await embed()` in a script can't exit early).
 * - close() terminates it; call it on shutdown.
 */
export class WorkerEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  private readonly createWorker: CreateEmbeddingWorker;
  private worker?: EmbeddingWorker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;

  constructor({
    modelId = DEFAULT_EMBEDDING_MODEL,
    dimensions = 384,
    createWorker = createNodeEmbeddingWorker,
  }: { modelId?: string; dimensions?: number; createWorker?: CreateEmbeddingWorker } = {}) {
    this.modelId = modelId;
    this.dimensions = dimensions;
    this.createWorker = createWorker;
  }

  async embed(text: string): Promise<Embedding> {
    const [vector] = await this.embedBatch([text]);
    return vector;
  }

  embedBatch(texts: readonly string[]): Promise<Embedding[]> {
    if (this.closed) return Promise.reject(new Error("WorkerEmbeddingProvider is closed"));
    if (texts.length === 0) return Promise.resolve([]);

    const worker = this.getWorker();
    const id = this.nextId++;
    return new Promise<Embedding[]>((resolve, reject) => {
      if (this.pending.size === 0) worker.ref();
      this.pending.set(id, { resolve, reject });
      // worker_threads, not window.postMessage: there is no target origin.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      worker.postMessage({ id, texts });
    });
  }

  /** Terminates the worker; in-flight and later calls are rejected. Safe to call twice. */
  async close(): Promise<void> {
    this.closed = true;
    const worker = this.worker;
    this.worker = undefined;
    this.failAll(new Error("WorkerEmbeddingProvider is closed"));
    await worker?.terminate();
  }

  private getWorker(): EmbeddingWorker {
    if (this.worker) return this.worker;

    const worker = this.createWorker({ modelId: this.modelId, dimensions: this.dimensions });
    worker.unref();
    worker.on("message", (response) => this.settle(response));
    worker.on("error", (err) => this.crashed(worker, err));
    worker.on("exit", (code) =>
      this.crashed(worker, new Error(`embedding worker exited with code ${code}`)),
    );
    this.worker = worker;
    return worker;
  }

  private settle(response: EmbeddingResponse): void {
    const call = this.pending.get(response.id);
    if (!call) return;
    this.pending.delete(response.id);
    if (this.pending.size === 0) this.worker?.unref();

    if (response.error !== undefined) call.reject(new Error(response.error));
    else call.resolve(response.vectors);
  }

  /** 'error' is followed by 'exit': only the first one for the current worker counts. */
  private crashed(worker: EmbeddingWorker, err: Error): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    this.failAll(err);
  }

  private failAll(err: Error): void {
    const calls = [...this.pending.values()];
    this.pending.clear();
    for (const call of calls) call.reject(err);
  }
}

/**
 * Starts embedding-worker in a real worker thread. Run from source (tsx, vitest) the
 * entry is the .ts file and the worker needs the tsx loader; from dist it's plain .js.
 * The worker's stdout goes to our stderr: stdout carries the MCP protocol.
 */
export function createNodeEmbeddingWorker(data: EmbeddingWorkerData): EmbeddingWorker {
  const fromSource = import.meta.url.endsWith(".ts");
  const entry = new URL(
    fromSource ? "./embedding-worker.ts" : "./embedding-worker.js",
    import.meta.url,
  );
  const worker = new Worker(entry, {
    workerData: data,
    stdout: true,
    ...(fromSource ? { execArgv: ["--import", "tsx"] } : {}),
  });
  worker.stdout.pipe(process.stderr);
  return worker;
}
