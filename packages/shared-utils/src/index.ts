/**
 * Shared utility functions for ClawDao Agent Runtime
 */

export * from './logger.js';
export * from './ws-connection.js';

/**
 * Check if a port is available by attempting to connect
 */
export async function isPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  try {
    await fetch(`http://${host}:${port}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(1000),
    });
    return false;
  } catch {
    return true;
  }
}

/**
 * Generate a unique ID
 */
export function generateId(prefix = ''): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `${prefix}${prefix ? '-' : ''}${timestamp}-${random}`;
}

/**
 * Sleep for a given number of milliseconds
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Format a date to a human-readable string
 */
export function formatDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Parse a YAML-like manifest string (simplified parser for AgentManifest)
 */
export function parseManifest(yaml: string): Record<string, unknown> {
  const lines = yaml.split('\n');
  const result: Record<string, unknown> = {};
  let currentKey = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^(\w+):\s*(.*)$/);
    if (match) {
      currentKey = match[1];
      result[currentKey] = match[2] || {};
    }
  }

  return result;
}

/**
 * Extract the text message from a Task payload.
 * Prefers `content` (taskQueue convention), falls back to `message` (MCP convention).
 * Returns empty string if neither is present or valid.
 *
 * Defensively guards against accidental object serialization (`[object Object]`).
 */
export function extractTaskMessage(task: { payload: Record<string, unknown> }): string {
  const payload = task.payload;
  let message: unknown;

  if (typeof payload.content === 'string' && payload.content.trim().length > 0) {
    message = payload.content;
  } else if (typeof payload.message === 'string' && payload.message.trim().length > 0) {
    message = payload.message;
  } else if (payload.content !== undefined && payload.content !== null) {
    message = String(payload.content);
  } else if (payload.message !== undefined && payload.message !== null) {
    message = String(payload.message);
  } else {
    message = '';
  }

  const str = String(message).trim();
  // Defensive: catch accidental object serialization
  if (str === '[object Object]' || str === '' || str === 'undefined' || str === 'null') {
    console.error('[extractTaskMessage] Invalid task message extracted:', {
      keys: Object.keys(payload),
      rawContent: payload.content,
      rawMessage: payload.message,
    });
    return '';
  }
  return str;
}

// v1.0.4 shared utilities (see ADR-003 for the exempt strategy)
// Note: redux-thunks.ts requires @reduxjs/toolkit + @tauri-apps/api as peer deps.
//       useSettingsForm.ts requires react as peer dep.
export * from './redux-thunks.js';
export * from './useSettingsForm.js';
export * from './providerCatalog.js'
