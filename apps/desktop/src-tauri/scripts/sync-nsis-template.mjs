#!/usr/bin/env node
'use strict';

/**
 * Extracts the upstream Tauri NSIS template and (re)applies ClawDao's patches.
 *
 * WHY THIS EXISTS
 *   Tauri generates installer.nsi from a Handlebars template and includes the
 *   user's `installerHooks` file at line 28 — **above every page
 *   declaration** (the welcome page is declared at line 162). A `PageEx`
 *   inside the hooks file therefore always becomes the **first** page of the
 *   wizard, and there is no hook to insert a page *after* the welcome page:
 *   the only slot the template offers between welcome and directory is the
 *   license page, which renders plain text only (no pictures).
 *
 *   The user asked for the "安装前必读" page to be page **2**. The only
 *   supported way to do that is to own the template:
 *   `bundle.windows.nsis.template` accepts a custom .nsi template, and
 *   tauri-bundler renders it with exactly the same context as the built-in
 *   one.
 *
 * THE TWO PATCHES
 *   A. CLAWDAO-WELCOME-OVERLAY — inserted **before the page section** (but
 *      after the template's `!define HOMEPAGE`): it expands the macro that
 *      *generates* the welcome-page overlay function. The function body
 *      needs ${HOMEPAGE}, and NSIS expands variables **at compile time** —
 *      the hooks file is compiled at line 28, long before HOMEPAGE exists
 *      (line 38) ⇒ the function has to be generated later.
 *   B. CLAWDAO-CUSTOM-PAGE — inserted **after the welcome page**: the
 *      "安装前必读" page itself.
 *
 * HOW THE PATCH IS KEPT HONEST
 *   This script extracts the template **verbatim** from the installed
 *   @tauri-apps/cli binary and re-applies the marked patches. `--check`
 *   extracts the upstream template and compares it with the vendored copy
 *   (patches removed) byte for byte — so a tauri upgrade that changes the
 *   template turns the guard red instead of silently shipping a stale
 *   installer.
 *
 * Usage:
 *   node apps/desktop/src-tauri/scripts/sync-nsis-template.mjs          # write
 *   node apps/desktop/src-tauri/scripts/sync-nsis-template.mjs --check  # verify
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_TAURI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(SRC_TAURI, '..', '..', '..');
const TEMPLATE_PATH = path.join(SRC_TAURI, 'scripts', 'installer.nsi.template');

// ⭐⭐ 上游模板的**行尾**会随 CLI 版本变：
//   @tauri-apps/cli ≤ 2.x 早期 = CRLF，2.11.0 起改成 LF。
//   ⇒ 标记不能写死行尾，否则「升级 CLI」会被误报成「模板变了」。
//   两套行尾都试，命中哪套就用哪套（并按它落盘补丁）。
const EOL_CANDIDATES = ['\r\n', '\n'];

const START_MARKER_BASE = 'Unicode true{EOL}ManifestDPIAware true{EOL}';
const END_MARKER_BASE =
  'CreateShortcut "$DESKTOP\\${PRODUCTNAME}.lnk" "$INSTDIR\\${MAINBINARYNAME}.exe"{EOL}' +
  '  !insertmacro SetLnkAppUserModelId "$DESKTOP\\${PRODUCTNAME}.lnk"{EOL}' +
  'FunctionEnd';

const startMarker = (eol) => START_MARKER_BASE.replaceAll('{EOL}', eol);
const endMarker = (eol) => END_MARKER_BASE.replaceAll('{EOL}', eol);

/** ClawDao 的补丁：每一块都是「锚点 + 插在锚点前/后 + 正文」。 */
const PATCHES = [
  {
    id: 'CLAWDAO-WELCOME-OVERLAY',
    anchor: '; Installer pages, must be ordered as they appear',
    where: 'before',
    body: [
      '; ── ClawDao: 欢迎页侧栏叠加层（版本 / 官网）────────────────────────────',
      '; 必须插在**页面声明之前**、且在模板的 `!define HOMEPAGE` 之后：',
      '; 侧栏叠加层的函数体里要用 ${HOMEPAGE}，而 NSIS 的变量是**编译期**展开的',
      '; ⇒ 展开点太早（钩子文件在第 28 行被 include，那时 HOMEPAGE 还没定义）',
      '; 会拿到空串。由这里展开宏、生成函数体，${HOMEPAGE} 才拿得到值。',
      '!insertmacro ClawDaoWelcomeOverlayImpl',
    ],
  },
  {
    id: 'CLAWDAO-CUSTOM-PAGE',
    anchor: '!insertmacro MUI_PAGE_WELCOME',
    where: 'after',
    body: [
      '; ── ClawDao: 安装前必读页（安全软件误报提示）──────────────────────────',
      '; 插在欢迎页之后：模板原本的顺序是 欢迎 → [license] → 安装模式 → 目录 → 安装，',
      '; 我们的这页对用户是"读完再装"的说明，放在欢迎页正后面最自然。',
      ';',
      '; 页面本体在 installer.nsh 的 ClawDaoAvNoticePage 宏里；这里只负责把它',
      '; 插进页面序列 —— Tauri 的模板不带页面钩子，这是唯一能决定"第几页"的地方。',
      ';',
      '; ⚠ 这里**不能**写 `!define MUI_PAGE_CUSTOMFUNCTION_PRE …`：MUI 的页面宏',
      '; 会在展开后 !undef 这个变量，而我们的自定义页不是 MUI 页、不会消费它，',
      '; 于是下一个页面的同名 !define 会报 "already defined"。本宏自己判断',
      '; /P 与 /S（见 installer.nsh 的 ClawDaoAvPageCreate）。',
      '!insertmacro ClawDaoAvNoticePage',
    ],
  },
  {
    id: 'CLAWDAO-INSTALLDIR-RESOLVE',
    anchor: 'Function RestorePreviousInstallLocation',
    where: 'before',
    body: [
      '; ── ClawDao: 解析"旧装的安装目录" ─────────────────────────────────────',
      '; 上游把安装目录记在 ${MANUPRODUCTKEY}（= Software\\<publisher>\\<产品名>）',
      '; 的**默认值**里。publisher 一旦改名，旧装留下的目录就查不到了：',
      ';   $4 变成空串 ⇒ 拼给卸载器的 `_?=` 也是空 ⇒ 卸载器拿不到要删的目录',
      ';   ⇒ 退出码非 0 ⇒ 弹 "$(unableToUninstall)"（Tauri 的中文翻译字面就是',
      ';   "Error launching installer"）。',
      '; 本机实证（2026-12-29）：旧装 1.0.40 的目录记在 Software\\利姆斯科技\\ClawDao',
      '; （以及更早的 ddn / DDN Team）下，而当前 publisher 是 "ClawDao Labs"。',
      ';',
      '; 兜底：${UNINSTKEY} 的 InstallLocation —— 判定"已安装"用的就是那个键，',
      '; 它与 publisher 无关。NSIS 写入时带了字面引号（"$\\"$INSTDIR$\\""），要剥掉。',
      ';',
      '; 有意为之的副作用：解析成功后把结果补写回 ${MANUPRODUCTKEY} 的默认值 ——',
      '; 上游后面那行 ReadRegStr 就能读到值，"先卸载"与"沿用旧安装目录"两条路径',
      '; 同时修好。',
      ';',
      '; ⚠ ${StrRep} 必须在**全局作用域**声明一次（StrFunc 的"人工函数"机制要求',
      ';   宏在 Function 里首次使用；模板里 ${StrCase} / ${StrLoc} 也是这么用的，',
      ';   见模板第 24~26 行）。所以这一行要放在 Function 定义**之前**。',
      '${StrRep}',
      'Function ClawDaoResolveInstallDir',
      '  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""',
      '  ${If} $4 != ""',
      '    Return',
      '  ${EndIf}',
      '  ReadRegStr $4 SHCTX "${UNINSTKEY}" "InstallLocation"',
      '  ${If} $4 == ""',
      '    Return',
      '  ${EndIf}',
      '  ; 剥掉 NSIS 写入时的字面引号："$INSTDIR" → $INSTDIR',
      '  ; ⚠ NSIS 的 StrCpy 第三参是**长度**（负数＝从尾部数）、第四参才是偏移，',
      '  ;   没有"取子串"语义 —— 想靠 StrCpy 削引号会削错位置。',
      '  ;   ${StrRep}（StrFunc.nsh）才是干这个的：把搜索串替换成空串。',
      '  ${StrRep} $4 $4 "$\\"" ""',
      '  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $4',
      'FunctionEnd',
    ],
  },
  {
    id: 'CLAWDAO-INSTALLDIR-RESOLVE-CALL-UNINSTALL',
    anchor: '      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""',
    where: 'after',
    body: [
      '      ; ClawDao: publisher 改名后，旧装的安装目录要从 Uninstall 键兜底解析',
      '      ; （见 ClawDaoResolveInstallDir）。解析成功时会把 ${MANUPRODUCTKEY}',
      '      ; 的默认值补齐，下面 `_?=$4` 拿到的就是真实目录。',
      '      Call ClawDaoResolveInstallDir',
    ],
  },
  {
    id: 'CLAWDAO-INSTALLDIR-RESOLVE-CALL-RESTORE',
    anchor: 'Function RestorePreviousInstallLocation',
    where: 'after',
    body: [
      '  ; ClawDao: 同上 —— 先把旧目录解析出来（并补齐 ${MANUPRODUCTKEY}），',
      '  ; 下面上游那行 ReadRegStr 才能读到值，"沿用旧安装目录"才不会被悄悄',
      '  ; 换成默认目录（用户装到自定义目录时，新版会装到别处，旧版还留着）。',
      '  Call ClawDaoResolveInstallDir',
    ],
  },
];

function cliBinaryPath() {
  const cliDir = path.join(REPO_ROOT, 'node_modules', '@tauri-apps');
  if (!fs.existsSync(cliDir)) return null;
  for (const pkg of fs.readdirSync(cliDir)) {
    if (!pkg.startsWith('cli-')) continue;
    const dir = path.join(cliDir, pkg);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir)) {
      if (file.startsWith('cli.') && file.endsWith('.node')) return path.join(dir, file);
    }
  }
  return null;
}

/** Pull the upstream template out of the CLI binary (it is embedded verbatim).
 *
 *  Everything here works on Buffers, not strings: the template is embedded
 *  as raw bytes, and re-encoding it as UTF-8 text would change every byte
 *  above 0x7F (the template contains a few non-ASCII characters) — the
 *  drift check then compares two different byte sequences.
 */
function extractUpstreamTemplate() {
  const binary = cliBinaryPath();
  if (!binary) {
    throw new Error(
      '找不到 @tauri-apps/cli 的平台二进制 —— 无法提取上游 NSIS 模板。' +
        '先跑一次 `yarn install`。',
    );
  }
  const buf = fs.readFileSync(binary);
  for (const eol of EOL_CANDIDATES) {
    const start = buf.indexOf(startMarker(eol));
    if (start < 0) continue;
    const end = buf.indexOf(endMarker(eol), start);
    if (end < 0) throw new Error('上游模板的结束标记没找到（CLI 版本可能变了）');
    return { upstream: buf.subarray(start, end + endMarker(eol).length), eol };
  }
  throw new Error('上游模板的起始标记没找到（CLI 版本可能变了）');
}

/** 一块补丁的完整文本（含两侧的换行），用于插入与精确回退。
 *
 *  ⭐ 换行符**必须跟上游模板一致** —— 否则落盘的文件一半 CRLF 一半 LF，
 *  而 `--check` 是逐字节比对的 ⇒ 必然对不上。 */
function patchText(patch, eol) {
  const lines = [`; >>> ${patch.id} >>>`, ...patch.body, `; <<< ${patch.id} <<<`];
  return `${eol}${lines.join(eol)}${eol}`;
}

/** Insert every patch into the upstream template. */
function applyPatches(upstream, eol) {
  let out = upstream;
  for (const patch of PATCHES) {
    const anchorAt = out.indexOf(patch.anchor);
    if (anchorAt < 0) {
      throw new Error(`上游模板里找不到补丁锚点：${patch.anchor}`);
    }
    const insertAt =
      patch.where === 'before'
        ? anchorAt
        : out.indexOf(0x0a, anchorAt) + 1; // after the anchor line
    const text = Buffer.from(patchText(patch, eol), 'utf8');
    out = Buffer.concat([out.subarray(0, insertAt), text, out.subarray(insertAt)]);
  }
  return out;
}

/** Remove every patch again (used by --check).
 *
 *  两套行尾都试：vendored 文件可能是上一轮用另一种行尾落的盘。 */
function stripPatches(vendored) {
  for (const eol of EOL_CANDIDATES) {
    let out = vendored;
    let ok = true;
    for (const patch of PATCHES) {
      const text = Buffer.from(patchText(patch, eol), 'utf8');
      const at = out.indexOf(text);
      if (at < 0) {
        ok = false;
        break;
      }
      out = Buffer.concat([out.subarray(0, at), out.subarray(at + text.length)]);
    }
    if (ok) return out;
  }
  return null;
}

/** 行尾归一（CRLF → LF）。
 *
 *  ⭐ 为什么比对前要归一：上游模板的**行尾风格**会随 CLI 版本变
 *  （@tauri-apps/cli 2.11.0 起把模板从 CRLF 改成 LF），
 *  而 NSIS 对两者一视同仁 ⇒ 行尾差异**不是**「模板变了」。
 *  ⇒ 归一后再逐字节比：**语义变化照样红**，纯行尾变化不误报，
 *  且我们**落盘的那份安装器模板一行都不用改**（产物零变化）。 */
function normalizeEol(buf) {
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

function main() {
  const check = process.argv.includes('--check');
  const { upstream, eol } = extractUpstreamTemplate();

  if (check) {
    if (!fs.existsSync(TEMPLATE_PATH)) {
      console.error(
        `[sync-nsis-template] FAILED — 缺少 ${path.relative(REPO_ROOT, TEMPLATE_PATH)}；` +
          '跑一次 `node apps/desktop/src-tauri/scripts/sync-nsis-template.mjs` 生成。',
      );
      return 1;
    }
    const vendored = fs.readFileSync(TEMPLATE_PATH);
    const withoutPatch = stripPatches(vendored);
    if (withoutPatch === null) {
      console.error('[sync-nsis-template] FAILED — vendored 模板里找不到补丁标记');
      return 1;
    }
    if (!normalizeEol(withoutPatch).equals(normalizeEol(upstream))) {
      console.error(
        '[sync-nsis-template] FAILED — 上游模板已经变了（多半是升级了 @tauri-apps/cli）。\n' +
          '请重新生成并人工复核差异：\n' +
          '  node apps/desktop/src-tauri/scripts/sync-nsis-template.mjs\n' +
          '  git diff -- apps/desktop/src-tauri/scripts/installer.nsi.template',
      );
      return 1;
    }
    console.log('[sync-nsis-template] vendored 模板与上游一致 ✔');
    return 0;
  }

  const patched = applyPatches(upstream, eol);
  fs.writeFileSync(TEMPLATE_PATH, patched);
  console.log(
    `[sync-nsis-template] wrote ${path.relative(REPO_ROOT, TEMPLATE_PATH)} ` +
      `(${(patched.length / 1024).toFixed(1)} KB, ${PATCHES.length} 块补丁, 行尾 ${JSON.stringify(eol)})`,
  );
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error('[sync-nsis-template] FAILED —', error.message);
  process.exitCode = 1;
}
