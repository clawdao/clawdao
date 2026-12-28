/**
 * editorScript —— 「拼给 sidecar 的编辑器脚本」的守卫。
 *
 * 钉住 4 件事：
 *   ① ⭐ 脚本里**同时**有 bundle / 令牌 / 胶水（三段必须在一个文件里 ⇒ 顺序确定）；
 *   ② ⭐ 令牌被 **JSON 转义**（含引号 / 反斜杠也不会拼出坏 JS）；
 *   ③ ⭐ 令牌**每次都不一样**（不可预测 ⇒ 消息真伪靠它）；
 *   ④ ⭐ 胶水里**没有** token 字面量（token 只由宿主注入一次）。
 */

import { describe, it, expect } from 'vitest';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import {
  EDITOR_BUNDLE_SOURCE,
  EDITOR_GLUE_SOURCE,
  composeEditorScript,
  createEditorToken,
} from '../editorScript';

describe('composeEditorScript', () => {
  it('⭐⭐ 三段都在（bundle → 令牌 → 胶水）且顺序正确', () => {
    const script = composeEditorScript('TOKEN-1');
    const iBundle = script.indexOf(EDITOR_BUNDLE_SOURCE.slice(0, 200));
    const iToken = script.indexOf('window.__CLAWDAO_EDITOR_TOKEN = "TOKEN-1"');
    const iGlue = script.indexOf(EDITOR_GLUE_SOURCE.slice(0, 200));
    expect(iBundle).toBeGreaterThanOrEqual(0);
    expect(iToken).toBeGreaterThan(iBundle);
    expect(iGlue).toBeGreaterThan(iToken);
  });

  it('⭐ 令牌被 JSON 转义（含引号的令牌不会拼出坏 JS）', () => {
    const script = composeEditorScript('a"b\\c');
    expect(script).toContain('window.__CLAWDAO_EDITOR_TOKEN = "a\\"b\\\\c"');
  });

  it('⭐ bundle 里能认出上游的关键符号', () => {
    expect(EDITOR_BUNDLE_SOURCE).toContain('__openclawEditor');
    expect(EDITOR_BUNDLE_SOURCE).toContain('exportClean');
  });

  it('⭐ 胶水读的是宿主注入的令牌（不自带字面量）', () => {
    expect(EDITOR_GLUE_SOURCE).toContain('__CLAWDAO_EDITOR_TOKEN');
    // ⭐ 判源码必须**先剥注释**（否则文件头那句示例 `… = "<随机令牌>"` 会被误判）
    //   —— 本仓已在 Δ155 / Δ164 两次踩过同一个坑（fix-39 M5 第三次）。
    expect(stripSourceComments(EDITOR_GLUE_SOURCE)).not.toMatch(
      /__CLAWDAO_EDITOR_TOKEN\s*=\s*["']/,
    );
  });

  it('⭐⭐ 画布交互层的每个模块都在脚本里（漏拼 = 运行时才炸）', () => {
    const script = composeEditorScript('TOKEN-1');
    // ⭐ fix-50 新增 `canvasResize`（尺寸怎么算）⇒ 必须一起拼进去。
    //   「新增了模块但忘了拼进 compose」是本仓踩过的真坑（fix-49 M5 同族）。
    expect(script).toContain('NS.resize = {');
    expect(script).toContain('NS.transform = {');
    expect(script).toContain('NS.targets = {');
    expect(script).toContain('NS.overlay = {');
    expect(script).toContain('NS.layer = {');
    expect(script).toContain('NS.panel = {');
    // ⭐ 顺序：resize 必须在 layer 之前（layer 在运行时会调 NS.resize）。
    expect(script.indexOf('NS.resize = {')).toBeLessThan(script.indexOf('NS.layer = {'));
  });
});

describe('createEditorToken', () => {
  it('⭐⭐ 每次都不一样', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => createEditorToken()));
    expect(tokens.size).toBe(50);
  });

  it('⭐ 不是空串、长度够长（不可预测）', () => {
    const t = createEditorToken();
    expect(t.length).toBeGreaterThanOrEqual(16);
  });
});
