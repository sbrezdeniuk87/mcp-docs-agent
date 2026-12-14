// Composition-root helper: Langfuse tracing when keys are set, a noop tracer otherwise.
// Keys (LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_BASE_URL) come from .env.
import { context, type Tracer } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { setLangfuseTracerProvider } from "@langfuse/tracing";
import { noopTracer, type AgentTracer } from "./agent-tracer.js";
import { createLangfuseTracer } from "./langfuse-tracer.js";

export type Tracing = {
  tracer: AgentTracer;
  enabled: boolean;
  /**
   * Plain OpenTelemetry tracer on the same Langfuse provider, for libraries that emit their
   * own spans (the AI SDK agent). Scope "ai": Langfuse exports it by default. Undefined
   * when tracing is off.
   */
  otelTracer?: Tracer;
  /** Flushes buffered spans. Call before the process exits, or the last traces are lost. */
  shutdown(): Promise<void>;
};

export function isLangfuseConfigured(): boolean {
  return Boolean(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY);
}

export function initTracing(): Tracing {
  if (!isLangfuseConfigured()) {
    return { tracer: noopTracer, enabled: false, shutdown: async () => {} };
  }

  // Context propagation across await: lets trace attributes reach every span of a run.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());

  // Own provider instead of the global one: only our spans go to Langfuse.
  const provider = new BasicTracerProvider({ spanProcessors: [new LangfuseSpanProcessor()] });
  setLangfuseTracerProvider(provider);

  return {
    tracer: createLangfuseTracer(),
    enabled: true,
    otelTracer: provider.getTracer("ai"),
    shutdown: () => provider.shutdown(),
  };
}
