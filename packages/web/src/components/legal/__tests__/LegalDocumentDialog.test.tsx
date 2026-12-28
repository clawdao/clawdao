/**
 * LegalDocumentDialog.test.tsx —— 批注（2026-12-13 十五次）守卫
 *
 * 用户决定：**不再弹首启同意弹窗**，「只要在关于页面链接隐私政策和用户协议，用户可查即可，
 * 默认下载使用就是同意用户协议」。
 *
 * 这个查看器就是「可查」那条路：从「关于」点进来的全文阅读器。
 *   L1 隐私政策 / 用户协议都能打开，标题与版本号来自 md 的 frontmatter；
 *   L2 正文是真文本（不是空壳）——政策里必须有真实存储路径与上报端点；
 *   L3「关闭」按钮 / 点遮罩都能关（看文档不需要强制选择）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { LegalDocumentDialog } from '../LegalDocumentDialog';

afterEach(() => cleanup());

describe('LegalDocumentDialog（关于 → 隐私政策 / 用户协议全文）', () => {
  it('L1 隐私政策：标题 + 版本 + 生效日期', () => {
    render(<LegalDocumentDialog kind="privacy" onClose={() => {}} />);
    const dialog = screen.getByTestId('legal-doc-dialog-privacy');
    expect(dialog.textContent).toContain('隐私政策');
    expect(dialog.textContent).toContain('版本 v1');
    expect(dialog.textContent).toContain('2026-12-16');
  });

  it('L2 正文是真实条款（真实存储路径 / 上报端点 / 撤回路径都在）', () => {
    render(<LegalDocumentDialog kind="privacy" onClose={() => {}} />);
    const body = screen.getByTestId('legal-doc-body-privacy');
    expect(body.textContent).toContain('clawdao.db');
    expect(body.textContent).toContain('limschain.com');
    expect(body.textContent).toContain('隐私与数据');
    // 品牌名统一为「亿检智能体」（商标未下来期间不出现 ClawDao）
    expect(body.textContent).toContain('亿检智能体');
  });

  it('L2b 用户协议：覆盖 AI 生成内容标识义务', () => {
    render(<LegalDocumentDialog kind="terms" onClose={() => {}} />);
    const body = screen.getByTestId('legal-doc-body-terms');
    expect(body.textContent).toContain('人工智能生成合成内容标识办法');
    // 协议确认在首启初始化（创建团队）那一步，且是必选（没有额外的强制弹窗）
    expect(body.textContent).toContain('首次初始化（创建团队）时必须勾选同意');
  });

  it('L3 「关闭」按钮 / 点遮罩都能关（看文档不需要强制选择）', () => {
    const onClose = vi.fn();
    const { container } = render(<LegalDocumentDialog kind="terms" onClose={onClose} />);
    fireEvent.click(screen.getByTestId('legal-doc-close-terms'));
    expect(onClose).toHaveBeenCalledTimes(1);

    // 遮罩 = 对话框里那个 `aria-hidden` 的全屏层
    const backdrop = container.querySelector('[aria-hidden="true"].absolute');
    expect(backdrop).toBeTruthy();
    fireEvent.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
