/**
 * Project Inspector — 应用 Project 自我探查的唯一实现（§10 单一机制）
 *
 * 收敛前探测逻辑散落于 3 处且规则已漂移：
 *   - services/project/runtime.ts  detectStartCommand（14 个候选）
 *   - apps/project/components/ProjectCard.tsx  detectProjectType / detectHttpPort
 *   - apps/project/services/manifestSniffer.ts  sniffManifests（kind/版本/作者）
 *
 * 本模块是「这个项目是什么、怎么跑、有没有 HTTP 入口」的唯一答案来源：
 *   inspectProject(path) → ProjectCapabilities
 *
 * manifest 嗅探（kind/version/author）仍在 manifestSniffer.ts —— 它管
 * "元数据提取"，本模块管 "运行能力识别"，两者职责不重叠。
 */

import { readProjectMeta } from '../../apps/project/services/projectMeta';
import { allowFsScope } from '../fsScope';
import type { ProjectKind } from '../../apps/project/types';

/** 项目运行能力画像 */
export interface ProjectCapabilities {
  kind: ProjectKind;
  /** declared = manifest 声明了 lifecycle.start；detected = 文件探测得出；none = 无启动方式 */
  lifecycle: 'declared' | 'detected' | 'none';
  /** HTTP 能力：声明/探测到的 web 端口 + 健康检查路径。null = 无 HTTP 入口 */
  http: { port: number; healthPath?: string } | null;
  /** manifest 声明的全部端口（启动预检用） */
  declaredPorts: number[];
  /** 纯 CLI 工具：无 HTTP 且无启动命令（在会话中调用，不提供运行按钮） */
  cli: boolean;
  /** 解析后的启动命令（shell 字符串），无则 null */
  startCommand: string | null;
}

/**
 * 「这个应用有没有启动脚本」—— 决定要不要露出「启动 / 运行」按钮。
 *
 * 判据只有一个：`lifecycle` 是不是 `'none'`。manifest 声明过、或文件探测
 * 到了启动命令，才算跑得起来。
 *
 * 别用 `cli` 代替：那个字段是 `http===null && lifecycle==='none'`，只要项目
 * 在设置里填过一个端口却没有启动脚本（空项目就是这样），`cli` 就是 false，
 * 「启动」照样冒出来、点下去必然失败。
 *
 * `caps === null`（还没探完 / 探测失败）按"不确定"放行 —— 探测失败不该把
 * 一个好好的应用变成不能启动。空项目最多闪一下按钮，代价可接受。
 */
export function canStartApp(caps: ProjectCapabilities | null): boolean {
  return caps === null || caps.lifecycle !== 'none';
}

/**
 * 「有没有主页可开」。
 *
 * 跑起来的以 Rust 探到的 `entryUrl` 为准；没跑则要 manifest 声明了端口
 * **且**这个应用有启动方式 —— 只声明端口却没有启动脚本的那种（空项目模板
 * 常见）不算，那个端口永远不会有人服务。
 */
export function canOpenHomepage(
  caps: ProjectCapabilities | null,
  entryUrl: string | null,
): boolean {
  if (entryUrl) return true;
  return caps !== null && caps.http !== null && caps.lifecycle !== 'none';
}

// ============================================================
// 文件访问（兼容 Tauri 和 Node/测试环境）
// ============================================================

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const { exists } = await import('@tauri-apps/plugin-fs');
    return await exists(filePath);
  } catch {
    try {
      const { existsSync } = await import('fs');
      return existsSync(filePath);
    } catch {
      return false;
    }
  }
}

async function readFileText(filePath: string): Promise<string | null> {
  try {
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    return await readTextFile(filePath);
  } catch {
    try {
      const { readFileSync } = await import('fs');
      return readFileSync(filePath, 'utf-8');
    } catch {
      return null;
    }
  }
}

/** 拼接路径。统一用 '/' —— Tauri fs / Node fs 在 Windows 上同样接受。 */
function joinPath(...parts: string[]): string {
  return parts.join('/').replace(/\/+/g, '/');
}

// ============================================================
// 启动命令探测
// ============================================================

interface StartCandidate {
  file: string;
  cmd: string[] | null;
  /** 如果是 package.json，读取 scripts 字段 */
  checkScripts?: boolean;
}

const START_CANDIDATES: StartCandidate[] = [
  // 1. scripts/start-all.* — 最优先（ClawDao 标准模板）
  { file: 'scripts/start-all.ts', cmd: ['bun', 'run', 'scripts/start-all.ts'] },
  { file: 'scripts/start-all.js', cmd: ['node', 'scripts/start-all.js'] },
  // 2. package.json 中的 scripts
  { file: 'package.json', cmd: null, checkScripts: true },
  // 3. Python 项目
  { file: 'main.py', cmd: ['python3', 'main.py'] },
  { file: 'app.py', cmd: ['python3', 'app.py'] },
  // 4. Bun/Node 入口文件
  { file: 'src/index.ts', cmd: ['bun', 'run', 'src/index.ts'] },
  { file: 'src/index.js', cmd: ['node', 'src/index.js'] },
  { file: 'index.ts', cmd: ['bun', 'run', 'index.ts'] },
  { file: 'index.js', cmd: ['node', 'index.js'] },
  { file: 'app.ts', cmd: ['bun', 'run', 'app.ts'] },
  { file: 'app.js', cmd: ['node', 'app.js'] },
  // 5. Makefile
  { file: 'Makefile', cmd: ['make', 'start'] },
  // 6. web/ 子目录（纯前端）
  { file: 'web/package.json', cmd: null, checkScripts: true },
];

async function anyFileExists(projectPath: string, files: string[]): Promise<boolean> {
  for (const f of files) {
    if (await fileExists(joinPath(projectPath, f))) return true;
  }
  return false;
}

/**
 * 解析 package.json scripts 的运行器：bun 项目（脚本含 bun 或存在 bun lockfile）
 * 用 `bun run`，否则按 lockfile 推断 pnpm / yarn，缺省 npm。
 * 注意不能用 `node run <script>` —— node 会把 `run` 当模块路径解析（MODULE_NOT_FOUND）。
 */
async function resolveScriptRunner(projectPath: string, script: string): Promise<string> {
  if (script.includes('bun') || (await anyFileExists(projectPath, ['bun.lockb', 'bun.lock']))) {
    return 'bun';
  }
  if (await anyFileExists(projectPath, ['pnpm-lock.yaml'])) return 'pnpm';
  if (await anyFileExists(projectPath, ['yarn.lock'])) return 'yarn';
  return 'npm';
}

/**
 * 检测项目中的常用启动脚本/入口文件。
 * 返回 command 数组（如 ["bun", "run", "dev"]），或 null（未检测到）。
 */
export async function detectStartCommand(projectPath: string): Promise<string[] | null> {
  for (const c of START_CANDIDATES) {
    const fullPath = joinPath(projectPath, c.file);
    try {
      if (!(await fileExists(fullPath))) continue;

      if (c.checkScripts) {
        const content = await readFileText(fullPath);
        if (!content) continue;
        try {
          const pkg = JSON.parse(content);
          // 优先 dev 脚本（开发模式），其次 start
          if (pkg.scripts?.dev) {
            return [await resolveScriptRunner(projectPath, pkg.scripts.dev), 'run', 'dev'];
          }
          if (pkg.scripts?.start) {
            return [await resolveScriptRunner(projectPath, pkg.scripts.start), 'run', 'start'];
          }
        } catch {
          /* JSON parse error, skip */
        }
      } else if (c.cmd) {
        return c.cmd;
      }
    } catch {
      continue; // 文件检查失败，跳过
    }
  }
  return null;
}

// ============================================================
// 能力画像
// ============================================================

/** 从 ports 字典中选 web 端口：web > frontend > 第一个值 */
export function pickWebPort(ports: Record<string, number> | undefined): number | null {
  if (!ports) return null;
  const p = ports.web ?? ports.frontend ?? Object.values(ports)[0];
  return typeof p === 'number' && p > 0 ? p : null;
}

/**
 * 探查项目的运行能力（唯一入口）。
 *
 * 判定规则：
 * - manifest `protocol.lifecycle.start` 存在 → lifecycle='declared'，直接使用
 * - 否则文件探测到启动命令 → lifecycle='detected'
 * - `ports` 非空 → http 能力（web 端口 + lifecycle.healthEndpoint）
 * - 无 HTTP 且无启动命令 → cli=true（纯 CLI 工具，会话中调用）
 */
export async function inspectProject(projectPath: string): Promise<ProjectCapabilities> {
  // v1.0.30 收尾 — 项目目录多半不在静态 `fs:scope` 白名单里，下面
  // `fileExists` / `readFileText` 走的 plugin-fs 会被 ACL 静默拒掉：
  // 后果是「探测不到 package.json → 误判没有启动命令 → 启动按钮变灰」。
  // 先把项目目录补进 scope。见 services/fsScope.ts。
  await allowFsScope(projectPath);
  const result = await readProjectMeta(projectPath);
  const meta = result.status === 'ok' ? result.meta : null;

  const port = pickWebPort(meta?.ports);
  const lifecycleDecl = meta?.protocol?.lifecycle;
  const healthPath =
    typeof lifecycleDecl?.healthEndpoint === 'string' ? lifecycleDecl.healthEndpoint : undefined;

  let startCommand: string | null = null;
  let lifecycle: ProjectCapabilities['lifecycle'] = 'none';

  const declaredStart = lifecycleDecl?.start;
  if (declaredStart) {
    startCommand = Array.isArray(declaredStart) ? declaredStart.join(' ') : String(declaredStart);
    lifecycle = 'declared';
  } else {
    const detected = await detectStartCommand(projectPath);
    if (detected && detected.length > 0) {
      startCommand = detected.join(' ');
      lifecycle = 'detected';
    }
  }

  const http = port !== null ? { port, healthPath } : null;
  const cli = http === null && lifecycle === 'none';

  return {
    kind: (meta?.kind as ProjectKind) ?? 'unknown',
    lifecycle,
    http,
    declaredPorts: meta?.ports
      ? Object.values(meta.ports).filter((p) => typeof p === 'number' && p > 0)
      : [],
    cli,
    startCommand,
  };
}
