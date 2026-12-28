/**
 * deep-link「自转 emit」守卫（v1.0.35，2026-11-16 真机 SIGABRT 复盘）。
 *
 * ── 守的是什么事故 ──────────────────────────────────────────────────────
 *
 * 2026-11-16 22:56:54 `/Applications/ClawDao.app` 崩溃：
 *
 *   EXC_BAD_ACCESS (SIGABRT) / KERN_PROTECTION_FAILURE @ 栈保护页
 *   Triggered by Thread: 0 main  Dispatch Queue: com.apple.main-thread
 *   _openURLs → … → Tauri `emit_filter` ↔ `flush_pending` 互相递归
 *   —— RECURSION LEVEL 11297 —— → 栈溢出（期间 WebKit 的 `_os_log` 需要栈）
 *
 * 根因（v1.0.31 的归因是错的，见 `tmp/bugs/login.md` 末尾复盘）：
 *
 *   · `tauri-plugin-deep-link` 在 macOS 的 `RunEvent::Opened` 里**已经**
 *     emit 了 `deep-link://new-url`；
 *   · 本仓 `lib.rs` 从 v1.0.27 起又用 `on_open_url` 监听**同一个事件名**，
 *     并在回调里 `emit("deep-link://new-url", …)` ⇒ **自转**；
 *   · Tauri 的 emit 是同步的：reentrant 时 handlers 互斥锁拿不到 ⇒
 *     塞进 pending 队列；外层 `emit_filter` 再 `flush_pending` ⇒
 *     `emit_filter → flush_pending → emit → listener → emit …` 无界递归
 *     （每层还 evaluate_js）；Tauri 的 `Listeners` 只在 `pending` /
 *     `handlers` 两把锁之间打转，没有任何「同一事件深度」上限。
 *   · v1.0.31 只 filter 掉 `clawdao://auth/*` 一个触发面 ⇒ 其它任何 URL
 *     仍会崩。2026-11-16 的触发就是一个 **http** URL：
 *     被派工的 agent 执行 `open -a ClawDao "http://127.0.0.1:8787/health"`，
 *     OS 把 http URL 作为 AppleEvent 交给 ClawDao，插件照样 emit，
 *     filter 只排 `clawdao://auth/` ⇒ 豁免不掉 ⇒ 11297 层后 SIGABRT。
 *
 * ── 为什么用「剥注释再匹配」 ────────────────────────────────────────────
 *
 * 修完之后源码里**故意**保留了大量解释性注释（会提到 `on_open_url` /
 * `deep-link://new-url`）⇒ 不剥注释的守卫会被自己的文档说明绊成假红。
 * 反过来，剥完仍是代码 ⇒ 真的有人把它加回来了 ⇒ 真红。
 *
 * ── 判据 ────────────────────────────────────────────────────────────────
 *
 *   G1 静态：Rust 源码（剥注释）不得出现 `on_open_url` —— 那是「监听插件
 *            已 emit 的事件」的入口；本仓不再需要任何 Rust 侧 deep-link 回调。
 *   G2 静态：Rust 源码（剥注释）不得出现 `deep-link://new-url` 字面量 ——
 *            事件名归 plugin 单点所有权，Rust 一旦再引用就有机会再 emit 一遍。
 *   G3 正向：scheme 注册仍在（`tauri_plugin_deep_link::init()` +
 *            `deep_link().register_all()`）—— 修事件转发不能顺手把
 *            `clawdao://` 的 OS 注册删掉（应用市场装应用依赖它）。
 *   G4 正向：前端仍有人在 `listen('deep-link://new-url')` —— 删掉 Rust 的
 *            重复投递后，plugin 那次 emit 必须真有人接（否则应用市场
 *            「从网页装应用」会静默失效）。
 *
 * ⚠️ Rust 里的生命周期标注（`&'static str`、`State<'_, T>`）会让
 *    通用 JS/TS 注释剥离器把 `'` 当字符字面量起始 ⇒ 后续内容被当成
 *    「仍在字符串里」⇒ 注释没剥 ⇒ 假红。所以本文件自带一个 Rust 专用的
 *    `stripRustComments()`（处理普通字符串 / raw string / char literal /
 *    lifetime / 可嵌套块注释）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { stripComments } from './helpers/strip-comments.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/__tests__ → scripts → apps/desktop
const DESKTOP_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..', '..');
const RUST_SRC = path.join(DESKTOP_ROOT, 'src-tauri', 'src');
const WEB_SRC = path.join(REPO_ROOT, 'packages', 'web', 'src');

/** Rust 源码（剥注释；保留字符串字面量内容，长度/换行不变）。 */
function stripRustComments(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    // 行注释：一直吃到换行（换行保留，保证行号不变）
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }

    // 块注释：Rust 允许嵌套 `/* /* */ */`
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      let depth = 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth += 1;
          out += '  ';
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth -= 1;
          out += '  ';
          i += 2;
        } else {
          out += src[i] === '\n' ? '\n' : ' ';
          i += 1;
        }
      }
      continue;
    }

    // raw string：r"..." / r#"..."# / br#"..."#
    if (ch === 'r' || (ch === 'b' && src[i + 1] === 'r')) {
      const rAt = ch === 'r' ? i : i + 1;
      if (src[rAt] === 'r') {
        let j = rAt + 1;
        let hashes = 0;
        while (src[j] === '#') {
          hashes += 1;
          j += 1;
        }
        if (src[j] === '"') {
          // 前缀（r / br）原样保留
          out += src.slice(i, j + 1);
          i = j + 1;
          const closing = `"${'#'.repeat(hashes)}`;
          const end = src.indexOf(closing, i);
          const stop = end === -1 ? src.length : end + closing.length;
          out += src.slice(i, stop);
          i = stop;
          continue;
        }
      }
    }

    // 普通字符串（含 b"..."）
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < src.length) {
        const c = src[i];
        out += c;
        if (c === '\\') {
          out += src[i + 1] ?? '';
          i += 2;
          continue;
        }
        i += 1;
        if (c === '"') break;
      }
      continue;
    }

    // char literal vs lifetime
    if (ch === "'") {
      const isCharLiteral = src[i + 1] === '\\' || src[i + 2] === "'";
      if (isCharLiteral) {
        out += ch;
        i += 1;
        while (i < src.length) {
          const c = src[i];
          out += c;
          if (c === '\\') {
            out += src[i + 1] ?? '';
            i += 2;
            continue;
          }
          i += 1;
          if (c === "'") break;
        }
      } else {
        // 生命周期标注（'static / 'a / '_）：不是字符串，原样输出
        out += ch;
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

function listRsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listRsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.rs')) out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(REPO_ROOT, p);

describe('deep-link 事件不得「自转 emit」（v1.0.35 SIGABRT 守卫）', () => {
  const rustFiles = listRsFiles(RUST_SRC).map((file) => ({
    file,
    raw: fs.readFileSync(file, 'utf8'),
  }));

  it('G1 静态：Rust 源码不再注册 on_open_url（它是「监听插件已 emit 的事件」的入口）', () => {
    for (const { file, raw } of rustFiles) {
      const code = stripRustComments(raw);
      assert.ok(
        !code.includes('on_open_url'),
        `${rel(file)} 又出现了 \`on_open_url\`。\n` +
          'deep-link 事件由 tauri-plugin-deep-link 在 RunEvent::Opened 里单点 emit；' +
          'Rust 侧再注册监听只可能重复投递。⚠️ 若在回调里 emit 同一事件名，' +
          'Tauri 的同步 emit 会走 pending 队列 ⇒ emit → listener → emit 无界递归 ' +
          '⇒ 11297 层后栈溢出 SIGABRT（2026-11-16 真机事故）。',
      );
    }
  });

  it('G2 静态：Rust 源码不再出现 `deep-link://new-url` 事件名（归 plugin 单点所有）', () => {
    for (const { file, raw } of rustFiles) {
      const code = stripRustComments(raw);
      assert.ok(
        !code.includes('deep-link://new-url'),
        `${rel(file)} 又引用了 \`deep-link://new-url\`。\n` +
          '这个事件名归 tauri-plugin-deep-link 所有，Rust 侧只允许「不碰」；' +
          '前端（MarketplaceInstallHandler / DesktopAuthCallbackHandler）直接 listen 它。' +
          '若确实需要 Rust 侧逻辑，用不同的私有事件名转发，**绝不**再 emit 原事件。',
      );
    }
  });

  it('G3 正向：clawdao:// 的 OS scheme 注册仍在（修转发不能顺手删注册）', () => {
    const libSrc = fs.readFileSync(
      path.join(RUST_SRC, 'lib.rs'),
      'utf8',
    );
    const code = stripRustComments(libSrc);
    assert.ok(
      code.includes('tauri_plugin_deep_link::init()'),
      'lib.rs 不再注册 deep-link plugin ⇒ OS 不会把 clawdao:// 交给 ClawDao，' +
        '「从网页装应用 / 市场唤起」链路会断。',
    );
    assert.ok(
      code.includes('register_all()'),
      'lib.rs 不再调用 deep_link().register_all() ⇒ dev / Windows / Linux 的 ' +
        'clawdao:// scheme 运行时注册会丢（应用市场安装依赖它）。',
    );
  });

  it('G4 正向：前端仍有人在 listen(`deep-link://new-url`)（plugin 那次 emit 必须有人接）', () => {
    const webFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          walk(full);
        } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
          webFiles.push(full);
        }
      }
    };
    walk(WEB_SRC);

    const pattern = /listen(?:<[^>]*>)?\(\s*['"]deep-link:\/\/new-url['"]/;
    const consumers = [];
    for (const file of webFiles) {
      const raw = fs.readFileSync(file, 'utf8');
      const code = stripComments(raw);
      if (pattern.test(code)) consumers.push(rel(file));
    }
    assert.ok(
      consumers.length > 0,
      'packages/web 里没有任何 `listen(\'deep-link://new-url\')` 消费者了。\n' +
        '它必须存在：Rust 侧已不再重复转发，前端是 plugin 那次 emit 的唯一消费者。' +
        '否则「从网页唤起 ClawDao 装应用 / 登录回调 fallback」会静默失效。',
    );
  });
});
