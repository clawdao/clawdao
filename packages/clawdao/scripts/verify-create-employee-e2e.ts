/**
 * verify-create-employee-e2e.ts — **真机**端到端验证「CEO 一键新建数字员工」
 *
 * ## 它验的是什么（2026-11-03 真机事故的直接对策）
 *
 * 现场：CEO 用 `create_employee` 建出「视频导演」⇒ **落库成功**（行确实在
 * `employees` 表里）⇒ 但 `org_id` 被写成字面量 `'default'` ⇒ 组织表里没有
 * 这个 id ⇒ 员工面板按 org 过滤 ⇒ **建成功了却永远不显示**
 * ⇒ CEO 派给它的会话还报「该会话的员工数据缺失，无法发送消息」。
 *
 * ⇒ 光看「建出来了」不算数 —— 必须验**落进哪个组织**、**职位有没有**。
 *
 * ## 本脚本覆盖的链路（**全部是生产代码**，只替换「LLM」与「React 弹窗」）
 *
 * ```
 * create_employee 工具（confirm → commit）
 *   → ws bus: create-employee-request
 *     → 桌面桥（照搬 createEmployeeBridge.tsx 的载荷组装逻辑）
 *       → commands/registry.ts: employee_create
 *         → clawdao.db（**真实 SQLite**，拷贝副本）
 * ```
 *
 * ⚠️ **不碰用户真库**：脚本先把 `clawdao.db` 在线备份到临时目录，
 *   再用 `CLAWDAO_APP_DATA_DIR` 把 sidecar 指过去 ⇒ 跑完即弃。
 *
 * 用法：`bun scripts/verify-create-employee-e2e.ts`
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT_DIR = new URL('.', import.meta.url).pathname;
const PKG_ROOT = join(SCRIPT_DIR, '..');

function fail(msg: string): never {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}

function ok(msg: string): void {
  console.log(`✅ ${msg}`);
}

/** 真库路径（macOS: ~/Library/Application Support/net.clawdao/clawdao.db）。 */
function realDbPath(): string {
  const home = process.env.HOME ?? '';
  const bundle = 'net.clawdao';
  const p =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', bundle, 'clawdao.db')
      : join(home, '.local', 'share', bundle, 'clawdao.db');
  return p;
}

async function main(): Promise<void> {
  const db = realDbPath();
  const tmp = mkdtempSync(join(tmpdir(), 'clawdao-create-emp-e2e-'));
  const appData = join(tmp, 'appdata');
  const configHome = join(tmp, 'config');
  Bun.spawnSync(['mkdir', '-p', appData, configHome]);

  console.log(`\n▶ 真库：${db}`);
  console.log(`▶ 临时库：${join(appData, 'clawdao.db')}`);

  // ── 在线备份（应用正在跑，WAL 里的数据也要一起带走）──────────────────
  try {
    execFileSync('sqlite3', [db, `.backup '${join(appData, 'clawdao.db')}'`], {
      stdio: 'pipe',
    });
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    fail(`备份真库失败：${err instanceof Error ? err.message : String(err)}`);
  }

  // ⚠️ 必须在**任何 sidecar 模块被加载之前**设好 ⇒ 全部走动态 import。
  process.env.CLAWDAO_APP_DATA_DIR = appData;
  process.env.CLAWDAO_CONFIG_HOME = configHome;

  const { busSubscribe } = await import('../src/server/ws-bus');
  const { default: createEmployeeExtension } = await import(
    '../src/server/extensions/create-employee'
  );
  const { submitDesktopCommandResult } = await import(
    '../src/server/extensions/desktop-command'
  );
  const { runCommand } = await import('../src/server/commands/registry');
  const { readRoster } = await import('../src/server/extensions/employee-roster');

  const SESSION_KEY = 'clawdao:ceo:e2e-create-employee';

  // ── 捕获工具 ──────────────────────────────────────────────────────────
  type Registered = { name: string; execute: Function };
  let tool: Registered | null = null;
  createEmployeeExtension({
    registerTool: (t: Registered) => {
      tool = t;
    },
  } as any);
  if (!tool) fail('扩展没有注册工具');

  // ── 桌面端（照搬 createEmployeeBridge.tsx 的载荷组装逻辑）────────────
  let desktopPayload: Record<string, unknown> | null = null;
  // ⭐⭐ v1.0.34 / plan 092 W1 —— **提案确认**是**独立的一条事件**
  //   （老实现只有落库那一条 ⇒ 弹窗在 commit 阶段才弹 ⇒ 模型说「弹窗确认」
  //   时弹窗根本不存在 ⇒ 用户反复口头同意）。
  let proposalSeen: { callId: string; draft: any; timeoutMs?: number } | null = null;
  let commitPayload: { confirmed?: boolean; approvalId?: string } | null = null;
  const unsub = busSubscribe(SESSION_KEY, (evt: any) => {
    // ── ① 提案确认：桌面弹窗问人（这里代替真人点「同意创建」）──────────
    if (evt?.kind === 'create-employee-proposal') {
      const { callId, draft, timeoutMs } = evt.payload;
      proposalSeen = { callId, draft, timeoutMs };
      // 真人点了「同意创建」⇒ 回填 ok:true
      submitDesktopCommandResult(callId, { ok: true });
      return;
    }
    if (evt?.kind !== 'create-employee-request') return;
    const { callId, draft, confirmed, approvalId } = evt.payload;
    desktopPayload = draft;
    commitPayload = { confirmed, approvalId };
    // ⭐ 修复后的桥接：**绝不回退字面量 'default'**（那就是隐形员工的根因）。
    const orgId = (draft.orgId ?? '').trim();
    if (!orgId) {
      submitDesktopCommandResult(callId, {
        ok: false,
        error: '无法确定新员工所属的组织（测试：draft 里没有 orgId）',
      });
      return;
    }
    void runCommand('employee_create', {
      input: {
        name: draft.name,
        role: draft.role,
        orgId,
        avatarType: 'none',
        capabilities: [],
        knowledgeBaseIds: [],
        systemPrompt: draft.systemPrompt,
        title: draft.title ?? draft.roleTitle,
        roleTitle: draft.roleTitle,
        department: draft.department,
        icon: draft.icon,
        toolAccess: draft.toolAccess,
        isFallback: draft.isFallback,
      },
    }).then((res) => {
      if (res.kind !== 'ok') {
        submitDesktopCommandResult(callId, {
          ok: false,
          error: `employee_create 失败：${res.kind}`,
        });
        return;
      }
      const created = res.value as { id?: string; name?: string };
      submitDesktopCommandResult(callId, {
        ok: true,
        id: created?.id,
        name: created?.name ?? draft.name,
      });
    });
  });

  // ── 跑一次完整的「CEO 一键新建」──────────────────────────────────────
  const ctx = { sessionKey: SESSION_KEY };
  const confirm: any = await (tool as Registered).execute(
    'tc1',
    {
      mode: 'confirm',
      name: 'E2E 测试员工',
      systemPrompt: '你是一个用于端到端验证的测试员工。',
      title: '端到端验证岗',
      department: '质量部',
      icon: '🧪',
      toolAccess: 'readwrite',
    },
    null,
    null,
    ctx,
  );
  const confirmText = textOf(confirm);
  const approvalId = /approvalId="([^"]+)"/.exec(confirmText)?.[1];
  if (!approvalId) fail(`confirm 阶段没给出 approvalId：${confirmText}`);
  ok('confirm 阶段：提案已生成（带 approvalId）');

  // ── 断言 ⓪：confirm 阶段**真的发了提案确认事件**（弹窗真的弹了）─────
  if (!proposalSeen) {
    fail(
      'confirm 阶段没有发 create-employee-proposal ⇒ 桌面不会弹窗 ⇒ ' +
        '模型说「请在弹窗里确认」时弹窗不存在（真机 2026-11-05 的根因）',
    );
  }
  if (!proposalSeen.timeoutMs || proposalSeen.timeoutMs <= 0) {
    fail('提案事件没带 timeoutMs ⇒ 桌面弹窗的自毁时长会与 sidecar 不同源');
  }
  if (!(proposalSeen.draft as any)?.orgId) {
    fail('提案载荷里没有 orgId ⇒ 用户点头前看不到会落到哪个组织');
  }
  ok(
    `提案确认事件：已发出（timeoutMs=${proposalSeen.timeoutMs}，` +
      `orgId=${(proposalSeen.draft as any)?.orgId}）`,
  );

  const commit: any = await (tool as Registered).execute(
    'tc2',
    { mode: 'commit', approvalId },
    null,
    null,
    ctx,
  );
  const commitText = textOf(commit);
  if (commitText.includes('创建失败') || commitText.includes('无效')) {
    fail(`commit 阶段失败：${commitText}`);
  }
  ok(`commit 阶段：${commitText.split('\n')[0]}`);

  // ── 断言 ⓪b：落库请求带「已确认」标记（桌面不再弹第二次）──────────────
  if (!commitPayload || commitPayload.confirmed !== true) {
    fail(
      `落库请求没带 confirmed=true ⇒ 桌面会再弹一次确认窗（用户要反复点同意）：` +
        `${JSON.stringify(commitPayload)}`,
    );
  }
  if (commitPayload.approvalId !== approvalId) {
    fail('落库请求没带 approvalId ⇒ 桌面做不了幂等（同一提案会建出两个员工）');
  }
  ok('落库请求：confirmed=true + approvalId 已带上（桌面不再弹第二次）');

  // ── 断言 ①：桌面端收到的载荷带着真实组织 ─────────────────────────────
  if (!desktopPayload) fail('桌面端没收到 create-employee-request');
  const payload = desktopPayload as any;
  if (!payload.orgId || payload.orgId === 'default') {
    fail(`桌面载荷里的组织是悬空值：${JSON.stringify(payload.orgId)}`);
  }
  ok(`桌面载荷：orgId=${payload.orgId} / title=${payload.title}`);

  // ── 断言 ②：那一行真的落进了**这个组织**，且职位有值 ──────────────────
  const roster = readRoster();
  const created = roster.find((e) => e.name === 'E2E 测试员工');
  if (!created) fail('花名册里找不到新建的员工（没落库？）');
  if (created.orgId !== payload.orgId) {
    fail(
      `落库组织与预期不符：落库=${created.orgId} 预期=${payload.orgId}` +
        `（落成 'default' ⇒ 面板永远看不到它）`,
    );
  }
  if (!created.title) fail('落库后职位为空（面板会显示 role=member）');
  if (created.orgId === 'default') fail('落库组织是悬空值 default');

  ok(`落库校验：name=${created.name} title=${created.title} orgId=${created.orgId}`);

  // ── 断言 ③：按组织过滤时**能查得到**（面板就是按 org 查的）───────────
  const { employeeList } = await import('../src/server/commands/employee');
  const listed = employeeList({ orgId: created.orgId }) as any[];
  if (!Array.isArray(listed) || !listed.some((e) => e.id === created.id)) {
    fail(
      `按组织 ${created.orgId} 查不到新建的员工（面板正是这么查的）` +
        ` —— 查询返回 ${Array.isArray(listed) ? listed.length : '非数组'} 条`,
    );
  }
  ok(`按组织查询：命中 ${listed.length} 人，含新建员工`);

  // ── 断言 ④：同组织的老员工（CEO 本人）也在，证明不是孤岛 ─────────────
  const ceo = listed.find((e) => e.role === 'director');
  if (!ceo) fail('按组织查询里没有 CEO 本人（说明组织过滤整体坏了）');
  ok(`同组织 CEO：${ceo.name}（${ceo.title || '（无职位）'}）`);

  unsub();
  rmSync(tmp, { recursive: true, force: true });
  console.log('\n🎉 「CEO 一键新建数字员工」端到端验证通过（组织归属 + 职位都对）\n');
}

function textOf(r: any): string {
  const c = r?.content;
  if (Array.isArray(c)) return c.map((b: any) => b?.text ?? '').join('');
  return typeof r?.text === 'string' ? r.text : '';
}

await main();
