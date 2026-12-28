/**
 * services/fs/__tests__/browserFolderOperations.guard.test.ts — v1.0.33 fix-15
 *
 * ⭐ 钉的是**能力**（「浏览器形态能选文件夹」），**不是**某个入口：
 *   任何人再写一个直接 `plugin-dialog.open({ directory: true })` 的调用点，
 *   浏览器形态就又会退化成「点了没反应」⇒ 这条守卫要让它**红**。
 *
 * ## 用户实测的原始症状
 *
 *   浏览器形态（gateway 托管前端 + Edge 打开 127.0.0.1:5291）：
 *   「所有关于文件夹的操作都没有响应」——截图 3 张：
 *   ① 「应用」下拉 →「使用现有文件夹」
 *   ② 「创建应用」弹窗 →「选择文件夹」
 *   ③ 输入框工具栏 → 📁 文件夹图标
 *
 * ## 根因（实测，不是推测）
 *
 *   - 能力前提：`@tauri-apps/plugin-dialog` 是 Tauri 原生插件，浏览器里调用必抛。
 *   - 逻辑缺陷：这些调用点**没有 web 分支**，异常被 `console.error` 吞掉 ⇒ 用户零反馈。
 *   - 误判：以为「浏览器不支持选文件夹」—— 其实 gateway 与浏览器**同机**，
 *     `list_directory` 能返回**绝对路径**（实测 200 / 48 个子目录）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SRC_ROOT = resolve(__dirname, '..', '..', '..');

/** 唯一允许出现「原生目录选择」的地方（单一出口）。 */
const SINGLE_EXIT = 'services/fs/directoryPicker.ts';

/** 必须走单一出口的入口（逐个列出来 ⇒ 少一个都会红）。 */
const ENTRY_POINTS = [
  'components/common/CreateProjectMenu.tsx',
  'components/SessionPanel/NewProjectMenu.tsx',
  'apps/project/components/ProjectCreateModal.tsx',
  'apps/project/components/ProjectsPage.tsx',
  'components/FileManager/RootFolderSelector.tsx',
  'components/SettingsPanel/ModelTab.tsx',
  'hooks/useAttachmentPicker.ts',
  'services/appInstallTask.ts',
];

function isTestFile(rel: string): boolean {
  return /(^|\/)(__tests__|__mocks__)\//.test(rel) || /\.(test|spec)\.(ts|tsx)$/.test(rel);
}

function walk(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/**
 * 去掉注释行，只留代码。
 *
 * ⭐ 用**逐行**判定（而不是正则剥 `/* */`）：
 *   正则遇到「代码里出现 `/*`」这种字符串/正则字面量就会错位，
 *   把本该是注释的一大段当成代码留下来 ⇒ 守卫会**误报**。
 *   逐行判定只看「这一行是不是注释」⇒ 可预测。
 */
function codeOnly(src: string): string {
  return src
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//') && !line.startsWith('*') && !line.startsWith('/*'))
    .join('\n');
}

describe('浏览器形态的「文件夹操作」—— 单一出口守卫', () => {
  const sourceFiles = walk(SRC_ROOT)
    .map((f) => relative(SRC_ROOT, f).split(sep).join('/'))
    .filter((rel) => !isTestFile(rel));

  it('① 除单一出口外，任何源文件都不得直接调原生目录选择（directory: true）', () => {
    const offenders: string[] = [];
    for (const rel of sourceFiles) {
      if (rel === SINGLE_EXIT) continue;
      const code = codeOnly(readFileSync(join(SRC_ROOT, rel), 'utf-8'));
      code.split('\n').forEach((line, i) => {
        if (/directory\s*:\s*true/.test(line)) {
          offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
        }
      });
    }
    expect(
      offenders,
      `目录选择必须统一走 ${SINGLE_EXIT}（否则浏览器形态又是「点了没反应」）`,
    ).toEqual([]);
  });

  it('② 所有文件夹入口都必须经过 pickDirectory（单一出口）', () => {
    const missing: string[] = [];
    for (const rel of ENTRY_POINTS) {
      const src = readFileSync(join(SRC_ROOT, rel), 'utf-8');
      if (!src.includes('pickDirectory')) missing.push(rel);
    }
    expect(missing).toEqual([]);
  });

  it('③ 不得再出现「浏览器暂不支持选文件夹」这种**错误结论**', () => {
    const src = readFileSync(join(SRC_ROOT, 'hooks/useAttachmentPicker.ts'), 'utf-8');
    // 只看代码（注释里可以引用这句话来记录历史）
    expect(codeOnly(src)).not.toContain('浏览器暂不支持选文件夹');
  });

  it('④ 目录浏览器宿主必须挂在 App 顶层（否则 pickDirectory 没人回话 ⇒ 永久挂起）', () => {
    const appSrc = readFileSync(join(SRC_ROOT, 'App.tsx'), 'utf-8');
    expect(appSrc).toContain('DirectoryPickerHost');
  });

  it('⑤ 浏览器形态的家目录必须由 gateway 提供（不能依赖 @tauri-apps/api/path）', () => {
    const discovery = readFileSync(
      join(SRC_ROOT, 'apps/project/services/projectDiscovery.ts'),
      'utf-8',
    );
    const code = codeOnly(discovery);
    expect(code).not.toContain('@tauri-apps/api/path');
    expect(code).toContain('getUserHomeDirectory');
  });
});
