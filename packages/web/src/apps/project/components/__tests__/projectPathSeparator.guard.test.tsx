/**
 * ⭐⭐⭐ **应用路径的分隔符**守卫（v1.0.33 fix-17）。
 *
 * ## 用户实测症状（2026-10-23）
 *
 * 「创建应用」弹窗里，Windows 上的路径显示成
 * `C:\Users\devuser\ClawDao\projects/测试应用`
 * —— 基路径是反斜杠、末段却是正斜杠的**混合串**，
 * 而且**这个混合串被存进了应用卡片**（用户第二张截图）。
 *
 * ## 为什么这不只是"显示难看"
 *
 * 混合分隔符的路径被当成**字面目录名**传给 `git clone` / 解压时，
 * 会**多出一层目录**（同一类问题在 `services/appInstallTask.ts` 里已记录）。
 *
 * ## 三条不变式
 *
 * 1. ⭐ **应用路径族**（下面那份清单）里**不许**出现 `@tauri-apps/api/path` ——
 *    那是 Tauri 原生插件 ⇒ 浏览器形态直接抛错
 *    ⇒「新建空白应用」「应用市场 → 更改安装目录」在浏览器里必挂。
 * 2. ⭐ 应用路径族里**不许**硬拼分隔符（`+ '/' +`）——
 *    必须走 `joinDirectoryPath()`（按基路径形态选分隔符）。
 * 3. ⭐ 端到端：弹窗提交时 `onCreate` 收到的 path
 *    必须与**基路径用同一个分隔符**（Windows ⇒ 全 `\`；POSIX ⇒ 全 `/`）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'fs';
import { join } from 'path';

// ── mock：i18n（沿用仓库既有约定）────────────────────────────────────
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
  }),
}));

// ── mock：默认项目目录（可控的基路径）───────────────────────────────
const DEFAULT_PROJECTS_DIR = 'C:\\Users\\devuser\\ClawDao\\projects';
vi.mock('../../services/projectDiscovery', () => ({
  getDefaultProjectsDir: async () => DEFAULT_PROJECTS_DIR,
  getBlankProjectPath: async (name: string) => {
    const { joinDirectoryPath } = await import('../../../../services/fs/pathUtils');
    return joinDirectoryPath(DEFAULT_PROJECTS_DIR, name.trim().replace(/\s+/g, '-'));
  },
}));

// ── mock：元数据流水线（不联网、不调 LLM）────────────────────────────
vi.mock('../../services/manifestSniffer', () => ({
  sniffManifests: async () => ({ meta: { description: '', tags: [], author: '', version: '1.0.0' } }),
  buildProjectMeta: () => ({}),
}));
vi.mock('../../services/metadataGenerator', () => ({ generateMetadata: async () => null }));
vi.mock('../../services/projectMeta', () => ({ writeProjectMeta: async () => {} }));
vi.mock('../../../../services/toast', () => ({ showAppToast: vi.fn() }));

import { ProjectCreateModal } from '../ProjectCreateModal';
import { joinDirectoryPath, normalizeDirectoryPath } from '../../../../services/fs/pathUtils';

/** 「应用路径族」—— 这些文件共同负责「应用路径长什么样 / 落到哪里」。 */
const APP_PATH_FAMILY = [
  'apps/project/components/ProjectCreateModal.tsx',
  'apps/project/components/ProjectsPage.tsx',
  'apps/project/services/projectDiscovery.ts',
  'apps/project/services/projectStore.ts',
  'components/SessionPanel/NewProjectMenu.tsx',
  'components/common/CreateProjectMenu.tsx',
  'services/appInstallTask.ts',
  'store/slices/project.slice.ts',
];

const SRC_ROOT = join(__dirname, '..', '..', '..', '..');

/** 抹掉注释（等长替换 ⇒ 偏移不变）—— 只看代码。 */
function codeOnly(src: string): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  out = out.replace(/^\s*\/\/.*$/gm, (m) => ' '.repeat(m.length));
  return out;
}

describe('应用路径分隔符（v1.0.33 fix-17）', () => {
  describe('① 静态守卫：应用路径族不许依赖原生插件 / 不许硬拼分隔符', () => {
    for (const rel of APP_PATH_FAMILY) {
      it(`❌ ${rel}：不许出现 @tauri-apps/api/path`, () => {
        const code = codeOnly(readFileSync(join(SRC_ROOT, rel), 'utf-8'));
        expect(code).not.toContain('@tauri-apps/api/path');
      });

      it(`❌ ${rel}：不许硬拼分隔符（必须走 joinDirectoryPath）`, () => {
        const code = codeOnly(readFileSync(join(SRC_ROOT, rel), 'utf-8'));
        expect(code).not.toMatch(/\+\s*'\/'\s*\+/);
      });
    }
  });

  describe('② 纯路径工具的行为', () => {
    it('⭐ Windows 基路径 ⇒ 一律用 `\\`', () => {
      expect(joinDirectoryPath('C:\\Users\\devuser\\ClawDao\\projects', '测试应用')).toBe(
        'C:\\Users\\devuser\\ClawDao\\projects\\测试应用',
      );
      // 末尾带分隔符也不能拼出 `\\` 双写
      expect(joinDirectoryPath('C:\\Users\\devuser\\projects\\', 'app')).toBe(
        'C:\\Users\\devuser\\projects\\app',
      );
    });

    it('⭐ POSIX 基路径 ⇒ 一律用 `/`', () => {
      expect(joinDirectoryPath('/Users/devuser/ClawDao/projects', 'app')).toBe(
        '/Users/devuser/ClawDao/projects/app',
      );
    });

    it('⭐⭐⭐ 存量混合串归一（Windows 上两者指向同一个目录 ⇒ 零风险）', () => {
      expect(normalizeDirectoryPath('C:\\Users\\devuser\\ClawDao\\projects/测试应用')).toBe(
        'C:\\Users\\devuser\\ClawDao\\projects\\测试应用',
      );
      // POSIX 路径原样（那里的 `/` 是对的）
      expect(normalizeDirectoryPath('/Users/devuser/ClawDao/projects/app')).toBe(
        '/Users/devuser/ClawDao/projects/app',
      );
      // UNC 也是 Windows 形态
      expect(normalizeDirectoryPath('\\\\server\\share/a')).toBe('\\\\server\\share\\a');
    });
  });

  describe('③ 端到端：弹窗提交给上层的路径必须与基路径同分隔符', () => {
    const onCreate = vi.fn();
    const onClose = vi.fn();

    beforeEach(() => {
      onCreate.mockReset();
      onClose.mockReset();
    });

    function renderModal() {
      return render(
        <ProjectCreateModal open onClose={onClose} onCreate={onCreate} />,
      );
    }

    it('⭐⭐⭐ Windows：提交的是 `C:\\...\\projects\\测试应用`（**不是** `projects/测试应用`）', async () => {
      renderModal();

      // ⭐ i18n 被 mock 成「返回 key」⇒ placeholder 就是 key 本身
      const nameInput = await screen.findByPlaceholderText('project.create.namePlaceholder');
      fireEvent.change(nameInput, { target: { value: '测试应用' } });

      // 路径框（只读）也必须显示同一个字符串
      await waitFor(() => {
        const pathInput = screen.getByDisplayValue(
          'C:\\Users\\devuser\\ClawDao\\projects\\测试应用',
        ) as HTMLInputElement;
        expect(pathInput.value).not.toContain('projects/');
      });

      fireEvent.click(screen.getByText('project.create.submit'));

      await waitFor(() => expect(onCreate).toHaveBeenCalled());
      const input = onCreate.mock.calls[0][0];
      expect(input.path).toBe('C:\\Users\\devuser\\ClawDao\\projects\\测试应用');
      // ⭐ 关键回归点：结果里**不能**出现 POSIX 分隔符拼出来的 `projects/xxx`
      expect(input.path).not.toContain('projects/');
    });
  });
});
