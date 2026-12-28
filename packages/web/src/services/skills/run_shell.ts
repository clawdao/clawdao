/**
 * run_shell skill — Sub-Plan F-2 (U1)
 *
 * Executes a shell command and returns stdout/stderr/exitCode.
 *
 * ## Security note
 * Sub-Plan F-2 inherits the Sub-Plan C risk-mitigation pattern: this
 * skill is *not* auto-enabled. A real `run_shell` would let an LLM
 * execute arbitrary code on the user's machine. The default transport
 * is therefore a "not configured" stub that surfaces a clear error
 * string to the LLM (and ultimately the user) — the same shape
 * `image_gen` and `video_edit` use for their not-yet-wired backends.
 *
 * When/if a future sub-plan ships a sandboxed shell command (e.g. a
 * Tauri command that uses `tauri-plugin-shell` with explicit
 * allow-listing), the `transport` is the seam: swap in a real one and
 * the skill becomes functional without touching the rest of the code.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

export interface RunShellTransport {
  exec(command: string, options: {
    cwd?: string;
    timeoutMs: number;
  }): Promise<ShellResult>;
}

/** Default transport: not yet wired (Sub-Plan F-2 will replace). */
export const unconfiguredRunShellTransport: RunShellTransport = {
  async exec() {
    throw new Error(
      'run_shell 暂未启用：需要先在 Tauri 侧接入 tauri-plugin-shell 并配置白名单，' +
      '否则 LLM 可执行任意命令有安全风险（Sub-Plan F-2 风险表）。',
    );
  },
};

export interface RunShellOptions {
  transport?: RunShellTransport;
}

const parameters: TSchema = Type.Object({
  command: Type.String({ description: '要执行的 shell 命令' }),
  cwd: Type.Optional(Type.String({ description: '工作目录（绝对路径）' })),
  timeoutMs: Type.Optional(
    Type.Number({ description: '超时（毫秒），默认 10000，最大 60000', minimum: 100, maximum: 60000 }),
  ),
});

export function createRunShellTool(options: RunShellOptions = {}): ToolDefinition {
  const transport = options.transport ?? unconfiguredRunShellTransport;
  return {
    name: 'run_shell',
    label: 'Run Shell',
    description:
      '在用户机器上执行 shell 命令并返回 stdout/stderr/exitCode。受 Tauri 沙箱白名单约束；目前默认未启用，需要先在设置中配置。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
    ) => {
      const p = (params ?? {}) as {
        command?: unknown;
        cwd?: unknown;
        timeoutMs?: unknown;
      };
      if (typeof p.command !== 'string' || p.command.trim().length === 0) {
        return encodeError('run_shell', 'INVALID_COMMAND', 'command 必须是非空字符串');
      }
      if (p.cwd !== undefined && typeof p.cwd !== 'string') {
        return encodeError('run_shell', 'INVALID_CWD', 'cwd 必须是字符串');
      }
      const timeoutMs = clampInt(p.timeoutMs, 100, 60000, 10000);
      const startedAt = Date.now();
      try {
        const result = await transport.exec(p.command, {
          cwd: typeof p.cwd === 'string' ? p.cwd : undefined,
          timeoutMs,
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          details: {
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            truncated: result.stdout.length > 64 * 1024,
          },
        };
      } catch (err) {
        return encodeError(
          'run_shell',
          'EXEC_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        void startedAt;
      }
    },
  } as unknown as ToolDefinition;
}

function encodeError(tool: string, code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, tool, message }),
      },
    ],
    details: { error: true, code },
  };
}

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
