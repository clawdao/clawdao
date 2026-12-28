/**
 * `extensions/unattended-model-pin.ts` —— **无人值守回合**用哪个模型的**唯一解析**。
 *
 * ⭐ v1.0.39 / plan 181 —— 真机取证（2026-12-11，用户报「任务中心 → 托管任务」
 *   报 `LLM 请求失败: 404: {"type":"not_found_error",…}`）。
 *   完整取证链见 `docs/plans/v1/v1.0.39/181-hosted-task-llm-404-model-pin.md`。
 *
 * ## 根因（一句话）
 *
 * 托管承接单（`managed-issues/boot.ts`）与公开 issue 抢单器（`issue-agent/boot.ts`）
 * 这两条 **sidecar 原生、无渲染层**的链路，调 `promptEmployee` 时**不钉选模型**
 * ⇒ SDK 走 `findInitialModel()` 的兜底分支，从**内置目录**挑了
 * `deepseek/deepseek-v4-pro`；而 provider composer 会把**用户自配的 provider 级
 * baseUrl** 盖到该内置模型上、**保留内置 api** ⇒ 端点 / 协议混搭 ⇒ 上游 404。
 *
 * 对照组：普通会话与**原生派工**都钉了模型（`dispatch-launch.ts` 用
 * `resolveDispatchModelPin` ⇒ `strictModelPin: true`）⇒ 拿到的是用户自己配过的
 * 模型（`models.json` 里带成对的 `api` + `baseUrl`）⇒ 200 OK。
 *
 * ## 为什么复用 `resolveDispatchModelPin` 而不是新写一套
 *
 * 「派工用哪个模型」已经是本仓的**唯一机制**（v1.0.33 / fix-52）。无人值守回合
 * 是派工的同类 ⇒ 走同一个解析器（coding-standards §10 单一机制）。
 *
 * @module extensions/unattended-model-pin
 */

import { resolveDispatchModelPin, type DispatchModelPinSource } from './dispatch-model-pin';
import { readRoster, type RosterEmployee } from './employee-roster';

/** 一次无人值守回合最终钉选的模型。 */
export interface UnattendedModelPin {
  /** wire provider id（条目 id / 显示名的归一由 `pi-runtime` 的 `resolveProviderRef` 负责）。 */
  provider: string;
  /** model id（provider 目录里的那一项）。 */
  model: string;
  /** 命中的是哪一级：员工显式配置 / CEO（director）记录 / 发起会话。 */
  source: DispatchModelPinSource;
}

/**
 * 解析一次**无人值守回合**要用的模型。
 *
 * 三级顺序（与派工**完全一致**，§10 单一机制）：
 *
 * ```
 * ① 目标员工自己配了引擎+模型 → 用它
 * ② 员工没配（= UI 的「跟随 CEO」）→ 用 CEO 那条 role='director' 记录
 * ③ 都没有 → null（调用方**不钉**，并记一条可见告警）
 * ```
 *
 * ⚠️ ③ 与派工的处理一致：**不猜、不回落到内置目录的默认模型**。
 *   内置默认模型可能与用户自配 provider 的**协议族**不一致（plan 181 §1.4）
 *   ⇒ 钉一个注定 404 的模型比不钉更糟（不钉至少还有 SDK 自己的兜底）。
 *
 * ⚠️ 托管单的执行员工（`issue-fixer` / `issue-triage`）**通常不在花名册里**
 *   ⇒ ① 命中不了 ⇒ 实际走 ②（CEO 那条记录）。这不是兜底，是**主路径**。
 *
 * @param input.employeeId 本次回合的执行员工 id。
 * @param input.roster     花名册（测试可注入；缺省读库）。
 * @returns 钉选结果；解析不出来时 `null`（调用方**不钉**并告警）。
 */
export function resolveUnattendedModelPin(input: {
  employeeId: string;
  roster?: readonly RosterEmployee[];
}): UnattendedModelPin | null {
  const roster = input.roster ?? readRoster();
  const target = roster.find((e) => e.id === input.employeeId) ?? null;
  const director = roster.find((e) => e.role === 'director') ?? null;
  const pin = resolveDispatchModelPin({ target, ceo: director, sourceModel: null });
  if (!pin) return null;
  return { provider: pin.provider, model: pin.model, source: pin.source };
}

/**
 * 把钉选结果摊平成 `promptEmployee` 认识的三个字段。
 *
 * ⚠️ **为什么要一个共享函数**（而不是两条链路各写一遍）：
 *   托管承接单与公开 issue 抢单器是**两条独立链路**（两个目录、两个 boot），
 *   但「把钉选变成 prompt 参数」是**同一个机制** ⇒ 只允许一份实现
 *   （coding-standards §10 单一机制）。漏掉一条 ⇒ 那条链路又会退回
 *   「不钉模型 ⇒ 落进 SDK 内置默认模型 ⇒ 上游 404」（plan 181 的原始事故）。
 *
 * @param pin 钉选结果；`null`（没解析出来）⇒ 返回空对象（**不钉**）。
 * @returns 可直接展开进 `promptEmployee` 请求体的字段。
 */
export function unattendedModelPinFields(pin: UnattendedModelPin | null): {
  modelProvider?: string;
  modelName?: string;
  strictModelPin?: boolean;
} {
  if (!pin) return {};
  return {
    modelProvider: pin.provider,
    modelName: pin.model,
    // ⭐ 钉了模型就**钉死**：钉不上就让本回合失败并回报原因，
    //   绝不静默沿用一个注定 404 的模型（fix-52 的同一条纪律）。
    strictModelPin: true,
  };
}
