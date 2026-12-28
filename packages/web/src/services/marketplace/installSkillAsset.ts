/**
 * installSkillAsset —— 把市场里的「技能」资产**真正装进磁盘**，并**刷新注册表**。
 *
 * ## 为什么把它从 `MarketplaceImportHandler` 里抽出来
 *
 * ⭐ fix-47 的真根因就在这条链路上：
 *
 *   ```
 *   写盘（install_user_skill_files）
 *        └─▶ ❌ 以前**到此为止** —— 内存里的技能注册表还是旧的
 *              ⇒ 「能力」弹窗里**搜不到刚装的技能**（用户 2026-10-30 实测）
 *        └─▶ ✅ 现在必须 `skillService.refreshUserSkills()`
 *              ⇒ 注册表更新 + 通知订阅者（弹窗立刻可见）
 *   ```
 *
 * 而那段逻辑埋在组件的事件处理器里 ⇒ **没法单测** ⇒ 这个 bug 能一直活着。
 * ⇒ 抽成独立函数 ⇒ 可单测 ⇒ 守卫钉住「装完必须刷新」。
 *
 * ⚠️ 本文件**不做权限判断**（D-7：权限必须由 UI 在用户勾选后触发），
 *   只负责「写盘 + 刷新注册表」这两步。
 */

import { userSkillService } from '../skills/userSkillService';
import { skillService } from '../skills/skills';
import { buildSkillFiles, type SkillAsset } from './skillImport';

export interface InstallSkillResult {
  /** 写盘成功的文件数。 */
  written: number;
  /** 写盘失败的文件（相对路径）。 */
  failed: string[];
  /** ⭐ 注册表是否已刷新（刷新失败 ⇒ 技能装了但列表里看不到）。 */
  registryRefreshed: boolean;
}

/**
 * 写入技能文件并刷新注册表。
 *
 * @param asset 市场里的技能资产
 * @param deps 依赖注入口（测试用；生产走默认实现）
 */
export async function installSkillAsset(
  asset: SkillAsset,
  deps: {
    installFiles?: typeof userSkillService.installFiles;
    refresh?: typeof skillService.refreshUserSkills;
  } = {},
): Promise<InstallSkillResult> {
  // ⚠️ **不能**直接取 `skillService.refreshUserSkills`（类方法被解绑 ⇒ `this === undefined`
  //   ⇒ 抛 TypeError 被下面 catch 吞成 `registryRefreshed=false` ⇒ 文件已落盘、技能能用，
  //   但注册表没刷新 ⇒ 能力中心搜不到 / 看不到，只能重启（用户 2026-12 反馈）。
  //   ⇒ 默认实现必须保住接收者（`bind`）。
  const installFiles =
    deps.installFiles ?? userSkillService.installFiles.bind(userSkillService);
  const refresh = deps.refresh ?? skillService.refreshUserSkills.bind(skillService);

  // ⭐ `buildSkillFiles` **永远**会产出一个 `SKILL.md`
  //   （资产里没有就按 frontmatter + 正文生成）⇒ 这里不需要「缺失」分支。
  const files = buildSkillFiles(asset);
  const main = files.find((f) => f.path === 'SKILL.md') ?? files[0];
  const extras = files.filter((f) => f.path !== 'SKILL.md');

  // ⚠️ 走多文件命令：带 scripts/ 的技能只装 SKILL.md 是**跑不起来的**，
  //   看起来装好了、实际一调用就报错 —— 比明确失败更糟。
  const report = await installFiles(
    asset.id,
    main.content,
    extras.map((f) => ({ path: f.path, content: f.content })),
  );

  // ⭐ 装完**必须**刷新注册表 —— 否则「能力」弹窗搜不到它（fix-47）。
  let registryRefreshed = true;
  try {
    await refresh();
  } catch (err) {
    registryRefreshed = false;
    console.error('[installSkillAsset] 刷新技能注册表失败（技能已落盘，但列表里看不到）:', err);
  }

  return {
    written: report.written.length,
    failed: report.failed.map((f) => f.path),
    registryRefreshed,
  };
}
