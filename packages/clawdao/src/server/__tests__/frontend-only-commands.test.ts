/**
 * plan 076 W3 —— 「此前从未工作过」的 20 条命令的守卫。
 *
 * ⭐ 背景：这批命令 **Rust 侧没有同名实现** ⇒ 在**桌面端和浏览器端
 *   都是坏的**（`invoke()` 找不到命令）⇒ 这里做的是**补齐**。
 *
 * 覆盖：
 * - 模板库 `template_*`（4）
 * - 委派链 `delegation_chain_*`（6）+ 任务队列 `task_queue_*`（2）
 * - 团队 `team_*`（2）+ 组织模板导入导出（2）
 * - 模块总线 `airi_bus_*`（4）
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  templateList,
  templateCreate,
  templateUpdate,
  templateDelete,
  __setTemplateStorePathForTests,
} from '../commands/org-templates';
import {
  delegationChainList,
  delegationChainCreate,
  delegationChainUpdate,
  delegationChainDelete,
  delegationChainStart,
  delegationChainStop,
  taskQueueList,
  taskQueueCreate,
  __setDelegationStorePathsForTests,
} from '../commands/delegation';
import { teamCreate, teamList, orgExportTemplate, orgImportTemplate } from '../commands/teams';
import {
  airiBusConnect,
  airiBusDisconnect,
  airiBusListAgents,
  airiBusSendMessage,
  __resetAgentBusForTests,
} from '../commands/agent-bus';
import { orgCreate } from '../commands/org';
import { employeeCreate } from '../commands/employee';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

let tmpRoot = '';
let templateFile = '';
let chainsFile = '';
let tasksFile = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-fo-'));
  process.env.CLAWDAO_APP_DATA_DIR = tmpRoot;
  _resetMainDbForTests();
  templateFile = join(tmpRoot, 'templates.json');
  chainsFile = join(tmpRoot, 'chains.json');
  tasksFile = join(tmpRoot, 'tasks.json');
  __setTemplateStorePathForTests(templateFile);
  __setDelegationStorePathsForTests(chainsFile, tasksFile);
  __resetAgentBusForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  __setTemplateStorePathForTests(null);
  __setDelegationStorePathsForTests(null, null);
  __resetAgentBusForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* -------------------------------------------------------------- 模板库 */

describe('template 族', () => {
  test('⭐ 空列表（首次调用不报错）', () => {
    expect(templateList()).toEqual([]);
  });

  test('⭐ create：默认值正确（isBuiltIn=false / usageCount=0 / tags=[]）', () => {
    const t = templateCreate({
      input: { name: '标准组织模板', type: 'organization', configuration: { a: 1 } },
    });
    expect(t.id).toBeTruthy();
    expect(t.name).toBe('标准组织模板');
    expect(t.type).toBe('organization');
    expect(t.isBuiltIn).toBe(false);
    expect(t.usageCount).toBe(0);
    expect(t.tags).toEqual([]);
    expect(t.configuration).toEqual({ a: 1 });
    expect(t.createdAt).toBeTruthy();
    expect(t.updatedAt).toBeTruthy();
  });

  test('⭐ create：名字为空 ⇒ 报错', () => {
    expect(() => templateCreate({ input: { name: '  ', type: 'mixed' } })).toThrow(/不能为空/);
  });

  test('⭐ create：类型非法 ⇒ 报错', () => {
    expect(() => templateCreate({ input: { name: 'x', type: 'wat' } })).toThrow(/类型非法/);
  });

  test('⭐ update：改了字段，但 id / createdAt **不可被改**', () => {
    const t = templateCreate({ input: { name: 'A', type: 'mixed' } });
    const u = templateUpdate({
      id: t.id,
      updates: { name: 'B', id: 'hacked', createdAt: '1999-01-01T00:00:00+00:00' },
    });
    expect(u.name).toBe('B');
    expect(u.id).toBe(t.id);
    expect(u.createdAt).toBe(t.createdAt);
    // ⭐ 同毫秒内更新时，chrono 形状的时间戳字符串会**相同**
    //   ⇒ 只能断言「不早于」，不能断言「不相等」。
    expect(u.updatedAt >= t.createdAt).toBe(true);
  });

  test('update：不存在的 id ⇒ 报错', () => {
    expect(() => templateUpdate({ id: 'nope', updates: { name: 'x' } })).toThrow(/不存在/);
  });

  test('⭐ delete：幂等（删两次不报错），且真的移除', () => {
    const t = templateCreate({ input: { name: 'A', type: 'mixed' } });
    templateDelete({ id: t.id });
    expect(templateList()).toHaveLength(0);
    expect(() => templateDelete({ id: t.id })).not.toThrow();
  });

  test('⭐ 数据真的落盘（重新读还是它）', () => {
    templateCreate({ input: { name: '持久化', type: 'mixed' } });
    expect(templateList()).toHaveLength(1);
    expect(templateList()[0].name).toBe('持久化');
  });
});

/* ------------------------------------------------------------ 委派链 */

describe('delegation_chain 族', () => {
  const input = {
    name: '内容审核链',
    trigger: 'manual' as const,
    nodes: [{ agentId: 'e1', role: '审核', action: 'process' as const }],
    edges: [],
  };

  test('⭐ create：节点/边**自动补 id**，status=idle，progress=0', () => {
    const c = delegationChainCreate({ input });
    expect(c.id).toBeTruthy();
    expect(c.status).toBe('idle');
    expect(c.progress).toBe(0);
    expect(c.nodes).toHaveLength(1);
    expect(c.nodes[0].id).toBeTruthy();
    expect(c.nodes[0].agentId).toBe('e1');
  });

  test('create：名字为空 ⇒ 报错', () => {
    expect(() => delegationChainCreate({ input: { ...input, name: '' } })).toThrow(/不能为空/);
  });

  test('⭐ update：可改字段，id / createdAt 不可改', () => {
    const c = delegationChainCreate({ input });
    const u = delegationChainUpdate({ id: c.id, updates: { name: '新名', id: 'x' } });
    expect(u.name).toBe('新名');
    expect(u.id).toBe(c.id);
    expect(u.createdAt).toBe(c.createdAt);
  });

  test('⭐ start ⇒ status=running、progress=0', () => {
    const c = delegationChainCreate({ input });
    const s = delegationChainStart({ id: c.id });
    expect(s.status).toBe('running');
    expect(s.progress).toBe(0);
  });

  test('⭐ stop ⇒ status=**paused**（不是 idle —— idle 表示「从未启动过」）', () => {
    const c = delegationChainCreate({ input });
    delegationChainStart({ id: c.id });
    const s = delegationChainStop({ id: c.id });
    expect(s.status).toBe('paused');
  });

  test('start / stop 不存在的 id ⇒ 报错', () => {
    expect(() => delegationChainStart({ id: 'nope' })).toThrow(/不存在/);
    expect(() => delegationChainStop({ id: 'nope' })).toThrow(/不存在/);
  });

  test('delete：幂等', () => {
    const c = delegationChainCreate({ input });
    delegationChainDelete({ id: c.id });
    expect(delegationChainList()).toHaveLength(0);
    expect(() => delegationChainDelete({ id: c.id })).not.toThrow();
  });
});

/* ---------------------------------------------------------- 任务队列 */

describe('task_queue 族', () => {
  test('⭐ create：默认 status=pending、priority=medium', () => {
    const t = taskQueueCreate({ input: { title: '整理周报', type: 'report' } });
    expect(t.id).toBeTruthy();
    expect(t.status).toBe('pending');
    expect(t.priority).toBe('medium');
    expect(t.title).toBe('整理周报');
  });

  test('create：标题为空 ⇒ 报错', () => {
    expect(() => taskQueueCreate({ input: { title: '' } })).toThrow(/不能为空/);
  });

  test('list：能看到刚建的', () => {
    taskQueueCreate({ input: { title: 'A', type: 'x' } });
    expect(taskQueueList()).toHaveLength(1);
    expect(taskQueueList()[0].title).toBe('A');
  });
});

/* -------------------------------------------------------------- 团队 */

describe('team 族', () => {
  test('⭐ create：字段齐全（employeeIds 存进 DB 也能读回来）', () => {
    const org = orgCreate({ input: { name: '组织A' } });
    const t = teamCreate({
      input: { orgId: org.id, name: '内容组', employeeIds: ['e1', 'e2'] },
    });
    expect(t.id).toBeTruthy();
    expect(t.orgId).toBe(org.id);
    expect(t.employeeIds).toEqual(['e1', 'e2']);

    const listed = teamList({ orgId: org.id });
    expect(listed).toHaveLength(1);
    expect(listed[0].employeeIds).toEqual(['e1', 'e2']);
    expect(listed[0].name).toBe('内容组');
  });

  test('create：orgId / 名字为空 ⇒ 报错', () => {
    expect(() => teamCreate({ input: { orgId: '', name: 'x' } })).toThrow(/orgId/);
    expect(() => teamCreate({ input: { orgId: 'o1', name: '  ' } })).toThrow(/团队名/);
  });

  test('⭐ list：只返回该组织的团队', () => {
    const a = orgCreate({ input: { name: 'A' } });
    const b = orgCreate({ input: { name: 'B' } });
    teamCreate({ input: { orgId: a.id, name: 'TA' } });
    teamCreate({ input: { orgId: b.id, name: 'TB' } });
    expect(teamList({ orgId: a.id }).map((t) => t.name)).toEqual(['TA']);
  });

  test('⭐ employee_ids 列真的在 schema 里（老库也能 ALTER 出来）', () => {
    const org = orgCreate({ input: { name: '组织C' } });
    teamCreate({ input: { orgId: org.id, name: 'X', employeeIds: ['e9'] } });
    const cols = (
      getMainDb()
        .prepare("SELECT name FROM pragma_table_info('teams')")
        .all() as unknown as Array<{ name: string }>
    ).map((r) => r.name);
    expect(cols).toContain('employee_ids');
    // 行为侧：能往返
    expect(teamList({ orgId: org.id })[0].employeeIds).toEqual(['e9']);
  });
});

/* -------------------------------------------------- 组织模板导入导出 */

describe('org 模板导入导出', () => {
  test('⭐ export：包含组织 + 员工 + 团队', () => {
    const org = orgCreate({ input: { name: '导出组织' } });
    employeeCreate({ input: { name: '小李', role: 'dev', orgId: org.id, avatarType: '2d' } });
    teamCreate({ input: { orgId: org.id, name: '组1' } });

    const dump = orgExportTemplate({ orgId: org.id });
    expect(dump.version).toBe(1);
    expect(dump.org.name).toBe('导出组织');
    expect(dump.employees).toHaveLength(1);
    expect(dump.teams).toHaveLength(1);
  });

  test('export：不存在的组织 ⇒ 报错', () => {
    expect(() => orgExportTemplate({ orgId: 'nope' })).toThrow(/不存在/);
  });

  test('⭐ import：导入成**新**组织（id 重新分配，不覆盖现有的）', () => {
    const src = orgCreate({ input: { name: '源组织' } });
    const dump = orgExportTemplate({ orgId: src.id });
    const imported = orgImportTemplate({ data: dump });
    expect(imported.name).toBe('源组织');
    expect(imported.id).not.toBe(src.id);
  });

  test('import：数据缺组织名 ⇒ 报错', () => {
    expect(() => orgImportTemplate({ data: {} })).toThrow(/缺少组织名/);
  });
});

/* -------------------------------------------------------- 模块总线 */

describe('airi_bus 族', () => {
  test('⭐ 没连总线时 list_agents 返回**空数组**', () => {
    expect(airiBusListAgents()).toEqual([]);
  });

  test('⭐ 没连总线时发消息 ⇒ 报错', () => {
    expect(() => airiBusSendMessage({ input: { to: 'e1', content: 'hi' } })).toThrow(/未连接/);
  });

  test('⭐ connect 幂等；disconnect 幂等', () => {
    airiBusConnect();
    airiBusConnect();
    expect(() => airiBusDisconnect()).not.toThrow();
    expect(() => airiBusDisconnect()).not.toThrow();
  });

  test('⭐ list_agents：agent = 数字员工（状态映射正确）', () => {
    const org = orgCreate({ input: { name: '总线组织' } });
    employeeCreate({ input: { name: '在线员工', role: 'dev', orgId: org.id, avatarType: '2d' } });
    airiBusConnect();
    const agents = airiBusListAgents();
    expect(agents.length).toBeGreaterThan(0);
    expect(agents[0].name).toBe('在线员工');
    // 新建员工 status = 'created' ⇒ 映射成 online
    expect(agents[0].status).toBe('online');
  });

  test('⭐ send_message：返回完整形状', () => {
    airiBusConnect();
    const m = airiBusSendMessage({ input: { to: 'e1', content: '你好' } });
    expect(m.id).toBeTruthy();
    expect(m.from).toBe('clawdao-gateway');
    expect(m.to).toBe('e1');
    expect(m.content).toBe('你好');
    expect(m.timestamp).toBeTruthy();
  });

  test('send_message：收件人 / 内容为空 ⇒ 报错', () => {
    airiBusConnect();
    expect(() => airiBusSendMessage({ input: { to: '', content: 'x' } })).toThrow(/收件人/);
    expect(() => airiBusSendMessage({ input: { to: 'e1', content: '' } })).toThrow(/内容/);
  });
});
