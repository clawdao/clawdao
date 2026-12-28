/**
 * DreamingTab/SceneView.tsx — 场景子视图（v1.0.28 U6）。
 *
 * 320px 纯 CSS 睡眠场景（结构参照上游梦境设置面板的常见布局，
 * 样式映射到 ClawDao 主题 token，见 dreaming-scene.css）：
 *   星空（固定点位圆点 + twinkle）+ 月亮 orb + 吉祥物（/logo.svg 呼吸
 *   scale + Zzz 漂浮）+ 洞见气泡（10s 轮播拟人文案，参照
 *   ThinkingIndicator 的轮播先例）+ 底部三阶段状态卡片（Light/REM/Deep
 *   各自 enabled + 下次运行 + 「上次运行」行 + 成功/跳过/失败三色状态点）。
 *
 * 开关关闭 → 整景「已暂停」态（CSS 压暗 + 动画冻结）；从未运行过 →
 * 「空闲」+ 引导文案，三阶段卡片灰显。prefers-reduced-motion 在 CSS 层
 * 禁用全部动画。
 *
 * A11y：星空/月亮/Zzz 装饰层 aria-hidden；轮播气泡不设 aria-live
 * （纯氛围文案，变化不值得打断读屏）。
 */

import React, { useEffect, useState } from 'react';
import type { DreamingStatusData, DreamPhaseView } from '../../../../services/memory/dreaming/status';
import type { DreamingSettings } from '../../../../services/memory/dreaming/types';
import { FrequencySelect } from './FrequencySelect';
import './dreaming-scene.css';

// ── 轮播文案（17 条，中文化拟人表述）─────────────────────────────

const INSIGHT_ROTATE_MS = 10_000;

const INSIGHT_MESSAGES = [
  '正在重新整理记忆阁楼…',
  '正在轻轻索引这一天…',
  '正在培育初现的洞见…',
  '正在酝酿尚未成形的想法…',
  '正在整合记忆…',
  '正在向向量存储轻声低语…',
  '正在把碎片拼成全貌…',
  '正在整理知识图谱…',
  '正在重放今天的对话…',
  '正在将短期记忆编织进长期记忆…',
  '正在整理心智宫殿的碎片…',
  '正在归档零散思绪…',
  '正在连接遥远的线索…',
  '正在将旧上下文窗口化作养分…',
  '正在为潜意识按字母排序…',
  '正在提升有希望的直觉…',
  '正在遗忘无关紧要的噪音…',
] as const;

// ── 星空固定点位 ────────────────────────────────────────────────────────────

const SCENE_STARS = [
  { top: '18%', left: '14%', size: 3, opacity: 0.55, tone: 'soft', delay: '0s' },
  { top: '55%', left: '7%', size: 2, opacity: 0.42, tone: 'soft', delay: '1.1s' },
  { top: '24%', left: '72%', size: 2, opacity: 0.32, tone: 'soft', delay: '0.7s' },
  { top: '66%', left: '94%', size: 2, opacity: 0.28, tone: 'soft', delay: '1.7s' },
  { top: '88%', left: '80%', size: 2, opacity: 0.45, tone: 'soft', delay: '0.3s' },
  { top: '84%', left: '25%', size: 2, opacity: 0.34, tone: 'accent', delay: '1.5s' },
  { top: '42%', left: '31%', size: 3, opacity: 0.55, tone: 'accent', delay: '0.9s' },
  { top: '39%', left: '89%', size: 2, opacity: 0.26, tone: 'soft', delay: '2s' },
] as const;

// ── 格式化 ──────────────────────────────────────────────────────────────────

/** 下次运行：HH:MM（今日/明日）或带日期（周频率）。 */
function formatNextRun(ms: number | null): string {
  if (ms === null) return '—';
  const d = new Date(ms);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay) return `今天 ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `明天 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

/** 上次运行：M/D HH:MM。 */
function formatLastRun(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

const PHASE_LABELS: Record<DreamPhaseView['key'], string> = {
  light: '浅睡 Light',
  rem: 'REM',
  deep: '深睡 Deep',
};

const DOT_CLASS: Record<NonNullable<DreamPhaseView['lastStatus']>, string> = {
  success: 'dreaming-dot-success',
  skipped: 'dreaming-dot-skipped',
  failed: 'dreaming-dot-failed',
};

const STATUS_LABEL: Record<NonNullable<DreamPhaseView['lastStatus']>, string> = {
  success: '成功',
  skipped: '跳过',
  failed: '失败',
};

// ── 子组件 ──────────────────────────────────────────────────────────────────

function StarsLayer() {
  return (
    <div className="dreaming-stars-layer pointer-events-none absolute inset-0" aria-hidden="true">
      {SCENE_STARS.map((star) => (
        <span
          key={`${star.top}-${star.left}`}
          className={`dreaming-scene-star dreaming-scene-star-${star.tone} absolute rounded-full`}
          style={{
            top: star.top,
            left: star.left,
            width: `${star.size}px`,
            height: `${star.size}px`,
            opacity: star.opacity,
            animationDelay: star.delay,
          }}
        />
      ))}
    </div>
  );
}

function Mascot() {
  return (
    <div className="dreaming-mascot" aria-hidden="true">
      <div className="dreaming-mascot-glow" />
      {/* ClawDao 现有资产（public/logo.svg）——不新增二进制资产 */}
      <img className="dreaming-mascot-image" src="/logo.svg" alt="" draggable={false} />
      <span className="dreaming-z dreaming-z-one">z</span>
      <span className="dreaming-z dreaming-z-two">Z</span>
      <span className="dreaming-z dreaming-z-three">Z</span>
    </div>
  );
}

function PhaseCard({ phase }: { phase: DreamPhaseView }) {
  const dimmed = !phase.enabled || phase.lastStatus === null;
  return (
    <div
      className={`dreaming-phase-card inline-flex min-w-[100px] flex-col items-center gap-1 rounded-lg border px-3 py-2 text-xs ${
        dimmed ? 'dreaming-phase-card-disabled' : ''
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span
          className={`h-2 w-2 rounded-full ${
            phase.lastStatus ? DOT_CLASS[phase.lastStatus] : 'dreaming-dot-idle'
          }`}
          aria-hidden="true"
        />
        <span className="dreaming-phase-label font-semibold">{PHASE_LABELS[phase.key]}</span>
      </div>
      <span className="dreaming-phase-time">
        {phase.enabled ? `下次 ${formatNextRun(phase.nextRunAtMs)}` : '已关闭'}
      </span>
      <span className="dreaming-phase-time">
        上次 {formatLastRun(phase.lastRunAt)}
        {phase.lastStatus ? ` · ${STATUS_LABEL[phase.lastStatus]}` : ''}
      </span>
    </div>
  );
}

// ── 主组件 ──────────────────────────────────────────────────────────────────

export interface SceneViewProps {
  status: DreamingStatusData | null;
  settings: DreamingSettings;
  loading: boolean;
  onUpdateSettings: (patch: Partial<DreamingSettings>) => Promise<void>;
}

export const SceneView: React.FC<SceneViewProps> = ({
  status,
  settings,
  loading,
  onUpdateSettings,
}) => {
  const enabled = settings.enabled;
  const [insightIndex, setInsightIndex] = useState(0);

  // 10s 轮播拟人文案（ThinkingIndicator 先例：单 interval + 取模循环 +
  // cleanup）。暂停时冻结——暂停的场景不该有东西在动。
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      setInsightIndex((i) => (i + 1) % INSIGHT_MESSAGES.length);
    }, INSIGHT_ROTATE_MS);
    return () => window.clearInterval(id);
  }, [enabled]);

  const insight = INSIGHT_MESSAGES[insightIndex % INSIGHT_MESSAGES.length];
  const neverRan = status !== null && status.lastRun === null;

  return (
    <div className="space-y-3">
      <div
        className={`dreaming-scene relative h-[320px] overflow-hidden rounded-xl border border-claude-border ${
          enabled ? '' : 'dreaming-scene-paused'
        }`}
      >
        <StarsLayer />
        <div className="dreaming-scene-orb absolute right-[9%] top-[10%] h-12 w-12 rounded-full" aria-hidden="true" />
        <div className="dreaming-scene-orb-haze absolute right-[13%] top-[14%] h-3 w-3 rounded-full blur-sm" aria-hidden="true" />

        {enabled && (
          // 轮播气泡：不设 aria-live（氛围文案，变化不打断读屏）
          <div className="dreaming-insight-bubble absolute left-[8%] top-[8%] z-10 max-w-[min(23rem,42%)] rounded-xl border px-4 py-2.5 text-sm font-medium italic leading-5 backdrop-blur-sm [overflow-wrap:anywhere]">
            {insight}
          </div>
        )}

        <div className="absolute left-1/2 top-[38%] z-10 -translate-x-1/2 -translate-y-1/2">
          <Mascot />
        </div>

        <div className="absolute bottom-[86px] left-0 right-0 z-10 flex flex-col items-center text-center">
          <div className="dreaming-scene-title text-xs font-semibold uppercase tracking-[0.18em]">
            梦境 DREAMING
          </div>
          <div
            className={`mt-2 flex items-center gap-2 text-xs ${
              enabled ? 'dreaming-status-active' : 'dreaming-status-idle'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                enabled ? 'dreaming-dot-success' : 'dreaming-dot-idle'
              }`}
              aria-hidden="true"
            />
            <span>
              {!enabled
                ? '已暂停'
                : status === null
                  ? loading
                    ? '加载中…'
                    : '空闲'
                  : neverRan
                    ? '空闲 · 尚未运行过'
                    : `今日已提升 ${status.promotedToday} 条 · 上次运行 ${formatLastRun(status.lastRun?.at ?? null)}`}
            </span>
          </div>
          {enabled && neverRan && (
            <div className="dreaming-status-idle mt-1 text-[11px]">
              到排程时点会自动运行，可在下方调整频率
            </div>
          )}
        </div>

        <div className="absolute bottom-3 left-0 right-0 z-10 flex flex-wrap justify-center gap-2 px-3">
          {(status?.phases ?? []).map((phase) => (
            <PhaseCard key={phase.key} phase={phase} />
          ))}
        </div>
      </div>

      <FrequencySelect settings={settings} onUpdateSettings={onUpdateSettings} />
    </div>
  );
};
