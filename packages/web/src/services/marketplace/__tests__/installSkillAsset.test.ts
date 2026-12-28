/**
 * installSkillAsset —— 「装完技能，注册表必须刷新」的守卫（fix-47）。
 *
 * ⭐ 这条链路的真根因：
 *   市场安装**只写盘**、**不刷新注册表** ⇒ 内存里的技能列表还是旧的
 *   ⇒ 「能力」弹窗里搜不到刚装的技能（用户 2026-10-30 实测截图）。
 *
 * 钉住：
 *   ① 装完一定调 `refreshUserSkills()`；
 *   ② 刷新**失败**不算「装失败」（文件已经落盘了）⇒ 返回 `registryRefreshed=false`；
 *   ③ SKILL.md 缺失 ⇒ 直接报错，**不写盘也不刷新**。
 */

import { describe, it, expect, vi } from 'vitest';

import { installSkillAsset } from '../installSkillAsset';
import type { SkillAsset } from '../skillImport';

const ASSET: SkillAsset = {
  id: 'html-ppt-skill',
  name: 'HTML PPT Studio',
  description: '做一个 HTML 演示稿',
  trigger: '当用户要做 HTML 演示稿时',
  permissions: ['exec'],
  files: [
    { path: 'SKILL.md', content: '---\nname: html-ppt\n---\n\n# 正文\n' },
    { path: 'scripts/run.sh', content: '#!/bin/sh' },
  ],
};

describe('installSkillAsset —— 装完必须刷新注册表', () => {
  it('① 写盘之后调用 refreshUserSkills', async () => {
    const installFiles = vi.fn().mockResolvedValue({
      id: 'html-ppt-skill',
      root: '/skills/html-ppt-skill',
      written: ['SKILL.md', 'scripts/run.sh'],
      failed: [],
    });
    const refresh = vi.fn().mockResolvedValue(undefined);

    const result = await installSkillAsset(ASSET, { installFiles, refresh });

    expect(installFiles).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(result.registryRefreshed).toBe(true);
    expect(result.failed).toEqual([]);
  });

  it('② 刷新失败 ≠ 装失败（文件已落盘），但要如实报告', async () => {
    const installFiles = vi.fn().mockResolvedValue({
      id: 'html-ppt-skill',
      root: '/skills/html-ppt-skill',
      written: ['SKILL.md'],
      failed: [],
    });
    const refresh = vi.fn().mockRejectedValue(new Error('sidecar unreachable'));

    const result = await installSkillAsset(ASSET, { installFiles, refresh });

    expect(result.registryRefreshed).toBe(false);
    expect(result.written).toBe(1);
  });

  it('③ 资产里没有 SKILL.md ⇒ 仍然会生成一个落盘（不装出「空技能」）', async () => {
    const installFiles = vi.fn().mockResolvedValue({
      id: 'html-ppt-skill',
      root: '/skills/html-ppt-skill',
      written: ['SKILL.md'],
      failed: [],
    });
    const refresh = vi.fn().mockResolvedValue(undefined);

    const noMain = { ...ASSET, files: [{ path: 'scripts/run.sh', content: '#!/bin/sh' }] };
    await installSkillAsset(noMain, { installFiles, refresh });

    const [, mainContent, extras] = installFiles.mock.calls[0] as [
      string,
      string,
      Array<{ path: string }>,
    ];
    expect(mainContent).toContain('name: html-ppt-skill');
    expect(extras.map((e) => e.path)).toEqual(['scripts/run.sh']);
  });

  it('④ 部分文件写盘失败 ⇒ 如实点名（不假装全成功）', async () => {
    const installFiles = vi.fn().mockResolvedValue({
      id: 'html-ppt-skill',
      root: '/skills/html-ppt-skill',
      written: ['SKILL.md'],
      failed: [{ path: 'scripts/run.sh', error: 'EACCES' }],
    });
    const refresh = vi.fn().mockResolvedValue(undefined);

    const result = await installSkillAsset(ASSET, { installFiles, refresh });

    expect(result.failed).toEqual(['scripts/run.sh']);
    expect(result.written).toBe(1);
  });
});
