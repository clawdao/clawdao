/**
 * Tests for errorHandler — Sub-Plan F-3 U5
 *
 * Coverage:
 *   - Unconfigured image_gen → returns installation suggestion
 *   - Unconfigured video_edit → returns installation suggestion
 *   - Unconfigured run_shell → returns installation suggestion
 *   - Unconfigured web_search → returns configuration hint
 *   - Configured tool failure → passes through with context
 *   - Unknown tool error with "not configured" pattern → generic suggestion
 *   - MCP server offline → specific "start the server" message
 *   - Alternatives list appended when provided
 *   - No alternatives section when list is empty / undefined
 */
import { describe, it, expect } from 'vitest';
import { createToolErrorHandler } from '../errorHandler';

describe('createToolErrorHandler', () => {
  // ── unconfigured known tools ──────────────────────────────────────

  it('returns image_gen installation suggestion when transport is unconfigured', () => {
    const msg = createToolErrorHandler(
      'image_gen',
      new Error('AIGC image generation is not configured. Please wire ComfyUI / Stable Diffusion in Settings.'),
    );
    expect(msg).toContain('图像生成功能未配置');
    expect(msg).toContain('API Key');
    expect(msg).toContain('fal.ai');
  });

  it('returns video_edit installation suggestion when transport is unconfigured', () => {
    const msg = createToolErrorHandler(
      'video_edit',
      new Error('Video editing is not configured. Sub-Plan F will wire ffmpeg.'),
    );
    expect(msg).toContain('视频编辑功能未配置');
  });

  it('returns run_shell installation suggestion when transport is unconfigured', () => {
    const msg = createToolErrorHandler(
      'run_shell',
      new Error('run_shell 暂未启用：需要先在 Tauri 侧接入。'),
    );
    expect(msg).toContain('Shell 执行功能未配置或未授权');
  });

  it('returns web_search configuration hint when transport returns empty error', () => {
    const msg = createToolErrorHandler(
      'web_search',
      new Error('Web search not configured'),
    );
    expect(msg).toContain('网络搜索需要配置搜索 API');
  });

  // ── configured tool failure (pass-through) ────────────────────────

  it('passes through a generic tool failure with context', () => {
    const msg = createToolErrorHandler(
      'file_read',
      new Error('ENOENT: no such file or directory'),
    );
    // No "unconfigured" mention, just the error wrapped
    expect(msg).toContain('file_read');
    expect(msg).toContain('ENOENT');
    expect(msg).not.toContain('未配置');
  });

  it('passes through a non-unconfigured error for known tools', () => {
    // image_gen with a runtime error (not unconfigured)
    const msg = createToolErrorHandler(
      'image_gen',
      new Error('API quota exceeded'),
    );
    expect(msg).toContain('API quota exceeded');
    expect(msg).toContain('image_gen');
  });

  // ── unknown tool with unconfigured pattern ────────────────────────

  it('returns generic suggestion for unknown tool with not-configured pattern', () => {
    const msg = createToolErrorHandler(
      'foo_bar',
      new Error('foo_bar is not configured. Please set up in settings.'),
    );
    expect(msg).toContain('foo_bar');
    expect(msg).toContain('未配置');
    expect(msg).toContain('SKILL/MCP');
  });

  // ── MCP offline ───────────────────────────────────────────────────

  it('returns MCP-specific message when MCP server is offline', () => {
    const msg = createToolErrorHandler(
      'my-mcp-server_tool',
      new Error('MCP transport error: connection refused on localhost:3001'),
    );
    expect(msg).toContain('MCP 服务器连接失败');
    expect(msg).toContain('my-mcp-server_tool');
  });

  it('returns MCP-specific message for ECONNREFUSED pattern', () => {
    const msg = createToolErrorHandler(
      'github_tool',
      new Error('ECONNREFUSED: MCP server not running'),
    );
    expect(msg).toContain('MCP 服务器连接失败');
  });

  // ── alternatives list ─────────────────────────────────────────────

  it('appends alternatives list when provided', () => {
    const msg = createToolErrorHandler(
      'image_gen',
      new Error('not configured'),
      ['file_read', 'web_search', 'code_search'],
    );
    expect(msg).toContain('当前已配置的其他工具');
    expect(msg).toContain('file_read');
    expect(msg).toContain('web_search');
    expect(msg).toContain('code_search');
  });

  it('does not append alternatives when list is empty', () => {
    const msg = createToolErrorHandler(
      'image_gen',
      new Error('not configured'),
      [],
    );
    expect(msg).not.toContain('当前已配置的其他工具');
    expect(msg).toContain('图像生成功能未配置');
  });

  it('does not append alternatives when list is undefined', () => {
    const msg = createToolErrorHandler(
      'image_gen',
      new Error('not configured'),
    );
    expect(msg).not.toContain('当前已配置的其他工具');
    expect(msg).toContain('图像生成功能未配置');
  });

  // ── edge cases ────────────────────────────────────────────────────

  it('handles string errors', () => {
    const msg = createToolErrorHandler('run_shell', 'not configured at all');
    expect(msg).toContain('Shell 执行功能');
  });

  it('handles null/undefined error gracefully', () => {
    // Falls through to generic
    const msg = createToolErrorHandler('some_tool', null);
    expect(msg).toContain('some_tool');
    expect(msg).toContain('调用失败');
  });
});
