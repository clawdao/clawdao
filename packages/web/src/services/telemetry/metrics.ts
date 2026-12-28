/**
 * Metrics — counter / gauge / histogram (v1.0.21).
 *
 * 见 `docs/plans/v1/08-quality-observability.md` §v1.0.21。
 *
 * Memory buffer with 60s flush.  In v1.0.21 the flush is a no-op (just
 * emits to console); future versions can plug in a real exporter
 * (Prometheus / OpenTelemetry / etc.).
 */

export interface MetricSample {
  name: string;
  value: number;
  tags: Record<string, string>;
  timestamp: number;
}

export interface MetricsSink {
  emit(samples: MetricSample[]): void;
}

export class ConsoleSink implements MetricsSink {
  emit(samples: MetricSample[]): void {
    for (const s of samples) {
      console.log(`[Metric] ${s.name} = ${s.value}`, s.tags);
    }
  }
}

export class MemoryBufferSink implements MetricsSink {
  private buffered: MetricSample[] = [];
  emit(samples: MetricSample[]): void {
    this.buffered.push(...samples);
  }
  drain(): MetricSample[] {
    const out = this.buffered;
    this.buffered = [];
    return out;
  }
  size(): number {
    return this.buffered.length;
  }
}

const buffer: MetricSample[] = [];
let sink: MetricsSink = new ConsoleSink();
const MAX_BUFFER = 10_000;

export function setSink(s: MetricsSink): void {
  sink = s;
}

export function getBufferSnapshot(): readonly MetricSample[] {
  return buffer;
}

export function counter(name: string, value: number, tags: Record<string, string> = {}): void {
  record({ name: `counter.${name}`, value, tags, timestamp: Date.now() });
}

export function gauge(name: string, value: number, tags: Record<string, string> = {}): void {
  record({ name: `gauge.${name}`, value, tags, timestamp: Date.now() });
}

export function histogram(name: string, value: number, tags: Record<string, string> = {}): void {
  record({ name: `histogram.${name}`, value, tags, timestamp: Date.now() });
}

function record(sample: MetricSample): void {
  buffer.push(sample);
  if (buffer.length > MAX_BUFFER) {
    // Drop oldest 10% to bound memory
    buffer.splice(0, Math.floor(MAX_BUFFER * 0.1));
  }
}

let flushTimer: ReturnType<typeof setInterval> | null = null;
export function startAutoFlush(intervalMs = 60_000): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => flush(), intervalMs);
}
export function stopAutoFlush(): void {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
}
export function flush(): void {
  if (buffer.length === 0) return;
  const snapshot = buffer.splice(0, buffer.length);
  sink.emit(snapshot);
}
