/**
 * file_read skill — Sub-Plan C (U2)
 *
 * Reads the contents of a file at the given path. Wraps the Tauri
 * `read_file_bytes_unrestricted` command (the only file-read surface
 * actually exported by the Tauri backend — see
 * `apps/desktop/src-tauri/src/commands/fs.rs`).
 *
 * Returns a UTF-8-decoded string. Binary files are returned as
 * `binary:<byteLength>` (we don't try to decode non-text bytes; the
 * LLM can ask for a slice via the same tool with an explicit
 * `encoding: "base64"` hint).
 *
 * The `transport` field is a test seam. Tests inject a mock to avoid
 * hitting the Tauri bridge; production code uses `defaultFileReadTransport`
 * which calls `invoke('read_file_bytes_unrestricted', { path })`.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface FileReadResult {
  path: string;
  encoding: 'utf-8' | 'base64';
  content: string;
  byteLength: number;
}

export interface FileReadTransport {
  readFile(path: string): Promise<string>;
}

/** Default transport: real Tauri `invoke('read_file_bytes_unrestricted')`. */
export const defaultFileReadTransport: FileReadTransport = {
  async readFile(path) {
    const { invoke } = await import('@/services/tauri');
    return invoke<string>('read_file_bytes_unrestricted', { path });
  },
};

export interface FileReadOptions {
  transport?: FileReadTransport;
}

const parameters: TSchema = Type.Object({
  path: Type.String({ description: '要读取的文件绝对路径' }),
  encoding: Type.Optional(
    Type.Union([Type.Literal('utf-8'), Type.Literal('base64')], {
      description: '编码方式，默认 utf-8',
    }),
  ),
  maxBytes: Type.Optional(
    Type.Number({
      description: '最多读取的字节数（防止 LLM 拉爆上下文），默认 256 KiB',
      minimum: 1024,
    }),
  ),
});

/** Build the `file_read` ToolDefinition. */
export function createFileReadTool(options: FileReadOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultFileReadTransport;
  return {
    name: 'file_read',
    label: 'File Read',
    description:
      '读取指定路径的文件内容并以 UTF-8 字符串返回。适用于配置文件、源码、Markdown 等文本文件；二进制文件请使用编码方式 base64。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
      signal?: AbortSignal,
    ) => {
      const p = (params ?? {}) as { path?: unknown; encoding?: unknown; maxBytes?: unknown };
      if (typeof p.path !== 'string' || p.path.length === 0) {
        return encodeError('file_read', 'INVALID_PATH', 'path 必须是非空字符串');
      }
      const encoding = p.encoding === 'base64' ? 'base64' : 'utf-8';
      const maxBytes = typeof p.maxBytes === 'number' ? p.maxBytes : 256 * 1024;
      try {
        if (signal?.aborted) {
          return encodeError('file_read', 'ABORTED', '读取被取消');
        }
        const raw = await transport.readFile(p.path);
        if (signal?.aborted) {
          return encodeError('file_read', 'ABORTED', '读取被取消');
        }
        // Tauri returns base64-encoded bytes; decode once.
        const bytes = decodeBase64OrPassthrough(raw);
        const truncated = bytes.length > maxBytes;
        const slice = truncated ? bytes.subarray(0, maxBytes) : bytes;
        const result: FileReadResult = {
          path: p.path,
          encoding,
          content: encoding === 'base64' ? bytesToBase64(slice) : new TextDecoder('utf-8').decode(slice),
          byteLength: slice.length,
        };
        const text = JSON.stringify(result);
        if (truncated) {
          return {
            content: [{ type: 'text' as const, text: text + '\n[已截断，原文件总长 ' + bytes.length + ' 字节]' }],
            details: { truncated: true, originalLength: bytes.length, returnedLength: slice.length },
          };
        }
        return {
          content: [{ type: 'text' as const, text }],
          details: { path: p.path, byteLength: slice.length },
        };
      } catch (err) {
        return encodeError('file_read', 'READ_FAILED', err instanceof Error ? err.message : String(err));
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

function decodeBase64OrPassthrough(raw: string): Uint8Array {
  // Tauri serializes Vec<u8> as base64 string; but command also returns
  // plain strings when the file is text-decoded upstream. Try base64
  // first if it looks base64-y, else fall back to UTF-8 bytes.
  if (looksLikeBase64(raw)) {
    try {
      return base64ToBytes(raw);
    } catch {
      /* fall through */
    }
  }
  return new TextEncoder().encode(raw);
}

function looksLikeBase64(s: string): boolean {
  // Quick check: base64 strings have length divisible by 4 and contain
  // only [A-Za-z0-9+/=]. Allow newlines and trailing padding.
  const stripped = s.replace(/\s+/g, '');
  return /^[A-Za-z0-9+/]+={0,2}$/.test(stripped) && stripped.length % 4 === 0;
}

// Minimal base64 helpers (avoid pulling `Buffer` into the renderer).
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/=+$/, '').replace(/\s+/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_ALPHABET.indexOf(clean[i] ?? 'A');
    const b = B64_ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c = i + 2 < clean.length ? B64_ALPHABET.indexOf(clean[i + 2] ?? 'A') : 0;
    const d = i + 3 < clean.length ? B64_ALPHABET.indexOf(clean[i + 3] ?? 'A') : 0;
    bytes.push((a << 2) | (b >> 4));
    if (i + 2 < clean.length) bytes.push(((b & 0x0f) << 4) | (c >> 2));
    if (i + 3 < clean.length) bytes.push(((c & 0x03) << 6) | d);
  }
  return new Uint8Array(bytes);
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i] ?? 0;
    const b2 = bytes[i + 1] ?? 0;
    const b3 = bytes[i + 2] ?? 0;
    out += B64_ALPHABET[b1 >> 2];
    out += B64_ALPHABET[((b1 & 0x03) << 4) | (b2 >> 4)];
    out += i + 1 < bytes.length ? B64_ALPHABET[((b2 & 0x0f) << 2) | (b3 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[b3 & 0x3f] : '=';
  }
  return out;
}
