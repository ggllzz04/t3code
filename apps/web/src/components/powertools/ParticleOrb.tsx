import { useEffect, useRef, useState } from "react";

type OrbState = "working" | "completed" | "idle";

interface Point3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// Fibonacci 球面均匀分布 64 个三维点，构建轻量高辨识度粒子球。
const ORB_POINTS: readonly Point3D[] = (() => {
  const count = 64;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const points: Point3D[] = [];
  for (let i = 0; i < count; i += 1) {
    const y = 1 - (i / (count - 1)) * 2;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    points.push({
      x: Math.cos(theta) * radius,
      y,
      z: Math.sin(theta) * radius,
    });
  }
  return points;
})();

const PALETTE: Record<OrbState, { readonly core: string; readonly glow: string }> = {
  working: { core: "99, 102, 241", glow: "56, 189, 248" },
  completed: { core: "16, 185, 129", glow: "52, 211, 153" },
  idle: { core: "148, 163, 184", glow: "129, 140, 248" },
};

function drawOrb(
  ctx: CanvasRenderingContext2D,
  size: number,
  angleY: number,
  angleX: number,
  pulse: number,
  state: OrbState,
) {
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.36 * (1 + pulse * 0.045);
  const { core, glow } = PALETTE[state];

  const radial = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius * 1.25);
  radial.addColorStop(0, `rgba(${glow}, ${state === "working" ? 0.28 : 0.16})`);
  radial.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = radial;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.25, 0, Math.PI * 2);
  ctx.fill();

  const cosY = Math.cos(angleY);
  const sinY = Math.sin(angleY);
  const cosX = Math.cos(angleX);
  const sinX = Math.sin(angleX);

  const projected: Array<{ readonly px: number; readonly py: number; readonly z: number }> = [];
  for (const point of ORB_POINTS) {
    const x1 = point.x * cosY - point.z * sinY;
    const z1 = point.x * sinY + point.z * cosY;
    const y2 = point.y * cosX - z1 * sinX;
    const z2 = point.y * sinX + z1 * cosX;
    const perspective = 2.4 / (2.4 - z2 * 0.85);
    projected.push({
      px: cx + x1 * radius * perspective,
      py: cy + y2 * radius * perspective,
      z: z2,
    });
  }

  projected.sort((a, b) => a.z - b.z);
  for (const item of projected) {
    const depth = (item.z + 1) / 2;
    const alpha = 0.22 + depth * 0.78;
    const dotRadius = 0.65 + depth * 1.15;
    ctx.fillStyle = depth > 0.65 ? `rgba(${glow}, ${alpha})` : `rgba(${core}, ${alpha})`;
    ctx.beginPath();
    ctx.arc(item.px, item.py, dotRadius, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** 节能型 3D 粒子球：仅在运行态或鼠标悬停时以 30fps 旋转，空闲态绘制静态帧后自动停帧。 */
export function ParticleOrb({
  state,
  size = 34,
}: {
  readonly state: OrbState;
  readonly size?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const angleRef = useRef(0.6);
  const [hovered, setHovered] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 驱动 Canvas 3D 粒子球按需绘制并在空闲态停止 rAF 释放 GPU
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const shouldAnimate = !reducedMotion && (state === "working" || hovered);

    if (!shouldAnimate) {
      drawOrb(ctx, size, angleRef.current, 0.35, 0, state);
      return;
    }

    let rafId = 0;
    let lastFrameAt = 0;
    const frameIntervalMs = 33;

    const tick = (now: number) => {
      if (now - lastFrameAt >= frameIntervalMs) {
        lastFrameAt = now;
        const speed = state === "working" ? 0.045 : 0.025;
        angleRef.current = (angleRef.current + speed) % (Math.PI * 2);
        const pulse = state === "working" ? Math.sin(now * 0.005) : 0;
        drawOrb(
          ctx,
          size,
          angleRef.current,
          0.35 + Math.sin(angleRef.current * 0.5) * 0.18,
          pulse,
          state,
        );
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [hovered, size, state]);

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      aria-hidden
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="shrink-0"
      style={{ width: size, height: size }}
    />
  );
}
