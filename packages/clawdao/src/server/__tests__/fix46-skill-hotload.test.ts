/**
 * fix46-skill-hotload.test.ts — v1.0.33 / fix-46「装完即用」
 *
 * 钉两件事：
 *   ① `load_skill` 的清单是**现读**的 ⇒ 装好后新技能**立刻**能被取到；
 *   ② `install_app` 装成功后会**自动刷新**技能清单（不用等下一个会话）。
 *
 * ⭐ 为什么必须钉：这两个缺陷的形态都是「**功能静默不生效**」——
 *   装完了、提示「安装成功」、但技能清单里没有它 ⇒ 模型永远用不上，
 *   而**没有任何报错**。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { makeLoadSkillExecute, LOAD_SKILL_TOOL_NAME } from '../extensions/load-skill';
import { __setInstallAppImpl } from '../extensions/install-app';
import installAppExtension, { INSTALL_APP_TOOL_NAME } from '../extensions/install-app';

type Registered = { name: string; description: string; execute: Function };

/** 造一个只认得住 `pi.registerTool` 的假 ExtensionAPI。 */
function mount(deps?: {
  refreshSkillCatalog?: (sessionKey: string) => Promise<unknown>;
}): Registered {
  let captured: Registered | null = null;
  const pi = {
    registerTool: (t: Registered) => {
      captured = t;
    },
  };
  installAppExtension(pi as any, deps);
  if (!captured) throw new Error('扩展没有注册工具');
  return captured;
}

const textOf = (r: any): string => {
  const c = r?.content;
  if (Array.isArray(c)) {
    return c.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('');
  }
  return typeof r?.text === 'string' ? r.text : '';
};

const isErrorOf = (r: any): boolean =>
  typeof r?.isError === 'boolean' ? r.isError : r?.details?.error === true;

describe('fix-46 · ① load_skill 的清单是现读的', () => {
  it('① ⭐⭐⭐ 建好之后才加进来的技能，**立刻**能被 load_skill 取到', async () => {
    // 一个**可变**的清单（模拟 skillCatalogRef：装完会被整体替换）
    let catalog: Array<{ name: string; description: string; filePath: string; baseDir: string }> = [];
    const exec = makeLoadSkillExecute(() => catalog);

    // ① 装之前：取不到
    const before = await exec('tc-1', { skill: 'html-ppt-skill' });
    expect(isErrorOf(before)).toBe(true);
    expect(textOf(before)).toContain('找不到');

    // ② 装好了 ⇒ 清单被替换成新的数组
    catalog = [
      {
        name: 'html-ppt-skill',
        description: '用 HTML 制作 PPT',
        filePath: '/home/me/.clawdao/skills/html-ppt-skill/SKILL.md',
        baseDir: '/home/me/.clawdao/skills/html-ppt-skill',
      },
    ];

    // ③ ⭐ 同一个 exec（没重建）⇒ 现在能取到了
    const after = await exec('tc-2', { skill: 'html-ppt-skill' });
    expect(isErrorOf(after)).toBe(false);
    const text = textOf(after);
    expect(text).toContain('html-ppt-skill');
    expect(text).toContain('用 HTML 制作 PPT');
  });

  it('② 工具名固定为 load_skill', () => {
    expect(LOAD_SKILL_TOOL_NAME).toBe('load_skill');
  });
});

describe('fix-46 · ② install_app 装完会刷新技能清单', () => {
  const requestDesktopCommand = vi.fn();

  beforeEach(() => {
    requestDesktopCommand.mockReset();
    __setInstallAppImpl(requestDesktopCommand as any);
  });

  it('③ ⭐⭐⭐ 装成功 ⇒ 调 refreshSkillCatalog，并把新技能告诉模型', async () => {
    requestDesktopCommand.mockResolvedValue({
      ok: true,
      path: '/home/me/.clawdao/skills/html-ppt-skill',
      method: 'git',
    });
    const refresh = vi.fn(async () => ({ ok: true, added: ['html-ppt-skill'] }));
    const tool = mount({ refreshSkillCatalog: refresh });

    const res = await tool.execute(
      'tc-3',
      { url: 'https://github.com/lewislulu/html-ppt-skill', targetDir: '/home/me/.clawdao/skills/html-ppt-skill' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    expect(isErrorOf(res)).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    // ⭐ 必须告诉模型「新技能已就绪」⇒ 它才知道本轮就能用
    expect(textOf(res)).toContain('新技能已就绪');
    expect(textOf(res)).toContain('html-ppt-skill');
  });

  it('④ ⭐ 装失败 ⇒ **不**刷新（清单没变，刷新是浪费）', async () => {
    requestDesktopCommand.mockResolvedValue({ ok: false, error: '本机没装 Git，且下载源码包失败。' });
    const refresh = vi.fn(async () => ({ ok: true, added: [] }));
    const tool = mount({ refreshSkillCatalog: refresh });

    const res = await tool.execute(
      'tc-4',
      { url: 'https://gitee.com/o/r', targetDir: '/home/me/.clawdao/skills/r' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    expect(isErrorOf(res)).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('⑤ ⭐ 没注入 refreshSkillCatalog ⇒ 也不炸（退化成「装完不刷新」）', async () => {
    requestDesktopCommand.mockResolvedValue({ ok: true, path: '/tmp/app', method: 'archive' });
    const tool = mount();
    const res = await tool.execute(
      'tc-5',
      { url: 'https://gitee.com/o/r', targetDir: '/tmp/app' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    expect(isErrorOf(res)).toBe(false);
    expect(textOf(res)).toContain('安装成功');
  });

  it('⑥ ⭐ 工具名固定为 install_app', () => {
    expect(INSTALL_APP_TOOL_NAME).toBe('install_app');
  });

  it('⑦ ⭐⭐⭐ ⭐ 线协议：载荷必须带 alwaysApprove（否则桌面端收不到「免弹窗」信号）', async () => {
    // ⚠️ 这条是**跨进程契约**：侧写 → bus → 桌面端桥接。
    //   少带一个字段 ⇒ 桥接层永远弹窗 ⇒ 🔓 开关对安装失效。
    requestDesktopCommand.mockResolvedValue({ ok: true, path: '/tmp/app', method: 'archive' });
    const tool = mount();
    await tool.execute(
      'tc-7',
      { url: 'https://gitee.com/o/r', targetDir: '/tmp/app' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    expect(requestDesktopCommand).toHaveBeenCalledTimes(1);
    const [, kind, payload] = requestDesktopCommand.mock.calls[0];
    expect(kind).toBe('install-app-request');
    expect(payload).toHaveProperty('alwaysApprove');
    expect(typeof payload.alwaysApprove).toBe('boolean');
  });
});
