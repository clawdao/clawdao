#!/usr/bin/env node
/**
 * macOS **updater tarball** 的结构守卫（2026-11-13）。
 *
 * ## 它在守什么
 *
 * Tauri 的 macOS 自动更新下载的是 `<App>.app.tar.gz`，插件的解包逻辑是
 * （`tauri-plugin-updater` 2.10.1 `src/updater.rs`）：
 *
 * ```rust
 * let collected_path: PathBuf = entry.path()?.iter().skip(1).collect();
 * let extraction_path = tmp_extract_dir.path().join(&collected_path);
 * entry.unpack(&extraction_path)   // ← tar crate：把内容写到 dst **本身**
 * ```
 *
 * ⇒ `skip(1)` 的本意是**剥掉顶层 `<App>.app/`**（最后把解包目录整体
 *   rename 成 `/Applications/<App>.app`）。
 *
 * ⚠️ **但只要 tar 里出现「path 只有一个分量」的文件条目**，`skip(1)` 就会把
 *   唯一分量也吃掉 ⇒ `extraction_path` 落到**临时目录本身**（是目录，不是文件）
 *   ⇒ tar crate 无法把文件写进目录 ⇒ **「failed to unpack」**。
 *
 * ⭐ 而 macOS 自带的 **bsdtar** 默认就会塞 **AppleDouble 元数据条目 `._*`**
 *   （xattr / 资源叉）⇒ 我们打出来的 tar **第一条**就是 `._ClawDao.app`
 *   ⇒ **macOS 用户自动更新 100% 必炸**（与网络/签名/磁盘无关）。
 *   1.0.33 / 1.0.34 的 tar 结构完全相同 ⇒ 跨版本升级同样会炸。
 *
 * ## ⭐⭐⭐ 为什么产物实测必须用 python 而不是 `tar -tzf`
 *
 * **bsdtar（macOS 自带的 tar）把 `._*` 当作 xattr 处理 ⇒ `tar -tzf` 根本
 * 看不见它们** ⇒ 用它做检查等于**没检查**。
 * 本仓第一版守卫就是用 `tar -tzf` ⇒ **恒绿 ⇒ 变异直接漏过**（实测踩坑）。
 * ⇒ 产物实测改用 `scripts/ci/check-updater-tarball.py`（python 的 `tarfile`
 * 按标准读头，能看见），**与打包脚本的自检共用同一份实现** ⇒ 不可能漂移。
 *
 * ## 三组判据
 *
 * 1. **打包命令**必须禁用 AppleDouble（`COPYFILE_DISABLE=1` 或 `--no-mac-metadata`）
 * 2. **打包后必须调用** `check-updater-tarball.py`（且失败要 fail 非零退出）
 * 3. **产物实测**（行为级）：本机若存在 `release/<version>/*.app.tar.gz`
 *    ⇒ 跑那个检查器：无 `._*`、无单分量文件条目、首条目是 `<App>.app/`
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/macos-updater-tarball.test.mjs
 *   yarn --cwd apps/desktop test
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..", "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");

const NOTARIZE_SH = path.join(
  REPO_ROOT,
  "apps",
  "desktop",
  "scripts",
  "ci",
  "notarize-macos.sh",
);
const CHECKER_PY = path.join(
  REPO_ROOT,
  "apps",
  "desktop",
  "scripts",
  "ci",
  "check-updater-tarball.py",
);

const source = fs.readFileSync(NOTARIZE_SH, "utf8");

/** 剥掉 shell 注释（`#` 到行尾）—— 只在**不在引号里**时算注释。 */
function stripShellComments(src) {
  return src
    .split("\n")
    .map((line) => {
      let out = "";
      let quote = null;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
          out += ch;
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          out += ch;
          continue;
        }
        if (ch === "#") break;
        out += ch;
      }
      return out;
    })
    .join("\n");
}

const code = stripShellComments(source);

describe("macOS updater tarball —— 打包命令", () => {
  it("打包命令必须禁用 AppleDouble 元数据（COPYFILE_DISABLE=1 或 --no-mac-metadata）", () => {
    // ⭐ 判据用**字面量**而不是变量名 ⇒ 换写法也会被抓
    //   （本仓「守卫判据不能绑死变量名」的教训）。
    const disables =
      /COPYFILE_DISABLE=1\s+tar\b/.test(code) ||
      /tar\b[^\n]*--no-mac-metadata/.test(code);
    assert.ok(
      disables,
      "打包 updater tarball 时必须禁用 macOS AppleDouble 元数据" +
        "（COPYFILE_DISABLE=1 或 tar --no-mac-metadata）" +
        "⇒ 否则 tar 第一条是 `._<App>.app`，插件的 skip(1) 会把它解到目录上" +
        " ⇒ 自动更新必炸「failed to unpack」",
    );
  });

  it("打包后必须调用 check-updater-tarball.py 自检", () => {
    assert.match(
      code,
      /check-updater-tarball\.py/,
      "打包后必须调用 check-updater-tarball.py 自检（坏产物不许流出去）",
    );
  });

  it("自检失败必须让构建失败（fail 非零退出）", () => {
    const block = code.slice(code.indexOf("check-updater-tarball.py"));
    assert.ok(
      /fail\s+3\b/.test(block.slice(0, 800)),
      "自检失败必须 fail（非零退出）⇒ 坏产物不许流到发布",
    );
  });

  it("⛔ 不得用 `tar -tzf` 检查 AppleDouble（bsdtar 看不见它们）", () => {
    // ⭐ 这条是**反向守卫**：第一版守卫就是用 `tar -tzf` ⇒ 恒绿 ⇒ 变异漏过。
    assert.ok(
      !/tar\s+-tzf[^\n]*\|\s*grep/.test(code),
      "不得用 `tar -tzf | grep` 检查 AppleDouble —— bsdtar 把 `._*` 当 xattr，" +
        "看不见它们 ⇒ 等于没检查；必须用 check-updater-tarball.py（python tarfile）",
    );
  });

  it("⛔ .sig 必须写成明文 minisig 文件（不得再 base64 编码一次）", () => {
    // ⭐ 判据用**字面量**而不是变量名 ⇒ 换写法也会被抓。
    //
    // 依据（实测）：generate-manifest.mjs 的 readSignature() 读 `.sig` 文件的
    // **内容**再 base64 编码进清单 ⇒ 它的输入必须是**明文** minisig
    // （Tauri bundler 写的就是明文；线上清单的 signature 字段解码一次即明文）。
    // ⇒ 若打包脚本把签名写成 base64 单行，清单里的 signature 就成了
    //   **双重 base64** ⇒ tauri-plugin-updater 验签必然失败 ⇒ 自动更新全挂。
    //
    // ⚠️ `code` 已剥掉 shell 注释 ⇒ 注释里的示例不会误判
    //   （本仓「读源码的守卫必须先剥注释再匹配」的教训，已踩三次）。
    assert.ok(
      !/base64[^\n]*SIG_RAW/.test(code),
      "打包脚本不得把 minisign 签名再 base64 编码后写入 .sig —— " +
        "generate-manifest 的 readSignature() 读的是 .sig 的内容再 base64，" +
        "⇒ base64 单行会让清单里的 signature 变成双重 base64 ⇒ 客户端验签失败",
    );
  });
});

describe("macOS updater tarball —— 产物实测（行为级）", () => {
  /** 本机现存的 updater tarball（release/<version>/*.app.tar.gz）。 */
  function findTarballs() {
    const releaseDir = path.join(REPO_ROOT, "release");
    if (!fs.existsSync(releaseDir)) return [];
    const out = [];
    for (const version of fs.readdirSync(releaseDir)) {
      const dir = path.join(releaseDir, version);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith(".app.tar.gz")) out.push(path.join(dir, f));
      }
    }
    return out;
  }

  const tarballs = findTarballs();

  it("检查器本身存在且语法正确（python3）", () => {
    assert.ok(fs.existsSync(CHECKER_PY), "缺少 check-updater-tarball.py");
    let hasPython = true;
    try {
      execFileSync("python3", ["--version"], { stdio: "ignore" });
    } catch {
      hasPython = false;
    }
    if (!hasPython) {
      assert.ok(true, "本机没有 python3 ⇒ 跳过");
      return;
    }
    // 只编译不执行（检查器不带参数会打印用法并返回 2 ⇒ 不能拿它当「能不能跑」）
    execFileSync("python3", ["-m", "py_compile", CHECKER_PY], { stdio: "ignore" });
  });

  for (const tarball of tarballs) {
    it(`${path.relative(REPO_ROOT, tarball)} —— Tauri updater 能解开`, () => {
      let ok = true;
      let stderr = "";
      try {
        execFileSync("python3", [CHECKER_PY, tarball], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (e) {
        ok = false;
        stderr = String(e.stderr || "");
      }
      assert.ok(
        ok,
        `这个 tarball **Tauri updater 解不开**（macOS 用户自动更新必炸）：\n${stderr}`,
      );
    });
  }
});

describe("macOS updater tarball —— 清单签名端到端（模拟客户端验签）", () => {
  // ⭐⭐⭐ 判据的落点是**清单里的 `signature` 字段**，不是磁盘上的 `.sig` 文件。
  //
  // 客户端（tauri-plugin-updater）只认清单里的 `signature`：
  //   manifest.signature → base64 decode → minisign verify(downloaded tar)
  // ⇒ 直接对「清单 + 本地 tar」做端到端验签，才等于模拟客户端。
  //
  // ⚠️ **不要**去扫目录里的 `*.app.tar.gz.sig`：那些是**游离的中间产物**
  //   （客户端一个字节都不读），历史上还混着 base64 单行的旧格式
  //   （1.0.32 的 x64 就是）⇒ 扫目录 = 拿无关的历史遗留当判据 = 假红。

  /** 客户端真正用的公钥：`tauri.conf.json` 的 `plugins.updater.pubkey`（base64）。 */
  const TAURI_CONF = path.join(
    REPO_ROOT,
    "apps",
    "desktop",
    "src-tauri",
    "tauri.conf.json",
  );

  function clientPubKeyFile() {
    const conf = JSON.parse(fs.readFileSync(TAURI_CONF, "utf8"));
    const b64 =
      conf?.plugins?.updater?.pubkey ?? conf?.plugins?.updater?.endpoints?.pubkey;
    if (!b64) return null;
    const out = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-pub-")),
      "updater.pub",
    );
    fs.writeFileSync(out, Buffer.from(b64, "base64"));
    return out;
  }

  function hasMinisign() {
    try {
      execFileSync("minisign", ["-v"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }

  /** 本机现存的清单（每个版本目录一份 + 根目录一份）。 */
  function findManifests() {
    const releaseDir = path.join(REPO_ROOT, "release");
    if (!fs.existsSync(releaseDir)) return [];
    const out = [];
    for (const entry of fs.readdirSync(releaseDir)) {
      const full = path.join(releaseDir, entry);
      if (fs.statSync(full).isDirectory()) {
        const m = path.join(full, "latest-darwin.json");
        if (fs.existsSync(m)) out.push({ manifest: m, dir: full });
      } else if (entry === "latest-darwin.json") {
        out.push({ manifest: full, dir: releaseDir });
      }
    }
    return out;
  }

  for (const { manifest, dir } of findManifests()) {
    const rel = path.relative(REPO_ROOT, manifest);
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));

    for (const [platform, entry] of Object.entries(parsed.platforms || {})) {
      it(`${rel} [${platform}] —— signature 是**单次** base64 的明文 minisig`, () => {
        const decoded = Buffer.from(entry.signature, "base64").toString("utf8");
        assert.match(
          decoded,
          /^untrusted comment: signature from minisign secret key/,
          "清单里的 signature 解码一次后必须是**明文** minisig —— " +
            "若解码后还是 base64 文本，说明被**双重 base64**了 " +
            "（.sig 文件被写成 base64 单行又被 readSignature 再编码一次）" +
            "⇒ 客户端验签必然失败 ⇒ 自动更新全挂",
        );
        assert.ok(
          decoded.split("\n").length >= 4,
          "明文 minisig 应有 ≥4 行（untrusted comment / key / trusted comment / signature）",
        );
      });

      it(`${rel} [${platform}] —— 签名能验过清单指向的 tar`, () => {
        if (!hasMinisign()) {
          assert.ok(true, "本机没有 minisign ⇒ 跳过");
          return;
        }
        const pub = clientPubKeyFile();
        if (!pub) {
          assert.ok(true, "tauri.conf.json 里没有 plugins.updater.pubkey ⇒ 跳过");
          return;
        }
        // 清单 url 形如 https://<host>/<prefix>/<version>/<file> ⇒ 取文件名
        const fileName = decodeURIComponent(String(entry.url).split("/").pop());
        const tarPath = path.join(dir, fileName);
        if (!fs.existsSync(tarPath)) {
          assert.ok(true, `本地没有 ${fileName} ⇒ 跳过（清单指向远端）`);
          return;
        }
        // 客户端验签用清单里的 signature（不是磁盘上的 .sig）
        const sigFile = path.join(
          fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-sig-")),
          "manifest.sig",
        );
        fs.writeFileSync(sigFile, Buffer.from(entry.signature, "base64"));

        let ok = true;
        let stderr = "";
        try {
          execFileSync(
            "minisign",
            ["-V", "-p", pub, "-m", tarPath, "-x", sigFile],
            { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
          );
        } catch (e) {
          ok = false;
          stderr = String(e.stderr || e.stdout || "");
        }
        assert.ok(
          ok,
          `清单里的 signature 验不过本地 tar（客户端会用同一把公钥验同一个文件）` +
            `⇒ 自动更新会失败：\n${stderr}`,
        );
      });
    }
  }
});
