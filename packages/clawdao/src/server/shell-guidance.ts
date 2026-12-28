/**
 * shell-guidance.ts — v1.0.34 / fix-56：**模型可见的 shell 命令卫生**。
 *
 * ## 为什么需要这条提示
 *
 * 2026-11-09 的阶梯图改版会话（`~/ClawDao/sessions/employee:…:007f883b…jsonl`）
 * 34 分钟里有 **25 分钟**是 5 次 300 秒 bash 超时，根因链：
 *
 *   ① 模型把临时脚本写到 `/tmp/diff*.ts`，再用 `bun run /tmp/...` 跑；
 *   ② `/tmp` 不在项目里 ⇒ bun 触发**依赖自动安装**（去 registry 拉 sharp）
 *      ⇒ 进程卡住不返回；
 *   ③ ClawDao 的 shell 默认超时（fix-12，300s）把它砍掉，但**返回体里只有
 *      一行 timeout、没有任何 stdout** ⇒ 模型看不到「脚本其实已经输出过」；
 *   ④ 模型**原样重试了 5 次**（每次 5 分钟）——其中 A17 已经试出
 *      `(cmd) & sleep; kill` 的绕法，A19/A21 又退回直接跑。
 *
 * 仓库里其实早就记录过这个坑（`shell-timeout.ts` 头注），但**模型看不到源码注释**
 * ⇒ 同一块石头反复绊倒。这条常量把「模型必须知道的三件事」放进 system prompt：
 *
 *   - 临时脚本写项目内，别写 `/tmp`；必须 `/tmp` 时用 `bun --no-install`；
 *   - 超时后**不要原样重试**，先判断「是不是已经跑完只是进程没退」；
 *   - 预计会挂的命令，主动给 bash 的 `timeout` 参数（秒）。
 *
 * ⚠️ 这里**不写具体工具路径**：路径由 `shell-path.ts` 在启动时补进 PATH，
 *   提示词只说行为准则，避免两处知识各写一份、迟早漂移。
 */

// ⭐ v1.0.38 / plan 168 W4 —— 中间产物目录白名单**从 `workspace-hygiene.ts` 取**
//   （单一机制：模型按提示词写的目录名，清理器必须认；两处各写一份必然漂移）。
import { TEMP_DIR_NAMES, CLEANABLE_MARKER } from './workspace-hygiene';

const TEMP_DIRS_TEXT = TEMP_DIR_NAMES.map((n) => `\`${n}/\``).join(' / ');

/**
 * 追加到 system prompt 的 shell 卫生提示。
 *
 * ⚠️ 内容冻结守卫（`shell-guidance.test.ts`）会用**字面量**断言下面四个关键短语：
 *   `scripts/_scratch/`、`bun --no-install`、`不要原样重试`、`timeout`。
 *   改文案时要么保留它们，要么同步改守卫（别只改一边）。
 */
export const SHELL_COMMAND_HYGIENE_NOTE =
  '\n\n## shell 命令卫生（避免 5 分钟死等）\n' +
  '- **临时脚本一律写到项目目录内**（例如 `scripts/_scratch/`），不要写到 `/tmp` 再用 `bun` 运行：' +
  '`/tmp` 不在项目里，bun 会触发依赖自动安装，可能卡住不返回。' +
  '如果必须用 `/tmp`，请用 `bun --no-install`（约 1 秒报错，而不是挂 5 分钟）。\n' +
  '- **命令超时（timeout）后不要原样重试**：先确认它是否其实已经打印了结果、' +
  '只是进程/子进程没退出；再换策略（把脚本放进项目目录 / 加 `--no-install` / 换实现方式），' +
  '同一形状的命令最多重试一次。\n' +
  '- 预计可能挂住的命令，主动给 bash 工具的 `timeout` 参数设上限（单位秒，例如 `timeout: 60`），' +
  '不要让一次卡死吃掉整个回合。\n' +
  '\n## 中间产物与产物归档（运行结束自动处理）\n' +
  `- **中间产物一律写进这些目录**：${TEMP_DIRS_TEXT} —— 运行结束会**自动清理**本轮新建的非脚本文件；` +
  `可复用脚本（放在上述目录或 \`scripts/_scratch/\` 里）会被**保留**，并写一个 \`${CLEANABLE_MARKER}\` 标记说明「可清理」。\n` +
  '- **不要**把中间文件散落在项目根或 `outputs/` 里：那些既不会被清理，也会把产物目录弄脏。\n' +
  '- 真正的**产物**写 `<cwd>/outputs/<name>`：运行结束会**自动归档**一份到「空间」的 ' +
  '`projects/<项目名>/outputs/`，不需要你手动搬。\n';
