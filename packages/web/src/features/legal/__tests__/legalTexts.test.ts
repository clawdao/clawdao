/**
 * features/legal/__tests__/legalTexts.test.ts —— 法律文本与代码的**版本对齐**守卫
 *
 * ⭐ v1.0.39 / P0-3。守两件事：
 *   ① `docs/legal/*.md` 真的被打进 bundle（`?raw` 跨包导入在 vitest/build 里都通）；
 *   ② md frontmatter 的 `policyVersion` 与 sidecar 的 `TELEMETRY_CONSENT_VERSION`
 *      **相等** —— 否则「政策改版 ⇒ 重新征求同意」这条承诺是空话。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PRIVACY_POLICY, TERMS_OF_SERVICE, currentPolicyVersion, toBlocks } from '../legalTexts';

describe('法律文本（docs/legal/*.md 为唯一来源）', () => {
  it('隐私政策与用户协议都取自仓库 md（不是 TS 里的副本）', () => {
    expect(PRIVACY_POLICY.markdown.length).toBeGreaterThan(2000);
    expect(TERMS_OF_SERVICE.markdown.length).toBeGreaterThan(2000);
    expect(PRIVACY_POLICY.markdown).toContain('隐私政策');
    expect(TERMS_OF_SERVICE.markdown).toContain('用户协议');
    // ⭐ 正文里**不含** frontmatter 分隔符（被剥掉了）。
    expect(PRIVACY_POLICY.markdown.startsWith('---')).toBe(false);
  });

  /**
   * ⭐ 批注（2026-12-13 十四次）—— **商标还没下来，协议里不许出现 ClawDao**：
   *   对外产品名统一写「亿检智能体」。
   *
   * 判据刻意留了口子：`ClawDao` **只允许出现在反引号里的代码/路径标识**
   * （`~/ClawDao/projects/`、`CLAWDAO_HOME`、`packages/clawdao/...`）——
   * 那些是运行时的真实目录与变量名，改成中文会让用户找不到自己的数据。
   * 剥掉行内代码后还有 `ClawDao` ⇒ 就是漏改的品牌名，直接红。
   */
  it('品牌名统一为「亿检智能体」：剥掉代码标识后不许再有 ClawDao', () => {
    for (const doc of [PRIVACY_POLICY, TERMS_OF_SERVICE]) {
      expect(doc.title).toContain('亿检智能体');
      expect(doc.title).not.toContain('ClawDao');
      const withoutInlineCode = doc.markdown.replace(/`[^`\n]*`/g, '');
      expect(withoutInlineCode).not.toContain('ClawDao');
    }
  });

  it('frontmatter 的 policyVersion 与 sidecar 的 TELEMETRY_CONSENT_VERSION 相等', () => {
    const repoRoot = path.resolve(__dirname, '../../../../../..');
    const settingsSrc = readFileSync(
      path.join(repoRoot, 'packages/clawdao/src/server/telemetry/settings.ts'),
      'utf-8',
    );
    const match = settingsSrc.match(/export const TELEMETRY_CONSENT_VERSION\s*=\s*(\d+)/);
    expect(match).not.toBeNull();
    const sidecarVersion = Number(match![1]);

    expect(currentPolicyVersion()).toBeGreaterThan(0);
    expect(currentPolicyVersion()).toBe(sidecarVersion);
  });

  it('md 里必须写明「不做空话」的实质条款（防止被改成模板）', () => {
    // 政策必须逐项列出真实存储路径与真实上报字段。
    for (const needle of ['CLAWDAO_HOME', 'clawdao.db', 'sessions', 'limschain.com', '隐私政策']) {
      expect(PRIVACY_POLICY.markdown).toContain(needle);
    }
    // 必须给出可点出的撤回/关闭路径，而不是只写「联系我们」。
    expect(PRIVACY_POLICY.markdown).toContain('隐私与数据');
    // 协议必须覆盖 AI 生成内容标识义务（用户明确的硬要求）。
    expect(TERMS_OF_SERVICE.markdown).toContain('人工智能生成合成内容标识办法');
  });

  it('toBlocks 只产出受支持的块类型（不含 HTML 注入面）', () => {
    const blocks = toBlocks('# 标题\n\n## 小节\n- 项一\n- 项二\n\n> 引用\n\n| a | b |');
    expect(blocks.map(b => b.kind)).toEqual(['h1', 'h2', 'list', 'quote', 'table']);
    expect(blocks[0].lines[0]).toBe('标题');
    expect(blocks[2].lines).toEqual(['项一', '项二']);
  });
});
