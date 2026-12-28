/**
 * platform.test.ts — `showInShellLabel()` 的平台取名守卫。
 *
 * 2026-12-13 用户批注：应用分组 ⋯ 菜单里的「在 Finder 中显示」在 Windows 上
 * 找不到 Finder ⇒ 文案必须跟当前 OS 的原生文件管理器同名。
 *
 * 这里守的是判定本身（三个分支 + Linux 兜底），组件侧另有用例验证真的用上了它。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { showInShellLabel } from '../platform';

const REAL_UA = navigator.userAgent;

function setUserAgent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', {
    value: ua,
    configurable: true,
  });
}

afterEach(() => {
  setUserAgent(REAL_UA);
});

describe('showInShellLabel', () => {
  it('macOS ⇒ 在 Finder 中显示', () => {
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    );
    expect(showInShellLabel()).toBe('在 Finder 中显示');
  });

  it('Windows ⇒ 在资源管理器中显示（Windows 用户根本没有 Finder）', () => {
    setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
    );
    expect(showInShellLabel()).toBe('在资源管理器中显示');
    expect(showInShellLabel()).not.toContain('Finder');
  });

  it('Linux ⇒ 在文件管理器中显示（不冒充 Finder / 资源管理器）', () => {
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)');
    expect(showInShellLabel()).toBe('在文件管理器中显示');
  });

  it('每次调用都读当前 UA（不做模块级缓存 ⇒ 测试与未来的平台切换都不会被骗）', () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    expect(showInShellLabel()).toBe('在 Finder 中显示');
    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    expect(showInShellLabel()).toBe('在资源管理器中显示');
  });
});
