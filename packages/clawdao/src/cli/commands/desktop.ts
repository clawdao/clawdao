/**
 * `clawdao desktop` —— 拉起 Tauri 壳（plan 076 W5）。
 *
 * ⭐ Tauri 是**可选形态**：核心能力都在 gateway 里，桌面壳只提供
 *   「托盘 / 浮窗 / 全局快捷键 / Updater / 深链」这些原生增强。
 *
 * ⇒ 找不到已安装的桌面端时，**明确告诉用户怎么办**，而不是静默失败。
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

/** 桌面端在常见安装位置下的可执行文件。 */
export function desktopCandidates(): string[] {
  const home = homedir();
  switch (platform()) {
    case 'darwin':
      return [
        '/Applications/ClawDao.app/Contents/MacOS/ClawDao',
        join(home, 'Applications', 'ClawDao.app', 'Contents', 'MacOS', 'ClawDao'),
      ];
    case 'win32': {
      const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
      return [
        join(local, 'ClawDao', 'ClawDao.exe'),
        join(local, 'Programs', 'ClawDao', 'ClawDao.exe'),
      ];
    }
    default:
      return [
        '/usr/bin/clawdao',
        '/opt/ClawDao/clawdao',
        join(home, '.local', 'bin', 'clawdao'),
      ];
  }
}

/**
 * 拉起桌面端。
 *
 * @returns 进程退出码
 */
export async function desktopRun(opts: { verbose?: boolean } = {}): Promise<number> {
  const candidates = desktopCandidates().filter((p) => existsSync(p));

  if (candidates.length === 0) {
    console.error(
      [
        '❌ 找不到已安装的 ClawDao 桌面端。',
        '',
        '桌面端是**可选形态** —— 核心能力都在 gateway 里，你完全可以只用浏览器：',
        '    clawdao gateway start',
        '',
        '想要桌面端的话：',
        '  · 下载安装包：https://github.com/clawdao/clawdao/releases',
        '  · 或者从源码跑（需要 Rust 工具链）：',
        '      yarn install && yarn dev:desktop',
      ].join('\n'),
    );
    return 69;
  }

  const exe = candidates[0];
  if (opts.verbose) console.error(`[desktop] 启动 ${exe}`);

  // macOS 上要用 `open` 拉起 .app（直接跑内部二进制会绕过 bundle 上下文）。
  if (platform() === 'darwin' && exe.endsWith('.app/Contents/MacOS/ClawDao')) {
    const app = exe.replace('/Contents/MacOS/ClawDao', '');
    const r = spawnSync('open', ['-a', app], { stdio: 'inherit' });
    if (r.status === 0) {
      console.log('✅ ClawDao 桌面端已启动');
      return 0;
    }
  }

  const child = spawn(exe, [], { stdio: 'inherit', detached: true });
  child.on('error', (err) => {
    console.error(`❌ 启动桌面端失败：${err.message}`);
  });
  child.unref();
  console.log('✅ ClawDao 桌面端已启动');
  return 0;
}
