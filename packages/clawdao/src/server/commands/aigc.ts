/**
 * `aigc_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 7 条命令：
 * `aigc_scan_models` · `aigc_start_model` · `aigc_stop_model` ·
 * `aigc_get_model_status` · `aigc_list_instances` ·
 * `aigc_get_logs` · `aigc_health_check`
 *
 * ## 契约逐字对齐 Rust `aigc/`（mod.rs / model_package.rs / easy_server.rs / log.rs）
 *
 * ⭐ `ModelPackage` / `ModelPackageConfig` / `EasyServerConfig` /
 *   `ModelSetting` / `ModelInstance` 都带 `#[serde(rename_all = "camelCase")]`
 *   ⇒ 字段 camelCase（`modelType` / `entryArgs` / `logPath` / `startedAt` …）。
 *   ⚠️ 例外：`ModelPackageConfig.model_type` 显式 `#[serde(rename = "type")]`
 *   ⇒ 那个字段就叫 **`type`**（不是 `modelType`）。
 * ⭐ `ModelStatus` 是 `rename_all = "lowercase"` ⇒
 *   `idle` / `starting` / `running` / `ready` / `activating` /
 *   **`runningtask`** / `stopping` / `error` / `stopped`。
 * ⭐ `PinoLogLine` **没有** rename_all ⇒ 字段是 snake_case
 *   （`level` / `time` / `pid` / `hostname` / `name` / `msg` + 展开的 extra）。
 *
 * ## 存储位置
 *
 * - 模型包：`<appDataDir>/models/<id>/config.json`（照搬 Rust）
 * - 日志：`<appDataDir>/logs/models/<id>.log`（照搬 Rust `LogManager`）
 */

import { spawn, type ChildProcess } from 'child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, type Dirent } from 'fs';
import { join, resolve as resolvePath } from 'path';

import { getClawdaoAppDataDir } from '../paths';
import { getAvailablePort } from './agent-utils';
import { isPortListening } from '../port-probe';
import { nowRfc3339 } from '../time';
import { createServicePortParser, usesPortPlaceholder } from './aigc-service-port';
// ⭐ v1.0.37 / plan 151 —— 本地模型服务的**进程/端口台账**
//   （解决「启动了一堆」「退出后还在占端口」）。
import {
  describeReaped,
  killProcessGroup,
  reapRuntimeRecords,
  reapRuntimeRecordsAndWait,
  removeRuntimeRecord,
  waitProcessGone,
  writeRuntimeRecord,
} from '../aigc-runtime-registry';

/* ------------------------------------------------------------------ 类型 */

/** Rust `EasyServerConfig`（camelCase）。 */
export interface EasyServerConfig {
  entry: string;
  entryArgs?: string[];
  envs?: string[];
}

/** Rust `ModelSetting`（camelCase）。 */
export interface ModelSetting {
  name: string;
  /** ⭐ 显式 rename 成 `type`（不是 `settingType`）。 */
  type: string;
  title: string;
  default?: string;
  placeholder?: string;
}

/** Rust `ModelPackageConfig`（camelCase；`model_type` 显式 rename 成 `type`）。 */
export interface ModelPackageConfig {
  name: string;
  version: string;
  title?: string;
  description?: string;
  /** ⭐ 字段名就叫 `type`（Rust 侧 `#[serde(rename = "type")]`）。 */
  type?: string;
  deviceDescription?: string;
  platformName?: string;
  platformArch?: string;
  serverRequire?: string;
  entry?: string;
  easyServer?: EasyServerConfig | null;
  functions?: string[];
  settings?: ModelSetting[];
}

/** Rust `ModelPackage`（camelCase）。 */
export interface ModelPackage {
  id: string;
  name: string;
  version: string;
  title: string;
  description: string;
  path: string;
  config: ModelPackageConfig;
  functions: string[];
}

/** Rust `ModelStatus`（lowercase）。 */
export type ModelStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'ready'
  | 'activating'
  | 'runningtask'
  | 'stopping'
  | 'error'
  | 'stopped';

/** Rust `ModelInstance`（camelCase）。 */
export interface ModelInstance {
  id: string;
  name: string;
  status: ModelStatus;
  pid: number | null;
  port: number | null;
  logPath: string | null;
  startedAt: string | null;
  healthCheckedAt: string | null;
}

/** Rust `PinoLogLine`（snake_case —— 那个 struct 没有 rename_all）。 */
export interface PinoLogLine {
  level: number;
  time: number;
  pid?: number;
  hostname?: string;
  name: string;
  msg: string;
  [extra: string]: unknown;
}

/* ------------------------------------------------------------ 路径 helper */

/** 模型包目录（照搬 Rust：`app_data_dir()/models`）。 */
function modelsDir(): string {
  return join(getClawdaoAppDataDir(), 'models');
}

/** 模型日志目录（照搬 Rust：`data_dir/logs/models`）。 */
function modelsLogDir(): string {
  return join(getClawdaoAppDataDir(), 'logs', 'models');
}

/* ---------------------------------------------------------- 扫描模型包 */

/** Rust `scan_model_packages`：扫 `<modelsDir>/<id>/config.json`。 */
export function scanModelPackages(): ModelPackage[] {
  const dir = modelsDir();
  const out: ModelPackage[] = [];
  if (!existsSync(dir)) return out;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    const configPath = join(path, 'config.json');
    if (!existsSync(configPath)) continue;
    let config: ModelPackageConfig;
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8')) as ModelPackageConfig;
    } catch {
      // 坏配置 ⇒ 跳过（照搬 Rust：`continue` + eprintln）
      continue;
    }
    const id = entry.name;
    out.push({
      id,
      name: config.name ?? id,
      version: config.version ?? '',
      title: config.title && config.title.length > 0 ? config.title : id,
      description: config.description ?? '',
      path,
      config,
      functions: config.functions ?? [],
    });
  }
  return out;
}

/* ------------------------------------------------------------ 实例登记表 */

interface RunningModel {
  instance: ModelInstance;
  child: ChildProcess | null;
  /**
   * ⭐ v1.0.37 / plan 150：语义已收紧为「**进程自选端口**」
   * （= 启动参数里**没有**注入 `${PORT}` ⇒ sidecar 事先不知道端口）。
   * 旧语义是「有没有 `easyServer`」⇒ 会把 FunASR 这种**普通 HTTP 服务**
   * 也误判成 launcher ⇒ 端口被丢弃（用户 2026-11-25 报的那条）。
   */
  isLauncher: boolean;
}

const instances = new Map<string, RunningModel>();

/** pino 风格日志行（level 数字与 pino 一致：10=info / 20=warn / 30=error / 40=fatal）。 */
const PINO_LEVEL = { info: 30, warn: 40, error: 50, debug: 20 } as const;

function logPathFor(id: string): string {
  return join(modelsLogDir(), `${id}.log`);
}

function appendLog(id: string, level: number, msg: string): void {
  const dir = modelsLogDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const line: PinoLogLine = {
    level,
    time: Date.now(),
    pid: process.pid,
    hostname: 'localhost',
    name: id,
    msg,
  };
  try {
    appendFileSync(logPathFor(id), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    /* 日志写不了不该拖垮命令 */
  }
}

/** 读日志尾部（照搬 Rust `get_logs` 的语义：从文件读，坏行跳过）。 */
function readLogTail(id: string, lines: number): PinoLogLine[] {
  const p = logPathFor(id);
  if (!existsSync(p)) return [];
  const out: PinoLogLine[] = [];
  try {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        out.push(JSON.parse(line) as PinoLogLine);
      } catch {
        /* 坏行跳过 */
      }
    }
  } catch {
    return [];
  }
  if (out.length > lines) return out.slice(out.length - lines);
  return out;
}

/* ------------------------------------------------------------ 命令实现 */

/** `aigc_scan_models` —— 扫描模型目录。 */
export function aigcScanModels(): ModelPackage[] {
  return scanModelPackages();
}

/**
 * `aigc_start_model` —— 启动一个模型服务。
 *
 * ⭐ 流程照搬 Rust `easy_server.start`：
 *   ① 分配端口（没给就找一个空闲端口）；
 *   ② 把 `${PORT}` 替换进 `entry` 与 `entryArgs`；
 *   ③ 起进程（独立进程组 ⇒ 停止时能整组回收）；
 *   ④ 登记实例，状态 `starting`。
 *
 * ⚠️ **launcher 型模型**（`easyServer.entry` 存在）只起激活进程、
 *   不监听端口 ⇒ 状态是 `activating`，由健康检查推进到 `ready`。
 */
export async function aigcStartModel(args: Record<string, unknown>): Promise<ModelInstance> {
  const pkg = (args.package ?? {}) as ModelPackage;
  const id = String(pkg.id ?? '').trim();
  if (id.length === 0) {
    throw new Error('模型包缺少 id');
  }
  if (instances.has(id)) {
    // 已在跑 ⇒ 回现状（幂等）
    return instances.get(id)!.instance;
  }

  // ⭐ v1.0.37 / plan 151 —— 启动前**回收同 id 的残留进程**。
  //
  // 为什么：子进程是 `detached: true` 起的 ⇒ sidecar 退出它也不死
  // ⇒ 上一次 sidecar 留下的服务还在占端口、还在跑
  // ⇒ 这一次再起一个 ⇒ 用户看到的「启动了一堆」「端口一个一个往上跳」。
  // ⇒ 台账里有同 id 的记录 ⇒ 那个进程是**我们自己的** ⇒ 直接杀干净再起。
  for (const stale of await reapRuntimeRecordsAndWait(id)) {
    appendLog(id, PINO_LEVEL.info, describeReaped(stale));
  }

  const config = pkg.config ?? ({} as ModelPackageConfig);
  const easy = config.easyServer ?? null;
  // ⭐ 保留**替换占位符之前**的原文 —— 端口注入判定必须看原文（见 aigc-service-port.ts）。
  const rawEntry = easy?.entry ?? config.entry ?? '';
  const rawEntryArgs = easy?.entryArgs ?? [];
  if (rawEntry.length === 0) {
    throw new Error(`模型包 ${id} 没有可执行入口（entry / easyServer.entry）`);
  }

  const port = await getAvailablePort();
  const subst = (s: string): string => s.replace(/\$\{PORT\}/g, String(port));
  const entryArgs = rawEntryArgs.map(subst);
  const argv = [subst(rawEntry), ...entryArgs];

  // 环境变量：easyServer.envs 是 `KEY=VALUE` 形式
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  for (const kv of easy?.envs ?? []) {
    const idx = kv.indexOf('=');
    if (idx > 0) env[kv.slice(0, idx)] = kv.slice(idx + 1);
  }
  env.PORT = String(port);

  let child: ChildProcess | null = null;
  try {
    child = spawn(argv[0], argv.slice(1), {
      cwd: pkg.path && existsSync(pkg.path) ? pkg.path : undefined,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  } catch (err) {
    appendLog(id, PINO_LEVEL.error, `启动失败：${err instanceof Error ? err.message : String(err)}`);
    throw new Error(`启动模型服务失败：${err instanceof Error ? err.message : String(err)}`);
  }

  // ⭐ 端口归属判定（**唯一**判定处：`commands/aigc-service-port.ts`）。
  //
  // 修复前这里是 `const isLauncher = !!easy` ⇒ 只要有 `easyServer` 就把端口扔成 `null`
  // ⇒ sidecar **自己分配的端口被丢弃** ⇒ 前端只能去连一个写死的 10095（没人监听）
  // ⇒ 用户「启动了本地 FunASR 也切不过去」（2026-11-25 现场）。
  //
  // 真正的判据是「**端口有没有被注入进进程参数**」：
  //   - 注入了 ⇒ 服务一定监听我们分配的端口 ⇒ 端口**已知**；
  //   - 没注入 ⇒ 进程自选端口（如 AIGCPanel 的 `launcher` 二进制）⇒ 端口**未知**，
  //     改从 stdout 发现（见下面的 `parsePort`）。
  const portInjected = usesPortPlaceholder(rawEntry, rawEntryArgs);
  const isLauncher = !portInjected;

  const instance: ModelInstance = {
    id,
    name: pkg.name ?? id,
    status: portInjected ? 'starting' : 'activating',
    pid: child.pid ?? null,
    port: portInjected ? port : null,
    logPath: logPathFor(id),
    startedAt: nowRfc3339(),
    healthCheckedAt: null,
  };
  const rec: RunningModel = { instance, child, isLauncher };
  instances.set(id, rec);

  // ⭐ v1.0.37 / plan 151 —— **落台账**（pid + 端口）。
  //   这条台账是「sidecar 重启后还能认出并回收这个进程」的**唯一依据**。
  writeRuntimeRecord({
    id,
    pid: instance.pid ?? 0,
    port: instance.port,
    startedAt: instance.startedAt ?? nowRfc3339(),
    exePath: argv[0],
  });

  appendLog(id, PINO_LEVEL.info, `模型服务已启动（pid ${instance.pid}, port ${instance.port}）`);

  // ⭐ 端口未知时：从 stdout 发现真实端口。
  //   行缓冲解析 ⇒ 一行跨 chunk（`Port=53` + `387`）也能正确还原。
  const parsePort = createServicePortParser((discovered) => {
    if (instance.port !== null) return; // 端口已知 ⇒ 不覆盖（注入的端口更可信）
    instance.port = discovered;
    instance.status = 'running';
    // ⭐ 台账里的端口也要跟着更新（否则回收时不知道它占的是哪个端口）。
    writeRuntimeRecord({
      id,
      pid: instance.pid ?? 0,
      port: discovered,
      startedAt: instance.startedAt ?? nowRfc3339(),
      exePath: argv[0],
    });
    appendLog(id, PINO_LEVEL.info, `检测到服务端口 ${discovered}`);
  });

  child.stdout?.on('data', (c: Buffer) => {
    const text = c.toString();
    parsePort(text);
    appendLog(id, PINO_LEVEL.info, text.trimEnd());
  });
  child.stderr?.on('data', (c: Buffer) => appendLog(id, PINO_LEVEL.warn, c.toString().trimEnd()));
  child.on('exit', (code: number | null) => {
    rec.instance.status = 'stopped';
    // ⭐ 台账随进程一起消失 ⇒ 残留台账 = 「上次没清干净」的证据。
    removeRuntimeRecord(id);
    appendLog(id, PINO_LEVEL.info, `模型服务已退出（code ${code ?? 'null'}）`);
  });

  return instance;
}

/** `aigc_stop_model` —— 停止一个模型服务。 */
export function aigcStopModel(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const rec = instances.get(id);
  if (!rec) {
    // 停一个没在跑的 ⇒ 幂等成功。
    // ⭐ 但**台账**可能还留着（sidecar 重启后实例表空了、台账还在）
    //   ⇒ 顺手回收那个残留进程 ⇒ 「关掉应用后它还在后台跑」的正解。
    for (const stale of reapRuntimeRecords(id)) {
      appendLog(id, PINO_LEVEL.info, describeReaped(stale));
    }
    return;
  }
  rec.instance.status = 'stopping';
  if (rec.child?.pid) {
    // 负号 = 整个进程组（spawn 时 detached）
    killProcessGroup(rec.child.pid);
  }
  instances.delete(id);
  // ⭐ 台账跟着删（进程退出的事件也会删一次 ⇒ 幂等）。
  removeRuntimeRecord(id);
  appendLog(id, PINO_LEVEL.info, '模型服务已停止');
}

/**
 * ⭐ v1.0.37 / plan 151 —— **sidecar 退出时把本地模型服务全部收干净**。
 *
 * 为什么必须做：
 *   `aigcStartModel` 用 `detached: true` 起子进程 ⇒ **它不随父进程退出而死**
 *   ⇒ 以前关掉应用，本地语音服务**还在后台跑着、还占着端口**
 *   ⇒ 下次开应用再点启动 ⇒ 又起一个 ⇒ 「启动了一堆」。
 *
 * ⚠️ `process.on('exit')` 里**只能同步操作** ⇒ 用同步的 `process.kill` ✓。
 * ⚠️ SIGINT / SIGTERM 要**自己转交**：注册了监听器后，默认行为（自杀）就不再生效
 *   ⇒ 必须显式 `process.exit(128 + signum)`。
 */
function installExitCleanup(): void {
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    for (const rec of instances.values()) {
      if (rec.child?.pid) {
        try {
          killProcessGroup(rec.child.pid);
        } catch {
          /* ignore */
        }
      }
    }
    // 顺带回收**上一次** sidecar 留下的孤儿（台账里 pid 还活着的）。
    reapRuntimeRecords();
    instances.clear();
  };

  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      cleanup();
      // 转交信号：默认行为被监听器顶掉了 ⇒ 这里自己退。
      process.exit(128 + (sig === 'SIGINT' ? 2 : sig === 'SIGTERM' ? 15 : 1));
    });
  }
}

installExitCleanup();

/**
 * 探一下本地模型服务是不是已经在监听（**唯一**的 HTTP 探活实现）。
 *
 * ⭐ 为什么用 HTTP GET 而不是 TCP connect（`isPortListening`）：
 *   本地桥接是 `wsgiref` WSGI server ⇒ 一个「连上就立刻断开」的裸 TCP 连接
 *   会让它走 `send_error(400)` 分支 ⇒ 写响应时撞 BrokenPipe
 *   ⇒ `socketserver` 打印 traceback 到 stderr ⇒ **每 3 秒刷一条进模型日志**。
 *   ⇒ 一律用**完整 HTTP 请求**探活。
 */
async function probeServiceRoot(port: number, timeoutMs = 1500): Promise<boolean> {
  for (const path of ['/ping', '/']) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}${path}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.ok) return true;
    } catch {
      /* 试下一个 */
    }
  }
  return false;
}

/**
 * `aigc_get_model_status` —— 取一个模型实例的状态（没有 ⇒ null）。
 *
 * ⭐ 端口还在监听 ⇒ 状态 `running`。
 *
 * ⭐ v1.0.37 / plan 150：这里**顺带把状态往前推一格** ——
 *   修复端口归属后，刚启动的实例端口是已知的，但状态还停在 `starting`
 *   ⇒ 前端「实例是否可用」的判据（`stt-endpoint.ts` 的 `isUsableInstance`）
 *   会拿不到端口 ⇒ 仍然连不上。
 *   ⇒ 端口已知且进程活着 ⇒ 探一次 HTTP ⇒ 通了就置 `running`。
 *   （前端每 3s 轮询本命令 ⇒ 启动后很快就能被前端看见。）
 */
export async function aigcGetModelStatus(args: Record<string, unknown>): Promise<ModelInstance | null> {
  const id = String(args.id ?? '');
  const rec = instances.get(id);
  if (!rec) return null;
  const inst = rec.instance;
  if (inst.port !== null && inst.status !== 'stopping') {
    // 端口探测是异步的 ⇒ 这里用**同步**的存活判断不可行 ⇒
    // 用「进程还在不在」代替（child.exitCode === null 即存活）。
    const alive = rec.child !== null && rec.child.exitCode === null && !rec.child.killed;
    if (!alive) {
      inst.status = 'stopped';
    } else if (inst.status === 'starting' || inst.status === 'activating') {
      if (await probeServiceRoot(inst.port)) {
        inst.status = 'running';
        inst.healthCheckedAt = nowRfc3339();
      }
    }
  }
  return inst;
}

/** `aigc_list_instances` —— 列出所有模型实例。 */
export function aigcListInstances(): ModelInstance[] {
  return [...instances.values()].map((r) => r.instance);
}

/** `aigc_get_logs` —— 取模型服务的结构化日志尾部。 */
export function aigcGetLogs(args: Record<string, unknown>): PinoLogLine[] {
  const id = String(args.id ?? '');
  const raw = Number(args.lines);
  const lines = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 100;
  return readLogTail(id, lines);
}

/**
 * `aigc_health_check` —— 探活一个模型服务。
 *
 * ⭐ 照搬 Rust：先试 `/ping`，再退到 `/`；都不行 ⇒ false。
 */
export async function aigcHealthCheck(args: Record<string, unknown>): Promise<boolean> {
  const id = String(args.id ?? '');
  const rec = instances.get(id);
  if (!rec) return false;
  const inst = rec.instance;
  if (inst.port === null) {
    // 端口未知（进程自选端口）：只能看进程还在不在。
    // ⚠️ 端口一旦被 stdout 发现（plan 150），这里就会走下面的 HTTP 探活。
    const alive = rec.child !== null && rec.child.exitCode === null;
    inst.healthCheckedAt = nowRfc3339();
    return alive;
  }
  const ok = await probeServiceRoot(inst.port);
  inst.healthCheckedAt = nowRfc3339();
  if (ok) {
    inst.status = 'running';
    return true;
  }
  return false;
}

/** 测试用：清空实例登记表。 */
export function __resetAigcRuntimeForTests(): void {
  for (const rec of instances.values()) {
    try {
      if (rec.child?.pid) process.kill(-rec.child.pid, 'SIGTERM');
    } catch {
      /* ignore */
    }
  }
  instances.clear();
  // ⭐ 台账也要清（否则测试之间互相影响：下一次 start 会去回收上一轮的 pid）。
  reapRuntimeRecords();
}

/** 供外部使用：模型目录（诊断用）。 */
export function aigcModelsDir(): string {
  return resolvePath(modelsDir());
}
