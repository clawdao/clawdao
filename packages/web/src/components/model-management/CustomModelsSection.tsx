/**
 * CustomModelsSection — 设置 → 模型管理 的「使用自定义算力」选项。
 *
 * ── 它在「算力来源」单选组里的位置 ──────────────────────────────────────
 *   模型管理页上，**算力来源**是一个单选组（`computeSource.ts`）：
 *
 *     ( ) 使用亿检链官方算力     ← OfficialGatewaySwitch（card 变体）
 *     ( ) 使用自定义算力         ← 本组件
 *
 *   两个 radio 共用 `name="clawdao.computeSource"` ⇒ 浏览器层面就是一组单选框，
 *   **恒有且只有一个选中**（用户诉求：「两个开关不能并存」）。
 *
 *   真值：`activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID` ⇒ 官方算力在用；
 *   否则自定义算力在用。与 resolver 第 0 步、`OfficialGatewaySwitch` 的
 *   「已开启」判据**同源**（§10 单一机制）⇒ 界面与运行时不可能分叉。
 *
 * ── ⭐ 三条不可让步的约束 ────────────────────────────────────────────────
 *   ① **官方算力开着时，整块自定义 UI 根本不进渲染树**
 *     （Tab / 「+ 添加模型」/ 条目列表一起消失）。
 *     折叠会让用户以为「模型还在，只是收起了」——而要求是「不并存」。
 *   ② **选「自定义算力」会真正把官方算力关掉**（不是只把界面切回来）：
 *     走 `setOfficialGatewayEnabled(false)` 这条既有路径 ⇒ 员工的原绑定
 *     按快照恢复、LLM 选择回到用户自己的条目 ⇒ **运行时**也回到自定义算力。
 *     只改界面不改运行时 = 两个开关又并存了（这正是本次要消灭的缺陷）。
 *   ③ **绝不动用户的模型配置**：选来源不删条目、不改 `enabled`、
 *     不改用户的默认模型。关掉官方算力时恢复的是**官方算力接管前**的快照。
 *
 * @module components/model-management/CustomModelsSection
 */
import React, { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '../../store';
import { setOfficialGatewayEnabled } from '../../store/officialGatewayThunks';
import { COMPUTE_SOURCE_RADIO_NAME, isOfficialComputeOn } from './computeSource';

export interface CustomModelsSectionProps {
  /**
   * 「当前有没有**用户自己**的模型条目」。
   *
   * ⚠️ 调用方必须把**系统条目**（官方算力那条）排除掉 ——
   *   否则全新安装（只有官方算力一条）也会被判成「有自定义条目」。
   * 这个值只参与**文案**（提示用户还剩几个模型），不参与渲染判据。
   */
  hasCustomEntries: boolean;
  /** 关闭时**完全不渲染**的自定义区。 */
  children: ReactNode;
}

export const CustomModelsSection: React.FC<CustomModelsSectionProps> = ({
  hasCustomEntries,
  children,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const activeLlmId = useSelector((state: RootState) => state.model?.activeModelIds?.llm);
  const officialOn = isOfficialComputeOn(activeLlmId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * 选「自定义算力」⇒ 官方算力必须**真的**关掉。
   *
   * ⚠️ 为什么不能只切界面：官方算力开着时，`activeModelIds.llm` 指向网关条目，
   * resolver 第 0 步就会优先命中它 ⇒ 运行时仍然用官方算力 ⇒
   * 界面说「自定义」、运行时用官方 ⇒ 两个开关又并存了。
   */
  const handleSelectCustom = useCallback(async () => {
    if (!officialOn) return;
    setBusy(true);
    setError(null);
    try {
      await dispatch(setOfficialGatewayEnabled(false)).unwrap();
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换算力来源失败，请重试');
    } finally {
      setBusy(false);
    }
  }, [dispatch, officialOn]);

  return (
    <>
      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-claude-text">使用自定义算力</h3>
            <p className="mt-1 text-xs text-claude-textSecondary leading-relaxed">
              选它表示「聊天和所有 AI 员工都用你自己的模型」
              （大模型 / 云端模型 / 远程模型 / 本地模型）。
              你的配置不会被删除，随时可以切回官方算力。
            </p>
          </div>

          <label className="flex items-center gap-2 cursor-pointer shrink-0">
            <input
              type="radio"
              name={COMPUTE_SOURCE_RADIO_NAME}
              value="custom"
              checked={!officialOn}
              disabled={busy}
              onChange={() => void handleSelectCustom()}
              aria-label="使用自定义算力"
              className="w-4 h-4 accent-claude-accent disabled:opacity-50"
            />
            <span className="text-sm text-claude-textSecondary">
              {busy ? '切换中…' : officialOn ? '已关闭' : '已开启'}
            </span>
          </label>
        </div>

        {/* 官方算力在用 ⇒ 自定义算力**不在用**。这句把「为什么现在
            自定义区是收起的」说清楚，免得用户以为模型被删了。 */}
        {officialOn && (
          <p className="mt-3 text-xs text-claude-textSecondary">
            当前正在使用亿检链官方算力。选上面的「使用自定义算力」即可切回你自己的模型。
            {hasCustomEntries ? '' : '（你目前还没有自己的模型。）'}
          </p>
        )}

        {error && <p className="mt-2 text-xs text-red-500">{error}</p>}
      </div>

      {/* ⚠️ 必须是 `&&` 而不是 `hidden` / `max-h` / `<details>`：
          要求是「官方算力在用时整块自定义 UI 不渲染」。
          顺带堵掉一条路径：自定义条目里的「设为默认」按钮点不到 ⇒
          不可能再把 `activeModelIds.llm` 从网关条目改回自有条目
          ⇒ 官方总开关的「已开启」不会莫名其妙翻面。 */}
      {!officialOn && children}
    </>
  );
};
