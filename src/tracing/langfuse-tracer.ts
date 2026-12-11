// AgentTracer on top of Langfuse (OpenTelemetry based). One agent run = one trace:
//   agent span (question → answer)
//   ├─ generation  model call 1 (model, messages, usage, stop reason)
//   ├─ tool        search_docs (input, output, approval, error level)
//   └─ generation  model call 2 ...
import { propagateAttributes, startObservation } from "@langfuse/tracing";
import type { AgentTracer, RunObserver } from "./agent-tracer.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Uses whatever tracer provider Langfuse is configured with (see initTracing), so tests
 * can plug in an in-memory exporter instead of sending spans to Langfuse.
 */
export function createLangfuseTracer(): AgentTracer {
  return {
    run: (attributes, fn) =>
      // Trace-level attributes (name, session, tags) are propagated to every span of the run.
      propagateAttributes(
        {
          traceName: attributes.name,
          ...(attributes.sessionId ? { sessionId: attributes.sessionId } : {}),
          ...(attributes.tags ? { tags: attributes.tags } : {}),
          ...(attributes.metadata ? { metadata: attributes.metadata } : {}),
        },
        async () => {
          const agent = startObservation(
            attributes.name,
            { input: attributes.input, metadata: attributes.metadata },
            { asType: "agent" },
          );

          const run: RunObserver = {
            traceId: agent.traceId,

            generation: ({ model, input, iteration, modelParameters }) => {
              const generation = agent.startObservation(
                `${model} #${iteration}`,
                { model, input, ...(modelParameters ? { modelParameters } : {}) },
                { asType: "generation" },
              );
              return {
                end: ({ output, usage, stopReason }) =>
                  generation
                    .update({
                      output,
                      usageDetails: { input: usage.inputTokens, output: usage.outputTokens },
                      metadata: { stopReason },
                    })
                    .end(),
                fail: (error) =>
                  generation.update({ level: "ERROR", statusMessage: errorMessage(error) }).end(),
              };
            },

            tool: ({ name, toolCallId, input }) => {
              const tool = agent.startObservation(
                name,
                { input, metadata: { toolCallId } },
                { asType: "tool" },
              );
              return {
                end: ({ output, isError, approval }) =>
                  tool
                    .update({
                      output,
                      metadata: { toolCallId, approval },
                      ...(isError
                        ? {
                            level: approval === "denied" ? "WARNING" : "ERROR",
                            statusMessage: approval === "denied" ? "denied by user" : "tool error",
                          }
                        : {}),
                    })
                    .end(),
              };
            },

            end: ({ output, metadata, error }) =>
              agent
                .update({
                  output,
                  ...(metadata ? { metadata } : {}),
                  ...(error ? { level: "ERROR", statusMessage: errorMessage(error) } : {}),
                })
                .end(),
          };

          return fn(run);
        },
      ),
  };
}
