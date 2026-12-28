/**
 * install-app — Pi extension registering the `install_app` tool.
 *
 * v1.0.33 / fix-09（Windows 兼容）
 *
 * ## 为什么需要它
 *
 * 原来的安装链路是「让 LLM 自己敲 `git clone` / `curl` / `npm install`」。
 * 2026-10-20 用户在 Windows 上实测的结果是：
 *
 *   > bash 工具不可用 —— 找不到 shell，`git clone` / `curl` / `bun|npm install` 全部不可用
 *
 * ⇒ 整轮安装什么都没干，CEO 只能回一句「环境级阻塞，根因未变」。
 *
 * 本工具把「把代码取回来」这件事交给**桌面端的原生命令**
 * （Rust `install_remote_app`）：
 *   · 本机有 Git → `git clone --depth 1`（保留 .git，之后能 `git pull`）
 *   · 本机没 Git → **直接下载源码包（ZIP）并解压**（用户零依赖）
 *
 * LLM 这一侧只需要**调一次工具**，不需要有 shell、也不需要懂 git。
 *
 * ## 通道
 *
 * 与 `create_employee` 完全同构：**sidecar 不能直接调 Rust**
 * （5292 是 toolbox 端口，Rust 侧无 /tauri 路由 —— 见 desktop-command.ts 头注），
 * 所以走 ws bus 往返：sidecar 发 `install-app-request` → 桌面端校验 →
 * 桌面调 Rust → 桌面回填结果。
 *
 * 桌面端会校验「这次安装是不是用户点过确认的那次」（installApproval.ts），
 * 对不上就拒绝 ⇒ LLM 不能自己挑 URL / 自己挑目录。
 *
 * @see docs/plans/v1/v1.0.33/fix-09-windows-marketplace-install.md
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { requestDesktopCommand, type DesktopCommandResult } from "./desktop-command";
import { resolveAskPublishTopic } from "./ask-user-question";
import { getApprovalContext } from "../approval-state";
import { getClawdaoConfigHome, getClawdaoHome } from "../paths";

export const INSTALL_APP_TOOL_NAME = "install_app";

/**
 * v1.0.33 / fix-46 —— 扩展的**依赖注入**。
 *
 * ⚠️ 为什么不直接 `import { refreshSkillCatalog } from '../pi-runtime'`：
 *   `pi-runtime.ts` **import** 本扩展 ⇒ 反向 import 会成环
 *   （仓库里同款坑：`dispatch-to-employee.ts` 也是用注入解开的）。
 */
export interface InstallAppDeps {
  /**
   * ⭐ 装完之后**热加载技能清单**（装完即用）。
   *
   * 不传就退化成「装完不刷新」—— 新技能要等下一个会话才看得见。
   */
  refreshSkillCatalog?: (sessionKey: string) => Promise<unknown>;
}

/**
 * 安装超时：5 分钟。
 *
 * ⚠️ 必须有界（AGENTS.md 运行稳定性硬约束 #9：任何 sidecar 请求都不得无上限等待）。
 * 5 分钟够覆盖「几十 MB 源码包 + 解压」；超时按失败处理并回填人话错误。
 */
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

function text(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  return t.length > 0 ? t : undefined;
}

/** 归一化工具结果形状（与 create-employee.ts 同款，见那里的说明）。 */
function toolResult(
  text: string,
  isError = false,
): {
  content: Array<{ type: "text"; text: string }>;
  details: { error: boolean };
  isError: boolean;
} {
  return {
    content: [{ type: "text", text }],
    details: { error: isError },
    isError,
  };
}

/**
 * 取本轮的 bus topic。
 * ⚠️ 必须与 ask_user_question 用**同一套**解析，否则事件会发到没人订阅的 topic 上
 * （表现就是「桌面永远收不到」）。
 *
 * ⭐⭐ v1.0.34 / plan 093 —— **优先用本扩展实例自己的 sessionKey**。
 *
 * ⛔ 旧写法只有 `getApprovalContext()`（**无参**）⇒ 那是「**最近活跃
 *   会话**」⇒ 并发场景下可能指向**别的**会话 ⇒ 安装请求发到别人的
 *   topic ⇒ 桌面端永远收不到（真机 2026-11-06 的同族事故）。
 */
function sessionKeyOf(ctx: unknown, ownSessionKey?: string): string {
  return resolveAskPublishTopic(
    ownSessionKey,
    (ctx as { sessionKey?: string } | undefined)?.sessionKey,
  );
}

/**
 * ⭐ v1.0.33 / fix-46 —— 本会话是否「始终授权」（🔓）。
 *
 * ⚠️ 为什么由**侧写**告诉桌面端，而不是桌面端自己查：
 *   · 侧写本来就持有这个状态（`approval-state.ts`，且**实时同步**）——
 *     `bash`/`write`/`edit` 的审批门用的就是它；
 *   · 桌面端查自己的 store 要跨「FE session id ↔ 侧写 sessionKey」做映射，
 *     极易取错会话（并发会话下更糟）。
 *
 * ⇒ 复用**同一个真相源**，顺带保证「🔓 开着 ⇒ 安装也不弹窗」的语义一致。
 */
function alwaysApproveOf(ownSessionKey?: string): boolean {
  // ⭐⭐ v1.0.34 / plan 093 —— **按 sessionKey 取**（不再取「最近活跃会话」）。
  //
  // ⚠️ 这一条是**安全相关**的：取错会话 ⇒ 「🔓 始终授权」开在 A 会话，
  //   却让 B 会话的安装**免审批**（或者反过来：A 开着却被反复拦）。
  //   无参 `getApprovalContext()` = 「最近活跃会话」⇒ 并发时必错。
  if (!ownSessionKey) return false;
  return getApprovalContext(ownSessionKey)?.alwaysApprove === true;
}

/**
 * ⭐⭐ v1.0.34 / plan 086 W3 —— 「安装方式」的人话（**纯函数**，便于单测）。
 *
 * ## 为什么需要它
 *
 * 旧实现是 `res.method === 'git' ? 'Git 克隆' : '下载源码包'` —— 而
 * `res.method` 在修复前**恒 undefined**（回执路由丢字段）⇒ 这个三元永远走
 * else ⇒ 用户看到的永远是「下载源码包」，即使实际是 `git clone`。
 *
 * ⇒ 文案改成**按 method 分发**；未报告方式时**不猜**（不再默认说「下载源码包」）。
 *   `symlink` 是历史/未来的第三种落地方式（软链接到已存在副本）。
 */
export function describeInstallMethod(method: string | undefined | null): {
  how: string;
  extra: string;
} {
  switch (method) {
    case 'git':
      return { how: 'Git 克隆', extra: '（保留了 .git，之后可以用 git pull 更新）' };
    case 'archive':
      return {
        how: '下载源码包',
        extra: '（未检测到 Git，已改用下载源码包的方式；如需自动更新请安装 Git）',
      };
    case 'symlink':
      return { how: '软链接', extra: '（目标目录指向已存在的本地副本，改动会同时生效）' };
    default:
      return { how: '已完成安装', extra: '（桌面端没有报告安装方式）' };
  }
}

/** ⭐ 测试注入点：把 `requestDesktopCommand` 换成 spy。 */
let installImpl = requestDesktopCommand;
export function __setInstallAppImpl(fn: typeof requestDesktopCommand): void {
  installImpl = fn;
}
export function __resetInstallAppImpl(): void {
  installImpl = requestDesktopCommand;
}

export default function installAppExtension(
  pi: ExtensionAPI,
  deps: InstallAppDeps = {},
  /**
   * ⭐⭐ v1.0.34 / plan 093 —— 本扩展实例所属会话的 bus topic。
   *
   * 生产路径由 pi-runtime 传进来 ⇒ 闭包捕获 ⇒ 不会认错会话。
   */
  ownSessionKey?: string,
) {
  pi.registerTool({
    name: INSTALL_APP_TOOL_NAME,
    label: "Install App",
    description:
      "把一个远程源码仓库/压缩包安装到本地目录（应用市场安装、URL 导入、**用户直接在对话里让你装**都用它）。" +
      "由桌面端原生执行：电脑装了 Git 就克隆仓库，没装 Git 就直接下载源码包解压——" +
      "**不需要你本机有 bash / git / curl**。" +
      "⚠️ 不要自己敲 git clone / curl / npm install 这类命令：Windows 上常常根本没有 shell，" +
      "那样做只会得到一句「命令不可用」，什么也没装上。" +
      `⚠️ 目标目录只能落在 ClawDao 的受管目录里（当前可用：` +
      `技能目录 ${getClawdaoConfigHome()}/skills/<名字>、` +
      `应用目录 ${getClawdaoHome()}/projects/<名字>）；` +
      "装到别处会被桌面端拒绝。" +
      "装技能请用技能目录；装应用请用应用目录。" +
      "⚠️ 桌面端会弹出一次「允许安装」确认 ⇒ 请**告诉用户去点确认**，不要重复调用本工具。" +
      "装完后再检查目录结构、按项目清单完成依赖安装与初始化即可。",
    promptSnippet: "install_app · 安装远程应用到本地目录（原生执行，无需 shell）",
    parameters: Type.Object({
      url: Type.String({
        description:
          "源码地址（仓库页面链接或 .zip 直链，https://）。" +
          "必须是用户在确认弹窗里看到并确认过的那个地址。",
      }),
      targetDir: Type.Optional(
        Type.String({
          description:
            "目标目录（绝对路径）。必须在 ClawDao 的受管目录内" +
            `（技能目录 ${getClawdaoConfigHome()}/skills/<名字>，` +
            `或应用目录 ${getClawdaoHome()}/projects/<名字>）；` +
            "不要自己另造路径。",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const raw = (params ?? {}) as Record<string, unknown>;
      const url = text(raw.url);
      if (!url) {
        return toolResult('缺少 url —— 要装的东西总得有个地址。', true);
      }
      const targetDir = text(raw.targetDir);
      if (!targetDir) {
        return toolResult(
          '缺少 targetDir —— 请使用任务里给出的目标目录，不要自己另选一个。',
          true,
        );
      }

      let res: DesktopCommandResult;
      const sessionKey = sessionKeyOf(_ctx, ownSessionKey);
      try {
        res = await installImpl(
          sessionKey,
          'install-app-request',
          // ⭐ v1.0.33 / fix-46 —— 把「始终授权」一起带上（见 alwaysApproveOf 的注释）。
          {
            url,
            targetDir,
            alwaysApprove: alwaysApproveOf(ownSessionKey),
            // ⭐ v1.0.34 / plan 085 W3 —— 「我最多等你多久」一起下发
            //   （FE 的确认弹窗自毁时长用它 ⇒ 不再自己拍一个数）。
            timeoutMs: INSTALL_TIMEOUT_MS,
          },
          INSTALL_TIMEOUT_MS,
        );
      } catch (err) {
        return toolResult(
          `安装失败：${err instanceof Error ? err.message : String(err)}\n` +
            '如果是因为桌面端没响应，请让用户在「应用」页手动导入，' +
            '或直接用确认弹窗里的「下载」链接手动下载后解压到目标目录。',
          true,
        );
      }

      if (!res.ok) {
        // ⭐ v1.0.33 / fix-46 —— 「未获授权」是**用户可以自己解决**的一类失败
        //   ⇒ 必须说清楚「去哪儿点确认」，否则模型只会反复重试（烧 token）。
        if (res.errorCode === 'NOT_APPROVED') {
          return toolResult(
            `安装未获授权：${res.error ?? '用户还没有确认这次安装。'}\n` +
              '请告诉用户：桌面端会弹出一个「允许安装」的确认框（显示下载地址与安装路径），' +
              '请用户在对话里点「本次允许」。' +
              '**不要重复调用本工具**，用户确认后你可以再调用一次。',
            true,
          );
        }
        if (res.errorCode === 'TARGET_NOT_ALLOWED') {
          return toolResult(
            `安装目录不被允许：${res.error ?? '目标目录不在 ClawDao 的受管目录内。'}\n` +
              `请改用受管目录后重试：技能装到 ${getClawdaoConfigHome()}/skills/<名字>，` +
              `应用装到 ${getClawdaoHome()}/projects/<名字>。`,
            true,
          );
        }
        return toolResult(
          `安装失败：${res.error ?? '未知错误'}\n` +
            '请把失败原因如实告诉用户，并提示可以用确认弹窗里的「下载」链接手动下载源码包，' +
            '解压到目标目录后再重试。不要反复重试同一条命令。',
          true,
        );
      }

      // ⭐⭐ v1.0.33 / fix-46 —— 装完**热加载技能清单** ⇒ 当前会话立刻能用。
      //
      //   不做这一步的后果：新技能要等**下一个会话**才看得见 ⇒
      //   「帮我装个 skill 然后用它改文件」这种诉求当场失败。
      let hotLoaded = '';
      if (deps.refreshSkillCatalog) {
        try {
          const refreshed = (await deps.refreshSkillCatalog(sessionKey)) as
            | { ok: boolean; added?: string[]; reason?: string }
            | undefined;
          if (refreshed?.ok) {
            hotLoaded = refreshed.added && refreshed.added.length
              ? `\n新技能已就绪（当前会话立刻可用）：${refreshed.added.join('、')}`
              : '\n技能清单已刷新。';
          } else {
            hotLoaded = `\n（技能清单刷新失败：${refreshed?.reason ?? '未知原因'} —— ` +
              '新技能可能要等下一个会话才可见。）';
          }
        } catch (err) {
          hotLoaded = `\n（技能清单刷新异常：${err instanceof Error ? err.message : String(err)}）`;
        }
      }

      const { how, extra } = describeInstallMethod(res.method);
      return toolResult(
        `安装成功（${how}${extra}）。\n` +
          `目标目录：${res.path ?? targetDir}\n` +
          `接下来请检查目录结构，并按项目清单完成依赖安装与初始化。${hotLoaded}`,
      );
    },
  });
}
