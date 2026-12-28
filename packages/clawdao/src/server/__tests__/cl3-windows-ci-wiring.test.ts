/**
 * src/server/__tests__/cl3-windows-ci-wiring.test.ts
 *
 * CL-3 收尾 —— **Windows CI 门禁的接线守卫**。
 *
 * ## 为什么需要它（不是「YAML 写了就算完」）
 *
 * CL-3 的 bug **只在 Windows 上复现**（`:` 是 NTFS 的 ADS 分隔符 ⇒ 会话文件创建不出来）。
 * 上一轮落地时只加了 macOS/Linux 能跑的测试 ⇒ **Windows 侧零观测路径**，
 * 于是「修好了」这句话一直没有被判据支撑过。
 *
 * 本文件守的是**那条观测路径真的接上了**，而不是「Windows 上逻辑是对的」
 * （后者只有真 runner 能证明）：
 *
 *   ✅ 能证明：工作流文件在、job 跑在 `windows-latest`、有超时、
 *      `bun test` 跑的是**显式清单**里的文件（不是 glob、不是全量）、
 *      清单里每个文件**真实存在**、`cl3-win-file-name.test.ts` **被点名**、
 *      端到端脚本被真的调用、退出码没被吞掉、
 *      端到端脚本里有**与平台无关**的判据（否则 mac 上变异也变不红 ⇒ 量具失明）。
 *   ❌ 不能证明：GitHub 真的会执行它、Windows 上真的绿。
 *      ——与本仓 `ciTestWiring.test.ts` 同源的「接线 ≠ 执行」边界。
 *
 * ## ⚠️ 读工作流必须**先剥注释**
 *
 * 本仓已踩过 3 次「守卫读源码不剥注释 ⇒ 恒绿、变异漏过」。本文件里
 * 「不许吞退出码」这条判据尤其危险：YAML 注释里就写着 `|| true` 三个字
 * （那是解释**为什么禁止**它）⇒ 不剥注释，判据会被自己的说明文字喂饱。
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** 仓库根：本文件在 `packages/clawdao/src/server/__tests__/` ⇒ 上溯 5 层。 */
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const PKG_ROOT = path.join(REPO_ROOT, 'packages/clawdao');
const WORKFLOW = path.join(REPO_ROOT, '.github/workflows/windows-test.yml');
const SUBSET_LIST = path.join(PKG_ROOT, 'scripts/ci/windows-test-subset.txt');
const SUBSET_RUNNER = path.join(PKG_ROOT, 'scripts/ci/run-windows-subset.ts');
const E2E_SCRIPT = path.join(PKG_ROOT, 'scripts/ci/cl3-e2e-session-file.ts');

/** 剥掉**整行** YAML 注释（`#` 必须出现在行首空白之后）。 */
function stripYamlComments(src: string): string {
  return src.replace(/^[ \t]*#.*$/gm, '');
}

/** 清单里的路径（相对 `packages/clawdao/`），已去注释与空行。 */
function subsetEntries(): string[] {
  return readFileSync(SUBSET_LIST, 'utf8')
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter((line) => line.length > 0);
}

describe('CL-3 Windows CI 门禁 —— 接线守卫', () => {
  test('① 防空抽：三个受检对象都真实存在（否则本组整体空转）', () => {
    expect(existsSync(WORKFLOW), `工作流不存在：${WORKFLOW}`).toBe(true);
    expect(existsSync(SUBSET_LIST), `子集清单不存在：${SUBSET_LIST}`).toBe(true);
    expect(existsSync(SUBSET_RUNNER), `子集执行器不存在：${SUBSET_RUNNER}`).toBe(true);
    expect(existsSync(E2E_SCRIPT), `端到端脚本不存在：${E2E_SCRIPT}`).toBe(true);
  });

  test('② 承重：清单非空、且**每一条都指向真实文件**', () => {
    const entries = subsetEntries();
    // 防空抽：一个空清单会让下面所有「存在性」断言恒真。
    expect(entries.length, '子集清单解析出 0 条 —— 格式坏了或判据认不出真实写法')
      .toBeGreaterThanOrEqual(10);

    const missing = entries.filter((rel) => !existsSync(path.join(PKG_ROOT, rel)));
    expect(
      missing,
      '清单里这些文件不存在 —— 要么改名/搬家后忘了同步清单（= Windows 上静默少跑），'
      + '要么是登记时写错了路径：\n' + missing.map((m) => `  · ${m}`).join('\n'),
    ).toEqual([]);

    // ⭐ 不许有重复条目（重复 = 同一文件跑两遍，且说明清单是手抄失控的）
    expect(new Set(entries).size, '清单里有重复条目').toBe(entries.length);
  });

  test('⭐⭐ 承重：`cl3-win-file-name.test.ts` 被**显式点名**（不是靠 glob 想当然）', () => {
    const entries = subsetEntries();
    const target = 'src/server/__tests__/cl3-win-file-name.test.ts';
    expect(entries, `子集清单里没有 ${target} —— 那这个 Windows job 就不覆盖 CL-3 本体`).toContain(target);

    // 防空抽之二：那个文件里**真的有**用例（否则「点名了但文件是空壳」也会绿）
    const src = readFileSync(path.join(PKG_ROOT, target), 'utf8');
    const cases = src.match(/^\s*test\(/gm) ?? [];
    expect(cases.length, `${target} 里只找到 ${cases.length} 条 test() —— 已被抽空？`).toBeGreaterThanOrEqual(10);
  });

  test('③ 清单覆盖用户点名的每一组（缺哪组就说明这条线在 Windows 上没被跑）', () => {
    const entries = subsetEntries().join('\n');
    const groups: { label: string; re: RegExp }[] = [
      { label: 'session-identity', re: /session-identity/ },
      { label: 'session-migrate', re: /session-migrate/ },
      { label: 'session-rotation', re: /session-rotation/ },
      { label: 'dispatch-*', re: /dispatch/ },
    ];
    for (const g of groups) {
      expect(g.re.test(entries), `子集清单里没有任何 ${g.label} 的测试文件`).toBe(true);
    }
    // dispatch 是派工链的受害路径 ⇒ 至少 5 个文件（只收 1 个等于没收）
    const dispatchFiles = subsetEntries().filter((e) => /dispatch/.test(e));
    expect(dispatchFiles.length, `dispatch 相关只有 ${dispatchFiles.length} 个文件`).toBeGreaterThanOrEqual(5);

    // ⚠️ `session-file` / `pi-runtime` **没有独立测试文件**（`pi-runtime.ts` 不能进隔离单测：
    //   它 → db.ts → node:sqlite）。它们的覆盖方式必须**写清楚**、并且真的存在：
    //   · session-file：cl3 用例直接 import 它（写盘入口 + 可诊断错误）；
    //   · pi-runtime：端到端脚本走的是它的 `getSessionFile()`（生产读取入口）。
    const cl3Src = readFileSync(path.join(PKG_ROOT, 'src/server/__tests__/cl3-win-file-name.test.ts'), 'utf8');
    expect(cl3Src, 'cl3 用例没有直接覆盖 session-file 的写盘入口').toContain("from '../session-file'");
    const e2eSrc = readFileSync(E2E_SCRIPT, 'utf8');
    expect(e2eSrc, '端到端脚本没有走 pi-runtime 的 getSessionFile（生产读取入口）').toMatch(/getSessionFile/);
  });

  test('④ 承重：job 真的跑在 `windows-latest` 上，且有超时（防挂死）', () => {
    const yml = stripYamlComments(readFileSync(WORKFLOW, 'utf8'));
    const runners = yml.match(/^\s*runs-on:.*$/gm) ?? [];
    expect(runners.length, '工作流里没有任何 runs-on（YAML 形状变了？）').toBeGreaterThan(0);
    for (const line of runners) {
      expect(
        line.trim(),
        `有 job 没跑在 Windows 上：${line.trim()} —— 那 CL-3 这一族 bug 又回到盲区`,
      ).toBe('runs-on: windows-latest');
    }
    expect(yml, '缺 timeout-minutes —— Windows runner 挂死会白烧 6 小时额度')
      .toMatch(/^\s*timeout-minutes:\s*\d+\s*$/m);
  });

  test('⭐⭐ 承重：`bun test` 跑的是**清单里的显式文件**，不是 glob、也不是全量', () => {
    const yml = stripYamlComments(readFileSync(WORKFLOW, 'utf8'));
    // 工作流把「读清单 + 校验 + 执行」交给**一个**脚本（本地与 CI 同一条命令）
    expect(yml, '工作流没有调子集执行器 scripts/ci/run-windows-subset.ts')
      .toMatch(/bun run scripts\/ci\/run-windows-subset\.ts/);

    // ⭐ 不许跑全量：`bun test src` 会把既有失败带进 Windows ⇒ job 恒红 ⇒ 门禁失效
    expect(yml, '工作流跑的是全量 `bun test src` —— 既有失败会让这个 job 恒红（= 没有门禁）')
      .not.toMatch(/bun test\s+src/);

    // ⭐ 也不许用通配（`bun test src/server/__tests__/*session*`）：
    //   新文件可能被连带、也可能被漏掉，而两种情况的日志长得一样。
    expect(yml, '工作流用了通配路径（应当逐文件读清单）').not.toMatch(/bun test[^\n]*\*/);

    // ⭐ 执行器必须是「读清单 → 校验存在 → 把文件逐个传给 bun test」：
    //   光有脚本而不读清单，等于把列表又抄了一份。
    const runner = readFileSync(SUBSET_RUNNER, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^[ \t]*\/\/.*$/gm, ' ');
    expect(runner, '子集执行器没有读 windows-test-subset.txt（清单不再是唯一真值）')
      .toContain('windows-test-subset.txt');
    expect(runner, '子集执行器没有校验「清单里的文件真实存在」').toContain('existsSync(');
    expect(runner, '子集执行器没有把文件列表传给 bun test').toMatch(/\['test', \.\.\.files\]/);
    expect(runner, '子集执行器吞掉了 bun test 的退出码（`r.status ?? 1` 之外的处理）')
      .toMatch(/process\.exit\(r\.status \?\? 1\)/);
    expect(runner, '子集执行器自己跑了全量 `bun test src`').not.toMatch(/'test',\s*'src'/);
  });

  test('⑤ 端到端用例真的被调用（派工 key → 落盘 → 读回）', () => {
    const yml = stripYamlComments(readFileSync(WORKFLOW, 'utf8'));
    expect(yml, '工作流没有调用端到端脚本').toMatch(/bun run scripts\/ci\/cl3-e2e-session-file\.ts/);
  });

  test('⭐⭐ 承重：退出码不许被吞（否则「跑过了」与「跑过了且全过」同形）', () => {
    const yml = stripYamlComments(readFileSync(WORKFLOW, 'utf8'));
    // 剥注释之后还不许出现——注释里写着这三个词是**解释为什么禁止**，不算违规。
    expect(yml, '工作流里有 `|| true` / `; exit 0` / `continue-on-error` —— 红起来也不会让 job 红')
      .not.toMatch(/\|\|\s*true|;\s*exit\s+0|continue-on-error/);
  });

  test('⭐⭐ 量具自证：端到端脚本必须含**与平台无关**的判据（否则 mac 上变异也变不红）', () => {
    const src = readFileSync(E2E_SCRIPT, 'utf8');
    // 剥注释再匹配（本仓纪律：读源码的守卫必须剥注释）
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ');
    // `assertFileNameWritableHere()` 只在 win32 抛 ⇒ 光靠它，macOS 上跑同一条命令
    // 「转义被回退」会**静默通过**。⇒ 脚本必须自己断言 win32 规则（fileNameProblems）。
    expect(code, '端到端脚本没有用 fileNameProblems 做平台无关的断言 —— macOS 上它永远不会因为回归而红')
      .toContain('fileNameProblems');
    expect(code, '端到端脚本没有真的建文件（ensureSessionFileWithId）')
      .toContain('ensureSessionFileWithId');
    expect(code, '端到端脚本失败时没有以非 0 退出（CI 不会红）')
      .toMatch(/process\.exit\(1\)/);
  });
});
