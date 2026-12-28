/**
 * services/__tests__/appInstallTask.test.ts — v1.0.33 / fix-09 + fix-15
 *
 * 钉住三件事：
 *   1. **路径必须跨平台**（Windows 用 `\`，不是硬拼 `/`）
 *   2. **提示词不能再教 LLM 敲 shell 命令** —— 也不能再指向不存在的工具
 *      （`installRemoteProject` 早在 2026-08-22 就删了，提示词却还在教它）
 *   3. ⭐ **路径拼接不许依赖 Tauri 原生插件**（v1.0.33 fix-15）——
 *      `@tauri-apps/api/path` 的 `join` 是原生插件，浏览器形态直接抛错
 *      ⇒ 「应用市场安装 → 更改安装目录」在浏览器里必挂。
 *      ⇒ 现在统一走 `joinDirectoryPath()`（纯 JS，按 base 形态选分隔符）。
 *
 * ⚠️ v1.0.33 fix-15 之前，这里断言的是「**必须调用** Tauri 的 `join`」
 *   —— 那钉的是**实现细节**，而且那个实现在浏览器形态下是**坏的**。
 *   ⇒ 现在改成钉**能力**：分隔符对不对 + **Tauri 的 join 不许被调用**。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const join = vi.hoisted(() => vi.fn(async (...parts: string[]) => parts.join('\\')));
vi.mock('@tauri-apps/api/path', () => ({ join }));

import {
  buildInstallPrompt,
  sanitizeDirName,
  joinInstallPath,
  type InstallTaskInput,
} from '../appInstallTask';

beforeEach(() => {
  join.mockClear();
});

const base: InstallTaskInput = {
  name: '亿检链智能体',
  url: 'https://gitee.com/clawdao/clawdao-limschain-mcp',
  targetDir: 'C:\\Users\\yanxing\\ClawDao\\projects\\亿检链智能体',
  origin: 'marketplace',
};

describe('joinInstallPath（跨平台路径拼接）', () => {
  it('① ⭐ Windows 盘符路径 ⇒ 用 `\` 分隔符（不是硬拼 `/`）', async () => {
    const out = await joinInstallPath('C:\\Users\\yanxing\\ClawDao\\projects', '亿检链智能体');
    expect(out).toBe('C:\\Users\\yanxing\\ClawDao\\projects\\亿检链智能体');
    // ⭐ 关键回归点：结果里**不能**出现 POSIX 分隔符拼出来的 `projects/xxx`
    expect(out).not.toContain('projects/');
  });

  it('② ⭐⭐⭐ **不许依赖 Tauri 原生插件**（浏览器形态可用）', async () => {
    // `@tauri-apps/api/path` 的 `join` 是原生插件 ⇒ 浏览器里直接抛错
    // ⇒ 「应用市场安装 → 更改安装目录」在浏览器形态下必挂（v1.0.33 fix-15）。
    await joinInstallPath('C:\\Users\\yanxing\\ClawDao\\projects', 'app');
    expect(join).not.toHaveBeenCalled();
  });

  it('③ POSIX 平台由 base 形态决定分隔符（不写死）', async () => {
    const out = await joinInstallPath('/home/me/ClawDao/projects', 'app');
    expect(out).toBe('/home/me/ClawDao/projects/app');
  });
});

describe('sanitizeDirName', () => {
  it('保留中文名（不能被清洗成 _）', () => {
    expect(sanitizeDirName('亿检链智能体', 'fallback')).toBe('亿检链智能体');
  });

  it('非法字符换成 _，全被清空时用 fallback', () => {
    expect(sanitizeDirName('a/b', 'fb')).toBe('a_b');
    expect(sanitizeDirName('', 'fb')).toBe('fb');
  });
});

describe('buildInstallPrompt', () => {
  it('① ⭐⭐ 必须教 LLM 调 install_app 工具', () => {
    const p = buildInstallPrompt(base);
    expect(p).toContain('install_app');
    expect(p).toContain('不需要你本机有 bash');
  });

  it('② ⭐⭐ 不能再指向不存在的 installRemoteProject', () => {
    const p = buildInstallPrompt(base);
    expect(p).not.toContain('installRemoteProject');
  });

  it('③ ⭐⭐ 不能再把「敲 git clone」当成步骤 1', () => {
    const p = buildInstallPrompt(base);
    // 步骤 1 必须是工具调用，不是命令行
    const firstStep = p.split('\n').find((l) => l.startsWith('1. ')) ?? '';
    expect(firstStep).toContain('install_app');
    expect(firstStep).not.toMatch(/^\s*1\.\s*`?git clone/);
  });

  it('④ URL 导入入口同样用 install_app', () => {
    const p = buildInstallPrompt({ ...base, origin: 'url-import' });
    expect(p).toContain('install_app');
    expect(p).toContain('从 URL 导入');
    expect(p).not.toContain('installRemoteProject');
  });

  it('⑤ 目标目录原样带进提示词', () => {
    expect(buildInstallPrompt(base)).toContain(base.targetDir);
  });
});
