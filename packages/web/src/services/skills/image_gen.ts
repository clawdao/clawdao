/**
 * image_gen skill — Sub-Plan C (U2)
 *
 * Generates an image from a text prompt. Wraps the (planned)
 * `aigc_image_generate` Tauri command. The default transport is
 * `null` — it reports the unconfigured state back to the LLM in the
 * tool result so the LLM can surface it to the user.
 *
 * ## Why a null default?
 * Sub-Plan C scope says "调 AIGC 图像生成服务（comfyui / stable_diffusion）",
 * but those backends are not yet wired in the Tauri side. The skill
 * registry still exposes this tool so the Employee's system prompt
 * advertises image-generation capability, and the LLM can ask the user
 * to configure a backend (or wait for Sub-Plan F to wire the actual
 * ComfyUI / SD call). Sub-Plan F will replace the `null` default with
 * a real `aigc_image_generate` invoke.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface ImageGenResult {
  imageUrl: string;
  width: number;
  height: number;
  backend: string;
}

export interface ImageGenTransport {
  generate(prompt: string, options: {
    width: number;
    height: number;
    seed?: number;
    style?: string;
  }): Promise<ImageGenResult>;
}

/** Default transport: not yet wired (Sub-Plan F will replace). */
export const unconfiguredImageGenTransport: ImageGenTransport = {
  async generate(prompt, options) {
    void prompt; void options;
    throw new Error('AIGC image generation is not configured. Please wire ComfyUI / Stable Diffusion in Settings (Sub-Plan F).');
  },
};

export interface ImageGenOptions {
  transport?: ImageGenTransport;
}

const parameters: TSchema = Type.Object({
  prompt: Type.String({ description: '图像生成提示词（英文效果更佳）' }),
  width: Type.Optional(Type.Number({ description: '宽度（像素），默认 1024', minimum: 64, maximum: 4096 })),
  height: Type.Optional(Type.Number({ description: '高度（像素），默认 1024', minimum: 64, maximum: 4096 })),
  seed: Type.Optional(Type.Number({ description: '随机种子（可复现）', minimum: 0 })),
  style: Type.Optional(
    Type.Union([
      Type.Literal('photo'),
      Type.Literal('illustration'),
      Type.Literal('anime'),
      Type.Literal('3d'),
    ]),
  ),
});

export function createImageGenTool(options: ImageGenOptions = {}): ToolDefinition {
  const transport = options.transport ?? unconfiguredImageGenTransport;
  return {
    name: 'image_gen',
    label: 'Image Generation',
    description:
      '根据文字提示词生成图片。返回生成图像的 URL（可被 file_read 读取或被 video_edit 嵌入）。需要先在 clawdao 设置中配置 ComfyUI 或 Stable Diffusion 后端。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
    ) => {
      const p = (params ?? {}) as {
        prompt?: unknown;
        width?: unknown;
        height?: unknown;
        seed?: unknown;
        style?: unknown;
      };
      if (typeof p.prompt !== 'string' || p.prompt.trim().length === 0) {
        return encodeError('image_gen', 'INVALID_PROMPT', 'prompt 必须是非空字符串');
      }
      const width = clampInt(p.width, 64, 4096, 1024);
      const height = clampInt(p.height, 64, 4096, 1024);
      const seed = typeof p.seed === 'number' ? p.seed : undefined;
      const style = typeof p.style === 'string' ? p.style : undefined;
      try {
        const result = await transport.generate(p.prompt, { width, height, seed, style });
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ ...result, prompt: p.prompt }),
            },
          ],
          details: { backend: result.backend, imageUrl: result.imageUrl },
        };
      } catch (err) {
        return encodeError(
          'image_gen',
          'GENERATION_FAILED',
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

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
