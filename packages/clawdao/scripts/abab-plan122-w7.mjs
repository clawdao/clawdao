#!/usr/bin/env node
/**
 * plan 122 W7 —— **ABAB 变异自证**脚本（v1.0.35）。
 *
 * 它回答一个问题：**守卫是不是真的有牙齿？**
 * 对每个「关键实现行」做一次**单点变异**（改成错的）⇒ 跑守卫 ⇒ 必须**转红**；
 * 还原 ⇒ 必须**全绿**。任何一个变异没被抓住，脚本退出码非 0。
 *
 * ## ⭐⭐ 为什么要跑在**沙箱副本**里（2026-11-15 实测教训）
 *
 * 第一版直接改真实工作区的源文件 ⇒ 变异窗口内**别人/别的 agent 跑同一个工作区的
 * 测试会读到被变异的实现**（Lead 那次复跑出现的「两次跑红条数不一样」正是这个）。
 * ⇒ 现在先把 `src/ migrations/ manifest.json …` 复制到临时目录（`node_modules`
 * 用符号链接），**变异只改副本** ⇒ 真实工作区在整个自证期间**一个字节都不变**。
 *
 * ## 判红口径（仓内踩过的坑）
 *
 * ⚠️ **不许**用 `grep -E "[0-9]+ fail"` —— 它会匹配 `0 fail`，
 * 于是「全绿」反而被判成「转红」（fix-42 那轮报告因此不可信）。
 * 本脚本的判红 = **退出码非 0** 且 **失败行数 > 0**（精确解析 `(fail)` 行），
 * 并额外做一次**量具自检**：没有变异时判据必须说「不是红」。
 *
 * 用法：node packages/clawdao/scripts/abab-plan122-w7.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_FILES = [
  'src/server/__tests__/managed-orchestrator.test.ts',
  'src/server/__tests__/managed-issue-config.test.ts',
  'src/server/__tests__/managed-issue-commands.test.ts',
  'src/server/__tests__/managed-issue-duration.test.ts',
  'src/server/__tests__/managed-issue-boot.test.ts',
];

/**
 * @typedef {{ id: string; file: string; find: string; replace: string; why: string }} Mutation
 * @type {Mutation[]}
 */
const MUTATIONS = [
  {
    id: 'M1 准入：去掉 polled_at 闸门（本地 enqueue 也执行）',
    file: 'src/server/managed-issues/store.ts',
    find: '        --    view=auto-managed。前端 enqueue 但服务端没下发的单**不会**被执行。\n        AND polled_at IS NOT NULL\n',
    replace: '        --    view=auto-managed。前端 enqueue 但服务端没下发的单**不会**被执行。\n',
    why: '准入只认服务端下发',
  },
  {
    id: 'M2 容量：普通档不再受紧急预留槽约束',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: 'return this.activeNormalRuns < this.normalCapacity();',
    replace: 'return true;',
    why: '池 B 两个闸门各自计数',
  },
  {
    id: 'M3 定序：urgent 不再优先',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: "  if (mode === URGENT) return 0;\n  if (mode === 'scheduled') return 2;\n  return 1;",
    replace: '  return 1;',
    why: 'urgent → normal → scheduled',
  },
  {
    id: 'M4 排期：notBefore 未到点也跑',
    file: 'src/server/managed-issues/store.ts',
    find: "        AND (not_before IS NULL OR not_before = '' OR not_before <= ?)\n",
    replace: '',
    why: '定时排期语义',
  },
  {
    id: 'M5 终态幂等：去掉本地 synced 短路',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: "    if (row.sync_state === 'synced') return;\n",
    replace: '',
    why: '终态只回传一次（重放结果不变）',
  },
  {
    id: 'M6 D1：单元 env 不再注入常驻配置',
    file: 'src/cli/daemon.ts',
    find: '    ...daemonRuntimeConfigEnv(runtimeConfig),',
    replace: '    ...{},',
    why: 'daemon 常驻时 issue runner/编排器能启动',
  },
  {
    id: 'M7 D2：workdir 被无视（永远用默认仓库）',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: "    return explicit || String(this.deps.defaultWorkdir || '').trim();",
    replace: "    return String(this.deps.defaultWorkdir || '').trim();",
    why: '承接单必须能改对仓库',
  },
  {
    id: 'M8 租约：拿到租约也当无租约（丢评论/request_close）',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: '        };\n        lease = true;',
    replace: '        };\n        lease = false;',
    why: '有租约走完整链路',
  },
  {
    id: 'M9 instanceId：每次启动都重新生成（重启就变）',
    file: 'src/server/issue-agent/instance.ts',
    find: '  const existing = readFileRaw();\n  if (existing) {',
    replace: '  const existing = null as ReturnType<typeof readFileRaw>;\n  if (existing) {',
    why: 'instanceId 持久化、重启不变',
  },
  {
    id: 'M10 耗时：duration 不按真实时间戳算',
    file: 'src/server/commands/scheduled-task.ts',
    find: '    optNum(args.durationSeconds) ?? secondsBetween(startedAt, finishedAt);',
    replace: '    optNum(args.durationSeconds) ?? null;',
    why: 'started_at === finished_at 的既有 bug',
  },
  {
    id: 'M11 G6：命令返回值里塞一个假设备令牌',
    file: 'src/server/commands/managed-issue.ts',
    find: '  return {\n    instanceId: identity?.instanceId ?? null,',
    replace: "  return {\n    deviceToken: 'cld_leaked_for_test',\n    instanceId: identity?.instanceId ?? null,",
    why: '凭据明文绝不进渲染进程',
  },
  {
    id: 'M13 404 判别：路由不存在被当成「不是给本机的单」（吃掉降级）',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: '  return err instanceof IssueAgentApiError && err.status === 404 && err.envelope;',
    replace: '  return err instanceof IssueAgentApiError && err.status === 404;',
    why: '区分端点未上线 vs 业务 404（server-core 要求）',
  },
  {
    id: 'M14 启动条件：默认变成「不配对不启动」（跨端闭环默认体验丢失）',
    file: 'src/server/managed-issues/boot.ts',
    find: "  if (managedOrchestratorEnabledSetting() === false) {",
    replace: "  if (managedOrchestratorEnabledSetting() !== true) {",
    why: '已配对且未配置 ⇒ 自动启动（默认体验）',
  },
  {
    id: 'M15 凭据失效：401 不停止循环（每 3s 打一次服务端）',
    file: 'src/server/managed-issues/orchestrator.ts',
    find: '      if (isAuthFailure(err)) {',
    replace: '      if (false && isAuthFailure(err)) {',
    why: '401/403 停止循环、等重新配对（server-core 语义）',
  },
  {
    id: 'M12 端点形状：/lease 写成 /claim',
    file: 'src/server/issue-agent/client.ts',
    find: '      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/lease`,',
    replace: '      `/api/v1/agent/issues/${encodeURIComponent(publicNo)}/claim`,',
    why: '与服务端 W1 冻结契约的接缝',
  },
];

/**
 * 建一个**只读副本沙箱**：`src / migrations / manifest.json / package.json / tsconfig.json`
 * 复制过去，`node_modules` 用符号链接 ⇒ 变异只影响副本，真实工作区零改动。
 * @returns 沙箱包根
 */
function prepareSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-abab-w7-'));
  for (const entry of [ 'src', 'migrations' ]) {
    cpSync(join(PKG, entry), join(dir, entry), { recursive: true });
  }
  for (const entry of [ 'manifest.json', 'package.json', 'tsconfig.json' ]) {
    cpSync(join(PKG, entry), join(dir, entry));
  }
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  symlinkSync(join(PKG, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return dir;
}

/** 跑一次守卫；返回 { red, exitCode, failing, output }。`cwd` = 沙箱包根。 */
function runGuards(cwd) {
  const result = spawnSync('bun', [ 'test', ...TEST_FILES ], {
    cwd,
    encoding: 'utf-8',
    timeout: 300_000,
  });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  // 精确数 `(fail)` 行（不是 `grep -E "[0-9]+ fail"` —— 那个会匹配 "0 fail"）。
  const failing = (output.match(/^\(fail\)/gm) || []).length;
  const red = result.status !== 0 && failing > 0;
  return { red, exitCode: result.status, failing, output };
}

function main() {
  let failures = 0;
  const sandbox = prepareSandbox();
  console.log(`📦 沙箱：${sandbox}（真实工作区不会被改动）\n`);

  try {
    // ── 量具自检：没有变异时必须「不是红」（防止判据本身恒红）。
    const baseline = runGuards(sandbox);
    if (baseline.red) {
      console.error('❌ 量具自检失败：基线就是红的 ⇒ 先修基线再谈变异自证。');
      console.error(baseline.output.split('\n').slice(-20).join('\n'));
      return 1;
    }
    console.log(`✅ 基线：exit=${baseline.exitCode} failing=${baseline.failing}（判据说「不是红」）\n`);

    for (const mutation of MUTATIONS) {
      const file = join(sandbox, mutation.file);
      const original = readFileSync(file, 'utf-8');
      const occurrences = original.split(mutation.find).length - 1;
      if (occurrences !== 1) {
        console.error(`❌ ${mutation.id}：锚点在文件里出现 ${occurrences} 次（要求恰好 1 次）⇒ 变异不可执行`);
        failures += 1;
        continue;
      }
      writeFileSync(file, original.replace(mutation.find, mutation.replace), 'utf-8');
      let result;
      try {
        result = runGuards(sandbox);
      } finally {
        writeFileSync(file, original, 'utf-8');
      }
      // cmp：确认真的改过、也真的还原了
      if (readFileSync(file, 'utf-8') !== original) {
        console.error(`❌ ${mutation.id}：还原失败（文件内容与原文不一致）`);
        failures += 1;
        continue;
      }
      if (!result.red) {
        failures += 1;
        console.error(
          `❌ ${mutation.id}\n   变异**没被抓住**（exit=${result.exitCode} failing=${result.failing}）` +
          `\n   防线意图：${mutation.why}`,
        );
      } else {
        console.log(`✅ ${mutation.id} —— 抓住（exit=${result.exitCode} failing=${result.failing}）`);
      }
    }

    // ── ABAB 的第二个 A：全部还原后必须重新全绿。
    const restored = runGuards(sandbox);
    if (restored.red) {
      console.error('❌ 还原后基线仍是红的 ⇒ 变异脚本把沙箱改坏了');
      console.error(restored.output.split('\n').slice(-20).join('\n'));
      return 1;
    }
    console.log(`\n✅ 还原后基线：exit=${restored.exitCode} failing=${restored.failing}`);

    if (failures > 0) {
      console.error(`\n❌ ABAB 未通过：${failures} 条变异没有被守卫抓住`);
      return 1;
    }
    console.log(`\n✅ ABAB 全过：${MUTATIONS.length} 条变异全部被抓住，还原后全绿`);
    return 0;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

process.exit(main());
