/**
 * presetTransfer.ts — 员工模板的导入 / 导出（共享实现）
 *
 * v1.0.33 / plan 052 D-9
 *
 * ⚠️ 抽出来的理由：CEO 右栏的「员工模板」弹窗与员工 tab 的面板**需要同一套**
 * 导入导出逻辑。此前两处各自实现 ⇒ 弹窗那边直接没接，
 * 用户反馈「模板库原来的编辑、导入、导出等按钮功能不见了」
 * —— 实际是「只在一个容器里有」。
 *
 * 单一实现 ⇒ 两个容器的行为天然一致。
 */

export interface PresetExportBundle {
  version: '1.0';
  kind: 'employee-templates';
  exportedAt: string;
  presets: unknown[];
}

/** 导出为 JSON 并触发浏览器下载。 */
export function downloadPresetsAsJson(
  presets: unknown[],
  fileNamePrefix = 'employee-templates',
): void {
  const bundle: PresetExportBundle = {
    version: '1.0',
    kind: 'employee-templates',
    exportedAt: new Date().toISOString(),
    presets,
  };
  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileNamePrefix}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** 打开文件选择器，返回用户选中的 JSON（取消则返回 null）。 */
export function pickJsonFile(accept = '.json'): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = (e) => {
      resolve((e.target as HTMLInputElement).files?.[0] ?? null);
    };
    // 用户取消时 change 不会触发 —— 用 focus 兜底避免 Promise 悬空
    window.addEventListener(
      'focus',
      () => setTimeout(() => resolve(null), 500),
      { once: true },
    );
    input.click();
  });
}

/**
 * 解析导入的 JSON，兼容两种形状：
 * ① 本模块导出的 `{kind:'employee-templates', presets:[…]}`
 * ② 历史版本裸数组 / `{presets:[…]}`
 *
 * @throws 形状不对时抛错，调用方负责如实提示用户。
 */
export function parsePresetsFile(text: string): unknown[] {
  const data = JSON.parse(text);
  const list = Array.isArray(data)
    ? data
    : (data?.presets ?? data?.templates);
  if (!Array.isArray(list)) {
    throw new Error(
      '文件里没找到模板列表（需要 presets 数组，或直接是一个数组）',
    );
  }
  if (list.length === 0) {
    throw new Error('文件里没有任何模板');
  }
  return list;
}