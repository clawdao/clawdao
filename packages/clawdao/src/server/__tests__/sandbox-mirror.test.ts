/**
 * 沙箱镜像**换源**的守卫（2026-10-22）。
 *
 * ⭐ 背景：CN 网络下 Debian 官方源实测 **8.5 kB/s**（8.7MB 的 Packages 索引
 *   下了 1278 秒）⇒ 沙箱镜像构建要 20+ 分钟且极易断链。
 *   同一台机器实测 `mirrors.aliyun.com` = **10.8 MB/s**（快约 1200 倍）
 *   ⇒ 换源是**必需**能力，不是锦上添花。
 *
 * ⭐⭐ 这个守卫守的**不只是**「换源这个功能在」：
 *   实施期真踩了三个**静默或隐蔽**的坑，每一个都单独能毁掉换源：
 *   ① TS **模板字面量**里写反引号 ⇒ 字符串提前截断 ⇒ 整个模块语法错误；
 *   ② TS **模板字面量**里写 `${DEBIAN_MIRROR}` ⇒ 被 TS 当成插值吃掉
 *      ⇒ Dockerfile 里拿不到 shell 变量；
 *   ③ 模板字面量里写 `\.` ⇒ 转义被吃掉 ⇒ 正则从「转义点」退化成「任意字符」。
 *   ⇒ 这三条都是「**看起来写了、其实没生效**」⇒ 守卫必须逐条断言。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_SANDBOX_CONFIG,
  SANDBOX_DOCKERFILE,
  buildSandboxImageBuildArgs,
} from '../sandbox/config';

const SRC_ROOT = join(import.meta.dir, '..', '..');

/** 一条 `sed s` 规则（从 Dockerfile 里解析出来的）。 */
interface SedRule {
  /** 分隔符。 */
  delim: string;
  /** 模式。 */
  pattern: string;
  /** 替换串（仍含 `${DEBIAN_MIRROR}` 占位符）。 */
  replacement: string;
  /** 标志（如 `g`）。 */
  flags: string;
  /** 原始表达式文本（用于「分隔符出现次数」这类检查）。 */
  raw: string;
}

/**
 * 从 Dockerfile 里解析出所有 `sed -e "s<delim>…"` 规则。
 *
 * ⭐ **为什么要解析**而不是 `toContain` 字符串：
 *   2026-10-22 真踩过 —— 分隔符用 `|` 而模式里有 `(deb|security)`
 *   ⇒ sed 报 `unknown option to 's'` ⇒ **整条 sed 失败**
 *   ⇒ 换源静默不生效（URIs 仍是官方源，apt 照样跑 ⇒ 看起来「构建成功」）。
 *   ⇒ 只检查「字符串在不在」抓不到它，必须**把规则拿出来单独验**。
 */
function parseSedRules(dockerfile: string): SedRule[] {
  const rules: SedRule[] = [];
  for (const line of dockerfile.split('\n')) {
    const m = line.match(/-e\s+"(s[^"]*)"/);
    if (!m) continue;
    const raw = m[1];
    const delim = raw[1];
    const rest = raw.slice(2);
    const parts: string[] = [];
    let cur = '';
    for (const ch of rest) {
      if (ch === delim) {
        parts.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    parts.push(cur);
    if (parts.length < 3) continue;
    rules.push({
      delim,
      pattern: parts[0],
      replacement: parts[1],
      flags: parts[2],
      raw,
    });
  }
  return rules;
}

/**
 * 用解析出来的规则模拟 sed 替换（EREs 与 JS 正则在这些构造上等价）。
 *
 * ⭐ 规则**按出现顺序**应用（sed 的 `-e` 就是这个语义）⇒
 *   顺序错了（比如先替换短的）会在样本上直接暴露。
 */
function applySedRules(src: string, rules: SedRule[], mirror: string): string {
  let out = src;
  for (const r of rules) {
    out = out.replace(
      new RegExp(r.pattern, r.flags.includes('g') ? 'g' : ''),
      r.replacement.replace(/\$\{DEBIAN_MIRROR\}/g, mirror),
    );
  }
  return out;
}

/** debian:bookworm-slim 里 `/etc/apt/sources.list.d/debian.sources` 的**真实内容**。 */
const REAL_DEBIAN_SOURCES = `Types: deb
# http://snapshot.debian.org/archive/debian/20261020T213255Z
URIs: http://deb.debian.org/debian
Suites: bookworm bookworm-updates
Components: main
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg

Types: deb
# http://snapshot.debian.org/archive/debian-security/20261020T213255Z
URIs: http://deb.debian.org/debian-security
Suites: bookworm-security
Components: main
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg
`;

describe('沙箱镜像换源 —— Dockerfile 侧', () => {
  test('① 默认走官方源（换源是**可选**的，其它环境行为不变）', () => {
    expect(SANDBOX_DOCKERFILE).toContain('ARG DEBIAN_MIRROR=""');
  });
  test('② ⭐ Dockerfile 里 ${DEBIAN_MIRROR} 必须是**字面量**（没被 TS 插值吃掉）', () => {
    // 实施期真踩：这段在 TS 模板字面量里，写成 ${DEBIAN_MIRROR} 会被 TS
    // 当成自己的插值 ⇒ Dockerfile 里拿不到 shell 变量 ⇒ 换源静默失效。
    expect(SANDBOX_DOCKERFILE).toContain('${DEBIAN_MIRROR}');
    // 而且不能是「TS 插值后残留」——那会长成 `undefined` 字面量。
    expect(SANDBOX_DOCKERFILE).not.toContain('undefined');
  });

  test('③ ⭐ ARG 必须声明在 FROM **之后**（否则是 global ARG，stage 内取不到）', () => {
    const lines = SANDBOX_DOCKERFILE.split('\n');
    const fromIdx = lines.findIndex((l) => l.startsWith('FROM '));
    const argIdx = lines.findIndex((l) => l.startsWith('ARG DEBIAN_MIRROR'));
    expect(fromIdx).toBeGreaterThanOrEqual(0);
    expect(argIdx).toBeGreaterThan(fromIdx);
  });

  test('④ 换源改的是 deb822 文件（bookworm 用 deb822，不是老式 sources.list）', () => {
    expect(SANDBOX_DOCKERFILE).toContain('/etc/apt/sources.list.d/debian.sources');
  });

  test('⑤ ⭐ 两条替换规则按特异度排序：debian-security 必须在 debian **之前**', () => {
    // 顺序反了的话，后者会先把 `debian-security` 的前缀吃掉
    // ⇒ security 仓库会变成 `.../debian-security` 但 security 规则失配。
    const rules = parseSedRules(SANDBOX_DOCKERFILE);
    const secIdx = rules.findIndex((r) => r.pattern.includes('debian-security'));
    const plainIdx = rules.findIndex(
      (r) => r.pattern.includes('debian') && !r.pattern.includes('debian-security'),
    );
    expect(secIdx).toBeGreaterThanOrEqual(0);
    expect(plainIdx).toBeGreaterThanOrEqual(0);
    expect(secIdx).toBeLessThan(plainIdx);
  });

  test('⑥ ⭐ 正则用 [.] 而不是 \\.（模板字面量会把 \\. 吃成 . ⇒ 转义点退化成任意字符）', () => {
    expect(SANDBOX_DOCKERFILE).toContain('[.]debian[.]org');
    // 裸的 `\.` 在模板字面量里会被吃掉 ⇒ 绝不能出现
    expect(SANDBOX_DOCKERFILE).not.toContain('\\.debian');
  });

  test('⑦ Dockerfile 整体没被模板字面量截断（反引号/插值事故会留下半截）', () => {
    expect(SANDBOX_DOCKERFILE).toContain('ENTRYPOINT ["/usr/bin/tini", "--"]');
    expect(SANDBOX_DOCKERFILE).toContain('CMD ["sleep", "infinity"]');
  });

  test('⑧ ⭐ 装包前必须**断言索引真的拉下来了**（apt-get update 失败仍返回 0）', () => {
    // ⭐ 2026-10-22 实测：apt-get update 在索引**全失败**时仍返回 0（只打 W）
    //   ⇒ 少了这个断言，镜像会「构建成功」但一个包都没装上
    //   ⇒ 报错出现在 install 那一步（「Unable to locate package」）
    //   ⇒ 离根因（换源/网络）很远 ⇒ 极难定位。
    expect(SANDBOX_DOCKERFILE).toContain('grep -q Packages');
    expect(SANDBOX_DOCKERFILE).toContain('exit 1');
    // 且断言必须在 install **之前**。
    // ⚠️ 必须用 `apt-get install -y` 而不是 `apt-get install`：
    //   Dockerfile 的**注释里**也出现了「apt-get install 报 Unable to locate package」
    //   ⇒ 用 `indexOf('apt-get install')` 会命中**注释**（位置更靠前）
    //   ⇒ 断言会拿注释位置和真命令位置比 ⇒ 恒假（这正是 2026-10-22 实测踩到的：
    //   守卫自己写错 ⇒ 自己转红 ⇒ 差点被当成"守卫有效"）。
    const assertIdx = SANDBOX_DOCKERFILE.indexOf('grep -q Packages');
    const installIdx = SANDBOX_DOCKERFILE.indexOf('apt-get install -y');
    expect(assertIdx).toBeGreaterThanOrEqual(0);
    expect(installIdx).toBeGreaterThan(assertIdx);
  });
});

describe('沙箱镜像换源 —— ⭐⭐ sed 规则本身（2026-10-22 真踩过的坑）', () => {
  const rules = parseSedRules(SANDBOX_DOCKERFILE);

  test('① 至少解析出 2 条替换规则（守卫不能是空判据）', () => {
    expect(rules.length).toBeGreaterThanOrEqual(2);
  });

  test('② ⭐ 分隔符在整条表达式里**恰好出现 3 次**（模式/替换/结尾各一次）', () => {
    // ⭐⭐ 2026-10-22 真踩：分隔符用了竖线，而模式里有 (deb|security)
    //   ⇒ sed 报 "unknown option to s" ⇒ 整条 sed 失败 ⇒
    //   **换源静默不生效**（URIs 仍是官方源，apt 照样跑 ⇒ 看起来"构建成功"）。
    //   ⇒ 这条断言把「分隔符与模式冲突」这类事故挡住。
    for (const r of rules) {
      const count = r.raw.split(r.delim).length - 1;
      expect(count).toBe(3);
    }
  });

  test('③ ⭐ 对**真实** debian.sources 内容替换后，两条 URIs 都正确', () => {
    // ⭐ 用真实样本（从 debian:bookworm-slim 里抄出来的原文）⇒
    //   规则写错（模式不匹配 / 顺序反了 / 分隔符冲突）**立刻**暴露。
    const out = applySedRules(
      REAL_DEBIAN_SOURCES,
      rules,
      'https://mirrors.aliyun.com',
    );
    expect(out).toContain('URIs: https://mirrors.aliyun.com/debian\n');
    expect(out).toContain('URIs: https://mirrors.aliyun.com/debian-security\n');
    // 官方源必须一个都不剩
    expect(out).not.toContain('deb.debian.org');
  });

  test('④ 替换串里的镜像源占位符是 ${DEBIAN_MIRROR}（不是 undefined / 拼错的变量名）', () => {
    for (const r of rules) {
      expect(r.replacement).toContain('${DEBIAN_MIRROR}');
    }
  });
});

/**
 * 从**源码文本**里切出某个模板字面量的原文，并判断它有没有被提前截断。
 *
 * ⭐ 做成纯函数（吃源码文本、吐结果）⇒ 可以喂**合成的坏源码**来自证
 *   （守卫自己得先证明它能抓到那种坏）。
 */
export function extractTemplateLiteral(
  src: string,
  decl: string,
): { body: string; closedCleanly: boolean } {
  const marker = `${decl} = \``;
  const start = src.indexOf(marker);
  if (start < 0) return { body: '', closedCleanly: false };
  const open = start + marker.length;
  let i = open;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '`') {
      const after = src.slice(i + 1);
      return { body: src.slice(open, i), closedCleanly: /^\s*;/.test(after) };
    }
    i += 1;
  }
  return { body: src.slice(open), closedCleanly: false };
}

describe('沙箱镜像换源 —— ⭐⭐ 模板字面量的源码级纪律（TS 解析前就能抓）', () => {
  /** config.ts 的**源码文本**（不 import ⇒ 语法错了也能扫）。 */
  const CONFIG_SRC = readFileSync(
    join(SRC_ROOT, 'server', 'sandbox', 'config.ts'),
    'utf-8',
  );

  test('① ⭐ 检测器**自证**：喂一段带反引号的坏源码，必须判成「被截断」', () => {
    // ⭐ 守卫自己得先证明它能抓到那种坏 ——
    //   否则「守卫是空判据 / 判据写错了」会伪装成绿灯。
    const broken = [
      'export const X = `# 注释里有个反引号 ` 坏了',
      '# 后面还有内容',
      'END',
      '`;',
    ].join('\n');
    const lit = extractTemplateLiteral(broken, 'export const X');
    expect(lit.closedCleanly).toBe(false);
    // 而正常源码必须判成「完好」
    const ok = extractTemplateLiteral('export const X = `# ok\n`;', 'export const X');
    expect(ok.closedCleanly).toBe(true);
  });

  test('② 模板字面量没被提前截断（闭引号后面必须紧跟分号）', () => {
    // ⭐ 2026-10-22 踩了**三次**：在 Dockerfile 注释里写反引号
    //   ⇒ 模板字面量提前结束 ⇒ 整个模块语法错误
    //   （第三次还是在"解释这个坑"的注释里写的 ⇒ 靠小心没用）。
    //   ⇒ 这条在**源码文本**上查 ⇒ 连语法错误都提前抓得到。
    const lit = extractTemplateLiteral(CONFIG_SRC, 'export const SANDBOX_DOCKERFILE');
    expect(lit.closedCleanly).toBe(true);
  });

  test('③ 模板字面量里没有**裸的** ${...}（会被 TS 当成插值吃掉）', () => {
    const lit = extractTemplateLiteral(CONFIG_SRC, 'export const SANDBOX_DOCKERFILE');
    // 把「已转义」的 \${ 先去掉，剩下的若还有 ${ ⇒ 就是裸的
    const rest = lit.body.replace(/\\\$\{/g, '');
    expect(rest).not.toContain('${');
  });

  test('④ 模板字面量里没有裸的 \\.（会被吃成 . ⇒ 转义点退化成任意字符）', () => {
    const lit = extractTemplateLiteral(CONFIG_SRC, 'export const SANDBOX_DOCKERFILE');
    // 已转义的 \\. 是合法的；裸的 \. 会被模板字面量吃掉
    const rest = lit.body.replace(/\\\\\./g, '');
    expect(rest).not.toContain('\\.');
  });

  test('⑤ 模板字面量里没有反引号（提前截断的元凶）', () => {
    // 渲染后的 Dockerfile 里出现反引号 ⇒ 说明字面量被提前截断了。
    expect(SANDBOX_DOCKERFILE).not.toContain('`');
  });
});

describe('沙箱镜像换源 —— argv 构造侧（纯函数，不执行 docker）', () => {
  test('① 没设镜像源 ⇒ 不加 --build-arg（走官方源）', () => {
    const args = buildSandboxImageBuildArgs(
      DEFAULT_SANDBOX_CONFIG,
      '/tmp/ctx',
      {} as NodeJS.ProcessEnv,
    );
    expect(args).not.toContain('--build-arg');
    expect(args).toEqual(['build', '-t', DEFAULT_SANDBOX_CONFIG.image, '/tmp/ctx']);
  });

  test('② 设了镜像源 ⇒ 恰好一个 --build-arg，且值正确', () => {
    const args = buildSandboxImageBuildArgs(DEFAULT_SANDBOX_CONFIG, '/tmp/ctx', {
      CLAWDAO_SANDBOX_DEBIAN_MIRROR: 'https://mirrors.aliyun.com',
    } as NodeJS.ProcessEnv);
    const idx = args.indexOf('--build-arg');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(args.filter((a) => a === '--build-arg')).toHaveLength(1);
    expect(args[idx + 1]).toBe('DEBIAN_MIRROR=https://mirrors.aliyun.com');
  });

  test('③ ⭐ 构建上下文目录必须在**最后**（docker build 的 flag 要排在目录之前）', () => {
    const args = buildSandboxImageBuildArgs(DEFAULT_SANDBOX_CONFIG, '/tmp/ctx', {
      CLAWDAO_SANDBOX_DEBIAN_MIRROR: 'https://mirrors.aliyun.com',
    } as NodeJS.ProcessEnv);
    expect(args[args.length - 1]).toBe('/tmp/ctx');
    const argIdx = args.indexOf('--build-arg');
    expect(argIdx).toBeLessThan(args.length - 1);
  });

  test('④ 空白镜像源视为没设（别把空串传成 --build-arg DEBIAN_MIRROR=）', () => {
    const args = buildSandboxImageBuildArgs(DEFAULT_SANDBOX_CONFIG, '/tmp/ctx', {
      CLAWDAO_SANDBOX_DEBIAN_MIRROR: '   ',
    } as NodeJS.ProcessEnv);
    expect(args).not.toContain('--build-arg');
  });
});

describe('沙箱镜像换源 —— 两处调用点不会漂移', () => {
  const CALL_SITES = [
    // ⭐ CLI（本地构建，无 HTTP 超时层）
    join(SRC_ROOT, 'cli', 'commands', 'misc.ts'),
    // ⭐ 网关侧（/api/sandbox/image/build）
    join(SRC_ROOT, 'server', 'routes', 'sandbox.ts'),
  ];

  /**
   * ⭐⭐⭐ 判据：**找代码形状，不找概念词**。
   *
   * ⭐ 2026-10-22 实测踩到的**真事故**（连累了整个测试套件）：
   *   第一版判据是「文件里不含 `--build-arg`」⇒ 为了不被**注释**里的
   *   `--build-arg` 误报 ⇒ 我手写了一个「剥注释」状态机。
   *   ⭐⭐ 而那个状态机**自己漏了一个状态的兜底推进**
   *   （`sq`/`dq` 态里遇到非闭合引号的字符时 **i 不前进** ⇒ 死循环）
   *   ⇒ **它没抓住任何东西，却把 99 个测试文件的套件挂死**
   *   ⇒ 排查花了三轮（先怀疑是「多了一个文件」、再怀疑是「docker 容器没清」、
   *   最后才二分出「是哪个 describe 块」⇒ 再二分出「是 `sq` 态漏了兜底」）。
   *
   * ⭐⇒ **正解不是补那一行**（补了只是把风险藏起来），而是**把需求消掉**：
   *   判据改成**代码形状** —— `push('--build-arg', ` 后面跟着**模板串**。
   *   ⇒ 手写实现几乎必然是这个形状（`args.push('--build-arg', \`…\`)`）⇒ 命中；
   *   ⇒ 注释里**泛泛提到** flag（`--build-arg` / `args.push('--build-arg')`）
   *     **不会**命中 ⇒ **零状态机、零误报、零死循环**。
   *
   * ⭐ 另：判据**自己**必须先自证（见 ③）⇒ 否则「判据是空判据 / 判据写错了」
   *   会伪装成绿灯。
   */
  const HAND_WRITTEN_FLAG = "push('--build-arg', `";

  test('① 两个调用点都调**同一个**纯函数', () => {
    for (const f of CALL_SITES) {
      const code = readFileSync(f, 'utf-8');
      expect(code).toContain('buildSandboxImageBuildArgs');
    }
  });

  test('② ⭐ 两个调用点都**不**再手写 --build-arg（防「两份实现漂移」）', () => {
    for (const f of CALL_SITES) {
      const code = readFileSync(f, 'utf-8');
      expect(code).not.toContain(HAND_WRITTEN_FLAG);
    }
  });

  test('③ ⭐ 判据**自证**：故意手写一个就必然被抓；注释里泛泛提到则不抓', () => {
    // ⭐ 守卫自己得先证明它能抓到那种坏 ——
    //   否则「判据写错了 / 判据是空判据」会伪装成绿灯。
    const bad = "if (mirror) args.push('--build-arg', `DEBIAN_MIRROR=${mirror}`);";
    expect(bad).toContain(HAND_WRITTEN_FLAG);
    // 而**注释里**泛泛提到 flag 不该被抓（这正是「不剥注释也能用」的前提）
    const onlyComment = "// 这里以前写过 args.push('--build-arg')，现在改用纯函数了";
    expect(onlyComment).toContain('--build-arg');
    expect(onlyComment).not.toContain(HAND_WRITTEN_FLAG);
  });
});
