import React, { useRef, useEffect, useCallback, useState, forwardRef, useImperativeHandle } from 'react';

export interface FireworksGameHandle {
  launchAll: () => void;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alpha: number;
  decay: number;
  color: string;
  size: number;
  trail: { x: number; y: number }[];
}

interface Rocket {
  x: number;
  y: number;
  targetY: number;
  vx: number;
  vy: number;
  color: string;
  trail: { x: number; y: number }[];
  type: FireworkType;
}

type FireworkType = 'sphere' | 'ring' | 'heart' | 'burst' | 'willow';

const GRAVITY = 0.08;
const FRICTION = 0.96;
const COLORS = [
  '#FF4757', '#FF6348', '#FFA502', '#FFD700', '#2ED573',
  '#1E90FF', '#3742FA', '#A55EEA', '#FF6B81', '#F8B500',
  '#00D2D3', '#5F27CD', '#FF9F43', '#EE5A24', '#00CEC9',
  '#FDCB6E', '#E17055', '#74B9FF', '#A29BFE', '#FD79A8',
];

function pickColor() {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function rand(min: number, max: number) {
  return Math.random() * (max - min) + min;
}

function pickType(): FireworkType {
  const types: FireworkType[] = ['sphere', 'ring', 'heart', 'burst', 'willow'];
  return types[Math.floor(Math.random() * types.length)];
}

function spawnParticles(x: number, y: number, color: string, type: FireworkType): Particle[] {
  const out: Particle[] = [];
  const count = 80;

  switch (type) {
    case 'sphere':
      for (let i = 0; i < count; i++) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(2, 8);
        out.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, alpha: 1, decay: rand(0.008, 0.02), color, size: rand(1, 3), trail: [] });
      }
      break;

    case 'ring': {
      for (let r = 0; r < 3; r++) {
        const ringN = Math.floor(count / 3);
        for (let i = 0; i < ringN; i++) {
          const angle = (i / ringN) * Math.PI * 2;
          const speed = (r + 1) * 2 + rand(-0.5, 0.5);
          out.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, alpha: 1, decay: rand(0.01, 0.02), color: r === 1 ? '#FFFFFF' : color, size: rand(1, 2.5), trail: [] });
        }
      }
      break;
    }

    case 'heart': {
      for (let i = 0; i < count * 1.3; i++) {
        const t = (i / (count * 1.3)) * Math.PI * 2;
        const hx = 16 * Math.pow(Math.sin(t), 3);
        const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
        const s = rand(0.15, 0.25);
        out.push({ x, y, vx: hx * s + rand(-0.5, 0.5), vy: hy * s + rand(-0.5, 0.5), alpha: 1, decay: rand(0.008, 0.015), color: i % 5 === 0 ? '#FF6B81' : color, size: rand(1.5, 3), trail: [] });
      }
      break;
    }

    case 'burst': {
        for (let i = 0; i < count * 0.5; i++) {
          const angle = rand(0, Math.PI * 2);
          const speed = rand(1, 4);
          out.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, alpha: 1, decay: rand(0.01, 0.02), color: '#FFFFFF', size: rand(1, 2), trail: [] });
        }
        for (let i = 0; i < count; i++) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(4, 9);
        out.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, alpha: 1, decay: rand(0.008, 0.018), color, size: rand(1, 3), trail: [] });
      }
      break;
    }

    case 'willow': {
      for (let i = 0; i < count * 1.2; i++) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(1, 5);
        out.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - rand(1, 3), alpha: 1, decay: rand(0.003, 0.008), color, size: rand(1.5, 3.5), trail: [] });
      }
      break;
    }
  }

  return out;
}

interface FireworksGameProps {
  auto?: boolean;
}

export const FireworksGame = forwardRef<FireworksGameHandle, FireworksGameProps>(({ auto = true }, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rocketsRef = useRef<Rocket[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const starsRef = useRef<{ x: number; y: number; size: number; a: number; t: number }[]>([]);
  const animRef = useRef<number>(0);
  const autoRef = useRef<number>(0);
  const dragRef = useRef(false);
  const mouseRef = useRef({ x: 0, y: 0 });
  const autoEnabledRef = useRef(auto);
  const [hint, setHint] = useState(true);

  // Sync external auto prop into ref so loop doesn't need it in deps
  useEffect(() => {
    autoEnabledRef.current = auto;
  }, [auto]);

  // Expose imperative methods
  useImperativeHandle(ref, () => ({
    launchAll: () => {
      const c = canvasRef.current;
      if (c) {
        for (let i = 0; i < 5; i++) {
          setTimeout(() => launch(rand(c.width * 0.1, c.width * 0.9), rand(c.height * 0.1, c.height * 0.45)), i * 200);
        }
      }
    },
  }));

  const initStars = useCallback((w: number, h: number) => {
    starsRef.current = [];
    for (let i = 0; i < 150; i++) {
      starsRef.current.push({
        x: Math.random() * w,
        y: Math.random() * h,
        size: Math.random() * 1.5 + 0.5,
        a: Math.random() * 0.5 + 0.3,
        t: Math.random() * Math.PI * 2,
      });
    }
  }, []);

  const launch = useCallback((tx: number, ty: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sx = rand(canvas.width * 0.2, canvas.width * 0.8);
    const sy = canvas.height;
    rocketsRef.current.push({
      x: sx,
      y: sy,
      targetY: ty,
      vx: (tx - sx) * 0.01,
      vy: -rand(12, 18),
      color: pickColor(),
      trail: [],
      type: pickType(),
    });
  }, []);

  const drawCity = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    ctx.fillStyle = 'rgba(20, 22, 35, 0.9)';
    const buildings: [number, number, number][] = [
      [0.05, 0.04, 0.12], [0.08, 0.03, 0.08], [0.11, 0.05, 0.15], [0.16, 0.03, 0.10], [0.20, 0.06, 0.18],
      [0.27, 0.04, 0.11], [0.31, 0.03, 0.07], [0.34, 0.05, 0.14], [0.40, 0.04, 0.09], [0.44, 0.06, 0.16],
      [0.51, 0.03, 0.08], [0.54, 0.05, 0.13], [0.60, 0.04, 0.10], [0.64, 0.06, 0.19], [0.71, 0.03, 0.07],
      [0.74, 0.04, 0.11], [0.79, 0.05, 0.15], [0.85, 0.03, 0.09], [0.88, 0.06, 0.17], [0.95, 0.04, 0.10],
    ];
    buildings.forEach(([bx, bw, bh]) => {
      const px = bx * w;
      const pw = bw * w;
      const ph = bh * h;
      ctx.fillRect(px, h - ph, pw, ph);
      ctx.fillStyle = 'rgba(255, 220, 100, 0.15)';
      for (let wy = h - ph + 8; wy < h - 4; wy += 12) {
        for (let wx = px + 4; wx < px + pw - 4; wx += 8) {
          if (Math.random() > 0.4) ctx.fillRect(wx, wy, 3, 5);
        }
      }
      ctx.fillStyle = 'rgba(20, 22, 35, 0.9)';
    });
  }, []);

  const loop = useCallback((ts: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = 'rgba(5, 5, 12, 0.2)';
    ctx.fillRect(0, 0, w, h);

    starsRef.current.forEach((s) => {
      s.t += 0.02;
      ctx.globalAlpha = Math.max(0.1, Math.min(1, s.a + Math.sin(s.t) * 0.15));
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    if (autoEnabledRef.current && ts - autoRef.current > 1200 + rand(-400, 800)) {
      launch(rand(w * 0.15, w * 0.85), rand(h * 0.15, h * 0.5));
      autoRef.current = ts;
    }

    rocketsRef.current = rocketsRef.current.filter((r) => {
      r.x += r.vx;
      r.y += r.vy;
      r.vy += 0.15;
      r.trail.push({ x: r.x, y: r.y });
      if (r.trail.length > 10) r.trail.shift();

      if (r.trail.length > 1) {
        ctx.beginPath();
        ctx.moveTo(r.trail[0].x, r.trail[0].y);
        for (let i = 1; i < r.trail.length; i++) ctx.lineTo(r.trail[i].x, r.trail[i].y);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.6;
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
      ctx.fillStyle = r.color;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 2.5, 0, Math.PI * 2);
      ctx.fill();

      if (r.y <= r.targetY || r.vy >= 0) {
        particlesRef.current.push(...spawnParticles(r.x, r.y, r.color, r.type));
        const g = ctx.createRadialGradient(r.x, r.y, 0, r.x, r.y, 80);
        g.addColorStop(0, 'rgba(255,255,255,0.8)');
        g.addColorStop(0.3, 'rgba(255,255,255,0.3)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(r.x - 80, r.y - 80, 160, 160);
        return false;
      }
      return true;
    });

    particlesRef.current = particlesRef.current.filter((p) => {
      p.vx *= FRICTION;
      p.vy *= FRICTION;
      p.vy += GRAVITY;
      p.x += p.vx;
      p.y += p.vy;
      p.alpha -= p.decay;
      if (p.alpha <= 0) return false;

      p.trail.push({ x: p.x, y: p.y });
      if (p.trail.length > 5) p.trail.shift();

      if (p.trail.length > 1) {
        ctx.beginPath();
        ctx.moveTo(p.trail[0].x, p.trail[0].y);
        for (let i = 1; i < p.trail.length; i++) ctx.lineTo(p.trail[i].x, p.trail[i].y);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size * 0.5;
        ctx.globalAlpha = p.alpha * 0.4;
        ctx.stroke();
      }

      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();

      if (p.size > 1.5) {
        ctx.globalAlpha = p.alpha * 0.3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      return true;
    });

    ctx.globalAlpha = 1;
    drawCity(ctx, w, h);
    animRef.current = requestAnimationFrame(loop);
  }, [launch, drawCity]);

  const resize = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const p = c.parentElement;
    if (!p) return;
    c.width = p.clientWidth;
    c.height = p.clientHeight;
    initStars(c.width, c.height);
  }, [initStars]);

  const onDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    mouseRef.current = { x, y };
    dragRef.current = true;
    launch(x, y);
    setHint(false);
  }, [launch]);

  const onMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    const c = canvasRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const dist = Math.hypot(x - mouseRef.current.x, y - mouseRef.current.y);
    if (dist > 40) {
      mouseRef.current = { x, y };
      launch(x, y);
    }
  }, [launch]);

  const onUp = useCallback(() => { dragRef.current = false; }, []);

  useEffect(() => {
    resize();
    window.addEventListener('resize', resize);
    const t = setTimeout(() => {
      const c = canvasRef.current;
      if (c) {
        launch(c.width * 0.3, c.height * 0.3);
        setTimeout(() => launch(c.width * 0.7, c.height * 0.25), 300);
        setTimeout(() => launch(c.width * 0.5, c.height * 0.2), 600);
      }
    }, 500);
    animRef.current = requestAnimationFrame(loop);
    return () => {
      window.removeEventListener('resize', resize);
      cancelAnimationFrame(animRef.current);
      clearTimeout(t);
    };
  }, [resize, loop, launch]);

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#050510]">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full cursor-crosshair touch-none"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={onUp}
      />

      {/* 底部提示 */}
      {hint && (
        <div className="absolute bottom-6 left-0 right-0 flex justify-end px-6 pointer-events-none z-20">
          <div className="bg-white/5 backdrop-blur-sm rounded-full px-5 py-2 text-white/40 text-sm animate-pulse">
            💡 点击屏幕任意位置发射礼花 · 拖拽可连续发射
          </div>
        </div>
      )}
    </div>
  );
});

FireworksGame.displayName = 'FireworksGame';

export default FireworksGame;
