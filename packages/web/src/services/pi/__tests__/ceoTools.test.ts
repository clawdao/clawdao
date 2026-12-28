/**
 * Tests for ceoTools (Sub-Plan D U2)
 *
 * Coverage:
 *   - happy: dispatch_to_employee forwards to dispatcher, returns reply
 *   - happy: write_skill creates file with frontmatter + body
 *   - happy: write_skill force=true overrides cooldown + existing file
 *   - edge:  dispatch_to_employee policy violation (unknown employee)
 *   - edge:  dispatch_to_employee policy violation (offline employee)
 *   - edge:  dispatch_to_employee policy violation (self-loop)
 *   - edge:  dispatch_to_employee detects loop via custom chain seed
 *   - edge:  dispatch_to_employee times out after 30s default
 *   - edge:  write_skill rejects path traversal in name
 *   - edge:  write_skill rejects non-md extension
 *   - edge:  write_skill refuses to overwrite existing file (no force)
 *   - edge:  write_skill cooldown blocks re-writes within 5 min
 *   - util:  empty/invalid params return error content
 */
import { describe, it, expect } from 'vitest';
import { createCeoTools, type CeoTools, type EmployeeDispatcherLike, type FsWriter } from '../ceoTools';
import type { EmployeeRegistryLike } from '../toolPolicy';
import { resolveSkillsDir } from '../toolPolicy';
import { CEO_SESSION_KEY } from '../ceoSessionKey';

// 为什么不再硬编码 `/Users/devuser/.clawdao/skills`：
// write_skill 的落盘路径由 toolPolicy.resolveSkillsDir() 算出来，而它用的是
// $HOME（Windows 上还可能是 `C:\Users\devuser`）。把 macOS 的绝对路径抄进测试，
// 到了 Windows 就变成「用 A 的路径去查 B 写的文件」⇒ exists() 恒 false ⇒
// FILE_EXISTS / force 覆盖这两条最关键的守卫静默失效。
// 所以断言与 fixture 都从同一个真值推导，避免两边各写一份。
const SKILL_DIR = resolveSkillsDir();
// ⚠️ 这里**必须用字面 `/` 拼，不能用 node:path 的 join()**：
//   toolPolicy.joinPath() 是纯字符串 `/` 拼接（它要能在渲染侧跑，本来就没有
//   node:path），所以生产路径在 Windows 上是 `C:\Users\devuser/.clawdao/skills/old.md`
//   这种**混合分隔符**形态。用 `join()` 会把它规整成全反斜杠，于是 fixture 的
//   key 与生产写出的 key 又对不上 —— 换成 join 等于把同一个坑换个地方再踩一遍。
const skillPath = (name: string) => `${SKILL_DIR}/${name}`;
const toPosix = (p: string) => p.replace(/\\/g, '/');

function makeRegistry(known: Record<string, { id: string; status?: string }>): EmployeeRegistryLike {
  return { getById: (id) => known[id] };
}

function makeFsWriter(initial: Record<string, string> = {}): FsWriter & { writes: Array<{ path: string; content: string }> } {
  const writes: Array<{ path: string; content: string }> = [];
  return {
    writes,
    async writeFile(path, content) {
      writes.push({ path, content });
      initial[path] = content;
    },
    async exists(path) {
      return Object.prototype.hasOwnProperty.call(initial, path);
    },
  };
}

function makeDispatcher(handler: (id: string, task: string) => Promise<{ reply: string; errored?: boolean }>): EmployeeDispatcherLike & { calls: Array<{ id: string; task: string }> } {
  const calls: Array<{ id: string; task: string }> = [];
  return {
    calls,
    async dispatch(id, task, signal): Promise<{ reply: string; durationMs: number; errored?: boolean }> {
      calls.push({ id, task });
      if (signal.aborted) {
        return { reply: '', durationMs: 0 };
      }
      const out = await handler(id, task);
      return { ...out, durationMs: 0 };
    },
  };
}

function buildOptions(overrides: Partial<Parameters<typeof createCeoTools>[0]> = {}): { tools: CeoTools; dispatcher: ReturnType<typeof makeDispatcher>; fs: ReturnType<typeof makeFsWriter>; now: () => number } {
  const dispatcher = makeDispatcher(async (_id, _task) => ({ reply: 'ok' }));
  const fs = makeFsWriter();
  const now = () => 1_700_000_000_000;
  const tools = createCeoTools({
    employeeRegistry: makeRegistry({ 'emp-1': { id: 'emp-1', status: 'ready' } }),
    dispatcher,
    fsWriter: fs,
    now,
    ...overrides,
  });
  return { tools, dispatcher, fs, now };
}

async function exec(tool: any, params: unknown) {
  return (await tool.execute('c1', params, undefined, undefined, undefined as never)) as {
    content: Array<{ text: string }>;
    details: { error?: boolean; path?: string; bytes?: number; durationMs?: number };
  };
}

describe('dispatch_to_employee', () => {
  it('forwards to dispatcher and returns reply', async () => {
    const { tools, dispatcher } = buildOptions();
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'hi' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.reply).toBe('ok');
    expect(payload.employeeId).toBe('emp-1');
    expect(dispatcher.calls).toEqual([{ id: 'emp-1', task: 'hi' }]);
  });

  it('returns error content for unknown employee', async () => {
    const { tools } = buildOptions();
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'ghost', task: 'x' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('POLICY_VIOLATION');
    expect(payload.message).toMatch(/Unknown employeeId/);
  });

  it('returns error content for offline employee', async () => {
    const { tools } = buildOptions({
      employeeRegistry: makeRegistry({ 'emp-1': { id: 'emp-1', status: 'offline' } }),
    });
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'x' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('POLICY_VIOLATION');
    expect(payload.message).toMatch(/offline/);
  });

  it('returns error content for dispatch loop', async () => {
    const { tools } = buildOptions({ dispatchChainSeed: [CEO_SESSION_KEY, 'emp-1'] });
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'x' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('DISPATCH_LOOP');
  });

  it('returns error content when dispatcher throws (no timeout)', async () => {
    const { tools } = buildOptions({
      dispatcher: makeDispatcher(async () => {
        throw new Error('network down');
      }),
    });
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'x' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('DISPATCH_FAILED');
    expect(payload.message).toMatch(/network down/);
  });

  it('returns error content when dispatcher times out', async () => {
    const slowDispatcher: EmployeeDispatcherLike = {
      async dispatch(_id, _task, signal) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      },
    };
    const { tools } = buildOptions({ dispatcher: slowDispatcher, dispatchTimeoutMs: 20 });
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'x' });
    const payload = JSON.parse(result.content[0].text);
    // Note: the dispatcher rejects with 'aborted' message; the tool
    // wraps that as DISPATCH_TIMEOUT because signal.aborted was true.
    expect(payload.error).toBe('DISPATCH_TIMEOUT');
  });

  it('rejects empty task', async () => {
    const { tools } = buildOptions();
    const result = await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: '  ' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_TASK');
  });

  it('rejects non-string employeeId', async () => {
    const { tools } = buildOptions();
    const result = await exec(tools.dispatchToEmployee, { employeeId: 123, task: 'x' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_EMPLOYEE_ID');
  });
});

describe('write_skill', () => {
  it('writes frontmatter + body to the resolved path', async () => {
    const { tools, fs } = buildOptions();
    const result = await exec(tools.writeSkill, {
      name: 'my-skill.md',
      description: 'does X',
      body: '## Usage\ncall me',
    });
    const payload = JSON.parse(result.content[0].text);
    expect(toPosix(payload.path)).toMatch(/\.clawdao\/skills\/my-skill\.md$/);
    expect(payload.bytes).toBeGreaterThan(0);
    expect(fs.writes).toHaveLength(1);
    const written = fs.writes[0]?.content ?? '';
    expect(written).toContain('name: my-skill.md');
    expect(written).toContain('description: does X');
    expect(written).toContain('## Usage\ncall me');
  });

  it('rejects path traversal in name', async () => {
    const { tools } = buildOptions();
    const result = await exec(tools.writeSkill, {
      name: '../../etc/passwd.md',
      description: 'evil',
      body: 'pwned',
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('POLICY_VIOLATION');
  });

  it('rejects non-md extension', async () => {
    const { tools } = buildOptions();
    const result = await exec(tools.writeSkill, {
      name: 'hack.sh',
      description: 'evil',
      body: 'pwned',
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('POLICY_VIOLATION');
  });

  it('refuses to overwrite an existing file (no force)', async () => {
    // 存在的文件用 resolveSkillsDir() 推出来，与生产同源（见文件头注释）。
    const fs = makeFsWriter({ [skillPath('old.md')]: 'old content' });
    const { tools } = buildOptions({ fsWriter: fs });
    const result = await exec(tools.writeSkill, {
      name: 'old.md',
      description: 'x',
      body: 'new',
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('FILE_EXISTS');
    expect(fs.writes).toHaveLength(0);
  });

  it('overwrites when force=true (and updates cooldown table)', async () => {
    const fs = makeFsWriter({ [skillPath('old.md')]: 'old' });
    const { tools } = buildOptions({ fsWriter: fs });
    const result = await exec(tools.writeSkill, {
      name: 'old.md',
      description: 'x',
      body: 'new content',
      force: true,
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.path).toBe(skillPath('old.md'));
    expect(fs.writes[0]?.content).toContain('new content');
  });

  it('cooldown blocks re-writes within 5 min (no force)', async () => {
    let clock = 1_700_000_000_000;
    const { tools, fs } = buildOptions({ now: () => clock });
    await exec(tools.writeSkill, { name: 'a.md', description: 'd', body: 'b' });
    expect(fs.writes).toHaveLength(1);
    clock += 60_000; // 1 minute later
    const result = await exec(tools.writeSkill, { name: 'a.md', description: 'd', body: 'b2' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('COOLDOWN_ACTIVE');
    expect(fs.writes).toHaveLength(1);
  });

  it('cooldown is per-name (other names are not blocked)', async () => {
    let clock = 1_700_000_000_000;
    const { tools, fs } = buildOptions({ now: () => clock });
    await exec(tools.writeSkill, { name: 'a.md', description: 'd', body: 'b' });
    clock += 10_000;
    const result = await exec(tools.writeSkill, { name: 'b.md', description: 'd', body: 'b' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.path).toMatch(/b\.md$/);
    expect(fs.writes).toHaveLength(2);
  });

  it('rejects empty name', async () => {
    const { tools } = buildOptions();
    const result = await exec(tools.writeSkill, { name: '', description: 'd', body: 'b' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_NAME');
  });

  it('returns error content when fsWriter.writeFile throws', async () => {
    const { tools } = buildOptions({
      fsWriter: {
        async writeFile() { throw new Error('EACCES'); },
        async exists() { return false; },
      },
    });
    const result = await exec(tools.writeSkill, { name: 'a.md', description: 'd', body: 'b' });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('WRITE_FAILED');
    expect(payload.message).toMatch(/EACCES/);
  });
});
