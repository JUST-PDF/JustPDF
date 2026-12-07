/**
 * 레이저 포인터 — 빨간 발광 점 + 짧은 잔상 궤적. 화면 위에만 그리는 오버레이(문서에 저장되지 않음).
 * 마우스가 움직이거나 잔상이 남아 있는 동안만 requestAnimationFrame을 돌린다 (가만히 있으면 CPU 0).
 */
import { useEffect, useRef } from 'react';

const TRAIL_MS = 220;
const MAX_POINTS = 48;

interface TrailPoint {
  readonly x: number;
  readonly y: number;
  readonly t: number;
}

export function LaserPointer({ initial }: { initial: { x: number; y: number } | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const initialRef = useRef(initial);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let points: TrailPoint[] = [];
    let pointer = initialRef.current;
    let frame = 0;
    let dpr = window.devicePixelRatio || 1;

    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      schedule();
    };

    const draw = () => {
      frame = 0;
      const now = performance.now();
      points = points.filter((p) => now - p.t < TRAIL_MS);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        const life = 1 - (now - b.t) / TRAIL_MS;
        ctx.strokeStyle = `rgba(255, 45, 45, ${(0.55 * life).toFixed(3)})`;
        ctx.lineWidth = 1.5 + 6 * life;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      if (pointer) {
        const { x, y } = pointer;
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 22);
        glow.addColorStop(0, 'rgba(255, 60, 60, 0.55)');
        glow.addColorStop(0.45, 'rgba(255, 30, 30, 0.22)');
        glow.addColorStop(1, 'rgba(255, 0, 0, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff2626';
        ctx.beginPath();
        ctx.arc(x, y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 235, 235, 0.95)';
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      if (points.length > 0) schedule();
    };

    function schedule() {
      if (!frame) frame = requestAnimationFrame(draw);
    }

    const onMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      points.push({ x: event.clientX, y: event.clientY, t: performance.now() });
      if (points.length > MAX_POINTS) points = points.slice(-MAX_POINTS);
      schedule();
    };
    const onLeave = () => {
      pointer = null;
      points = [];
      schedule();
    };

    resize();
    window.addEventListener('pointermove', onMove);
    // 움직이지 않고 누르기만 해도(터치·펜 탭, 리모컨 마우스) 그 자리에 점을 띄운다
    window.addEventListener('pointerdown', onMove);
    window.addEventListener('resize', resize);
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onMove);
      window.removeEventListener('resize', resize);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 z-30 size-full" data-presentation-laser aria-hidden="true" />;
}
