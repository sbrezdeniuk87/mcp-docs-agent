// Worker thread entry: runs the embedding model off the main thread.
// Protocol (see worker-embedding-provider.ts):
//   in:  { id, texts }            out: { id, vectors } | { id, error }
import { parentPort, workerData } from "node:worker_threads";
import { LocalEmbeddingProvider } from "./local-embedding-provider.js";
import type {
  EmbeddingRequest,
  EmbeddingResponse,
  EmbeddingWorkerData,
} from "./embedding-worker-protocol.js";

if (!parentPort) throw new Error("embedding-worker.ts must run in a worker thread");
const port = parentPort;

const { modelId, dimensions } = workerData as EmbeddingWorkerData;
const provider = new LocalEmbeddingProvider(modelId, dimensions);

port.on("message", async ({ id, texts }: EmbeddingRequest) => {
  let response: EmbeddingResponse;
  try {
    response = { id, vectors: await provider.embedBatch(texts) };
  } catch (err) {
    response = { id, error: err instanceof Error ? err.message : String(err) };
  }
  port.postMessage(response);
});
