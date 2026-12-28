/**
 * Error tracking — capture / report / aggregate (v1.0.21).
 *
 * 见 `docs/plans/v1/08-quality-observability.md` §v1.0.21。
 */
import { counter } from '../telemetry/metrics';

export interface ErrorContext {
  userId?: string;
  sessionId?: string;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
}

export type ErrorLevel = 'info' | 'warn' | 'error';

export interface ErrorRecord {
  id: string;
  message: string;
  stack?: string;
  level: ErrorLevel;
  context: ErrorContext;
  capturedAt: number;
  /** Aggregated count (1 if first occurrence). */
  count: number;
}

export interface ErrorReporter {
  report(records: ErrorRecord[]): void;
}

export class ConsoleErrorReporter implements ErrorReporter {
  report(records: ErrorRecord[]): void {
    for (const r of records) {
      console.error(`[ErrorTracking:${r.level}] ${r.message}`, r.context);
      if (r.stack) console.error(r.stack);
    }
  }
}

const aggregates: Map<string, ErrorRecord> = new Map();
let reporter: ErrorReporter = new ConsoleErrorReporter();
const MAX_AGGREGATES = 1000;

export function setErrorReporter(r: ErrorReporter): void {
  reporter = r;
}

export function getAggregates(): readonly ErrorRecord[] {
  return Array.from(aggregates.values());
}

export function captureException(error: Error, context: ErrorContext = {}): string {
  const key = `${error.message}|${context.tags ? JSON.stringify(context.tags) : ''}`;
  const existing = aggregates.get(key);
  if (existing) {
    existing.count += 1;
    return existing.id;
  }
  const id = `err-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const record: ErrorRecord = {
    id,
    message: error.message,
    stack: error.stack,
    level: 'error',
    context,
    capturedAt: Date.now(),
    count: 1,
  };
  aggregates.set(key, record);
  if (aggregates.size > MAX_AGGREGATES) {
    const firstKey = aggregates.keys().next().value;
    if (firstKey !== undefined) aggregates.delete(firstKey);
  }
  counter('error.exception', 1, { message: error.message.slice(0, 50) });
  reporter.report([record]);
  return id;
}

export function captureMessage(message: string, level: ErrorLevel = 'info', context: ErrorContext = {}): string {
  const key = `${level}:${message}|${context.tags ? JSON.stringify(context.tags) : ''}`;
  const existing = aggregates.get(key);
  if (existing) {
    existing.count += 1;
    return existing.id;
  }
  const id = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const record: ErrorRecord = {
    id,
    message,
    level,
    context,
    capturedAt: Date.now(),
    count: 1,
  };
  aggregates.set(key, record);
  counter(`error.${level}`, 1, { msg: message.slice(0, 50) });
  reporter.report([record]);
  return id;
}

export function clearAggregates(): void {
  aggregates.clear();
}
