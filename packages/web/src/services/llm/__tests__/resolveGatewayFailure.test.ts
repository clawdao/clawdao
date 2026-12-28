import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  resolveGatewayFailure,
  GATEWAY_BUBBLE_COPY,
} from '../llmSetupPrompt';
// Δ177：扫描必须**先剥注释**。不剥的话，下面三条断言里「某文件不得含 X」
// 会被我自己写的解释性注释直接判失败，而「某文件必须含 X」会被注释
// 判成通过 —— 两种都是假结果（Δ170 的同一族教训）。
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

/**
 * Δ64：两个聊天界面（`SessionPanel` 与 `useCeoChat`）曾经各写一份网关失败判定，
 * 而两份**不一致** —— CEO 那份把认不出来的失败兜底成 `'no-model'`，
 * 于是「网关 5xx（平台侧故障）」被说成「还没有可用的模型」。
 *
 * 那是 Δ47/Δ51 已经修过一次、却在另一个界面复现的谎报。
 * 本组钉住收敛后的单一真相源，并守住「接线」（§10：单一机制）。
 *
 * Δ177：四个入口现在调的是 `resolveChatFailure`（分类 **+ 归因**），
 *       本文件继续钉分类这一半；归因那一半在
 *       `chatFailureAttribution.test.ts`。
 */
describe('Δ64 resolveGatewayFailure：两个聊天界面共用的判定', () => {
  it('网关 5xx → 平台侧故障，**不得**说成「没配模型」', () => {
    // CEO 侧旧实现在这里给的是 'no-model'，文案是「还没有可用的模型」。
    for (const text of [
      'Gateway error: 500 Internal Server Error',
      '502 Bad Gateway',
      '503 Service Unavailable',
    ]) {
      const r = resolveGatewayFailure(text);
      expect(r.isGuided, text).toBe(true);
      expect(r.reason, text).toBe('gateway-unavailable');
      expect(r.reason, text).not.toBe('no-model');
    }
  });

  it('⚠️ 破坏点：气泡文案不得说「配置」——平台侧故障与用户设置无关', () => {
    const { reason } = resolveGatewayFailure('Gateway error: 500');
    const copy = GATEWAY_BUBBLE_COPY[reason];
    expect(copy, '5xx 必须有专属气泡文案').toBeTruthy();
    expect(copy).not.toMatch(/尚未配置|未配置|还没配|没有配置/);
    // 平台侧故障要说清责任在平台，且用户无需改动设置
    expect(copy).toMatch(/平台|官方算力/);
  });

  it('结构化错误码优先于形状（DA10 的 dao_access_denied）', () => {
    const r = resolveGatewayFailure({ code: 'dao_access_denied', message: 'not a member' });
    expect(r.isGuided).toBe(true);
    expect(r.reason).toBe('dao-access-denied');
  });

  it('真没配 Key 仍然走「去配 Key」，不被本次收敛误伤', () => {
    const r = resolveGatewayFailure('no api key');
    expect(r.isGuided).toBe(true);
    expect(r.reason).toBe('no-api-key');
  });

  it('认不出来的非网关失败 → 不弹引导，且**不得**被判成 no-model', () => {
    // 「不知道」不许显示成「你没配」——这是本仓反复修过的一条。
    // 同时它**不该**弹引导卡：陌生错误弹出「去配模型」是误导，
    // 不如让调用方走原有的降级分支（SessionPanel 会退回普通流式对话）。
    const r = resolveGatewayFailure('something went sideways');
    expect(r.isGuided).toBe(false);
    expect(r.reason).not.toBe('no-model');
  });

  it('非网关的普通失败不该弹引导卡片', () => {
    // 主动中断/网络抖动不该把用户拉进配置流程
    for (const text of [ '请求已取消', 'aborted', 'Failed to fetch' ]) {
      expect(resolveGatewayFailure(text).isGuided, text).toBe(false);
    }
  });

  // ── 接线守卫 ────────────────────────────────────────────────────────
  // 纯函数测得再好也证明不了「界面真的调了它」。
  // 组件太大（SessionPanel 两千多行、App.tsx 是入口、useCeoChat / llm-handler
  // 是 hook / handler），所以这里用**源码扫描**钉住接线 ——
  // 本仓已有同类先例（server 侧 `gatewayRouteContract.test.js` 等）。
  //
  // ⚠️ Δ65 的教训：Δ64 只统一了 SessionPanel 与 useCeoChat **两个**入口，
  //   剩下 `App.tsx`（语音转 CEO）与 `llm-handler.ts` 仍各写一份判定 ——
  //   **四个入口、三种行为**。所以这份清单必须列全，
  //   且新加入口时要一并登记，否则「统一」只是收敛了一部分。
  //
  // ⚠️ Δ177：锚点从 `resolveGatewayFailure(` 换成 `resolveChatFailure(`。
  //   **不是把守卫放松**：分类收敛到 `resolveGatewayFailure` 之后，
  //   「谁该为这次失败负责」仍然散在每个调用点手写，而分类器按定义
  //   不知道 provider 身份 ⇒ 四个入口都默认把失败算到了官方网关头上。
  //   `resolveChatFailure` 是把**归因**也收进同一处的那个函数，
  //   守卫跟着它走，意图不变。
  describe('接线：四个聊天入口都必须调 resolveChatFailure', () => {
    // ⚠️ 本文件在 src/services/llm/__tests__/ 下，回到 src/ 要三级 ..
    //   写成两级会指到 src/services，报 ENOENT —— 症状像「文件不存在」。
    const read = (rel: string) =>
      stripSourceComments(readFileSync(join(__dirname, '..', '..', '..', rel), 'utf8'));

    const ENTRY_POINTS: [ string, string ][] = [
      [ 'components/SessionPanel/index.tsx', 'resolveChatFailure(' ],
      [ 'stage/hooks/useCeoChat.ts', 'resolveChatFailure(' ],
      [ 'App.tsx', 'resolveChatFailure(' ],
      [ 'stage/services/handlers/llm-handler.ts', 'resolveChatFailure(' ],
    ];

    for (const [ rel, needle ] of ENTRY_POINTS) {
      it(`${rel} 调 resolveChatFailure`, () => {
        expect(read(rel), `${rel} 没有接上共享判定`).toContain(needle);
      });
    }

    it('⚠️ 破坏点：四个入口不得自己读文案表（抄一份就会与共享表漂移）', () => {
      // 防「空抽」：先自证这个 needle 真的能扫到东西 —— 文案表本身必须还
      // 有一处合法读者（真相源自己）。扫不到 ⇒ 下面那条断言恒绿。
      expect(
        read('services/llm/llmSetupPrompt.ts'),
        '自证失败：真相源里都读不到 GATEWAY_BUBBLE_COPY[，下面那条会恒绿',
      ).toContain('GATEWAY_BUBBLE_COPY[');

      for (const [ rel ] of ENTRY_POINTS) {
        expect(
          read(rel),
          `${rel} 直接读了 GATEWAY_BUBBLE_COPY —— 改共享表时它不会跟着变`,
        ).not.toContain('GATEWAY_BUBBLE_COPY[');
      }
    });

    it('不得再有「认不出来就当没配模型」的兜底（Δ64/Δ65 的缺陷形态）', () => {
      for (const [ rel ] of ENTRY_POINTS) {
        expect(
          read(rel),
          `${rel} 仍在把 null 兜底成 no-model —— 平台侧故障会被说成「你没配」`,
        ).not.toMatch(/gatewayReason\s*\?\?\s*'no-model'/);
      }
    });

    it('不得本地抄一份气泡文案（副本会与共享表漂移）', () => {
      // 这句在 Δ64 之前出现在 useCeoChat 与 llm-handler，App.tsx 也有一份变体。
      // 抄一份的代价：改 GATEWAY_BUBBLE_COPY 时它不跟着变。
      const stale = /尚未配置可用的大模型，已为你打开配置引导/;
      for (const [ rel ] of ENTRY_POINTS) {
        expect(read(rel), `${rel} 里有一份抄写的气泡文案副本`).not.toMatch(stale);
      }
    });
  });
});
