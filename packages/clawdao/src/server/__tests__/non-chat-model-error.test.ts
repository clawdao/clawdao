/**
 * G6 —— 「模型不支持对话」类错误必须**可行动**（v1.0.34）。
 *
 * 现场问题（2026-11 用户实测）：CEO 模型选成本地 Ollama 的
 * `x/flux2-klein:latest`（图像生成模型），发消息只能看到裸 400：
 *
 * ```
 * Gateway error: 500 Internal Server Error — {"error":"LLM 请求失败:
 *   ollama API error (400): {\"message\":\"\\\"x/flux2-klein:latest\\\"
 *   does not support chat\"...}"}
 * ```
 *
 * 渲染层已探测能力并把这类模型从选择器 / models.json 剔除；但**老进程、
 * CLI、员工已绑定**的请求仍会发出去 ⇒ 错误通道必须给出「换一个支持对话的
 * 模型」这种可行动的中文说明，而不是让用户对着英文 400 发呆。
 *
 * 判据：
 *   - 文案含模型名 +「不支持对话」+ 指引（设置 → 模型）；
 *   - **原始错误详情不丢**（排障要证据）；
 *   - 其它错误一个字都不改（不误伤）。
 */
import { describe, expect, test } from 'bun:test';
import {
  buildNonChatModelErrorMessage,
  extractAssistantFailure,
  extractNonChatModelId,
  failureHttpResponse,
  isNonChatModelError,
} from '../assistant-failure';
import { findRouteSource } from './helpers/find-route-source';
import { stripComments } from './helpers/strip-comments';

/** 实测形状：Ollama 400 body 里的引号被 JSON 转义成 `\"`。 */
const OLLAMA_RAW =
  'ollama API error (400): {"message":"\\"x/flux2-klein:latest\\" does not support chat"}';

describe('isNonChatModelError / extractNonChatModelId', () => {
  test('识别 Ollama 的 "does not support chat"', () => {
    expect(isNonChatModelError(OLLAMA_RAW)).toBe(true);
    expect(isNonChatModelError('"x flux2" does not support chat')).toBe(true);
  });

  test('识别 OpenAI 兼容服务的 "is not a chat model" 措辞', () => {
    expect(isNonChatModelError('model "bge-m3" is not a chat model')).toBe(true);
  });

  test('识别中文措辞（后端自身也可能这样报）', () => {
    expect(isNonChatModelError('该模型不支持对话')).toBe(true);
  });

  test('普通错误不误判', () => {
    expect(isNonChatModelError('invalid params, tool id not found')).toBe(false);
    expect(isNonChatModelError('rate limit exceeded')).toBe(false);
    expect(isNonChatModelError('')).toBe(false);
    expect(isNonChatModelError(undefined)).toBe(false);
  });

  test('从 JSON 转义引号里取出模型 id（不带反斜杠）', () => {
    expect(extractNonChatModelId(OLLAMA_RAW)).toBe('x/flux2-klein:latest');
    expect(extractNonChatModelId('"x/flux2-klein:latest" does not support chat')).toBe(
      'x/flux2-klein:latest',
    );
  });

  test('取不到模型名 ⇒ null（不编造）', () => {
    expect(extractNonChatModelId('does not support chat')).toBeNull();
  });
});

describe('G6 buildNonChatModelErrorMessage — 可行动文案', () => {
  test('含模型名 +「不支持对话」+ 指引 + 原始错误详情', () => {
    const message = buildNonChatModelErrorMessage(OLLAMA_RAW);
    expect(message).toBeTruthy();
    expect(message).toContain('x/flux2-klein:latest');
    expect(message).toContain('不支持对话');
    expect(message).toContain('设置 → 模型');
    // 原始错误必须保留（排障证据）
    expect(message).toContain('does not support chat');
    expect(message).toContain('ollama API error (400)');
  });

  test('取不到模型名时退化成「所选模型」，仍然可行动', () => {
    const message = buildNonChatModelErrorMessage('server says: does not support chat');
    expect(message).toContain('所选模型');
    expect(message).toContain('不支持对话');
  });

  test('其它错误 ⇒ null（调用方原样透传）', () => {
    expect(buildNonChatModelErrorMessage('rate limit exceeded')).toBeNull();
    expect(buildNonChatModelErrorMessage('invalid params, tool id not found')).toBeNull();
  });
});

describe('G6 extractAssistantFailure — 错误通道接入', () => {
  test('stopReason=error + does not support chat ⇒ 可行动中文文案', () => {
    const result = extractAssistantFailure([
      { role: 'assistant', stopReason: 'error', errorMessage: OLLAMA_RAW },
    ]);
    expect(result?.kind).toBe('error');
    expect(result?.message).toContain('x/flux2-klein:latest');
    expect(result?.message).toContain('不支持对话');
    expect(result?.message).toContain('设置 → 模型');
  });

  test('其它 provider 错误原样透传（一个字都不改）', () => {
    const result = extractAssistantFailure([
      { role: 'assistant', stopReason: 'error', errorMessage: 'invalid params, tool id not found' },
    ]);
    expect(result?.message).toBe('LLM 请求失败: invalid params, tool id not found');
  });

  test('无 errorMessage 的老文案不变', () => {
    const result = extractAssistantFailure([{ role: 'assistant', stopReason: 'error' }]);
    expect(result?.message).toBe('LLM 请求失败（provider 未返回错误详情）');
  });
});

// ⭐ v1.0.34 —— **路由层**：已知「模型不支持对话」不许再包成 500。
//
// 现场：`POST /api/employee/:id/prompt` 对任何 `success:false` 一律 500
// ⇒ 用户看到 "Gateway error: 500 Internal Server Error"，以为是平台炸了。
// 这是**用户改一个模型绑定就能修好**的配置问题 ⇒ 422 + code
// `model_not_chat_capable`；其它失败保持 500 语义不变。
describe('G7 failureHttpResponse — 状态码与 code 契约', () => {
  test('model_not_chat_capable ⇒ 422 + code，文案含模型名/指引', () => {
    const failure = extractAssistantFailure([
      { role: 'assistant', stopReason: 'error', errorMessage: OLLAMA_RAW },
    ]);
    expect(failure?.code).toBe('model_not_chat_capable');

    const http = failureHttpResponse({ error: failure!.message, failureCode: failure!.code });
    expect(http.status).toBe(422);
    expect(http.status).not.toBe(500);
    expect(http.body.code).toBe('model_not_chat_capable');
    expect(http.body.error).toContain('x/flux2-klein:latest');
    expect(http.body.error).toContain('不支持对话');
    expect(http.body.error).toContain('设置 → 模型');
  });

  test('其它失败保持 500、且**不带** code（不误标）', () => {
    const other = extractAssistantFailure([
      { role: 'assistant', stopReason: 'error', errorMessage: 'rate limit exceeded' },
    ]);
    const http = failureHttpResponse({ error: other!.message, failureCode: other!.code });
    expect(http.status).toBe(500);
    expect(http.body.code).toBeUndefined();
    expect(http.body.error).toBe('LLM 请求失败: rate limit exceeded');
  });

  test('截断（truncated）失败也保持 500', () => {
    const truncated = extractAssistantFailure([
      {
        role: 'assistant',
        stopReason: 'length',
        content: [],
        usage: { totalTokens: 124_026, output: 1 },
      },
    ], 128_000);
    const http = failureHttpResponse({ error: truncated!.message, failureCode: truncated!.code });
    expect(http.status).toBe(500);
    expect(http.body.code).toBeUndefined();
  });
});

describe('G7b 路由**接线**——状态映射只有一份实现、且真的被调用', () => {
  test('routes/employee.ts 的失败分支调用 failureHttpResponse（剥注释后）', () => {
    const source = findRouteSource("app.post('/api/employee/:id/prompt'");
    const code = stripComments(source.src);

    // 真的调用了唯一映射实现
    expect(code).toContain('failureHttpResponse(out.result)');
    // 不许再出现「success:false 一律 500」的旧写法
    expect(code).not.toContain('{ error: out.result.error }, 500');
  });
});
