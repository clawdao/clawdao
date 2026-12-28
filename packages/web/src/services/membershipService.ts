// Membership / user-center service.
//
// ── plan 065 Δ280（本文件发生过一次**删除**）────────────────────────────────
// 这里原来有一个 `getMembershipInfo()`，整体返回**硬编码**的
//   pointsLabel: '0' / energyLabel: '0.00K' /
//   plan: { tierLabel: '终身版', expiresAt: '2036/5/6', daysRemaining: 3516, devicesUsed: 3 }
// 它被 `MemberBenefitsModal` 渲染成「我的点数 0 / 大模型能量 0.00K / 终身版 / 剩 3516 天」。
//
// ⚠️⚠️ 为什么**整块删掉**而不是「接上真数据」：
//   真算力额度来自官方网关账本（`store/officialGatewaySlice.balance`），
//   而「点数」是一套**网关侧不存在**的商业产品概念 —— 服务端没有任何端点返回它。
//   于是这里只有两个选择：① 继续显示写死的 0；② 承认它没有数据源。
//   本 plan 的原则是「**不知道不许显示成 0**」（Δ47/Δ70），
//   而写死的 `'0'` 是那个原则的**最坏形式** —— 它不是「读不到」，是**假装读到了**。
//   ⇒ 保留字段形状只会给下一个人留一个「填真值」的位置，从而保留假值。
//
// ⭐ 现在这个服务**只**提供 4 张能力卡的静态文案（营销素材），
//   它们的真实状态一律由 `MemberBenefitsModal` 标注「尚未接入」。
//   算力数字**一个都不在这里** —— 唯一的真值是 officialGatewaySlice。
//
// 守卫：`components/account/__tests__/membershipNumbersMustNotBeMocked.test.ts`
//   （含「本文件里不得再出现 pointsLabel/energyLabel/tierLabel 这类字段」的断言）

export type MembershipFeatureAccent = 'orange' | 'blue' | 'cyan' | 'green';
export type MembershipFeatureIconKind = 'crown' | 'cloud' | 'play' | 'monitor';

export interface MembershipFeature {
  key: string;
  title: string;
  description: string;
  iconKind: MembershipFeatureIconKind;
  accent: MembershipFeatureAccent;
}

/**
 * 只剩**营销素材**，没有任何用户账户数据。
 *
 * ⭐ 字段名刻意不含任何「量」的语义（points / energy / plan / expires / devices）——
 * 一旦这些名字回来，它们就会重新变成一个「看起来有数据源」的假入口。
 */
export interface MembershipInfo {
  features: MembershipFeature[];
}

class MembershipService {
  async getMembershipInfo(): Promise<MembershipInfo> {
    return {
      features: [
        { key: 'private-model', title: '专享模型', description: '本地免费一键搭建',  iconKind: 'crown',   accent: 'orange' },
        { key: 'cloud-model',   title: '云端模型', description: '无需占用本地资源',  iconKind: 'cloud',   accent: 'blue' },
        { key: 'smart-live',    title: '智能直播', description: '数字人 / 语音直播', iconKind: 'play',    accent: 'cyan' },
        { key: 'live-interact', title: '直播互动', description: '云端大模型知识库',  iconKind: 'monitor', accent: 'green' },
      ],
    };
  }
}

export const membershipService = new MembershipService();

