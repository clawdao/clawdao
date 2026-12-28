// file: components/SplashScreen.tsx
// 启动欢迎页 — 纯控制器模式。
// ponytail: 不重复渲染 splash DOM（避免与 index.html 内联节点漂移）；
// 只负责①把进度/步骤/版本注入到内联 DOM，②响应 visible=false 时给内联
// 节点添加 .hidden 类触发淡出，③淡出结束后通知父组件可卸载。
//
// 视觉全部在 index.html 中内联（首次绘制立即可见，填补 React bundle 加载窗口）。
// 这里返回 null — React 端不渲染任何东西，仅作 controller 存在。
//
// ponytail: visible 那个 useEffect 用显式 if/else + 全程 braces 包死，
// 不写 `return splash.classList.add(...);` 那种「return 后接表达式」的形
// 式 — Vite/esbuild minify 之后会在 return 后插分号（ASI 陷阱），把
// `classList.add('hidden')` 整段 return 出去，prod build 偶发 .hidden 加
// 不上的 bug 就是这个。dev 走 HMR 不暴露，prod 才显形。
import React, { useEffect, useRef } from 'react';

interface SplashScreenProps {
  visible: boolean;
  /** 0-100 的启动进度；null 表示 indeterminate */
  progress: number | null;
  /** 当前阶段描述 */
  step?: string;
  /** 应用版本号（右下角显示） */
  version?: string;
  /**
   * 附加提示（小字，通常是**服务侧的真因**）。
   *
   * ⭐ v1.0.33 fix-33：启动闸门等待期间，把「为什么还没好」如实告诉用户
   *   （例如「端口 5291 被另一个 ClawDao 占着」）——
   *   以前这块信息只出现在一个独立的错误页上，而那个页面本身已被取消。
   */
  hint?: string;
  /** 淡出动画结束回调；用于父组件卸载本组件 */
  onFadeOut?: () => void;
}

const FADE_OUT_MS = 600; // 与 CSS 0.55s transition 留 50ms 余量

const SplashScreen: React.FC<SplashScreenProps> = ({
  visible,
  progress,
  step,
  version,
  hint,
  onFadeOut,
}) => {
  // ponytail: 用 ref 跟踪淡出定时器，避免卸载后回调触发。StrictMode 双调用
  // 会让 effect cleanup + setup 各跑一次，靠 cleanup 清掉 setTimeout 保证幂等。
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFadeOutRef = useRef(onFadeOut);
  onFadeOutRef.current = onFadeOut;

  // 同步进度/步骤/版本到 index.html 内联节点
  useEffect(() => {
    const bar = document.getElementById('cs-progress-bar');
    const tip = document.getElementById('cs-progress-tip');
    const stepEl = document.getElementById('cs-step');
    const versionEl = document.getElementById('cs-version');
    const hintEl = document.getElementById('cs-hint');

    if (bar) {
      const pct = progress === null ? 35 : Math.max(0, Math.min(100, progress));
      bar.style.width = `${pct}%`;
    }
    if (tip) {
      // 进度未知时 tip 也跟着静态位置；已知时跟随 bar 末端
      const leftPct = progress === null ? 35 : Math.max(0, Math.min(100, progress));
      tip.style.left = `${leftPct}%`;
      tip.classList.toggle('visible', progress !== null && progress > 0);
    }
    if (step && stepEl) {
      stepEl.textContent = step;
    }
    if (version && versionEl) {
      versionEl.textContent = `v${version}`;
    }
    if (hintEl) {
      // ⭐ v1.0.33 fix-33：没有提示就清空（上一轮的提示不许留着）。
      hintEl.textContent = hint ?? '';
      hintEl.classList.toggle('visible', Boolean(hint));
    }
  }, [progress, step, version, hint]);

  // visible 变化：true → 显示，false → 加 .hidden 触发淡出，淡出完回调。
  // ponytail: 全程显式 if/else，cleanup 单写一个分支。绝不在 `return` 后面
  // 接表达式语句，minify 后的 ASI 陷阱会让 prod build 静默失败。
  useEffect(() => {
    const splash = document.getElementById('clawdao-splash');
    if (!splash) {
      return;
    }

    if (visible) {
      splash.classList.remove('hidden');
      if (fadeTimerRef.current !== null) {
        clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
    } else {
      splash.classList.add('hidden');
      fadeTimerRef.current = setTimeout(() => {
        fadeTimerRef.current = null;
        // ponytail: transition 完成后加 fade-done → index.html CSS 触发 display:none，
        // 避免 WKWebView 在 opacity transition 上偶发的「className 含 hidden 但
        // 元素仍可见」盲区。
        splash.classList.add('fade-done');
        if (onFadeOutRef.current) {
          onFadeOutRef.current();
        }
      }, FADE_OUT_MS);
    }
  }, [visible]);

  // 组件卸载 / visible 再变时清掉淡出 timer
  useEffect(() => {
    return () => {
      if (fadeTimerRef.current !== null) {
        clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
    };
  }, []);

  return null;
};

export default SplashScreen;