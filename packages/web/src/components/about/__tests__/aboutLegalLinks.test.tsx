/**
 * aboutLegalLinks.test.tsx —— 批注（2026-12-13 十五次）守卫
 *
 * 用户决定：「很多客户端软件不需要弹出隐私协议，只要在关于页面链接隐私政策和用户协议，
 * 用户可查即可……默认下载使用就是同意用户协议」。
 *
 * 所以这里钉两件事：
 *   A1 首启同意弹窗**必须不再出现**在壳层（`App.tsx` 不许再挂 `FirstRunConsentModal`、
 *      也不许再 import `usePrivacyConsent`）—— 用户明确否决了那套打断式确认。
 *   A2 「关于」里必须有《用户协议》《隐私政策》的文字入口，点开看到全文；
 *      并写明「安装、启动或实际使用即视为同意」。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

import About from '../About';

const APP_TSX = readFileSync(join(__dirname, '../../../App.tsx'), 'utf8');

function renderAbout() {
  render(
    <About
      currentVersion="1.0.39"
      isVersionLoading={false}
      latestVersion={null}
      latestCheckState="done"
      onClose={() => {}}
      onOpenLink={() => {}}
    />,
  );
}

describe('「关于」里的法律条款入口', () => {
  it('A1 壳层不再挂首启同意弹窗（用户已否决打断式确认）', () => {
    expect(APP_TSX).not.toContain('FirstRunConsentModal');
    expect(APP_TSX).not.toContain('usePrivacyConsent');
  });

  it('A2 关于里有《用户协议》《隐私政策》两个入口 + 默认同意说明', () => {
    renderAbout();
    expect(screen.getByTestId('about-legal-section')).toBeTruthy();
    expect(screen.getByTestId('about-legal-open-terms').textContent).toContain('用户协议');
    expect(screen.getByTestId('about-legal-open-privacy').textContent).toContain('隐私政策');
    expect(screen.getByTestId('about-legal-section').textContent).toContain(
      '首次创建团队时需要勾选同意',
    );
  });

  it('A3 点「隐私政策」⇒ 打开全文（真实条款，不是空壳）', () => {
    renderAbout();
    fireEvent.click(screen.getByTestId('about-legal-open-privacy'));
    const dialog = screen.getByTestId('legal-doc-dialog-privacy');
    expect(dialog).toBeTruthy();
    expect(screen.getByTestId('legal-doc-body-privacy').textContent).toContain('limschain.com');

    // 关闭后回到「关于」
    fireEvent.click(screen.getByTestId('legal-doc-close-privacy'));
    expect(screen.queryByTestId('legal-doc-dialog-privacy')).toBeNull();
  });

  it('A3b 点「用户协议」⇒ 打开全文（含 AI 生成内容标识义务）', () => {
    renderAbout();
    fireEvent.click(screen.getByTestId('about-legal-open-terms'));
    expect(screen.getByTestId('legal-doc-dialog-terms')).toBeTruthy();
    expect(screen.getByTestId('legal-doc-body-terms').textContent).toContain(
      '人工智能生成合成内容标识办法',
    );
  });
});
