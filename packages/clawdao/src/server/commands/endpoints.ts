/**
 * `endpoints_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 3 条命令：
 * `endpoints_snapshot` · `endpoints_probe` · `endpoints_clean_orphan`
 *
 * ## 契约逐字对齐 Rust `endpoints/`（probe.rs / ownership.rs / snapshot.rs）
 *
 * ⭐ `PortProbe` / `EndpointStatus` 都带 `#[serde(rename_all = "camelCase")]`
 *   ⇒ 字段是 camelCase（`ownerName` / `occupiedBy` / `startedAt` …）。
 * ⭐ 命令参数是 camelCase：`port`。
 *
 * ## ⭐ 这个模块存在的意义（照搬 Rust 模块头注释）
 *
 * 「哪个应用在跑、占哪个端口、被谁占了」此前是一团黑盒：
 * 端口被别的进程抢走、我们自己的僵尸还在听，UI 都不知道。
 * 这份快照把 **agent 进程 / gateway / 子应用 / 真实监听端口** 合成一份，
 * 让 UI 能显示「谁占着端口」，并给出**只回收自家孤儿**的清理动作。
 *
 * ## ⚠️ 清理动作**默认拒绝**
 *
 * 只有能**证明**是 ClawDao 自家进程的端口才允许清理；
 * 别人的 dev server / 数据库 / 系统服务一律拒绝 ⇒ **宁可留着也不误杀**。
 */

/* ------------------------------------------------------------------ 类型 */

import { listAgents } from './agent-process';
import { projectListRunning } from './project-runtime';
import { getGatewayEndpoint } from '../gateway-endpoint';
import { isOwnProcess, probePort, type PortProbe } from '../port-probe';

/** Rust `EndpointStatus`（camelCase）。 */
export interface EndpointStatus {
  /** 稳定标识：`service:agent-server` / `project:<path>` / `registry:<name>` */
  id: string;
  label: string;
  /** service | project | model | agent */
  kind: string;
  port: number | null;
  url: string | null;
  pid: number | null;
  /** running | starting | stopped | conflict */
  state: string;
  /** 是否由 ClawDao 起（决定 UI 给不给「停止」，以及孤儿清理的资格）。 */
  owned: boolean;
  /** 端口占用者（不是我们的进程时才有值）。 */
  occupiedBy: string | null;
  occupiedByPid: number | null;
  startedAt: string | null;
  detail: string | null;
}

/** service URL（照搬 Rust `service_url`）。 */
function serviceUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/**
 * 判定端点状态（逐字照搬 Rust `snapshot.rs` 的 `classify`）。
 *
 * ⭐ 「我们记录里的 pid」与「实际监听者」**不一致** ⇒ `conflict`
 *   —— 这正是用户报的「端口被占用」。
 */
export function classifyEndpoint(
  listening: boolean,
  alive: boolean,
  ourPid: number | null,
  ownerPid: number | null,
): 'running' | 'starting' | 'stopped' | 'conflict' {
  if (listening) {
    if (ourPid !== null && ownerPid !== null && ourPid !== ownerPid) return 'conflict';
    return 'running';
  }
  if (alive) return 'starting';
  return 'stopped';
}

/** 把一条记录补成完整的 `EndpointStatus`（探一次端口 + 对账 pid）。 */
async function finish(
  id: string,
  label: string,
  kind: string,
  port: number | null,
  url: string | null,
  pid: number | null,
  alive: boolean,
  startedAt: string | null,
): Promise<EndpointStatus> {
  if (port === null) {
    // 没有端口（agent / 纯 CLI）：只报进程存活，不涉及冲突
    return {
      id,
      label,
      kind,
      port: null,
      url,
      pid,
      state: alive ? 'running' : 'stopped',
      owned: true,
      occupiedBy: null,
      occupiedByPid: null,
      startedAt,
      detail: null,
    };
  }

  const pr = await probePort(port);
  const state = classifyEndpoint(pr.listening, alive, pid, pr.ownerPid);
  const conflict = state === 'conflict';
  return {
    id,
    label,
    kind,
    port,
    url: url ?? serviceUrl(port),
    pid,
    state,
    owned: true,
    occupiedBy: conflict ? pr.ownerName : null,
    occupiedByPid: conflict ? pr.ownerPid : null,
    startedAt,
    detail: conflict
      ? `端口 ${port} 被 ${pr.ownerName ?? '未知进程'} 占用，不是 ClawDao 的进程`
      : null,
  };
}

/* ------------------------------------------------------------ 命令实现 */

/** `endpoints_snapshot` —— 端点全量快照（前端按 3s 轮询）。 */
export async function endpointsSnapshot(): Promise<EndpointStatus[]> {
  const out: EndpointStatus[] = [];

  // ① agent / 本地模型进程（sidecar 的 agent 进程登记表）
  for (const info of listAgents()) {
    // ⭐ Rust 侧按 `ProcessKind` 分（LocalModel → model / Agent → agent）；
    //   sidecar 的 `AgentInstance` 没有 kind 字段 ⇒ 用 agentType 判定。
    const kind = /model/i.test(info.agentType) ? 'model' : 'agent';
    out.push(
      await finish(
        `registry:${info.id}`,
        info.id,
        kind,
        info.port ?? null,
        null,
        info.pid ?? null,
        info.status === 'running' || info.status === 'starting',
        info.startedAt ?? null,
      ),
    );
  }

  // ② agent-server（**sidecar 自己**就是 gateway ⇒ 端口就是自身端口）
  const gw = getGatewayEndpoint();
  const gwEp = await finish(
    'service:agent-server',
    'agent-server',
    'service',
    gw.port,
    serviceUrl(gw.port),
    gw.pid ?? null,
    true,
    gw.startedAt ?? null,
  );
  out.push(gwEp);

  // ③ 子应用 dev server
  for (const dto of projectListRunning()) {
    const segs = dto.path.split(/[\\/]/).filter(Boolean);
    const label = segs.length > 0 ? segs[segs.length - 1] : dto.path;
    const alive = dto.state === 'running' || dto.state === 'starting';
    const ep = await finish(
      `project:${dto.path}`,
      label,
      'project',
      dto.port,
      dto.entryUrl,
      dto.pid,
      alive,
      dto.startedAt,
    );
    // ProjectRuntime 自己会置 error / 抓输出尾，比探测结果更准，优先展示
    if (dto.error) ep.detail = dto.error;
    out.push(ep);
  }

  return out;
}

/** `endpoints_probe` —— 单独查一个端口（谁在听？是我们的人吗？）。 */
export async function endpointsProbe(args: Record<string, unknown>): Promise<PortProbe> {
  const port = Number(args.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口号非法：${String(args.port)}`);
  }
  return probePort(port);
}

/**
 * `endpoints_clean_orphan` —— 清理某个端口上的**自家孤儿进程**。
 *
 * ⭐ 只杀**能证明是 ClawDao 自家进程**的进程（照搬 Rust 行为）：
 *   - 端口空闲 ⇒ 幂等成功
 *   - 端口被**别人**占 ⇒ 拒绝并说明是谁
 *   - 端口被**自家**占 ⇒ 清理
 */
export async function endpointsCleanOrphan(
  args: Record<string, unknown>,
): Promise<string> {
  const port = Number(args.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口号非法：${String(args.port)}`);
  }
  const pr = await probePort(port);
  if (!pr.listening) {
    return `端口 ${port} 已空闲`;
  }
  if (pr.ownerPid === null) {
    throw new Error(`端口 ${port} 被占用，但查不到占用进程`);
  }
  if (!pr.owned) {
    throw new Error(
      `端口 ${port} 被 ${pr.ownerName ?? '未知进程'}（pid ${pr.ownerPid}）占用，不是 ClawDao 的进程，已拒绝清理`,
    );
  }
  try {
    process.kill(-pr.ownerPid, 'SIGTERM');
  } catch {
    try {
      process.kill(pr.ownerPid, 'SIGTERM');
    } catch {
      /* 已经死了 */
    }
  }
  return `已清理端口 ${port} 上的 ${pr.ownerName ?? '进程'}（pid ${pr.ownerPid}）`;
}

/** 供快照使用：判断某个 pid 是不是自家进程。 */
export { isOwnProcess };
