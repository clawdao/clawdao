/**
 * packages/clawdao/scripts/ci/cl3-e2e-session-file.ts —— CL-3 的**端到端**用例。
 *
 * ## 它证明什么（和单测分工）
 *
 * 单测（`src/server/__tests__/cl3-win-file-name.test.ts`）证明的是**纯函数**层面的规则：
 * 转义、往返、win32 禁用集、可诊断错误。它们**碰不到真磁盘**。
 *
 * 本脚本走的是**生产真实那条路**，一行都不改语义：
 *
 * ```
 * 派工 key  employeeSessionKeyOf(ownerId, taskSessionId)        ← 派工链用的 key
 *   ↓
 * 文件路径  getSessionFile(key)   (= pi-runtime.getSessionFile → pickExistingSessionFile)
 *   ↓                                    ⚠️ CL-3 修复前：这里拿到 `employee:<owner>:<sid>.jsonl`
 * 建头落盘  ensureSessionFileWithId(file, taskSessionIdOf(key))  ← 等价于 createSession() 的引导
 *   ↓                                    ⚠️ 修复前在 Windows 上：裸 ENOENT（`: ` = ADS 分隔符）
 * 读回      readSessionFileHeader(file) / 再走一次 getSessionFile(key)
 * ```
 *
 * ⇒ 在 **Windows runner** 上，修复前这一条**必红**（写盘抛 ENOENT）；
 *   修复后必须**绿**。这就是本轮「变异验证」里被观察的那根线。
 *
 * ## 为什么不用 SDK（`SessionManager.open`）
 *
 * `createSession()` 在 `ensureSessionFileWithId()` 之后才 `SessionManager.open(file)`。
 * 而 CL-3 的失败点**在 open 之前**（文件名根本创建不出来）⇒ 起 SDK 只会把
 * 「文件名能不能落盘」这个判据埋进一堆无关初始化里，还会让 CI 依赖模型/网络。
 * ⇒ 本脚本停在「文件真的在磁盘上、且读得回」这一步，**不**加载 SDK。
 *
 * ## ⚠️ 它**不能**证明什么
 *
 * `assertFileNameWritableHere()` 只在 `process.platform === 'win32'` 抛错
 * ⇒ POSIX 上「文件名含冒号」**不会**报错（macOS 允许 `:`）。
 * 因此本脚本额外做一条**与平台无关**的断言：派工要用的文件名必须过 win32 规则
 * （`fileNameProblems()` 为空）——否则在 mac 上跑同一条命令时，
 * 「修复被回退」这件事会**静默通过**（这正是量具失明的老坑）。
 *
 * 用法（在 `packages/clawdao/` 下）：
 *   bun run scripts/ci/cl3-e2e-session-file.ts
 *
 * @module scripts/ci/cl3-e2e-session-file
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/** 派工链路里那个「员工 + 任务会话」的固定样本（与真机事故报告里的形态一致）。 */
const OWNER_ID = '6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30';
const TASK_SESSION_ID = '05427f20-7322-4fd5-a580-78999c540fed';

let failures = 0;

function check(cond: unknown, what: string, detail?: string): void {
  if (cond) {
    console.log(`  ✅ ${what}`);
    return;
  }
  failures += 1;
  console.error(`  ❌ ${what}${detail ? `\n     ${detail}` : ''}`);
}

/**
 * 临时 home：`realpath` 是必须的 —— Windows 的 `%TEMP%` 常是 8.3 短名
 * （`C:\Users\RUNNER~1\AppData\Local\Temp`），而 `getSessionDir()` 之后的
 * 路径比较会因为这些短名对不上 ⇒ 假红。
 */
const home = mkdtempSync(join(realpathSync(tmpdir()), 'cl3-e2e-'));
process.env.CLAWDAO_HOME = home;
process.env.CLAWDAO_CONFIG_HOME = join(home, 'config');

const { getSessionDir, getSessionFile } = await import('../../src/server/pi-runtime');
const { ensureSessionFileWithId, readSessionFileHeader, writeSessionJsonlFile } = await import(
  '../../src/server/session-file'
);
const { employeeSessionKeyOf, taskSessionIdOf } = await import('../../src/server/session-identity');
const { fileNameProblems } = await import('../../src/server/session-filename');

try {
  console.log(`[cl3-e2e] platform = ${process.platform} / pid = ${process.pid}`);
  console.log(`[cl3-e2e] CLAWDAO_HOME = ${home}`);

  // ① 派工 key（派工链真正用的那个构造入口）
  const key = employeeSessionKeyOf(OWNER_ID, TASK_SESSION_ID);
  check(key === `clawdao:employee:${OWNER_ID}:${TASK_SESSION_ID}`, `派工 key 形态正确：${key}`);

  // ② 生产读取入口拿路径
  const dir = getSessionDir();
  mkdirSync(dir, { recursive: true });
  const file = getSessionFile(key);
  const name = basename(file);
  console.log(`[cl3-e2e] session file = ${file}`);

  check(file.startsWith(dir), '会话文件落在 <home>/sessions/ 下', `dir=${dir} file=${file}`);

  // ③ ⭐ 与平台无关的判据：这个名字在 **win32 规则**下也必须合法。
  //   没有这一条，本脚本在 mac 上**永远不会**因为「转义被回退」而红
  //   （POSIX 允许 `:`）⇒ 量具又一次只证明它自己方便证明的事。
  const problems = fileNameProblems(name);
  check(
    problems.length === 0,
    `文件名过 win32 规则（派工不会再撞 ADS/ENOENT）：${name}`,
    problems.map((p) => `${p.kind}: ${p.detail}`).join('；'),
  );

  // ④ 真落盘（= createSession() 的引导那一步）
  //    修复前：Windows 上这里抛 `ENOENT: no such file or directory, open '…\employee:…'`
  const written = ensureSessionFileWithId(file, taskSessionIdOf(key) ?? undefined);
  check(written === TASK_SESSION_ID, `header.id 与任务会话 id 物理同源：${written}`);

  // ⑤ 文件**真的**在磁盘上 —— 用目录枚举，而不是 `existsSync(file)`
  //    （Windows 会静默吃掉结尾的点/空格 ⇒ 只有枚举才能看出「写进去的和读出来的不是同一个名字」）。
  const onDisk = readdirSync(dir);
  check(
    onDisk.includes(name),
    `目录枚举里能找到这个文件名（不是「existsSync 说是、实际被改名」）`,
    `目录里实际有：${onDisk.join(' | ')}`,
  );
  check(
    !onDisk.some((n) => n.includes(':')),
    '目录里没有任何含冒号的文件名（Windows 上那种名字根本创建不出来）',
    onDisk.filter((n) => n.includes(':')).join(' | '),
  );

  // ⑥ 追加一条消息再读回（写盘走的是唯一入口 `writeSessionJsonlFile`）
  const line = JSON.stringify({ type: 'message', role: 'user', content: 'CL-3 e2e' });
  writeSessionJsonlFile(file, `${readFileSync(file, 'utf8')}${line}\n`);
  const raw = readFileSync(file, 'utf8').trim().split('\n');
  check(raw.length === 2, `追加后文件是 2 行（header + 消息）：${raw.length} 行`);
  check(raw[1] === line, '追加的消息能逐字读回（不是「写成功但内容丢了」）');
  check(readSessionFileHeader(file)?.id === TASK_SESSION_ID, 'readSessionFileHeader 读回的 id 正确');

  // ⑦ 再走一次读取入口：文件已存在 ⇒ 必须命中**同一个** canonical 路径
  //    （若读取侧改了规则，这里会指向老名字 ⇒ 用户历史会话「消失」）
  check(getSessionFile(key) === file, '第二次 getSessionFile(key) 与首次是同一路径（canonical 命中）');

  // ⑧ 幂等：再建一次不许改 header.id、不许产生第二个文件
  const again = ensureSessionFileWithId(file, TASK_SESSION_ID);
  check(again === TASK_SESSION_ID, '重复 ensureSessionFileWithId 不改 header.id');
  check(readdirSync(dir).filter((n) => n.endsWith('.jsonl')).length === 1, '目录里只有 1 个会话文件（没造出第二份）');

  console.log(`[cl3-e2e] ${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 条断言失败`}`);
} catch (err) {
  failures += 1;
  console.error('[cl3-e2e] ❌ 抛错（在 Windows 上修复前就是这里炸的）:');
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
} finally {
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    /* 清理失败不该影响判据 */
  }
}

if (failures > 0) process.exit(1);
