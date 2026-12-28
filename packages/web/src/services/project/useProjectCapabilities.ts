/**
 * useProjectCapabilities — `inspectProject` 的 React 包装。
 *
 * 收口的原因：探测结果要驱动「启动 / 运行 / 主页」这些按钮的显隐，而这类
 * 判断一旦在两个 surface 各写一份就会漂移（projectInspector 的文件头记着
 * 上一次漂移的账）。所以探测只有一处实现，读法也只有一个。
 *
 * 返回 `null` = 还没探完 / 探测失败。调用方一律按「不确定」处理
 * （见 `canStartApp` / `canOpenHomepage`），别把探测失败当成"没有能力"。
 */
import { useEffect, useState } from 'react';
import { inspectProject, type ProjectCapabilities } from './projectInspector';

/**
 * @param path     项目根目录；null / undefined 直接返回 null（不探测）
 * @param refreshKey 变化时重探。调用方传那些会改变能力的信号 ——
 *                   ProjectCard 传的是 manifest（用户改端口 / 运行模式后
 *                   能力画像必须跟着刷新）。
 */
export function useProjectCapabilities(
  path: string | null | undefined,
  refreshKey?: unknown,
): ProjectCapabilities | null {
  const [caps, setCaps] = useState<ProjectCapabilities | null>(null);

  useEffect(() => {
    if (!path) {
      setCaps(null);
      return;
    }
    let cancelled = false;
    inspectProject(path)
      .then((c) => {
        if (!cancelled) setCaps(c);
      })
      .catch((err) => console.warn('[useProjectCapabilities] inspectProject failed:', err));
    return () => {
      cancelled = true;
    };
  }, [path, refreshKey]);

  return caps;
}
