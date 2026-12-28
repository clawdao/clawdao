/**
 * video_edit skill — Sub-Plan C (U2)
 *
 * Edits / transcodes a video using ffmpeg under the hood. Wraps the
 * (planned) `video_edit` Tauri command. The default transport is a
 * "not configured" stub identical in spirit to image_gen: it returns
 * an error string so the LLM can ask the user to enable a backend
 * (or wait for Sub-Plan F to wire the real ffmpeg path).
 *
 * Operations supported (sub-categorized by `operation`):
 *  - "trim": cut [start, end]
 *  - "concat": join multiple inputs (sources is required)
 *  - "transcode": re-encode to a different format/codec
 *  - "thumbnail": extract a frame at `at` (seconds)
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export type VideoOperation = 'trim' | 'concat' | 'transcode' | 'thumbnail';

export interface VideoEditResult {
  outputPath: string;
  duration?: number;
  format: string;
}

export interface VideoEditTransport {
  edit(operation: VideoOperation, params: Record<string, unknown>): Promise<VideoEditResult>;
}

export const unconfiguredVideoEditTransport: VideoEditTransport = {
  async edit() {
    throw new Error('Video editing is not configured. Sub-Plan F will wire ffmpeg through the Tauri side.');
  },
};

export interface VideoEditOptions {
  transport?: VideoEditTransport;
}

const parameters: TSchema = Type.Object({
  operation: Type.Union([
    Type.Literal('trim'),
    Type.Literal('concat'),
    Type.Literal('transcode'),
    Type.Literal('thumbnail'),
  ], { description: '编辑操作类型' }),
  input: Type.String({ description: '输入视频文件路径（concat 时忽略，使用 sources）' }),
  sources: Type.Optional(
    Type.Array(Type.String(), { description: 'concat 时的输入文件列表（绝对路径）' }),
  ),
  output: Type.String({ description: '输出文件路径' }),
  start: Type.Optional(Type.Number({ description: 'trim 起始时间（秒）', minimum: 0 })),
  end: Type.Optional(Type.Number({ description: 'trim 结束时间（秒）', minimum: 0 })),
  at: Type.Optional(Type.Number({ description: 'thumbnail 抽帧时间（秒）', minimum: 0 })),
  format: Type.Optional(
    Type.Union([Type.Literal('mp4'), Type.Literal('webm'), Type.Literal('mov')]),
  ),
});

export function createVideoEditTool(options: VideoEditOptions = {}): ToolDefinition {
  const transport = options.transport ?? unconfiguredVideoEditTransport;
  return {
    name: 'video_edit',
    label: 'Video Edit',
    description:
      '对视频做剪辑 / 拼接 / 转码 / 抽帧。返回输出文件路径。可与 file_read / image_gen 组合使用。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
    ) => {
      const p = (params ?? {}) as {
        operation?: unknown;
        input?: unknown;
        sources?: unknown;
        output?: unknown;
        start?: unknown;
        end?: unknown;
        at?: unknown;
        format?: unknown;
      };
      const operation = p.operation as VideoOperation | undefined;
      if (!operation || !['trim', 'concat', 'transcode', 'thumbnail'].includes(operation)) {
        return encodeError('video_edit', 'INVALID_OPERATION', `operation 必须是 trim/concat/transcode/thumbnail 之一，收到: ${String(operation)}`);
      }
      if (operation !== 'concat' && (typeof p.input !== 'string' || p.input.length === 0)) {
        return encodeError('video_edit', 'INVALID_INPUT', `${operation} 操作需要 input 字符串路径`);
      }
      if (operation === 'concat') {
        if (!Array.isArray(p.sources) || p.sources.length < 2) {
          return encodeError('video_edit', 'INVALID_SOURCES', 'concat 操作需要至少 2 个 source 路径');
        }
      }
      if (typeof p.output !== 'string' || p.output.length === 0) {
        return encodeError('video_edit', 'INVALID_OUTPUT', 'output 必须是非空字符串路径');
      }
      const transportParams: Record<string, unknown> = {
        input: p.input,
        output: p.output,
        format: typeof p.format === 'string' ? p.format : 'mp4',
      };
      if (operation === 'trim') {
        if (typeof p.start !== 'number' || typeof p.end !== 'number') {
          return encodeError('video_edit', 'INVALID_TIMING', 'trim 操作需要 start 和 end 数字（秒）');
        }
        if (p.end <= p.start) {
          return encodeError('video_edit', 'INVALID_TIMING', 'end 必须大于 start');
        }
        transportParams.start = p.start;
        transportParams.end = p.end;
      } else if (operation === 'concat') {
        transportParams.sources = p.sources;
      } else if (operation === 'thumbnail') {
        transportParams.at = typeof p.at === 'number' ? p.at : 0;
      }
      try {
        const result = await transport.edit(operation, transportParams);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ ...result, operation }),
            },
          ],
          details: { operation, outputPath: result.outputPath },
        };
      } catch (err) {
        return encodeError(
          'video_edit',
          'EDIT_FAILED',
          err instanceof Error ? err.message : String(err),
        );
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
