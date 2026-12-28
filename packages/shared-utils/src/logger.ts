/**
 * Structured logging with pino
 *
 * Provides pino logger instances compatible with both Node.js and browser
 * environments. Logs are output in JSON Lines format for structured parsing.
 */

import pino, { type Logger, type LoggerOptions } from 'pino';

/**
 * Log level mapping (pino numeric levels)
 * @see https://github.com/pinojs/pino/blob/main/docs/api.md#levels
 */
export const LOG_LEVELS = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
} as const;

export type LogLevel = keyof typeof LOG_LEVELS;

/**
 * Pino-compatible log line structure (matches Rust backend output)
 */
export interface PinoLogLine {
  level: number;
  time: number;
  pid: number;
  hostname: string;
  name: string;
  msg: string;
  [key: string]: unknown;
}

/**
 * Create a pino logger instance with ClawDao defaults
 *
 * @param name - Logger name (e.g. 'model:duix-avatar')
 * @param level - Minimum log level
 * @param options - Additional pino options
 */
export function createLogger(
  name: string,
  level: LogLevel = 'info',
  options?: Omit<LoggerOptions, 'name' | 'level'>
): Logger {
  const isBrowser = typeof globalThis !== 'undefined' && typeof (globalThis as Record<string, unknown>).window !== 'undefined';

  const baseOptions: LoggerOptions = {
    name,
    level,
    base: {
      pid: isBrowser ? 0 : process.pid,
      hostname: isBrowser ? 'browser' : require('os').hostname(),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...options,
  };

  // In browser, use pretty print for development; in Node, output raw JSON
  if (isBrowser && (import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
    return pino({
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    });
  }

  return pino(baseOptions);
}

/**
 * Default application logger
 */
export const logger = createLogger('clawdao', 'info');

/**
 * Create a child logger for a specific model service
 */
export function createModelLogger(modelKey: string, level?: LogLevel): Logger {
  return createLogger(`model:${modelKey}`, level);
}

/**
 * Format pino log lines for display
 *
 * @param lines - Raw JSON Lines log content
 * @returns Parsed log entries
 */
export function parseLogLines(lines: string): PinoLogLine[] {
  return lines
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line) as PinoLogLine;
      } catch {
        return {
          level: 30,
          time: Date.now(),
          pid: 0,
          hostname: 'unknown',
          name: 'unknown',
          msg: line,
        };
      }
    });
}

/**
 * Filter log lines by minimum level
 */
export function filterLogLines(
  lines: PinoLogLine[],
  minLevel: LogLevel
): PinoLogLine[] {
  const minValue = LOG_LEVELS[minLevel];
  return lines.filter((line) => line.level >= minValue);
}

/**
 * Get human-readable level name from numeric level
 */
export function getLevelName(level: number): string {
  if (level >= 60) return 'FATAL';
  if (level >= 50) return 'ERROR';
  if (level >= 40) return 'WARN';
  if (level >= 30) return 'INFO';
  if (level >= 20) return 'DEBUG';
  return 'TRACE';
}

/**
 * Get color for log level (for terminal/frontend display)
 */
export function getLevelColor(level: number): string {
  if (level >= 60) return '#ff0000'; // FATAL - red
  if (level >= 50) return '#ff4444'; // ERROR - light red
  if (level >= 40) return '#ffaa00'; // WARN - orange
  if (level >= 30) return '#00aa00'; // INFO - green
  if (level >= 20) return '#0088ff'; // DEBUG - blue
  return '#888888'; // TRACE - gray
}
