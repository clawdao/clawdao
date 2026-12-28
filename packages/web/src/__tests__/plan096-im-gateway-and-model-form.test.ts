/**
 * plan 096 的**形态守卫** —— v1.0.34。
 *
 * 覆盖两件用户可见的事：
 *
 * ── ① 模型管理「添加」表单的位置 ──────────────────────────────────────────
 *
 * 用户报：「点击『添加』按钮，输入框跑到下面去了」。根因：自定义模型表单
 * 渲染在 **Capabilities 区段之后** ⇒ 弹窗（内容长、可滚动）里用户要滚到
 * 最底才看见表单。
 *
 * 修法：表单移进**模型区段内**（「+ 添加」按钮正下方）+ 打开时 scrollIntoView。
 *
 * ⚠️ 为什么单测抓不到：单测测的是「点添加后模型列表里多了一项」，
 *    测不到**表单渲染在弹窗的哪个位置** ⇒ 必须守源码形态。
 *
 * ── ② IM 设置页的文案 ────────────────────────────────────────────────────
 *
 * 用户报：飞书面板上提示「开始接收**微信**消息」（平台写死）+ 明确提醒
 * 「这里的 gateway 不应该 ClawDao 的 gateway 吧，别搞错了」（术语撞名）。
 *
 * 修法：文案按当前平台生成（「启动飞书连接」等）+ 状态卡片显式消歧。
 *
 * ⚠️ **读源码的守卫必须先剥注释**（本仓 Δ155 / Δ164 / fix-39 三次踩坑）：
 *   注释里写着「接收微信消息」「启动 Gateway」这些**说明文字**会被当成
 *   代码读出来 ⇒ 守卫恒绿、变异直接漏过。
 *   ⇒ 统一用 `test-utils/stripSourceComments`（状态机实现，仓内唯一一份）。
 */
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { stripSourceComments } from '../test-utils/stripSourceComments';
import {
  gatewayActionLabel,
  IM_GATEWAY_DISAMBIGUATION_HINT,
  IM_PLATFORM_CONFIGS,
} from '../services/im/platformMeta';

const SRC_ROOT = join(__dirname, '..');
const FORM_FILE = join(
  SRC_ROOT,
  'components',
  'model-management',
  'ApiProviderConfigForm.tsx'
);
const IM_TAB_FILE = join(SRC_ROOT, 'stage', 'components', 'ImSettingsTab.tsx');

/** 读文件并剥掉注释（行数不变）。 */
function readStripped(file: string): string {
  return stripSourceComments(readFileSync(file, 'utf-8'));
}

/** 相对路径（报错信息用）。⭐ 归一到 POSIX，否则 Windows 上路径对不上。 */
function rel(file: string): string {
  return relative(SRC_ROOT, file).split(sep).join('/');
}

// ── ① 模型管理「添加」表单的位置 ──────────────────────────────────────────

describe('plan096 G5 — 自定义模型表单必须就地展开在「模型」区段内', () => {
  it('表单 JSX 必须排在 Capabilities 区段**之前**', () => {
    const src = readStripped(FORM_FILE);
    const formIdx = src.indexOf('showCustomModelForm &&');
    // ⚠️ 锚点不能用 `{/* Capabilities */}` —— 那是**注释**，剥注释后就没了。
    //    改用 Capabilities 区段的**代码**特征（能力按钮的 map 调用）。
    const capabilitiesIdx = src.indexOf('CAPABILITY_CATALOG.map');

    expect(formIdx, `${rel(FORM_FILE)} 里找不到自定义模型表单的渲染点`).toBeGreaterThan(-1);
    expect(
      capabilitiesIdx,
      `${rel(FORM_FILE)} 里找不到 Capabilities 区段（守卫需要它做锚点）`
    ).toBeGreaterThan(-1);

    // ⚠️ 关键断言：表单在 Capabilities **之前** ⇒ 它落在「模型」区段里，
    //    点完「添加」用户当场就能看见，而不是要滚到弹窗最底。
    expect(
      formIdx,
      `${rel(FORM_FILE)}：自定义模型表单渲染在 Capabilities 区段之后 ⇒ ` +
        `「添加」后表单会掉到弹窗底部（用户报的现象）。` +
        `请把它移回「模型」区段内、「+ 添加」按钮正下方。`
    ).toBeLessThan(capabilitiesIdx);
  });

  it('表单容器必须挂 scrollIntoView 的 ref（否则模型列表很长时仍看不见）', () => {
    const src = readStripped(FORM_FILE);
    expect(src).toContain('customModelFormRef');
    expect(src).toContain('scrollIntoView');
  });
});

// ── ② IM 设置页文案 ───────────────────────────────────────────────────────

describe('plan096 G6 — IM 设置页文案必须平台化 + 与 ClawDao 自身网关消歧', () => {
  it('IM 设置页不得再硬编码平台名（"微信消息"）', () => {
    const src = readStripped(IM_TAB_FILE);
    expect(
      src.includes('微信消息'),
      `${rel(IM_TAB_FILE)}：仍有硬编码的「微信消息」 ⇒ 飞书/钉钉/企业微信面板会显示"微信"。` +
        `请改用 \`{platformName}消息\`。`
    ).toBe(false);
  });

  it('IM 设置页不得再出现「启动 Gateway / 停止 Gateway」字样', () => {
    const src = readStripped(IM_TAB_FILE);
    expect(
      src.includes('启动 Gateway') || src.includes('停止 Gateway'),
      `${rel(IM_TAB_FILE)}：仍用「Gateway」这个词 ⇒ 与 ClawDao 自身的应用网关撞名。` +
        `请改用 \`gatewayActionLabel(platformName, 'start'|'stop')\`。`
    ).toBe(false);
  });

  it('按钮文案必须走 gatewayActionLabel（唯一真相源）', () => {
    const src = readStripped(IM_TAB_FILE);
    expect(src).toContain('gatewayActionLabel');
    expect(src).toContain('IM_GATEWAY_DISAMBIGUATION_HINT');
  });
});

describe('plan096 G6 — gatewayActionLabel 的行为', () => {
  it('按平台生成「启动{平台}连接」/「停止{平台}连接」', () => {
    expect(gatewayActionLabel('飞书', 'start')).toBe('启动飞书连接');
    expect(gatewayActionLabel('飞书', 'stop')).toBe('停止飞书连接');
    expect(gatewayActionLabel('企业微信', 'start')).toBe('启动企业微信连接');
  });

  it('消歧提示必须点明「与 ClawDao 自身的应用网关无关」', () => {
    expect(IM_GATEWAY_DISAMBIGUATION_HINT).toContain('IM 渠道网关');
    expect(IM_GATEWAY_DISAMBIGUATION_HINT).toContain('无关');
  });

  it('每个平台的 steps 里不得再出现「Gateway」字样', () => {
    for (const p of IM_PLATFORM_CONFIGS) {
      for (const step of p.steps) {
        expect(
          step.includes('Gateway'),
          `平台 ${p.name} 的步骤文案仍含「Gateway」：${step}`
        ).toBe(false);
      }
    }
  });
});
