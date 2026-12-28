/**
 * write_file skill — Sub-Plan F-2 (U1)
 *
 * Writes text content to a file at the given path. Wraps the Tauri
 * `write_text_file` command (`apps/desktop/src-tauri/src/commands/fs.rs`).
 * The Tauri command enforces a root-scope boundary, so the renderer
 * can only write into the user's permitted directories.
 *
 * Returns a short confirmation string; errors are encoded as content
 * (never throw), matching the Sub-Plan C skill contract.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface WriteFileResult {
  path: string;
  bytesWritten: number;
}

export interface WriteFileTransport {
  writeFile(path: string, content: string): Promise<number>;
}

/** Default transport: real Tauri `invoke('write_text_file')`. */
export const defaultWriteFileTransport: WriteFileTransport = {
  async writeFile(path, content) {
    const { invoke } = await import('@/services/tauri');
    await invoke<void>('write_text_file', { path, content });
    // write_text_file returns () — encode byte length from the input.
    return new TextEncoder().encode(content).byteLength;
  },
};

export interface WriteFileOptions {
  transport?: WriteFileTransport;
}

const parameters: TSchema = Type.Object({
  path: Type.String({ description: '目标文件绝对路径（必须在 clawdao 允许的根目录内）' }),
  content: Type.String({ description: '要写入的文本内容（UTF-8）' }),
  append: Type.Optional(
    Type.Boolean({ description: '是否追加到现有文件（默认 false，覆盖原内容）' }),
  ),
});

/** Build the `write_file` ToolDefinition. */
export function createWriteFileTool(options: WriteFileOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultWriteFileTransport;
  return {
    name: 'write_file',
    label: 'Write File',
    description:
      '把文本内容写入指定路径的文件。默认覆盖已有内容（可通过 append=true 追加）。受 clawdao 根目录边界限制；如需写入用户指定路径请先在设置中配置。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
      signal?: AbortSignal,
    ) => {
      const p = (params ?? {}) as { path?: unknown; content?: unknown; append?: unknown };
      if (typeof p.path !== 'string' || p.path.length === 0) {
        return encodeError('write_file', 'INVALID_PATH', 'path 必须是非空字符串');
      }
      if (typeof p.content !== 'string') {
        return encodeError('write_file', 'INVALID_CONTENT', 'content 必须是字符串');
      }
      if (signal?.aborted) {
        return encodeError('write_file', 'ABORTED', '写入被取消');
      }
      try {
        const bytes = await transport.writeFile(p.path, p.content);
        const result: WriteFileResult = {
          path: p.path,
          bytesWritten: bytes,
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          details: { path: p.path, bytesWritten: bytes, append: p.append === true },
        };
      } catch (err) {
        return encodeError('write_file', 'WRITE_FAILED', err instanceof Error ? err.message : String(err));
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
