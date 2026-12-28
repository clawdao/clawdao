import { invoke } from './tauri';
import type { PinoLogLine } from '@clawdao/shared-utils';

export type { PinoLogLine };

/**
 * Get structured logs for a model service
 */
export async function getModelLogs(
  modelKey: string,
  lines: number = 100
): Promise<PinoLogLine[]> {
  return invoke<PinoLogLine[]>('aigc_get_logs', { id: modelKey, lines });
}

/**
 * Get formatted logs (via pino-pretty) for a model service
 * Note: This is for development/debugging use via CLI
 */
export function getPrettyLogCommand(modelKey: string): string {
  // Returns the shell command to view pretty logs
  return `npx pino-pretty "~/Library/Application Support/com.clawdao.app/logs/models/${modelKey}.log"`;
}

/**
 * Subscribe to real-time log updates via Tauri events
 */
export function subscribeToLogs(
  callback: (log: PinoLogLine & { modelKey: string }) => void
): () => void {
  // In a real implementation, this would use Tauri's listen API
  // for streaming log events from the backend
  const handler = (event: Event) => {
    const payload = (event as CustomEvent).detail;
    if (payload) {
      callback(payload);
    }
  };

  window.addEventListener('model:log:line', handler);
  return () => window.removeEventListener('model:log:line', handler);
}
