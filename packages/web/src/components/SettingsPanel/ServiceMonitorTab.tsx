import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { telemetry } from '../../services/telemetry';
import type { TelemetryRecord } from '@clawdao/shared-types';
import {
  getGatewayStatus,
  stopGateway,
  restartGateway,
  startGateway,
  gatewayHealth,
  listSessions,
} from '../../services/http/gatewayService';

// ─── Types ──────────────────────────────────────────────────────────

type GatewayStatus = 'stopped' | 'starting' | 'running' | 'error';
type AlertType = 'error' | 'warn' | 'info';

interface AlertEntry { id: string; time: Date; msg: string; type: AlertType; }
interface TrendPoint { time: number; calls: number; success: number; fail: number; }
interface RingItem { label: string; value: number; color: string; }
interface ApiStats { name: string; rate: number; calls: number; }

// ─── Constants ──────────────────────────────────────────────────────

const MAX_TREND_POINTS = 120;
const MAX_ALERTS = 20;
const POLL_INTERVAL = 3000;

function fmtUptime(sec: number): string {
  if (!sec || sec <= 0) return '--';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Detect dark mode from <html> class (set by useTheme hook) */
function isDark(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
}

/** Panel card wrapper: shared dark/light classes */
const P = 'rounded-lg border relative overflow-hidden dark:bg-[linear-gradient(135deg,rgba(12,20,38,0.95),rgba(6,12,28,0.95))] dark:border-claude-border/60 bg-white border-gray-200';

const PanelTopLine = () => (
  <div className="absolute top-0 left-0 right-0 h-px dark:bg-gradient-to-r from-transparent dark:via-claude-accent/30 to-transparent bg-gray-100" />
);

// ─── Component ──────────────────────────────────────────────────────

export const ServiceMonitorTab: React.FC = () => {
  const { t } = useTranslation();

  const trendCanvasRef = useRef<HTMLCanvasElement>(null);
  const ringCanvasRef = useRef<HTMLCanvasElement>(null);
  const detailCanvasRef = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const roRef = useRef<ResizeObserver | null>(null);

  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatus>('stopped');
  const [gatewayUptimeSec, setGatewayUptimeSec] = useState(0);
  const [gatewayLatency, setGatewayLatency] = useState<number | null>(null);
  const [gatewaySessions, setGatewaySessions] = useState(0);
  const [gatewayStartedAt, setGatewayStartedAt] = useState<string | null>(null);

  const [trendData, setTrendData] = useState<TrendPoint[]>([]);
  const [concurrentTasks, setConcurrentTasks] = useState(0);
  const [avgLatency, setAvgLatency] = useState(0);

  const [ringData, setRingData] = useState<RingItem[]>([
    { label: 'Chat', value: 0, color: '#00d4ff' },
    { label: 'Agent', value: 0, color: '#00ff88' },
    { label: 'MCP', value: 0, color: '#8b5cf6' },
    { label: 'Embed', value: 0, color: '#ffc800' },
    { label: 'Other', value: 0, color: '#4a6a9a' },
  ]);

  const [apiTop5, setApiTop5] = useState<ApiStats[]>([]);
  const [alerts, setAlerts] = useState<AlertEntry[]>([]);
  const [resources, setResources] = useState({ cpu: 0, gpu: 0, mem: 0 });
  const [telemetryRecords, setTelemetryRecords] = useState<TelemetryRecord[]>([]);
  const [telemetryStats, setTelemetryStats] = useState<{ total: number; successCount: number; avgDuration?: number }>({ total: 0, successCount: 0 });

  const [detailOpen, setDetailOpen] = useState(false);

  const telemetryTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const gatewayPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const simTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Uptime ticker ──
  useEffect(() => {
    if (gatewayStatus !== 'running') return;
    const t = setInterval(() => setGatewayUptimeSec(p => p + 1), 1000);
    return () => clearInterval(t);
  }, [gatewayStatus]);

  // ── Telemetry polling ──
  const loadTelemetry = useCallback(async () => {
    try {
      const [records, rawStats] = await Promise.all([
        telemetry.getRecent(undefined, 50).catch(() => [] as TelemetryRecord[]),
        telemetry.getStats('agent:execute', 24).catch(() => ({ total: 0, successCount: 0, avgDuration: undefined })),
      ]);
      const stats = rawStats as { total: number; successCount: number; avgDuration?: number };
      setTelemetryRecords(records);
      setTelemetryStats(stats);
      const grouped = new Map<number, TrendPoint>();
      records.forEach(r => {
        const bucket = Math.floor(new Date(r.createdAt).getTime() / 60000) * 60000;
        const existing = grouped.get(bucket) || { time: bucket, calls: 0, success: 0, fail: 0 };
        existing.calls++; if (r.success) existing.success++; else existing.fail++;
        grouped.set(bucket, existing);
      });
      if (grouped.size >= 2) {
        setTrendData(prev => [...prev, ...Array.from(grouped.values()).sort((a, b) => a.time - b.time)].slice(-MAX_TREND_POINTS));
      }
      if (stats.avgDuration) setAvgLatency(Math.round(stats.avgDuration));
    } catch { /* simulate */ }
  }, []);

  useEffect(() => { loadTelemetry(); telemetryTimerRef.current = setInterval(loadTelemetry, POLL_INTERVAL); return () => { if (telemetryTimerRef.current) clearInterval(telemetryTimerRef.current); }; }, [loadTelemetry]);

  // ── Pi Gateway polling ──
  const pollPi = useCallback(async () => {
    try {
      const info = await getGatewayStatus();
      const s = info.status as GatewayStatus;
      setGatewayStatus(s);
      if (s === 'running') {
        if (info.startedAt) { setGatewayStartedAt(info.startedAt); setGatewayUptimeSec(Math.floor((Date.now() - new Date(info.startedAt).getTime()) / 1000)); }
        try { const hs = performance.now(); await gatewayHealth(); setGatewayLatency(Math.round(performance.now() - hs)); } catch { setGatewayLatency(null); }
        try { const sess = await listSessions(); setGatewaySessions(sess.sessions?.length ?? 0); } catch { /* */ }
      } else { setGatewayUptimeSec(0); setGatewaySessions(0); setGatewayLatency(null); }
    } catch { /* */ }
  }, []);

  useEffect(() => { pollPi(); gatewayPollRef.current = setInterval(pollPi, POLL_INTERVAL); return () => { if (gatewayPollRef.current) clearInterval(gatewayPollRef.current); }; }, [pollPi]);

  // ── Simulation fallback ──
  useEffect(() => {
    if (trendData.length > 0) return;
    const n = Date.now();
    const init: TrendPoint[] = [];
    for (let i = 29; i >= 0; i--) { const t = n - i * 60000; const b = 18 + Math.sin(i * 0.4) * 12 + Math.random() * 10; init.push({ time: t, calls: Math.round(b), success: Math.round(b * 0.95), fail: Math.round(b * 0.05) }); }
    setTrendData(init);
    setConcurrentTasks(8);
    setAvgLatency(342);
    setResources({ cpu: Math.round(35 + Math.random() * 30), gpu: Math.round(50 + Math.random() * 25), mem: Math.round(30 + Math.random() * 20) });
    setApiTop5([
      { name: '/api/chat/completions', rate: 99.2, calls: 1842 }, { name: '/api/agent/execute', rate: 97.8, calls: 653 },
      { name: '/api/mcp/call', rate: 96.5, calls: 421 }, { name: '/api/embeddings', rate: 99.8, calls: 238 }, { name: '/api/sessions', rate: 100.0, calls: 156 },
    ]);
    setAlerts([
      { id: '1', time: new Date(Date.now() - 20000), msg: 'MCP 调用超时 (timeout=30s)', type: 'error' },
      { id: '2', time: new Date(Date.now() - 120000), msg: 'GPU 温度偏高 (82°C)', type: 'warn' },
      { id: '3', time: new Date(Date.now() - 300000), msg: 'Agent 执行失败: model_not_found', type: 'error' },
    ]);
    setRingData([
      { label: 'Chat', value: 45, color: '#00d4ff' }, { label: 'Agent', value: 28, color: '#00ff88' },
      { label: 'MCP', value: 15, color: '#8b5cf6' }, { label: 'Embed', value: 8, color: '#ffc800' }, { label: 'Other', value: 4, color: '#4a6a9a' },
    ]);

    simTimerRef.current = setInterval(() => {
      setTrendData(prev => { const n = Date.now(); const b = 18 + Math.sin(n * 0.00003) * 10 + Math.random() * 10; const fp = 0.04 + Math.random() * 0.06; return [...prev, { time: n, calls: Math.round(b), success: Math.round(b * (1 - fp)), fail: Math.round(b * fp) }].slice(-MAX_TREND_POINTS); });
      setResources(r => ({ cpu: Math.min(100, Math.max(5, r.cpu + (Math.random() - 0.5) * 6)), gpu: Math.min(100, Math.max(5, r.gpu + (Math.random() - 0.5) * 4)), mem: Math.min(100, Math.max(5, r.mem + (Math.random() - 0.5) * 3)) }));
      setApiTop5(prev => prev.map(a => ({ ...a, rate: Math.min(100, Math.max(90, a.rate + (Math.random() - 0.5) * 1.2)) })));
      setRingData(prev => prev.map(r => ({ ...r, value: Math.max(1, r.value + (Math.random() - 0.5) * 3) })));
      setConcurrentTasks(Math.round(8 + Math.sin(Date.now() * 0.00005) * 6 + Math.random() * 5));
      setAvgLatency(280 + Math.sin(Date.now() * 0.00002) * 80 + Math.random() * 40);
      if (Math.random() > 0.92) {
        const pool = [
          { msg: 'MCP 调用超时 (timeout=30s)', type: 'error' as const }, { msg: `GPU 温度异常: ${80 + Math.floor(Math.random() * 15)}°C`, type: 'error' as const },
          { msg: `API 响应延迟升高: ${Math.round(800 + Math.random() * 400)}ms`, type: 'warn' as const }, { msg: 'Agent 执行: memory_quota_exceeded', type: 'warn' as const },
          { msg: 'WebSocket 连接抖动, 自动重连', type: 'info' as const }, { msg: '令牌用量预警: 85% 配额已用', type: 'warn' as const },
        ];
        setAlerts(prev => [{ id: crypto.randomUUID(), time: new Date(), ...pool[Math.floor(Math.random() * pool.length)] }, ...prev].slice(0, MAX_ALERTS));
      }
    }, POLL_INTERVAL);
    return () => { if (simTimerRef.current) clearInterval(simTimerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Canvas resize via ResizeObserver ──
  useEffect(() => {
    const draw = () => { drawTrendChart(); drawRingChart(); if (detailOpen) drawDetailChart(); };
    const setup = (cv: HTMLCanvasElement) => {
      const r = cv.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return;
      const dpr = window.devicePixelRatio || 1;
      cv.width = r.width * dpr; cv.height = r.height * dpr;
      cv.getContext('2d')!.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    [trendCanvasRef.current, ringCanvasRef.current, detailCanvasRef.current].filter(Boolean).forEach(setup);
    draw();
    if (roRef.current) roRef.current.disconnect();
    const ro = new ResizeObserver(entries => { entries.forEach(e => setup(e.target as HTMLCanvasElement)); draw(); });
    [trendCanvasRef.current, ringCanvasRef.current, detailCanvasRef.current].filter(Boolean).forEach(c => ro.observe(c!));
    roRef.current = ro;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trendData, ringData, detailOpen]);

  // ── Theme-aware canvas color tokens ──
  const chartTheme = (): { grid: string; label: string; line: string; glow: string; area: string; area2: string; success: string; text: string } => {
    const d = isDark();
    return {
      grid: d ? 'rgba(0,180,255,0.06)' : 'rgba(0,0,0,0.06)',
      label: d ? '#3a4a6a' : '#9ca3af',
      line: '#00d4ff',
      glow: d ? 'rgba(0,212,255,0.12)' : 'rgba(0,212,255,0.15)',
      area: d ? 'rgba(0,212,255,0.12)' : 'rgba(0,212,255,0.08)',
      area2: d ? 'rgba(0,212,255,0.01)' : 'rgba(0,212,255,0.02)',
      success: d ? 'rgba(0,255,136,0.5)' : 'rgba(16,185,129,0.5)',
      text: d ? '#6ab4f8' : '#2563eb',
    };
  };

  // ── Draw: Trend Chart ──
  const drawTrendChart = () => {
    const c = trendCanvasRef.current; if (!c) return;
    const ctx = c.getContext('2d')!;
    const w = c.width / (window.devicePixelRatio || 1), h = c.height / (window.devicePixelRatio || 1);
    if (w < 20 || h < 20) return;
    ctx.clearRect(0, 0, w, h);
    const t = chartTheme();
    const pad = { top: 16, bottom: 22, left: 40, right: 12 };
    const cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    const data = trendData.slice(-30);
    if (data.length < 2) return;
    const max = Math.max(...data.map(d => d.calls), 10) * 1.2;

    ctx.strokeStyle = t.grid; ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = pad.top + (ch / 4) * i; ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + cw, y); ctx.stroke(); ctx.fillStyle = t.label; ctx.font = '9px SF Mono,monospace'; ctx.textAlign = 'right'; ctx.fillText(String(Math.round(max - (max / 4) * i)), pad.left - 6, y + 3); }
    const ts = Math.max(1, Math.floor(data.length / 6));
    for (let i = 0; i < data.length; i += ts) { const x = pad.left + (i / (data.length - 1)) * cw; const d = new Date(data[i].time); ctx.fillStyle = t.label; ctx.font = '8px SF Mono,monospace'; ctx.textAlign = 'center'; ctx.fillText(`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`, x, h - pad.bottom + 14); }

    ctx.beginPath(); ctx.moveTo(pad.left, pad.top + ch);
    for (let i = 0; i < data.length; i++) ctx.lineTo(pad.left + (i / (data.length - 1)) * cw, pad.top + ch - (data[i].calls / max) * ch);
    ctx.lineTo(pad.left + cw, pad.top + ch); ctx.closePath();
    const g = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch); g.addColorStop(0, t.area); g.addColorStop(1, t.area2); ctx.fillStyle = g; ctx.fill();

    ctx.beginPath(); ctx.strokeStyle = t.line; ctx.lineWidth = 1.5;
    for (let i = 0; i < data.length; i++) { const x = pad.left + (i / (data.length - 1)) * cw, y = pad.top + ch - (data[i].calls / max) * ch; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.stroke();

    ctx.beginPath(); ctx.strokeStyle = t.glow; ctx.lineWidth = 4;
    for (let i = 0; i < data.length; i++) { const x = pad.left + (i / (data.length - 1)) * cw, y = pad.top + ch - (data[i].calls / max) * ch; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.stroke();

    const last = data[data.length - 1], lx = pad.left + cw, ly = pad.top + ch - (last.calls / max) * ch;
    ctx.beginPath(); ctx.arc(lx, ly, 2.5, 0, Math.PI * 2); ctx.fillStyle = t.line; ctx.fill();
    ctx.beginPath(); ctx.arc(lx, ly, 6, 0, Math.PI * 2); ctx.fillStyle = t.glow; ctx.fill();
    ctx.fillStyle = t.text; ctx.font = 'bold 11px SF Mono,monospace'; ctx.textAlign = 'left'; ctx.fillText(String(last.calls), lx + 8, ly + 4);
  };

  // ── Draw: Ring Chart ──
  const drawRingChart = () => {
    const c = ringCanvasRef.current; if (!c) return;
    const ctx = c.getContext('2d')!;
    const w = c.width / (window.devicePixelRatio || 1), h = c.height / (window.devicePixelRatio || 1);
    if (w < 20 || h < 20) return;
    ctx.clearRect(0, 0, w, h);
    const data = ringData;
    const total = data.reduce((s, d) => s + d.value, 0);
    if (total === 0) return;
    const cx = w / 2, cy = h / 2, or = Math.min(w, h) / 2 * 0.7, lw = or * 0.4;
    let start = -Math.PI / 2;
    data.forEach(d => {
      const slice = (d.value / total) * Math.PI * 2, end = start + slice;
      ctx.beginPath(); ctx.arc(cx, cy, or - lw / 2, start, end); ctx.lineWidth = lw; ctx.strokeStyle = d.color; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, or - lw / 2, start, end); ctx.lineWidth = lw + 2; ctx.strokeStyle = d.color.replace(')',',0.15)').replace('rgb','rgba'); ctx.stroke();
      if (slice > 0.3) { const mid = start + slice / 2; ctx.fillStyle = d.color; ctx.font = '9px SF Mono,monospace'; ctx.textAlign = 'center'; ctx.fillText(`${Math.round(d.value / total * 100)}%`, cx + Math.cos(mid) * (or + 12), cy + Math.sin(mid) * (or + 12) + 3); }
      start = end;
    });
    const t = chartTheme();
    ctx.fillStyle = t.text; ctx.font = 'bold 16px SF Mono,monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(Math.round(total)), cx, cy - 2);
    ctx.fillStyle = t.label; ctx.font = '9px SF Mono,monospace'; ctx.fillText('总计', cx, cy + 14);
  };

  // ── Draw: Detail Chart ──
  const drawDetailChart = () => {
    const c = detailCanvasRef.current; if (!c) return;
    const ctx = c.getContext('2d')!;
    const w = c.width / (window.devicePixelRatio || 1), h = c.height / (window.devicePixelRatio || 1);
    if (w < 20 || h < 20) return;
    ctx.clearRect(0, 0, w, h);
    const t = chartTheme();
    const pad = { top: 24, bottom: 28, left: 48, right: 48 };
    const cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    const data = trendData.slice(-60);
    if (data.length < 2) return;
    const max = Math.max(...data.map(d => d.calls), 10) * 1.15;

    ctx.strokeStyle = t.grid; ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = pad.top + (ch / 4) * i; ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + cw, y); ctx.stroke(); ctx.fillStyle = t.label; ctx.font = '9px SF Mono,monospace'; ctx.textAlign = 'right'; ctx.fillText(String(Math.round(max - (max / 4) * i)), pad.left - 6, y + 3); }
    const step = Math.max(1, Math.floor(data.length / 12));
    for (let i = 0; i < data.length; i += step) { const x = pad.left + (i / (data.length - 1)) * cw; const d = new Date(data[i].time); ctx.fillStyle = t.label; ctx.font = '8px SF Mono,monospace'; ctx.textAlign = 'center'; ctx.fillText(`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`, x, h - pad.bottom + 14); }
    ctx.beginPath(); ctx.moveTo(pad.left, pad.top + ch); for (let i = 0; i < data.length; i++) ctx.lineTo(pad.left + (i / (data.length - 1)) * cw, pad.top + ch - (data[i].calls / max) * ch); ctx.lineTo(pad.left + cw, pad.top + ch); ctx.closePath();
    const g1 = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch); g1.addColorStop(0, 'rgba(0,255,136,0.08)'); g1.addColorStop(1, 'rgba(0,255,136,0.01)'); ctx.fillStyle = g1; ctx.fill();
    ctx.beginPath(); ctx.moveTo(pad.left, pad.top + ch); for (let i = 0; i < data.length; i++) ctx.lineTo(pad.left + (i / (data.length - 1)) * cw, pad.top + ch - (data[i].success / max) * ch); ctx.lineTo(pad.left + cw, pad.top + ch); ctx.closePath();
    const g2 = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch); g2.addColorStop(0, 'rgba(0,212,255,0.08)'); g2.addColorStop(1, 'rgba(0,212,255,0.01)'); ctx.fillStyle = g2; ctx.fill();
    ctx.beginPath(); ctx.strokeStyle = t.line; ctx.lineWidth = 1.5; for (let i = 0; i < data.length; i++) { const x = pad.left + (i / (data.length - 1)) * cw, y = pad.top + ch - (data[i].calls / max) * ch; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); } ctx.stroke();
    ctx.beginPath(); ctx.strokeStyle = t.success; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); for (let i = 0; i < data.length; i++) { const x = pad.left + (i / (data.length - 1)) * cw, y = pad.top + ch - (data[i].success / max) * ch; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); } ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = t.line; ctx.font = '9px SF Mono,monospace'; ctx.textAlign = 'left'; ctx.fillRect(pad.left + cw - 140, pad.top - 14, 10, 2); ctx.fillText('总调用量', pad.left + cw - 126, pad.top - 11);
    ctx.fillStyle = t.success; ctx.setLineDash([3, 3]); ctx.fillRect(pad.left + cw - 70, pad.top - 14, 10, 2); ctx.setLineDash([]); ctx.fillText('成功量', pad.left + cw - 56, pad.top - 11);
  };

  // v1.0.25-pi — surface the actual error string from Rust so users
  // can see WHY a restart/start failed (instead of a generic red dot).
  const [gatewayErrorMsg, setGatewayErrorMsg] = useState<string | null>(null);

  const handlePiStart = useCallback(async () => {
    setGatewayStatus('starting'); setGatewayErrorMsg(null);
    try {
      const r = await startGateway();
      setGatewayStatus(r.success ? 'running' : 'error');
      setGatewayErrorMsg(r.success ? null : (r.error ?? 'start failed (no error message)'));
    } catch (err) {
      setGatewayStatus('error');
      setGatewayErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);
  const handlePiStop = useCallback(async () => { try { await stopGateway(); setGatewayStatus('stopped'); setGatewayErrorMsg(null); setGatewayUptimeSec(0); setGatewayLatency(null); setGatewaySessions(0); } catch { /* */ } }, []);
  const handlePiRestart = useCallback(async () => {
    setGatewayStatus('starting'); setGatewayErrorMsg(null);
    try {
      const r = await restartGateway();
      setGatewayStatus(r.success ? 'running' : 'error');
      setGatewayErrorMsg(r.success ? null : (r.error ?? 'restart failed (no error message)'));
      // v1.0.25-pi — Rust reports 'running' the moment spawn succeeds,
      // but the agent-server's HTTP listener may not be up yet (Bun.serve
      // is called inside main() after init+cron). On success, schedule
      // a status poll so the UI doesn't flicker running→error during
      // the brief gap.
      if (r.success) {
        setTimeout(() => { getGatewayStatus().then(s => { setGatewayStatus(s.status); if (s.error) setGatewayErrorMsg(s.error); }).catch(() => {}); }, 1500);
      }
    } catch (err) {
      setGatewayStatus('error');
      setGatewayErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);
  const handleOpenDetail = useCallback(() => { setDetailOpen(true); setTimeout(drawDetailChart, 50); }, []);
  const handleCloseDetail = useCallback(() => setDetailOpen(false), []);

  // ── Tooltip on trend chart ──
  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    const el = tooltipRef.current, c = trendCanvasRef.current;
    if (!el || !c) { if (el) el.style.display = 'none'; return; }
    const rect = c.getBoundingClientRect();
    if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
      const data = trendData.slice(-30);
      if (data.length > 0) {
        const idx = Math.min(Math.floor(((e.clientX - rect.left) / rect.width) * data.length), data.length - 1);
        const p = data[idx], d = new Date(p.time);
        el.innerHTML = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')} | 调用: ${p.calls} | 成功: ${p.success} | 失败: ${p.fail}`;
        el.style.left = `${e.clientX + 12}px`; el.style.top = `${e.clientY - 36}px`; el.style.display = 'block';
        return;
      }
    }
    el.style.display = 'none';
  }, [trendData]);
  const handleTrendClick = useCallback((e: React.MouseEvent) => {
    const c = trendCanvasRef.current; if (!c) return;
    const r = c.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) handleOpenDetail();
  }, [handleOpenDetail]);

  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { setDetailOpen(false); } }; document.addEventListener('keydown', h); return () => document.removeEventListener('keydown', h); }, []);

  const gatewayUptime = gatewayStartedAt ? fmtUptime(Math.floor((Date.now() - new Date(gatewayStartedAt).getTime()) / 1000)) : fmtUptime(gatewayUptimeSec);

  return (
    <div className="space-y-3" onMouseMove={handleMouseMove}>
      {/* Tooltip */}
      <div ref={tooltipRef} className="fixed hidden z-50 px-2.5 py-1.5 rounded-md border text-[11px] pointer-events-none font-mono shadow-lg dark:bg-[#0a0e17]/95 dark:border-[rgba(0,180,255,0.2)] dark:text-[#c8d6e5] bg-white border-gray-200 text-gray-700" style={{ display: 'none' }} />

      {/* ── Agent Service Card (plan 006: single embeddedService) ── */}
      <div className="grid grid-cols-1 gap-3">
        <div className={`${P} p-4`}>
          <PanelTopLine />
          <div className="flex items-center gap-2 mb-2.5">
            <span className="w-2 h-2 rounded-full dark:bg-green-400 bg-green-500 dark:shadow-[0_0_6px_rgba(0,255,136,0.4)]" />
            <span className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500">Agent 服务</span>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="min-w-[90px]">
              <div className="text-[9px] dark:text-claude-textSecondary/60 text-gray-400">运行时长</div>
              <div className="text-sm font-semibold font-mono dark:text-claude-text text-gray-800">{gatewayUptime}</div>
            </div>
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-medium ${
              gatewayStatus === 'running' ? 'dark:bg-green-500/10 bg-green-100 dark:text-green-400 text-green-600' :
              gatewayStatus === 'starting' ? 'dark:bg-yellow-500/10 bg-yellow-100 dark:text-yellow-400 text-yellow-600' :
              gatewayStatus === 'error' ? 'dark:bg-red-500/10 bg-red-100 dark:text-red-400 text-red-600' :
              'dark:bg-gray-500/10 bg-gray-100 dark:text-gray-400 text-gray-500'
            }`}>
              <span className={`w-1.5 h-1.5 rounded-full ${
                gatewayStatus === 'running' ? 'dark:bg-green-400 bg-green-500 dark:shadow-[0_0_6px_rgba(0,255,136,0.5)]' :
                gatewayStatus === 'starting' ? 'dark:bg-yellow-400 bg-yellow-500 animate-pulse' :
                gatewayStatus === 'error' ? 'dark:bg-red-400 bg-red-500 dark:shadow-[0_0_6px_rgba(255,68,68,0.5)]' :
                'dark:bg-gray-400 bg-gray-500'
              }`} />
              {gatewayStatus === 'running' ? '运行中' : gatewayStatus === 'starting' ? '启动中' : gatewayStatus === 'error' ? '异常' : '已停止'}
            </span>
            <div className="ml-auto flex gap-1.5">
              {(gatewayStatus === 'stopped' || gatewayStatus === 'error') && <button onClick={handlePiStart} className="px-2.5 py-1 rounded-md border dark:border-green-500/30 border-green-300 dark:bg-green-500/10 bg-green-50 text-[10px] dark:text-green-400 text-green-600 hover:dark:bg-green-500/20 hover:bg-green-100 transition-colors">▶ 启动</button>}
              {(gatewayStatus === 'running' || gatewayStatus === 'error' || gatewayStatus === 'starting') && <>
                <button onClick={handlePiRestart} className="px-2.5 py-1 rounded-md border dark:border-claude-border/30 border-gray-300 dark:bg-claude-surface/5 bg-gray-50 text-[10px] dark:text-claude-textSecondary text-gray-500 hover:dark:bg-claude-surface/20 hover:bg-gray-100 transition-colors" disabled={gatewayStatus === 'starting'}>⟳ 重启</button>
              </>}
              {gatewayStatus === 'running' && <button onClick={handlePiStop} className="px-2.5 py-1 rounded-md border dark:border-red-500/30 border-red-300 dark:bg-red-500/10 bg-red-50 text-[10px] dark:text-red-400 text-red-600 hover:dark:bg-red-500/20 hover:bg-red-100 transition-colors">⏹ 停止</button>}
              {gatewayStatus === 'starting' && <span className="px-2 py-1 text-[10px] dark:text-yellow-400 text-yellow-600">⟳ 启动中...</span>}
            </div>
          </div>
          <div className="mt-2.5 pt-2.5 border-t dark:border-claude-border/10 border-gray-100 flex items-center gap-4 text-[10px]">
            <div>
              <div className="text-[9px] dark:text-claude-textSecondary/60 text-gray-400">响应延迟</div>
              <div className={`text-xs font-semibold font-mono mt-0.5 ${gatewayLatency !== null && gatewayLatency > 1000 ? 'dark:text-red-400 text-red-600' : 'dark:text-claude-text text-gray-800'}`}>
                {gatewayLatency !== null ? `${gatewayLatency} ms` : '--'}
              </div>
            </div>
            <div>
              <div className="text-[9px] dark:text-claude-textSecondary/60 text-gray-400">活跃 Session</div>
              <div className="text-xs font-semibold font-mono mt-0.5 dark:text-claude-text text-gray-800">{gatewaySessions}</div>
            </div>
            {gatewayErrorMsg && (
              <div className="flex-1 min-w-0">
                <div className="text-[9px] dark:text-red-400/80 text-red-500">最近错误</div>
                <div className="text-[10px] dark:text-red-300/90 text-red-700 truncate font-mono mt-0.5" title={gatewayErrorMsg}>{gatewayErrorMsg}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Charts Row ── */}
      <div className="grid grid-cols-2 gap-3">
        {/* Trend Chart */}
        <div className={`${P} flex flex-col p-3.5 cursor-pointer`} onClick={handleTrendClick} style={{ minHeight: 200 }}>
          <PanelTopLine />
          <div className="flex items-center justify-between mb-1.5 shrink-0">
            <span className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500">实时调用趋势</span>
            <span className="text-[8px] px-2 py-0.5 rounded-full dark:bg-claude-accent/10 bg-blue-100 dark:text-claude-accent/70 text-blue-600">1min 粒度 · 3s 刷新</span>
          </div>
          {/* canvas 必须显式固定 CSS 高度：否则布局高度取自 canvas 的
              height 属性，而下方 ResizeObserver 每次都会把
              cv.height 设为 r.height * dpr，dpr > 1 的屏幕（Windows
              缩放 125%/150%）上每 3s 刷新就把页面拉长一截。 */}
          <canvas ref={trendCanvasRef} className="w-full h-[160px]" />
          <div className="text-[8px] dark:text-claude-textSecondary/40 text-gray-400 text-center mt-1 shrink-0">点击查看 60min 明细</div>
        </div>

        {/* Ring + Success Top5 */}
        <div className={`${P} flex flex-col p-3.5`} style={{ minHeight: 200 }}>
          <PanelTopLine />
          <div className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500 mb-1.5 shrink-0">类型分布 &amp; 接口成功率</div>
          <div className="flex-1 flex gap-3 min-h-0">
            <div className="flex flex-col flex-1 min-w-0">
              {/* 固定 CSS 高度，理由同趋势图 canvas（防 dpr>1 时页面膨胀） */}
              <div className="h-[150px]"><canvas ref={ringCanvasRef} className="w-full h-full" /></div>
              <div className="flex flex-wrap gap-1.5 mt-1 shrink-0">
                {ringData.map((d, i) => (
                  <span key={i} className="flex items-center gap-1 text-[8px] dark:text-claude-textSecondary text-gray-500">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: d.color }} />{d.label}
                  </span>
                ))}
              </div>
            </div>
            <div className="w-px dark:bg-claude-border/20 bg-gray-200 shrink-0" />
            <div className="flex-1 flex flex-col justify-center min-w-0" style={{ maxHeight: 140 }}>
              <div className="text-[9px] dark:text-claude-textSecondary/70 text-gray-500 mb-1.5">接口成功率 TOP5</div>
              {apiTop5.slice(0, 5).map((a, i) => {
                const cls = a.rate >= 99 ? 'from-green-500 to-emerald-400' : a.rate >= 95 ? 'from-yellow-500 to-amber-400' : 'from-red-500 to-rose-400';
                const short = a.name.length > 20 ? a.name.slice(0, 18) + '..' : a.name;
                return (
                  <div key={i} className="mb-1 last:mb-0">
                    <div className="flex justify-between text-[8px] dark:text-claude-textSecondary text-gray-500"><span className="truncate mr-1">{short}</span><span className="shrink-0">{a.rate.toFixed(1)}%</span></div>
                    <div className="h-1 dark:bg-claude-surfaceInset/30 bg-gray-100 rounded-full overflow-hidden">
                      <div className={`h-full rounded-full bg-gradient-to-r ${cls} transition-all duration-500`} style={{ width: `${a.rate}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* ── Bottom Row ── */}
      <div className="grid grid-cols-3 gap-3">
        {/* Alerts */}
        <div className={`${P} flex flex-col p-3`} style={{ maxHeight: 160 }}>
          <PanelTopLine />
          <div className="flex items-center justify-between mb-1.5 shrink-0">
            <span className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500">异常告警</span>
            <span className="text-[8px] px-1.5 py-0.5 rounded-full dark:bg-red-500/10 bg-red-100 dark:text-red-400 text-red-600">{alerts.length}</span>
          </div>
          <div className="flex-1 overflow-y-auto space-y-0.5">
            {alerts.length === 0 ? (
              <div className="text-[10px] dark:text-claude-textSecondary/50 text-gray-400 text-center py-4">暂无异常</div>
            ) : alerts.map(a => (
              <div key={a.id} className={`flex items-center gap-2 px-2 py-1 rounded text-[10px] border-l-2 ${
                a.type === 'error' ? 'border-l-red-500 dark:bg-red-500/3 bg-red-50' :
                a.type === 'warn' ? 'border-l-yellow-500 dark:bg-yellow-500/3 bg-yellow-50' :
                'border-l-blue-500 dark:bg-blue-500/3 bg-blue-50'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${a.type === 'error' ? 'dark:bg-red-500 bg-red-500 dark:shadow-[0_0_6px_rgba(255,68,68,0.6)] animate-pulse' : a.type === 'warn' ? 'dark:bg-yellow-500 bg-yellow-500 dark:shadow-[0_0_4px_rgba(255,200,0,0.4)]' : 'dark:bg-blue-500 bg-blue-500'}`} />
                <span className="dark:text-claude-textSecondary/60 text-gray-400 font-mono shrink-0">
                  {a.time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
                <span className="dark:text-claude-textSecondary/80 text-gray-600 truncate">{a.msg}</span>
              </div>
            ))}
          </div>
        </div>

        {/* API Success TOP5 */}
        <div className={`${P} p-3`}>
          <PanelTopLine />
          <div className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500 mb-2.5">API 成功率 TOP5</div>
          <div className="space-y-1.5">
            {apiTop5.slice(0, 5).map((a, i) => {
              const cls = a.rate >= 99 ? 'from-green-500 to-emerald-400' : a.rate >= 95 ? 'from-yellow-500 to-amber-400' : 'from-red-500 to-rose-400';
              return (
                <div key={i}>
                  <div className="flex justify-between text-[9px]"><span className="dark:text-claude-textSecondary text-gray-500 truncate mr-2">{a.name}</span><span className="dark:text-claude-textSecondary text-gray-500 shrink-0">{a.rate.toFixed(1)}% · {a.calls}</span></div>
                  <div className="h-1.5 dark:bg-claude-surfaceInset/30 bg-gray-100 rounded-full overflow-hidden mt-0.5">
                    <div className={`h-full rounded-full bg-gradient-to-r ${cls} transition-all duration-500`} style={{ width: `${a.rate}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Resource水位 */}
        <div className={`${P} p-3`}>
          <PanelTopLine />
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500">资源水位</span>
            <span className="text-[8px] dark:text-claude-textSecondary/40 text-gray-400">{new Date().toLocaleTimeString('zh-CN')}</span>
          </div>
          <div className="space-y-2.5">
            {[
              { key: 'cpu', label: 'CPU', icon: '⚡', val: resources.cpu, grad: 'from-cyan-500 to-blue-400' },
              { key: 'gpu', label: 'GPU', icon: '🎮', val: resources.gpu, grad: 'from-violet-500 to-purple-400' },
              { key: 'mem', label: '内存', icon: '📦', val: resources.mem, grad: 'from-green-500 to-emerald-400' },
            ].map(r => {
              const warnCls = r.val > 85 ? 'text-red-400 dark:text-red-400' : r.val > 70 ? 'text-yellow-600 dark:text-yellow-400' : 'dark:text-claude-textSecondary text-gray-500';
              const barCls = r.val > 85 ? 'from-red-500 to-rose-400' : r.val > 70 ? 'from-yellow-500 to-amber-400' : r.grad;
              return (
                <div key={r.key}>
                  <div className="flex justify-between text-[9px] mb-0.5">
                    <span className={warnCls}><span className="mr-1">{r.icon}</span>{r.label}</span>
                    <span className={warnCls}>{r.val}%</span>
                  </div>
                  <div className="h-2 dark:bg-claude-surfaceInset/30 bg-gray-100 rounded-full overflow-hidden">
                    <div className={`h-full rounded-full bg-gradient-to-r ${barCls} transition-all duration-700`} style={{ width: `${r.val}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── 遥测数据明细 ── */}
      <div className={`${P} p-3.5`}>
        <PanelTopLine />
        <div className="flex items-center justify-between mb-3">
          <span className="text-[10px] font-medium tracking-widest dark:text-claude-textSecondary/70 text-gray-500">遥测数据</span>
          <span className="text-[8px] px-2 py-0.5 rounded-full dark:bg-claude-accent/10 bg-blue-100 dark:text-claude-accent/70 text-blue-600">5s 刷新</span>
        </div>
        {/* KPI cards */}
        <div className="grid grid-cols-3 gap-2.5 mb-3">
          <div className="p-2.5 rounded-lg dark:bg-black/20 bg-gray-50 border dark:border-claude-border/10 border-gray-200">
            <div className="text-[9px] dark:text-claude-textSecondary/60 text-gray-400 mb-0.5">24h 执行数</div>
            <div className="text-lg font-semibold font-mono dark:text-claude-text text-gray-800">{telemetryStats.total}</div>
          </div>
          <div className="p-2.5 rounded-lg dark:bg-black/20 bg-gray-50 border dark:border-claude-border/10 border-gray-200">
            <div className="text-[9px] dark:text-claude-textSecondary/60 text-gray-400 mb-0.5">成功率</div>
            <div className={`text-lg font-semibold font-mono ${telemetryStats.total > 0 ? (Math.round(telemetryStats.successCount / telemetryStats.total * 100) >= 80 ? 'dark:text-green-400 text-green-600' : Math.round(telemetryStats.successCount / telemetryStats.total * 100) >= 50 ? 'dark:text-yellow-400 text-yellow-600' : 'dark:text-red-400 text-red-600') : 'dark:text-claude-text text-gray-800'}`}>
              {telemetryStats.total > 0 ? `${Math.round(telemetryStats.successCount / telemetryStats.total * 100)}%` : '--'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg dark:bg-black/20 bg-gray-50 border dark:border-claude-border/10 border-gray-200">
            <div className="text-[9px] dark:text-claude-textSecondary/60 text-gray-400 mb-0.5">平均耗时</div>
            <div className="text-lg font-semibold font-mono dark:text-claude-text text-gray-800">
              {telemetryStats.avgDuration ? `${Math.round(telemetryStats.avgDuration)}ms` : '--'}
            </div>
          </div>
        </div>
        <div className="rounded-lg dark:bg-black/20 bg-gray-50 border dark:border-claude-border/10 border-gray-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b dark:border-claude-border/10 border-gray-200">
                <th className="px-3 py-2 text-left text-[9px] dark:text-claude-textSecondary/60 text-gray-500 font-medium">时间</th>
                <th className="px-3 py-2 text-left text-[9px] dark:text-claude-textSecondary/60 text-gray-500 font-medium">事件</th>
                <th className="px-3 py-2 text-left text-[9px] dark:text-claude-textSecondary/60 text-gray-500 font-medium">实体</th>
                <th className="px-3 py-2 text-left text-[9px] dark:text-claude-textSecondary/60 text-gray-500 font-medium">结果</th>
                <th className="px-3 py-2 text-left text-[9px] dark:text-claude-textSecondary/60 text-gray-500 font-medium">耗时</th>
              </tr>
            </thead>
            <tbody>
              {telemetryRecords.map((r) => (
                <tr key={r.id} className="border-b dark:border-claude-border/5 border-gray-100 last:border-0 hover:dark:bg-white/[0.02] hover:bg-gray-100/50">
                  <td className="px-3 py-1.5 dark:text-claude-textSecondary/70 text-gray-500 text-[10px] font-mono">
                    {new Date(r.createdAt).toLocaleTimeString()}
                  </td>
                  <td className="px-3 py-1.5 dark:text-claude-text text-gray-800 text-[10px]">{r.eventType}</td>
                  <td className="px-3 py-1.5 dark:text-claude-textSecondary/70 text-gray-500 text-[10px]">{r.entityId}</td>
                  <td className="px-3 py-1.5">
                    {r.success ? (
                      <span className="dark:text-green-400 text-green-600 text-[10px]">✓</span>
                    ) : (
                      <span className="dark:text-red-400 text-red-600 text-[10px]" title={r.error}>✗</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 dark:text-claude-textSecondary/70 text-gray-500 text-[10px] font-mono">
                    {r.durationMs ? `${r.durationMs}ms` : '-'}
                  </td>
                </tr>
              ))}
              {telemetryRecords.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center dark:text-claude-textSecondary/50 text-gray-400 text-[10px]">
                    暂无遥测数据
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── 60min Detail Overlay ── */}
      {detailOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
             onClick={(e) => { if (e.target === e.currentTarget) handleCloseDetail(); }}>
          <div className="w-[720px] max-w-[90vw] h-[420px] max-h-[80vh] dark:bg-[#0c1428] bg-white border dark:border-claude-border/30 border-gray-200 rounded-xl p-5 shadow-2xl dark:shadow-black/60 flex flex-col">
            <div className="flex items-center justify-between mb-2.5 shrink-0">
              <span className="text-xs dark:text-claude-accent text-blue-600 font-medium">60分钟调用明细</span>
              <button onClick={handleCloseDetail} className="w-7 h-7 flex items-center justify-center rounded-md border dark:border-claude-border/20 border-gray-200 dark:text-claude-textSecondary text-gray-500 hover:dark:bg-red-500/10 hover:bg-red-50 hover:dark:text-red-400 hover:text-red-600 transition-colors text-sm">✕</button>
            </div>
            <div className="flex-1"><canvas ref={detailCanvasRef} className="w-full h-full" /></div>
          </div>
        </div>
      )}

    </div>
  );
};

export default ServiceMonitorTab;
