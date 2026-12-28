/**
 * 「更新服务器连不上」—— **行为级**守卫。
 *
 * ── 用户批注（2026-11-03 真机截图）─────────────────────────────────────────
 *   ① 「链接的网络不可访问，不应该弹出错误，提示不可用即可」；
 *   ② 「应提供更多链接端点，只要有一个可用即可」。
 *
 *   ② 由 `apps/desktop/scripts/lib/inject-update-endpoint.mjs` 负责
 *      （构建期把兜底镜像追加进 endpoints）⇒ 有它自己的脚本测试兜着。
 *      本文件只钉 ①。
 *
 * ── 被钉住的不变量 ──────────────────────────────────────────────────────
 *   ① **网络不可达 ≠ 错误**：`classifyUpdateCheck` 把两条来源路径
 *      （Rust 降级成 `Ok(unavailable)` / 老后端抛 `Err(kind='network')`）
 *      **归到同一处**判定 ⇒ 不会只改一条；
 *   ② `unavailable` 态渲染的是**中性**视图：
 *      **不**出现「更新出错」、**不**出现「前往官网下载」、
 *      **不**用红色告警图标；
 *   ③ 真正的错误（清单坏 / 签名不对…）**仍然**走红色错误视图
 *      —— 否则「连不上」和「坏了」就再也分不开了。
 *
 * @module __tests__/appUpdateUnavailable
 */
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }),
}));

import { classifyUpdateCheck, type UpdateStatus } from '../services/appUpdate';
import AppUpdateDialog from '../components/update/AppUpdateDialog';

function renderDialog(status: UpdateStatus): string {
  return renderToStaticMarkup(
    createElement(AppUpdateDialog, {
      open: true,
      onOpenChange: () => {},
      status,
      currentVersion: '1.0.34',
      onCheck: () => {},
      onDownload: () => {},
      onInstall: () => {},
      onRetry: () => {},
    }),
  );
}

describe('classifyUpdateCheck —— 网络不可达不是错误', () => {
  it('Rust 降级路径：Ok(unavailable) ⇒ unavailable', () => {
    const r = classifyUpdateCheck({ ok: true, info: { available: false, unavailable: true } });
    expect(r.outcome).toBe('unavailable');
  });

  it('老后端路径：Err(kind=network) ⇒ unavailable（与上一条归到同一处）', () => {
    const r = classifyUpdateCheck({
      ok: false,
      error: { kind: 'network', message: 'error sending request' },
    });
    expect(r.outcome).toBe('unavailable');
    if (r.outcome === 'unavailable') {
      expect(r.message).toBe('error sending request');
    }
  });

  it('连上了但内容不对 ⇒ 仍然是 error', () => {
    for (const kind of ['http', 'badManifest', 'targetMissing', 'badPubkey', 'signature', 'other'] as const) {
      const r = classifyUpdateCheck({ ok: false, error: { kind, message: 'x' } });
      expect(r.outcome).toBe('error');
    }
  });

  it('正常拿到清单 ⇒ ok', () => {
    const r = classifyUpdateCheck({ ok: true, info: { available: true, version: '1.0.35' } });
    expect(r.outcome).toBe('ok');
    if (r.outcome === 'ok') {
      expect(r.info.version).toBe('1.0.35');
    }
  });
});

describe('AppUpdateDialog —— unavailable 是中性视图，不是错误视图', () => {
  it('显示「暂时无法检查更新」，且**不**出现「更新出错」/「前往官网下载」', () => {
    const html = renderDialog({ state: 'unavailable' });
    expect(html).toContain('update.titleUnavailable');
    expect(html).toContain('update.messageUnavailable');
    expect(html).not.toContain('update.titleError');
    expect(html).not.toContain('update.errorGoToWebsite');
  });

  it('错误态仍然显示「更新出错」与官网兜底（别把两者混为一谈）', () => {
    const html = renderDialog({ state: 'error', kind: 'signature', message: 'bad signature' });
    expect(html).toContain('update.titleError');
    expect(html).toContain('update.errorGoToWebsite');
    expect(html).not.toContain('update.titleUnavailable');
  });

  it('unavailable 态仍然保留「重新检查」与「稍后」两个出口', () => {
    const html = renderDialog({ state: 'unavailable' });
    expect(html).toContain('update.checkNow');
    expect(html).toContain('update.later');
  });
});
