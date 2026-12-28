/**
 * appInstallTask — 「安装应用到本地」的 CEO 委派任务派发（§10 唯一实现位置）
 *
 * 两个入口共用同一套流程：
 *  - 发现页「安装」（MarketplaceInstallHandler，deep-link / postMessage 触发）
 *  - 应用页「导入 → 从 URL 导入」（ProjectsPage）
 *
 * 流程：enqueueTask(content=系统任务) → taskQueueMiddleware 派员工执行
 * → 任务中心全程可视 → 成功后 taskQueue.slice 的 registerMarketplaceProject
 * 自动把安装目录注册进「应用」列表（等价于手动「导入 → 使用现有文件夹」）。
 */

import { emit } from '@/services/tauri';
import type { AppDispatch } from '../store';
import { store } from '../store';
import { enqueueTask } from '../store/slices/taskQueue.slice';
import { pickDirectory } from './fs/directoryPicker';

export type InstallOrigin = 'marketplace' | 'url-import';

export interface InstallTaskInput {
  name: string;
  url: string;
  targetDir: string;
  /** 应用市场价格类型；URL 导入没有此概念，留空即可 */
  priceType?: 'free' | 'points' | 'paid';
  /** 应用市场资源 uuid；URL 导入没有，留空即可 */
  uuid?: string;
  origin: InstallOrigin;
}

export const PRICE_LABEL: Record<'free' | 'points' | 'paid', string> = {
  free: '免费',
  points: '积分',
  paid: '付费',
};

/** 清洗应用名为合法目录名（保留中英文/数字/点/横线/下划线） */
export function sanitizeDirName(name: string, fallback: string): string {
  // \w 不含 CJK：中文名（如「数据分析助手」）会被整体清洗成 "_"，
  // 导致 clone 目标目录变成 projects/_。改用 Unicode property escape。
  return name.replace(/[^\p{L}\p{N}._-]+/gu, '_') || fallback;
}

/**
 * 跨平台拼接安装路径。
 *
 * ⚠️ **不要用 `${base}/${name}`** —— 那是 POSIX 写法。
 *   Windows 上 `getDefaultProjectsDir()` 返回的是
 *   `C:\Users\yanxing\ClawDao\projects`，硬拼一个 `/` 会得到
 *   `C:\Users\yanxing\ClawDao\projects/亿检链智能体` ——
 *   混用分隔符在 Windows 上多数 API 能忍，但**用户看到的就是这串**，
 *   截图里那个「`projects/亿检链智能体`」就是这么来的，
 *   而它被当成字面目录名传给 `git clone` / 解压时就会多出一层目录。
 *
 *   ⇒ 统一走 `joinDirectoryPath()`，它按 base 的形态给分隔符
 *     （Windows `\` / POSIX `/`）。
 *
 * ⭐ v1.0.33 fix-15 —— 以前这里走 Tauri 的 `join()`（`@tauri-apps/api/path`），
 *   那是**原生插件** ⇒ 浏览器形态直接抛错 ⇒ 「应用市场安装 → 更改安装目录」
 *   在浏览器里必挂。`joinDirectoryPath()` 不依赖原生插件，两种形态都能用。
 */
export async function joinInstallPath(base: string, name: string): Promise<string> {
  const { joinDirectoryPath } = await import('./fs/directoryPicker');
  return joinDirectoryPath(base, name);
}

/** 确认弹窗「更改…」：选一个父目录，返回 父目录/应用名；取消返回 null */
export async function pickInstallParentDir(name: string, fallback: string): Promise<string | null> {
  // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`
  //   （浏览器形态 = 走 gateway 的目录浏览器，不再是「点了没反应」）。
  const selected = await pickDirectory({
    title: '选择安装目录（应用将安装到其子目录）',
  });
  if (selected) {
    return await joinInstallPath(selected, sanitizeDirName(name, fallback));
  }
  return null;
}

// 兜底 assigneeId：当前组织无任何员工时，落到这个固定 ID。
// 真正的执行还是要看 taskQueueMiddleware 能否找到对应 agent；
// 找不到就在任务中心显示「无员工可派」并 fail。
const FALLBACK_ASSIGNEE_ID = 'operator';

// 选目标员工：active → org 第一个 → fallback ID
export function pickAssigneeId(): string {
  const state = store.getState() as any;
  const employees: any[] = state.employee?.items ?? [];
  const activeId = state.employee?.activeEmployeeId;
  const active = employees.find((e) => e?.id === activeId);
  if (active) return active.id;
  if (employees.length > 0 && employees[0]?.id) return employees[0].id;
  return FALLBACK_ASSIGNEE_ID;
}

/** 构造系统任务描述（员工 → LLM 的指令） */
export function buildInstallPrompt(input: InstallTaskInput): string {
  // ⚠️ **不要在这里教 LLM 敲 `git clone` / `curl` / `npm install`**。
  //   2026-10-20 用户实测（Windows）：CEO 派工后员工回的是
  //   「bash 工具不可用 —— 找不到 shell，git clone / curl / bun|npm install 全部不可用」，
  //   整轮安装等于没干。
  //   下载这件事已经由桌面端的原生命令 `install_app` 兜住了
  //   （有 Git 走 clone，没 Git 直接下载源码包解压），
  //   LLM 只需要**调工具**，不需要有 shell。
  const steps = `任务步骤：
1. **第一步必须调用 \`install_app\` 工具**（参数：url + targetDir）。
   它由桌面端原生执行：有 Git 就克隆仓库，没有 Git 就直接下载源码包解压，
   **不需要你本机有 bash / git / curl**。
   ⚠️ 不要自己敲 \`git clone\` / \`curl\` / \`wget\` / \`npm install\` 这类命令——
   Windows 上很可能根本没有 shell，敲了必然失败。
2. \`install_app\` 成功后，检查目录结构（README / package.json / .clawdao/project.json 等）
3. 如果是 ClawDao 应用，按 .clawdao/project.json 完成依赖安装和初始化
   （如果本机没有可用的命令行环境，不要反复重试，直接在汇报里说明即可）
4. 在 session 里汇报安装结果（成功/失败 + 路径 + 下一步建议）`;

  if (input.origin === 'url-import') {
    return `【系统任务：应用安装（CEO 委派）】

请从以下 URL 安装应用「${input.name}」到本地目录：${input.targetDir}

- 来源 URL：${input.url}
- 目标目录：${input.targetDir}

${steps}

注：用户已在「应用」页确认从 URL 导入，无需再次确认，直接执行。`;
  }

  return `【系统任务：应用市场安装（CEO 委派）】

请从应用市场安装「${input.name}」到本地目录：${input.targetDir}

- 来源 URL：${input.url}
- 类型：${PRICE_LABEL[input.priceType ?? 'free']}
- 目标目录：${input.targetDir}

${steps}

注：用户已在 DDN-Hub 应用市场点击「安装」按钮并确认了安装路径，无需再次确认，直接执行。`;
}

/** 会话/通知里的一行展示摘要（完整指令仍通过 content 原样发给 LLM） */
export function buildInstallDisplayContent(input: InstallTaskInput): string {
  return input.origin === 'url-import'
    ? `【系统任务：应用安装（CEO 委派）】从 URL 安装「${input.name}」到本地目录：${input.targetDir}`
    : `【系统任务：应用市场安装（CEO 委派）】从应用市场安装「${input.name}」到本地目录：${input.targetDir}`;
}

/**
 * 派发 CEO 委派安装任务：enqueueTask → taskQueue middleware 自动执行，
 * 并 emit 'marketplace-install-task' 让 App.tsx 切到任务中心视图。
 * params.marketplace 是注册钩子（registerMarketplaceProject）的输入。
 */
export async function dispatchCeoInstallTask(
  dispatch: AppDispatch,
  input: InstallTaskInput,
): Promise<void> {
  try {
    const assigneeId = pickAssigneeId();
    const action = await dispatch(
      enqueueTask({
        content: buildInstallPrompt(input),
        displayContent: buildInstallDisplayContent(input),
        assignerId: 'user',
        assigneeId,
        priority: 'normal',
        dependsOn: [],
        source: 'direct',
        delegationChain: [assigneeId],
        // 让 taskQueue 知道这是个安装任务（成功后可自动注册到「应用」）
        taskType: 'generic',
        params: {
          marketplace: {
            uuid: input.uuid,
            name: input.name,
            url: input.url,
            priceType: input.priceType ?? 'free',
            targetDir: input.targetDir,
          },
        },
      }),
    );
    const created = action.payload as { id?: string } | undefined;
    console.log(
      '[app-install-task] enqueued task',
      created?.id,
      '→',
      assigneeId,
      'targetDir:',
      input.targetDir,
    );

    // 通知 App.tsx 切到任务中心视图
    await emit('marketplace-install-task', { taskId: created?.id });
  } catch (err) {
    console.error('[app-install-task] dispatch failed:', err);
    // 失败时也派一个失败记录任务，让任务中心至少能看到尝试过
    try {
      const assigneeId = pickAssigneeId();
      await dispatch(
        enqueueTask({
          content: `❌ 创建「${input.name}」安装任务失败：${err instanceof Error ? err.message : String(err)}\n目标目录：${input.targetDir}`,
          assignerId: 'user',
          assigneeId,
          priority: 'high',
          dependsOn: [],
          source: 'direct',
          delegationChain: [assigneeId],
          taskType: 'generic',
        }),
      );
      await emit('marketplace-install-task', {});
    } catch (innerErr) {
      console.error('[app-install-task] fallback enqueue also failed:', innerErr);
    }
  }
}
