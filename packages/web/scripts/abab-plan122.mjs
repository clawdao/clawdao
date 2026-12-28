#!/usr/bin/env node
/**
 * `packages/web/scripts/abab-plan122.mjs` —— plan 122（桌面端 W5/W6）的 **ABAB 变异自证**
 *
 * ## 判据（⚠️ 本仓踩过的坑，逐条规避）
 *
 * - 判红只看**退出码**，**不**用 `grep -E "[0-9]+ fail"` —— 它会匹配「0 fail」⇒ 假阳性。
 * - 脚本开头**量具自检**：未变异时判据必须说「不是红」。
 * - 每次变异前后用 `cmp` 校验「文件真的被改了」/「真的还原了」。
 *
 * ## 用法
 *
 * ```
 * node scripts/abab-plan122.mjs           # 跑全部变异
 * node scripts/abab-plan122.mjs M12 M18   # 只跑指定的
 * ```
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = join(HERE, '..');

/** 守卫测试文件（变异后跑的判据）。 */
const GUARD = 'src/features/task-center/__tests__/plan122Guards.test.tsx';
const UNIFIED = 'src/features/task-center/__tests__/unifiedTask.test.tsx';

const TC = 'src/features/task-center';
const FB = 'src/features/feedback';

/**
 * 变异清单：`[id, 描述, 文件, 找什么, 换成什么, 跑哪个测试]`
 *
 * ⚠️ `find` 必须在文件里**恰好出现一次**（否则脚本报错，防止误改多处）。
 */
const MUTATIONS = [
  [
    'M11',
    '统计出口退回「面板里现算」⇒ G11 转红',
    `${TC}/TaskCenterPanel.tsx`,
    'const stats = selectTaskStats(tasks, executions, nowMs);',
    `const stats = { ...selectTaskStats(tasks, executions, nowMs), byStatus: {} } as any;\n  const _counts = tasks.filter((t) => t.status === 'running').length;`,
    GUARD,
  ],
  [
    'M12',
    '统计卡区改回 `flex-wrap`（会出现第二行）⇒ G12 转红',
    `${TC}/components/StatCards.tsx`,
    'className="flex flex-nowrap gap-[11px] overflow-x-auto pb-1"',
    'className="flex flex-wrap gap-[11px] pb-1"',
    GUARD,
  ],
  [
    'M13',
    '「今日/本周」拆回两张卡 ⇒ G11/G12 转红',
    `${TC}/TaskCenterPanel.tsx`,
    `        key: 'today-week',
        label: '今日 · 本周完成',`,
    `        key: 'today',
        label: '今日完成',
        value: stats.doneToday,
        tone: 'green',
        hint: 'x',
      },
      {
        key: 'week',
        label: '本周完成',
        value: stats.doneWeek,
        tone: 'green',
        hint: 'y',`,
    GUARD,
  ],
  [
    'M18',
    '溢出指示退化成「只看溢出、不看滚到哪」（滑到头不消失）⇒ G18 转红',
    `${TC}/components/StatCards.tsx`,
    'setHasLeft(over && el.scrollLeft > 2);',
    'setHasLeft(over);',
    GUARD,
  ],
  [
    'M19',
    '「立即执行」三态里塞进「已执行」⇒ G19 转红',
    `${FB}/dispatchState.ts`,
    "  'dispatched-running': '已下发 · 本机 ClawDao 正在处理（≤1 秒内接走）',",
    "  'dispatched-running': '已执行 · 本机 ClawDao 正在处理',",
    GUARD,
  ],
  [
    'M20',
    '人侧判据退化成「读 agent 判据」（Bug A 复发）⇒ G20 转红',
    `${FB}/issueGates.ts`,
    'if (issue.humanClaimable === true) return { verdict: \'yes\', reason: \'\' };',
    'if (issue.claimable === true) return { verdict: \'yes\', reason: \'\' };',
    GUARD,
  ],
  [
    'M21',
    '认领按钮退回 agent 端点（Bug B 复发）⇒ G21 转红',
    `${FB}/components/FeedbackSegment.tsx`,
    'await claimIssueForUser(drawerIssue.publicNo);',
    'await claimIssueByNo(drawerIssue.publicNo);',
    GUARD,
  ],
  [
    'M22',
    '状态筛选退回死代码（不传给取数）⇒ G22 转红',
    `${FB}/components/FeedbackSegment.tsx`,
    '...(statuses.length > 0 ? { statuses } : {}),',
    '',
    GUARD,
  ],
  [
    'M23',
    '删掉「公共承接单同样不上报」那句 ⇒ G23 转红',
    `${FB}/components/ScopeNote.tsx`,
    '这不是私有的特例：公共承接单的执行进度同样不上报服务端 —— 不是这台机器的客户端都看不到百分比。',
    '不是这台机器的客户端都看不到百分比。',
    GUARD,
  ],
  [
    'M25',
    '日历退回 off-by-one 拼串 ⇒ G25 转红',
    `${TC}/calendarModel.ts`,
    '      dateKey: dateKeyOf(d),',
    '      dateKey: `${year}-${String(monthIndex).padStart(2, \'0\')}-${String(d.getDate()).padStart(2, \'0\')}`,',
    UNIFIED,
  ],
  [
    'M26a',
    '编辑断链（不传 editTask）⇒ G26 转红',
    `${TC}/OrgTaskPanel.tsx`,
    '          editTask={editingTask ?? undefined}',
    '',
    GUARD,
  ],
  [
    'M26b',
    'orgId 退回硬编码 ⇒ G26 转红',
    `${TC}/CreateTaskModal.tsx`,
    "const orgId = resolveOrgIdFromStore() ?? '';",
    "const orgId = 'default-org';",
    GUARD,
  ],
  [
    'M26c',
    '删除少第三步（不清队列实例）⇒ G26 转红',
    `${TC}/taskCenter.thunks.ts`,
    'dispatch(cancelTasksByScheduledId(id));',
    'void cancelTasksByScheduledId;',
    GUARD,
  ],
  [
    'M27',
    '池 B 拿不到数据时伪装成 0 ⇒ G27 转红',
    `${TC}/orchestration.ts`,
    'available: has,',
    'available: true,',
    GUARD,
  ],
  [
    'M31',
    '远端状态退回裸英文枚举 ⇒ G31 转红',
    `${TC}/components/UnifiedTaskList.tsx`,
    "远端：{ISSUE_STATUS_META[task.remoteStatus]?.label ?? '状态未知（以服务端为准）'}",
    '远端：{task.remoteStatus}',
    GUARD,
  ],
  [
    'M24',
    '把派工塞回任务中心 ⇒ G24 转红',
    `${TC}/unifiedTask.ts`,
    "export type UnifiedSource = 'scheduled' | 'queue' | 'managed';",
    "export type UnifiedSource = 'scheduled' | 'queue' | 'managed' | 'dispatch';",
    GUARD,
  ],
];

/** 跑一个守卫测试文件，返回是否**红**（退出码非 0）。 */
function isRed(testFile) {
  try {
    execFileSync('npx', ['vitest', 'run', testFile, '--globals'], {
      cwd: WEB_ROOT,
      stdio: 'pipe',
      encoding: 'utf-8',
    });
    return false;
  } catch (error) {
    return error.status !== 0;
  }
}

function main() {
  const only = process.argv.slice(2);
  const list = only.length > 0 ? MUTATIONS.filter(([id]) => only.includes(id)) : MUTATIONS;

  // ⭐ 量具自检：未变异时判据必须说「不是红」
  console.log('── 量具自检（未变异）──');
  for (const file of [GUARD, UNIFIED]) {
    if (isRed(file)) {
      console.error(`❌ 量具自检失败：${file} 未变异就红了 ⇒ 判据不可信，中止`);
      process.exit(1);
    }
    console.log(`  ✅ ${file} 未变异 = 绿（判据可信）`);
  }

  let caught = 0;
  let missed = 0;
  for (const [id, desc, relPath, find, replace, testFile] of list) {
    const abs = join(WEB_ROOT, relPath);
    const backup = `${abs}.abab-backup`;
    const original = readFileSync(abs, 'utf-8');
    const occurrences = original.split(find).length - 1;
    if (occurrences !== 1) {
      console.error(`❌ ${id}: 锚点在 ${relPath} 里出现 ${occurrences} 次（必须恰好 1 次）`);
      missed += 1;
      continue;
    }
    copyFileSync(abs, backup);
    try {
      const mutated = original.replace(find, replace);
      writeFileSync(abs, mutated);
      // ⭐ 校验「真的改了」
      if (readFileSync(abs, 'utf-8') === original) {
        console.error(`❌ ${id}: 变异没生效（cmp 失败）`);
        missed += 1;
        continue;
      }
      const red = isRed(testFile);
      if (red) {
        caught += 1;
        console.log(`✅ ${id} 被抓（转红）：${desc}`);
      } else {
        missed += 1;
        console.log(`❌ ${id} **漏过**（仍绿）：${desc}`);
      }
    } finally {
      copyFileSync(backup, abs);
      unlinkSync(backup);
      // ⭐ 校验「真的还原了」
      if (readFileSync(abs, 'utf-8') !== original) {
        console.error(`❌ ${id}: 还原失败！${relPath} 与原始内容不一致`);
        process.exit(1);
      }
    }
  }

  console.log('── 汇总 ──');
  console.log(`  抓住：${caught} / ${list.length}`);
  console.log(`  漏过：${missed}`);
  process.exit(missed === 0 ? 0 : 1);
}

main();
