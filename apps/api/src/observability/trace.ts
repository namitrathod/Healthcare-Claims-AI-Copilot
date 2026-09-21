import { randomUUID } from "node:crypto";
import { trace, SpanStatusCode, context } from "@opentelemetry/api";
import { BasicTracerProvider, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { config } from "../config.js";
import { insertMetric, insertSpan } from "../db/queries.js";

const provider = new BasicTracerProvider();
provider.addSpanProcessor(
  new SimpleSpanProcessor({
    export(_spans, callback) {
      callback({ code: 0 });
    },
    shutdown() {
      return Promise.resolve();
    },
  }),
);
provider.register();

const tracer = trace.getTracer("claims-copilot");

export type SpanAttributes = Record<string, string | number | boolean | null>;

export async function withSpan<T>(input: {
  name: string;
  traceId?: string;
  runId?: string | null;
  tenantId?: string | null;
  attributes?: SpanAttributes;
  fn: () => Promise<T>;
}): Promise<T> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const spanId = randomUUID();
  return tracer.startActiveSpan(input.name, async (span) => {
    try {
      if (input.attributes) {
        const attributes: Record<string, string | number | boolean> = {};
        for (const [key, value] of Object.entries(input.attributes)) {
          if (value !== null) attributes[key] = value;
        }
        span.setAttributes(attributes);
      }
      const result = await input.fn();
      span.setStatus({ code: SpanStatusCode.OK });
      persist(input, spanId, "ok", started, startedAt, null);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "span failed";
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      persist(input, spanId, "error", started, startedAt, message);
      throw error;
    } finally {
      span.end();
    }
  });
}

function persist(
  input: {
    name: string;
    traceId?: string;
    runId?: string | null;
    tenantId?: string | null;
    attributes?: SpanAttributes;
  },
  spanId: string,
  status: string,
  started: number,
  startedAt: string,
  error: string | null,
) {
  const latencyMs = Date.now() - started;
  const active = trace.getSpan(context.active());
  insertSpan({
    id: spanId,
    traceId: input.traceId ?? active?.spanContext().traceId ?? spanId,
    runId: input.runId ?? null,
    parentId: null,
    name: input.name,
    tenantId: input.tenantId ?? null,
    status,
    startedAt,
    endedAt: new Date().toISOString(),
    latencyMs,
    attributes: { ...input.attributes, error },
  });
  if (config.otlpEndpoint) {
    void fetch(config.otlpEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: input.name, traceId: input.traceId, latencyMs, status }),
    }).catch(() => undefined);
  }
}

export function recordMetric(name: string, value: number, tenantId: string | null, attributes: SpanAttributes = {}) {
  insertMetric(name, value, tenantId, attributes);
}

export function logEvent(event: string, fields: Record<string, unknown>) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}
