/**
 * macOS 发布产物自包含性 —— 纯函数层（build-mac.mjs 的构建后审计共用）。
 *
 * 存在的理由是一次真实事故（v1.0.40 aarch64，2026-12-27 用户 crash report）：
 * 原生 arm64 发布构建没开 `vendored-openssl`，curl-sys（时经 msedge-tts 0.3
 * → isahc → curl）把**构建机** Homebrew 的 openssl 动态链进主二进制：
 *
 *   LC_LOAD_DYLIB /opt/homebrew/opt/openssl@3/lib/libssl.3.dylib
 *   LC_LOAD_DYLIB /opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib
 *
 * 用户机器没有 Homebrew ⇒ dyld 在 main() 之前 SIGABRT
 * （Namespace DYLD, Code 1, Library missing；启动后 ~22ms 即被杀）。
 * 实证：release/1.0.40/ClawDao_aarch64.app.tar.gz 主二进制 otool -L。
 *
 * 两道防线（都在 build-mac.mjs 接线，这里只放可单测的纯逻辑）：
 *   1. 事前：Cargo.lock 里只要出现 openssl-sys，**所有** macOS 架构
 *      （含原生 arm64）都启用 `vendored-openssl` 静态编译 —— 不再依赖
 *      构建机上的 Homebrew。lock 里没有 openssl-sys 时不开，避免白编。
 *   2. 事后：构建/公证后扫主二进制的 dylib load commands，重复条目
 *      （1.0.25 崩溃类）与**非自包含路径**（1.0.40 崩溃类）都直接 fail build。
 *
 *   node --test apps/desktop/scripts/__tests__/macos-dylib-self-containment.test.mjs
 */

/**
 * 最小 Mach-O slice 解析（从 build-mac.mjs 原样搬来，单一实现）：
 * fat binary 返回每个 arch slice 的偏移，thin binary 返回单 slice。
 * ponytail: minimal Mach-O parse, only what the checks need.
 */
export function machSlices(buf) {
  const FAT = 0xcafebabe;
  if (buf.readUInt32BE(0) === FAT) {
    const n = buf.readUInt32BE(4);
    return Array.from({ length: n }, (_, i) => {
      const e = 8 + i * 20;
      return { off: buf.readUInt32BE(e + 8), cpu: buf.readUInt32BE(e) };
    });
  }
  return [{ off: 0, cpu: buf.readUInt32LE(4) }];
}

// dylib load commands: LC_LOAD_DYLIB / LC_LOAD_WEAK_DYLIB /
// LC_REEXPORT_DYLIB / LC_LOAD_UPWARD_DYLIB (cmd may carry LC_REQ_DYLD).
const DYLIB_CMDS = new Set([0x0c, 0x18, 0x1f, 0x23]);

/**
 * 收集二进制里所有 dylib load command 的 install name（逐 arch slice）。
 * 返回 [{ cpu, name }]；重复条目原样保留（由调用方判重）。
 */
export function collectLinkedDylibNames(buf) {
  const out = [];
  for (const { off, cpu } of machSlices(buf)) {
    const ncmds = buf.readUInt32LE(off + 16);
    let p = off + 32; // 64-bit Mach-O header is 32 bytes
    for (let i = 0; i < ncmds; i++) {
      const cmd = buf.readUInt32LE(p) & 0x7fffffff; // strip LC_REQ_DYLD
      const size = buf.readUInt32LE(p + 4);
      if (DYLIB_CMDS.has(cmd)) {
        const nameOff = buf.readUInt32LE(p + 8); // lc_str, rel to cmd start
        const end = buf.indexOf(0, p + nameOff);
        out.push({ cpu, name: buf.toString("utf8", p + nameOff, end) });
      }
      p += size;
    }
  }
  return out;
}

/**
 * 发布二进制允许引用的 dylib install name：
 *   - 系统路径：/usr/lib/…、/System/…（每台 macOS 都有）
 *   - bundle 相对：@executable_path/…、@loader_path/…、@rpath/…
 * 其余一律拒绝 —— 尤其是 /opt/homebrew/…（Apple Silicon Homebrew）、
 * /usr/local/…（Intel Homebrew）、/Library/… 这类**只存在于构建机**的绝对路径。
 */
export function isSelfContainedDylibPath(name) {
  if (
    name.startsWith("@executable_path/") ||
    name.startsWith("@loader_path/") ||
    name.startsWith("@rpath/")
  ) {
    return true;
  }
  if (name.startsWith("/usr/lib/")) return true;
  if (name.startsWith("/System/")) return true;
  return false;
}

/**
 * Cargo.lock 里是否存在 openssl-sys 的**独立 package 块**。
 * 只认 `name = "openssl-sys"` 独占一行；别的包 dependencies 列表里
 * 出现 "openssl-sys" 字样不算（那不代表它真的在依赖图里）。
 */
export function lockfileHasOpensslSys(lockText) {
  return /^name = "openssl-sys"$/m.test(lockText);
}

/**
 * 是否给 `tauri build` 传 `--features vendored-openssl`：
 *   - 交叉 / universal（zigbuild）：恒开 —— Homebrew openssl 只有宿主架构，
 *     且 zigbuild 的 PKG_CONFIG_SYSROOT_DIR 会打断 pkg-config 解析（历史原因）。
 *   - 原生架构：Cargo.lock 里有 openssl-sys 就开 —— 动态链 Homebrew 的
 *     绝对路径会被打进发布二进制，用户机器上启动即崩（1.0.40 aarch64 事故）。
 *     lock 里没有则不开，避免给不需要的构建白加 openssl-src 编译成本。
 */
export function shouldUseVendoredOpenssl({ useZigbuild, lockText }) {
  return Boolean(useZigbuild) || lockfileHasOpensslSys(lockText);
}