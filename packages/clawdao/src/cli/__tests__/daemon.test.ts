/**
 * plan 076 W5 —— `clawdao daemon`（开机自启）的守卫测试。
 *
 * ⭐ **这些测试不许往系统里写东西** —— `installDaemon` 会写
 *   `~/Library/LaunchAgents` / `~/.config/systemd/user` 并调用 launchctl/systemctl。
 *   ⇒ 因此：
 *   ① 单元内容由**纯函数**产出（`renderLaunchdPlist` / `renderSystemdUnit` /
 *      `renderWindowsTaskArgs`）⇒ 这里只断言**内容**，不触发任何系统改动；
 *   ② `install` / `uninstall` 只测**失败路径**（不支持的平台 ⇒ 明确报错，
 *      不静默降级）。
 *
 * ⭐ 三条纪律在测试里都要能看见：
 *   - 不静默降级（失败要有话说，且给出用户可自己执行的命令）
 *   - 内容可断言（纯函数）
 *   - 与桌面端 autostart **不重复**（标签不同 ⇒ 互不覆盖）
 */

import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  DAEMON_LABEL,
  DESKTOP_LAUNCH_AGENT_LABEL,
  LEGACY_DAEMON_LABEL,
  LEGACY_DESKTOP_LAUNCH_AGENT_LABEL,
  WINDOWS_TASK_NAME,
  daemonStatus,
  escapeSystemd,
  escapeXml,
  installDaemon,
  legacyUnitPaths,
  legacyUnitsPresent,
  planDaemon,
  renderLaunchdPlist,
  renderSystemdUnit,
  renderWindowsTaskArgs,
  uninstallDaemon,
} from '../daemon';

const PKG = '/opt/clawdao/pkg';
const HOME = '/Users/tester';

/** 一份确定性的 plan（不依赖真实机器状态）。 */
function planFor(platform: 'darwin' | 'linux' | 'win32') {
  return planDaemon({
    platform,
    execPath: '/opt/clawdao/bin/bun',
    packageRoot: PKG,
    home: HOME,
    port: 5291,
    host: '127.0.0.1',
  });
}

describe('daemon —— 计划（纯函数）', () => {
  test('⭐ macOS ⇒ launchd unit 在 ~/Library/LaunchAgents', () => {
    const p = planFor('darwin');
    expect(p.unitPath).toBe(`${HOME}/Library/LaunchAgents/${DAEMON_LABEL}.plist`);
    expect(p.platform).toBe('darwin');
  });

  test('⭐ Linux ⇒ systemd user unit 在 ~/.config/systemd/user', () => {
    const p = planFor('linux');
    expect(p.unitPath).toBe(`${HOME}/.config/systemd/user/clawdao-gateway.service`);
  });

  test('⭐ Windows ⇒ 没有单元文件（用计划任务）', () => {
    const p = planFor('win32');
    expect(p.unitPath).toBeNull();
    expect(p.label).toBe(DAEMON_LABEL);
  });

  test('⭐ 入口是 launcher.ts，工作目录是包根，端口进环境变量', () => {
    const p = planFor('darwin');
    expect(p.entry).toBe(`${PKG}/src/server/launcher.ts`);
    expect(p.workDir).toBe(PKG);
    expect(p.env.PORT).toBe('5291');
    expect(p.env.HOST).toBe('127.0.0.1');
  });

  test('⭐ 不支持的平台 ⇒ 抛错（不静默降级）', () => {
    expect(() =>
      planDaemon({ platform: 'sunos' as never, execPath: '/x/bun', packageRoot: PKG, home: HOME }),
    ).toThrow(/不支持的平台/);
  });

  test('⭐ 标签与桌面端 autostart 不同 ⇒ 两条线互不覆盖', () => {
    expect(DAEMON_LABEL).not.toBe(DESKTOP_LAUNCH_AGENT_LABEL);
  });
});

describe('daemon —— launchd plist（macOS）', () => {
  test('⭐ 包含 Label / ProgramArguments / RunAtLoad / KeepAlive', () => {
    const plist = renderLaunchdPlist(planFor('darwin'));
    expect(plist).toContain(`<key>Label</key>\n  <string>${DAEMON_LABEL}</string>`);
    expect(plist).toContain('<string>/opt/clawdao/bin/bun</string>');
    expect(plist).toContain('<string>/opt/clawdao/pkg/src/server/launcher.ts</string>');
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toContain('<key>KeepAlive</key>\n  <true/>');
  });

  test('⭐ 日志路径进 StandardOutPath / StandardErrorPath', () => {
    const plist = renderLaunchdPlist(planFor('darwin'));
    expect(plist).toContain('<key>StandardOutPath</key>');
    expect(plist).toContain('<key>StandardErrorPath</key>');
  });

  test('⭐ 端口 / 主机进 EnvironmentVariables', () => {
    const plist = renderLaunchdPlist(planFor('darwin'));
    expect(plist).toContain('<key>PORT</key>');
    expect(plist).toContain('<string>5291</string>');
    expect(plist).toContain('<key>HOST</key>');
  });

  test('⭐ 路径含 XML 元字符 ⇒ 被转义（不破坏 plist）', () => {
    const p = planDaemon({
      platform: 'darwin',
      execPath: '/opt/a&b/bun',
      packageRoot: PKG,
      home: HOME,
    });
    const plist = renderLaunchdPlist(p);
    expect(plist).toContain('a&amp;b');
    expect(plist).not.toContain('/opt/a&b/bun');
  });

  test('escapeXml 覆盖 5 个元字符', () => {
    expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;');
  });
});

describe('daemon —— systemd unit（Linux）', () => {
  test('⭐ ExecStart / Restart / WantedBy 齐全', () => {
    const unit = renderSystemdUnit(planFor('linux'));
    expect(unit).toContain('ExecStart=/opt/clawdao/bin/bun /opt/clawdao/pkg/src/server/launcher.ts');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit).toContain('WorkingDirectory=/opt/clawdao/pkg');
  });

  test('⭐ 端口 / 主机进 Environment=', () => {
    const unit = renderSystemdUnit(planFor('linux'));
    expect(unit).toContain('Environment=PORT=5291');
    expect(unit).toContain('Environment=HOST=127.0.0.1');
  });

  test('⭐ 路径里的 `%` 被转义成 `%%`（否则 systemd 会拒绝加载整个 unit）', () => {
    expect(escapeSystemd('/opt/100%')).toBe('/opt/100%%');
    const p = planDaemon({
      platform: 'linux',
      execPath: '/opt/100%/bun',
      packageRoot: PKG,
      home: HOME,
    });
    const unit = renderSystemdUnit(p);
    expect(unit).toContain('ExecStart=/opt/100%%/bun');
  });
});

describe('daemon —— Windows 计划任务', () => {
  test('⭐ 参数含 /create + /tn + /sc ONLOGON', () => {
    const args = renderWindowsTaskArgs(planFor('win32'));
    expect(args).toContain('/create');
    expect(args).toContain('/tn');
    expect(args).toContain(WINDOWS_TASK_NAME);
    expect(args).toContain('/sc');
    expect(args).toContain('ONLOGON');
    expect(args).toContain('/f');
  });

  test('⭐ `/tr` 是**一整条命令字符串**（含空格的路径要自己加引号）', () => {
    const args = renderWindowsTaskArgs(planFor('win32'));
    const tr = args[args.indexOf('/tr') + 1];
    expect(tr).toBe('"/opt/clawdao/bin/bun" "/opt/clawdao/pkg/src/server/launcher.ts"');
  });
});

describe('daemon —— 命令（失败路径不碰系统）', () => {
  test('⭐ 不支持的平台 ⇒ install 明确报错且退出码非 0', () => {
    const r = installDaemon({ platform: 'sunos' as never, execPath: '/x/bun', packageRoot: PKG, home: HOME });
    expect(r.code).not.toBe(0);
    expect(r.message).toContain('不支持的平台');
  });

  test('⭐ 不支持的平台 ⇒ uninstall 同样明确报错', () => {
    const r = uninstallDaemon({ platform: 'sunos' as never, execPath: '/x/bun', packageRoot: PKG, home: HOME });
    expect(r.code).not.toBe(0);
  });

  test('⭐ status 在「没注册」时如实报告（不谎称已注册）', () => {
    const r = daemonStatus({ platform: 'darwin', execPath: '/x/bun', packageRoot: PKG, home: HOME });
    expect(r.code).toBe(0);
    expect(r.message).toContain('不存在');
  });
});

describe('daemon —— 旧标识（net.ddn.clawdao*）遗留单元的清理', () => {
  test('⭐ 新标签已改成 net.clawdao*（不再是 ddn）', () => {
    expect(DAEMON_LABEL).toBe('net.clawdao.gateway');
    expect(DESKTOP_LAUNCH_AGENT_LABEL).toBe('net.clawdao');
    expect(LEGACY_DAEMON_LABEL).toBe('net.ddn.clawdao.gateway');
    expect(LEGACY_DESKTOP_LAUNCH_AGENT_LABEL).toBe('net.ddn.clawdao');
  });

  test('⭐ macOS 有 2 个旧 plist 要清；Linux / Windows 没有（单元名不带 bundle id）', () => {
    expect(legacyUnitPaths('darwin', HOME)).toEqual([
      `${HOME}/Library/LaunchAgents/net.ddn.clawdao.gateway.plist`,
      `${HOME}/Library/LaunchAgents/net.ddn.clawdao.plist`,
    ]);
    expect(legacyUnitPaths('linux', HOME)).toEqual([]);
    expect(legacyUnitPaths('win32', HOME)).toEqual([]);
  });

  test('⭐ 检测旧 plist 是否存在（只读，不碰系统）', () => {
    const home = mkdtempSync(join(tmpdir(), 'clawdao-legacy-'));
    try {
      expect(legacyUnitsPresent('darwin', home)).toBe(false);
      mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
      writeFileSync(join(home, 'Library', 'LaunchAgents', 'net.ddn.clawdao.gateway.plist'), 'x', 'utf-8');
      expect(legacyUnitsPresent('darwin', home)).toBe(true);
      // Linux / Windows 恒为 false
      expect(legacyUnitsPresent('linux', home)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
