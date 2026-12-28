/**
 * 「本地端点」契约的**形态守卫** —— v1.0.34。
 *
 * ── 为什么需要形态守卫（而不是只靠单测）───────────────────────────────────
 *
 * 这个修复有**三处**最容易悄悄漂移的地方，而单测**看不见**它们
 * （单测只测函数行为，不测「谁在调用」「代码写在几个地方」）：
 *
 *   ① **标记被手写**：某个新调用点直接写 `localEndpoint: true`，
 *      而不经过 `withLocalEndpoint` ⇒ 判据的「唯一注入点」失效。
 *   ② **STT 本地 URL 解析又长出副本**：修复前读规则有 **3 份**、
 *      写规则有 **2 份** ⇒ 规则各自漂移过一次 ⇒ CEO 语音指向没人监听的端口。
 *   ③ **新增代理调用点忘了标记**：本地模型调用漏标 ⇒ 又一次
 *      `URL_NOT_ALLOWED: host-denylisted`。
 *
 * ⚠️ **读源码的守卫必须先剥注释**（本仓 Δ155 / Δ164 / fix-39 三次踩坑）：
 *   注释里写着 `localEndpoint: true`、`http://127.0.0.1:10095` 的**说明文字**
 *   会被当成代码读出来 ⇒ 守卫恒绿、变异直接漏过。
 *   ⇒ 统一用 `test-utils/stripSourceComments`（状态机实现，仓内唯一一份）。
 */
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { listSourceFiles } from '../test-utils/sourceFiles';
import { stripSourceComments } from '../test-utils/stripSourceComments';

const SRC_ROOT = join(__dirname, '..');
const INJECTOR = join(SRC_ROOT, 'services', 'http', 'localEndpoint.ts');

/** 读文件并剥掉注释（行数不变）。 */
function readStripped(file: string): string {
  return stripSourceComments(readFileSync(file, 'utf-8'));
}

/**
 * 相对路径（用于报错信息）。
 *
 * ⭐ **必须归一到 POSIX**（`path.sep` → '/'）—— 否则 Windows 上派生出来的是
 *   `src\a.ts`，而断言字面量是 `src/a.ts` ⇒ `toContain` 恒不命中 ⇒
 *   守卫自己变成恒假（仓内 `testPortabilityHazards.test.ts` 规则 C 守这条）。
 */
function rel(file: string): string {
  return relative(SRC_ROOT, file).split(sep).join('/');
}

describe('G1 —— 「localEndpoint」标记只有**一个**注入点', () => {
  it('G1a ⭐ 生产代码里**不许**出现手写的 `localEndpoint: true`（只能来自注入器）', () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      if (file === INJECTOR) continue;
      const src = readStripped(file);
      if (/localEndpoint\s*:\s*true/.test(src)) offenders.push(rel(file));
    }
    expect(offenders).toEqual([]);
  });

  it('G1b ⭐ 量具自证：注入器**确实存在**且真的产出这个标记', () => {
    // ⭐ 「扫描面坏了」必须**先**报出来，而不是让「全都通过」冒充「守住了」。
    const src = readStripped(INJECTOR);
    expect(src).toContain('withLocalEndpoint');
    expect(src).toContain('LOCAL_ENDPOINT_FIELD');
    // 注入器自己用**计算键**写 true ⇒ 所以上面 G1a 的正则抓不到它 ⇒ 形态对。
    expect(/localEndpoint\s*:\s*true/.test(src)).toBe(false);
  });
});

describe('G2 —— 每个代理调用点都**显式归类**', () => {
  /**
   * ⭐ 两类，**互斥**：
   *
   * ① **本地端点类**（必须走注入器）：目标 URL 是**本机**的
   *    —— 本地模型（FunASR / CosyVoice / MuseTalk）、本地项目、
   *    本地 LLM（Ollama / llama.cpp）、dev 模式下的 DDN Hub。
   *    ⇒ 走注入器 ⇒ loopback 被放行（**且只有 loopback**）。
   *
   * ② **任意 URL 类**（必须**不**走注入器）：目标 URL 来自**用户 / agent**
   *    —— 知识库抓网页、素材库下载。
   *    ⇒ 保持 SSRF 严格：loopback / 私网 / 云元数据一律拒。
   *
   * ⭐⭐ **为什么要显式归类**（而不是「一律都走注入器」）：
   *   「一律都走」= 把 SSRF 门对**用户给的 URL** 也开了 ⇒ 抓网页能打到
   *   本机服务 ⇒ **正好抵消了 plan 056 的防护**。
   *   ⇒ 新增代理调用点时**必须**做这个决定 ⇒ 忘了归类 ⇒ 守卫变红。
   */
  const MUST_USE_INJECTOR = [
    join('services', 'stt.ts'), // 本地 FunASR
    join('services', 'asrExecutor.ts'), // 本地 ASR
    join('services', 'cosyvoice.ts'), // 本地 TTS
    join('services', 'talkingHead.ts'), // 本地视频模型 / 云端视频 API
    join('services', 'modelRunner.ts'), // 本地模型
    join('services', 'aigc.ts'), // 本地模型
    join('services', 'llm', 'tauriFetch.ts'), // LLM（含本地推理）
    join('services', 'project', 'protocol.ts'), // 本地项目 HTTP 协议
    join('services', 'livestudio', 'livestudioClient.ts'), // live-studio（外部应用，默认 127.0.0.1:18794）
    // ⭐⭐⭐ v1.0.34 / plan 119 —— **账号服务的代理出口收敛成一处**。
    //   原来有**四份**逐字相同的 proxyFetch 副本（`accountBridge` /
    //   `officialSiteBridge` / `issueClient` / `ideasApi`）⇒ 改一处忘三处 ⇒
    //   新写的调用点（余额 / 用量 / 模型目录）又用了裸 fetch ⇒
    //   2026-11-13 在真机上被 CORS 打脸（见 `noRawAccountFetch.test.ts`）。
    //   ⇒ 现在**只有** `services/http/accountFetch.ts` 调代理。
    join('services', 'http', 'accountFetch.ts'), // 账号服务（base URL 在 dev 模式下可能指向本机）
    // ⭐⭐⭐ v1.0.34 / plan 119 —— `telemetry/crashReporter.ts` **从这份清单里移除**：
    //   它原来自己调代理（公网 limschain.com）⇒ 现在改走账号服务的**唯一出口**
    //   （`services/http/accountFetch.ts`）⇒ 传输语义不再有第二份。
  ];

  const MUST_NOT_USE_INJECTOR = [
    // ⚠️ 2026-12-07 / plan 167 W0-4：`services/knowledgeBase/webCrawler.ts` 已随既有 KB UI
    //    死代码簇删除（它只被不可达的 `KnowledgeBaseImport` / `KnowledgeBaseCreator` 用）。
    //    本表由 G2d「量具自证」守着 —— 留着过期条目会红，故一并摘掉。
    join('services', 'mediaAssetLibrary.ts'), // 下载**用户给的**素材
  ];

  /**
   * ⭐ 只守 **sidecar 代理族**（`proxy_http_request` / `proxy_http_request_binary`）。
   *   `proxy_http_request_stream` 是 **Rust 原生**命令（没有 SSRF 门、web 形态是 503）
   *   ⇒ 「本地端点标记」对它没有语义 ⇒ 不纳入本契约。
   */
  const PROXY_CMD_RE = /invoke\s*(?:<[^>]*>)?\s*\(\s*'(proxy_http_request(?:_binary)?)'/g;

  interface ProxyCallSite {
    /** 相对 `SRC_ROOT` 的 POSIX 路径。 */
    file: string;
    /** 文件内 1-based 行号（报错时定位用）。 */
    line: number;
    /** 这次调用的实参文本里有没有把请求体包进唯一注入点。 */
    usesInjector: boolean;
  }

  /**
   * ⭐⭐ 逐**调用点**扫描（**不是**逐文件）。
   *
   * 旧判据是文件级 `/withLocalEndpoint/.test(src)` —— 一个文件里只要**任意一处**
   * 包了注入器就算过 ⇒ 同一个文件的第二处漏标**照样全绿**。
   * 实测：删掉 `services/issues/issueClient.ts` 两处里的一处，10 条测试仍全过
   * ⇒ 守卫的「量具」比它声称守的东西粗一档。
   *
   * ⇒ 现在取出**每次调用**的实参文本（括号配对、跳过字符串里的括号），
   *   逐个判是否含 `withLocalEndpoint(`。
   */
  function proxyCallSites(): ProxyCallSite[] {
    const out: ProxyCallSite[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const src = readStripped(file);
      PROXY_CMD_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = PROXY_CMD_RE.exec(src)) !== null) {
        const open = src.indexOf('(', m.index);
        if (open < 0) continue;
        // 括号配对（跳过字符串 / 模板串里的括号）⇒ 截出这次调用的实参文本。
        let depth = 0;
        let inStr = false;
        let end = -1;
        for (let i = open; i < src.length; i++) {
          const ch = src[i];
          if (inStr) {
            if (ch === '\\') i++;
            else if (ch === "'" || ch === '"' || ch === '`') inStr = false;
            continue;
          }
          if (ch === "'" || ch === '"' || ch === '`') {
            inStr = true;
            continue;
          }
          if (ch === '(') depth++;
          else if (ch === ')') {
            depth--;
            if (depth === 0) {
              end = i;
              break;
            }
          }
        }
        if (end < 0) continue;
        const argsText = src.slice(open + 1, end);
        out.push({
          file: rel(file),
          line: src.slice(0, m.index).split('\n').length,
          usesInjector: /withLocalEndpoint\s*\(/.test(argsText),
        });
      }
    }
    return out;
  }

  const MUST_USE = new Set(MUST_USE_INJECTOR);
  const MUST_NOT_USE = new Set(MUST_NOT_USE_INJECTOR);

  it('G2a ⭐ 本地端点类的**每个**代理调用点都必须走注入器', () => {
    const offenders = proxyCallSites()
      .filter((s) => MUST_USE.has(s.file) && !s.usesInjector)
      .map((s) => `${s.file}:${s.line}`);
    expect(offenders).toEqual([]);
  });

  it('G2b ⭐ 任意 URL 类的**每个**代理调用点都不许走注入器（SSRF 门必须保持严格）', () => {
    const offenders = proxyCallSites()
      .filter((s) => MUST_NOT_USE.has(s.file) && s.usesInjector)
      .map((s) => `${s.file}:${s.line}`);
    expect(offenders).toEqual([]);
  });

  it('G2c ⭐⭐ 新增代理调用点**必须**被显式归类（忘了归类 ⇒ 守卫变红）', () => {
    const classified = new Set([...MUST_USE_INJECTOR, ...MUST_NOT_USE_INJECTOR]);
    const unclassified = [...new Set(proxyCallSites().map((s) => s.file))].filter(
      (p) => !classified.has(p),
    );
    expect(unclassified).toEqual([]);
  });

  it('G2d ⭐ 量具自证：归类文件都有调用点，且扫描器真的能数出同一文件的多处调用', () => {
    const sites = proxyCallSites();
    const files = new Set(sites.map((s) => s.file));
    // ① 「扫描面坏了」/「分类过期（文件不再调代理）」都必须**先**报出来，
    //    而不是让 G2a/G2b 的空 offender 冒充「守住了」。
    const stale = [...MUST_USE_INJECTOR, ...MUST_NOT_USE_INJECTOR].filter((f) => !files.has(f));
    expect(stale).toEqual([]);
    // ② 逐调用点判据的前提：同一文件的多处调用必须**分开**出现
    //    （若退化回文件级，这里会红）。
    const multiSite = [...files].some((f) => sites.filter((s) => s.file === f).length > 1);
    expect(multiSite).toBe(true);
  });
});

describe('G3 —— STT 本地 URL 的读规则只有**一份**实现', () => {
  /**
   * ⭐ v1.0.34 / plan 097 —— 结构变了，判据跟着变：
   *
   * 修复前：读规则有 **3 份**逐字副本（ceo-chat / SessionPanel / 共享 hook）
   * ⇒ 三处各自漂移过一次（2026-11-06 用户实测：CEO 语音指向没人监听的端口）。
   *
   * 修复后：**收敛成 1 份** —— `services/stt-endpoint.ts` 是唯一实现，
   * `hooks/useResolvedVoiceConfig.ts` 是**唯一调用点**；
   * 两个页面改为调用**共享 hook**（连 URL 解析都不自己做）。
   */
  const READ_SITES = [
    join('stage', 'components', 'ceo-chat.tsx'),
    join('components', 'SessionPanel', 'index.tsx'),
    join('hooks', 'useResolvedVoiceConfig.ts'),
  ];

  it('G3a ⭐ 这三处**不许**自己拼 `http://127.0.0.1:${...}`', () => {
    const offenders: string[] = [];
    for (const relPath of READ_SITES) {
      const src = readStripped(join(SRC_ROOT, relPath));
      if (/http:\/\/127\.0\.0\.1:\$\{/.test(src)) offenders.push(relPath);
    }
    expect(offenders).toEqual([]);
  });

  it('G3b ⭐⭐ 读规则的**唯一调用点**是共享 hook（页面层不许自己解析 URL）', () => {
    // ⭐ 判据从「这三处必须调用 resolveSttLocalUrl」改成
    //   「**只有**共享 hook 调用它」+「两个页面必须走共享 hook」。
    //   （原判据在 plan 097 的收敛之后会**误报** —— 页面不再自己解析 URL，
    //     这恰恰是修复目标本身。）
    const callers: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      if (file === join(SRC_ROOT, 'services', 'stt-endpoint.ts')) continue;
      if (/resolveSttLocalUrl\s*\(/.test(readStripped(file))) callers.push(rel(file));
    }
    expect(callers).toEqual(['hooks/useResolvedVoiceConfig.ts']);

    // 两个页面**必须**经过共享 hook。
    for (const relPath of [
      join('stage', 'components', 'ceo-chat.tsx'),
      join('components', 'SessionPanel', 'index.tsx'),
    ]) {
      expect(readStripped(join(SRC_ROOT, relPath))).toContain('useResolvedVoiceConfig');
    }
  });

  it('G3c ⭐ 共享实现本身存在（否则 G3b 只是「三处都不调用」的空过）', () => {
    const src = readStripped(join(SRC_ROOT, 'services', 'stt-endpoint.ts'));
    expect(src).toContain('export function resolveSttLocalUrl');
    expect(src).toContain('export function sttLocalUrlForEntry');
  });
});

describe('G4 —— STT 本地 URL 的写规则只有**一份**实现', () => {
  const WRITE_SITES = [
    join('components', 'SettingsPanel', 'VoiceTab.tsx'),
    join('stage', 'components', 'CharacterSettingsModal.tsx'),
  ];

  it('G4a ⭐ 这两处**不许**自己写死 `http://127.0.0.1:10095`', () => {
    const offenders: string[] = [];
    for (const relPath of WRITE_SITES) {
      const src = readStripped(join(SRC_ROOT, relPath));
      if (/http:\/\/127\.0\.0\.1:10095/.test(src)) offenders.push(relPath);
    }
    expect(offenders).toEqual([]);
  });

  it('G4b ⭐ 这两处**必须**调用共享实现 `sttLocalUrlForEntry`', () => {
    const missing: string[] = [];
    for (const relPath of WRITE_SITES) {
      const src = readStripped(join(SRC_ROOT, relPath));
      if (!/sttLocalUrlForEntry/.test(src)) missing.push(relPath);
    }
    expect(missing).toEqual([]);
  });
});
