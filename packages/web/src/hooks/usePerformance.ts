import { useCallback, useEffect, useRef } from 'react';

export interface PerformanceMetrics {
  fcp?: number; // First Contentful Paint
  lcp?: number; // Largest Contentful Paint
  ttfb?: number; // Time to First Byte
  memory?: {
    usedJSHeapSize: number;
    totalJSHeapSize: number;
    jsHeapSizeLimit: number;
  };
}

/**
 * 性能监控 Hook — v0.9.0
 *
 * 收集首屏加载指标和内存使用情况。
 *
 * v1.0.27 修订（2026-08-25）：原代码用 `entryTypes: ['web-vitals']` 观察器，
 * 这不是合法的 PerformanceObserver entryType（合法的是 `'paint'` /
 * `'largest-contentful-paint'` 等），导致 try 永远 throw、catch 兜底只读 FCP、
 * LCP 永远 N/A。改成正确的 entryType，并在 callback / fallback 路径同时读 FCP 和 LCP。
 */
export function usePerformance() {
  const metricsRef = useRef<PerformanceMetrics>({});

  useEffect(() => {
    // Collect Web Vitals via PerformanceObserver. The valid entryTypes
    // for paint timing are `'paint'` (FCP) and `'largest-contentful-paint'`
    // (LCP). LCP is reported incrementally over the page lifetime, so we
    // always keep the latest value.
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.entryType === 'paint' && entry.name === 'first-contentful-paint') {
          metricsRef.current.fcp = entry.startTime;
        } else if (entry.entryType === 'largest-contentful-paint') {
          metricsRef.current.lcp = entry.startTime;
        }
      }
    });

    try {
      observer.observe({ entryTypes: ['paint', 'largest-contentful-paint'] } as any);
    } catch {
      // Fallback: the browser doesn't support one of the entryTypes above.
      // Read whatever paint / LCP entries are already available on the
      // performance timeline (they're populated regardless of observer).
      try {
        const paintEntries = performance.getEntriesByType('paint');
        for (const entry of paintEntries) {
          if (entry.name === 'first-contentful-paint') {
            metricsRef.current.fcp = entry.startTime;
          }
        }
      } catch {
        // paint timing unsupported (e.g. very old WebView)
      }
      try {
        const lcpEntries = performance.getEntriesByType('largest-contentful-paint');
        if (lcpEntries.length > 0) {
          metricsRef.current.lcp = lcpEntries[lcpEntries.length - 1].startTime;
        }
      } catch {
        // LCP unsupported
      }
    }

    // TTFB
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    if (navigation) {
      metricsRef.current.ttfb = navigation.responseStart - navigation.startTime;
    }

    // Memory
    if ('memory' in performance) {
      const mem = (performance as any).memory;
      metricsRef.current.memory = {
        usedJSHeapSize: mem.usedJSHeapSize,
        totalJSHeapSize: mem.totalJSHeapSize,
        jsHeapSizeLimit: mem.jsHeapSizeLimit,
      };
    }

    return () => {
      observer.disconnect();
    };
  }, []);

  // v1.0.31 — useCallback 稳定引用。`App.tsx` 的
  // `useEffect(() => { setTimeout(logMetrics, 3000) }, [logMetrics])`
  // 把 logMetrics 放进了依赖数组；未 memo 时它每次 render 都是新
  // 引用 → 依赖每帧变化 → cleanup 清 timer + 重建 timer → 3s 定时器
  // 被无限推迟，指标永远打不出来（或在低频 render 时突然刷一批）。
  // 两个函数都只读 metricsRef，闭包无外部依赖，memo 安全。
  const getMetrics = useCallback(() => metricsRef.current, []);

  const logMetrics = useCallback(() => {
    const m = metricsRef.current;
    console.log('[Performance] Metrics:', {
      fcp: m.fcp ? `${m.fcp.toFixed(0)}ms` : 'N/A',
      lcp: m.lcp ? `${m.lcp.toFixed(0)}ms` : 'N/A',
      ttfb: m.ttfb ? `${m.ttfb.toFixed(0)}ms` : 'N/A',
      memory: m.memory
        ? `${(m.memory.usedJSHeapSize / 1024 / 1024).toFixed(1)}MB / ${(m.memory.jsHeapSizeLimit / 1024 / 1024).toFixed(0)}MB`
        : 'N/A',
    });
  }, []);

  return { getMetrics, logMetrics };
}

/**
 * 测量函数执行时间
 */
export function measure<T>(name: string, fn: () => T): T {
  const start = performance.now();
  try {
    return fn();
  } finally {
    const duration = performance.now() - start;
    console.log(`[Performance] ${name}: ${duration.toFixed(2)}ms`);
  }
}

/**
 * 测量异步函数执行时间
 */
export async function measureAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const duration = performance.now() - start;
    console.log(`[Performance] ${name}: ${duration.toFixed(2)}ms`);
  }
}
