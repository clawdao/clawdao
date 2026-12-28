/**
 * `features/feedback/issueGates.ts` —— **三道门**的分层判据（plan 122 W5 / 设计底稿 §10.12.5）
 *
 * ## 病根（取证结论）
 *
 * 「agent 能接」与「人能领」是**两套完全独立的判据**，代码零交叉：
 *
 * | | **agent 侧** | **人侧** |
 * |---|---|---|
 * | 判据位置 | ddn-hub `lib/issue-agent-shared.js` | `service/issueContributor.js` |
 * | **类型白名单** | ⭐ `CLAIMABLE_TYPES` = `crash/bug/feature/docs` ⇒ **`question`/`feedback`/`security` 被排除** | ⭐ **完全没有** —— `type` 在 `canRunAgent`/`canClaim`/`claim` 三段里**一次都没出现** |
 * | 等级 | 不看贡献者等级 | `active` + L3/L4 + admin 旁路 |
 *
 * ⇒ ⭐ **Bug A**（`browseQueue.ts:65-67,77-80` 旧实现）：桌面把 **agent 判据**当**人**的判据渲染
 *   ⇒ 对 `type='feedback'` 的 issue 显示「不可认领」，而服务端人侧**其实放行**。
 *
 * ## 修法（R3）：三道门**分别渲染**，绝不合并成一个「不可认领」
 *
 * | 门 | 判据 | 真源 | 非白名单 type 的表现 |
 * |---|---|---|---|
 * | ① **可认领（人）** | `humanClaimable`：**只看等级**（admin 旁路 / P0 官方 / P1 = L4 或 L3+完成单数+评分） | 服务端 `canClaim` | ✅ `feedback/question/security` **人照样能认领** |
 * | ② **ClawDao 能接** | `claimable`：`CLAIMABLE_TYPES` 白名单 | 服务端 agent 判据 | ❌「**ClawDao 不接此类**」 |
 * | ③ **可托管** | ⭐ v1.0.35 / plan 123：**已认领**（服务端 `mine`）—— **不再耦合门②** | 服务端 `canManage`（作者 或 已认领者）才是权威 | 「需先认领这条才能托管」/ 服务端裁决（unknown ⇒ 不拦） |
 *
 * ## ⚠️ 客户端**不复制**判据（G2/G5/G10）
 *
 * 服务端给什么渲染什么：
 * - `humanClaimable`（W0.3 冻结字段）⇒ 门①
 * - `claimable`（既有字段）⇒ 门②
 * - `mine` / `srv` / `reason` ⇒ 私有作用域与托管状态
 *
 * ⇒ **客户端不许**自己写 `CLAIMABLE_TYPES.includes(type)` 去算门②，
 *   也不许自己写等级 ladder 去算门①。都是「双判据」⇒ 必然漂移。
 *
 * ## ⚠️ 服务端还没下发 `humanClaimable` 时怎么办
 *
 * ⚠️ **不猜**：`humanClaimable` 缺失 ⇒ 门① 是 `unknown`（界面显示「以服务端为准」），
 *   **绝不退化成 agent 判据**（那正是 Bug A）。这是本模块与旧实现最关键的区别。
 *
 * @module features/feedback/issueGates
 */

/** 门的状态：可 / 不可 / 服务端还没给。 */
export type GateVerdict = 'yes' | 'no' | 'unknown';

/**
 * 私有 issue（`visibility === 'private'`）。
 *
 * ⭐ 它的托管前置条件**不适用「已认领」**（天生是自己的 —— 见 plan 122 铁律 6
 *   与 Lead 裁决 2）。
 */
export function isPrivateIssue(issue: { visibility?: string | null }): boolean {
  return issue.visibility === 'private';
}

/** 门①：**可认领（人）** —— 只看服务端给的等级判据，**不看 type**。 */
export function humanClaimGate(issue: {
  /** ⭐ 服务端 `canClaim` 的结论（W0.3 冻结字段 `humanClaimable`）。 */
  humanClaimable?: boolean | null;
  /** 私有 issue 不需要认领（天生是自己的）。 */
  visibility?: string | null;
}): { verdict: GateVerdict; reason: string } {
  if (isPrivateIssue(issue)) {
    return { verdict: 'yes', reason: '私有 issue 不需要认领（天生是你的）' };
  }
  if (issue.humanClaimable === true) return { verdict: 'yes', reason: '' };
  if (issue.humanClaimable === false) {
    return { verdict: 'no', reason: '你的贡献者等级还不够（可以在讨论里积累）' };
  }
  // ⚠️ 服务端没给 ⇒ unknown。**绝不**拿 agent 判据顶上（Bug A 就是这么来的）
  return { verdict: 'unknown', reason: '以服务端为准' };
}

/**
 * 门②：**ClawDao 能接** —— 服务端 agent 判据（`claimable`，含 type 白名单）。
 *
 * ⚠️ 这个判据在**私有 issue** 上不适用：私有单不走 agent 公共抢单池，
 *   它只会被「创建者那台机器」定向领取 ⇒ 门② 对私有单恒为 `yes`（本机接）。
 */
export function agentClaimGate(issue: {
  claimable?: boolean | null;
  claimBlockedReason?: string | null;
  visibility?: string | null;
}): { verdict: GateVerdict; reason: string } {
  if (isPrivateIssue(issue)) return { verdict: 'yes', reason: '' };
  if (issue.claimable === true) return { verdict: 'yes', reason: '' };
  if (issue.claimable === false) {
    return {
      verdict: 'no',
      // ⭐ 原因**分开说**（设计底稿 J 节：「两种拒绝原因分开说」）：
      //   type 不在白名单 ⇒「ClawDao 不接此类」；状态不在可接范围 ⇒「ClawDao 暂不能接」
      reason: issue.claimBlockedReason || 'ClawDao 暂不能接',
    };
  }
  return { verdict: 'unknown', reason: '以服务端为准' };
}

/**
 * 门③：**可托管**。
 *
 * ⭐⭐ **v1.0.35 / plan 123 改口径**（用户 2026-11-16 拍板「放宽门禁」）：
 *
 *   **旧**：托管 = ①已认领 **∧** ②ClawDao 能接（type 白名单 / P0 官方专属）
 *   ⇒ 后果：一条 P0 在公共列表里**永远勾不上**，界面只给一个原生 hover 提示
 *     ⇒ 用户看到的就是「点了没反应」（真实反馈截图）。
 *
 *   **新**：托管 = **用户主动把一条交给自己的机器** ⇒ 与「从公共池抢单」是**两件事**：
 *   - 「ClawDao 能接」（门②）说的是**公共抢单池**的白名单（type / P0 官方专属）；
 *   - 「托管」是**定向**的（`auto_manage.instanceId` = 本机）⇒ 服务端 `canManage`
 *     才是权威判据（**作者 或 已认领者**）。
 *   - 取证：服务端托管下发通道 `view=auto-managed` **不**按 type / P0 过滤
 *     （ddn-hub `issueAgentBrowse.js`）⇒ 旧门禁是**客户端自加**的。
 *
 * ⚠️ 客户端**仍然不自己算**「我是不是作者」⇒ 服务端没给 `mine` 时判据是 `unknown`
 *   （**允许勾选**，由服务端裁决；被拒时界面透传服务端的人话原因）。
 */
export function manageGate(issue: {
  humanClaimable?: boolean | null;
  claimable?: boolean | null;
  claimBlockedReason?: string | null;
  /** 服务端：当前用户已认领这条（`assigneeType='human'` 且是自己）。 */
  mine?: boolean | null;
  /** 服务端：本机托管事实（`auto_manage.mgEnabled`）。 */
  srv?: boolean | null;
  visibility?: string | null;
}): { verdict: GateVerdict; reason: string } {
  // 私有 issue：天生是自己的 ⇒ 不需要「已认领」这道前置
  if (isPrivateIssue(issue)) {
    return { verdict: 'yes', reason: '' };
  }
  // 「已认领」来自服务端（`mine`）；明确**不是**我 ⇒ 拦住并写明原因
  if (issue.mine === false) return { verdict: 'no', reason: '需先认领这条才能托管' };
  if (issue.mine === true) return { verdict: 'yes', reason: '' };
  // ⚠️ 服务端没给 ⇒ **不猜**（unknown），但**不拦**（服务端 canManage 会裁决）
  return { verdict: 'unknown', reason: '服务端说了算' };
}

/** 三道门的聚合视图（界面直接用这一份渲染）。 */
export interface IssueGates {
  human: { verdict: GateVerdict; reason: string };
  agent: { verdict: GateVerdict; reason: string };
  manage: { verdict: GateVerdict; reason: string };
}

/** 一次算出三道门（**唯一**入口 —— 别在组件里各算一遍）。 */
export function resolveIssueGates(issue: {
  humanClaimable?: boolean | null;
  claimable?: boolean | null;
  claimBlockedReason?: string | null;
  mine?: boolean | null;
  srv?: boolean | null;
  visibility?: string | null;
}): IssueGates {
  return {
    human: humanClaimGate(issue),
    agent: agentClaimGate(issue),
    manage: manageGate(issue),
  };
}

/** 门状态的展示文案（**人话**，不出现字段名 —— G8）。 */
export const GATE_LABEL: Record<GateVerdict, string> = {
  yes: '可以',
  no: '不可以',
  unknown: '以服务端为准',
};

/**
 * ⚠️ 旧 `browseQueue.ts` 里那条判断「这是不是设备链路不可用」的正则**保留** —— 它是对的
 *   （降级到公开只读的判据）。但**不可认领的原因**不许再用它得出的结论（Bug A）。
 */
