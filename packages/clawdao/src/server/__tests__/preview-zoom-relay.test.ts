/**
 * preview-zoom-relay.test.ts —— HTML 预览的 **ctrl+滚轮中继**（v1.0.34 / plan 121）
 *
 * ## 为什么需要它
 *
 * 预览 iframe 是 **sidecar 提供的跨源文档** ⇒ iframe 内的 wheel 事件
 * **不会冒泡到父页** ⇒ 宿主挂在预览容器上的 ctrl+滚轮监听**收不到**。
 * ⇒ 由 sidecar 在返回 HTML 时注入一段 relay 脚本（预览同源执行），
 *   用 `window.parent.postMessage` 把滚轮增量上报给宿主。
 *
 * 四条契约：
 *   1. 注入的脚本带 `data-clawdao-zoom` 标记（宿主导出时按标记精确剔除）；
 *   2. 注入点在 `</body>` 之前（没有 `</body>` 就追加到末尾）；
 *   3. 协议只认**自己的来源标记 + 数字 deltaY**（别的 frame 乱发消息不误触发）；
 *   4. ⭐ HTML 预览响应里**确实**带上了这段脚本（不然 ctrl+滚轮在 HTML 页面上无效）。
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { app } from '../launcher';
import { issuePreviewToken } from '../routes/preview';
import {
  injectPreviewZoomRelay,
  isPreviewZoomMessage,
  PREVIEW_ZOOM_MESSAGE_SOURCE,
  PREVIEW_ZOOM_SCRIPT_MARKER_ATTR,
} from '../../shared/preview-zoom';

const root = mkdtempSync(join(tmpdir(), 'clawdao-preview-zoom-test-'));
writeFileSync(join(root, 'index.html'), '<!doctype html><html><body><h1>hi</h1></body></html>');
const token = issuePreviewToken(root).token;

afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

describe('缩放中继 —— 注入', () => {
  test('⭐ 脚本带标记，且在 </body> 之前', () => {
    const out = injectPreviewZoomRelay('<html><body><p>x</p></body></html>');
    expect(out).toContain(PREVIEW_ZOOM_SCRIPT_MARKER_ATTR);
    expect(out.indexOf(PREVIEW_ZOOM_SCRIPT_MARKER_ATTR)).toBeLessThan(out.indexOf('</body>'));
    // 用户自己的内容**原样保留**
    expect(out).toContain('<p>x</p>');
  });

  test('没有 </body> ⇒ 追加到末尾（不吞内容）', () => {
    const out = injectPreviewZoomRelay('<h1>only</h1>');
    expect(out).toContain('<h1>only</h1>');
    expect(out).toContain(PREVIEW_ZOOM_SCRIPT_MARKER_ATTR);
  });

  test('⭐⭐ HTML 预览响应里**确实**带上了中继脚本', async () => {
    const res = await app.request(`/api/preview/${token}/index.html`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(PREVIEW_ZOOM_SCRIPT_MARKER_ATTR);
    expect(body).toContain(PREVIEW_ZOOM_MESSAGE_SOURCE);
    // 用户的原内容仍在
    expect(body).toContain('<h1>hi</h1>');
  });
});

describe('缩放中继 —— 协议', () => {
  test('⭐ 只认自己的来源标记 + 数字 deltaY', () => {
    expect(isPreviewZoomMessage({ source: PREVIEW_ZOOM_MESSAGE_SOURCE, deltaY: -120 })).toBe(true);
    // 别的 frame 乱发 ⇒ 不认
    expect(isPreviewZoomMessage({ source: 'someone-else', deltaY: -120 })).toBe(false);
    expect(isPreviewZoomMessage({ deltaY: -120 })).toBe(false);
    // deltaY 不是数字 ⇒ 不认
    expect(isPreviewZoomMessage({ source: PREVIEW_ZOOM_MESSAGE_SOURCE, deltaY: 'x' })).toBe(false);
    expect(isPreviewZoomMessage(null)).toBe(false);
    expect(isPreviewZoomMessage('x')).toBe(false);
  });
});
