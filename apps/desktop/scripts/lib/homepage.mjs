/**
 * 官网地址（安装器欢迎页侧栏里显示的那一行）的**唯一来源与覆盖顺序**。
 *
 * WHY
 *   2026-10-24 用户要求：安装器里**不要写死** www.limschain.com —— 未来域名会变，
 *   期望从「全局配置或环境变量」获取，旧域名只是默认值。
 *
 *   ⇒ 这份解析逻辑放在**构建脚本**里，而不是 NSIS 里：NSIS 只能拿到
 *   tauri 渲染好的 ${HOMEPAGE}，它没法读构建机的环境变量。
 *
 * 覆盖顺序（后者覆盖前者）：
 *   1. 环境变量 `CLAWDAO_HOMEPAGE` —— **产品官网**（.env.production.local 里
 *      提供；apps/desktop/scripts/ci/load-build-env.mjs 会把它读进
 *      process.env ✔）。
 *   2. `apps/desktop/src-tauri/tauri.conf.json` 的 `bundle.homepage` —— 全局配置
 *      （CI 上没有 .env 时走这条）
 *   3. `DEFAULT_HOMEPAGE` —— 代码里的兜底
 *
 * ⚠⚠ **不要**把它和 `VITE_DDN_HUB_ADMIN_BASE_URL` 统一：那是**管理台/应用市场**
 *      的地址（前端用，`https://www.limschain.com`），而这里是**产品官网**
 *      （`https://limschain.com`，2026-10-24 用户拍板）—— 两个是不同主机，
 *      合并会让安装器指向管理台而不是官网。
 *
 * 用法（构建脚本里）：
 *   import { homepageConfigFile } from "../lib/homepage.mjs";
 *   const fragment = homepageConfigFile({ cwd });  // null | 'src-tauri/.clawdao-homepage.json'
 *   if (fragment) tauriArgs.push("--config", fragment);
 *
 * ⚠ `tauri build --config` 支持**多次**，按给出的顺序合并（见 CLI --help），
 *   所以这个片段可以安全地追加在别的片段之后 —— 它的 `bundle.homepage`
 *   会覆盖前面的同名键，而别的键（bundle.resources 等）不受影响。
 *
 * ⚠⚠ **为什么是「文件」而不是「内联 JSON」**（2026-10-24 实测踩坑）——
 *
 *   内联 JSON `{"bundle":{"homepage":"https://limschain.com"}}` 在 **Windows** 上
 *   会被 cmd.exe 吃掉双引号，变成 `{bundle:{homepage:https://limschain.com}}`，
 *   tauri CLI 于是报：
 *     error: invalid value '{bundle:{homepage:https://limschain.com}}' for '--config <CONFIG>':
 *     failed to parse config ... as JSON: key must be a string at line 1 column 2
 *
 *   根因是**参数传递链路**，不是 JSON 本身：
 *     build-win.mjs (node) → spawn('yarn', [...], { shell: true })  ← win32 上走 cmd.exe
 *       → cmd.exe /d /s /c "yarn tauri build --config {…}"
 *         → cmd 把这一整串**原样**交给 yarn（node）
 *           → yarn 用 CommandLineToArgvW 解析自己的 argv
 *             → **引号只做分组、不保留** ⇒ `{"bundle":…}` 变成 `{bundle:…}`
 *
 *   （node_modules/.bin/tauri.cmd 的 `%*` 还会再被 cmd 解析一次 —— 但第一层
 *   就已经把引号吃干净了。）
 *
 *   ⭐ 传**文件路径**就没有这个问题：路径里没有 " 也没有空格，cmd 不会碰它，
 *      而 tauri CLI 本来就支持 `--config <路径>`（读文件 → 解析 → 合并，
 *      与内联 JSON 等价）。同一个仓里 build-win-universal.mjs 的
 *      `arch-resources.json` 就是这么传的（Windows 上一直好用）。
 *
 *   ⇒ 因此这里**返回相对路径**（相对 tauri 进程的 cwd）：相对路径里不可能
 *     出现空格（哪怕仓库本身在 "C:\My Projects\..." 这种带空格的路径下），
 *     也就不受 cmd.exe 的空格切分影响。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// HERE = apps/desktop/scripts/lib → apps/desktop
const DESKTOP_ROOT = path.resolve(HERE, '..', '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..', '..');
const TAURI_CONF = path.join(DESKTOP_ROOT, 'src-tauri', 'tauri.conf.json');

/** 产品官网的环境变量名（可用 .env.production.local 提供）。 */
export const HOMEPAGE_ENV_VAR = 'CLAWDAO_HOMEPAGE';

/** 代码里的兜底值：**只有**上面两个来源都没有时才用（必须与 tauri.conf.json 的 bundle.homepage 一致）。 */
export const DEFAULT_HOMEPAGE = 'https://limschain.com';

/**
 * 解析最终要用的官网地址。
 * @returns {{ value: string, source: 'env' | 'config' | 'default' }}
 */
export function resolveHomepage() {
  const fromEnv = (process.env[HOMEPAGE_ENV_VAR] || '').trim();
  if (fromEnv) return { value: fromEnv, source: 'env' };

  try {
    const conf = JSON.parse(fs.readFileSync(TAURI_CONF, 'utf8'));
    const fromConf = (conf?.bundle?.homepage || '').trim();
    if (fromConf) return { value: fromConf, source: 'config' };
  } catch {
    // 配置读不到就走默认值（下面的守卫会报出来）。
  }
  return { value: DEFAULT_HOMEPAGE, source: 'default' };
}

/**
 * 需要注入 `tauri build --config` 的片段（**内联 JSON 字符串**）。
 *
 * ⚠ 只给「写文件」那一步用；**不要**把它直接塞进命令行 —— Windows 上
 *   cmd.exe 会吃掉里面的双引号（见文件头注释）。
 *
 * @returns {string | null} null = 不用注入（配置里已经是最终值）
 */
export function homepageConfigFragment() {
  const { value, source } = resolveHomepage();
  if (source !== 'env') return null; // config 里已经是对的，不必重复注入
  return JSON.stringify({ bundle: { homepage: value } });
}

/**
 * 片段文件的**固定位置**（相对 apps/desktop）。
 *
 * 固定相对路径 ⇒ ① 不含空格/引号（cmd.exe 安全）② 路径不随仓库位置漂移
 * ⇒ 同一个片段在 Windows / macOS / Linux 上走同一条路。
 */
export const HOMEPAGE_CONFIG_REL_PATH = 'src-tauri/.clawdao-homepage.json';

/**
 * 把 `--config` 片段**写成文件**，返回给 `tauri build --config` 用的路径。
 *
 * @param {{ cwd?: string }} [options] cwd = tauri 进程的 cwd（默认 apps/desktop）。
 *   返回的路径**相对这个 cwd** ⇒ 传给 cmd.exe 的那个参数里没有空格。
 * @returns {string | null} null = 不用注入（配置里已经是最终值）
 */
export function homepageConfigFile(options = {}) {
  const fragment = homepageConfigFragment();
  if (!fragment) return null;

  const cwd = options.cwd ?? DESKTOP_ROOT;
  const absPath = path.join(DESKTOP_ROOT, ...HOMEPAGE_CONFIG_REL_PATH.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `${fragment}\n`, 'utf8');

  const rel = path.relative(cwd, absPath).split(path.sep).join('/') || HOMEPAGE_CONFIG_REL_PATH;
  // 相对路径里一旦出现空格，cmd.exe 就会把它切成两个参数 ⇒ 直接炸在
  // 「--config 认不到值」。这里提前拦下并说清楚，而不是让构建跑 20 分钟后
  // 才以一个看不懂的 CLI 报错收场。
  if (/[\s"]/.test(rel)) {
    throw new Error(
      `homepage 配置片段的路径含空格或引号，cmd.exe 会把它切碎：${rel}\n` +
        `请把 tauri 进程的 cwd 设成 apps/desktop，或换一个不含空格的路径。`,
    );
  }
  return rel;
}

/** 给日志用的一行说明：这次构建的官网是从哪来的。 */
export function describeHomepage() {
  const { value, source } = resolveHomepage();
  return `homepage=${value} (source=${source}${source === 'env' ? `, env=${HOMEPAGE_ENV_VAR}` : ''})`;
}
